//! The egui window: a thin, non-blocking control surface over the web harness.
//!
//! Nothing here awaits a launcher or holds a process handle. Each frame drains
//! worker events, reads the lock-free runtime status, draws the Runtime page
//! and its modals, and sends commands. The supervisor thread owns all async I/O
//! and the harness process tree.

use std::path::Path;
use std::sync::mpsc::TryRecvError;
use std::time::Duration;

use egui::{
    Align, Color32, Frame, Label, Layout, Margin, RichText, ScrollArea, Stroke, TextEdit,
    TextStyle, Ui,
};
use vn_core::notice::Notice;
use vn_platform::paths::Paths;
use vn_shell::chrome::{Chrome, FrameOutput, ShellEvent, View};
use vn_shell::meta::AppMeta;
use vn_shell::prefs::Prefs;
use vn_ui::icons::Icon;
use vn_ui::theme::{Palette, palette};

use crate::look;
use crate::web_worker::{Command as WebCommand, Event as WebEvent, WebWorker};

/// Keep each in-memory diagnostic log bounded.
const LOG_LIMIT: usize = 2_000;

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
        "Start and stop the web harness."
    }

    fn icon(self) -> Icon {
        Icon::Activity
    }

    fn fills_width(self) -> bool {
        false
    }
}

/// An action the page returns to the app after the frame is drawn.
#[derive(Debug, Clone, Copy)]
enum Action {
    Start,
    Stop,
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

/// The native app state, including the web-harness supervisor thread.
pub(crate) struct App {
    chrome: Chrome,
    prefs: Prefs,
    web_worker: WebWorker,
    web: WebState,
    log_open: bool,
    setup_open: bool,
    notice: Option<Notice>,
}

impl App {
    /// Build the window state and start the web-harness supervisor thread.
    pub(crate) fn new(meta: AppMeta, prefs: Prefs, paths: Paths) -> Self {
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
        let web_worker = WebWorker::spawn(paths);
        let chrome = Chrome::new(meta, Pane::Runtime, prefs.value());
        Self {
            chrome,
            prefs,
            web_worker,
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
        self.web.busy || self.web.phase.is_active()
    }

    fn drain_events(&mut self) {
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

    fn handle(&mut self, action: Action) {
        match action {
            Action::Start => self.start_web(),
            Action::Stop => self.stop_web(),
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

    fn current_status(&self, palette: &Palette) -> (String, Color32) {
        let (text, color) = web_phase_state(self.web.phase, palette);
        (format!("web harness · {text}"), color)
    }

    fn frame(&mut self, ui: &mut Ui) {
        self.drain_events();
        // The shared theme leaves egui's grey optional-fill on plain buttons;
        // re-state the palette's surfaces after every chrome theme apply.
        look::apply_controls(ui.ctx());

        let palette = palette(ui.ctx());
        let (status_text, status_color) = self.current_status(&palette);
        let notice = self.notice.clone();
        let busy = self.web.busy;

        let view: View<'_, Pane> = View {
            badges: None,
            status: Some(&|ui: &mut Ui| {
                ui.label(RichText::new(&status_text).color(status_color));
            }),
            header_tools: None,
            busy,
            notice,
        };

        let web = &mut self.web;
        let mut page = PageState { web };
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

        let active = self.web.busy || self.web.phase.is_active();
        let interval = if self.web.busy {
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
        let mut open = self.log_open;
        let mut close = false;
        {
            let logs = &mut self.web.logs;
            // One immutable buffer for the whole log: a read-only TextEdit
            // selects like a terminal (drag or Ctrl+A, then Ctrl+C), and its
            // lines follow the font's row height instead of `item_spacing.y`.
            let lines = logs.len();
            let body = logs.join("\n");
            egui::Window::new("Log — web harness")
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
        let mut open = self.setup_open;
        let mut close = false;
        {
            let web = &mut self.web;
            egui::Window::new("Setup — web harness")
                .open(&mut open)
                .title_frame(Frame::NONE.inner_margin(Margin::symmetric(10, 3)))
                .default_width(560.0)
                .resizable(true)
                .show(ctx, |ui| {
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
                            web.home.clone().unwrap_or_else(|| "~/.dsh".into()),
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
                            Label::new(RichText::new(value).monospace().color(palette.text_2))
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

/// The page body. It borrows the web state while the chrome is borrowed
/// separately by [`App::frame`].
struct PageState<'a> {
    web: &'a mut WebState,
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
                self.web_page(ui, &mut actions);
            });
        actions
    }

    fn header(&mut self, ui: &mut Ui, actions: &mut Vec<Action>) {
        let palette = palette(ui.ctx());
        ui.add_space(4.0);
        ui.horizontal(|ui| {
            ui.label(RichText::new("Runtime").small().color(palette.text_4));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui.button("Setup").clicked() {
                    actions.push(Action::OpenSetup);
                }
                if ui.button(format!("Log {}", self.web.logs.len())).clicked() {
                    actions.push(Action::OpenLog);
                }
            });
        });
        ui.add_space(10.0);
    }

    fn web_page(&mut self, ui: &mut Ui, actions: &mut Vec<Action>) {
        self.web_status_strip(ui, actions);
        ui.add_space(14.0);
        self.web_card(ui);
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
        let port = web_port_text(self.web);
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
                    meta(ui, "Port", &port, &palette);
                    meta(ui, "Source", "DSH CLI", &palette);
                });
            });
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
                    RichText::new(web_phase_description(self.web.phase)).color(palette.text_2),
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
                    ("Port", web_port_text(self.web)),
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

fn web_phase_description(phase: WebPhase) -> &'static str {
    match phase {
        WebPhase::Stopped => {
            "Start the web harness to run the pinned DSH web command with this checkout's \
             profile links and skills: DSH is launched directly with Node and the browser opens \
             when the ready line arrives."
        }
        WebPhase::Starting => {
            "DSH is starting the pinned web harness. The browser opens when the first \"dsh web:\" \
             line arrives."
        }
        WebPhase::Running => {
            "The web harness is running. The app opened the loopback URL in the browser; session \
             work stays in the browser."
        }
        WebPhase::Exited { .. } => {
            "The web harness exited. Check the log; Start launches it again."
        }
    }
}

/// The port from a loopback origin such as `http://127.0.0.1:3080/` or
/// `http://[::1]:3080/`. Returns `None` when the origin names no port.
fn port_from_origin(origin: &str) -> Option<String> {
    let rest = origin.split_once("://").map_or(origin, |(_, rest)| rest);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    if let Some(after_bracket) = authority
        .strip_prefix('[')
        .and_then(|inner| inner.split_once(']'))
        .map(|(_, after)| after)
    {
        return after_bracket
            .strip_prefix(':')
            .filter(|port| !port.is_empty())
            .map(str::to_string);
    }
    let (_, port) = authority.rsplit_once(':')?;
    if port.is_empty() {
        None
    } else {
        Some(port.to_string())
    }
}

/// The port to show in the UI: the live address wins, then the configured
/// port, then DSH's default.
fn web_port_text(web: &WebState) -> String {
    if let Some(port) = web.address.as_deref().and_then(port_from_origin) {
        return port;
    }
    let configured = web.port.trim();
    if !configured.is_empty() && configured != "0" {
        return configured.to_string();
    }
    "3080 (default)".to_string()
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

fn pill(ui: &mut Ui, text: &str, fg: Color32, bg: Color32) {
    Frame::new()
        .fill(bg)
        .corner_radius(8)
        .inner_margin(Margin::symmetric(8, 2))
        .show(ui, |ui| {
            ui.label(RichText::new(text).size(10.0).color(fg));
        });
}

fn code_text(code: Option<i32>) -> String {
    match code {
        Some(code) => format!("code {code}"),
        None => "no exit code".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_is_read_from_the_running_origin() {
        assert_eq!(
            port_from_origin("http://127.0.0.1:3080/").as_deref(),
            Some("3080")
        );
        assert_eq!(
            port_from_origin("http://[::1]:3099/").as_deref(),
            Some("3099")
        );
        assert_eq!(port_from_origin("http://localhost/"), None);
    }

    #[test]
    fn the_port_shows_address_then_configured_then_default() {
        let mut web = WebState::default();
        assert_eq!(web_port_text(&web), "3080 (default)");
        web.port = "3099".to_string();
        assert_eq!(web_port_text(&web), "3099");
        web.address = Some("http://127.0.0.1:4000/".to_string());
        assert_eq!(web_port_text(&web), "4000");
    }
}
