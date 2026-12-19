//! The egui window: a thin, non-blocking control surface over the worker.
//!
//! Nothing here awaits an SDK call or holds a protocol lock. Each frame drains
//! worker events, reads the lock-free [`ProcessMonitor`] status, draws one page,
//! and sends commands. The supervisor thread in `worker.rs` owns all async I/O.

use std::path::{Path, PathBuf};
use std::sync::mpsc::TryRecvError;
use std::time::Duration;

use deepseek_harness_sdk::{ProcessExit, ProcessMonitor, ProcessStatus};
use egui::{Align, Color32, Layout, RichText, ScrollArea, TextEdit, Ui};
use vn_core::notice::Notice;
use vn_platform::paths::Paths;
use vn_shell::chrome::{Chrome, FrameOutput, ShellEvent, View};
use vn_shell::meta::AppMeta;
use vn_shell::prefs::Prefs;
use vn_ui::icons::Icon;
use vn_ui::theme::{Palette, palette};

use crate::worker::{Command, Event, Worker};

/// Keep the window's diagnostic log bounded; the SDK retains its own stderr
/// tail and the worker sends each line here as it arrives.
const LOG_LIMIT: usize = 2_000;

/// The native app's two pages.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pane {
    Runtime,
    Log,
}

impl vn_shell::screen::Screen for Pane {
    const ALL: &'static [Self] = &[Self::Runtime, Self::Log];

    fn slug(self) -> &'static str {
        match self {
            Self::Runtime => "runtime",
            Self::Log => "log",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Runtime => "Runtime",
            Self::Log => "Log",
        }
    }

    fn subtitle(self) -> &'static str {
        match self {
            Self::Runtime => "Run a local DSH runtime and send it a turn.",
            Self::Log => "Stderr and lifecycle output, newest last.",
        }
    }

    fn icon(self) -> Icon {
        match self {
            Self::Runtime => Icon::Activity,
            Self::Log => Icon::Document,
        }
    }

    fn fills_width(self) -> bool {
        matches!(self, Self::Log)
    }
}

/// An action the page returns to the app after the frame is drawn.
#[derive(Debug, Clone, Copy)]
enum Action {
    Start,
    Stop,
    Send,
    ClearLog,
}

#[derive(Debug, Default)]
struct ResponseState {
    text: String,
    finish_reason: Option<String>,
}

/// What the page needs this frame, held separately from the app so the chrome
/// can be borrowed mutably at the same time.
struct PageState<'a> {
    runtime_path: &'a mut String,
    working_dir: &'a mut String,
    dsh_home: &'a Path,
    prompt: &'a mut String,
    response: &'a ResponseState,
    logs: &'a [String],
    status: Option<ProcessStatus>,
    pid: Option<u32>,
    version: Option<&'a str>,
    busy: bool,
    running: bool,
}

impl PageState<'_> {
    fn show(&mut self, ui: &mut Ui, pane: Pane) -> Vec<Action> {
        match pane {
            Pane::Runtime => self.runtime(ui),
            Pane::Log => self.log(ui),
        }
    }

    fn runtime(&mut self, ui: &mut Ui) -> Vec<Action> {
        let mut actions = Vec::new();
        let palette = palette(ui.ctx());
        let editable = !self.running && !self.busy;

        ui.add_space(4.0);
        ui.horizontal(|ui| {
            ui.label(
                RichText::new("Local runtime")
                    .size(18.0)
                    .strong()
                    .color(palette.text),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui
                    .add_enabled(
                        self.running || self.busy,
                        egui::Button::new(RichText::new("Stop").strong()),
                    )
                    .clicked()
                {
                    actions.push(Action::Stop);
                }
                if ui
                    .add_enabled(
                        !self.running && !self.busy,
                        egui::Button::new(RichText::new("Start").strong()),
                    )
                    .clicked()
                {
                    actions.push(Action::Start);
                }
            });
        });
        ui.add_space(6.0);

        let (status_text, status_color) =
            status_line(self.status, self.pid, self.version, &palette);
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new(status_text).color(status_color));
            ui.label(
                RichText::new(format!("harness home: {}", self.dsh_home.display()))
                    .small()
                    .color(palette.text_3),
            );
        });
        ui.add_space(4.0);

        ui.add_enabled_ui(editable, |ui| {
            ui.label(RichText::new("Runtime executable").color(palette.text_2));
            ui.add(
                TextEdit::singleline(self.runtime_path)
                    .hint_text("empty: use DSH_RUNTIME_BIN (direct .exe on Windows)")
                    .desired_width(f32::INFINITY),
            );
            ui.label(RichText::new("Working directory").color(palette.text_2));
            ui.add(
                TextEdit::singleline(self.working_dir)
                    .hint_text("empty: use the process working directory")
                    .desired_width(f32::INFINITY),
            );
        });

        ui.add_space(8.0);
        ui.separator();
        ui.label(RichText::new("Prompt").color(palette.text_2));
        ui.add(
            TextEdit::multiline(self.prompt)
                .hint_text("Send one turn to the running agent")
                .desired_rows(4)
                .desired_width(f32::INFINITY),
        );
        let can_send = self.running && !self.busy && !self.prompt.trim().is_empty();
        if ui
            .add_enabled(can_send, egui::Button::new(RichText::new("Send").strong()))
            .clicked()
        {
            actions.push(Action::Send);
        }

        if !self.response.text.is_empty() || self.response.finish_reason.is_some() {
            ui.add_space(8.0);
            ui.separator();
            ui.horizontal(|ui| {
                ui.label(RichText::new("Response").strong().color(palette.text));
                if let Some(reason) = &self.response.finish_reason {
                    ui.label(
                        RichText::new(format!("finish: {reason}"))
                            .small()
                            .color(palette.text_3),
                    );
                }
            });
            ScrollArea::vertical()
                .max_height(280.0)
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    ui.label(RichText::new(&self.response.text).color(palette.text));
                });
        }

        actions
    }

    fn log(&mut self, ui: &mut Ui) -> Vec<Action> {
        let mut actions = Vec::new();
        let palette = palette(ui.ctx());

        ui.add_space(4.0);
        ui.horizontal(|ui| {
            ui.label(
                RichText::new("Runtime log")
                    .size(18.0)
                    .strong()
                    .color(palette.text),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui
                    .add_enabled(!self.logs.is_empty(), egui::Button::new("Clear"))
                    .clicked()
                {
                    actions.push(Action::ClearLog);
                }
            });
        });
        ui.add_space(6.0);

        ScrollArea::vertical()
            .auto_shrink([false, false])
            .show(ui, |ui| {
                if self.logs.is_empty() {
                    ui.label(RichText::new("No runtime output yet.").color(palette.text_3));
                }
                for line in self.logs {
                    ui.label(RichText::new(line).monospace().color(palette.text_2));
                }
            });

        actions
    }
}

/// The native app state, including the worker that owns the Tokio runtime.
pub(crate) struct App {
    chrome: Chrome,
    prefs: Prefs,
    worker: Worker,
    dsh_home: PathBuf,
    runtime_path: String,
    working_dir: String,
    prompt: String,
    response: ResponseState,
    logs: Vec<String>,
    generation: u64,
    busy: bool,
    status: Option<ProcessStatus>,
    pid: Option<u32>,
    version: Option<String>,
    monitor: Option<ProcessMonitor>,
    notice: Option<Notice>,
}

impl App {
    /// Build the window state and start the supervisor thread.
    pub(crate) fn new(meta: AppMeta, prefs: Prefs, paths: Paths) -> Self {
        let runtime_path = std::env::var("DSH_RUNTIME_BIN").unwrap_or_default();
        let working_dir = std::env::current_dir()
            .map(|path| path.display().to_string())
            .unwrap_or_default();
        let dsh_home = paths.data_dir.join("dsh-home");
        let worker = Worker::spawn(paths);
        let chrome = Chrome::new(meta, Pane::Runtime, prefs.value());
        Self {
            chrome,
            prefs,
            worker,
            dsh_home,
            runtime_path,
            working_dir,
            prompt: String::new(),
            response: ResponseState::default(),
            logs: Vec::new(),
            generation: 0,
            busy: false,
            status: None,
            pid: None,
            version: None,
            monitor: None,
            notice: None,
        }
    }

    fn is_running(&self) -> bool {
        self.status.is_some_and(ProcessStatus::is_running)
    }

    fn drain_events(&mut self) {
        loop {
            match self.worker.events.try_recv() {
                Ok(event) => self.accept(event),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.busy = false;
                    self.notice = Some(Notice::error("the runtime supervisor stopped"));
                    break;
                }
            }
        }
    }

    fn accept(&mut self, event: Event) {
        match event {
            Event::Started {
                generation,
                pid,
                version,
                monitor,
            } => {
                if generation != self.generation {
                    return;
                }
                self.pid = Some(pid);
                self.version = Some(version.clone());
                self.status = Some(monitor.status());
                self.monitor = Some(monitor);
                self.busy = false;
                self.push_log(format!("runtime started: pid {pid}, dsh {version}"));
            }
            Event::Stderr { generation, line } => {
                if generation == self.generation {
                    self.push_log(format!("stderr: {line}"));
                }
            }
            Event::Exited { generation, exit } => {
                if generation == self.generation {
                    self.status = Some(ProcessStatus::Exited(exit));
                    self.push_log(exit_line(exit));
                }
            }
            Event::Response {
                generation,
                text,
                finish_reason,
            } => {
                if generation == self.generation {
                    self.response = ResponseState {
                        text,
                        finish_reason,
                    };
                    self.busy = false;
                    self.push_log("turn completed".to_string());
                }
            }
            Event::Error {
                generation,
                message,
            } => {
                if generation.is_none() || generation == Some(self.generation) {
                    self.notice = Some(Notice::error(message.clone()));
                    self.push_log(format!("error: {message}"));
                    self.busy = false;
                }
            }
            Event::Stopped { generation } => {
                if generation == self.generation {
                    self.busy = false;
                    self.push_log("runtime stopped".to_string());
                }
            }
        }
    }

    fn refresh_status(&mut self) {
        if let Some(monitor) = &self.monitor {
            self.status = Some(monitor.status());
        }
    }

    fn push_log(&mut self, line: String) {
        if self.logs.len() >= LOG_LIMIT {
            self.logs.remove(0);
        }
        self.logs.push(line);
    }

    fn start(&mut self) {
        if self.busy || self.is_running() {
            return;
        }
        self.generation = self.generation.wrapping_add(1);
        self.busy = true;
        self.notice = None;
        self.monitor = None;
        self.status = None;
        self.pid = None;
        self.version = None;
        self.response = ResponseState::default();
        self.logs.clear();
        let command = Command::Start {
            generation: self.generation,
            runtime_path: self.runtime_path.clone(),
            working_dir: self.working_dir.clone(),
        };
        if !self.worker.send(command) {
            self.busy = false;
            self.notice = Some(Notice::error("the runtime supervisor is not running"));
        }
    }

    fn stop(&mut self) {
        if !self.busy && !self.is_running() {
            return;
        }
        self.busy = true;
        self.notice = None;
        if !self.worker.send(Command::Stop) {
            self.busy = false;
            self.notice = Some(Notice::error("the runtime supervisor is not running"));
        }
    }

    fn send(&mut self) {
        if !self.is_running() || self.busy {
            return;
        }
        let text = self.prompt.trim();
        if text.is_empty() {
            return;
        }
        self.busy = true;
        self.notice = None;
        if !self.worker.send(Command::Send {
            text: text.to_string(),
        }) {
            self.busy = false;
            self.notice = Some(Notice::error("the runtime supervisor is not running"));
        }
    }

    fn handle(&mut self, action: Action) {
        match action {
            Action::Start => self.start(),
            Action::Stop => self.stop(),
            Action::Send => self.send(),
            Action::ClearLog => self.logs.clear(),
        }
    }

    fn frame(&mut self, ui: &mut Ui) {
        self.drain_events();
        self.refresh_status();

        let status = self.status;
        let pid = self.pid;
        let version = self.version.as_deref();
        let busy = self.busy;
        let running = self.is_running();
        let notice = self.notice.clone();
        let palette = palette(ui.ctx());
        let (status_text, status_color) = status_line(status, pid, version, &palette);
        let status_bar = move |ui: &mut Ui| {
            ui.label(RichText::new(&status_text).color(status_color));
        };
        let view: View<'_, Pane> = View {
            badges: None,
            status: Some(&status_bar),
            header_tools: None,
            busy,
            notice,
        };

        let output: FrameOutput<Pane, Action> = {
            let mut page = PageState {
                runtime_path: &mut self.runtime_path,
                working_dir: &mut self.working_dir,
                dsh_home: &self.dsh_home,
                prompt: &mut self.prompt,
                response: &self.response,
                logs: &self.logs,
                status,
                pid,
                version,
                busy,
                running,
            };
            self.chrome
                .show(ui, &view, &mut |ui, pane| page.show(ui, pane))
        };

        for event in output.events {
            if let ShellEvent::DismissNotice = event {
                self.notice = None;
            }
        }
        for action in output.actions {
            self.handle(action);
        }

        let current_prefs = self.chrome.prefs();
        if current_prefs != *self.prefs.value() {
            self.prefs.set(current_prefs);
            if let Err(error) = self.prefs.save() {
                self.notice = Some(Notice::warn(format!("preferences not saved: {error}")));
            }
        }

        let interval = if self.busy {
            Duration::from_millis(100)
        } else if running {
            Duration::from_millis(250)
        } else {
            Duration::from_millis(500)
        };
        ui.ctx().request_repaint_after(interval);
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

fn status_line(
    status: Option<ProcessStatus>,
    pid: Option<u32>,
    version: Option<&str>,
    palette: &Palette,
) -> (String, Color32) {
    let (mut state, color) = match status {
        None => ("not started".to_string(), palette.text_3),
        Some(ProcessStatus::Running) => ("running".to_string(), palette.ok),
        Some(ProcessStatus::Exited(exit)) => {
            let color = if exit.success {
                palette.ok
            } else {
                palette.danger
            };
            (format!("exited ({})", code_text(exit)), color)
        }
    };
    if let Some(pid) = pid {
        state.push_str(&format!(" · pid {pid}"));
    }
    if let Some(version) = version {
        state.push_str(&format!(" · dsh {version}"));
    }
    (state, color)
}

fn code_text(exit: ProcessExit) -> String {
    match exit.code {
        Some(code) => format!("code {code}"),
        None => "no exit code".to_string(),
    }
}

fn exit_line(exit: ProcessExit) -> String {
    format!(
        "runtime exited: {}, {}",
        code_text(exit),
        if exit.success { "success" } else { "not clean" }
    )
}
