//! The web-harness supervisor thread.
//!
//! The app owns the DSH web process directly. It synchronizes the web profile
//! from this checkout in Rust, finds the pinned DSH package and the machine's
//! Node, runs `node <dsh>/lib/bin.js web --no-open`, reads the ready line, opens
//! the loopback URL in Chrome (or the default browser), and stops the whole
//! process tree. No PowerShell, cmd, npm shim or repository script is involved.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};

use command_group::{AsyncCommandGroup, AsyncGroupChild};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as ProcessCommand;
use tokio::sync::mpsc::{self as tokio_mpsc, UnboundedReceiver, UnboundedSender};
use vn_platform::paths::Paths;

use crate::profile;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// A command from the window to the web-harness thread.
pub(crate) enum Command {
    /// Start DSH's web profile. `generation` tags every resulting event.
    Start { generation: u64, port: Option<u16> },
    /// Kill the DSH process tree.
    Stop,
    /// Kill the DSH process tree and exit the supervisor thread.
    Shutdown,
}

/// An event from the web-harness thread to the window.
pub(crate) enum Event {
    /// The DSH web process was spawned.
    Started {
        generation: u64,
        pid: u32,
        version: String,
        repo: String,
        runtime: String,
    },
    /// One sanitised line of DSH output.
    Output {
        generation: u64,
        line: String,
        stderr: bool,
    },
    /// DSH printed its loopback address. The token is not included.
    Address { generation: u64, address: String },
    /// The live launch credential for the in-memory web-attach handoff. It is
    /// never logged, displayed or written to disk.
    Attach {
        generation: u64,
        address: String,
        token: String,
    },
    /// The resolved DSH home.
    Home { generation: u64, home: String },
    /// DSH exited naturally.
    Exited {
        generation: u64,
        success: bool,
        code: Option<i32>,
    },
    /// A start or stop operation failed.
    Error {
        generation: Option<u64>,
        message: String,
    },
    /// A DSH process was stopped by this supervisor.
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
    /// Start the supervisor thread. It owns its own Tokio runtime and the DSH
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

impl Drop for WebWorker {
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
                message: format!("cannot build the web-harness thread: {error}"),
            });
            return;
        }
    };

    runtime.block_on(async move {
        while let Some(command) = commands.recv().await {
            match command {
                Command::Start { generation, port } => {
                    if run_one(generation, port, &paths, &mut commands, &events).await {
                        break;
                    }
                }
                Command::Stop => {}
                Command::Shutdown => break,
            }
        }
    });
}

/// Run one DSH web process until it exits or is stopped. Returns `true` when
/// the outer supervisor should shut down.
async fn run_one(
    generation: u64,
    port: Option<u16>,
    paths: &Paths,
    commands: &mut UnboundedReceiver<Command>,
    events: &Sender<Event>,
) -> bool {
    let Some(root) = repository_root() else {
        send_error(
            events,
            Some(generation),
            "cannot find the vn-code checkout (needed for .dsh-version.json and packages/)",
        );
        return false;
    };
    let Some(version) = read_pinned_dsh(&root) else {
        send_error(
            events,
            Some(generation),
            "cannot read the pinned DSH version from .dsh-version.json",
        );
        return false;
    };
    let Some(home) = resolve_home(&root, paths) else {
        send_error(
            events,
            Some(generation),
            "cannot resolve the DSH home (set DSH_HOME, or ensure HOME/USERPROFILE is set)",
        );
        return false;
    };
    let _ = events.send(Event::Home {
        generation,
        home: home.display().to_string(),
    });

    match profile::sync(&root, &home) {
        Ok(report) => {
            for line in report.lines {
                let _ = events.send(Event::Output {
                    generation,
                    line,
                    stderr: false,
                });
            }
        }
        Err(error) => {
            send_error(
                events,
                Some(generation),
                &format!("web profile sync failed: {error}"),
            );
            return false;
        }
    }

    let Some(node) = find_node() else {
        send_error(
            events,
            Some(generation),
            "Node.js was not found. Install Node.js or set DSH_NODE_EXECUTABLE, then start again.",
        );
        return false;
    };

    let dsh_dir = if let Some(found) = find_dsh_install(&root, &version, paths) {
        found
    } else {
        match provision_dsh(&node, &version, paths, commands, events, generation).await {
            ProvisionOutcome::Ready(dir) => dir,
            ProvisionOutcome::Stopped { shutdown } => return shutdown,
            ProvisionOutcome::Failed => return false,
        }
    };
    let bin = dsh_dir.join("lib").join("bin.js");
    if !bin.is_file() {
        send_error(
            events,
            Some(generation),
            &format!("the DSH package at {} has no lib/bin.js", dsh_dir.display()),
        );
        return false;
    }

    let mut command = ProcessCommand::new(&node);
    command.arg(&bin).arg("web").arg("--no-open");
    if let Some(port) = port {
        command.arg("--port").arg(port.to_string());
    }
    command
        .current_dir(&root)
        .env("DSH_HOME", &home)
        .env("npm_config_cache", paths.cache_dir.join("npm-cache"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    // The creation flags belong to command-group's builder, not to the
    // `Command`. Its `spawn` always ORs in CREATE_SUSPENDED and resumes the
    // child thread after assigning it to the job object. Keep the flag on the
    // builder so this GUI-subsystem app does not open a console window, and
    // keep kill-on-drop so the whole tree dies if the child is dropped.
    let mut group = command.group();
    #[cfg(windows)]
    group.creation_flags(CREATE_NO_WINDOW);
    group.kill_on_drop(true);

    let mut child = match group.spawn() {
        Ok(child) => child,
        Err(error) => {
            send_error(
                events,
                Some(generation),
                &format!("could not start DSH with {}: {error}", node.display()),
            );
            return false;
        }
    };
    let pid = child.id().unwrap_or(0);
    let _ = events.send(Event::Started {
        generation,
        pid,
        version,
        repo: root.display().to_string(),
        runtime: dsh_dir.display().to_string(),
    });

    let browser_opened = Arc::new(AtomicBool::new(false));
    let mut readers = Vec::new();
    if let Some(stdout) = child.inner().stdout.take() {
        readers.push(forward_lines(
            stdout,
            events,
            generation,
            false,
            Some(browser_opened),
        ));
    }
    if let Some(stderr) = child.inner().stderr.take() {
        readers.push(forward_lines(stderr, events, generation, true, None));
    }

    match wait_or_stop(&mut child, commands).await {
        WaitOutcome::Exited(status) => {
            for reader in readers {
                let _ = reader.await;
            }
            if let Some(status) = status {
                let _ = events.send(Event::Exited {
                    generation,
                    success: status.success(),
                    code: status.code(),
                });
            }
            false
        }
        WaitOutcome::Stopped { shutdown } => {
            let _ = child.kill().await;
            for reader in readers {
                let _ = reader.await;
            }
            let _ = events.send(Event::Stopped { generation });
            shutdown
        }
    }
}

enum WaitOutcome {
    Exited(Option<std::process::ExitStatus>),
    Stopped { shutdown: bool },
}

enum ProvisionOutcome {
    Ready(PathBuf),
    Stopped { shutdown: bool },
    Failed,
}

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
                    // The window disables Start while a process is live; a
                    // queued duplicate is ignored.
                }
            },
        }
    }
}

/// Install the pinned DSH package into the app's own runtime directory using
/// the Node runtime's npm CLI directly. This runs only when no matching DSH
/// installation exists on the machine; normal starts never run npm.
async fn provision_dsh(
    node: &Path,
    version: &str,
    paths: &Paths,
    commands: &mut UnboundedReceiver<Command>,
    events: &Sender<Event>,
    generation: u64,
) -> ProvisionOutcome {
    let _ = events.send(Event::Output {
        generation,
        line: format!(
            "DSH {version} is not installed; installing it into the app runtime (one time)"
        ),
        stderr: false,
    });
    let Some(npm_cli) = find_npm_cli(node) else {
        send_error(
            events,
            Some(generation),
            "cannot find npm-cli.js next to Node; install the pinned DSH package or set DSH_INSTALL_DIR",
        );
        return ProvisionOutcome::Failed;
    };
    let prefix = paths
        .data_dir
        .join("runtime")
        .join(format!("dsh-{version}"));
    let cache = paths.cache_dir.join("npm-cache");
    for directory in [&prefix, &cache] {
        if let Err(error) = std::fs::create_dir_all(directory) {
            send_error(
                events,
                Some(generation),
                &format!("cannot create {}: {error}", directory.display()),
            );
            return ProvisionOutcome::Failed;
        }
    }

    let mut command = ProcessCommand::new(node);
    command
        .arg(&npm_cli)
        .arg("install")
        .arg("--prefix")
        .arg(&prefix)
        .arg("--no-audit")
        .arg("--no-fund")
        .arg("--loglevel=error")
        .arg(format!("@deepseek-ai/dsh@{version}"));
    command
        .current_dir(&prefix)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    clean_npm_environment(&mut command, &cache);
    let mut group = command.group();
    #[cfg(windows)]
    group.creation_flags(CREATE_NO_WINDOW);
    group.kill_on_drop(true);
    let mut child = match group.spawn() {
        Ok(child) => child,
        Err(error) => {
            send_error(
                events,
                Some(generation),
                &format!("could not start npm to install DSH: {error}"),
            );
            return ProvisionOutcome::Failed;
        }
    };
    let mut readers = Vec::new();
    if let Some(stdout) = child.inner().stdout.take() {
        readers.push(forward_lines(stdout, events, generation, false, None));
    }
    if let Some(stderr) = child.inner().stderr.take() {
        readers.push(forward_lines(stderr, events, generation, true, None));
    }
    match wait_or_stop(&mut child, commands).await {
        WaitOutcome::Exited(status) => {
            for reader in readers {
                let _ = reader.await;
            }
            if status.is_some_and(|status| status.success()) {
                let candidate = prefix.join("node_modules").join("@deepseek-ai").join("dsh");
                if dsh_matches(&candidate, version) {
                    return ProvisionOutcome::Ready(candidate);
                }
                send_error(
                    events,
                    Some(generation),
                    &format!(
                        "npm finished but {} is not DSH {version}",
                        candidate.display()
                    ),
                );
            } else {
                send_error(
                    events,
                    Some(generation),
                    "installing the pinned DSH package failed; see the log above",
                );
            }
            ProvisionOutcome::Failed
        }
        WaitOutcome::Stopped { shutdown } => {
            let _ = child.kill().await;
            for reader in readers {
                let _ = reader.await;
            }
            let _ = events.send(Event::Stopped { generation });
            ProvisionOutcome::Stopped { shutdown }
        }
    }
}

fn clean_npm_environment(command: &mut ProcessCommand, cache: &Path) {
    for (key, _) in std::env::vars_os() {
        let Some(text) = key.to_str() else {
            continue;
        };
        let lower = text.to_ascii_lowercase();
        if lower.starts_with("npm_config_")
            || lower.starts_with("npm_package_")
            || lower.starts_with("npm_lifecycle_")
            || matches!(
                lower.as_str(),
                "npm_command" | "npm_execpath" | "npm_node_execpath"
            )
        {
            command.env_remove(&key);
        }
    }
    command.env("npm_config_cache", cache);
}

fn find_npm_cli(node: &Path) -> Option<PathBuf> {
    let directory = node.parent()?;
    let direct = directory
        .join("node_modules")
        .join("npm")
        .join("bin")
        .join("npm-cli.js");
    if direct.is_file() {
        return Some(direct);
    }
    #[cfg(not(windows))]
    {
        let mut candidates = Vec::new();
        if let Some(prefix) = directory.parent() {
            candidates.push(
                prefix
                    .join("lib")
                    .join("node_modules")
                    .join("npm")
                    .join("bin")
                    .join("npm-cli.js"),
            );
        }
        candidates.push(PathBuf::from("/usr/lib/node_modules/npm/bin/npm-cli.js"));
        candidates.push(PathBuf::from(
            "/usr/local/lib/node_modules/npm/bin/npm-cli.js",
        ));
        if let Some(found) = candidates.into_iter().find(|candidate| candidate.is_file()) {
            return Some(found);
        }
    }
    None
}

fn find_node() -> Option<PathBuf> {
    for key in ["DSH_NODE_EXECUTABLE", "NODE_EXE", "NODE"] {
        if let Some(value) = std::env::var_os(key) {
            let candidate = PathBuf::from(value);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Some(path) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&path) {
            for name in node_names() {
                let candidate = directory.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    standard_node_paths()
        .into_iter()
        .find(|candidate| candidate.is_file())
}

#[cfg(windows)]
fn node_names() -> &'static [&'static str] {
    &["node.exe"]
}

#[cfg(not(windows))]
fn node_names() -> &'static [&'static str] {
    &["node"]
}

fn standard_node_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    #[cfg(windows)]
    {
        for key in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(base) = std::env::var_os(key) {
                paths.push(PathBuf::from(base).join("nodejs").join("node.exe"));
            }
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            paths.push(
                PathBuf::from(local)
                    .join("Programs")
                    .join("nodejs")
                    .join("node.exe"),
            );
        }
    }
    #[cfg(not(windows))]
    {
        for path in [
            "/usr/local/bin/node",
            "/usr/bin/node",
            "/opt/homebrew/bin/node",
        ] {
            paths.push(PathBuf::from(path));
        }
    }
    paths
}

fn find_dsh_install(root: &Path, version: &str, paths: &Paths) -> Option<PathBuf> {
    let mut direct = Vec::new();
    if let Some(value) = std::env::var_os("DSH_INSTALL_DIR") {
        direct.push(PathBuf::from(value));
    }
    direct.push(
        paths
            .data_dir
            .join("runtime")
            .join(format!("dsh-{version}"))
            .join("node_modules")
            .join("@deepseek-ai")
            .join("dsh"),
    );
    direct.push(root.join("node_modules").join("@deepseek-ai").join("dsh"));
    if let Some(appdata) = std::env::var_os("APPDATA") {
        direct.push(
            PathBuf::from(appdata)
                .join("npm")
                .join("node_modules")
                .join("@deepseek-ai")
                .join("dsh"),
        );
    }
    for candidate in direct {
        if dsh_matches(&candidate, version) {
            return Some(candidate);
        }
    }
    for cache in npx_cache_roots(paths) {
        let Ok(entries) = std::fs::read_dir(&cache) else {
            continue;
        };
        for entry in entries.flatten() {
            let candidate = entry
                .path()
                .join("node_modules")
                .join("@deepseek-ai")
                .join("dsh");
            if dsh_matches(&candidate, version) {
                return Some(candidate);
            }
        }
    }
    None
}

fn dsh_matches(directory: &Path, version: &str) -> bool {
    let Ok(text) = std::fs::read_to_string(directory.join("package.json")) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return false;
    };
    value.get("name").and_then(Value::as_str) == Some("@deepseek-ai/dsh")
        && value.get("version").and_then(Value::as_str) == Some(version)
}

fn npx_cache_roots(paths: &Paths) -> Vec<PathBuf> {
    let mut roots = vec![paths.cache_dir.join("npm-cache").join("_npx")];
    #[cfg(windows)]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            roots.push(PathBuf::from(local).join("npm-cache").join("_npx"));
        }
    }
    #[cfg(not(windows))]
    {
        roots.push(paths.home.join(".npm").join("_npx"));
    }
    roots
}

pub(crate) fn repository_root() -> Option<PathBuf> {
    let mut starts = Vec::new();
    if let Some(value) = std::env::var_os("VNCODE_REPO")
        && !value.to_string_lossy().trim().is_empty()
    {
        starts.push(PathBuf::from(value));
    }
    if let Ok(current) = std::env::current_dir() {
        starts.push(current);
    }
    if let Ok(executable) = std::env::current_exe()
        && let Some(parent) = executable.parent()
    {
        starts.push(parent.to_path_buf());
    }
    if let Some(parent) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        starts.push(parent.to_path_buf());
    }
    for start in starts {
        for candidate in start.ancestors() {
            if candidate.join(".dsh-version.json").is_file() && candidate.join("packages").is_dir()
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

/// The harness home the app uses, mirroring `scripts/run-web`: an inherited
/// DSH_HOME, then the portable `<repo>/.vncode/home`, then `~/.dsh`.
pub(crate) fn resolve_home(root: &Path, paths: &Paths) -> Option<PathBuf> {
    if let Some(value) = std::env::var_os("DSH_HOME")
        && !value.to_string_lossy().trim().is_empty()
    {
        return Some(PathBuf::from(value));
    }
    let portable = root.join(".vncode");
    if portable.join("PORTABLE").exists() || portable.join("home").exists() {
        return Some(portable.join("home"));
    }
    if paths.home.as_os_str().is_empty() {
        return None;
    }
    Some(paths.home.join(".dsh"))
}

fn send_error(events: &Sender<Event>, generation: Option<u64>, message: &str) {
    let _ = events.send(Event::Error {
        generation,
        message: message.to_string(),
    });
}

struct OutputChannel {
    events: Sender<Event>,
    generation: u64,
    stderr: bool,
    open_browser: Option<Arc<AtomicBool>>,
}

fn forward_lines<R>(
    reader: R,
    events: &Sender<Event>,
    generation: u64,
    stderr: bool,
    open_browser: Option<Arc<AtomicBool>>,
) -> tokio::task::JoinHandle<()>
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    let channel = OutputChannel {
        events: events.clone(),
        generation,
        stderr,
        open_browser,
    };
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(raw)) = lines.next_line().await {
            let clean = strip_ansi(&raw);
            if let Some(url) = ready_url(&clean) {
                if let Some(address) = ready_address(&clean) {
                    let _ = channel.events.send(Event::Address {
                        generation: channel.generation,
                        address: address.clone(),
                    });
                    if url.starts_with("http://")
                        && is_loopback_url(&url)
                        && let Some(token) = token_from_url(&url)
                    {
                        let _ = channel.events.send(Event::Attach {
                            generation: channel.generation,
                            address,
                            token,
                        });
                    }
                }
                if let Some(opened) = &channel.open_browser {
                    if is_loopback_url(&url) {
                        if !opened.swap(true, Ordering::SeqCst) {
                            let (line, is_error) = match open_in_browser(&url) {
                                Ok(browser) => (format!("opened the harness in {browser}"), false),
                                Err(error) => (format!("could not open a browser: {error}"), true),
                            };
                            let _ = channel.events.send(Event::Output {
                                generation: channel.generation,
                                line,
                                stderr: is_error,
                            });
                        }
                    } else {
                        let _ = channel.events.send(Event::Output {
                            generation: channel.generation,
                            line: "refused to open a non-loopback harness URL".to_string(),
                            stderr: true,
                        });
                    }
                }
            }
            if channel
                .events
                .send(Event::Output {
                    generation: channel.generation,
                    line: redact_tokens(&clean),
                    stderr: channel.stderr,
                })
                .is_err()
            {
                break;
            }
        }
    })
}

fn ready_url(line: &str) -> Option<String> {
    let marker = "dsh web:";
    let start = line.find(marker)? + marker.len();
    let url = line[start..].split_whitespace().next()?;
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return None;
    }
    Some(
        url.trim_end_matches(['.', ',', ')', ']', '"', '\''])
            .to_string(),
    )
}

fn ready_address(line: &str) -> Option<String> {
    ready_url(line).map(|url| origin_of(&url))
}

fn token_from_url(url: &str) -> Option<String> {
    let (_, query) = url.split_once('?')?;
    query.split('&').find_map(|pair| {
        let (name, value) = pair.split_once('=')?;
        (name == "token" && !value.is_empty()).then(|| value.to_string())
    })
}

fn origin_of(url: &str) -> String {
    url.split('?').next().unwrap_or(url).to_string()
}

fn is_loopback_url(url: &str) -> bool {
    let rest = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"));
    let Some(rest) = rest else {
        return false;
    };
    let authority = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or(rest)
        .rsplit('@')
        .next()
        .unwrap_or(rest);
    let host = if let Some(inner) = authority.strip_prefix('[') {
        inner.split(']').next().unwrap_or("")
    } else {
        authority.split(':').next().unwrap_or("")
    };
    host.eq_ignore_ascii_case("localhost")
        || host == "::1"
        || host
            .parse::<std::net::Ipv4Addr>()
            .is_ok_and(|address| address.is_loopback())
}

fn open_in_browser(url: &str) -> Result<String, String> {
    #[cfg(windows)]
    {
        if let Some(chrome) = find_chrome() {
            spawn_detached(&chrome, &[url])?;
            return Ok("Google Chrome".to_string());
        }
        spawn_detached("rundll32.exe", &["url.dll,FileProtocolHandler", url])?;
        Ok("the default browser".to_string())
    }
    #[cfg(target_os = "macos")]
    {
        spawn_detached("open", &[url])?;
        Ok("the default browser".to_string())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        spawn_detached("xdg-open", &[url])?;
        Ok("the default browser".to_string())
    }
}

fn spawn_detached(program: impl AsRef<std::ffi::OsStr>, args: &[&str]) -> Result<(), String> {
    std::process::Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(windows)]
fn find_chrome() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&path) {
            let candidate = directory.join("chrome.exe");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let mut candidates = Vec::new();
    for key in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(base) = std::env::var_os(key) {
            candidates.push(
                PathBuf::from(base)
                    .join("Google")
                    .join("Chrome")
                    .join("Application")
                    .join("chrome.exe"),
            );
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local)
                .join("Google")
                .join("Chrome")
                .join("Application")
                .join("chrome.exe"),
        );
    }
    candidates.into_iter().find(|candidate| candidate.is_file())
}

/// Remove ANSI CSI sequences so DSH output is legible in the app log.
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
/// carries only the loopback origin; the browser receives the token-bearing
/// URL directly from this worker.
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
    fn the_ready_url_keeps_its_token_for_the_browser() {
        let line = "dsh web: http://127.0.0.1:3080/?token=secret-token (LAN: 192.168.1.2)";
        assert_eq!(
            ready_url(line),
            Some("http://127.0.0.1:3080/?token=secret-token".to_string())
        );
    }

    #[test]
    fn the_launch_token_is_read_without_its_other_query_fields() {
        assert_eq!(
            token_from_url("http://127.0.0.1:3080/?token=secret-token&x=1").as_deref(),
            Some("secret-token")
        );
        assert_eq!(token_from_url("http://127.0.0.1:3080/"), None);
        assert_eq!(token_from_url("http://127.0.0.1:3080/?token="), None);
    }

    #[test]
    fn only_loopback_urls_are_opened() {
        assert!(is_loopback_url("http://127.0.0.1:3080/?token=x"));
        assert!(is_loopback_url("http://localhost:3080/"));
        assert!(is_loopback_url("http://[::1]:3080/"));
        assert!(!is_loopback_url("http://192.168.1.2:3080/"));
        assert!(!is_loopback_url("file:///C:/temp/x"));
    }

    #[test]
    fn ansi_sequences_are_stripped() {
        let line = "\u{1b}[32mDSH_HOME: C:\\harness (this folder)\u{1b}[0m";
        assert_eq!(strip_ansi(line), "DSH_HOME: C:\\harness (this folder)");
    }
}
