//! The egui window: a thin, non-blocking control surface over the web harness.
//!
//! Nothing here awaits a launcher or holds a process handle. Each frame drains
//! worker events, reads the lock-free runtime status, draws the Runtime and
//! Comms screens plus the Log and Setup modals, and sends commands. The
//! supervisor thread owns all async I/O and the harness process tree.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Arc;
use std::sync::mpsc::TryRecvError;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use deepseek_harness_sdk::SessionSummary;
use egui::collapsing_header::{CollapsingState, paint_default_icon};
use egui::{
    Align, Color32, Frame, Label, Layout, Margin, RichText, ScrollArea, Sense, Stroke, TextEdit,
    TextStyle, Ui,
};
use vn_core::notice::Notice;
use vn_platform::paths::Paths;
use vn_shell::chrome::{Chrome, FrameOutput, ShellEvent, View};
use vn_shell::meta::AppMeta;
use vn_shell::prefs::Prefs;
use vn_shell::screen::Screen;
use vn_ui::icons::Icon;
use vn_ui::labels::Labels;
use vn_ui::markdown;
use vn_ui::modal;
use vn_ui::theme::{self, Palette, palette};

use crate::comms::{
    Attachment, AttachmentKind, Command as CommsCommand, CommsWorker, Entry as CommsEntry,
    EntryKind, Event as CommsEvent, LiveStream, NoticeLevel, ToolCall, ToolState, Usage,
};
use crate::live_comms::{AttachWorker, Command as AttachCommand, Event as AttachEvent};
use crate::look;
use crate::previews::{Event as PreviewEvent, PreviewWorker};
use crate::web_worker::{Command as WebCommand, Event as WebEvent, WebWorker};

/// Keep each in-memory diagnostic log bounded.
const LOG_LIMIT: usize = 2_000;

/// Expanded tool argument and result panes: the inner code area scrolls after
/// this many points instead of growing the whole transcript.
const COMMS_ARGUMENTS_MAX_HEIGHT: f32 = 1_200.0;
const COMMS_RESULT_MAX_HEIGHT: f32 = 440.0;
/// The origin line is reference metadata, not transcript content: keep it small
/// and only show it inside the owning row's disclosure or on hover.
const COMMS_ORIGIN_FONT_SIZE: f32 = 8.0;
/// The Turn shelf is a bounded strip between the filters and the transcript.
/// The newest row stays pinned to its bottom edge; older rows scroll above it.
const COMMS_TURN_SHELF_HEIGHT: f32 = 124.0;
const COMMS_TURN_ROW_HEIGHT: f32 = 30.0;
const COMMS_TURN_ROW_GAP: f32 = 4.0;

/// The native app's screens: Log and Setup stay modals on the Runtime screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pane {
    Runtime,
    Comms,
    Access,
}

impl vn_shell::screen::Screen for Pane {
    const ALL: &'static [Self] = &[Self::Runtime, Self::Comms, Self::Access];

    fn slug(self) -> &'static str {
        match self {
            Self::Runtime => "runtime",
            Self::Comms => "comms",
            Self::Access => "access",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Runtime => "Runtime",
            Self::Comms => "Comms",
            Self::Access => "Access",
        }
    }

    fn subtitle(self) -> &'static str {
        match self {
            Self::Runtime => "Start and stop the web harness.",
            Self::Comms => "Follow the agent's thinking, tool calls and replies in real time.",
            Self::Access => {
                "Where DSH runs and the workspaces and conversations this session can reach."
            }
        }
    }

    fn icon(self) -> Icon {
        match self {
            Self::Runtime => Icon::Activity,
            Self::Comms => Icon::Spark,
            Self::Access => Icon::Shield,
        }
    }

    fn fills_width(self) -> bool {
        matches!(self, Self::Comms | Self::Access)
    }

    fn shows_header(self) -> bool {
        !matches!(self, Self::Comms)
    }
}

/// An action the page returns to the app after the frame is drawn.
#[derive(Debug, Clone, Copy)]
enum Action {
    Start,
    Stop,
    RefreshComms,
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
    /// The live launch credential for the in-memory web attach; never shown,
    /// logged or written to disk.
    token: Option<String>,
    port: String,
    logs: Vec<String>,
}

#[derive(Debug, Default)]
struct CommsState {
    loading: bool,
    entries: Vec<CommsEntry>,
    session_id: Option<String>,
    workspace: Option<String>,
    error: Option<String>,
}

impl CommsState {
    fn reset(&mut self) {
        self.entries.clear();
        self.session_id = None;
        self.workspace = None;
        self.error = None;
    }
}

/// The Comms screen's tail-follow state. The transcript is forced to its last
/// row when it opens or switches conversation; afterwards new content follows
/// only while the scroll area is already at the bottom. Scrolling up keeps the
/// person's anchor, and scrolling back down resumes the tail anchor.
#[derive(Debug)]
struct CommsFollow {
    visible_last_frame: bool,
    revision: u64,
    scrolled_revision: u64,
    at_bottom: bool,
    pending_initial_pin: bool,
    jump_requested: bool,
    anchor_rows: usize,
}

impl Default for CommsFollow {
    fn default() -> Self {
        Self {
            visible_last_frame: false,
            revision: 0,
            scrolled_revision: 0,
            at_bottom: true,
            pending_initial_pin: false,
            jump_requested: false,
            anchor_rows: 0,
        }
    }
}

impl CommsFollow {
    /// Mark the transcript as changed by worker events or a cleared session.
    fn content_changed(&mut self) {
        self.revision = self.revision.wrapping_add(1);
    }

    /// A different conversation was selected, so its first content pins again.
    fn session_changed(&mut self) {
        self.pending_initial_pin = true;
        self.jump_requested = false;
    }

    /// Whether this frame must pin the scroll area to its last row.
    fn should_follow(&self, has_content: bool) -> bool {
        has_content
            && (!self.visible_last_frame
                || self.pending_initial_pin
                || self.jump_requested
                || (self.at_bottom && self.scrolled_revision != self.revision))
    }

    /// The Comms page drew its transcript and reported whether it requested
    /// the tail and whether the viewport actually landed there. A follow that
    /// is still settling (egui animates scroll, and a thumbnail can change row
    /// height a frame later) stays pending until the measurement confirms it.
    fn mark_drawn(&mut self, has_content: bool, followed: bool, at_bottom: bool) {
        self.visible_last_frame = true;
        self.scrolled_revision = self.revision;
        if has_content && at_bottom {
            self.pending_initial_pin = false;
            self.jump_requested = false;
        } else if followed {
            self.pending_initial_pin = true;
        }
    }

    /// Record the rendered row count and whether the viewport ended at the
    /// last row. While at the bottom that count becomes the seen anchor; a new
    /// row arriving after the reader scrolls away is therefore unseen.
    fn observe_rows(&mut self, rows: usize, at_bottom: bool) {
        if at_bottom {
            self.anchor_rows = rows;
        }
        self.at_bottom = at_bottom;
    }

    /// The Jump to latest button was pressed; the next frame pins the bottom.
    fn request_jump(&mut self) {
        self.jump_requested = true;
    }

    /// Rows that arrived after the reader left the bottom.
    fn unseen_rows(&self, rows: usize) -> usize {
        if self.at_bottom {
            0
        } else {
            rows.saturating_sub(self.anchor_rows)
        }
    }

    /// The person is on another screen; the next Comms render starts at the end.
    fn mark_hidden(&mut self) {
        self.visible_last_frame = false;
    }
}

/// The Comms toolbar's filter chips. Each one narrows the same read-only
/// transcript; turn bookkeeping rows never count as matches.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum CommsFilter {
    #[default]
    All,
    Replies,
    Think,
    Tools,
    Issues,
}

impl CommsFilter {
    const ALL: [Self; 5] = [
        Self::All,
        Self::Replies,
        Self::Think,
        Self::Tools,
        Self::Issues,
    ];

    fn label(self) -> &'static str {
        match self {
            Self::All => "All",
            Self::Replies => "Replies",
            Self::Think => "Think",
            Self::Tools => "Tools",
            Self::Issues => "Issues",
        }
    }

    fn accepts(self, entry: &CommsEntry) -> bool {
        if !entry.is_row() {
            return false;
        }
        match self {
            Self::All => true,
            Self::Replies => matches!(
                entry.kind,
                EntryKind::User { .. } | EntryKind::Assistant { .. } | EntryKind::Queued { .. }
            ),
            Self::Think => matches!(entry.kind, EntryKind::Thinking { .. }),
            Self::Tools => matches!(entry.kind, EntryKind::Tool(_)),
            Self::Issues => entry.is_issue(),
        }
    }
}

/// View-only state for the Comms page. It never feeds back into a session and
/// is cleared for per-turn choices when the followed conversation changes.
#[derive(Debug, Default)]
struct CommsUiState {
    search: String,
    filter: CommsFilter,
    hidden_work_turns: BTreeSet<u64>,
}

impl CommsUiState {
    fn session_changed(&mut self) {
        self.hidden_work_turns.clear();
    }
}

/// Aggregated facts for one turn header. Built from the whole turn, not from
/// the filtered view, so a search never changes the step or token count.
#[derive(Debug, Default)]
struct TurnSummary {
    steps: BTreeSet<u64>,
    usage: Usage,
    start_ms: Option<u64>,
    end_ms: Option<u64>,
    completed: bool,
    active: bool,
    rows: usize,
}

/// Parsed Markdown cached by transcript row, so a populated Comms screen does
/// not re-parse every stable row on every frame.
#[derive(Debug, Default)]
struct MarkdownCache {
    rows: BTreeMap<usize, (String, Arc<Vec<markdown::Block>>)>,
}

impl MarkdownCache {
    fn blocks(&mut self, row: usize, text: &str) -> Arc<Vec<markdown::Block>> {
        if let Some((cached, blocks)) = self.rows.get(&row)
            && cached == text
        {
            return blocks.clone();
        }
        let blocks = Arc::new(markdown::parse(text));
        self.rows.insert(row, (text.to_owned(), blocks.clone()));
        blocks
    }

    fn clear(&mut self) {
        self.rows.clear();
    }
}

/// One decoded image thumbnail held as an egui texture.
enum PreviewSlot {
    Ready(egui::TextureHandle),
    Failed,
}

/// Frame-thread cache for off-thread attachment previews. Attachment ids are
/// content-addressed, so a texture never becomes stale for a different image.
#[derive(Default)]
struct PreviewCache {
    slots: BTreeMap<String, PreviewSlot>,
    requested: BTreeSet<String>,
}

impl PreviewCache {
    fn drain(&mut self, worker: &PreviewWorker, ctx: &egui::Context) {
        while let Some(event) = worker.try_recv() {
            match event {
                PreviewEvent::Loaded {
                    id,
                    width,
                    height,
                    pixels,
                } => {
                    let image = egui::ColorImage::from_rgba_unmultiplied(
                        [width as usize, height as usize],
                        pixels.as_slice(),
                    );
                    let texture = ctx.load_texture(
                        format!("vn-code-attachment-{id}"),
                        image,
                        egui::TextureOptions::LINEAR,
                    );
                    self.slots.insert(id, PreviewSlot::Ready(texture));
                }
                PreviewEvent::Failed { id } => {
                    self.slots.insert(id, PreviewSlot::Failed);
                }
            }
        }
    }

    /// The texture for an image attachment, queueing one worker request the
    /// first time its id is drawn. Missing or non-image references stay chips.
    fn texture(
        &mut self,
        worker: &PreviewWorker,
        attachment: &Attachment,
    ) -> Option<egui::TextureHandle> {
        if attachment.kind != AttachmentKind::Image {
            return None;
        }
        let id = attachment.id.as_deref()?;
        if let Some(slot) = self.slots.get(id) {
            return match slot {
                PreviewSlot::Ready(texture) => Some(texture.clone()),
                PreviewSlot::Failed => None,
            };
        }
        if self.requested.insert(id.to_string()) {
            worker.request(id);
        }
        None
    }
}

/// The live SDK attach view of the running web harness's session.
#[derive(Debug, Default)]
struct LiveComms {
    connected: bool,
    session_id: Option<String>,
    workspace: Option<String>,
    entries: Vec<CommsEntry>,
    /// The process-local assistant blocks while a step is streaming.
    stream: LiveStream,
    error: Option<String>,
}

/// The `session/list` snapshot the Access page renders: every conversation and
/// workspace the running web harness lets this app see.
#[derive(Debug, Default)]
struct AccessState {
    sessions: Vec<SessionSummary>,
    loaded: bool,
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
            token: None,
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
    comms_worker: CommsWorker,
    attach_worker: AttachWorker,
    web: WebState,
    comms: CommsState,
    live_comms: LiveComms,
    comms_follow: CommsFollow,
    comms_active: bool,
    comms_ui: CommsUiState,
    markdown_cache: MarkdownCache,
    previews: PreviewCache,
    preview_worker: PreviewWorker,
    access: AccessState,
    access_active: bool,
    last_comms_refresh: Option<Instant>,
    log_open: bool,
    setup_open: bool,
    notice: Option<Notice>,
}

impl App {
    /// Build the window state and start the web-harness supervisor thread.
    pub(crate) fn new(meta: AppMeta, prefs: Prefs, paths: Paths, ctx: egui::Context) -> Self {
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
        let dsh_home = crate::web_worker::repository_root()
            .and_then(|root| crate::web_worker::resolve_home(&root, &paths));
        let comms_worker = CommsWorker::spawn(paths.clone());
        let web_worker = WebWorker::spawn(paths);
        let preview_worker = PreviewWorker::spawn(dsh_home, ctx.clone());
        let attach_worker = AttachWorker::spawn(ctx);
        let chrome = Chrome::new(meta, Pane::Runtime, prefs.value());
        Self {
            chrome,
            prefs,
            web_worker,
            comms_worker,
            attach_worker,
            web: WebState::default(),
            comms: CommsState::default(),
            live_comms: LiveComms::default(),
            comms_follow: CommsFollow::default(),
            comms_active: false,
            comms_ui: CommsUiState::default(),
            markdown_cache: MarkdownCache::default(),
            previews: PreviewCache::default(),
            preview_worker,
            access: AccessState::default(),
            access_active: false,
            last_comms_refresh: None,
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
        loop {
            match self.comms_worker.events.try_recv() {
                Ok(event) => self.accept_comms(event),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.comms.loading = false;
                    self.comms.error = Some("the Comms reader stopped".to_string());
                    break;
                }
            }
        }
        loop {
            match self.attach_worker.events.try_recv() {
                Ok(event) => self.accept_attach(event),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.live_comms.connected = false;
                    self.live_comms.error = Some("the live attach reader stopped".to_string());
                    break;
                }
            }
        }
    }

    fn accept_attach(&mut self, event: AttachEvent) {
        let mut content_changed = false;
        match event {
            AttachEvent::Connected {
                session_id,
                workspace,
            } => {
                self.live_comms.connected = true;
                self.live_comms.session_id = Some(session_id);
                self.live_comms.workspace = workspace;
                self.live_comms.entries.clear();
                self.live_comms.stream = LiveStream::default();
                self.live_comms.error = None;
                self.markdown_cache.clear();
                self.comms_follow.session_changed();
                self.comms_ui.session_changed();
                content_changed = true;
            }
            AttachEvent::Frame { frame } => {
                apply_attach_frame(&mut self.live_comms, frame);
                content_changed = true;
            }
            AttachEvent::Access { sessions } => {
                self.access.sessions = sessions;
                self.access.loaded = true;
            }
            AttachEvent::Waiting => {
                self.live_comms = LiveComms::default();
                self.markdown_cache.clear();
                content_changed = true;
            }
            AttachEvent::Error { message } => {
                self.live_comms.connected = false;
                self.live_comms.error = Some(message);
            }
            AttachEvent::Disconnected => {
                self.live_comms.connected = false;
            }
        }
        if content_changed {
            self.comms_follow.content_changed();
        }
    }

    fn refresh_attach(&mut self) {
        if let (Some(address), Some(token)) = (self.web.address.clone(), self.web.token.clone())
            && !self.attach_worker.send(AttachCommand::Configure {
                base_url: address,
                token,
            })
        {
            self.live_comms.error = Some("the live attach reader is not running".to_string());
        }
    }

    fn reset_attach(&mut self) {
        self.web.token = None;
        self.live_comms = LiveComms::default();
        self.access = AccessState::default();
        self.comms_follow.content_changed();
        let _ = self.attach_worker.send(AttachCommand::Disconnect);
    }

    fn accept_comms(&mut self, event: CommsEvent) {
        match event {
            CommsEvent::Loaded {
                session_id,
                entries,
            } => {
                let switched = self.comms.session_id.as_deref() != Some(session_id.as_str());
                self.comms.entries = entries;
                self.comms.session_id = Some(session_id);
                self.comms.workspace = crate::web_worker::repository_root()
                    .map(|root| root.to_string_lossy().into_owned());
                self.comms.error = None;
                self.comms.loading = false;
                self.markdown_cache.clear();
                if switched {
                    self.comms_follow.session_changed();
                    self.comms_ui.session_changed();
                }
                self.comms_follow.content_changed();
            }
            CommsEvent::Unchanged => {
                self.comms.loading = false;
            }
            CommsEvent::Empty => {
                self.comms.reset();
                self.comms.loading = false;
                self.markdown_cache.clear();
                self.comms_follow.content_changed();
            }
            CommsEvent::Error { message } => {
                self.comms.error = Some(message);
                self.comms.loading = false;
            }
        }
    }

    fn refresh_comms(&mut self) {
        if self.comms.loading {
            return;
        }
        self.comms.loading = true;
        self.last_comms_refresh = Some(Instant::now());
        if !self.comms_worker.send(CommsCommand::Refresh) {
            self.comms.loading = false;
            self.comms.error = Some("the Comms reader is not running".to_string());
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
            WebEvent::Attach {
                generation,
                address,
                token,
            } => {
                if generation == self.web.generation {
                    self.web.token = Some(token.clone());
                    let _ = self.attach_worker.send(AttachCommand::Configure {
                        base_url: address,
                        token,
                    });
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
                    self.reset_attach();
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
                    self.reset_attach();
                }
            }
            WebEvent::Stopped { generation } => {
                if generation == self.web.generation {
                    self.web.busy = false;
                    self.web.phase = WebPhase::Stopped;
                    self.web.address = None;
                    self.web.push_log("web harness stopped".to_string());
                    self.reset_attach();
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
        self.reset_attach();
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
        self.reset_attach();
        if !self.web_worker.send(WebCommand::Stop) {
            self.web.busy = false;
            self.notice = Some(Notice::error("the web-harness supervisor is not running"));
        }
    }

    fn handle(&mut self, action: Action) {
        match action {
            Action::Start => self.start_web(),
            Action::Stop => self.stop_web(),
            Action::RefreshComms => {
                self.refresh_comms();
                self.refresh_attach();
            }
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
        self.previews.drain(&self.preview_worker, ui.ctx());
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

        let mut page = PageState {
            web: &mut self.web,
            comms: &self.comms,
            live_comms: &self.live_comms,
            access: &self.access,
            comms_follow: &mut self.comms_follow,
            comms_ui: &mut self.comms_ui,
            markdown_cache: &mut self.markdown_cache,
            previews: &mut self.previews,
            preview_worker: &self.preview_worker,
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
        let on_comms = self.chrome.screen_slug() == "comms";
        let on_access = self.chrome.screen_slug() == "access";
        if on_comms && !self.comms_active {
            self.refresh_comms();
            if !self.live_comms.connected {
                self.refresh_attach();
            }
        }
        if on_access && !self.access_active && !self.live_comms.connected {
            self.refresh_attach();
        }
        self.comms_active = on_comms;
        self.access_active = on_access;
        if !on_comms {
            self.comms_follow.mark_hidden();
        }
        // The chrome applies the shared theme at the top of its frame; restore
        // the button fills before the modals and the next frame draw.
        look::apply_controls(ui.ctx());

        self.show_log_modal(ui.ctx());
        self.show_setup_modal(ui.ctx());
        if on_comms
            && !self.comms.loading
            && self
                .last_comms_refresh
                .is_none_or(|at| at.elapsed() >= Duration::from_millis(1_500))
        {
            self.refresh_comms();
        }

        let current_prefs = self.chrome.prefs();
        if current_prefs != *self.prefs.value() {
            self.prefs.set(current_prefs);
            if let Err(error) = self.prefs.save() {
                self.notice = Some(Notice::warn(format!("preferences not saved: {error}")));
            }
        }

        let active = self.web.busy || self.web.phase.is_active();
        let mut interval = if self.web.busy {
            Duration::from_millis(100)
        } else if active {
            Duration::from_millis(250)
        } else {
            Duration::from_millis(500)
        };
        if on_comms || on_access {
            interval = interval.min(Duration::from_millis(500));
        }
        ui.ctx().request_repaint_after(interval);
    }

    fn show_log_modal(&mut self, ctx: &egui::Context) {
        if !self.log_open {
            return;
        }
        let palette = palette(ctx);
        let logs = &mut self.web.logs;
        // One immutable buffer for the whole log: a read-only TextEdit selects
        // like a terminal (drag or Ctrl+A, then Ctrl+C), and its lines follow
        // the font's row height instead of `item_spacing.y`.
        let lines = logs.len();
        let body = logs.join("\n");
        let shown = modal::show_with(
            ctx,
            "vn-code-log",
            "Log — web harness",
            modal::Size::fixed(760.0, 460.0),
            &Labels::ENGLISH,
            |ui| {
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
                });
                ui.separator();
                ScrollArea::vertical()
                    .id_salt("vn-code-log-scroll")
                    .stick_to_bottom(true)
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        if logs.is_empty() {
                            ui.label(RichText::new("No runtime output yet.").color(palette.text_3));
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
            },
        );
        self.log_open = !shown.closed;
    }

    fn show_setup_modal(&mut self, ctx: &egui::Context) {
        if !self.setup_open {
            return;
        }
        let palette = palette(ctx);
        let web = &mut self.web;
        let shown = modal::show_with(
            ctx,
            "vn-code-setup",
            "Setup — web harness",
            modal::Size::width(560.0),
            &Labels::ENGLISH,
            |ui| {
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
                        Label::new(RichText::new(value).monospace().color(palette.text_2)).wrap(),
                    );
                    ui.add_space(4.0);
                }
                ui.label(
                    RichText::new(
                        "The launch token is passed to the browser and, in memory only, to \
                         the web attach reader; it is never shown in the app log. Session \
                         control for the web profile stays in the browser.",
                    )
                    .small()
                    .color(palette.text_4),
                );
            },
        );
        self.setup_open = !shown.closed;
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

/// Fold one `session/follow` frame into the live Comms view. Kept free of
/// `App` so the frame shapes are unit-testable without a window.
fn apply_attach_frame(live: &mut LiveComms, frame: serde_json::Value) {
    match frame.get("type").and_then(serde_json::Value::as_str) {
        Some("snapshot") => {
            live.entries.clear();
            live.stream = LiveStream::default();
            if let Some(records) = frame.get("records").and_then(serde_json::Value::as_array) {
                for record in records {
                    if let Some(event) = record.get("event") {
                        crate::comms::apply_event(&mut live.entries, event);
                    }
                }
            }
            if let Some(active) = frame.pointer("/assistantStream/activeAttempt")
                && let Some(stream) = active.get("stream").and_then(serde_json::Value::as_array)
            {
                live.stream.apply_baseline(
                    stream,
                    active.get("turn").and_then(serde_json::Value::as_u64),
                    active.get("step").and_then(serde_json::Value::as_u64),
                    active.get("time").and_then(serde_json::Value::as_u64),
                );
            }
        }
        Some("event") => {
            if let Some(event) = frame.get("event") {
                crate::comms::apply_event(&mut live.entries, event);
                if matches!(
                    event.get("type").and_then(serde_json::Value::as_str),
                    Some("assistant/message" | "assistant/attempt")
                ) {
                    live.stream.clear();
                }
            }
        }
        Some("assistant-stream") => {
            if let Some(stream_frame) = frame.get("frame") {
                match stream_frame.get("type").and_then(serde_json::Value::as_str) {
                    Some("start") => live.stream.start(
                        stream_frame.get("turn").and_then(serde_json::Value::as_u64),
                        stream_frame.get("step").and_then(serde_json::Value::as_u64),
                        stream_frame.get("time").and_then(serde_json::Value::as_u64),
                    ),
                    Some("chunk") => {
                        if let Some(chunk) = stream_frame.get("chunk") {
                            live.stream.apply_chunk(chunk);
                        }
                    }
                    Some("end") => {
                        if stream_frame
                            .pointer("/outcome/kind")
                            .and_then(serde_json::Value::as_str)
                            == Some("abandoned")
                        {
                            live.stream.clear();
                        } else {
                            live.stream.finish();
                        }
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
}

/// The page bodies. They borrow the state the chrome does not own; the chrome
/// itself is borrowed separately by [`App::frame`].
struct PageState<'a> {
    web: &'a mut WebState,
    comms: &'a CommsState,
    live_comms: &'a LiveComms,
    access: &'a AccessState,
    comms_follow: &'a mut CommsFollow,
    comms_ui: &'a mut CommsUiState,
    markdown_cache: &'a mut MarkdownCache,
    previews: &'a mut PreviewCache,
    preview_worker: &'a PreviewWorker,
}

impl PageState<'_> {
    fn show(&mut self, ui: &mut Ui, pane: Pane) -> Vec<Action> {
        // Runs after the chrome has applied the shared theme in this frame, so
        // the page's own buttons never paint the default grey for a frame.
        look::apply_controls(ui.ctx());
        match pane {
            Pane::Runtime => self.runtime(ui),
            Pane::Comms => self.comms_page(ui),
            Pane::Access => self.access_page(ui),
        }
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

    fn comms_page(&mut self, ui: &mut Ui) -> Vec<Action> {
        let mut actions = Vec::new();
        let palette = palette(ui.ctx());
        page_heading(ui, Pane::Comms.label(), Pane::Comms.subtitle(), &palette);
        let live = self.live_comms;
        let log = self.comms;
        let live_active = live.connected || !live.entries.is_empty() || !live.stream.is_empty();
        let entries: &[CommsEntry] = if live_active {
            &live.entries
        } else {
            &log.entries
        };
        let stream_entries = if live_active {
            live.stream.entries()
        } else {
            Vec::new()
        };
        let streaming = live_active && live.stream.is_active();
        let has_content = entries
            .iter()
            .chain(stream_entries.iter())
            .any(CommsEntry::is_row);
        let session_id = if live_active {
            live.session_id.as_deref()
        } else {
            log.session_id.as_deref()
        };
        let session_label = session_id.map_or_else(
            || "no session yet".to_string(),
            |id| {
                format!(
                    "{} · session {id}",
                    if live_active {
                        "live attach"
                    } else {
                        "session log"
                    }
                )
            },
        );
        let workspace = if live_active {
            live.workspace.as_deref()
        } else {
            log.workspace.as_deref()
        }
        .unwrap_or("—");
        let source = TranscriptSource {
            workspace,
            conversation: session_id.unwrap_or("—"),
        };
        let error = if live_active {
            live.error.as_deref()
        } else {
            log.error.as_deref()
        }
        .map(str::to_string);
        let live_error = if live_active {
            None
        } else {
            live.error.as_deref().map(str::to_string)
        };
        let loading = if live_active { false } else { log.loading };
        let empty_text = if live_active {
            if streaming {
                "The agent is starting. Waiting for the first block…"
            } else {
                "Connected. Waiting for agent activity…"
            }
        } else if loading {
            "Reading the current web session…"
        } else if error.is_some() {
            ""
        } else {
            "No web session activity yet. Open a chat in the browser, then refresh."
        };

        // Ctrl+F focuses the transcript search wherever the reader's focus was.
        let search_id = ui.make_persistent_id("vn-code-comms-search");
        if ui.input_mut(|input| input.consume_key(egui::Modifiers::COMMAND, egui::Key::F)) {
            ui.memory_mut(|memory| memory.request_focus(search_id));
        }

        let query = self.comms_ui.search.trim().to_lowercase();
        let filter = self.comms_ui.filter;
        let filtering = !query.is_empty() || filter != CommsFilter::All;
        let visible_rows: Vec<(usize, &CommsEntry, bool)> = entries
            .iter()
            .enumerate()
            .map(|(index, entry)| (index, entry, false))
            .chain(
                stream_entries
                    .iter()
                    .enumerate()
                    .map(|(index, entry)| (entries.len() + index, entry, true)),
            )
            .filter(|(_, entry, _)| {
                filter.accepts(entry) && (query.is_empty() || entry_matches_query(entry, &query))
            })
            .collect();
        let summaries = summarize_turns(entries, &stream_entries, live_active);
        let rendered_row_count = visible_rows
            .iter()
            .filter(|(_, entry, _)| {
                entry.turn.is_none_or(|turn| {
                    !(summaries.get(&turn).is_some_and(|summary| !summary.active)
                        && self.comms_ui.hidden_work_turns.contains(&turn)
                        && entry.is_work_detail())
                })
            })
            .count();
        let total_rows = entries
            .iter()
            .chain(stream_entries.iter())
            .filter(|entry| entry.is_row())
            .count();
        let follow = self.comms_follow.should_follow(has_content);
        let jump_follow = follow && self.comms_follow.jump_requested;
        let unseen = self.comms_follow.unseen_rows(rendered_row_count);
        let comms_ui = &mut *self.comms_ui;
        let markdown_cache = &mut *self.markdown_cache;
        let previews = &mut *self.previews;
        let preview_worker = self.preview_worker;
        let mut scroll_metrics = None;
        let mut jump_clicked = false;
        Frame::new()
            .fill(palette.surface)
            .stroke(Stroke::new(1.0, palette.border))
            .corner_radius(10)
            .inner_margin(Margin::same(14))
            .show(ui, |ui| {
                ui.set_min_size(ui.available_size());
                ui.scope(|ui| {
                    // The shared theme's 28-point controls are sized for page
                    // actions; the transcript toolbar is a dense strip.
                    ui.spacing_mut().button_padding = egui::vec2(7.0, 1.5);
                    ui.spacing_mut().interact_size.y = 20.0;
                    ui.horizontal(|ui| {
                        if ui
                            .add(egui::Button::new(RichText::new("Refresh").size(11.5)))
                            .clicked()
                        {
                            actions.push(Action::RefreshComms);
                        }
                        if ui
                            .add_enabled(
                                has_content,
                                egui::Button::new(RichText::new("Copy all").size(11.5)),
                            )
                            .clicked()
                        {
                            ui.ctx()
                                .copy_text(comms_transcript(entries, &stream_entries));
                        }
                        if loading || streaming {
                            ui.spinner();
                        }
                        ui.add(
                            Label::new(RichText::new(&session_label).small().color(palette.text_3))
                                .truncate(),
                        );
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            let search = ui.add(
                                TextEdit::singleline(&mut comms_ui.search)
                                    .id(search_id)
                                    .desired_width(210.0)
                                    .margin(Margin::symmetric(6, 2))
                                    .font(egui::FontId::proportional(11.5))
                                    .hint_text("Search"),
                            );
                            if search.has_focus()
                                && ui.input(|input| input.key_pressed(egui::Key::Escape))
                            {
                                comms_ui.search.clear();
                            }
                            if !comms_ui.search.is_empty()
                                && ui.small_button("×").on_hover_text("Clear search").clicked()
                            {
                                comms_ui.search.clear();
                            }
                        });
                    });
                    ui.horizontal_wrapped(|ui| {
                        ui.spacing_mut().item_spacing.x = 6.0;
                        for option in CommsFilter::ALL {
                            if ui
                                .selectable_label(
                                    comms_ui.filter == option,
                                    RichText::new(option.label()).size(11.0),
                                )
                                .clicked()
                            {
                                comms_ui.filter = option;
                            }
                        }
                        if filtering {
                            ui.label(
                                RichText::new(format!(
                                    "· {} of {total_rows} rows",
                                    visible_rows.len()
                                ))
                                .size(10.5)
                                .color(palette.text_4),
                            );
                            if ui.small_button("Clear filters").clicked() {
                                comms_ui.search.clear();
                                comms_ui.filter = CommsFilter::All;
                            }
                        }
                    });
                });
                if let Some(error) = &error {
                    ui.label(RichText::new(error).color(palette.danger));
                }
                if let Some(error) = &live_error {
                    ui.label(
                        RichText::new(format!("Live attach unavailable: {error}"))
                            .small()
                            .color(palette.warn),
                    );
                }
                ui.separator();
                if !summaries.is_empty() {
                    show_turn_shelf(ui, &summaries, &mut comms_ui.hidden_work_turns, &palette);
                    ui.separator();
                }
                ui.add_space(6.0);

                let mut scroll_area = ScrollArea::vertical()
                    .id_salt("vn-code-comms-scroll")
                    .auto_shrink([false, false])
                    .stick_to_bottom(true);
                if jump_follow {
                    // Jumping back is an explicit navigation action, so land on
                    // the tail in this frame instead of waiting on an animation
                    // the click's own repaint may not finish.
                    scroll_area = scroll_area.animated(false);
                }
                let scroll_output = scroll_area.show(ui, |ui| {
                    if !has_content {
                        ui.label(RichText::new(empty_text).color(palette.text_3));
                    } else if visible_rows.is_empty() {
                        ui.label(
                            RichText::new(if query.is_empty() {
                                "No rows match this filter."
                            } else {
                                "No rows match this search."
                            })
                            .color(palette.text_3),
                        );
                        if ui.small_button("Clear filters").clicked() {
                            comms_ui.search.clear();
                            comms_ui.filter = CommsFilter::All;
                        }
                    } else {
                        ui.spacing_mut().item_spacing.y = 4.0;
                        let mut row_ctx = RowContext {
                            palette: &palette,
                            source: &source,
                            markdown_cache,
                            previews,
                            preview_worker,
                        };
                        for (index, entry, is_stream) in &visible_rows {
                            if let Some(turn) = entry.turn
                                && let Some(summary) = summaries.get(&turn)
                                && !summary.active
                                && comms_ui.hidden_work_turns.contains(&turn)
                                && entry.is_work_detail()
                            {
                                continue;
                            }
                            show_comms_entry(
                                ui,
                                *index,
                                entry,
                                *is_stream && streaming,
                                &mut row_ctx,
                            );
                        }
                    }
                    if follow {
                        ui.scroll_to_cursor(Some(Align::BOTTOM));
                    }
                });
                let content_height = scroll_output.content_size.y;
                let viewport_height = scroll_output.inner_rect.height();
                let offset = scroll_output.state.clamped_offset().y;
                let max_scroll = (content_height - viewport_height).max(0.0);
                let at_bottom_now = offset >= max_scroll - 2.0;
                scroll_metrics = Some((content_height, viewport_height, offset, at_bottom_now));

                // A follow request is applied to the scroll area during this
                // frame; the measured offset can still be the previous one.
                // Never show the jump button on the frame that is pinning.
                if follow || at_bottom_now || visible_rows.is_empty() {
                    return;
                }
                let label = if unseen > 0 {
                    format!("↓ {unseen} new below · Jump to latest")
                } else {
                    "↓ Jump to latest".to_string()
                };
                let pos = egui::pos2(
                    (scroll_output.inner_rect.right() - 230.0)
                        .max(scroll_output.inner_rect.left() + 8.0),
                    scroll_output.inner_rect.bottom() - 42.0,
                );
                egui::Area::new(ui.make_persistent_id("vn-code-comms-jump-latest"))
                    .order(egui::Order::Foreground)
                    .movable(false)
                    .fade_in(false)
                    .fixed_pos(pos)
                    .show(ui.ctx(), |ui| {
                        let button = egui::Button::new(
                            RichText::new(&label)
                                .size(11.0)
                                .strong()
                                .color(palette.accent),
                        )
                        .corner_radius(16.0);
                        if ui.add(button).clicked() {
                            jump_clicked = true;
                        }
                    });
            });
        let at_bottom = scroll_metrics.is_none_or(|(_, _, _, at_bottom)| at_bottom);
        if jump_clicked {
            self.comms_follow.request_jump();
            ui.ctx().request_repaint();
        }
        self.comms_follow
            .mark_drawn(has_content, follow, at_bottom || !has_content);
        self.comms_follow
            .observe_rows(rendered_row_count, at_bottom || !has_content);
        if follow && !at_bottom && has_content {
            ui.ctx().request_repaint();
        }
        actions
    }
    fn access_page(&mut self, ui: &mut Ui) -> Vec<Action> {
        let palette = palette(ui.ctx());
        let repo = self
            .web
            .repo
            .clone()
            .or_else(|| {
                crate::web_worker::repository_root().map(|root| root.to_string_lossy().into_owned())
            })
            .unwrap_or_else(|| "—".to_string());
        let home = self.web.home.clone().unwrap_or_else(|| "~/.dsh".into());
        let profile = Path::new(&home)
            .join("profiles")
            .join("web")
            .display()
            .to_string();
        let sessions_dir = Path::new(&home).join("sessions").display().to_string();
        let controls = [
            ("Workspace", repo),
            ("DSH home", home),
            ("Web profile", profile),
            ("Sessions", sessions_dir),
            (
                "DSH pin",
                self.web.version.clone().unwrap_or_else(|| "—".into()),
            ),
            (
                "DSH runtime",
                self.web.runtime.clone().unwrap_or_else(|| "—".into()),
            ),
            (
                "Loopback",
                self.web
                    .address
                    .clone()
                    .unwrap_or_else(|| "not running".into()),
            ),
        ];

        access_section(ui, "DSH control locations", "", &palette);
        Frame::new()
            .fill(palette.surface)
            .stroke(Stroke::new(1.0, palette.border))
            .corner_radius(8)
            .inner_margin(Margin::symmetric(16, 12))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                egui::Grid::new("vn-code-access-controls")
                    .num_columns(2)
                    .spacing([20.0, 8.0])
                    .show(ui, |ui| {
                        for (label, value) in controls {
                            ui.label(
                                RichText::new(label.to_uppercase())
                                    .size(9.0)
                                    .color(palette.text_4),
                            );
                            ui.add(
                                Label::new(
                                    RichText::new(value)
                                        .monospace()
                                        .size(11.0)
                                        .color(palette.text_2),
                                )
                                .wrap(),
                            );
                            ui.end_row();
                        }
                    });
            });
        ui.add_space(16.0);

        let workspaces = workspace_summaries(&self.access.sessions);
        access_section(
            ui,
            "Workspaces",
            &format!("{} visible", workspaces.len()),
            &palette,
        );
        if workspaces.is_empty() {
            access_empty_note(ui, self.access.loaded, "workspaces", &palette);
        } else {
            for (workspace, conversations, running) in &workspaces {
                Frame::new()
                    .fill(palette.surface_2)
                    .stroke(Stroke::new(1.0, palette.border))
                    .corner_radius(8)
                    .inner_margin(Margin::symmetric(14, 10))
                    .show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.horizontal(|ui| {
                            ui.add(
                                Label::new(
                                    RichText::new(workspace)
                                        .monospace()
                                        .size(11.5)
                                        .color(palette.text_2),
                                )
                                .truncate(),
                            );
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                ui.label(
                                    RichText::new(format!(
                                        "{conversations} {}",
                                        if *conversations == 1 {
                                            "conversation"
                                        } else {
                                            "conversations"
                                        }
                                    ))
                                    .size(11.0)
                                    .color(palette.text_3),
                                );
                                if *running > 0 {
                                    ui.label(
                                        RichText::new(format!("{running} running"))
                                            .size(11.0)
                                            .color(palette.ok),
                                    );
                                }
                            });
                        });
                    });
                ui.add_space(4.0);
            }
        }
        ui.add_space(12.0);

        let mut conversations: Vec<&SessionSummary> = self.access.sessions.iter().collect();
        conversations.sort_by(|left, right| {
            right
                .running
                .cmp(&left.running)
                .then_with(|| right.updated_at.cmp(&left.updated_at))
                .then_with(|| left.session_id.cmp(&right.session_id))
        });
        access_section(
            ui,
            "Conversations",
            &format!("{} visible", conversations.len()),
            &palette,
        );
        if conversations.is_empty() {
            access_empty_note(ui, self.access.loaded, "conversations", &palette);
        } else {
            for session in conversations {
                let state = if session.running {
                    ("running", palette.ok)
                } else if session.blank {
                    ("blank", palette.text_3)
                } else {
                    ("idle", palette.text_3)
                };
                Frame::new()
                    .fill(palette.surface_2)
                    .stroke(Stroke::new(1.0, palette.border))
                    .corner_radius(8)
                    .inner_margin(Margin::symmetric(14, 10))
                    .show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.horizontal(|ui| {
                            ui.label(
                                RichText::new(format!("● {}", state.0))
                                    .size(11.0)
                                    .color(state.1),
                            );
                            ui.add(
                                Label::new(
                                    RichText::new(&session.session_id)
                                        .monospace()
                                        .size(11.5)
                                        .color(palette.text_2),
                                )
                                .truncate(),
                            );
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                ui.label(
                                    RichText::new(relative_age(session.updated_at))
                                        .size(11.0)
                                        .color(palette.text_3),
                                );
                            });
                        });
                        ui.horizontal_wrapped(|ui| {
                            let workspace = session
                                .cwd
                                .as_deref()
                                .filter(|path| !path.trim().is_empty())
                                .unwrap_or("(no workspace)");
                            ui.label(
                                RichText::new(format!("workspace {workspace}"))
                                    .monospace()
                                    .size(10.0)
                                    .color(palette.text_4),
                            );
                            if session.parent_session_id.is_some() {
                                ui.label(RichText::new("subagent").size(11.0).color(palette.tool));
                            } else {
                                ui.label(
                                    RichText::new("root conversation")
                                        .size(11.0)
                                        .color(palette.text_3),
                                );
                            }
                            if !session.agent_available {
                                ui.label(
                                    RichText::new("agent unavailable")
                                        .size(11.0)
                                        .color(palette.warn),
                                );
                            }
                            if session.blank {
                                ui.label(
                                    RichText::new("no turns yet")
                                        .size(11.0)
                                        .color(palette.text_3),
                                );
                            }
                        });
                    });
                ui.add_space(4.0);
            }
        }
        Vec::new()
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

fn access_section(ui: &mut Ui, title: &str, detail: &str, palette: &Palette) {
    ui.horizontal(|ui| {
        ui.label(RichText::new(title).size(15.0).strong().color(palette.text));
        if !detail.is_empty() {
            ui.label(RichText::new(detail).small().color(palette.text_3));
        }
    });
    ui.add_space(6.0);
}

fn access_empty_note(ui: &mut Ui, loaded: bool, noun: &str, palette: &Palette) {
    let message = if loaded {
        format!("No accessible {noun} were reported by the running web harness.")
    } else {
        "Waiting for the running web harness to report what this session can access.".to_string()
    };
    Frame::new()
        .fill(palette.surface_2)
        .stroke(Stroke::new(1.0, palette.border))
        .corner_radius(8)
        .inner_margin(Margin::symmetric(14, 10))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.add(Label::new(RichText::new(message).size(12.0).color(palette.text_3)).wrap());
        });
}

fn workspace_summaries(sessions: &[SessionSummary]) -> Vec<(String, usize, usize)> {
    let mut counts: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    for session in sessions {
        let workspace = session
            .cwd
            .clone()
            .filter(|path| !path.trim().is_empty())
            .unwrap_or_else(|| "(no workspace)".to_string());
        let entry = counts.entry(workspace).or_insert((0, 0));
        entry.0 += 1;
        if session.running {
            entry.1 += 1;
        }
    }
    counts
        .into_iter()
        .map(|(workspace, (conversations, running))| (workspace, conversations, running))
        .collect()
}

fn relative_age(updated_at_ms: u64) -> String {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| {
            u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
        });
    let seconds = now_ms.saturating_sub(updated_at_ms) / 1_000;
    if seconds < 45 {
        "just now".to_string()
    } else if seconds < 3_600 {
        format!("{}m ago", seconds / 60)
    } else if seconds < 86_400 {
        format!("{}h ago", seconds / 3_600)
    } else {
        format!("{}d ago", seconds / 86_400)
    }
}

/// The shared page heading for a screen that owns its scroll area (Comms).
/// Matches the shell's page header so both rail screens read as one product.
fn page_heading(ui: &mut Ui, title: &str, subtitle: &str, palette: &Palette) {
    ui.add_space(4.0);
    ui.vertical(|ui| {
        ui.spacing_mut().item_spacing.y = 1.0;
        ui.label(
            RichText::new(title)
                .size(theme::PAGE_HEADING)
                .family(vn_ui::fonts::semibold())
                .color(palette.text),
        );
        ui.label(
            RichText::new(subtitle)
                .size(theme::PAGE_SUBTITLE)
                .color(palette.text_3),
        );
    });
    ui.add_space(10.0);
    let (rect, _) = ui.allocate_exact_size(egui::vec2(ui.available_width(), 1.0), Sense::hover());
    ui.painter().hline(
        rect.x_range(),
        rect.center().y,
        Stroke::new(1.0, palette.border),
    );
    ui.add_space(16.0);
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

/// Where a transcript row came from, repeated under the row.
struct TranscriptSource<'a> {
    workspace: &'a str,
    conversation: &'a str,
}

struct RowContext<'a, 's> {
    palette: &'a Palette,
    source: &'a TranscriptSource<'s>,
    markdown_cache: &'a mut MarkdownCache,
    previews: &'a mut PreviewCache,
    preview_worker: &'a PreviewWorker,
}

fn summarize_turns(
    entries: &[CommsEntry],
    stream_entries: &[CommsEntry],
    live_active: bool,
) -> BTreeMap<u64, TurnSummary> {
    let mut summaries: BTreeMap<u64, TurnSummary> = BTreeMap::new();
    for entry in entries.iter().chain(stream_entries) {
        let Some(turn) = entry.turn else {
            continue;
        };
        let summary = summaries.entry(turn).or_default();
        if entry.is_row() {
            summary.rows += 1;
        }
        if let Some(step) = entry.step {
            summary.steps.insert(step);
        }
        if let Some(usage) = entry.usage {
            summary.usage.add(&usage);
        }
        if let Some(time) = entry.time_ms {
            summary.start_ms = Some(summary.start_ms.map_or(time, |start| start.min(time)));
            summary.end_ms = Some(summary.end_ms.map_or(time, |end| end.max(time)));
        }
        if matches!(entry.kind, EntryKind::TurnEnd { .. }) {
            summary.completed = true;
        }
    }
    let latest = summaries
        .iter()
        .filter(|(_, summary)| summary.rows > 0)
        .map(|(turn, _)| *turn)
        .max();
    for (turn, summary) in &mut summaries {
        summary.active = live_active && Some(*turn) == latest && !summary.completed;
    }
    summaries.retain(|_, summary| summary.rows > 0);
    summaries
}

fn entry_matches_query(entry: &CommsEntry, query: &str) -> bool {
    let haystack = format!(
        "{}\n{}\n{}",
        entry.kind_label(),
        entry.id,
        comms_entry_transcript(entry)
    );
    haystack.to_lowercase().contains(query)
}

fn format_tokens(tokens: u64) -> String {
    if tokens >= 1_000_000 {
        format!("{:.1}M", tokens as f64 / 1_000_000.0)
    } else if tokens >= 1_000 {
        format!("{:.1}k", tokens as f64 / 1_000.0)
    } else {
        tokens.to_string()
    }
}

fn format_duration(ms: u64) -> String {
    if ms >= 60_000 {
        format!("{}m {:02}s", ms / 60_000, (ms % 60_000) / 1_000)
    } else if ms >= 1_000 {
        format!("{:.1}s", ms as f64 / 1_000.0)
    } else {
        format!("{ms}ms")
    }
}

fn turn_metrics(summary: &TurnSummary) -> String {
    let mut parts = Vec::new();
    let steps = summary.steps.len();
    if steps > 0 {
        parts.push(format!(
            "{steps} {}",
            if steps == 1 { "step" } else { "steps" }
        ));
    }
    let tokens = summary.usage.total();
    if tokens > 0 {
        parts.push(format!("{} tok", format_tokens(tokens)));
    }
    if let Some(cache) = summary.usage.cache_hit_percent()
        && summary.usage.cache_read_tokens > 0
    {
        parts.push(format!("{cache}% cache"));
    }
    if let (Some(start), Some(end)) = (summary.start_ms, summary.end_ms)
        && summary.completed
    {
        parts.push(format_duration(end.saturating_sub(start)));
    }
    parts.join(" · ")
}

fn show_turn_shelf(
    ui: &mut Ui,
    summaries: &BTreeMap<u64, TurnSummary>,
    hidden_work: &mut BTreeSet<u64>,
    palette: &Palette,
) {
    let count = summaries.len();
    if count == 0 {
        return;
    }
    let latest = summaries.keys().next_back().copied();
    let row_count = count as f32;
    let content_height =
        row_count * COMMS_TURN_ROW_HEIGHT + (row_count - 1.0).max(0.0) * COMMS_TURN_ROW_GAP;
    let top_space = (COMMS_TURN_SHELF_HEIGHT - content_height).max(0.0);
    let signature = (latest, count);
    let signature_id = ui.make_persistent_id("vn-code-comms-turn-shelf-signature");
    let signature_changed =
        ui.data(|data| data.get_temp::<(Option<u64>, usize)>(signature_id)) != Some(signature);
    ui.data_mut(|data| data.insert_temp(signature_id, signature));
    ui.scope(|ui| {
        ui.spacing_mut().button_padding = egui::vec2(7.0, 1.5);
        ui.spacing_mut().interact_size.y = 20.0;
        ui.spacing_mut().item_spacing = egui::vec2(6.0, COMMS_TURN_ROW_GAP);
        ui.horizontal(|ui| {
            ui.label(
                RichText::new("TURNS")
                    .size(8.5)
                    .strong()
                    .color(palette.text_4),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                ui.label(
                    RichText::new(format!(
                        "{count} {} · newest pinned at the bottom",
                        if count == 1 { "turn" } else { "turns" }
                    ))
                    .size(9.0)
                    .color(palette.text_4),
                );
            });
        });
        let mut scroll_area = ScrollArea::vertical()
            .id_salt("vn-code-comms-turns")
            .max_height(COMMS_TURN_SHELF_HEIGHT)
            .auto_shrink([false, false])
            .stick_to_bottom(true);
        if signature_changed {
            scroll_area = scroll_area.animated(false);
        }
        let output = scroll_area.show(ui, |ui| {
            ui.set_width(ui.available_width());
            if top_space > 0.0 {
                ui.add_space(top_space);
            }
            let mut toggled = None;
            for (&turn, summary) in summaries {
                if show_turn_row(
                    ui,
                    turn,
                    summary,
                    Some(turn) == latest,
                    hidden_work,
                    palette,
                ) {
                    toggled = Some(turn);
                }
            }
            if let Some(turn) = toggled {
                if hidden_work.contains(&turn) {
                    hidden_work.remove(&turn);
                } else {
                    hidden_work.insert(turn);
                }
            }
            if signature_changed {
                ui.scroll_to_cursor(Some(Align::BOTTOM));
            }
        });
        if output.content_size.y > output.inner_rect.height() + 0.5 {
            let fade = egui::Rect::from_min_size(
                output.inner_rect.min,
                egui::vec2(output.inner_rect.width(), 16.0),
            );
            ui.painter().add(egui::Shape::gradient_rect(
                fade,
                egui::Direction::TopDown,
                [palette.surface, Color32::TRANSPARENT],
            ));
        }
    });
}

fn show_turn_row(
    ui: &mut Ui,
    turn: u64,
    summary: &TurnSummary,
    is_latest: bool,
    hidden_work: &BTreeSet<u64>,
    palette: &Palette,
) -> bool {
    let metrics = turn_metrics(summary);
    let hidden = hidden_work.contains(&turn);
    let mut toggle_work = false;
    let fill = if is_latest {
        palette.accent_bg
    } else {
        palette.surface_2
    };
    let stroke = Stroke::new(
        1.0,
        if is_latest {
            palette.accent_border
        } else {
            palette.border
        },
    );
    Frame::new()
        .fill(fill)
        .stroke(stroke)
        .corner_radius(6)
        .inner_margin(Margin::symmetric(9, 4))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.set_min_height(COMMS_TURN_ROW_HEIGHT - 8.0);
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 6.0;
                ui.label(
                    RichText::new(format!("Turn {turn}"))
                        .size(11.0)
                        .strong()
                        .color(palette.text),
                );
                if summary.active {
                    ui.label(
                        RichText::new("● live")
                            .size(9.5)
                            .strong()
                            .color(palette.accent),
                    );
                }
                if !metrics.is_empty() {
                    ui.label(
                        RichText::new(format!("· {metrics}"))
                            .size(9.5)
                            .color(palette.text_3),
                    );
                }
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if is_latest {
                        Frame::new()
                            .fill(palette.accent_bg)
                            .stroke(Stroke::new(1.0, palette.accent_border))
                            .corner_radius(12.0)
                            .inner_margin(Margin::symmetric(7, 2))
                            .show(ui, |ui| {
                                ui.label(
                                    RichText::new("LATEST")
                                        .size(8.0)
                                        .strong()
                                        .color(palette.accent),
                                );
                            });
                    }
                    if !summary.active {
                        let label = if hidden { "Show work" } else { "Hide work" };
                        let button = egui::Button::new(RichText::new(label).size(9.5))
                            .small()
                            .min_size(egui::vec2(0.0, 20.0));
                        if ui.add(button).clicked() {
                            toggle_work = true;
                        }
                    }
                });
            });
        });
    toggle_work
}

/// Draw one transcript row: chat text stays readable, while thinking and tool
/// calls are disclosure rows that open their complete content on click.
fn show_comms_entry(
    ui: &mut Ui,
    index: usize,
    entry: &CommsEntry,
    streaming: bool,
    ctx: &mut RowContext<'_, '_>,
) {
    match &entry.kind {
        EntryKind::User { text, attachments } => {
            show_user_row(ui, entry, text, attachments, false, ctx);
        }
        EntryKind::Assistant { text, attachments } => {
            show_assistant_row(ui, index, entry, text, attachments, streaming, ctx);
        }
        EntryKind::Thinking { text } => {
            show_thinking_row(ui, index, entry, text, streaming, ctx);
        }
        EntryKind::Tool(call) => {
            show_tool_row(ui, index, entry, call, streaming, ctx);
        }
        EntryKind::Notice(notice) => {
            show_notice_row(ui, index, entry, notice, ctx);
        }
        EntryKind::Queued { text, attachments } => {
            show_user_row(ui, entry, text, attachments, true, ctx);
        }
        EntryKind::TurnStart | EntryKind::TurnEnd { .. } => {}
    }
}

fn entry_origin_text(entry: &CommsEntry, source: &TranscriptSource) -> String {
    let id = if entry.id().is_empty() {
        "—"
    } else {
        entry.id()
    };
    format!(
        "workspace {}  ·  conversation {}  ·  id {}",
        source.workspace, source.conversation, id
    )
}

fn show_entry_origin(
    ui: &mut Ui,
    entry: &CommsEntry,
    source: &TranscriptSource,
    palette: &Palette,
) {
    let line = entry_origin_text(entry, source);
    ui.add(
        Label::new(
            RichText::new(line)
                .size(COMMS_ORIGIN_FONT_SIZE)
                .monospace()
                .color(palette.text_4),
        )
        .wrap(),
    );
}

fn show_user_row(
    ui: &mut Ui,
    entry: &CommsEntry,
    text: &str,
    attachments: &[Attachment],
    queued: bool,
    ctx: &mut RowContext<'_, '_>,
) {
    let palette = ctx.palette;
    let source = ctx.source;
    let previews = &mut *ctx.previews;
    let preview_worker = ctx.preview_worker;
    let mut frame = Frame::new()
        .fill(if queued {
            palette.surface_2
        } else {
            palette.accent_bg
        })
        .corner_radius(8)
        .inner_margin(Margin::symmetric(12, 9));
    if queued {
        frame = frame.stroke(Stroke::new(1.0, palette.border));
    }
    frame.show(ui, |ui| {
        ui.set_width(ui.available_width());
        let sender = ui.label(
            RichText::new(if queued { "You · queued" } else { "You" })
                .size(9.0)
                .strong()
                .color(palette.accent),
        );
        let _ = sender.on_hover_text(entry_origin_text(entry, source));
        if !text.trim().is_empty() {
            ui.add(
                Label::new(RichText::new(text).size(10.5).color(if queued {
                    palette.text_2
                } else {
                    palette.text
                }))
                .wrap()
                .selectable(true),
            );
        }
        if !attachments.is_empty() {
            ui.add_space(5.0);
            show_attachments(ui, attachments, palette, previews, preview_worker);
        }
    });
}

fn show_attachments(
    ui: &mut Ui,
    attachments: &[Attachment],
    palette: &Palette,
    previews: &mut PreviewCache,
    worker: &PreviewWorker,
) {
    ui.horizontal_wrapped(|ui| {
        for attachment in attachments {
            let (icon, name) = match attachment.kind {
                AttachmentKind::Image => (Icon::Eye, attachment.name.as_str()),
                AttachmentKind::File => (Icon::Document, attachment.name.as_str()),
            };
            let detail = attachment_detail(attachment);
            let texture = previews.texture(worker, attachment);
            let response = if let Some(texture) = texture {
                Frame::new()
                    .fill(palette.surface_3)
                    .stroke(Stroke::new(1.0, palette.border))
                    .corner_radius(6)
                    .inner_margin(Margin::same(6))
                    .show(ui, |ui| {
                        ui.vertical(|ui| {
                            ui.add(
                                egui::Image::from_texture((texture.id(), texture.size_vec2()))
                                    .max_size(egui::vec2(280.0, 170.0))
                                    .corner_radius(4),
                            );
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                trace_icon(ui, icon, palette.text_3);
                                ui.label(
                                    RichText::new(comms_preview(name, 44))
                                        .size(11.0)
                                        .color(palette.text_2),
                                );
                                if !detail.is_empty() {
                                    ui.label(
                                        RichText::new(format!("· {detail}"))
                                            .size(10.5)
                                            .color(palette.text_4),
                                    );
                                }
                            });
                        });
                    })
                    .response
            } else {
                Frame::new()
                    .fill(palette.surface_3)
                    .stroke(Stroke::new(1.0, palette.border))
                    .corner_radius(5)
                    .inner_margin(Margin::symmetric(7, 3))
                    .show(ui, |ui| {
                        ui.horizontal(|ui| {
                            trace_icon(ui, icon, palette.text_3);
                            ui.label(
                                RichText::new(comms_preview(name, 44))
                                    .size(11.0)
                                    .color(palette.text_2),
                            );
                            if !detail.is_empty() {
                                ui.label(
                                    RichText::new(format!("· {detail}"))
                                        .size(10.5)
                                        .color(palette.text_4),
                                );
                            }
                        });
                    })
                    .response
            };
            response.on_hover_text(format!(
                "{}\n{}",
                attachment.name,
                if detail.is_empty() {
                    attachment_kind_label(attachment.kind)
                } else {
                    detail.as_str()
                }
            ));
        }
    });
}

fn attachment_summary(attachments: &[Attachment]) -> String {
    attachments
        .iter()
        .map(|attachment| attachment.name.as_str())
        .collect::<Vec<_>>()
        .join(" · ")
}

fn attachment_kind_label(kind: AttachmentKind) -> &'static str {
    match kind {
        AttachmentKind::Image => "Image",
        AttachmentKind::File => "File",
    }
}

fn attachment_detail(attachment: &Attachment) -> String {
    let mut parts = Vec::new();
    if let (Some(width), Some(height)) = (attachment.width, attachment.height) {
        parts.push(format!("{width}×{height}"));
    }
    if let Some(bytes) = attachment.bytes {
        parts.push(format_bytes(bytes));
    }
    if parts.is_empty()
        && let Some(media_type) = &attachment.media_type
    {
        parts.push(media_type.clone());
    }
    parts.join(" · ")
}

fn format_bytes(bytes: u64) -> String {
    if bytes >= 1_048_576 {
        format!("{:.1} MB", bytes as f64 / 1_048_576.0)
    } else if bytes >= 1_024 {
        format!("{:.0} KB", bytes as f64 / 1_024.0)
    } else {
        format!("{bytes} B")
    }
}

fn notice_colors(notice: &crate::comms::Notice, palette: &Palette) -> (Color32, Icon) {
    let icon = if notice.title.starts_with("Retry") {
        Icon::Refresh
    } else if notice.title.starts_with("Compaction") {
        Icon::Document
    } else if notice.title.starts_with("Command") {
        Icon::Code
    } else if notice.title.starts_with("Approval") {
        Icon::Shield
    } else if notice.title.starts_with("Subagent") {
        Icon::Network
    } else {
        match notice.level {
            NoticeLevel::Info => Icon::Info,
            NoticeLevel::Warning | NoticeLevel::Error => Icon::Alert,
        }
    };
    let color = match notice.level {
        NoticeLevel::Info => palette.accent,
        NoticeLevel::Warning => palette.warn,
        NoticeLevel::Error => palette.danger,
    };
    (color, icon)
}

fn notice_preview(detail: &str) -> String {
    let text = detail
        .lines()
        .map(|line| line.trim().trim_start_matches('#').trim())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    comms_preview(&text, 72)
}

fn show_notice_row(
    ui: &mut Ui,
    index: usize,
    entry: &CommsEntry,
    notice: &crate::comms::Notice,
    ctx: &mut RowContext<'_, '_>,
) {
    let palette = ctx.palette;
    let source = ctx.source;
    let state_key = if entry.id().is_empty() {
        format!("row-{index}")
    } else {
        entry.id().to_string()
    };
    let id = ui.make_persistent_id(("vn-code-comms-notice", state_key));
    let mut collapse = CollapsingState::load_with_default_open(ui.ctx(), id, false);
    let mut toggle = false;
    let (color, icon) = notice_colors(notice, palette);
    let has_detail = !notice.detail.trim().is_empty();
    let preview = notice_preview(&notice.detail);
    let fill = match notice.level {
        NoticeLevel::Info => palette.accent_bg,
        NoticeLevel::Warning => palette.warn_bg,
        NoticeLevel::Error => palette.danger_bg,
    };
    let response = Frame::new()
        .fill(fill)
        .corner_radius(6)
        .inner_margin(Margin::symmetric(8, 4))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            let header = ui.horizontal(|ui| {
                if has_detail {
                    let _ = collapse.show_toggle_button(ui, paint_default_icon);
                } else {
                    ui.add_space(18.0);
                }
                trace_icon(ui, icon, color);
                toggle |= ui
                    .add(
                        Label::new(
                            RichText::new(&notice.title)
                                .size(11.5)
                                .strong()
                                .color(color),
                        )
                        .sense(Sense::click()),
                    )
                    .clicked();
                if !preview.is_empty() {
                    toggle |= ui
                        .add(
                            Label::new(
                                RichText::new(format!("· {preview}"))
                                    .size(11.0)
                                    .color(palette.text_3),
                            )
                            .truncate()
                            .sense(Sense::click()),
                        )
                        .clicked();
                }
            });
            if toggle && has_detail {
                collapse.toggle(ui);
            }
            if has_detail {
                collapse.show_body_indented(&header.response, ui, |ui| {
                    Frame::new()
                        .fill(palette.surface_2)
                        .stroke(Stroke::new(1.0, palette.border))
                        .corner_radius(6)
                        .inner_margin(Margin::symmetric(10, 8))
                        .show(ui, |ui| {
                            ui.set_width(ui.available_width());
                            ui.add(
                                Label::new(
                                    RichText::new(&notice.detail)
                                        .size(11.5)
                                        .color(palette.text_2),
                                )
                                .wrap()
                                .selectable(true),
                            );
                            ui.add_space(8.0);
                            show_entry_origin(ui, entry, source, palette);
                        });
                });
            }
        })
        .response;
    if !has_detail {
        let _ = response.on_hover_text(entry_origin_text(entry, source));
    }
}
fn show_assistant_row(
    ui: &mut Ui,
    index: usize,
    entry: &CommsEntry,
    text: &str,
    attachments: &[Attachment],
    streaming: bool,
    ctx: &mut RowContext<'_, '_>,
) {
    let palette = ctx.palette;
    let source = ctx.source;
    let previews = &mut *ctx.previews;
    let preview_worker = ctx.preview_worker;
    let state_key = if entry.id().is_empty() {
        format!("row-{index}")
    } else {
        entry.id().to_string()
    };
    let id = ui.make_persistent_id(("vn-code-comms-assistant", state_key));
    let mut collapse = CollapsingState::load_with_default_open(ui.ctx(), id, true);
    let mut toggle = false;
    let lines = line_count(text);
    let blocks = ctx.markdown_cache.blocks(index, text);
    let preview = if text.trim().is_empty() {
        comms_preview(&attachment_summary(attachments), 64)
    } else {
        comms_preview(&markdown::plain_text(blocks.as_slice()), 64)
    };
    let line_label = format!("· {lines} {}", if lines == 1 { "line" } else { "lines" });
    let header = ui.horizontal(|ui| {
        let _ = collapse.show_toggle_button(ui, paint_default_icon);
        trace_icon(ui, Icon::Document, palette.ok);
        toggle |= ui
            .add(
                Label::new(
                    RichText::new("Assistant")
                        .size(12.0)
                        .strong()
                        .color(palette.ok),
                )
                .sense(Sense::click()),
            )
            .clicked();
        let status = if streaming {
            RichText::new("streaming").size(10.5).color(palette.accent)
        } else {
            RichText::new(line_label).size(11.0).color(palette.text_3)
        };
        toggle |= ui.add(Label::new(status).sense(Sense::click())).clicked();
        if !preview.is_empty() {
            toggle |= ui
                .add(
                    Label::new(
                        RichText::new(format!("· {preview}"))
                            .size(11.0)
                            .color(palette.text_3),
                    )
                    .truncate()
                    .sense(Sense::click()),
                )
                .clicked();
        }
    });
    if toggle {
        collapse.toggle(ui);
    }
    collapse.show_body_indented(&header.response, ui, |ui| {
        Frame::new()
            .fill(palette.surface_2)
            .stroke(Stroke::new(1.0, palette.border))
            .corner_radius(8)
            .inner_margin(Margin::symmetric(12, 9))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                if !text.trim().is_empty() {
                    markdown::document(ui, blocks.as_slice());
                }
                if !attachments.is_empty() {
                    if !text.trim().is_empty() {
                        ui.add_space(6.0);
                    }
                    show_attachments(ui, attachments, palette, previews, preview_worker);
                }
                if !text.trim().is_empty() || !attachments.is_empty() {
                    ui.add_space(8.0);
                }
                show_entry_origin(ui, entry, source, palette);
            });
    });
}

fn show_thinking_row(
    ui: &mut Ui,
    index: usize,
    entry: &CommsEntry,
    text: &str,
    streaming: bool,
    ctx: &mut RowContext<'_, '_>,
) {
    let palette = ctx.palette;
    let source = ctx.source;
    let state_key = if entry.id().is_empty() {
        format!("row-{index}")
    } else {
        entry.id().to_string()
    };
    let id = ui.make_persistent_id(("vn-code-comms-thinking", state_key));
    let mut collapse = CollapsingState::load_with_default_open(ui.ctx(), id, false);
    let mut toggle = false;
    let lines = line_count(text);
    let blocks = ctx.markdown_cache.blocks(index, text);
    let preview = comms_preview(&markdown::plain_text(blocks.as_slice()), 64);
    let line_label = format!("· {lines} {}", if lines == 1 { "line" } else { "lines" });
    let header = ui.horizontal(|ui| {
        let _ = collapse.show_toggle_button(ui, paint_default_icon);
        trace_icon(ui, Icon::Spark, palette.text_3);
        toggle |= ui
            .add(
                Label::new(
                    RichText::new("Think")
                        .size(9.5)
                        .strong()
                        .color(palette.text_2),
                )
                .sense(Sense::click()),
            )
            .clicked();
        let status = if streaming {
            RichText::new("streaming").size(10.5).color(palette.accent)
        } else {
            RichText::new(line_label).size(9.0).color(palette.text_3)
        };
        toggle |= ui.add(Label::new(status).sense(Sense::click())).clicked();
        if !preview.is_empty() {
            toggle |= ui
                .add(
                    Label::new(
                        RichText::new(format!("· {preview}"))
                            .size(9.0)
                            .color(palette.text_3),
                    )
                    .truncate()
                    .sense(Sense::click()),
                )
                .clicked();
        }
    });
    if toggle {
        collapse.toggle(ui);
    }
    collapse.show_body_indented(&header.response, ui, |ui| {
        Frame::new()
            .fill(palette.surface_2)
            .corner_radius(6)
            .inner_margin(Margin::symmetric(10, 8))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                markdown::document(ui, blocks.as_slice());
                ui.add_space(8.0);
                show_entry_origin(ui, entry, source, palette);
            });
    });
}

fn show_tool_row(
    ui: &mut Ui,
    index: usize,
    entry: &CommsEntry,
    call: &ToolCall,
    streaming: bool,
    ctx: &mut RowContext<'_, '_>,
) {
    let palette = ctx.palette;
    let source = ctx.source;
    let state_key = if entry.id().is_empty() {
        format!("row-{index}")
    } else {
        entry.id().to_string()
    };
    let id = ui.make_persistent_id(("vn-code-comms-tool", state_key.as_str()));
    let mut collapse = CollapsingState::load_with_default_open(ui.ctx(), id, false);
    let mut toggle = false;
    let name = if call.name.trim().is_empty() {
        "tool"
    } else {
        call.name.trim()
    };
    let (status_label, status_color) = if streaming {
        ("streaming", palette.accent)
    } else {
        match call.state() {
            ToolState::Running => ("running", palette.warn),
            ToolState::Done => ("done", palette.ok),
            ToolState::Failed => ("failed", palette.danger),
        }
    };
    let preview = comms_preview(&tool_call_preview(&call.arguments), 58);
    let header = ui.horizontal(|ui| {
        let _ = collapse.show_toggle_button(ui, paint_default_icon);
        trace_icon(ui, Icon::Code, palette.tool);
        toggle |= ui
            .add(
                Label::new(
                    RichText::new("Tool call")
                        .size(12.0)
                        .strong()
                        .color(palette.tool),
                )
                .sense(Sense::click()),
            )
            .clicked();
        toggle |= Frame::new()
            .fill(palette.tool_bg)
            .stroke(Stroke::new(1.0, palette.tool_border))
            .corner_radius(4)
            .inner_margin(Margin::symmetric(6, 2))
            .show(ui, |ui| {
                ui.set_max_width(280.0);
                ui.add(
                    Label::new(
                        RichText::new(name)
                            .size(11.5)
                            .strong()
                            .monospace()
                            .color(palette.tool),
                    )
                    .truncate()
                    .sense(Sense::click()),
                )
                .clicked()
            })
            .inner;
        toggle |= ui
            .add(
                Label::new(
                    RichText::new(format!("· {status_label}"))
                        .size(11.0)
                        .color(status_color),
                )
                .sense(Sense::click()),
            )
            .clicked();
        if !preview.is_empty() {
            toggle |= ui
                .add(
                    Label::new(
                        RichText::new(format!("· {preview}"))
                            .size(11.0)
                            .color(palette.text_3),
                    )
                    .truncate()
                    .sense(Sense::click()),
                )
                .clicked();
        }
    });
    if toggle {
        collapse.toggle(ui);
    }
    collapse.show_body_indented(&header.response, ui, |ui| {
        Frame::new()
            .fill(palette.surface_2)
            .stroke(Stroke::new(1.0, palette.border))
            .corner_radius(6)
            .inner_margin(Margin::symmetric(10, 8))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.label(
                    RichText::new("ARGUMENTS")
                        .size(10.0)
                        .strong()
                        .color(palette.text_4),
                );
                ui.add_space(2.0);
                let arguments = pretty_tool_arguments(&call.arguments);
                show_comms_code(
                    ui,
                    ("vn-code-comms-args", state_key.as_str()),
                    &arguments,
                    COMMS_ARGUMENTS_MAX_HEIGHT,
                    palette,
                    false,
                );
                ui.add_space(8.0);
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new("RESULT")
                            .size(10.0)
                            .strong()
                            .color(palette.text_4),
                    );
                    if let Some(result) = &call.result {
                        let lines = if result.text.trim().is_empty() {
                            1
                        } else {
                            line_count(&result.text)
                        };
                        ui.label(
                            RichText::new(format!(
                                "· {lines} {}",
                                if lines == 1 { "line" } else { "lines" }
                            ))
                            .size(11.0)
                            .color(palette.text_3),
                        );
                    }
                });
                ui.add_space(2.0);
                match &call.result {
                    None => {
                        ui.label(
                            RichText::new("Waiting for the tool result…")
                                .size(11.5)
                                .color(palette.text_3),
                        );
                    }
                    Some(result) => {
                        let text = if result.text.trim().is_empty() {
                            "(no text output)"
                        } else {
                            result.text.trim_end()
                        };
                        show_comms_code(
                            ui,
                            ("vn-code-comms-result", state_key.as_str()),
                            text,
                            COMMS_RESULT_MAX_HEIGHT,
                            palette,
                            result.is_error,
                        );
                    }
                }
                ui.add_space(8.0);
                show_entry_origin(ui, entry, source, palette);
            });
    });
}

fn trace_icon(ui: &mut Ui, icon: Icon, color: Color32) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(14.0, 14.0), Sense::hover());
    vn_ui::icons::draw(ui.painter(), rect, color, icon);
}

fn show_comms_code(
    ui: &mut Ui,
    id_salt: impl std::hash::Hash + std::fmt::Debug,
    text: &str,
    max_height: f32,
    palette: &Palette,
    error: bool,
) {
    let fill = if error {
        palette.danger_bg
    } else {
        palette.surface_3
    };
    Frame::new()
        .fill(fill)
        .corner_radius(4)
        .inner_margin(Margin::symmetric(8, 6))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ScrollArea::vertical()
                .id_salt(id_salt)
                .max_height(max_height)
                .auto_shrink([false, true])
                .show(ui, |ui| {
                    ui.add(
                        Label::new(
                            RichText::new(text)
                                .monospace()
                                .size(11.0)
                                .color(palette.text_2),
                        )
                        .wrap()
                        .selectable(true),
                    );
                });
        });
}

fn line_count(text: &str) -> usize {
    text.lines()
        .filter(|line| !line.trim().is_empty())
        .count()
        .max(1)
}

/// A single-line preview of a message: whitespace collapses and long text is cut with
/// an ellipsis, so a collapsed row stays one readable line.
fn comms_preview(text: &str, max_chars: usize) -> String {
    let mut preview = String::new();
    let mut count = 0usize;
    let mut truncated = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !preview.is_empty() && !preview.ends_with(' ') {
                preview.push(' ');
                count += 1;
            }
        } else {
            preview.push(ch);
            count += 1;
        }
        if count >= max_chars {
            truncated = true;
            break;
        }
    }
    let mut result = preview.trim().to_string();
    if truncated {
        result.push('…');
    }
    result
}

/// The most useful one-line hint for a tool call, without printing its whole
/// argument JSON in the collapsed row.
fn tool_call_preview(arguments: &str) -> String {
    let trimmed = arguments.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) {
        for key in [
            "description",
            "command",
            "file_path",
            "path",
            "query",
            "pattern",
            "name",
        ] {
            if let Some(text) = value
                .get(key)
                .and_then(serde_json::Value::as_str)
                .filter(|text| !text.trim().is_empty())
            {
                return text.to_string();
            }
        }
        if let Some(text) = value
            .as_array()
            .and_then(|array| array.iter().find_map(serde_json::Value::as_str))
        {
            return text.to_string();
        }
    }
    arguments.to_string()
}

fn pretty_tool_arguments(arguments: &str) -> String {
    let trimmed = arguments.trim();
    if trimmed.is_empty() {
        return "(no arguments)".to_string();
    }
    serde_json::from_str::<serde_json::Value>(trimmed)
        .ok()
        .and_then(|value| serde_json::to_string_pretty(&value).ok())
        .unwrap_or_else(|| arguments.trim_end().to_string())
}

fn comms_transcript(entries: &[CommsEntry], stream_entries: &[CommsEntry]) -> String {
    entries
        .iter()
        .chain(stream_entries.iter())
        .filter(|entry| entry.is_row())
        .map(comms_entry_transcript)
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn comms_entry_transcript(entry: &CommsEntry) -> String {
    match &entry.kind {
        EntryKind::User { text, attachments } => {
            format!("YOU:\n{text}{}", attachment_transcript(attachments))
        }
        EntryKind::Queued { text, attachments } => {
            format!(
                "YOU (queued):\n{text}{}",
                attachment_transcript(attachments)
            )
        }
        EntryKind::Assistant { text, attachments } => {
            format!("ASSISTANT:\n{text}{}", attachment_transcript(attachments))
        }
        EntryKind::Thinking { text } => format!("THINK:\n{text}"),
        EntryKind::Notice(notice) => {
            let level = match notice.level {
                NoticeLevel::Info => "info",
                NoticeLevel::Warning => "warning",
                NoticeLevel::Error => "error",
            };
            if notice.detail.trim().is_empty() {
                format!("NOTICE · {level}\n{}", notice.title)
            } else {
                format!("NOTICE · {level}\n{}\n{}", notice.title, notice.detail)
            }
        }
        EntryKind::Tool(call) => {
            let name = if call.name.trim().is_empty() {
                "tool"
            } else {
                call.name.trim()
            };
            let mut text = format!(
                "TOOL CALL · {name} · {}\nARGUMENTS\n{}",
                call.state().label(),
                pretty_tool_arguments(&call.arguments)
            );
            text.push_str("\nRESULT\n");
            match &call.result {
                Some(result) if result.text.trim().is_empty() => text.push_str("(no text output)"),
                Some(result) => text.push_str(result.text.trim_end()),
                None => text.push_str("(pending)"),
            }
            text
        }
        EntryKind::TurnStart | EntryKind::TurnEnd { .. } => String::new(),
    }
}

fn attachment_transcript(attachments: &[Attachment]) -> String {
    if attachments.is_empty() {
        return String::new();
    }
    let lines = attachments
        .iter()
        .map(|attachment| {
            let detail = attachment_detail(attachment);
            if detail.is_empty() {
                format!(
                    "- {} ({})",
                    attachment.name,
                    attachment_kind_label(attachment.kind)
                )
            } else {
                format!(
                    "- {} ({}, {detail})",
                    attachment.name,
                    attachment_kind_label(attachment.kind)
                )
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!("\nATTACHMENTS\n{lines}")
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

    fn row(kind: EntryKind, id: &str) -> CommsEntry {
        CommsEntry {
            kind,
            id: id.to_string(),
            turn: None,
            step: None,
            time_ms: None,
            usage: None,
        }
    }

    fn turned(
        kind: EntryKind,
        id: &str,
        turn: u64,
        step: Option<u64>,
        time_ms: u64,
        usage: Option<Usage>,
    ) -> CommsEntry {
        CommsEntry {
            kind,
            id: id.to_string(),
            turn: Some(turn),
            step,
            time_ms: Some(time_ms),
            usage,
        }
    }

    #[test]
    fn the_rail_is_runtime_comms_access_in_order() {
        assert_eq!(Pane::ALL, &[Pane::Runtime, Pane::Comms, Pane::Access]);
        assert_eq!(Pane::Runtime.slug(), "runtime");
        assert_eq!(Pane::Comms.slug(), "comms");
        assert_eq!(Pane::Access.slug(), "access");
        assert_eq!(Pane::Comms.label(), "Comms");
        assert_eq!(Pane::Access.label(), "Access");
        assert!(Pane::Comms.fills_width());
        assert!(Pane::Access.fills_width());
        assert!(!Pane::Runtime.fills_width());
    }

    #[test]
    fn comms_pins_on_open_and_only_follows_when_already_at_the_bottom() {
        let mut follow = CommsFollow::default();
        assert!(
            !follow.should_follow(false),
            "an empty transcript has nothing to pin"
        );
        assert!(
            follow.should_follow(true),
            "the first opening pins the tail"
        );
        follow.mark_drawn(true, true, false);
        assert!(
            follow.should_follow(true),
            "a follow that has not reached the bottom yet stays pending"
        );
        follow.mark_drawn(true, true, true);
        follow.observe_rows(10, true);
        assert!(
            !follow.should_follow(true),
            "nothing changed after the tail was pinned"
        );

        follow.content_changed();
        assert!(
            follow.should_follow(true),
            "a new message follows while the view is at the bottom"
        );
        follow.mark_drawn(true, true, true);
        follow.observe_rows(11, true);
        follow.observe_rows(11, false);
        follow.content_changed();
        assert!(
            !follow.should_follow(true),
            "a scrolled-up reader keeps their anchor"
        );
        assert_eq!(
            follow.unseen_rows(14),
            3,
            "rows arriving while scrolled away are counted as unseen"
        );
        follow.mark_drawn(true, false, false);
        follow.observe_rows(14, true);
        follow.content_changed();
        assert!(
            follow.should_follow(true),
            "returning to the bottom resumes tail-follow"
        );
        follow.mark_drawn(true, true, true);
        follow.observe_rows(15, true);

        follow.observe_rows(15, false);
        follow.request_jump();
        assert!(
            follow.should_follow(true),
            "Jump to latest requests a tail pin even while scrolled up"
        );
        follow.mark_drawn(true, true, false);
        assert!(
            follow.should_follow(true),
            "the jump stays pending until the bottom is measured"
        );
        follow.mark_drawn(true, true, true);
        follow.observe_rows(16, true);
        assert!(
            !follow.should_follow(true),
            "the jump is consumed by the following frame"
        );

        follow.mark_hidden();
        assert!(
            follow.should_follow(true),
            "returning to the Comms screen starts at the tail"
        );

        follow.mark_drawn(true, true, true);
        follow.observe_rows(16, true);
        follow.observe_rows(16, false);
        follow.session_changed();
        assert!(
            follow.should_follow(true),
            "a new conversation pins its first content"
        );
    }

    #[test]
    fn turn_summaries_count_steps_tokens_cache_and_duration() {
        let usage = Usage {
            input_tokens: 200,
            output_tokens: 100,
            cache_read_tokens: 800,
            total_tokens: 1_100,
            ..Default::default()
        };
        let entries = vec![
            turned(EntryKind::TurnStart, "turn-1-start", 1, None, 1_000, None),
            turned(
                EntryKind::Assistant {
                    text: "first".to_string(),
                    attachments: Vec::new(),
                },
                "a1",
                1,
                Some(1),
                1_200,
                Some(usage),
            ),
            turned(
                EntryKind::Tool(ToolCall {
                    id: Some("c1".to_string()),
                    name: "read".to_string(),
                    arguments: "{}".to_string(),
                    result: None,
                }),
                "c1",
                1,
                Some(1),
                1_500,
                None,
            ),
            turned(
                EntryKind::TurnEnd {
                    reason: "completed".to_string(),
                },
                "turn-1-end",
                1,
                None,
                5_000,
                None,
            ),
            turned(EntryKind::TurnStart, "turn-2-start", 2, None, 6_000, None),
            turned(
                EntryKind::Thinking {
                    text: "still working".to_string(),
                },
                "a2",
                2,
                Some(1),
                6_500,
                None,
            ),
        ];
        let summaries = summarize_turns(&entries, &[], true);
        let first = &summaries[&1];
        assert_eq!(first.steps.len(), 1);
        assert_eq!(first.rows, 2);
        assert_eq!(first.usage.total(), 1_100);
        assert!(first.completed && !first.active);
        assert_eq!(turn_metrics(first), "1 step · 1.1k tok · 80% cache · 4.0s");
        let second = &summaries[&2];
        assert!(second.active && !second.completed);
        assert!(!summarize_turns(&entries, &[], false)[&2].active);
    }

    #[test]
    fn filters_and_search_find_the_right_rows() {
        let user = row(
            EntryKind::User {
                text: "Inspect the retry".to_string(),
                attachments: Vec::new(),
            },
            "u1",
        );
        let thinking = row(
            EntryKind::Thinking {
                text: "Maybe inspect the sandbox".to_string(),
            },
            "a1",
        );
        let tool = row(
            EntryKind::Tool(ToolCall {
                id: Some("c1".to_string()),
                name: "pwsh".to_string(),
                arguments: r#"{"command":"cargo test"}"#.to_string(),
                result: Some(crate::comms::ToolResult {
                    text: "failed assertion".to_string(),
                    is_error: true,
                }),
            }),
            "c1",
        );
        assert!(CommsFilter::Replies.accepts(&user));
        assert!(!CommsFilter::Replies.accepts(&tool));
        assert!(CommsFilter::Think.accepts(&thinking));
        assert!(CommsFilter::Tools.accepts(&tool));
        assert!(CommsFilter::Issues.accepts(&tool));
        assert!(!CommsFilter::Issues.accepts(&user));
        assert!(entry_matches_query(&tool, "cargo test"));
        assert!(entry_matches_query(&user, "retry"));
        assert!(!entry_matches_query(&tool, "workspace clean"));
    }

    #[test]
    fn access_groups_conversations_by_workspace() {
        let sessions: Vec<SessionSummary> = [
            serde_json::json!({"sessionId":"a1","updatedAt":10,"running":true,"cwd":"C:\\work\\a"}),
            serde_json::json!({"sessionId":"a2","updatedAt":20,"running":false,"cwd":"C:\\work\\a"}),
            serde_json::json!({"sessionId":"b1","updatedAt":30,"running":false,"cwd":"C:\\work\\b"}),
        ]
        .into_iter()
        .filter_map(|value| serde_json::from_value::<SessionSummary>(value).ok())
        .collect();
        assert_eq!(sessions.len(), 3);
        assert_eq!(
            workspace_summaries(&sessions),
            vec![
                ("C:\\work\\a".to_string(), 2, 1),
                ("C:\\work\\b".to_string(), 1, 0),
            ]
        );
    }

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

    #[test]
    fn attach_frames_become_agent_activity_and_a_live_stream() {
        let mut live = LiveComms::default();
        apply_attach_frame(
            &mut live,
            serde_json::json!({
                "type": "snapshot",
                "records": [
                    {"type": "event", "event": {"type": "user/message", "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": "hi"}]}}},
                    {"type": "event", "event": {"type": "assistant/message", "data": {"message": {"content": [
                        {"type": "reasoning", "text": "plan"},
                        {"type": "tool-call", "id": "c1", "name": "pwsh", "arguments": "{\"description\":\"List files\"}"},
                        {"type": "text", "text": "hello"}
                    ]}}}}
                ],
                "assistantStream": {
                    "activeAttempt": {"stream": [
                        {"type": "chunk", "time": 1, "chunk": {"type": "block-start", "index": 0, "blockType": "reasoning"}},
                        {"type": "chunk", "time": 2, "chunk": {"type": "reasoning-delta", "index": 0, "text": "par"}}
                    ]}
                }
            }),
        );
        assert_eq!(live.entries.len(), 4);
        assert!(matches!(live.entries[0].kind, EntryKind::User { .. }));
        assert!(matches!(live.entries[1].kind, EntryKind::Thinking { .. }));
        assert!(matches!(live.entries[2].kind, EntryKind::Tool(_)));
        assert!(matches!(live.entries[3].kind, EntryKind::Assistant { .. }));
        assert_eq!(
            live.stream.entries(),
            vec![row(
                EntryKind::Thinking {
                    text: "par".to_string()
                },
                "live-0"
            )]
        );
        assert!(live.stream.is_active());
        apply_attach_frame(
            &mut live,
            serde_json::json!({
                "type": "assistant-stream",
                "frame": {"type": "chunk", "chunk": {"type": "reasoning-delta", "index": 0, "text": "tial"}}
            }),
        );
        assert_eq!(
            live.stream.entries(),
            vec![row(
                EntryKind::Thinking {
                    text: "partial".to_string()
                },
                "live-0"
            )]
        );
        apply_attach_frame(
            &mut live,
            serde_json::json!({
                "type": "assistant-stream",
                "frame": {
                    "type": "end",
                    "outcome": {"kind": "committed", "eventType": "assistant/message", "seq": 2}
                }
            }),
        );
        assert!(!live.stream.is_active());
        assert_eq!(live.stream.entries().len(), 1);
        apply_attach_frame(
            &mut live,
            serde_json::json!({
                "type": "event",
                "event": {"type": "assistant/message", "data": {"message": {"content": [
                    {"type": "reasoning", "text": "partial"},
                    {"type": "text", "text": "done"}
                ]}}}
            }),
        );
        assert_eq!(live.entries.len(), 6);
        assert!(live.stream.is_empty());
        assert!(!live.stream.is_active());
    }

    #[test]
    fn an_abandoned_stream_is_cleared() {
        let mut live = LiveComms::default();
        apply_attach_frame(
            &mut live,
            serde_json::json!({
                "type": "assistant-stream",
                "frame": {"type": "start"}
            }),
        );
        apply_attach_frame(
            &mut live,
            serde_json::json!({
                "type": "assistant-stream",
                "frame": {"type": "chunk", "chunk": {"type": "text-delta", "index": 0, "text": "partial"}}
            }),
        );
        assert_eq!(live.stream.entries().len(), 1);
        apply_attach_frame(
            &mut live,
            serde_json::json!({
                "type": "assistant-stream",
                "frame": {"type": "end", "outcome": {"kind": "abandoned"}}
            }),
        );
        assert!(live.stream.is_empty());
        assert!(!live.stream.is_active());
    }

    #[test]
    fn comms_previews_are_single_short_lines() {
        let preview = comms_preview("first line\n\nsecond line with more words", 64);
        assert_eq!(preview, "first line second line with more words");
        assert!(!preview.contains('\n'));

        let long = "word ".repeat(100);
        let preview = comms_preview(&long, 64);
        assert!(preview.ends_with('…'));
        assert!(preview.chars().count() < 70);
        assert_eq!(
            tool_call_preview(r#"{"description":"List files","command":"ls"}"#),
            "List files"
        );
        assert_eq!(tool_call_preview(r#"{"command":"ls"}"#), "ls");
    }

    #[test]
    fn copy_all_includes_thinking_arguments_and_results() {
        let entries = vec![
            row(
                EntryKind::Thinking {
                    text: "consider\nnext".to_string(),
                },
                "msg-1",
            ),
            row(
                EntryKind::Tool(ToolCall {
                    id: Some("c1".to_string()),
                    name: "pwsh".to_string(),
                    arguments: r#"{"description":"List files","command":"ls"}"#.to_string(),
                    result: Some(crate::comms::ToolResult {
                        text: "main.rs".to_string(),
                        is_error: false,
                    }),
                }),
                "c1",
            ),
            row(
                EntryKind::Assistant {
                    text: "Done".to_string(),
                    attachments: Vec::new(),
                },
                "msg-1",
            ),
        ];
        let text = comms_transcript(&entries, &[]);
        assert!(text.contains("THINK:\nconsider\nnext"));
        assert!(text.contains("TOOL CALL · pwsh · done"));
        assert!(text.contains("\"description\": \"List files\""));
        assert!(text.contains("\nRESULT\nmain.rs"));
        assert!(text.ends_with("ASSISTANT:\nDone"));
    }

    fn text_rect_in_shapes(shape: &egui::epaint::Shape, needle: &str) -> Option<egui::Rect> {
        match shape {
            egui::epaint::Shape::Text(text) if text.galley.job.text.contains(needle) => {
                Some(text.visual_bounding_rect())
            }
            egui::epaint::Shape::Vec(shapes) => shapes
                .iter()
                .find_map(|shape| text_rect_in_shapes(shape, needle)),
            _ => None,
        }
    }

    fn text_rect_in_output(output: &egui::FullOutput, needle: &str) -> Option<egui::Rect> {
        output
            .shapes
            .iter()
            .find_map(|clipped| text_rect_in_shapes(&clipped.shape, needle))
    }

    fn visible_text_rect_in_output(output: &egui::FullOutput, needle: &str) -> Option<egui::Rect> {
        output.shapes.iter().find_map(|clipped| {
            let rect = text_rect_in_shapes(&clipped.shape, needle)?;
            clipped.clip_rect.intersects(rect).then_some(rect)
        })
    }

    fn visible_text_rects_in_output(output: &egui::FullOutput, needle: &str) -> Vec<egui::Rect> {
        output
            .shapes
            .iter()
            .filter_map(|clipped| {
                let rect = text_rect_in_shapes(&clipped.shape, needle)?;
                clipped.clip_rect.intersects(rect).then_some(rect)
            })
            .collect()
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_comms_frame(
        ctx: &egui::Context,
        time: f64,
        events: Vec<egui::Event>,
        web: &mut WebState,
        comms: &CommsState,
        live: &LiveComms,
        access: &AccessState,
        follow: &mut CommsFollow,
        ui_state: &mut CommsUiState,
        markdown: &mut MarkdownCache,
        previews: &mut PreviewCache,
        worker: &PreviewWorker,
    ) -> egui::FullOutput {
        let input = egui::RawInput {
            screen_rect: Some(egui::Rect::from_min_size(
                egui::Pos2::ZERO,
                egui::vec2(1000.0, 800.0),
            )),
            time: Some(time),
            events,
            ..Default::default()
        };
        let mut output = ctx.run_ui(input, |ui| {
            look::apply_controls(ui.ctx());
            let mut page = PageState {
                web,
                comms,
                live_comms: live,
                access,
                comms_follow: follow,
                comms_ui: ui_state,
                markdown_cache: markdown,
                previews,
                preview_worker: worker,
            };
            let _ = page.comms_page(ui);
        });
        output.textures_delta.clear();
        output
    }

    struct CommsTestRig {
        ctx: egui::Context,
        worker: PreviewWorker,
        web: WebState,
        comms: CommsState,
        live: LiveComms,
        access: AccessState,
        follow: CommsFollow,
        ui_state: CommsUiState,
        markdown: MarkdownCache,
        previews: PreviewCache,
        time: f64,
    }

    impl CommsTestRig {
        fn new(entries: Vec<CommsEntry>) -> Self {
            let ctx = egui::Context::default();
            let worker = PreviewWorker::spawn(None, ctx.clone());
            Self {
                ctx,
                worker,
                web: WebState::default(),
                comms: CommsState {
                    loading: false,
                    entries,
                    session_id: Some("session-test".to_string()),
                    workspace: Some("workspace-test".to_string()),
                    error: None,
                },
                live: LiveComms::default(),
                access: AccessState::default(),
                follow: CommsFollow::default(),
                ui_state: CommsUiState::default(),
                markdown: MarkdownCache::default(),
                previews: PreviewCache::default(),
                time: 0.0,
            }
        }

        fn frame(&mut self, events: Vec<egui::Event>) -> egui::FullOutput {
            let output = draw_comms_frame(
                &self.ctx,
                self.time,
                events,
                &mut self.web,
                &self.comms,
                &self.live,
                &self.access,
                &mut self.follow,
                &mut self.ui_state,
                &mut self.markdown,
                &mut self.previews,
                &self.worker,
            );
            self.time += 0.05;
            output
        }

        fn settle(&mut self) -> egui::FullOutput {
            let mut output = self.frame(Vec::new());
            for _ in 0..5 {
                output = self.frame(Vec::new());
            }
            output
        }
    }

    fn turn_fixture_entries(turns: u64, with_thinking: bool) -> Vec<CommsEntry> {
        let mut entries = Vec::new();
        for turn in 1..=turns {
            entries.push(turned(
                EntryKind::User {
                    text: format!("prompt {turn}"),
                    attachments: Vec::new(),
                },
                &format!("u{turn}"),
                turn,
                None,
                turn * 1_000,
                None,
            ));
            if with_thinking {
                entries.push(turned(
                    EntryKind::Thinking {
                        text: format!("thought {turn}"),
                    },
                    &format!("t{turn}"),
                    turn,
                    Some(1),
                    turn * 1_000 + 5,
                    None,
                ));
            }
            entries.push(turned(
                EntryKind::Assistant {
                    text: format!("answer {turn}"),
                    attachments: Vec::new(),
                },
                &format!("a{turn}"),
                turn,
                Some(2),
                turn * 1_000 + 10,
                None,
            ));
            entries.push(turned(
                EntryKind::TurnEnd {
                    reason: "completed".to_string(),
                },
                &format!("e{turn}"),
                turn,
                None,
                turn * 1_000 + 20,
                None,
            ));
        }
        entries
    }

    #[test]
    fn jump_button_over_the_real_comms_page_scrolls_to_the_bottom() {
        let ctx = egui::Context::default();
        let worker = PreviewWorker::spawn(None, ctx.clone());
        let entries: Vec<CommsEntry> = (0..80)
            .map(|i| {
                row(
                    EntryKind::Assistant {
                        text: format!("assistant message {i}"),
                        attachments: Vec::new(),
                    },
                    &format!("m{i}"),
                )
            })
            .collect();
        let comms = CommsState {
            loading: false,
            entries,
            session_id: Some("session-test".to_string()),
            workspace: Some("workspace-test".to_string()),
            error: None,
        };
        let live = LiveComms::default();
        let access = AccessState::default();
        let mut web = WebState::default();
        let mut follow = CommsFollow::default();
        let mut ui_state = CommsUiState::default();
        let mut markdown = MarkdownCache::default();
        let mut previews = PreviewCache::default();
        let mut time = 0.0;
        macro_rules! frame {
            ($events:expr) => {{
                let output = draw_comms_frame(
                    &ctx,
                    time,
                    $events,
                    &mut web,
                    &comms,
                    &live,
                    &access,
                    &mut follow,
                    &mut ui_state,
                    &mut markdown,
                    &mut previews,
                    &worker,
                );
                time += 0.05;
                output
            }};
        }
        let mut output = frame!(Vec::new());
        for _ in 0..20 {
            output = frame!(Vec::new());
        }
        assert!(follow.at_bottom, "initial pin reaches the bottom");
        let area = egui::pos2(500.0, 400.0);
        let _ = frame!(vec![egui::Event::PointerMoved(area)]);
        let _ = frame!(vec![egui::Event::MouseWheel {
            unit: egui::MouseWheelUnit::Point,
            delta: egui::vec2(0.0, 500.0),
            phase: egui::TouchPhase::Move,
            source: egui::MouseWheelSource::Unknown,
            modifiers: egui::Modifiers::NONE,
        }]);
        for _ in 0..6 {
            output = frame!(Vec::new());
        }
        assert!(!follow.at_bottom, "wheel scrolled away from the bottom");
        let rect = text_rect_in_output(&output, "Jump to latest");
        assert!(rect.is_some(), "the jump control should be visible");
        let Some(rect) = rect else {
            return;
        };
        let pos = rect.center();
        let _ = frame!(vec![egui::Event::PointerMoved(pos)]);
        let _ = frame!(Vec::new());
        let _ = frame!(vec![egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed: true,
            modifiers: egui::Modifiers::NONE,
        }]);
        let mut events = vec![egui::Event::PointerMoved(pos)];
        events.push(egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed: false,
            modifiers: egui::Modifiers::NONE,
        });
        let _ = frame!(events);
        output = frame!(Vec::new());
        let _ = time;
        drop(output);
        assert!(
            follow.at_bottom,
            "clicking Jump to latest should reach the bottom on the next frame"
        );
    }

    #[test]
    fn turn_shelf_pins_latest_turn_above_the_transcript() {
        let mut rig = CommsTestRig::new(turn_fixture_entries(6, false));
        let output = rig.settle();
        let header = visible_text_rect_in_output(&output, "TURNS");
        assert!(header.is_some(), "the turn shelf should have a heading");
        let Some(header) = header else {
            return;
        };
        let older = visible_text_rect_in_output(&output, "Turn 5");
        assert!(
            older.is_some(),
            "the previous turn should sit above the latest"
        );
        let Some(older) = older else {
            return;
        };
        let latest = visible_text_rect_in_output(&output, "Turn 6");
        assert!(latest.is_some(), "the latest turn should stay visible");
        let Some(latest) = latest else {
            return;
        };
        let transcript = visible_text_rect_in_output(&output, "You");
        assert!(
            transcript.is_some(),
            "the transcript should begin below the turn shelf"
        );
        let Some(transcript) = transcript else {
            return;
        };

        assert!(header.bottom() < older.top());
        assert!(older.top() < latest.top());
        assert!(latest.bottom() < transcript.top());
        assert!(
            visible_text_rect_in_output(&output, "Turn 1").is_none(),
            "older turns scroll out while the latest stays pinned at the bottom"
        );
    }

    #[test]
    fn turn_shelf_hide_work_still_toggles_a_completed_turn() {
        let mut rig = CommsTestRig::new(turn_fixture_entries(3, true));
        let output = rig.settle();
        let first_turn = visible_text_rect_in_output(&output, "Turn 1");
        assert!(first_turn.is_some(), "all turns fit in the short shelf");
        let Some(first_turn) = first_turn else {
            return;
        };
        let latest_turn = visible_text_rect_in_output(&output, "Turn 3");
        assert!(
            latest_turn.is_some(),
            "the latest turn fits in the short shelf"
        );
        let Some(latest_turn) = latest_turn else {
            return;
        };
        assert!(first_turn.top() < latest_turn.top());

        let mut buttons = visible_text_rects_in_output(&output, "Hide work");
        buttons.sort_by(|a, b| a.top().total_cmp(&b.top()));
        assert_eq!(buttons.len(), 3, "each completed turn has a work toggle");
        let pos = buttons[0].center();
        let _ = rig.frame(vec![egui::Event::PointerMoved(pos)]);
        let _ = rig.frame(Vec::new());
        let _ = rig.frame(vec![egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed: true,
            modifiers: egui::Modifiers::NONE,
        }]);
        let mut events = vec![egui::Event::PointerMoved(pos)];
        events.push(egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed: false,
            modifiers: egui::Modifiers::NONE,
        });
        let _ = rig.frame(events);
        let output = rig.frame(Vec::new());

        assert!(rig.ui_state.hidden_work_turns.contains(&1));
        assert_eq!(visible_text_rects_in_output(&output, "Hide work").len(), 2);
        assert_eq!(visible_text_rects_in_output(&output, "Show work").len(), 1);
    }
}
