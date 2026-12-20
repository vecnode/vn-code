//! The egui window: a thin, non-blocking control surface over the two workers.
//!
//! Nothing here awaits an SDK call, holds a protocol lock, or waits for the web
//! launcher. Each frame drains worker events, reads the lock-free runtime
//! status, draws the Runtime page and its modals, and sends commands. The
//! supervisor threads own all async I/O and the harness process trees.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::TryRecvError;
use std::time::Duration;

use deepseek_harness_sdk::{Notification, ProcessExit, ProcessMonitor, ProcessStatus};
use egui::{
    Align, Color32, Frame, Label, Layout, Margin, RichText, ScrollArea, Stroke, TextEdit,
    TextStyle, Ui,
};
use serde_json::Value;
use vn_core::notice::Notice;
use vn_platform::paths::Paths;
use vn_shell::chrome::{Chrome, FrameOutput, ShellEvent, View};
use vn_shell::meta::AppMeta;
use vn_shell::prefs::Prefs;
use vn_ui::icons::Icon;
use vn_ui::theme::{Palette, palette};

use crate::look;
use crate::web_worker::{Command as WebCommand, Event as WebEvent, WebWorker};
use crate::worker::{Command, Event, Worker};

/// Keep each in-memory diagnostic log bounded.
const LOG_LIMIT: usize = 2_000;
const ACTIVITY_LIMIT: usize = 200;

/// The native app's single page: Log and Setup are modals in the page header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pane {
    Runtime,
}

impl vn_shell::screen::Screen for Pane {
    const ALL: &'static [Self] = &[Self::Runtime];

    fn slug(self) -> &'static str {
        "runtime"
    }

    fn label(self) -> &'static str {
        "Runtime"
    }

    fn subtitle(self) -> &'static str {
        "Start the web harness or control a local SDK session."
    }

    fn icon(self) -> Icon {
        Icon::Activity
    }

    fn fills_width(self) -> bool {
        false
    }
}

/// Which local runtime the Start/Stop controls and the main card describe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Target {
    WebHarness,
    SdkSession,
}

impl Target {
    fn label(self) -> &'static str {
        match self {
            Self::WebHarness => "web harness",
            Self::SdkSession => "SDK session",
        }
    }
}

/// An action the page returns to the app after the frame is drawn.
#[derive(Debug, Clone, Copy)]
enum Action {
    Start,
    Stop,
    Resume,
    NewSession,
    SetWorkingDirectory,
    WaitIdle,
    OpenLog,
    OpenSetup,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum WebPhase {
    #[default]
    Stopped,
    Starting,
    Running,
    Exited {
        success: bool,
        code: Option<i32>,
    },
}

impl WebPhase {
    fn is_active(self) -> bool {
        matches!(self, Self::Starting | Self::Running)
    }
}

#[derive(Debug, Clone)]
struct SessionView {
    id: String,
    state: String,
    cwd: Option<String>,
}

#[derive(Debug, Default)]
struct SessionStats {
    events: u64,
    notifications: u64,
    tool_calls: u64,
    last_method: String,
    active_subagents: HashSet<String>,
}

#[derive(Debug, Clone)]
struct ActivityRow {
    kind: String,
    detail: String,
}

struct SdkState {
    runtime_path: String,
    working_dir: String,
    generation: u64,
    busy: bool,
    status: Option<ProcessStatus>,
    pid: Option<u32>,
    version: Option<String>,
    server_name: Option<String>,
    monitor: Option<ProcessMonitor>,
    logs: Vec<String>,
    session_id_field: String,
    cwd_field: String,
    session: Option<SessionView>,
    stats: SessionStats,
    activity: Vec<ActivityRow>,
}

impl SdkState {
    fn new(runtime_path: String, working_dir: String) -> Self {
        Self {
            runtime_path,
            working_dir,
            generation: 0,
            busy: false,
            status: None,
            pid: None,
            version: None,
            server_name: None,
            monitor: None,
            logs: Vec::new(),
            session_id_field: String::new(),
            cwd_field: String::new(),
            session: None,
            stats: SessionStats::default(),
            activity: Vec::new(),
        }
    }

    fn is_running(&self) -> bool {
        self.status.is_some_and(ProcessStatus::is_running)
    }

    fn push_log(&mut self, line: String) {
        if self.logs.len() >= LOG_LIMIT {
            self.logs.remove(0);
        }
        self.logs.push(line);
    }

    fn clear_session(&mut self) {
        self.session = None;
        self.stats = SessionStats::default();
        self.activity.clear();
    }
}

struct WebState {
    generation: u64,
    phase: WebPhase,
    busy: bool,
    pid: Option<u32>,
    version: Option<String>,
    repo: Option<String>,
    runtime: Option<String>,
    home: Option<String>,
    address: Option<String>,
    port: String,
    logs: Vec<String>,
}

impl Default for WebState {
    fn default() -> Self {
        Self {
            generation: 0,
            phase: WebPhase::Stopped,
            busy: false,
            pid: None,
            version: None,
            repo: None,
            runtime: None,
            home: None,
            address: None,
            port: String::new(),
            logs: Vec::new(),
        }
    }
}

impl WebState {
    fn push_log(&mut self, line: String) {
        if self.logs.len() >= LOG_LIMIT {
            self.logs.remove(0);
        }
        self.logs.push(line);
    }
}

/// The native app state, including both supervisor threads.
pub(crate) struct App {
    chrome: Chrome,
    prefs: Prefs,
    sdk_worker: Worker,
    web_worker: WebWorker,
    dsh_home: PathBuf,
    target: Target,
    sdk: SdkState,
    web: WebState,
    log_open: bool,
    setup_open: bool,
    notice: Option<Notice>,
}

impl App {
    /// Build the window state and start the two supervisor threads.
    pub(crate) fn new(meta: AppMeta, prefs: Prefs, paths: Paths) -> Self {
        let runtime_path = std::env::var("DSH_RUNTIME_BIN").unwrap_or_default();
        let working_dir = std::env::current_dir()
            .map(|path| path.display().to_string())
            .unwrap_or_default();
        let dsh_home = paths.data_dir.join("dsh-home");
        // One-time DSH provisioning (only when no matching package exists on
        // the machine) uses npm's CLI directly. Give it a cache this app owns
        // instead of the shared one every other npm process writes.
        let npm_cache = paths.cache_dir.join("npm-cache");
        let npm_cache_error = std::fs::create_dir_all(&npm_cache).err();
        // An executable built inside a DSH-sandboxed Windows workspace carries
        // that workspace's Low mandatory integrity label. Every child it starts
        // inherits the Low token, so neither the app nor DSH can write AppData,
        // TEMP or the harness home. Tell the person before the confusing EPERM.
        let low_integrity = paths.read_only || !writable(&npm_cache);
        let sdk_worker = Worker::spawn(paths.clone());
        let web_worker = WebWorker::spawn(paths);
        let chrome = Chrome::new(meta, Pane::Runtime, prefs.value());
        // If the user already selected an SDK runtime, that is the more
        // specific target; otherwise the web harness is the working default.
        let target = if runtime_path.trim().is_empty() {
            Target::WebHarness
        } else {
            Target::SdkSession
        };
        Self {
            chrome,
            prefs,
            sdk_worker,
            web_worker,
            dsh_home,
            target,
            sdk: SdkState::new(runtime_path, working_dir),
            web: WebState::default(),
            log_open: false,
            setup_open: false,
            notice: if low_integrity {
                Some(Notice::warn(
                    "vn-code cannot write its data folder. If this copy was built inside a \
                     DSH-sandboxed workspace, it inherited a Low integrity label: build with \
                     cargo from the repository root (the repo's .cargo/config.toml puts the \
                     executable in ../.vncode-target) and run that copy.",
                ))
            } else {
                npm_cache_error.map(|error| {
                    Notice::warn(format!("could not create the app npm cache: {error}"))
                })
            },
        }
    }

    fn any_active(&self) -> bool {
        self.sdk.busy || self.sdk.is_running() || self.web.busy || self.web.phase.is_active()
    }

    fn drain_events(&mut self) {
        loop {
            match self.sdk_worker.events.try_recv() {
                Ok(event) => self.accept_sdk(event),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.sdk.busy = false;
                    self.notice = Some(Notice::error("the SDK supervisor stopped"));
                    break;
                }
            }
        }
        loop {
            match self.web_worker.events.try_recv() {
                Ok(event) => self.accept_web(event),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.web.busy = false;
                    self.notice = Some(Notice::error("the web-harness supervisor stopped"));
                    break;
                }
            }
        }
    }

    fn accept_sdk(&mut self, event: Event) {
        match event {
            Event::Started {
                generation,
                pid,
                version,
                server_name,
                monitor,
            } => {
                if generation != self.sdk.generation {
                    return;
                }
                self.sdk.pid = Some(pid);
                self.sdk.version = Some(version.clone());
                self.sdk.server_name = Some(server_name);
                self.sdk.status = Some(monitor.status());
                self.sdk.monitor = Some(monitor);
                self.sdk.busy = false;
                self.sdk.clear_session();
                self.sdk
                    .push_log(format!("runtime started: pid {pid}, dsh {version}"));
            }
            Event::Stderr { generation, line } => {
                if generation == self.sdk.generation {
                    self.sdk.push_log(format!("stderr: {line}"));
                }
            }
            Event::Exited { generation, exit } => {
                if generation == self.sdk.generation {
                    self.sdk.status = Some(ProcessStatus::Exited(exit));
                    self.sdk.push_log(exit_line(exit));
                }
            }
            Event::Session {
                generation,
                session_id,
                cwd,
                state,
            } => {
                if generation != self.sdk.generation {
                    return;
                }
                self.sdk.session_id_field = session_id.clone();
                self.sdk.cwd_field = cwd.clone().unwrap_or_default();
                self.sdk.session = Some(SessionView {
                    id: session_id.clone(),
                    state,
                    cwd,
                });
                self.sdk.stats = SessionStats::default();
                self.sdk.activity.clear();
                self.sdk.busy = false;
                self.sdk.push_log(format!("session active: {session_id}"));
            }
            Event::Cwd { generation, cwd } => {
                if generation != self.sdk.generation {
                    return;
                }
                self.sdk.cwd_field = cwd.clone();
                if let Some(session) = self.sdk.session.as_mut() {
                    session.cwd = Some(cwd);
                }
                self.sdk.busy = false;
            }
            Event::Notification {
                generation,
                session_id,
                notification,
            } => {
                if generation == self.sdk.generation {
                    self.record_notification(session_id, notification);
                }
            }
            Event::WaitDone { generation } => {
                if generation == self.sdk.generation {
                    self.sdk.busy = false;
                    self.sdk.push_log("wait: session tree is idle".to_string());
                }
            }
            Event::Error {
                generation,
                message,
            } => {
                if generation.is_none() || generation == Some(self.sdk.generation) {
                    self.notice = Some(Notice::error(message.clone()));
                    self.sdk.push_log(format!("error: {message}"));
                    self.sdk.busy = false;
                }
            }
            Event::Stopped { generation } => {
                if generation == self.sdk.generation {
                    self.sdk.busy = false;
                    self.sdk.clear_session();
                    self.sdk.push_log("runtime stopped".to_string());
                }
            }
        }
    }

    fn accept_web(&mut self, event: WebEvent) {
        match event {
            WebEvent::Started {
                generation,
                pid,
                version,
                repo,
                runtime,
            } => {
                if generation != self.web.generation {
                    return;
                }
                self.web.phase = WebPhase::Starting;
                self.web.busy = false;
                self.web.pid = Some(pid);
                self.web.version = Some(version.clone());
                self.web.repo = Some(repo);
                self.web.runtime = Some(runtime);
                self.web
                    .push_log(format!("web harness starting: pid {pid}, dsh {version}"));
            }
            WebEvent::Output {
                generation,
                line,
                stderr,
            } => {
                if generation == self.web.generation {
                    if stderr {
                        self.web.push_log(format!("stderr: {line}"));
                    } else {
                        self.web.push_log(line);
                    }
                }
            }
            WebEvent::Address {
                generation,
                address,
            } => {
                if generation == self.web.generation {
                    self.web.address = Some(address.clone());
                    self.web.phase = WebPhase::Running;
                    self.web.push_log(format!("web harness ready at {address}"));
                }
            }
            WebEvent::Home { generation, home } => {
                if generation == self.web.generation {
                    self.web.home = Some(home);
                }
            }
            WebEvent::Exited {
                generation,
                success,
                code,
            } => {
                if generation == self.web.generation {
                    self.web.phase = WebPhase::Exited { success, code };
                    self.web.busy = false;
                    self.web.push_log(format!(
                        "web harness exited: {}, {}",
                        code_text(code),
                        if success { "success" } else { "not clean" }
                    ));
                }
            }
            WebEvent::Error {
                generation,
                message,
            } => {
                if generation.is_none() || generation == Some(self.web.generation) {
                    self.notice = Some(Notice::error(message.clone()));
                    self.web.push_log(format!("error: {message}"));
                    self.web.busy = false;
                    self.web.phase = WebPhase::Stopped;
                    self.web.address = None;
                }
            }
            WebEvent::Stopped { generation } => {
                if generation == self.web.generation {
                    self.web.busy = false;
                    self.web.phase = WebPhase::Stopped;
                    self.web.address = None;
                    self.web.push_log("web harness stopped".to_string());
                }
            }
        }
    }

    fn refresh_status(&mut self) {
        if let Some(monitor) = &self.sdk.monitor {
            self.sdk.status = Some(monitor.status());
        }
    }

    fn start_sdk(&mut self) {
        if self.any_active() {
            return;
        }
        self.sdk.generation = self.sdk.generation.wrapping_add(1);
        self.sdk.busy = true;
        self.notice = None;
        self.sdk.monitor = None;
        self.sdk.status = None;
        self.sdk.pid = None;
        self.sdk.version = None;
        self.sdk.server_name = None;
        self.sdk.logs.clear();
        self.sdk.clear_session();
        if !self.sdk_worker.send(Command::Start {
            generation: self.sdk.generation,
            runtime_path: self.sdk.runtime_path.clone(),
            working_dir: self.sdk.working_dir.clone(),
        }) {
            self.sdk.busy = false;
            self.notice = Some(Notice::error("the SDK supervisor is not running"));
        }
    }

    fn start_web(&mut self) {
        if self.any_active() {
            return;
        }
        let port = self.web.port.trim();
        let port = if port.is_empty() {
            None
        } else {
            match port.parse::<u16>() {
                Ok(0) => None,
                Ok(port) => Some(port),
                Err(_) => {
                    self.notice = Some(Notice::error(
                        "web port must be a number between 1 and 65535",
                    ));
                    return;
                }
            }
        };
        self.web.generation = self.web.generation.wrapping_add(1);
        self.web.busy = true;
        self.notice = None;
        self.web.phase = WebPhase::Starting;
        self.web.pid = None;
        self.web.version = None;
        self.web.repo = None;
        self.web.runtime = None;
        self.web.home = None;
        self.web.address = None;
        self.web.logs.clear();
        if !self.web_worker.send(WebCommand::Start {
            generation: self.web.generation,
            port,
        }) {
            self.web.busy = false;
            self.web.phase = WebPhase::Stopped;
            self.notice = Some(Notice::error("the web-harness supervisor is not running"));
        }
    }

    fn stop_sdk(&mut self) {
        if !self.sdk.busy && !self.sdk.is_running() {
            return;
        }
        self.sdk.busy = true;
        self.notice = None;
        if !self.sdk_worker.send(Command::Stop) {
            self.sdk.busy = false;
            self.notice = Some(Notice::error("the SDK supervisor is not running"));
        }
    }

    fn stop_web(&mut self) {
        if !self.web.busy && !self.web.phase.is_active() {
            return;
        }
        self.web.busy = true;
        self.notice = None;
        if !self.web_worker.send(WebCommand::Stop) {
            self.web.busy = false;
            self.notice = Some(Notice::error("the web-harness supervisor is not running"));
        }
    }

    fn new_session(&mut self) {
        if !self.sdk.is_running() || self.sdk.busy {
            return;
        }
        self.sdk.busy = true;
        self.notice = None;
        self.sdk.clear_session();
        if !self.sdk_worker.send(Command::NewSession) {
            self.sdk.busy = false;
            self.notice = Some(Notice::error("the SDK supervisor is not running"));
        }
    }

    fn resume_session(&mut self) {
        if !self.sdk.is_running() || self.sdk.busy {
            return;
        }
        let session_id = self.sdk.session_id_field.trim().to_string();
        if session_id.is_empty() {
            return;
        }
        self.sdk.busy = true;
        self.notice = None;
        self.sdk.clear_session();
        if !self.sdk_worker.send(Command::ResumeSession { session_id }) {
            self.sdk.busy = false;
            self.notice = Some(Notice::error("the SDK supervisor is not running"));
        }
    }

    fn set_working_directory(&mut self) {
        if !self.sdk.is_running() || self.sdk.busy || self.sdk.session.is_none() {
            return;
        }
        let path = self.sdk.cwd_field.trim();
        if path.is_empty() {
            return;
        }
        self.sdk.busy = true;
        self.notice = None;
        if !self.sdk_worker.send(Command::SetWorkingDir {
            path: path.to_string(),
        }) {
            self.sdk.busy = false;
            self.notice = Some(Notice::error("the SDK supervisor is not running"));
        }
    }

    fn wait_idle(&mut self) {
        if !self.sdk.is_running() || self.sdk.busy || self.sdk.session.is_none() {
            return;
        }
        self.sdk.busy = true;
        self.notice = None;
        if !self.sdk_worker.send(Command::WaitIdle) {
            self.sdk.busy = false;
            self.notice = Some(Notice::error("the SDK supervisor is not running"));
        }
    }

    fn handle(&mut self, action: Action) {
        match action {
            Action::Start => match self.target {
                Target::WebHarness => self.start_web(),
                Target::SdkSession => self.start_sdk(),
            },
            Action::Stop => match self.target {
                Target::WebHarness => self.stop_web(),
                Target::SdkSession => self.stop_sdk(),
            },
            Action::Resume => self.resume_session(),
            Action::NewSession => self.new_session(),
            Action::SetWorkingDirectory => self.set_working_directory(),
            Action::WaitIdle => self.wait_idle(),
            Action::OpenLog => {
                self.log_open = true;
                self.setup_open = false;
            }
            Action::OpenSetup => {
                self.setup_open = true;
                self.log_open = false;
            }
        }
    }

    fn record_notification(&mut self, _session_id: String, notification: Notification) {
        let Some(current_id) = self.sdk.session.as_ref().map(|s| s.id.clone()) else {
            return;
        };
        self.sdk.stats.notifications += 1;
        let method = notification.method.clone();
        self.sdk.stats.last_method = method.clone();

        let (kind, detail) = match method.as_str() {
            "session.status" => {
                if let Some(Ok(status)) = notification.session_status() {
                    if status.session_id == current_id
                        && let Some(session) = self.sdk.session.as_mut()
                    {
                        session.state = status.status.clone();
                    }
                    (method, status.status)
                } else {
                    (method, String::new())
                }
            }
            "session.event" => {
                if let Some(Ok(event)) = notification.session_event() {
                    let event_type = event
                        .event
                        .get("type")
                        .and_then(Value::as_str)
                        .unwrap_or("session.event")
                        .to_string();
                    if event.session_id == current_id {
                        self.sdk.stats.events += 1;
                    }
                    let tools = count_tool_calls(&event.event);
                    self.sdk.stats.tool_calls += tools;
                    let detail = describe_event(&event.event, &event_type, tools);
                    (event_type, detail)
                } else {
                    (method, String::new())
                }
            }
            "subagent.started" => {
                if let Some(Ok(started)) = notification.subagent_started() {
                    self.sdk
                        .stats
                        .active_subagents
                        .insert(started.child_session_id.clone());
                    (method, started.child_session_id)
                } else {
                    (method, String::new())
                }
            }
            "subagent.finished" => {
                if let Some(Ok(finished)) = notification.subagent_finished() {
                    self.sdk
                        .stats
                        .active_subagents
                        .remove(&finished.child_session_id);
                    (
                        method,
                        format!("{} · {}", finished.provider, finished.status),
                    )
                } else {
                    (method, String::new())
                }
            }
            _ => (method, String::new()),
        };

        if self.sdk.activity.len() >= ACTIVITY_LIMIT {
            self.sdk.activity.remove(0);
        }
        self.sdk.activity.push(ActivityRow { kind, detail });
    }

    fn current_status(&self, palette: &Palette) -> (String, Color32) {
        match self.target {
            Target::SdkSession => {
                let (text, color) = sdk_process_state(self.sdk.status, palette);
                (format!("sdk runtime · {text}"), color)
            }
            Target::WebHarness => {
                let (text, color) = web_phase_state(self.web.phase, palette);
                (format!("web harness · {text}"), color)
            }
        }
    }

    fn frame(&mut self, ui: &mut Ui) {
        self.drain_events();
        self.refresh_status();
        // The shared theme leaves egui's grey optional-fill on plain buttons;
        // re-state the palette's surfaces after every chrome theme apply.
        look::apply_controls(ui.ctx());

        let palette = palette(ui.ctx());
        let (status_text, status_color) = self.current_status(&palette);
        let notice = self.notice.clone();
        let switch_enabled = !self.any_active();
        let busy = self.sdk.busy || self.web.busy;

        let view: View<'_, Pane> = View {
            badges: None,
            status: Some(&|ui: &mut Ui| {
                ui.label(RichText::new(&status_text).color(status_color));
            }),
            header_tools: None,
            busy,
            notice,
        };

        let target = &mut self.target;
        let sdk = &mut self.sdk;
        let web = &mut self.web;
        let mut page = PageState {
            target,
            sdk,
            web,
            switch_enabled,
        };
        let output: FrameOutput<Pane, Action> = self
            .chrome
            .show(ui, &view, &mut |ui, pane| page.show(ui, pane));

        for event in output.events {
            if let ShellEvent::DismissNotice = event {
                self.notice = None;
            }
        }
        for action in output.actions {
            self.handle(action);
        }
        // The chrome applies the shared theme at the top of its frame; restore
        // the button fills before the modals and the next frame draw.
        look::apply_controls(ui.ctx());

        self.show_log_modal(ui.ctx());
        self.show_setup_modal(ui.ctx());

        let current_prefs = self.chrome.prefs();
        if current_prefs != *self.prefs.value() {
            self.prefs.set(current_prefs);
            if let Err(error) = self.prefs.save() {
                self.notice = Some(Notice::warn(format!("preferences not saved: {error}")));
            }
        }

        let active =
            self.sdk.busy || self.web.busy || self.sdk.is_running() || self.web.phase.is_active();
        let interval = if self.sdk.busy || self.web.busy {
            Duration::from_millis(100)
        } else if active {
            Duration::from_millis(250)
        } else {
            Duration::from_millis(500)
        };
        ui.ctx().request_repaint_after(interval);
    }

    fn show_log_modal(&mut self, ctx: &egui::Context) {
        if !self.log_open {
            return;
        }
        let palette = palette(ctx);
        let target = self.target;
        let title = format!("Log — {}", target.label());
        let mut open = self.log_open;
        let mut close = false;
        {
            let logs = match target {
                Target::WebHarness => &mut self.web.logs,
                Target::SdkSession => &mut self.sdk.logs,
            };
            // One immutable buffer for the whole log: a read-only TextEdit
            // selects like a terminal (drag or Ctrl+A, then Ctrl+C), and its
            // lines follow the font's row height instead of `item_spacing.y`.
            let lines = logs.len();
            let body = logs.join("\n");
            egui::Window::new(title)
                .open(&mut open)
                .title_frame(Frame::NONE.inner_margin(Margin::symmetric(10, 3)))
                .default_width(820.0)
                .default_height(460.0)
                .resizable(true)
                .show(ctx, |ui| {
                    ui.horizontal(|ui| {
                        if ui
                            .add_enabled(!body.is_empty(), egui::Button::new("Copy all"))
                            .clicked()
                        {
                            ui.ctx().copy_text(body.clone());
                        }
                        if ui.button("Clear").clicked() {
                            logs.clear();
                        }
                        ui.label(
                            RichText::new(format!("{lines} lines"))
                                .small()
                                .color(palette.text_3),
                        );
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            if ui.button("Close").clicked() {
                                close = true;
                            }
                        });
                    });
                    ui.separator();
                    ScrollArea::vertical()
                        .id_salt("vn-code-log-scroll")
                        .stick_to_bottom(true)
                        .auto_shrink([false, false])
                        .show(ui, |ui| {
                            if logs.is_empty() {
                                ui.label(
                                    RichText::new("No runtime output yet.").color(palette.text_3),
                                );
                                return;
                            }
                            let mut text = body.as_str();
                            ui.add(
                                TextEdit::multiline(&mut text)
                                    .font(TextStyle::Monospace)
                                    .text_color(palette.text_2)
                                    .frame(
                                        Frame::NONE
                                            .fill(palette.surface_2)
                                            .inner_margin(Margin::symmetric(8, 6)),
                                    )
                                    .desired_width(f32::INFINITY)
                                    .desired_rows(lines)
                                    .interactive(true),
                            );
                        });
                });
        }
        self.log_open = open && !close;
    }

    fn show_setup_modal(&mut self, ctx: &egui::Context) {
        if !self.setup_open {
            return;
        }
        let palette = palette(ctx);
        let target = self.target;
        let title = format!("Setup — {}", target.label());
        let dsh_home = self.dsh_home.clone();
        let mut open = self.setup_open;
        let mut close = false;
        {
            let sdk = &mut self.sdk;
            let web = &mut self.web;
            egui::Window::new(title)
                .open(&mut open)
                .title_frame(Frame::NONE.inner_margin(Margin::symmetric(10, 3)))
                .default_width(560.0)
                .resizable(true)
                .show(ctx, |ui| {
                    match target {
                    Target::SdkSession => {
                        let locked = sdk.busy || sdk.is_running();
                        ui.label(RichText::new("SDK runtime").strong().color(palette.text));
                        ui.label(
                            RichText::new(
                                "The app owns this runtime and its DSH home. On Windows the \
                                 executable must be a direct .exe, not an npm shim.",
                            )
                            .small()
                            .color(palette.text_3),
                        );
                        ui.add_space(8.0);
                        ui.add_enabled_ui(!locked, |ui| {
                            ui.label(
                                RichText::new("Runtime executable").color(palette.text_2),
                            );
                            ui.add(
                                TextEdit::singleline(&mut sdk.runtime_path)
                                    .hint_text("empty: use DSH_RUNTIME_BIN (direct .exe)")
                                    .desired_width(f32::INFINITY),
                            );
                            ui.label(
                                RichText::new("Runtime working directory")
                                    .color(palette.text_2),
                            );
                            ui.add(
                                TextEdit::singleline(&mut sdk.working_dir)
                                    .hint_text("empty: use the process working directory")
                                    .desired_width(f32::INFINITY),
                            );
                        });
                        ui.add_space(8.0);
                        ui.label(
                            RichText::new(format!("Harness home: {}", dsh_home.display()))
                                .small()
                                .color(palette.text_3),
                        );
                        ui.label(
                            RichText::new(
                                "Run stops the owned runtime. Session controls never send a prompt.",
                            )
                            .small()
                            .color(palette.text_4),
                        );
                    }
                    Target::WebHarness => {
                        let web_locked = web.busy || web.phase.is_active();
                        ui.label(RichText::new("Web harness").strong().color(palette.text));
                        ui.label(
                            RichText::new(
                                "The app runs the pinned DSH web command directly with Node and \
                                 the web profile. It links this checkout's bundles and skills \
                                 into the profile itself; no PowerShell, batch file or npm \
                                 wrapper is called.",
                            )
                            .small()
                            .color(palette.text_3),
                        );
                        ui.add_space(8.0);
                        ui.add_enabled_ui(!web_locked, |ui| {
                            ui.label(RichText::new("Port").color(palette.text_2));
                            ui.add(
                                TextEdit::singleline(&mut web.port)
                                    .hint_text("empty or 0: DSH default (3080)")
                                    .desired_width(180.0),
                            );
                            ui.label(
                                RichText::new("Passed to DSH as --port when set.")
                                    .small()
                                    .color(palette.text_4),
                            );
                        });
                        ui.add_space(8.0);
                        let rows = [
                            ("DSH pin", web.version.clone().unwrap_or_else(|| "—".into())),
                            (
                                "Harness home",
                                web.home
                                    .clone()
                                    .unwrap_or_else(|| "~/.dsh".into()),
                            ),
                            ("Repository", web.repo.clone().unwrap_or_else(|| "—".into())),
                            (
                                "DSH runtime",
                                web.runtime.clone().unwrap_or_else(|| "—".into()),
                            ),
                            (
                                "Address",
                                web.address
                                    .clone()
                                    .unwrap_or_else(|| "waiting for DSH".into()),
                            ),
                        ];
                        for (label, value) in rows {
                            ui.label(
                                RichText::new(label.to_uppercase())
                                    .size(9.0)
                                    .color(palette.text_4),
                            );
                            ui.add(
                                Label::new(
                                    RichText::new(value).monospace().color(palette.text_2),
                                )
                                .wrap(),
                            );
                            ui.add_space(4.0);
                        }
                        ui.label(
                            RichText::new(
                                "The launch token is passed only to the browser and is never \
                                 shown in the app log. Session control for the web profile \
                                 stays in the browser.",
                            )
                            .small()
                            .color(palette.text_4),
                        );
                    }
                }
                    ui.add_space(10.0);
                    if ui.button("Close").clicked() {
                        close = true;
                    }
                });
        }
        self.setup_open = open && !close;
    }
}

impl eframe::App for App {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        self.frame(ui);
    }

    fn clear_color(&self, visuals: &egui::Visuals) -> [f32; 4] {
        visuals.panel_fill.to_normalized_gamma_f32()
    }
}

/// The page body. It borrows the two states while the chrome is borrowed
/// separately by [`App::frame`].
struct PageState<'a> {
    target: &'a mut Target,
    sdk: &'a mut SdkState,
    web: &'a mut WebState,
    switch_enabled: bool,
}

impl PageState<'_> {
    fn show(&mut self, ui: &mut Ui, _pane: Pane) -> Vec<Action> {
        // Runs after the chrome has applied the shared theme in this frame, so
        // the page's own buttons never paint the default grey for a frame.
        look::apply_controls(ui.ctx());
        self.runtime(ui)
    }

    fn runtime(&mut self, ui: &mut Ui) -> Vec<Action> {
        let mut actions = Vec::new();
        ScrollArea::vertical()
            .id_salt("vn-code-runtime-page")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                self.header(ui, &mut actions);
                let target = *self.target;
                match target {
                    Target::SdkSession => self.sdk_page(ui, &mut actions),
                    Target::WebHarness => self.web_page(ui, &mut actions),
                }
            });
        actions
    }

    fn header(&mut self, ui: &mut Ui, actions: &mut Vec<Action>) {
        let palette = palette(ui.ctx());
        let log_count = match *self.target {
            Target::WebHarness => self.web.logs.len(),
            Target::SdkSession => self.sdk.logs.len(),
        };
        ui.add_space(4.0);
        ui.horizontal(|ui| {
            ui.label(RichText::new("Target").small().color(palette.text_4));
            ui.add_enabled_ui(self.switch_enabled, |ui| {
                ui.selectable_value(self.target, Target::WebHarness, "Web harness");
                ui.selectable_value(self.target, Target::SdkSession, "SDK session");
            });
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui.button("Setup").clicked() {
                    actions.push(Action::OpenSetup);
                }
                if ui.button(format!("Log {log_count}")).clicked() {
                    actions.push(Action::OpenLog);
                }
            });
        });
        ui.add_space(10.0);
        if !self.switch_enabled {
            ui.label(
                RichText::new("Stop the active runtime before switching targets.")
                    .small()
                    .color(palette.text_4),
            );
            ui.add_space(6.0);
        }
    }

    fn sdk_page(&mut self, ui: &mut Ui, actions: &mut Vec<Action>) {
        self.sdk_status_strip(ui, actions);
        ui.add_space(14.0);
        self.sdk_session_card(ui, actions);
    }

    fn web_page(&mut self, ui: &mut Ui, actions: &mut Vec<Action>) {
        self.web_status_strip(ui, actions);
        ui.add_space(14.0);
        self.web_card(ui);
    }

    fn sdk_status_strip(&mut self, ui: &mut Ui, actions: &mut Vec<Action>) {
        let palette = palette(ui.ctx());
        let (state, color) = sdk_process_state(self.sdk.status, &palette);
        let running = self.sdk.is_running();
        let can_start = !running && !self.sdk.busy;
        let can_stop = running || self.sdk.busy;
        let version = self.sdk.version.clone().unwrap_or_else(|| "—".into());
        let server = self.sdk.server_name.clone().unwrap_or_else(|| "—".into());
        let pid = self
            .sdk
            .pid
            .map(|pid| pid.to_string())
            .unwrap_or_else(|| "—".into());
        let source = if self.sdk.runtime_path.trim().is_empty() {
            "DSH_RUNTIME_BIN"
        } else {
            "runtime path"
        };
        Frame::new()
            .fill(palette.surface)
            .stroke(Stroke::new(1.0, palette.border))
            .corner_radius(8)
            .inner_margin(Margin::symmetric(16, 12))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.horizontal(|ui| {
                    ui.label(RichText::new("●").size(12.0).color(color));
                    ui.label(RichText::new(state).strong().color(palette.text));
                    ui.label(
                        RichText::new("Session control only")
                            .small()
                            .color(palette.text_3),
                    );
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if ui
                            .add_enabled(
                                can_stop,
                                egui::Button::new(RichText::new("Stop").strong()),
                            )
                            .clicked()
                        {
                            actions.push(Action::Stop);
                        }
                        let start = egui::Button::new(
                            RichText::new("Start").strong().color(palette.accent_fg),
                        )
                        .fill(palette.accent);
                        if ui.add_enabled(can_start, start).clicked() {
                            actions.push(Action::Start);
                        }
                    });
                });
                ui.add_space(8.0);
                ui.horizontal_wrapped(|ui| {
                    meta(ui, "DSH version", &version, &palette);
                    meta(ui, "DSH server", &server, &palette);
                    meta(ui, "PID", &pid, &palette);
                    meta(ui, "Source", source, &palette);
                });
            });
    }

    fn web_status_strip(&mut self, ui: &mut Ui, actions: &mut Vec<Action>) {
        let palette = palette(ui.ctx());
        let (state, color) = web_phase_state(self.web.phase, &palette);
        let active = self.web.phase.is_active();
        let can_start = !active && !self.web.busy;
        let can_stop = active || self.web.busy;
        let version = self.web.version.clone().unwrap_or_else(|| "—".into());
        let home = self.web.home.clone().unwrap_or_else(|| "~/.dsh".into());
        let pid = self
            .web
            .pid
            .map(|pid| pid.to_string())
            .unwrap_or_else(|| "—".into());
        Frame::new()
            .fill(palette.surface)
            .stroke(Stroke::new(1.0, palette.border))
            .corner_radius(8)
            .inner_margin(Margin::symmetric(16, 12))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.horizontal(|ui| {
                    ui.label(RichText::new("●").size(12.0).color(color));
                    ui.label(RichText::new(state).strong().color(palette.text));
                    ui.label(
                        RichText::new("Direct DSH · web profile")
                            .small()
                            .color(palette.text_3),
                    );
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if ui
                            .add_enabled(
                                can_stop,
                                egui::Button::new(RichText::new("Stop").strong()),
                            )
                            .clicked()
                        {
                            actions.push(Action::Stop);
                        }
                        let start = egui::Button::new(
                            RichText::new("Start").strong().color(palette.accent_fg),
                        )
                        .fill(palette.accent);
                        if ui.add_enabled(can_start, start).clicked() {
                            actions.push(Action::Start);
                        }
                    });
                });
                ui.add_space(8.0);
                ui.horizontal_wrapped(|ui| {
                    meta(ui, "DSH pin", &version, &palette);
                    meta(ui, "Harness home", &home, &palette);
                    meta(ui, "PID", &pid, &palette);
                    meta(ui, "Source", "DSH CLI", &palette);
                });
            });
    }

    fn sdk_session_card(&mut self, ui: &mut Ui, actions: &mut Vec<Action>) {
        let palette = palette(ui.ctx());
        let (state, state_bg) = self
            .sdk
            .session
            .as_ref()
            .map(|session| match session.state.as_str() {
                "idle" => (session.state.clone(), palette.ok_bg),
                "running" => (session.state.clone(), palette.warn_bg),
                other => (other.to_string(), palette.slate_bg),
            })
            .unwrap_or_else(|| ("no session".to_string(), palette.slate_bg));
        Frame::new()
            .fill(palette.surface)
            .stroke(Stroke::new(1.0, palette.border))
            .corner_radius(8)
            .inner_margin(Margin::symmetric(16, 12))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new("Session")
                            .size(15.0)
                            .strong()
                            .color(palette.text),
                    );
                    pill(ui, &state, palette.text_2, state_bg);
                    if let Some(session) = &self.sdk.session {
                        ui.label(
                            RichText::new(&session.id)
                                .small()
                                .monospace()
                                .color(palette.text_3),
                        );
                    }
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        pill(ui, "prompting off", palette.text_3, palette.surface_2);
                    });
                });
                ui.separator();
                ui.columns(2, |columns| {
                    self.sdk_control_pane(&mut columns[0], actions);
                    self.sdk_details_pane(&mut columns[1]);
                });
            });
    }

    fn sdk_control_pane(&mut self, ui: &mut Ui, actions: &mut Vec<Action>) {
        let palette = palette(ui.ctx());
        let running = self.sdk.is_running();
        let busy = self.sdk.busy;
        let can_control = running && !busy;
        let has_session = self.sdk.session.is_some();
        let can_resume = can_control && !self.sdk.session_id_field.trim().is_empty();
        let can_set = can_control && has_session && !self.sdk.cwd_field.trim().is_empty();

        ui.label(
            RichText::new("SESSION CONTROL")
                .size(10.0)
                .color(palette.text_4),
        );
        ui.add_space(6.0);
        ui.label(RichText::new("Session id").color(palette.text_2));
        ui.horizontal(|ui| {
            let width = (ui.available_width() - 92.0).max(120.0);
            ui.add_enabled(
                !busy,
                TextEdit::singleline(&mut self.sdk.session_id_field)
                    .hint_text("session-…")
                    .desired_width(width),
            );
            if ui
                .add_enabled(can_resume, egui::Button::new("Resume"))
                .clicked()
            {
                actions.push(Action::Resume);
            }
        });
        ui.label(
            RichText::new("Loads an existing session without sending input.")
                .small()
                .color(palette.text_4),
        );
        ui.add_space(10.0);
        ui.label(RichText::new("Working directory").color(palette.text_2));
        ui.horizontal(|ui| {
            let width = (ui.available_width() - 70.0).max(120.0);
            ui.add_enabled(
                !busy,
                TextEdit::singleline(&mut self.sdk.cwd_field)
                    .hint_text("session working directory")
                    .desired_width(width),
            );
            if ui.add_enabled(can_set, egui::Button::new("Set")).clicked() {
                actions.push(Action::SetWorkingDirectory);
            }
        });
        ui.label(
            RichText::new("Applies to this session; it does not start a turn.")
                .small()
                .color(palette.text_4),
        );
        ui.add_space(14.0);
        ui.horizontal(|ui| {
            let new_button = egui::Button::new(
                RichText::new("New session")
                    .strong()
                    .color(palette.accent_fg),
            )
            .fill(palette.accent);
            if ui.add_enabled(can_control, new_button).clicked() {
                actions.push(Action::NewSession);
            }
            if ui
                .add_enabled(
                    can_control && has_session,
                    egui::Button::new("Wait for idle"),
                )
                .clicked()
            {
                actions.push(Action::WaitIdle);
            }
        });
        if !running {
            ui.add_space(10.0);
            ui.label(
                RichText::new("Start the runtime to resume or create a session.")
                    .small()
                    .color(palette.text_3),
            );
        }
        ui.add_space(12.0);
        ui.separator();
        ui.label(
            RichText::new("Prompting is disabled. Session control and live observation only.")
                .small()
                .color(palette.text_4),
        );
    }

    fn sdk_details_pane(&self, ui: &mut Ui) {
        let palette = palette(ui.ctx());
        let session = self.sdk.session.as_ref();
        let state = session
            .map(|s| s.state.clone())
            .unwrap_or_else(|| "—".into());
        let (state_color, _) = sdk_state_color(&state, &palette);
        ui.label(
            RichText::new("SESSION DETAILS")
                .size(10.0)
                .color(palette.text_4),
        );
        ui.add_space(6.0);
        egui::Grid::new("sdk-details")
            .num_columns(4)
            .spacing([14.0, 8.0])
            .show(ui, |ui| {
                detail_pair(ui, "State", &state, state_color, &palette);
                detail_pair(
                    ui,
                    "Events",
                    &self.sdk.stats.events.to_string(),
                    palette.text_2,
                    &palette,
                );
                ui.end_row();
                detail_pair(
                    ui,
                    "Notifications",
                    &self.sdk.stats.notifications.to_string(),
                    palette.text_2,
                    &palette,
                );
                detail_pair(
                    ui,
                    "Tool calls",
                    &self.sdk.stats.tool_calls.to_string(),
                    palette.text_2,
                    &palette,
                );
                ui.end_row();
                detail_pair(
                    ui,
                    "Subagents",
                    &self.sdk.stats.active_subagents.len().to_string(),
                    palette.text_2,
                    &palette,
                );
                detail_pair(
                    ui,
                    "Last event",
                    if self.sdk.stats.last_method.is_empty() {
                        "—"
                    } else {
                        self.sdk.stats.last_method.as_str()
                    },
                    palette.text_2,
                    &palette,
                );
                ui.end_row();
            });
        ui.add_space(10.0);
        ui.separator();
        ui.horizontal(|ui| {
            ui.label(RichText::new("Activity").strong().color(palette.text_2));
            ui.label(RichText::new("● live view").small().color(palette.ok));
        });
        ui.add_space(4.0);
        ScrollArea::vertical()
            .id_salt("sdk-activity")
            .max_height(230.0)
            .stick_to_bottom(true)
            .auto_shrink([false, false])
            .show(ui, |ui| {
                if self.sdk.activity.is_empty() {
                    ui.label(
                        RichText::new("Create or resume a session to see live activity.")
                            .small()
                            .color(palette.text_3),
                    );
                }
                for row in &self.sdk.activity {
                    let color = activity_color(&row.kind, &palette);
                    ui.horizontal(|ui| {
                        ui.label(RichText::new("●").size(8.0).color(color));
                        ui.label(
                            RichText::new(&row.kind)
                                .monospace()
                                .size(10.0)
                                .color(palette.text_2),
                        );
                        ui.label(RichText::new(&row.detail).size(10.0).color(palette.text_3));
                    });
                }
            });
        ui.add_space(8.0);
        ui.label(
            RichText::new(
                "Live notifications arrive from the session-tree subscription. \
                 Resumed history is not replayed by the current SDK protocol.",
            )
            .small()
            .color(palette.text_4),
        );
    }

    fn web_card(&mut self, ui: &mut Ui) {
        let palette = palette(ui.ctx());
        let active = self.web.phase.is_active();
        Frame::new()
            .fill(palette.surface)
            .stroke(Stroke::new(1.0, palette.border))
            .corner_radius(8)
            .inner_margin(Margin::symmetric(16, 12))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new("Web harness")
                            .size(15.0)
                            .strong()
                            .color(palette.text),
                    );
                    pill(ui, "direct DSH", palette.text_2, palette.surface_2);
                    pill(ui, "browser handoff", palette.text_2, palette.surface_2);
                });
                ui.separator();
                ui.label(
                    RichText::new(match self.web.phase {
                        WebPhase::Stopped => {
                            "Start the web harness to run the pinned DSH web command with this \
                             checkout's profile links and skills: DSH is launched directly with \
                             Node and the browser opens when the ready line arrives."
                        }
                        WebPhase::Starting => {
                            "DSH is starting the pinned web harness. The browser opens when the \
                             first \"dsh web:\" line arrives."
                        }
                        WebPhase::Running => {
                            "The web harness is running. The app opened the loopback URL in the \
                             browser; session work stays in the browser."
                        }
                        WebPhase::Exited { .. } => {
                            "The web harness exited. Check the log; Start launches it again."
                        }
                    })
                    .color(palette.text_2),
                );
                ui.add_space(10.0);
                let rows = [
                    (
                        "DSH pin",
                        self.web.version.clone().unwrap_or_else(|| "—".into()),
                    ),
                    (
                        "Harness home",
                        self.web.home.clone().unwrap_or_else(|| "~/.dsh".into()),
                    ),
                    (
                        "Address",
                        self.web
                            .address
                            .clone()
                            .unwrap_or_else(|| "waiting for DSH".into()),
                    ),
                    (
                        "DSH runtime",
                        self.web
                            .runtime
                            .clone()
                            .unwrap_or_else(|| "searching".into()),
                    ),
                    (
                        "Port",
                        if self.web.port.trim().is_empty() {
                            "DSH default".to_string()
                        } else {
                            self.web.port.trim().to_string()
                        },
                    ),
                ];
                egui::Grid::new("web-details")
                    .num_columns(2)
                    .spacing([20.0, 8.0])
                    .show(ui, |ui| {
                        for (label, value) in rows {
                            ui.label(
                                RichText::new(label.to_uppercase())
                                    .size(9.0)
                                    .color(palette.text_4),
                            );
                            ui.add(
                                Label::new(RichText::new(value).monospace().color(palette.text_2))
                                    .wrap(),
                            );
                            ui.end_row();
                        }
                    });
                ui.add_space(10.0);
                ui.separator();
                ui.label(
                    RichText::new(
                        "The app runs the pinned DSH package directly with Node, links this \
                         checkout's bundles into the web profile and copies its skills. The \
                         launch token is passed only to the browser and omitted from the log.",
                    )
                    .small()
                    .color(palette.text_4),
                );
                if !active && matches!(self.web.phase, WebPhase::Stopped) {
                    ui.add_space(6.0);
                    ui.label(
                        RichText::new(
                            "Bundles and skills in this checkout are synchronized into the \
                             profile before DSH starts; no setup script is run.",
                        )
                        .small()
                        .color(palette.text_4),
                    );
                }
            });
    }
}

/// True when `dir` exists and accepts a real file write. A Low-integrity
/// process gets Access Denied here even though the account owns the folder.
fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".vncode-write-probe-{}", std::process::id()));
    match std::fs::write(&probe, b"") {
        Ok(()) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn sdk_process_state(status: Option<ProcessStatus>, palette: &Palette) -> (String, Color32) {
    match status {
        None => ("not started".to_string(), palette.text_3),
        Some(ProcessStatus::Running) => ("running".to_string(), palette.ok),
        Some(ProcessStatus::Exited(exit)) => {
            let color = if exit.success {
                palette.ok
            } else {
                palette.danger
            };
            (format!("exited ({})", code_text(exit.code)), color)
        }
    }
}

fn web_phase_state(phase: WebPhase, palette: &Palette) -> (String, Color32) {
    match phase {
        WebPhase::Stopped => ("not started".to_string(), palette.text_3),
        WebPhase::Starting => ("starting".to_string(), palette.warn),
        WebPhase::Running => ("running".to_string(), palette.ok),
        WebPhase::Exited { success, code } => (
            format!("exited ({})", code_text(code)),
            if success { palette.ok } else { palette.danger },
        ),
    }
}

fn sdk_state_color(state: &str, palette: &Palette) -> (Color32, Color32) {
    match state {
        "idle" => (palette.ok, palette.ok_bg),
        "running" => (palette.warn, palette.warn_bg),
        _ => (palette.text_2, palette.slate_bg),
    }
}

fn activity_color(kind: &str, palette: &Palette) -> Color32 {
    if kind == "session.status" {
        palette.ok
    } else if kind.starts_with("subagent.") {
        palette.warn
    } else if kind == "turn/end" {
        palette.slate
    } else if kind.contains("tool") {
        palette.tool
    } else {
        palette.accent
    }
}

fn meta(ui: &mut Ui, label: &str, value: &str, palette: &Palette) {
    ui.vertical(|ui| {
        ui.label(
            RichText::new(label.to_uppercase())
                .size(9.0)
                .color(palette.text_4),
        );
        ui.label(
            RichText::new(value)
                .size(11.0)
                .monospace()
                .color(palette.text_2),
        );
    });
    ui.add_space(16.0);
}

fn detail_pair(ui: &mut Ui, label: &str, value: &str, color: Color32, palette: &Palette) {
    ui.label(
        RichText::new(label.to_uppercase())
            .size(9.0)
            .color(palette.text_4),
    );
    ui.add(Label::new(RichText::new(value).monospace().color(color)).truncate());
}

fn pill(ui: &mut Ui, text: &str, fg: Color32, bg: Color32) {
    Frame::new()
        .fill(bg)
        .corner_radius(8)
        .inner_margin(Margin::symmetric(8, 2))
        .show(ui, |ui| {
            ui.label(RichText::new(text).size(10.0).color(fg));
        });
}

fn count_tool_calls(value: &Value) -> u64 {
    match value {
        Value::Object(map) => {
            let mut count = if map.get("type").and_then(Value::as_str) == Some("tool-call") {
                1
            } else {
                0
            };
            for child in map.values() {
                count += count_tool_calls(child);
            }
            count
        }
        Value::Array(items) => items.iter().map(count_tool_calls).sum(),
        _ => 0,
    }
}

fn describe_event(event: &Value, kind: &str, tools: u64) -> String {
    match kind {
        "assistant/message" => {
            let blocks = event
                .pointer("/data/message/content")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            if tools > 0 {
                let tool_label = if tools == 1 {
                    "tool call"
                } else {
                    "tool calls"
                };
                format!("{blocks} content blocks · {tools} {tool_label}")
            } else {
                format!("{blocks} content blocks")
            }
        }
        "turn/end" => event
            .pointer("/data/reason/kind")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        "agent/inbox/spliced" => "receipt accepted".to_string(),
        "tool/result" => "tool result".to_string(),
        "developer/message" => "developer message".to_string(),
        _ => String::new(),
    }
}

fn code_text(code: Option<i32>) -> String {
    match code {
        Some(code) => format!("code {code}"),
        None => "no exit code".to_string(),
    }
}

fn exit_line(exit: ProcessExit) -> String {
    format!(
        "runtime exited: {}, {}",
        code_text(exit.code),
        if exit.success { "success" } else { "not clean" }
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn nested_tool_call_blocks_are_counted() {
        let event = json!({
            "type": "assistant/message",
            "data": {"message": {"content": [
                {"type": "text", "text": "checking"},
                {"type": "tool-call", "name": "read"},
            ]}}
        });
        assert_eq!(count_tool_calls(&event), 1);
        assert_eq!(
            describe_event(&event, "assistant/message", 1),
            "2 content blocks · 1 tool call"
        );
    }

    #[test]
    fn turn_end_detail_uses_the_reason_kind() {
        let event = json!({
            "type": "turn/end",
            "data": {"reason": {"kind": "completed"}}
        });
        assert_eq!(describe_event(&event, "turn/end", 0), "completed");
        assert_eq!(
            describe_event(&event, "agent/inbox/spliced", 0),
            "receipt accepted"
        );
    }
}
