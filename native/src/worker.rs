//! The runtime supervisor thread.
//!
//! Every blocking or async SDK operation lives here, never on the egui frame
//! thread. The UI sends commands over an unbounded Tokio sender and polls
//! [`Event`]s over a standard channel; neither path blocks the window.
//!
//! The thread owns one Tokio `current_thread` runtime and at most one
//! [`DeepSeekHarness`]. A prompt runs inside a `select!` against later
//! commands, so a Stop can drop the in-flight wait and force-close the runtime
//! even though the protocol has no per-turn cancel RPC.

use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use deepseek_harness_sdk::{
    ClosePolicy, Config, DeepSeekHarness, Input, ProcessExit, ProcessMonitor,
};
use tokio::sync::mpsc::{self as tokio_mpsc, UnboundedReceiver, UnboundedSender};
use vn_platform::paths::Paths;

/// A command from the window to the runtime thread.
pub(crate) enum Command {
    /// Start a new owned runtime. `generation` tags every resulting event.
    Start {
        generation: u64,
        runtime_path: String,
        working_dir: String,
    },
    /// Run one prompt on the current ownership and report its final text.
    Send { text: String },
    /// Force-close the current runtime.
    Stop,
    /// Force-close and let the supervisor thread exit.
    Shutdown,
}

/// An event from the runtime thread to the window.
pub(crate) enum Event {
    /// The runtime started and completed its `initialize` handshake.
    Started {
        generation: u64,
        pid: u32,
        version: String,
        monitor: ProcessMonitor,
    },
    /// One captured stderr line.
    Stderr { generation: u64, line: String },
    /// The runtime process reached its terminal state.
    Exited { generation: u64, exit: ProcessExit },
    /// One turn completed.
    Response {
        generation: u64,
        text: String,
        finish_reason: Option<String>,
    },
    /// A start, turn, or close operation failed.
    Error {
        generation: Option<u64>,
        message: String,
    },
    /// A runtime was closed by this supervisor.
    Stopped { generation: u64 },
}

/// The window's handle to the runtime thread.
pub(crate) struct Worker {
    commands: UnboundedSender<Command>,
    /// The event receiver the window polls each frame.
    pub(crate) events: Receiver<Event>,
    thread: Option<JoinHandle<()>>,
}

impl Worker {
    /// Start the supervisor thread. It owns its Tokio runtime and runtime
    /// child for as long as the window is open.
    pub(crate) fn spawn(paths: Paths) -> Self {
        let (command_tx, command_rx) = tokio_mpsc::unbounded_channel();
        let (event_tx, event_rx) = mpsc::channel();
        let thread = thread::spawn(move || run_worker(command_rx, event_tx, paths));
        Self {
            commands: command_tx,
            events: event_rx,
            thread: Some(thread),
        }
    }

    /// Send a command without blocking. Returns `false` only if the worker
    /// thread has already exited.
    pub(crate) fn send(&self, command: Command) -> bool {
        self.commands.send(command).is_ok()
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::Shutdown);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn run_worker(mut commands: UnboundedReceiver<Command>, events: Sender<Event>, paths: Paths) {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            let _ = events.send(Event::Error {
                generation: None,
                message: format!("cannot build the runtime thread: {error}"),
            });
            return;
        }
    };

    runtime.block_on(async move {
        let dsh_home = paths.data_dir.join("dsh-home");
        let mut harness: Option<DeepSeekHarness> = None;
        let mut generation: Option<u64> = None;

        while let Some(command) = commands.recv().await {
            match command {
                Command::Start {
                    generation: next_generation,
                    runtime_path,
                    working_dir,
                } => {
                    generation = Some(next_generation);
                    if let Some(mut old) = harness.take() {
                        let _ = old.close_with(ClosePolicy::Forced).await;
                    }

                    let bin = runtime_path.trim();
                    let bin = (!bin.is_empty()).then(|| bin.to_string());
                    let cwd = working_dir.trim();
                    let cwd = (!cwd.is_empty()).then(|| PathBuf::from(cwd));
                    let config = Config {
                        dsh_bin: bin,
                        cwd,
                        dsh_home: Some(dsh_home.clone()),
                        initialize_timeout: Some(Duration::from_secs(30)),
                        request_timeout: Some(Duration::from_secs(180)),
                        ..Config::default()
                    };

                    match DeepSeekHarness::start(config).await {
                        Ok(started) => {
                            let monitor = started.process_monitor();
                            let version = started
                                .server_info()
                                .version
                                .clone()
                                .unwrap_or_else(|| "unknown".to_string());
                            let pid = monitor.pid();
                            harness = Some(started);

                            let _ = events.send(Event::Started {
                                generation: next_generation,
                                pid,
                                version,
                                monitor: monitor.clone(),
                            });

                            let mut stderr = monitor.subscribe_stderr();
                            let stderr_events = events.clone();
                            tokio::spawn(async move {
                                while let Ok(line) = stderr.recv().await {
                                    if stderr_events
                                        .send(Event::Stderr {
                                            generation: next_generation,
                                            line,
                                        })
                                        .is_err()
                                    {
                                        break;
                                    }
                                }
                            });

                            let exit_events = events.clone();
                            tokio::spawn(async move {
                                if let Ok(exit) = monitor.wait_for_exit().await {
                                    let _ = exit_events.send(Event::Exited {
                                        generation: next_generation,
                                        exit,
                                    });
                                }
                            });
                        }
                        Err(error) => {
                            let _ = events.send(Event::Error {
                                generation: Some(next_generation),
                                message: format!("runtime start failed: {error}"),
                            });
                        }
                    }
                }
                Command::Stop => {
                    if let Some(mut current) = harness.take() {
                        let _ = current.close_with(ClosePolicy::Forced).await;
                    }
                    if let Some(generation) = generation {
                        let _ = events.send(Event::Stopped { generation });
                    }
                }
                Command::Send { text } => match harness.as_mut() {
                    Some(current) => {
                        let Some(current_generation) = generation else {
                            let _ = events.send(Event::Error {
                                generation: None,
                                message: "the runtime is not associated with a generation"
                                    .to_string(),
                            });
                            continue;
                        };
                        let control =
                            drive_turn(current, text, &mut commands, &events, current_generation)
                                .await;
                        if control.close_runtime {
                            harness = None;
                        }
                        if control.shutdown {
                            break;
                        }
                    }
                    None => {
                        let _ = events.send(Event::Error {
                            generation,
                            message: "start a runtime before sending a prompt".to_string(),
                        });
                    }
                },
                Command::Shutdown => {
                    if let Some(mut current) = harness.take() {
                        let _ = current.close_with(ClosePolicy::Forced).await;
                    }
                    if let Some(generation) = generation {
                        let _ = events.send(Event::Stopped { generation });
                    }
                    break;
                }
            }
        }

        if let Some(mut current) = harness.take() {
            let _ = current.close_with(ClosePolicy::Forced).await;
        }
    });
}

struct TurnControl {
    close_runtime: bool,
    shutdown: bool,
}

async fn drive_turn(
    harness: &mut DeepSeekHarness,
    text: String,
    commands: &mut UnboundedReceiver<Command>,
    events: &Sender<Event>,
    generation: u64,
) -> TurnControl {
    let session = harness.start_session(None);
    let mut close_runtime = false;
    let mut shutdown = false;

    // The run future borrows `harness`; end this scope before closing the
    // runtime so the mutable borrow is released.
    {
        let run = session.run(Input::Text(text), None);
        tokio::pin!(run);
        loop {
            tokio::select! {
                result = &mut run => {
                    match result {
                        Ok(result) => {
                            let _ = events.send(Event::Response {
                                generation,
                                text: result.final_response,
                                finish_reason: result.finish_reason,
                            });
                        }
                        Err(error) => {
                            let _ = events.send(Event::Error {
                                generation: Some(generation),
                                message: error.to_string(),
                            });
                        }
                    }
                    break;
                }
                command = commands.recv() => {
                    match command {
                        Some(Command::Stop) => {
                            close_runtime = true;
                            break;
                        }
                        Some(Command::Shutdown) => {
                            close_runtime = true;
                            shutdown = true;
                            break;
                        }
                        Some(Command::Start { .. } | Command::Send { .. }) => {
                            // The window disables these while a turn runs. A
                            // queued duplicate is ignored rather than replacing
                            // the active turn.
                        }
                        None => {
                            close_runtime = true;
                            shutdown = true;
                            break;
                        }
                    }
                }
            }
        }
    }

    if close_runtime {
        if let Err(error) = harness.close_with(ClosePolicy::Forced).await {
            let _ = events.send(Event::Error {
                generation: Some(generation),
                message: format!("forced close failed: {error}"),
            });
        }
        let _ = events.send(Event::Stopped { generation });
    }

    TurnControl {
        close_runtime,
        shutdown,
    }
}
