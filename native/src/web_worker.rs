//! The web-harness supervisor thread.
//!
//! This owns the same `scripts/run-web` worker that `run_web.bat` uses. It
//! does not reimplement the remote profile, home selection, npm pin, Node
//! lookup or browser handoff: the repository launcher stays the single
//! source of that behaviour. The app only starts it, reads its output, and
//! stops the whole process tree.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};

use command_group::AsyncCommandGroup;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as ProcessCommand;
use tokio::sync::mpsc::{self as tokio_mpsc, UnboundedReceiver, UnboundedSender};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const LAUNCHER: &str = "run-web.ps1";
#[cfg(not(windows))]
const LAUNCHER: &str = "run-web.sh";

/// A command from the window to the web-harness thread.
pub(crate) enum Command {
    /// Start the pinned web harness. `generation` tags every resulting event.
    Start { generation: u64, port: Option<u16> },
    /// Kill the launcher's process tree.
    Stop,
    /// Kill the launcher's process tree and exit the supervisor thread.
    Shutdown,
}

/// An event from the web-harness thread to the window.
pub(crate) enum Event {
    /// The run-web worker was spawned.
    Started {
        generation: u64,
        pid: u32,
        version: String,
        repo: String,
        launcher: String,
    },
    /// One sanitised line of launcher output.
    Output {
        generation: u64,
        line: String,
        stderr: bool,
    },
    /// The harness printed its loopback address. The token is not included.
    Address { generation: u64, address: String },
    /// The launch resolved its harness home.
    Home { generation: u64, home: String },
    /// The launcher exited naturally.
    Exited {
        generation: u64,
        success: bool,
        code: Option<i32>,
    },
    /// A launch or stop operation failed.
    Error {
        generation: Option<u64>,
        message: String,
    },
    /// A harness was stopped by this supervisor.
    Stopped { generation: u64 },
}

/// The window's handle to the web-harness thread.
pub(crate) struct WebWorker {
    commands: UnboundedSender<Command>,
    /// The event receiver the window polls each frame.
    pub(crate) events: Receiver<Event>,
    thread: Option<JoinHandle<()>>,
}

impl WebWorker {
    /// Start the supervisor thread. It owns its own Tokio runtime and the
    /// launcher child for as long as the window is open.
    pub(crate) fn spawn() -> Self {
        let (command_tx, command_rx) = tokio_mpsc::unbounded_channel();
        let (event_tx, event_rx) = mpsc::channel();
        let thread = thread::spawn(move || run_worker(command_rx, event_tx));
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

impl Drop for WebWorker {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::Shutdown);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn run_worker(mut commands: UnboundedReceiver<Command>, events: Sender<Event>) {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            let _ = events.send(Event::Error {
                generation: None,
                message: format!("cannot build the web-harness thread: {error}"),
            });
            return;
        }
    };

    runtime.block_on(async move {
        while let Some(command) = commands.recv().await {
            match command {
                Command::Start { generation, port } => {
                    if run_one(generation, port, &mut commands, &events).await {
                        break;
                    }
                }
                Command::Stop => {}
                Command::Shutdown => break,
            }
        }
    });
}

/// Run one launcher child until it exits or is stopped. Returns `true` when
/// the outer supervisor should shut down.
async fn run_one(
    generation: u64,
    port: Option<u16>,
    commands: &mut UnboundedReceiver<Command>,
    events: &Sender<Event>,
) -> bool {
    let Some(root) = repository_root() else {
        let _ = events.send(Event::Error {
            generation: Some(generation),
            message: "cannot find the vn-code checkout (needed for scripts/run-web)".to_string(),
        });
        return false;
    };
    let version = read_pinned_dsh(&root).unwrap_or_else(|| "unknown".to_string());
    let script = root.join("scripts").join(LAUNCHER);

    let mut command = launcher_command(&root, &script, port);
    command
        .current_dir(&root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let mut child = match command.group_spawn() {
        Ok(child) => child,
        Err(error) => {
            let _ = events.send(Event::Error {
                generation: Some(generation),
                message: format!("could not start scripts/run-web: {error}"),
            });
            return false;
        }
    };
    let pid = child.id().unwrap_or(0);
    let _ = events.send(Event::Started {
        generation,
        pid,
        version,
        repo: root.display().to_string(),
        launcher: script.display().to_string(),
    });

    if let Some(stdout) = child.inner().stdout.take() {
        forward_lines(stdout, &root, events, generation, false);
    }
    if let Some(stderr) = child.inner().stderr.take() {
        forward_lines(stderr, &root, events, generation, true);
    }

    let (exit, stop, shutdown) = {
        let wait = child.wait();
        tokio::pin!(wait);
        loop {
            tokio::select! {
                status = &mut wait => {
                    break (status.ok(), false, false);
                }
                command = commands.recv() => {
                    match command {
                        Some(Command::Stop) => break (None, true, false),
                        Some(Command::Shutdown) | None => break (None, true, true),
                        Some(Command::Start { .. }) => {
                            // The window disables Start while the harness is
                            // live; a queued duplicate is ignored.
                        }
                    }
                }
            }
        }
    };

    if stop {
        let _ = child.kill().await;
        let _ = events.send(Event::Stopped { generation });
    } else if let Some(status) = exit {
        let _ = events.send(Event::Exited {
            generation,
            success: status.success(),
            code: status.code(),
        });
    }
    shutdown
}

fn launcher_command(root: &Path, script: &Path, port: Option<u16>) -> ProcessCommand {
    #[cfg(windows)]
    {
        let _ = root;
        let mut command = ProcessCommand::new("powershell.exe");
        command
            .arg("-NoProfile")
            .arg("-ExecutionPolicy")
            .arg("Bypass")
            .arg("-File")
            .arg(script);
        if let Some(port) = port {
            command.arg("-Port").arg(port.to_string());
        }
        command
    }
    #[cfg(not(windows))]
    {
        let _ = root;
        let mut command = ProcessCommand::new("sh");
        command.arg(script);
        if let Some(port) = port {
            command.arg("-Port").arg(port.to_string());
        }
        command
    }
}

fn forward_lines<R>(reader: R, _root: &Path, events: &Sender<Event>, generation: u64, stderr: bool)
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    let events = events.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(raw)) = lines.next_line().await {
            let clean = strip_ansi(&raw);
            if let Some(address) = ready_address(&clean) {
                let _ = events.send(Event::Address {
                    generation,
                    address,
                });
            }
            if let Some(home) = home_from_line(&clean) {
                let _ = events.send(Event::Home { generation, home });
            }
            if events
                .send(Event::Output {
                    generation,
                    line: redact_tokens(&clean),
                    stderr,
                })
                .is_err()
            {
                break;
            }
        }
    });
}

fn repository_root() -> Option<PathBuf> {
    let mut starts = Vec::new();
    if let Ok(current) = std::env::current_dir() {
        starts.push(current);
    }
    if let Ok(executable) = std::env::current_exe()
        && let Some(parent) = executable.parent()
    {
        starts.push(parent.to_path_buf());
    }
    for start in starts {
        for candidate in start.ancestors() {
            if candidate.join(".dsh-version.json").is_file()
                && candidate.join("scripts").join(LAUNCHER).is_file()
            {
                return Some(candidate.to_path_buf());
            }
        }
    }
    None
}

fn read_pinned_dsh(root: &Path) -> Option<String> {
    let text = std::fs::read_to_string(root.join(".dsh-version.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    value.get("dsh")?.as_str().map(str::to_string)
}

fn ready_address(line: &str) -> Option<String> {
    let marker = "dsh web:";
    let start = line.find(marker)? + marker.len();
    let url = line[start..].split_whitespace().next()?;
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return None;
    }
    Some(url.split('?').next().unwrap_or(url).to_string())
}

fn home_from_line(line: &str) -> Option<String> {
    let marker = "DSH_HOME:";
    let start = line.find(marker)? + marker.len();
    let rest = line[start..].trim();
    let home = rest.split(" (").next().unwrap_or(rest).trim();
    (!home.is_empty()).then(|| home.to_string())
}

/// Remove ANSI CSI sequences so launcher output is legible in the app modal.
fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' && chars.peek() == Some(&'[') {
            let _ = chars.next();
            for next in chars.by_ref() {
                if next.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(ch);
        }
    }
    out
}

/// Never surface the launch token in the window's log. The address event
/// carries only the loopback origin; the launcher has already done the
/// token-bearing browser handoff.
fn redact_tokens(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(pos) = rest.find("token=") {
        out.push_str(&rest[..pos + "token=".len()]);
        out.push_str("<redacted>");
        let after = &rest[pos + "token=".len()..];
        let end = after
            .find(|ch: char| ch.is_whitespace() || ch == '&' || ch == ')' || ch == '"')
            .unwrap_or(after.len());
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_launch_token_never_reaches_the_log() {
        let line = "dsh web: http://127.0.0.1:3080/?token=secret-token (LAN: 192.168.1.2)";
        assert_eq!(
            redact_tokens(line),
            "dsh web: http://127.0.0.1:3080/?token=<redacted> (LAN: 192.168.1.2)"
        );
    }

    #[test]
    fn the_ready_address_is_only_the_loopback_origin() {
        let line = "dsh web: http://127.0.0.1:3080/?token=secret-token (LAN: 192.168.1.2)";
        assert_eq!(
            ready_address(line),
            Some("http://127.0.0.1:3080/".to_string())
        );
    }

    #[test]
    fn the_harness_home_and_ansi_are_parsed() {
        let line = "\u{1b}[32mDSH_HOME: C:\\harness (this folder)\u{1b}[0m";
        let clean = strip_ansi(line);
        assert_eq!(clean, "DSH_HOME: C:\\harness (this folder)");
        assert_eq!(home_from_line(&clean), Some("C:\\harness".to_string()));
    }
}
