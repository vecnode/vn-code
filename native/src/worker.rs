//! The SDK runtime supervisor thread.
//!
//! Every blocking or async SDK operation lives here, never on the egui frame
//! thread. The UI sends commands over an unbounded Tokio sender and polls
//! [`Event`]s over a standard channel; neither path blocks the window.
//!
//! The thread owns one Tokio `current_thread` runtime and at most one
//! [`DeepSeekHarness`]. Session control never prompts: `New session`,
//! `Resume`, `Set working directory`, and `Wait for idle` only create,
//! restore, retarget, or observe a session. A session-tree subscription runs
//! as a second task so the window keeps the live view while the supervisor
//! handles commands.

use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use deepseek_harness_sdk::{
    ClosePolicy, Config, DeepSeekHarness, Error, Notification, NotificationSubscription,
    ProcessExit, ProcessMonitor, Session,
};
use tokio::sync::mpsc::{self as tokio_mpsc, UnboundedReceiver, UnboundedSender};
use tokio::task::JoinHandle as TaskHandle;
use vn_platform::paths::Paths;

/// A command from the window to the runtime thread.
pub(crate) enum Command {
    /// Start a new owned runtime. `generation` tags every resulting event.
    Start {
        generation: u64,
        runtime_path: String,
        working_dir: String,
    },
    /// Move on to a fresh, empty SDK session (no prompt is sent).
    NewSession,
    /// Restore a persisted session without sending input.
    ResumeSession { session_id: String },
    /// Set the current session's working directory.
    SetWorkingDir { path: String },
    /// Wait until the current session tree is idle.
    WaitIdle,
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
        server_name: String,
        monitor: ProcessMonitor,
    },
    /// One captured stderr line.
    Stderr { generation: u64, line: String },
    /// The runtime process reached its terminal state.
    Exited { generation: u64, exit: ProcessExit },
    /// A session was created or resumed and is now the current session.
    Session {
        generation: u64,
        session_id: String,
        cwd: Option<String>,
        state: String,
    },
    /// The current session's working directory changed.
    Cwd { generation: u64, cwd: String },
    /// One notification from the current session tree.
    Notification {
        generation: u64,
        session_id: String,
        notification: Notification,
    },
    /// `Wait for idle` resolved.
    WaitDone { generation: u64 },
    /// A command failed.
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
        let mut current_session: Option<String> = None;
        let mut subscription_task: Option<TaskHandle<()>> = None;

        while let Some(command) = commands.recv().await {
            match command {
                Command::Start {
                    generation: next_generation,
                    runtime_path,
                    working_dir,
                } => {
                    generation = Some(next_generation);
                    current_session = None;
                    stop_subscription(&mut subscription_task);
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
                            let server = started.server_info();
                            let version = server
                                .version
                                .clone()
                                .unwrap_or_else(|| "unknown".to_string());
                            let server_name = server.name.unwrap_or_default();
                            let pid = monitor.pid();
                            harness = Some(started);

                            let _ = events.send(Event::Started {
                                generation: next_generation,
                                pid,
                                version,
                                server_name,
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
                Command::NewSession => {
                    let Some(current) = harness.as_ref() else {
                        send_error(
                            &events,
                            generation,
                            "start a runtime before opening a session",
                        );
                        continue;
                    };
                    stop_subscription(&mut subscription_task);
                    current_session = None;

                    let session = current.start_session(None);
                    let session_id = session.id().to_string();
                    let subscription = current.subscribe_session_tree(&session_id).await;
                    match session.get_working_directory().await {
                        Ok(cwd) => {
                            current_session = Some(session_id.clone());
                            let _ = events.send(Event::Session {
                                generation: current_generation(generation),
                                session_id: session_id.clone(),
                                cwd: Some(cwd),
                                state: "idle".to_string(),
                            });
                            start_subscription(
                                subscription,
                                &events,
                                current_generation(generation),
                                session_id,
                                &mut subscription_task,
                            );
                        }
                        Err(error) => {
                            drop(subscription);
                            let _ = events.send(Event::Error {
                                generation,
                                message: format!("new session failed: {error}"),
                            });
                        }
                    }
                }
                Command::ResumeSession { session_id } => {
                    let Some(current) = harness.as_ref() else {
                        send_error(
                            &events,
                            generation,
                            "start a runtime before resuming a session",
                        );
                        continue;
                    };
                    stop_subscription(&mut subscription_task);
                    current_session = None;

                    // Subscribe before resume so notifications emitted during
                    // the restore are retained by this subscription.
                    let subscription = current.subscribe_session_tree(&session_id).await;
                    match current.resume_session(&session_id).await {
                        Ok(session) => {
                            let cwd = session.get_working_directory().await.ok();
                            current_session = Some(session_id.clone());
                            let _ = events.send(Event::Session {
                                generation: current_generation(generation),
                                session_id: session_id.clone(),
                                cwd,
                                state: "unknown".to_string(),
                            });
                            start_subscription(
                                subscription,
                                &events,
                                current_generation(generation),
                                session_id,
                                &mut subscription_task,
                            );
                        }
                        Err(error) => {
                            drop(subscription);
                            let _ = events.send(Event::Error {
                                generation,
                                message: format!("resume failed: {error}"),
                            });
                        }
                    }
                }
                Command::SetWorkingDir { path } => {
                    let Some(current) = harness.as_ref() else {
                        send_error(
                            &events,
                            generation,
                            "start a runtime before setting a directory",
                        );
                        continue;
                    };
                    let Some(session_id) = current_session.clone() else {
                        send_error(&events, generation, "create or resume a session first");
                        continue;
                    };
                    let session = current.start_session(Some(session_id));
                    match session.set_working_directory(path).await {
                        Ok(cwd) => {
                            let _ = events.send(Event::Cwd {
                                generation: current_generation(generation),
                                cwd,
                            });
                        }
                        Err(error) => {
                            let _ = events.send(Event::Error {
                                generation,
                                message: format!("set working directory failed: {error}"),
                            });
                        }
                    }
                }
                Command::WaitIdle => {
                    let control = {
                        let Some(current) = harness.as_ref() else {
                            send_error(&events, generation, "start a runtime before waiting");
                            continue;
                        };
                        let Some(session_id) = current_session.clone() else {
                            send_error(&events, generation, "create or resume a session first");
                            continue;
                        };
                        let session = current.start_session(Some(session_id));
                        drive_wait(&session, &mut commands).await
                    };
                    if let Some(result) = control.wait_result {
                        match result {
                            Ok(()) => {
                                let _ = events.send(Event::WaitDone {
                                    generation: current_generation(generation),
                                });
                            }
                            Err(error) => {
                                let _ = events.send(Event::Error {
                                    generation,
                                    message: format!("wait failed: {error}"),
                                });
                            }
                        }
                    }
                    if control.close_runtime {
                        current_session = None;
                        stop_subscription(&mut subscription_task);
                        if let Some(mut current) = harness.take() {
                            let _ = current.close_with(ClosePolicy::Forced).await;
                        }
                        if let Some(generation) = generation {
                            let _ = events.send(Event::Stopped { generation });
                        }
                    }
                    if control.shutdown {
                        break;
                    }
                }
                Command::Stop => {
                    current_session = None;
                    stop_subscription(&mut subscription_task);
                    if let Some(mut current) = harness.take() {
                        let _ = current.close_with(ClosePolicy::Forced).await;
                    }
                    if let Some(generation) = generation {
                        let _ = events.send(Event::Stopped { generation });
                    }
                }
                Command::Shutdown => {
                    stop_subscription(&mut subscription_task);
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

        stop_subscription(&mut subscription_task);
        if let Some(mut current) = harness.take() {
            let _ = current.close_with(ClosePolicy::Forced).await;
        }
    });
}

fn current_generation(generation: Option<u64>) -> u64 {
    generation.unwrap_or_default()
}

fn send_error(events: &Sender<Event>, generation: Option<u64>, message: &str) {
    let _ = events.send(Event::Error {
        generation,
        message: message.to_string(),
    });
}

fn stop_subscription(task: &mut Option<TaskHandle<()>>) {
    if let Some(task) = task.take() {
        task.abort();
    }
}

fn start_subscription(
    mut subscription: NotificationSubscription,
    events: &Sender<Event>,
    generation: u64,
    session_id: String,
    slot: &mut Option<TaskHandle<()>>,
) {
    stop_subscription(slot);
    let events = events.clone();
    *slot = Some(tokio::spawn(async move {
        while let Ok(notification) = subscription.recv().await {
            if events
                .send(Event::Notification {
                    generation,
                    session_id: session_id.clone(),
                    notification,
                })
                .is_err()
            {
                break;
            }
        }
    }));
}

struct WaitControl {
    wait_result: Option<Result<(), Error>>,
    close_runtime: bool,
    shutdown: bool,
}

async fn drive_wait(
    session: &Session<'_>,
    commands: &mut UnboundedReceiver<Command>,
) -> WaitControl {
    let wait = session.wait();
    tokio::pin!(wait);
    loop {
        tokio::select! {
            result = &mut wait => {
                return WaitControl {
                    wait_result: Some(result),
                    close_runtime: false,
                    shutdown: false,
                };
            }
            command = commands.recv() => {
                match command {
                    Some(Command::Stop) => {
                        return WaitControl {
                            wait_result: None,
                            close_runtime: true,
                            shutdown: false,
                        };
                    }
                    Some(Command::Shutdown) | None => {
                        return WaitControl {
                            wait_result: None,
                            close_runtime: true,
                            shutdown: true,
                        };
                    }
                    Some(_) => {
                        // The window disables competing session commands while
                        // a wait is in flight. A queued duplicate is ignored
                        // rather than racing the active wait.
                    }
                }
            }
        }
    }
}
