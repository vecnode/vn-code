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
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use command_group::{AsyncCommandGroup, AsyncGroupChild};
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
#[cfg(windows)]
const INSTALLER: &str = "install-all.ps1";
#[cfg(not(windows))]
const INSTALLER: &str = "install-all.sh";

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
    /// launcher child for as long as the window is open. `npm_cache` is the
    /// app-owned directory npx and the installer use for their download cache.
    pub(crate) fn spawn(npm_cache: PathBuf) -> Self {
        let (command_tx, command_rx) = tokio_mpsc::unbounded_channel();
        let (event_tx, event_rx) = mpsc::channel();
        let thread = thread::spawn(move || run_worker(command_rx, event_tx, npm_cache));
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

fn run_worker(mut commands: UnboundedReceiver<Command>, events: Sender<Event>, npm_cache: PathBuf) {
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
                    if run_one(generation, port, &npm_cache, &mut commands, &events).await {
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
    npm_cache: &Path,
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
    let home = resolve_home(&root);

    // The web profile the harness will read is the one run-web selects. A
    // profile whose bundles are missing or still linked to another checkout
    // loads neither this repository's edits nor its rows, and dsh silently
    // skips each one. Sync those links through the repository's own installer
    // first, then launch run-web against the same home so both agree.
    if let Some(home) = &home
        && profile_needs_sync(&root, home)
    {
        let installer = root.join("scripts").join("setup").join(INSTALLER);
        if installer.is_file() {
            let _ = events.send(Event::Output {
                generation,
                line:
                    "vn-code: syncing this checkout's bundles into the web profile before starting"
                        .to_string(),
                stderr: false,
            });
            match sync_pack(
                &root, &installer, home, npm_cache, commands, events, generation,
            )
            .await
            {
                SyncOutcome::Done(true) => {
                    let _ = events.send(Event::Output {
                        generation,
                        line: "vn-code: web profile now loads this checkout's bundles".to_string(),
                        stderr: false,
                    });
                }
                SyncOutcome::Done(false) => {
                    let _ = events.send(Event::Output {
                        generation,
                        line: "vn-code: pack sync did not finish cleanly; starting the harness with the profile as it is".to_string(),
                        stderr: true,
                    });
                }
                SyncOutcome::Stopped { shutdown } => return shutdown,
            }
        }
    }

    let script = root.join("scripts").join(LAUNCHER);

    // A shared npm cache can still refuse a write for a moment (antivirus,
    // another npm process, a stale entry). npx failing there exits non-zero
    // before the harness ever starts, so one retry after a short pause turns a
    // transient EPERM into a working start instead of a failed one.
    const START_ATTEMPTS: u8 = 2;
    for attempt in 0..START_ATTEMPTS {
        let capture = OutputCapture::default();
        let mut command = launcher_command(&root, &script, port, home.as_deref(), npm_cache);
        command
            .current_dir(&root)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        // The creation flags belong to command-group's builder, not to the
        // `Command`. Its `spawn` calls `creation_flags(self.creation_flags |
        // CREATE_SUSPENDED)`, which OVERWRITES anything set on the Command before
        // `group_spawn()`. Setting CREATE_NO_WINDOW there was therefore lost: this
        // GUI-subsystem app (windows_subsystem = "windows") spawned the console
        // PowerShell without the flag, so Windows gave the launcher a brand-new,
        // visible, EMPTY console window while all its output went to the app's
        // piped log. Closing that window killed the launcher (and npx with it).
        // Keep the flag on the builder, and keep kill-on-drop there too so the job
        // object terminates the whole launcher tree if the child is dropped.
        let mut group = command.group();
        #[cfg(windows)]
        group.creation_flags(CREATE_NO_WINDOW);
        group.kill_on_drop(true);

        let mut child = match group.spawn() {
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
            version: version.clone(),
            repo: root.display().to_string(),
            launcher: script.display().to_string(),
        });

        let mut readers = Vec::new();
        if let Some(stdout) = child.inner().stdout.take() {
            readers.push(forward_lines(
                stdout,
                &root,
                events,
                generation,
                false,
                Some(capture.clone()),
            ));
        }
        if let Some(stderr) = child.inner().stderr.take() {
            readers.push(forward_lines(
                stderr,
                &root,
                events,
                generation,
                true,
                Some(capture.clone()),
            ));
        }

        match wait_or_stop(&mut child, commands).await {
            WaitOutcome::Exited(status) => {
                // Drain the pipes so the cache-error check sees every line
                // the failed start printed.
                for reader in readers {
                    let _ = reader.await;
                }
                if let Some(status) = status {
                    if !status.success()
                        && attempt + 1 < START_ATTEMPTS
                        && capture.npm_cache_blocked()
                    {
                        let _ = events.send(Event::Output {
                            generation,
                            line: "vn-code: npm could not write its cache (EPERM); retrying the harness start"
                                .to_string(),
                            stderr: true,
                        });
                        tokio::time::sleep(Duration::from_secs(2)).await;
                        continue;
                    }
                    let _ = events.send(Event::Exited {
                        generation,
                        success: status.success(),
                        code: status.code(),
                    });
                }
                return false;
            }
            WaitOutcome::Stopped { shutdown } => {
                let _ = child.kill().await;
                for reader in readers {
                    let _ = reader.await;
                }
                let _ = events.send(Event::Stopped { generation });
                return shutdown;
            }
        }
    }
    false
}

/// The tail of a child's own output, kept just long enough to classify a
/// failure. Bounded so a chatty installer cannot grow it without limit.
#[derive(Clone, Default)]
struct OutputCapture {
    lines: Arc<Mutex<Vec<String>>>,
}

impl OutputCapture {
    const LIMIT: usize = 80;

    fn push(&self, line: &str) {
        if let Ok(mut lines) = self.lines.lock() {
            if lines.len() >= Self::LIMIT {
                lines.remove(0);
            }
            lines.push(line.to_string());
        }
    }

    fn npm_cache_blocked(&self) -> bool {
        let Ok(lines) = self.lines.lock() else {
            return false;
        };
        lines.iter().any(|line| {
            line.contains("npm error code EPERM")
                || (line.contains("EPERM") && line.contains("npm-cache"))
        })
    }
}

enum WaitOutcome {
    Exited(Option<std::process::ExitStatus>),
    Stopped { shutdown: bool },
}

enum SyncOutcome {
    Done(bool),
    Stopped { shutdown: bool },
}

/// Wait for a supervised child while still honouring Stop and Shutdown.
async fn wait_or_stop(
    child: &mut AsyncGroupChild,
    commands: &mut UnboundedReceiver<Command>,
) -> WaitOutcome {
    let wait = child.wait();
    tokio::pin!(wait);
    loop {
        tokio::select! {
            status = &mut wait => return WaitOutcome::Exited(status.ok()),
            command = commands.recv() => match command {
                Some(Command::Stop) => return WaitOutcome::Stopped { shutdown: false },
                Some(Command::Shutdown) | None => {
                    return WaitOutcome::Stopped { shutdown: true };
                }
                Some(Command::Start { .. }) => {
                    // The window disables Start while a child is live; a
                    // queued duplicate is ignored.
                }
            },
        }
    }
}

/// Run the repository's installer to link this checkout's bundles into the
/// web profile. Its output reaches the app log; Stop kills the whole tree.
async fn sync_pack(
    root: &Path,
    script: &Path,
    home: &Path,
    npm_cache: &Path,
    commands: &mut UnboundedReceiver<Command>,
    events: &Sender<Event>,
    generation: u64,
) -> SyncOutcome {
    let mut command = installer_command(script, home, npm_cache);
    command
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut group = command.group();
    #[cfg(windows)]
    group.creation_flags(CREATE_NO_WINDOW);
    group.kill_on_drop(true);
    let mut child = match group.spawn() {
        Ok(child) => child,
        Err(error) => {
            let _ = events.send(Event::Output {
                generation,
                line: format!("vn-code: could not start the pack installer: {error}"),
                stderr: true,
            });
            return SyncOutcome::Done(false);
        }
    };
    if let Some(stdout) = child.inner().stdout.take() {
        forward_lines(stdout, root, events, generation, false, None);
    }
    if let Some(stderr) = child.inner().stderr.take() {
        forward_lines(stderr, root, events, generation, true, None);
    }
    match wait_or_stop(&mut child, commands).await {
        WaitOutcome::Exited(status) => {
            SyncOutcome::Done(status.is_some_and(|status| status.success()))
        }
        WaitOutcome::Stopped { shutdown } => {
            let _ = child.kill().await;
            let _ = events.send(Event::Stopped { generation });
            SyncOutcome::Stopped { shutdown }
        }
    }
}

fn launcher_command(
    root: &Path,
    script: &Path,
    port: Option<u16>,
    home: Option<&Path>,
    npm_cache: &Path,
) -> ProcessCommand {
    #[cfg(windows)]
    {
        let _ = root;
        let mut command = ProcessCommand::new("powershell.exe");
        command
            .env("npm_config_cache", npm_cache)
            .arg("-NoProfile")
            .arg("-ExecutionPolicy")
            .arg("Bypass")
            .arg("-File")
            .arg(script);
        if let Some(home) = home {
            command.arg("-DshHome").arg(home);
        }
        if let Some(port) = port {
            command.arg("-Port").arg(port.to_string());
        }
        command
    }
    #[cfg(not(windows))]
    {
        let _ = root;
        let mut command = ProcessCommand::new("sh");
        command.env("npm_config_cache", npm_cache).arg(script);
        if let Some(home) = home {
            command.arg("-DshHome").arg(home);
        }
        if let Some(port) = port {
            command.arg("-Port").arg(port.to_string());
        }
        command
    }
}

fn installer_command(script: &Path, home: &Path, npm_cache: &Path) -> ProcessCommand {
    #[cfg(windows)]
    {
        let mut command = ProcessCommand::new("powershell.exe");
        command
            .env("npm_config_cache", npm_cache)
            .arg("-NoProfile")
            .arg("-ExecutionPolicy")
            .arg("Bypass")
            .arg("-File")
            .arg(script)
            .arg("-DshHome")
            .arg(home)
            .arg("-ProfileName")
            .arg("web")
            .arg("-Force")
            .arg("-NoPause");
        command
    }
    #[cfg(not(windows))]
    {
        let mut command = ProcessCommand::new("sh");
        command
            .env("npm_config_cache", npm_cache)
            .arg(script)
            .arg("-DshHome")
            .arg(home)
            .arg("-ProfileName")
            .arg("web")
            .arg("-Force")
            .arg("-NoPause");
        command
    }
}

/// The harness home `run-web` will select, following the same ladder: an
/// inherited DSH_HOME, then the portable `<repo>/.vncode/home`, then `~/.dsh`.
/// `None` leaves the choice to run-web's own platform fallback.
fn resolve_home(root: &Path) -> Option<PathBuf> {
    if let Some(home) = std::env::var_os("DSH_HOME")
        && !home.to_string_lossy().trim().is_empty()
    {
        return Some(PathBuf::from(home));
    }
    let portable = root.join(".vncode");
    if portable.join("PORTABLE").exists() || portable.join("home").exists() {
        return Some(portable.join("home"));
    }
    std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
        })
        .map(|home| home.join(".dsh"))
}

struct RepoPackage {
    name: String,
    dir: PathBuf,
}

fn repo_packages(root: &Path) -> Vec<RepoPackage> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir(root.join("packages")) else {
        return found;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        let Ok(text) = std::fs::read_to_string(dir.join("package.json")) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if value.get("dsh").and_then(|dsh| dsh.get("bundle")).is_none() {
            continue;
        }
        let Some(name) = value.get("name").and_then(Value::as_str) else {
            continue;
        };
        found.push(RepoPackage {
            name: name.to_string(),
            dir,
        });
    }
    found.sort_by(|left, right| left.name.cmp(&right.name));
    found
}

/// True when the web profile either does not list this checkout's bundles or
/// resolves them somewhere other than this checkout's `packages/` directory.
/// A live link into this checkout is what makes a code edit apply on restart;
/// a link to a different tree (or a dangling one) loads stale code or nothing.
fn profile_needs_sync(root: &Path, home: &Path) -> bool {
    let packages = repo_packages(root);
    if packages.is_empty() {
        return false;
    }
    let profile_dir = home.join("profiles").join("web");
    let Ok(manifest) = std::fs::read_to_string(profile_dir.join("package.json")) else {
        return true;
    };
    let Ok(value) = serde_json::from_str::<Value>(&manifest) else {
        return true;
    };
    let bundles: Vec<&str> = value
        .pointer("/dsh/profile/bundles")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    for package in &packages {
        if !bundles.contains(&package.name.as_str()) {
            return true;
        }
        let installed = node_modules_path(&profile_dir, &package.name);
        if !installed.exists() {
            return true;
        }
        let (Ok(installed), Ok(expected)) = (
            std::fs::canonicalize(&installed),
            std::fs::canonicalize(&package.dir),
        ) else {
            return true;
        };
        if !same_path(&installed, &expected) {
            return true;
        }
    }
    false
}

fn node_modules_path(profile_dir: &Path, name: &str) -> PathBuf {
    let mut path = profile_dir.join("node_modules");
    for part in name.split('/') {
        path.push(part);
    }
    path
}

fn same_path(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        left.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&right.as_os_str().to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

fn forward_lines<R>(
    reader: R,
    _root: &Path,
    events: &Sender<Event>,
    generation: u64,
    stderr: bool,
    capture: Option<OutputCapture>,
) -> tokio::task::JoinHandle<()>
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    let events = events.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(raw)) = lines.next_line().await {
            let clean = strip_ansi(&raw);
            if let Some(capture) = &capture {
                capture.push(&clean);
            }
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
    })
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

    #[test]
    fn a_blocked_npm_cache_is_recognised() {
        let blocked = OutputCapture::default();
        blocked.push("npm error code EPERM");
        blocked.push(
            "npm error path C:\\Users\\x\\AppData\\Local\\npm-cache\\_cacache\\tmp\\a5f09a19",
        );
        assert!(blocked.npm_cache_blocked());

        let clean = OutputCapture::default();
        clean.push("web harness ready at http://127.0.0.1:3080/");
        assert!(!clean.npm_cache_blocked());
    }
}
