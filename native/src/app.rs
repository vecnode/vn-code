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
#[allow(dead_code)]
const COMMS_ORIGIN_FONT_SIZE: f32 = 8.0;
/// The Turn shelf is a bounded strip between the filters and the transcript.
/// The newest row stays pinned to its bottom edge; older rows scroll above it.
#[allow(dead_code)]
const COMMS_TURN_SHELF_HEIGHT: f32 = 124.0;
#[allow(dead_code)]
const COMMS_TURN_ROW_HEIGHT: f32 = 30.0;
#[allow(dead_code)]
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
#[derive(Debug, Clone)]
enum Action {
    Start,
    Stop,
    RefreshComms,
    OpenLog,
    OpenSetup,
    ShowScreen(Pane),
    SelectSession(String),
    SetFollowNewest(bool),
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
#[allow(dead_code)]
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

#[allow(dead_code)]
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

/// Which pane owns the Comms stage. Split keeps both; the other two let one
/// pane take the whole stage, matching the ledger mockup's expand toggles.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum LedgerPanelMode {
    #[default]
    Split,
    Transcript,
    Agents,
}

/// The agent ledger's All / Active filter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum LedgerAgentFilter {
    #[default]
    All,
    Active,
}

/// View-only state for the Comms page. It never feeds back into a session and
/// is cleared for per-turn choices when the followed conversation changes.
#[derive(Debug)]
struct CommsUiState {
    search: String,
    filter: CommsFilter,
    hidden_work_turns: BTreeSet<u64>,
    follow_newest: bool,
    selected_session: Option<String>,
    source_picker_open: bool,
    source_search: String,
    picker_workspace: Option<String>,
    panel_mode: LedgerPanelMode,
    turns_collapsed: bool,
    tail_follow: bool,
    selected_turn: Option<u64>,
    expanded_agents: BTreeSet<String>,
    agent_filter: LedgerAgentFilter,
    expanded_entries: BTreeSet<String>,
}

impl Default for CommsUiState {
    fn default() -> Self {
        Self {
            search: String::new(),
            filter: CommsFilter::All,
            hidden_work_turns: BTreeSet::new(),
            follow_newest: true,
            selected_session: None,
            source_picker_open: false,
            source_search: String::new(),
            picker_workspace: None,
            panel_mode: LedgerPanelMode::Split,
            turns_collapsed: true,
            tail_follow: true,
            selected_turn: None,
            expanded_agents: BTreeSet::new(),
            agent_filter: LedgerAgentFilter::All,
            expanded_entries: BTreeSet::new(),
        }
    }
}

impl CommsUiState {
    fn session_changed(&mut self) {
        self.hidden_work_turns.clear();
        self.selected_turn = None;
        self.expanded_agents.clear();
        self.expanded_entries.clear();
        self.tail_follow = true;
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
    /// From the opening follow snapshot's `header.createdAt`.
    created_at: Option<u64>,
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
    agent_live: BTreeMap<String, LiveComms>,
    comms_follow: CommsFollow,
    comms_active: bool,
    comms_ui: CommsUiState,
    markdown_cache: MarkdownCache,
    previews: PreviewCache,
    preview_worker: PreviewWorker,
    typography_installed: bool,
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
            agent_live: BTreeMap::new(),
            comms_follow: CommsFollow::default(),
            comms_active: false,
            comms_ui: CommsUiState::default(),
            markdown_cache: MarkdownCache::default(),
            previews: PreviewCache::default(),
            preview_worker,
            typography_installed: false,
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
                self.live_comms.created_at = None;
                self.live_comms.entries.clear();
                self.live_comms.stream = LiveStream::default();
                self.live_comms.error = None;
                self.agent_live.clear();
                self.markdown_cache.clear();
                self.comms_follow.session_changed();
                self.comms_ui.session_changed();
                content_changed = true;
            }
            AttachEvent::Frame { frame } => {
                apply_attach_frame(&mut self.live_comms, frame);
                content_changed = true;
            }
            AttachEvent::AgentFrame { session_id, frame } => {
                apply_attach_frame(self.agent_live.entry(session_id).or_default(), frame);
            }
            AttachEvent::Access { sessions } => {
                self.access.sessions = sessions;
                self.access.loaded = true;
            }
            AttachEvent::Waiting => {
                self.live_comms = LiveComms::default();
                self.agent_live.clear();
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
        self.agent_live.clear();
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
            Action::ShowScreen(pane) => {
                self.chrome.set_screen(pane);
            }
            Action::SelectSession(session_id) => {
                self.comms_ui.follow_newest = false;
                self.comms_ui.selected_session = Some(session_id.clone());
                self.comms_ui.session_changed();
                let _ = self
                    .attach_worker
                    .send(AttachCommand::SelectSession { session_id });
            }
            Action::SetFollowNewest(enabled) => {
                let workspace = self
                    .comms_ui
                    .selected_session
                    .as_deref()
                    .or(self.live_comms.session_id.as_deref())
                    .and_then(|id| {
                        self.access
                            .sessions
                            .iter()
                            .find(|session| session.session_id == id)
                    })
                    .and_then(|session| session.cwd.clone())
                    .or_else(|| self.live_comms.workspace.clone());
                self.comms_ui.follow_newest = enabled;
                if enabled {
                    self.comms_ui.selected_session = None;
                }
                let _ = self
                    .attach_worker
                    .send(AttachCommand::SetFollowNewest { enabled, workspace });
            }
        }
    }

    fn current_status(&self, palette: &Palette) -> (String, Color32) {
        let (text, color) = web_phase_state(self.web.phase, palette);
        (format!("web harness · {text}"), color)
    }

    fn frame(&mut self, ui: &mut Ui) {
        if !self.typography_installed {
            // Reading the current FontDefinitions needs a live egui pass, so
            // this happens here rather than before the window's first frame.
            crate::typography::install(ui.ctx());
            self.typography_installed = true;
            ui.ctx().request_repaint();
        }
        self.drain_events();
        self.previews.drain(&self.preview_worker, ui.ctx());
        // The shared theme leaves egui's grey optional-fill on plain buttons;
        // re-state the palette's surfaces after every chrome theme apply.
        look::apply_controls(ui.ctx());

        // Comms uses the same shared title bar and rail as Runtime and Access.
        self.chrome.set_focus_mode(false);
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
            agent_live: &self.agent_live,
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
            live.created_at = frame
                .pointer("/header/createdAt")
                .and_then(serde_json::Value::as_u64);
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
    agent_live: &'a BTreeMap<String, LiveComms>,
    access: &'a AccessState,
    #[allow(dead_code)]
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
            Pane::Comms => self.comms_ledger_page(ui),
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

    #[allow(dead_code)]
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
    /// The Comms ledger fills the shared shell's content rectangle, just as
    /// Runtime and Access do. The old focus-mode chrome stays below only as
    /// a reference implementation and is no longer routed.
    fn comms_ledger_page(&mut self, ui: &mut Ui) -> Vec<Action> {
        let ctx = ui.ctx().clone();
        let screen = ui.available_rect_before_wrap();
        // A picker opened by this frame's click must wait for the next frame:
        // showing the Modal in the frame that consumed the opening click makes
        // egui treat that same pointer release as an outside-click dismissal.
        let picker_was_open = self.comms_ui.source_picker_open;
        let c = ledger_colors();
        ui.painter().rect_filled(screen, 0.0, c.bg);
        let mut main = ui.new_child(
            egui::UiBuilder::new()
                .max_rect(screen)
                .layout(egui::Layout::top_down(egui::Align::Min)),
        );
        main.set_clip_rect(screen.intersect(ui.clip_rect()));
        main.spacing_mut().item_spacing = egui::vec2(0.0, 0.0);
        let mut actions = self.ledger_main(&mut main, &c);
        if picker_was_open && self.comms_ui.source_picker_open {
            self.ledger_picker_modal(&ctx, &mut actions);
        }
        actions
    }

    #[allow(dead_code)]
    fn ledger_root(&mut self, ui: &mut Ui, screen: egui::Rect) -> Vec<Action> {
        let c = ledger_colors();
        ui.painter().rect_filled(screen, 0.0, c.bg);
        let mut actions = self.ledger_chrome(ui, screen, &c);
        let main_inner = egui::Rect::from_min_max(
            egui::pos2(
                screen.min.x + c.rail_width + 25.0,
                screen.min.y + c.topbar_height + 20.0,
            ),
            egui::pos2(screen.max.x - 24.0, screen.max.y - 18.0),
        );
        let mut main = ui.new_child(
            egui::UiBuilder::new()
                .max_rect(main_inner)
                .layout(egui::Layout::top_down(egui::Align::Min)),
        );
        main.set_clip_rect(main_inner.intersect(ui.clip_rect()));
        main.spacing_mut().item_spacing = egui::vec2(0.0, 0.0);
        actions.extend(self.ledger_main(&mut main, &c));
        actions
    }

    fn ledger_chrome(&mut self, ui: &mut Ui, screen: egui::Rect, c: &LedgerColors) -> Vec<Action> {
        let mut actions = Vec::new();
        let p = ui.painter().clone();
        let top =
            egui::Rect::from_min_size(screen.min, egui::vec2(screen.width(), c.topbar_height));
        p.rect_filled(top, 0.0, c.title);
        p.line_segment(
            [
                egui::pos2(top.min.x, top.max.y - 0.5),
                egui::pos2(top.max.x, top.max.y - 0.5),
            ],
            Stroke::new(1.0, c.line),
        );

        let mark = egui::Rect::from_min_size(
            egui::pos2(top.min.x + 18.0, top.center().y - 15.0),
            egui::vec2(30.0, 30.0),
        );
        p.rect(
            mark,
            egui::CornerRadius::same(8),
            egui::Color32::from_rgb(0x07, 0x11, 0x1d),
            Stroke::new(1.0, c.line2),
            egui::StrokeKind::Inside,
        );
        vn_ui::icons::draw(
            &p,
            mark.shrink(7.0),
            egui::Color32::from_rgb(0xd9, 0xea, 0xff),
            Icon::Spark,
        );
        p.text(
            egui::pos2(top.min.x + 58.0, top.min.y + 17.0),
            egui::Align2::LEFT_CENTER,
            "vn-code",
            crate::typography::sans(13.0, 650),
            c.ink,
        );
        p.text(
            egui::pos2(top.min.x + 58.0, top.min.y + 33.0),
            egui::Align2::LEFT_CENTER,
            "A native control room for a local DeepSeek Harness runtime.",
            crate::typography::sans(12.0, 400),
            c.muted,
        );

        let running = self.web.phase.is_active() || self.live_comms.connected;
        let status_text = if running {
            "web harness · running"
        } else {
            "web harness · stopped"
        };
        let status_colour = if running { c.live } else { c.muted };
        let status_font = crate::typography::sans(12.0, 400);
        let status_width = p
            .layout_no_wrap(status_text.to_string(), status_font.clone(), status_colour)
            .size()
            .x;
        let attach = "Read-only attach";
        let attach_width = p
            .layout_no_wrap(
                attach.to_string(),
                crate::typography::sans(12.0, 400),
                c.muted,
            )
            .size()
            .x;
        let attach_x = top.max.x - 18.0;
        p.text(
            egui::pos2(attach_x, top.center().y),
            egui::Align2::RIGHT_CENTER,
            attach,
            crate::typography::sans(12.0, 400),
            c.muted,
        );
        let divider_x = attach_x - attach_width - 17.0;
        p.line_segment(
            [
                egui::pos2(divider_x, top.center().y - 8.0),
                egui::pos2(divider_x, top.center().y + 8.0),
            ],
            Stroke::new(1.0, c.line),
        );
        let status_x = divider_x - 16.0;
        p.text(
            egui::pos2(status_x, top.center().y),
            egui::Align2::RIGHT_CENTER,
            status_text,
            status_font,
            status_colour,
        );
        p.circle_filled(
            egui::pos2(status_x - status_width - 9.0, top.center().y),
            3.0,
            status_colour,
        );

        let rail = egui::Rect::from_min_max(
            egui::pos2(screen.min.x, top.max.y),
            egui::pos2(screen.min.x + c.rail_width, screen.max.y),
        );
        p.rect_filled(rail, 0.0, c.rail);
        p.line_segment(
            [
                egui::pos2(rail.max.x - 0.5, rail.min.y),
                egui::pos2(rail.max.x - 0.5, rail.max.y),
            ],
            Stroke::new(1.0, c.line),
        );
        let mut y = rail.min.y + 11.0;
        for pane in Pane::ALL {
            let selected = *pane == Pane::Comms;
            let rect = egui::Rect::from_min_size(
                egui::pos2(rail.min.x + 10.0, y),
                egui::vec2(c.rail_width - 20.0, 38.0),
            );
            let response = ui.interact(
                rect,
                ui.make_persistent_id(("vn-code-ledger-nav", pane.slug())),
                Sense::click(),
            );
            let hot = response.hovered() || response.has_focus();
            if selected {
                p.rect(
                    rect,
                    egui::CornerRadius::same(8),
                    c.accent_bg,
                    Stroke::new(1.0, c.accent_border),
                    egui::StrokeKind::Inside,
                );
            } else if hot {
                p.rect_filled(rect, egui::CornerRadius::same(8), c.hover);
            }
            let icon_colour = if selected { c.accent } else { c.faint };
            let icon = match pane {
                Pane::Runtime => Icon::Activity,
                Pane::Comms => Icon::Spark,
                Pane::Access => Icon::Shield,
            };
            vn_ui::icons::draw(
                &p,
                egui::Rect::from_center_size(
                    egui::pos2(rect.min.x + 18.0, rect.center().y),
                    egui::vec2(14.0, 14.0),
                ),
                icon_colour,
                icon,
            );
            p.text(
                egui::pos2(rect.min.x + 40.0, rect.center().y),
                egui::Align2::LEFT_CENTER,
                pane.label(),
                crate::typography::sans(12.5, 550),
                if selected { c.ink } else { c.muted },
            );
            if response.clicked() && !selected {
                actions.push(Action::ShowScreen(*pane));
            }
            y += 41.0;
        }

        let foot_y = rail.max.y - 84.0;
        p.line_segment(
            [
                egui::pos2(rail.min.x + 10.0, foot_y),
                egui::pos2(rail.max.x - 10.0, foot_y),
            ],
            Stroke::new(1.0, c.line),
        );
        vn_ui::icons::draw(
            &p,
            egui::Rect::from_min_size(
                egui::pos2(rail.min.x + 18.0, foot_y + 17.0),
                egui::vec2(12.0, 12.0),
            ),
            c.live,
            Icon::Lock,
        );
        p.text(
            egui::pos2(rail.min.x + 37.0, foot_y + 23.0),
            egui::Align2::LEFT_CENTER,
            "Data stays on this computer",
            crate::typography::sans(12.0, 400),
            c.ink2,
        );
        p.text(
            egui::pos2(rail.min.x + 18.0, foot_y + 47.0),
            egui::Align2::LEFT_CENTER,
            format!("v{} · local only, no telemetry", env!("CARGO_PKG_VERSION")),
            crate::typography::sans(12.0, 400),
            c.faint,
        );
        actions
    }

    fn ledger_main(&mut self, ui: &mut Ui, c: &LedgerColors) -> Vec<Action> {
        let mut actions = Vec::new();
        let now = now_epoch_ms();
        // A picked session is visible as the header immediately, but its frames
        // have not necessarily replaced the previous follow yet. Never let the
        // old transcript sit under the new title while that switch is pending.
        let pending_switch = !self.comms_ui.follow_newest
            && self
                .comms_ui
                .selected_session
                .as_deref()
                .is_some_and(|id| self.live_comms.session_id.as_deref() != Some(id));
        let live_active = !pending_switch
            && (self.live_comms.connected
                || self.live_comms.session_id.is_some()
                || !self.live_comms.entries.is_empty()
                || !self.live_comms.stream.is_empty());
        let current_id = self
            .comms_ui
            .selected_session
            .clone()
            .or_else(|| self.live_comms.session_id.clone())
            .or_else(|| self.comms.session_id.clone());
        let (session_rows, _workspaces) =
            ledger_build_sessions(&self.access.sessions, current_id.as_deref(), now);
        let current_row = current_id
            .as_deref()
            .and_then(|id| session_rows.iter().find(|session| session.id == id));
        let fallback_title = if !live_active && !self.comms.entries.is_empty() {
            "Session log".to_string()
        } else {
            "No session yet".to_string()
        };
        let current_title = current_row
            .map(|row| row.title.clone())
            .unwrap_or_else(|| fallback_title.clone());
        let current_workspace_path = current_row
            .map(|row| row.workspace_path.clone())
            .or_else(|| self.live_comms.workspace.clone())
            .unwrap_or_default();
        let current_workspace_name = current_row
            .map(|row| row.workspace_name.clone())
            .unwrap_or_else(|| ledger_workspace_name(&current_workspace_path));
        let current_state = if pending_switch {
            "Loading"
        } else if live_active {
            if current_row.is_some_and(|row| row.running) {
                "Live"
            } else {
                "Done"
            }
        } else if !self.comms.entries.is_empty() {
            "Log"
        } else {
            "Offline"
        };
        let current_state_live = current_state == "Live";
        let current_state_colour = if current_state_live { c.live } else { c.muted };
        let current_id_short = current_id
            .as_deref()
            .map(ledger_short_id)
            .unwrap_or_else(|| "—".to_string());
        let agents = ledger_build_agents(
            current_id.as_deref(),
            &self.access.sessions,
            self.agent_live,
            now,
        );
        let agents_count = agents.len();

        let mut agents_clicked = false;
        let mut refresh_clicked = false;
        let mut copy_clicked = false;
        let agents_active = self.comms_ui.panel_mode != LedgerPanelMode::Transcript;

        let follow_now = self.comms_ui.follow_newest;
        let mut open_picker = false;
        let mut follow_clicked = false;
        let mut picker_hit_rect: Option<egui::Rect> = None;
        egui::Frame::new()
            .fill(c.raised)
            .stroke(Stroke::new(1.0, c.line2))
            .corner_radius(egui::CornerRadius::same(13))
            .inner_margin(Margin::symmetric(14, 10))
            .show(ui, |ui| {
                ui.set_min_width(ui.available_width());
                ui.spacing_mut().item_spacing.x = 14.0;
                let actions_w = ledger_action_group_width(ui, agents_count);
                let total = ui.available_width();
                let remaining = (total - actions_w - 57.0).max(320.0);
                let follow_w = (remaining * 0.27).clamp(170.0, 236.0);
                let rest = (remaining - follow_w).max(220.0);
                let workspace_w = (rest * 0.35).max(150.0);
                let session_w = (rest - workspace_w).max(150.0);
                ui.horizontal(|ui| {
                    let workspace_block = ui.allocate_ui_with_layout(
                        egui::vec2(workspace_w, 54.0),
                        egui::Layout::top_down(egui::Align::Min),
                        |ui| {
                            ui.set_min_width(workspace_w);
                            ui.spacing_mut().item_spacing.y = 0.0;
                            ui.label(ledger_text("Workspace", 12.0, 600, c.muted));
                            ui.add_space(2.0);
                            let mut clicked = false;
                            ui.allocate_ui_with_layout(
                                egui::vec2(workspace_w, 34.0),
                                egui::Layout::left_to_right(egui::Align::Center),
                                |ui| {
                                    ui.spacing_mut().item_spacing.x = 9.0;
                                    ledger_scope_glyph(ui, false, c);
                                    ui.allocate_ui_with_layout(
                                        egui::vec2((workspace_w - 64.0).max(80.0), 34.0),
                                        egui::Layout::top_down(egui::Align::Min),
                                        |ui| {
                                            ui.spacing_mut().item_spacing.y = 1.0;
                                            let name = ui.add(
                                                Label::new(
                                                    ledger_bold(
                                                        &current_workspace_name,
                                                        13.0,
                                                        620,
                                                        c.ink,
                                                    )
                                                    .line_height(Some(16.25)),
                                                )
                                                .truncate()
                                                .sense(Sense::click()),
                                            );
                                            let path = ui.add(
                                                Label::new(
                                                    ledger_text(
                                                        if current_workspace_path.is_empty() {
                                                            "—"
                                                        } else {
                                                            current_workspace_path.as_str()
                                                        },
                                                        12.0,
                                                        400,
                                                        c.faint,
                                                    )
                                                    .line_height(Some(16.2)),
                                                )
                                                .truncate()
                                                .sense(Sense::click()),
                                            );
                                            clicked |= name.clicked() || path.clicked();
                                        },
                                    );
                                    ledger_scope_chevron(ui, c);
                                },
                            );
                            clicked
                        },
                    );
                    let clicked_ws = workspace_block.inner;
                    let workspace_rect = workspace_block.response.rect;
                    let (divider, _) =
                        ui.allocate_exact_size(egui::vec2(1.0, 38.0), Sense::hover());
                    ui.painter().rect_filled(divider, 0.0, c.line2);
                    let session_block = ui.allocate_ui_with_layout(
                        egui::vec2(session_w, 54.0),
                        egui::Layout::top_down(egui::Align::Min),
                        |ui| {
                            ui.set_min_width(session_w);
                            ui.spacing_mut().item_spacing.y = 0.0;
                            ui.label(ledger_text("Session", 12.0, 600, c.muted));
                            ui.add_space(2.0);
                            let mut clicked = false;
                            ui.allocate_ui_with_layout(
                                egui::vec2(session_w, 34.0),
                                egui::Layout::left_to_right(egui::Align::Center),
                                |ui| {
                                    ui.spacing_mut().item_spacing.x = 9.0;
                                    ledger_scope_glyph(ui, true, c);
                                    let copy_w = (session_w - 64.0).max(120.0);
                                    ui.allocate_ui_with_layout(
                                        egui::vec2(copy_w, 34.0),
                                        egui::Layout::top_down(egui::Align::Min),
                                        |ui| {
                                            ui.spacing_mut().item_spacing.y = 1.0;
                                            let pill_font = crate::typography::sans(12.0, 600);
                                            let pill_text_w = ui
                                                .painter()
                                                .layout_no_wrap(
                                                    current_state.to_owned(),
                                                    pill_font.clone(),
                                                    current_state_colour,
                                                )
                                                .size()
                                                .x;
                                            let pill_w = 23.0 + pill_text_w;
                                            let title_w = (copy_w - pill_w - 8.0).max(60.0);
                                            let title_row = ui.allocate_ui_with_layout(
                                                egui::vec2(title_w, 16.25),
                                                egui::Layout::left_to_right(egui::Align::Min),
                                                |ui| {
                                                    ui.add(
                                                        Label::new(
                                                            ledger_bold(
                                                                &current_title,
                                                                13.0,
                                                                620,
                                                                c.ink,
                                                            )
                                                            .line_height(Some(16.25)),
                                                        )
                                                        .truncate()
                                                        .sense(Sense::click()),
                                                    )
                                                    .clicked()
                                                },
                                            );
                                            clicked |= title_row.inner;
                                            let title_rect = title_row.response.rect;
                                            let pill_rect = egui::Rect::from_min_size(
                                                egui::pos2(
                                                    title_rect.max.x + 8.0,
                                                    title_rect.center().y - 9.4,
                                                ),
                                                egui::vec2(pill_w, 18.8),
                                            );
                                            ui.painter().rect(
                                                pill_rect,
                                                egui::CornerRadius::same(255),
                                                if current_state_live {
                                                    c.live_bg
                                                } else {
                                                    c.well
                                                },
                                                Stroke::new(
                                                    1.0,
                                                    if current_state_live {
                                                        c.live_border
                                                    } else {
                                                        c.line2
                                                    },
                                                ),
                                                egui::StrokeKind::Inside,
                                            );
                                            ui.painter().circle_filled(
                                                egui::pos2(
                                                    pill_rect.min.x + 9.0,
                                                    pill_rect.center().y,
                                                ),
                                                3.0,
                                                if current_state_live { c.live } else { c.muted },
                                            );
                                            ui.painter().text(
                                                egui::pos2(
                                                    pill_rect.min.x + 17.0,
                                                    pill_rect.center().y,
                                                ),
                                                egui::Align2::LEFT_CENTER,
                                                current_state,
                                                pill_font,
                                                current_state_colour,
                                            );
                                            let id_label = if current_id.is_some() {
                                                current_id_short.clone()
                                            } else {
                                                "—".to_string()
                                            };
                                            clicked |= ui
                                                .add(
                                                    Label::new(
                                                        ledger_text(&id_label, 12.0, 400, c.faint)
                                                            .line_height(Some(16.2)),
                                                    )
                                                    .truncate()
                                                    .sense(Sense::click()),
                                                )
                                                .clicked();
                                        },
                                    );
                                    ledger_scope_chevron(ui, c);
                                },
                            );
                            clicked
                        },
                    );
                    let clicked_session = session_block.inner;
                    let switch = ui
                        .allocate_ui_with_layout(
                            egui::vec2(follow_w, 40.0),
                            egui::Layout::left_to_right(egui::Align::Center),
                            |ui| ledger_follow_switch(ui, follow_now, c),
                        )
                        .inner;
                    picker_hit_rect = Some(workspace_rect.union(session_block.response.rect));
                    open_picker |= clicked_ws || clicked_session;
                    follow_clicked |= switch.clicked();
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.spacing_mut().item_spacing.x = 7.0;
                        if ledger_action_button(ui, Some(Icon::Document), "Copy all", false, c)
                            .clicked()
                        {
                            copy_clicked = true;
                        }
                        if ledger_action_button(ui, Some(Icon::Refresh), "Refresh", false, c)
                            .clicked()
                        {
                            refresh_clicked = true;
                        }
                        if ledger_agents_action_button(ui, agents_count, agents_active, c).clicked()
                        {
                            agents_clicked = true;
                        }
                    });
                });
            });
        if refresh_clicked {
            actions.push(Action::RefreshComms);
        }
        if agents_clicked {
            self.comms_ui.panel_mode = if self.comms_ui.panel_mode == LedgerPanelMode::Split {
                LedgerPanelMode::Transcript
            } else {
                LedgerPanelMode::Split
            };
        }
        if copy_clicked {
            let stream_entries = if live_active {
                self.live_comms.stream.entries()
            } else {
                Vec::new()
            };
            let entries: &[CommsEntry] = if live_active {
                &self.live_comms.entries
            } else if pending_switch {
                &[]
            } else {
                &self.comms.entries
            };
            let text = comms_transcript(entries, &stream_entries);
            if !text.is_empty() {
                ui.ctx().copy_text(text);
            }
        }
        // egui labels do not expose a click response on every backend. The
        // source columns are large targets, so treat a pointer click anywhere
        // in either column as opening the picker as well.
        let clicked_source_column = ui.ctx().input(|input| {
            input.pointer.any_click()
                && input
                    .pointer
                    .interact_pos()
                    .is_some_and(|pos| picker_hit_rect.is_some_and(|rect| rect.contains(pos)))
        });
        open_picker |= clicked_source_column;
        if open_picker {
            self.comms_ui.source_picker_open = true;
            self.comms_ui.picker_workspace = Some(current_workspace_path.clone());
            self.comms_ui.source_search.clear();
        }
        if follow_clicked {
            actions.push(Action::SetFollowNewest(!follow_now));
        }

        if let Some(error) = &self.live_comms.error {
            ui.add_space(8.0);
            ui.label(ledger_text(
                &format!("Live attach: {error}"),
                12.0,
                400,
                c.warn,
            ));
        }
        ui.add_space(13.0);
        let stage = ui.available_rect_before_wrap();
        if stage.height() < 80.0 {
            return actions;
        }
        let gap = 13.0;
        let (transcript_rect, agents_rect) = match self.comms_ui.panel_mode {
            LedgerPanelMode::Split => {
                // The reference's 24vw clamp reads as a narrow quarter at the
                // 1582px review width; the approved direction here is a
                // one-third agents pane with room for names and outcomes.
                let agents_w = (stage.width() * 0.32).clamp(320.0, 500.0);
                let transcript = egui::Rect::from_min_max(
                    stage.min,
                    egui::pos2(stage.max.x - agents_w - gap, stage.max.y),
                );
                let agents = egui::Rect::from_min_max(
                    egui::pos2(stage.max.x - agents_w, stage.min.y),
                    stage.max,
                );
                (Some(transcript), Some(agents))
            }
            LedgerPanelMode::Transcript => (Some(stage), None),
            LedgerPanelMode::Agents => (None, Some(stage)),
        };
        let stream_entries = if live_active {
            self.live_comms.stream.entries()
        } else {
            Vec::new()
        };
        let entries: &[CommsEntry] = if live_active {
            &self.live_comms.entries
        } else if pending_switch {
            &[]
        } else {
            &self.comms.entries
        };
        let session_key = current_id.clone().unwrap_or_default();
        if let Some(rect) = transcript_rect {
            ledger_transcript_pane(
                ui,
                rect,
                self.comms_ui,
                entries,
                &stream_entries,
                live_active,
                pending_switch,
                self.markdown_cache,
                self.previews,
                self.preview_worker,
                &session_key,
                c,
            );
        }
        if let Some(rect) = agents_rect {
            ledger_agents_pane(
                ui,
                rect,
                self.comms_ui,
                &agents,
                &current_title,
                current_state_live,
                c,
            );
        }
        ui.allocate_rect(stage, Sense::hover());
        actions
    }

    fn ledger_picker_modal(&mut self, ctx: &egui::Context, actions: &mut Vec<Action>) {
        let c = &ledger_colors();
        let now = now_epoch_ms();
        let current_id = self
            .comms_ui
            .selected_session
            .clone()
            .or_else(|| self.live_comms.session_id.clone())
            .or_else(|| self.comms.session_id.clone());
        let (rows, workspaces) =
            ledger_build_sessions(&self.access.sessions, current_id.as_deref(), now);
        let query = self.comms_ui.source_search.trim().to_lowercase();
        let ws_matches = |workspace: &LedgerWorkspaceInfo| {
            query.is_empty()
                || workspace.name.to_lowercase().contains(&query)
                || workspace.path.to_lowercase().contains(&query)
        };
        let session_matches = |session: &LedgerSessionRow| {
            session.title.to_lowercase().contains(&query)
                || session.id.to_lowercase().contains(&query)
        };
        let visible_workspaces: Vec<&LedgerWorkspaceInfo> = workspaces
            .iter()
            .filter(|workspace| {
                ws_matches(workspace)
                    || workspace
                        .session_indices
                        .iter()
                        .any(|index| rows.get(*index).is_some_and(session_matches))
            })
            .collect();
        let preview_path = self
            .comms_ui
            .picker_workspace
            .clone()
            .filter(|path| {
                visible_workspaces
                    .iter()
                    .any(|workspace| &workspace.path == path)
            })
            .or_else(|| {
                visible_workspaces
                    .first()
                    .map(|workspace| workspace.path.clone())
            })
            .unwrap_or_default();
        if !preview_path.is_empty()
            && self.comms_ui.picker_workspace.as_deref() != Some(&preview_path)
        {
            self.comms_ui.picker_workspace = Some(preview_path.clone());
        }
        let preview_ws = workspaces
            .iter()
            .find(|workspace| workspace.path == preview_path);
        let workspace_matched = preview_ws.is_some_and(ws_matches);
        let visible_sessions: Vec<&LedgerSessionRow> = preview_ws
            .map(|workspace| {
                workspace
                    .session_indices
                    .iter()
                    .filter_map(|index| rows.get(*index))
                    .filter(|session| {
                        query.is_empty() || workspace_matched || session_matches(session)
                    })
                    .collect()
            })
            .unwrap_or_default();
        let mut choose_workspace: Option<String> = None;
        let mut choose_session: Option<String> = None;
        let mut follow_workspace: Option<String> = None;
        let mut close = false;

        let modal = egui::Modal::new(egui::Id::unique("vn-code-ledger-picker"))
            .frame(
                egui::Frame::new()
                    .fill(c.dialog)
                    .stroke(Stroke::new(1.0, c.line3))
                    .corner_radius(egui::CornerRadius::same(15))
                    .inner_margin(Margin::same(0)),
            )
            .show(ctx, |ui| {
                ui.set_width(860.0);
                ui.set_min_height(476.0);
                ui.set_max_height(476.0);
                ui.spacing_mut().item_spacing = egui::vec2(0.0, 0.0);
                egui::Frame::new()
                    .inner_margin(Margin::symmetric(20, 15))
                    .show(ui, |ui| {
                        ui.horizontal(|ui| {
                            ui.vertical(|ui| {
                                ui.label(
                                    ledger_bold("Observe a session", 18.0, 640, c.ink)
                                        .line_height(Some(21.6)),
                                );
                                ui.add_space(3.0);
                                ui.label(ledger_text(
                                    "Pick a workspace for scope, then a session for the exact conversation.",
                                    12.5,
                                    400,
                                    c.muted,
                                )
                                .line_height(Some(18.75)));
                            });
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Min), |ui| {
                                if ledger_icon_only_button(ui, Icon::Close, "Close source picker", c)
                                    .clicked()
                                {
                                    close = true;
                                }
                            });
                        });
                    });
                egui::Frame::new()
                    .inner_margin(Margin::symmetric(20, 0))
                    .show(ui, |ui| {
                        egui::Frame::new()
                            .fill(c.well)
                            .stroke(Stroke::new(1.0, c.line2))
                            .corner_radius(egui::CornerRadius::same(9))
                            .inner_margin(Margin::symmetric(10, 5))
                            .show(ui, |ui| {
                                ui.set_min_width(ui.available_width());
                                ui.horizontal(|ui| {
                                    vn_ui::icons::draw(
                                        ui.painter(),
                                        egui::Rect::from_center_size(
                                            ui.cursor().min + egui::vec2(7.0, 12.0),
                                            egui::vec2(14.0, 14.0),
                                        ),
                                        c.faint,
                                        Icon::Search,
                                    );
                                    ui.add_space(20.0);
                                    ui.add(
                                        TextEdit::singleline(&mut self.comms_ui.source_search)
                                            .frame(egui::Frame::NONE)
                                            .font(crate::typography::sans(13.0, 400))
                                            .hint_text("Search workspaces and sessions")
                                            .align(egui::Align2::LEFT_CENTER)
                                            .desired_width(f32::INFINITY),
                                    );
                                });
                            });
                    });
                ui.add_space(10.0);
                let body_h = 300.0;
                let workspaces_w = 316.0_f32;
                let column_gap = 10.0_f32;
                ui.horizontal(|ui| {
                    ui.add_space(20.0);
                    let body_width = (ui.available_width() - 20.0).max(520.0);
                    let sessions_w = (body_width - workspaces_w - column_gap).max(160.0);
                    ui.allocate_ui_with_layout(
                        egui::vec2(body_width, body_h),
                        egui::Layout::left_to_right(egui::Align::Min),
                        |ui| {
                            ui.spacing_mut().item_spacing.x = column_gap;
                        ui.allocate_ui_with_layout(
                            egui::vec2(workspaces_w, body_h),
                            egui::Layout::top_down(egui::Align::Min),
                            |ui| {
                                egui::Frame::new()
                                    .fill(c.well)
                                    .stroke(Stroke::new(1.0, c.line))
                                    .corner_radius(egui::CornerRadius::same(10))
                                    .inner_margin(Margin::symmetric(8, 8))
                                    .show(ui, |ui| {
                                        ui.set_min_width(ui.available_width());
                                        ui.horizontal(|ui| {
                                            ui.label(ledger_text("Workspaces", 12.0, 600, c.muted));
                                            ui.with_layout(
                                                egui::Layout::right_to_left(egui::Align::Center),
                                                |ui| {
                                                    ui.label(
                                                        ledger_text(
                                                            &visible_workspaces.len().to_string(),
                                                            12.0,
                                                            500,
                                                            c.faint,
                                                        ),
                                                    );
                                                },
                                            );
                                        });
                                        ScrollArea::vertical()
                                            .id_salt("vn-code-ledger-picker-ws")
                                            .max_width((workspaces_w - 16.0).max(120.0))
                                            .max_height(body_h - 58.0)
                                            .auto_shrink([false, false])
                                            .show(ui, |ui| {
                                                ui.set_width(ui.available_width());
                                                if visible_workspaces.is_empty() {
                                                    ui.add_space(30.0);
                                                    ui.label(
                                                        ledger_text(
                                                            "No workspaces match that search.",
                                                            12.0,
                                                            400,
                                                            c.muted,
                                                        ),
                                                    );
                                                }
                                                for workspace in &visible_workspaces {
                                                    if ledger_picker_ws_row(
                                                        ui,
                                                        workspace,
                                                        &preview_path,
                                                        c,
                                                    )
                                                    .clicked()
                                                    {
                                                        choose_workspace =
                                                            Some(workspace.path.clone());
                                                    }
                                                }
                                            });
                                    });
                            },
                        );
                        ui.allocate_ui_with_layout(
                            egui::vec2(sessions_w, body_h),
                            egui::Layout::top_down(egui::Align::Min),
                            |ui| {
                                egui::Frame::new()
                                    .fill(c.well)
                                    .stroke(Stroke::new(1.0, c.line))
                                    .corner_radius(egui::CornerRadius::same(10))
                                    .inner_margin(Margin::symmetric(10, 8))
                                    .show(ui, |ui| {
                                        ui.set_min_width(ui.available_width());
                                        ui.horizontal(|ui| {
                                            ui.label(ledger_text(
                                                &format!(
                                                    "Sessions in {}",
                                                    preview_ws
                                                        .map(|workspace| workspace.name.as_str())
                                                        .unwrap_or("—")
                                                ),
                                                12.0,
                                                600,
                                                c.muted,
                                            ));
                                            ui.with_layout(
                                                egui::Layout::right_to_left(egui::Align::Center),
                                                |ui| {
                                                    ui.label(
                                                        ledger_text(
                                                            &visible_sessions.len().to_string(),
                                                            12.0,
                                                            500,
                                                            c.faint,
                                                        ),
                                                    );
                                                },
                                            );
                                        });
                                        ScrollArea::vertical()
                                            .id_salt("vn-code-ledger-picker-sessions")
                                            .max_width((sessions_w - 20.0).max(120.0))
                                            .max_height(body_h - 58.0)
                                            .auto_shrink([false, false])
                                            .show(ui, |ui| {
                                                ui.set_width(ui.available_width());
                                                if visible_sessions.is_empty() {
                                                    ui.add_space(30.0);
                                                    ui.label(
                                                        ledger_text(
                                                            "Nothing in this workspace matches that search.",
                                                            12.0,
                                                            400,
                                                            c.muted,
                                                        ),
                                                    );
                                                }
                                                for session in &visible_sessions {
                                                    if ledger_picker_session_row(
                                                        ui,
                                                        session,
                                                        current_id.as_deref(),
                                                        c,
                                                    )
                                                    .clicked()
                                                    {
                                                        choose_session =
                                                            Some(session.id.clone());
                                                    }
                                                }
                                            });
                                    });
                            },
                        );
                        },
                    );
                });
                ui.with_layout(egui::Layout::bottom_up(egui::Align::Min), |ui| {
                    egui::Frame::new()
                        .inner_margin(Margin::symmetric(20, 9))
                        .show(ui, |ui| {
                            ui.horizontal(|ui| {
                                ui.label(
                                    ledger_text(
                                        "Selecting a session pins this view to that conversation",
                                        12.0,
                                        400,
                                        c.faint,
                                    )
                                    .line_height(Some(20.4)),
                                );
                                ui.with_layout(
                                    egui::Layout::right_to_left(egui::Align::Center),
                                    |ui| {
                                        if let Some(workspace) = preview_ws {
                                            if self.comms_ui.follow_newest
                                                && self.live_comms.workspace.as_deref()
                                                    == Some(workspace.path.as_str())
                                            {
                                                ui.label(ledger_text(
                                                    &format!(
                                                        "● Following newest in {}",
                                                        workspace.name
                                                    ),
                                                    12.0,
                                                    400,
                                                    c.muted,
                                                ));
                                            } else if ledger_text_button_weight(
                                                ui,
                                                &format!("Follow newest in {}", workspace.name),
                                                false,
                                                600,
                                                c,
                                            )
                                            .clicked()
                                            {
                                                follow_workspace = Some(workspace.path.clone());
                                            }
                                        }
                                    },
                                );
                            });
                        });
                });
            });
        if modal.should_close() {
            close = true;
        }
        if let Some(path) = choose_workspace {
            self.comms_ui.picker_workspace = Some(path);
            self.comms_ui.source_search.clear();
        }
        if let Some(id) = choose_session {
            self.comms_ui.follow_newest = false;
            self.comms_ui.selected_session = Some(id.clone());
            self.comms_ui.source_picker_open = false;
            actions.push(Action::SelectSession(id));
            return;
        }
        if let Some(path) = follow_workspace {
            if let Some(workspace) = workspaces.iter().find(|workspace| workspace.path == path)
                && let Some(session) = workspace
                    .session_indices
                    .first()
                    .and_then(|index| rows.get(*index))
            {
                self.comms_ui.follow_newest = true;
                self.comms_ui.selected_session = None;
                self.comms_ui.source_picker_open = false;
                actions.push(Action::SelectSession(session.id.clone()));
                actions.push(Action::SetFollowNewest(true));
            }
            return;
        }
        if close {
            self.comms_ui.source_picker_open = false;
        }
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
#[allow(dead_code)]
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

#[allow(dead_code)]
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

#[allow(dead_code)]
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

/// The mockup's prose typography for the common Markdown blocks in a reply.
/// Paragraphs are 13 px Segoe with 12 px Cascadia inline code; the remaining
/// block kinds fall back to vn-ui's Markdown renderer until they get the same
/// treatment.
fn ledger_markdown_document(ui: &mut Ui, blocks: &[markdown::Block], palette: &Palette) {
    for (index, block) in blocks.iter().enumerate() {
        if index > 0 {
            ui.add_space(8.0);
        }
        match block {
            markdown::Block::Paragraph(spans) => {
                ledger_markdown_paragraph(ui, spans, 13.0, palette.text_2, palette);
            }
            markdown::Block::Heading { level, spans } => {
                let size = match level {
                    1 => 20.0,
                    2 => 17.0,
                    3 => 15.0,
                    4 => 14.0,
                    _ => 13.0,
                };
                ledger_markdown_paragraph(ui, spans, size, palette.text, palette);
            }
            other => markdown::document(ui, std::slice::from_ref(other)),
        }
    }
}

fn ledger_markdown_paragraph(
    ui: &mut Ui,
    spans: &[markdown::Span],
    size: f32,
    color: Color32,
    palette: &Palette,
) {
    if spans.iter().all(|span| span.text.trim().is_empty()) {
        return;
    }
    let mut job = egui::text::LayoutJob::default();
    job.wrap.max_width = ui.available_width().max(80.0);
    for span in spans {
        let style = &span.style;
        let font = if style.code {
            crate::typography::mono(12.0, 400)
        } else if style.strong {
            crate::typography::sans(size, 650)
        } else {
            crate::typography::sans(size, 400)
        };
        let mut colour = if style.strong {
            Color32::from_rgb(0xf0, 0xf7, 0xff)
        } else {
            color
        };
        let mut background = Color32::TRANSPARENT;
        if style.code {
            colour = Color32::from_rgb(0xcf, 0xea, 0xff);
            background = Color32::from_rgba_unmultiplied(98, 198, 245, 18);
        }
        let (underline, strikethrough) = if style.link.is_some() {
            colour = palette.accent;
            (Stroke::new(1.0, palette.accent), Stroke::NONE)
        } else if style.strikethrough {
            (Stroke::NONE, Stroke::new(1.0, palette.text_3))
        } else {
            (Stroke::NONE, Stroke::NONE)
        };
        job.append(
            &span.text,
            0.0,
            egui::TextFormat {
                font_id: font,
                color: colour,
                background,
                italics: style.emphasis,
                underline,
                strikethrough,
                line_height: Some(size * 1.62),
                ..Default::default()
            },
        );
    }
    ui.add(Label::new(job).wrap().selectable(true));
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

#[allow(dead_code)]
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
                .font(crate::typography::sans(12.0, 650))
                .color(palette.accent),
        );
        let _ = sender.on_hover_text(entry_origin_text(entry, source));
        if !text.trim().is_empty() {
            ui.add(
                Label::new(
                    RichText::new(text)
                        .font(crate::typography::sans(12.5, 400))
                        .color(palette.text_2)
                        .line_height(Some(19.375)),
                )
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
                                        .font(crate::typography::sans(12.0, 400))
                                        .color(palette.text_2),
                                );
                                if !detail.is_empty() {
                                    ui.label(
                                        RichText::new(format!("· {detail}"))
                                            .font(crate::typography::sans(12.0, 400))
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
                                    .font(crate::typography::sans(12.0, 400))
                                    .color(palette.text_2),
                            );
                            if !detail.is_empty() {
                                ui.label(
                                    RichText::new(format!("· {detail}"))
                                        .font(crate::typography::sans(12.0, 400))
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
                                .font(crate::typography::sans(12.5, 620))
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
                                    .font(crate::typography::sans(12.0, 400))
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
                                        .font(crate::typography::sans(12.5, 400))
                                        .color(palette.text_2)
                                        .line_height(Some(18.75)),
                                )
                                .wrap()
                                .selectable(true),
                            );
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
                        .font(crate::typography::sans(12.5, 620))
                        .color(palette.text),
                )
                .sense(Sense::click()),
            )
            .clicked();
        let status = if streaming {
            RichText::new("streaming")
                .font(crate::typography::sans(12.0, 400))
                .color(palette.accent)
        } else {
            RichText::new(line_label)
                .font(crate::typography::sans(12.0, 400))
                .color(palette.text_3)
        };
        toggle |= ui.add(Label::new(status).sense(Sense::click())).clicked();
        if !preview.is_empty() {
            toggle |= ui
                .add(
                    Label::new(
                        RichText::new(format!("· {preview}"))
                            .font(crate::typography::sans(12.0, 400))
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
                    ledger_markdown_document(ui, blocks.as_slice(), palette);
                }
                if !attachments.is_empty() {
                    if !text.trim().is_empty() {
                        ui.add_space(6.0);
                    }
                    show_attachments(ui, attachments, palette, previews, preview_worker);
                }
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
                        .font(crate::typography::sans(12.5, 620))
                        .color(palette.text),
                )
                .sense(Sense::click()),
            )
            .clicked();
        let status = if streaming {
            RichText::new("streaming")
                .font(crate::typography::sans(12.0, 400))
                .color(palette.accent)
        } else {
            RichText::new(line_label)
                .font(crate::typography::sans(12.0, 400))
                .color(palette.text_3)
        };
        toggle |= ui.add(Label::new(status).sense(Sense::click())).clicked();
        if !preview.is_empty() {
            toggle |= ui
                .add(
                    Label::new(
                        RichText::new(format!("· {preview}"))
                            .font(crate::typography::sans(12.0, 400))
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
                ui.add(
                    Label::new(
                        RichText::new(text)
                            .font(crate::typography::sans(12.5, 400))
                            .color(palette.text_3)
                            .line_height(Some(19.375)),
                    )
                    .wrap()
                    .selectable(true),
                );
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
                        .font(crate::typography::sans(12.5, 620))
                        .color(palette.text),
                )
                .sense(Sense::click()),
            )
            .clicked();
        toggle |= ledger_tool_tag(ui, name, palette).clicked();
        toggle |= ui
            .add(
                Label::new(
                    RichText::new(format!("· {status_label}"))
                        .font(crate::typography::sans(12.0, 400))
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
                            .font(crate::typography::sans(12.0, 400))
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
                        .font(crate::typography::sans(12.0, 600))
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
                            .font(crate::typography::sans(12.0, 600))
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
                            .font(crate::typography::sans(12.0, 400))
                            .color(palette.text_3),
                        );
                    }
                });
                ui.add_space(2.0);
                match &call.result {
                    None => {
                        ui.label(
                            RichText::new("Waiting for the tool result…")
                                .font(crate::typography::sans(12.5, 400))
                                .color(palette.text_3)
                                .line_height(Some(18.75)),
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
                                .font(crate::typography::mono(12.0, 400))
                                .color(palette.text_2)
                                .line_height(Some(18.6)),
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

#[derive(Clone, Copy)]
struct LedgerColors {
    bg: Color32,
    title: Color32,
    rail: Color32,
    panel: Color32,
    well: Color32,
    raised: Color32,
    line: Color32,
    line2: Color32,
    line3: Color32,
    ink: Color32,
    ink2: Color32,
    muted: Color32,
    faint: Color32,
    accent: Color32,
    accent_bg: Color32,
    accent_border: Color32,
    live: Color32,
    live_bg: Color32,
    live_border: Color32,
    warn: Color32,
    violet: Color32,
    hover: Color32,
    button: Color32,
    button_hover: Color32,
    dialog: Color32,
    rail_width: f32,
    topbar_height: f32,
}

fn ledger_colors() -> LedgerColors {
    LedgerColors {
        bg: Color32::from_rgb(0x08, 0x11, 0x1e),
        title: Color32::from_rgb(0x0a, 0x14, 0x21),
        rail: Color32::from_rgb(0x08, 0x12, 0x1e),
        panel: Color32::from_rgb(0x0c, 0x18, 0x27),
        well: Color32::from_rgb(0x09, 0x14, 0x21),
        raised: Color32::from_rgb(0x13, 0x24, 0x3a),
        line: Color32::from_rgb(0x1c, 0x30, 0x44),
        line2: Color32::from_rgb(0x29, 0x42, 0x5a),
        line3: Color32::from_rgb(0x35, 0x54, 0x6e),
        ink: Color32::from_rgb(0xe8, 0xf1, 0xfa),
        ink2: Color32::from_rgb(0xc6, 0xd5, 0xe5),
        muted: Color32::from_rgb(0x9b, 0xb0, 0xc6),
        faint: Color32::from_rgb(0x82, 0x98, 0xad),
        accent: Color32::from_rgb(0x62, 0xc6, 0xf5),
        accent_bg: Color32::from_rgba_unmultiplied(98, 198, 245, 26),
        accent_border: Color32::from_rgba_unmultiplied(98, 198, 245, 84),
        live: Color32::from_rgb(0x6f, 0xd5, 0xa4),
        live_bg: Color32::from_rgba_unmultiplied(111, 213, 164, 18),
        live_border: Color32::from_rgba_unmultiplied(111, 213, 164, 66),
        warn: Color32::from_rgb(0xe6, 0xbd, 0x70),
        violet: Color32::from_rgb(0xbe, 0xa9, 0xff),
        hover: Color32::from_rgba_unmultiplied(255, 255, 255, 9),
        button: Color32::from_rgb(0x0d, 0x1a, 0x2b),
        button_hover: Color32::from_rgb(0x13, 0x25, 0x3a),
        dialog: Color32::from_rgb(0x10, 0x1f, 0x34),
        rail_width: 220.0,
        topbar_height: 50.0,
    }
}

fn ledger_text(text: &str, size: f32, weight: u16, color: Color32) -> RichText {
    RichText::new(text.to_owned())
        .font(crate::typography::sans(size, weight))
        .color(color)
        .line_height(Some(size * 1.45))
}

fn ledger_bold(text: &str, size: f32, weight: u16, color: Color32) -> RichText {
    ledger_text(text, size, weight, color)
}

fn ledger_mono_text(text: &str, size: f32, weight: u16, color: Color32) -> RichText {
    RichText::new(text.to_owned())
        .font(crate::typography::mono(size, weight))
        .color(color)
        .line_height(Some(size * 1.45))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| {
            u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
        })
}

fn ledger_short_id(id: &str) -> String {
    let mut short: String = id.chars().take(16).collect();
    if id.chars().count() > 16 {
        short.push('…');
    }
    short
}

fn ledger_workspace_name(path: &str) -> String {
    if path.is_empty() {
        "No workspace".to_string()
    } else {
        Path::new(path)
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .unwrap_or(path)
            .to_string()
    }
}

fn ledger_clock_hms(ms: u64) -> String {
    let seconds = (ms / 1_000) % 86_400;
    format!(
        "{:02}:{:02}:{:02}",
        seconds / 3_600,
        (seconds / 60) % 60,
        seconds % 60
    )
}

fn ledger_clock_hhmm(ms: u64) -> String {
    let seconds = (ms / 1_000) % 86_400;
    format!("{:02}:{:02}", seconds / 3_600, (seconds / 60) % 60)
}

fn ledger_elapsed(ms: u64) -> String {
    let seconds = ms / 1_000;
    if seconds >= 3_600 {
        format!("{}h {:02}m", seconds / 3_600, (seconds / 60) % 60)
    } else if seconds >= 60 {
        format!("{}m {:02}s", seconds / 60, seconds % 60)
    } else {
        format!("{seconds}s")
    }
}

fn ledger_clip(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    let mut clipped: String = trimmed.chars().take(max_chars).collect();
    if trimmed.chars().count() > max_chars {
        clipped.push('…');
    }
    clipped
}

/// Single-line ellipsis measured against the real font, like CSS `text-overflow`.
fn ledger_fit(painter: &egui::Painter, text: &str, font: &egui::FontId, max_width: f32) -> String {
    let text = text.trim();
    if painter
        .layout_no_wrap(text.to_string(), font.clone(), Color32::WHITE)
        .size()
        .x
        <= max_width
    {
        return text.to_string();
    }
    let mut fitted = String::new();
    for ch in text.chars() {
        let mut candidate = fitted.clone();
        candidate.push(ch);
        candidate.push('…');
        if painter
            .layout_no_wrap(candidate.clone(), font.clone(), Color32::WHITE)
            .size()
            .x
            > max_width
        {
            break;
        }
        fitted.push(ch);
    }
    fitted.push('…');
    fitted
}

fn ledger_projection_value<'a>(
    session: &'a SessionSummary,
    key: &str,
) -> Option<&'a serde_json::Value> {
    session.projections.as_ref()?.get("values")?.get(key)
}

fn ledger_session_title(session: &SessionSummary) -> String {
    ledger_projection_value(session, "title")
        .and_then(serde_json::Value::as_str)
        .filter(|title| !title.trim().is_empty())
        .map(str::to_owned)
        .or_else(|| {
            session
                .cwd
                .as_deref()
                .map(ledger_workspace_name)
                .filter(|name| !name.is_empty() && name != "No workspace")
        })
        .unwrap_or_else(|| ledger_short_id(&session.session_id))
}

#[derive(Debug, Clone)]
struct LedgerCatalogAgent {
    id: String,
    name: String,
    label: String,
    mode: String,
    created_at: u64,
}

fn ledger_catalog(parent: &SessionSummary) -> Vec<LedgerCatalogAgent> {
    let Some(entries) =
        ledger_projection_value(parent, "subagentCatalog").and_then(serde_json::Value::as_array)
    else {
        return Vec::new();
    };
    entries
        .iter()
        .filter_map(|entry| {
            let id = entry.get("id")?.as_str()?.to_string();
            let label = entry
                .get("label")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let name = entry
                .get("name")
                .and_then(serde_json::Value::as_str)
                .filter(|name| !name.trim().is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    if label.is_empty() {
                        ledger_short_id(&id)
                    } else {
                        label.clone()
                    }
                });
            let label = if label.is_empty() {
                name.clone()
            } else {
                label
            };
            let mode = entry
                .get("mode")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("continuable")
                .to_string();
            let created_at = entry
                .get("createdAt")
                .and_then(serde_json::Value::as_u64)
                .unwrap_or(0);
            Some(LedgerCatalogAgent {
                id,
                name,
                label,
                mode,
                created_at,
            })
        })
        .collect()
}

#[derive(Debug, Clone)]
struct LedgerSessionRow {
    id: String,
    title: String,
    workspace_path: String,
    workspace_name: String,
    running: bool,
    updated_label: String,
    agents: usize,
}

#[derive(Debug, Clone)]
struct LedgerWorkspaceInfo {
    path: String,
    name: String,
    session_indices: Vec<usize>,
    has_live: bool,
}

fn ledger_build_sessions(
    sessions: &[SessionSummary],
    _current_id: Option<&str>,
    _now: u64,
) -> (Vec<LedgerSessionRow>, Vec<LedgerWorkspaceInfo>) {
    let roots: Vec<&SessionSummary> = sessions
        .iter()
        .filter(|session| {
            session.parent_session_id.is_none()
                && !matches!(session.origin.as_deref(), Some("subagent" | "side"))
        })
        .collect();
    let used: Vec<&SessionSummary> = roots
        .iter()
        .copied()
        .filter(|session| !session.blank)
        .collect();
    let base = if used.is_empty() { roots } else { used };
    let mut rows: Vec<LedgerSessionRow> = Vec::new();
    let mut workspaces: Vec<LedgerWorkspaceInfo> = Vec::new();
    for session in base {
        let workspace_path = session.cwd.clone().unwrap_or_default();
        let workspace_name = ledger_workspace_name(&workspace_path);
        let children = sessions
            .iter()
            .filter(|child| {
                child.origin.as_deref() == Some("subagent")
                    && child.parent_session_id.as_deref() == Some(session.session_id.as_str())
            })
            .count();
        let agents = children.max(ledger_catalog(session).len());
        let index = rows.len();
        rows.push(LedgerSessionRow {
            id: session.session_id.clone(),
            title: ledger_session_title(session),
            workspace_path: workspace_path.clone(),
            workspace_name: workspace_name.clone(),
            running: session.running,
            updated_label: relative_age(session.updated_at),
            agents,
        });
        if let Some(workspace) = workspaces
            .iter_mut()
            .find(|workspace| workspace.path == workspace_path)
        {
            workspace.session_indices.push(index);
        } else {
            workspaces.push(LedgerWorkspaceInfo {
                path: workspace_path,
                name: workspace_name,
                session_indices: vec![index],
                has_live: false,
            });
        }
    }
    for workspace in &mut workspaces {
        workspace.has_live = workspace
            .session_indices
            .iter()
            .any(|index| rows.get(*index).is_some_and(|row| row.running));
    }
    let current_workspace = _current_id.and_then(|id| {
        rows.iter()
            .find(|row| row.id == id)
            .map(|row| row.workspace_path.clone())
    });
    if let Some(path) = current_workspace
        && let Some(index) = workspaces
            .iter()
            .position(|workspace| workspace.path == path)
    {
        let workspace = workspaces.remove(index);
        workspaces.insert(0, workspace);
    }
    (rows, workspaces)
}

#[derive(Debug, Clone)]
struct LedgerActivityItem {
    time_ms: Option<u64>,
    kind: String,
    text: String,
}

#[derive(Debug, Clone)]
struct LedgerAgentInfo {
    id: String,
    name: String,
    label: String,
    mode: String,
    status: String,
    running: bool,
    external: bool,
    created_at: u64,
    ended_at: u64,
    elapsed: String,
    tools: usize,
    replies: usize,
    prompt: String,
    outcome: String,
    progress: String,
    activity: Vec<LedgerActivityItem>,
}

fn ledger_build_agents(
    current_id: Option<&str>,
    sessions: &[SessionSummary],
    agent_live: &BTreeMap<String, LiveComms>,
    now_ms: u64,
) -> Vec<LedgerAgentInfo> {
    let Some(parent_id) = current_id else {
        return Vec::new();
    };
    let parent = sessions
        .iter()
        .find(|session| session.session_id == parent_id);
    let catalog = parent.map(ledger_catalog).unwrap_or_default();
    let mut agents = Vec::new();
    let mut seen = BTreeSet::new();
    for child in sessions.iter().filter(|session| {
        session.origin.as_deref() == Some("subagent")
            && session.parent_session_id.as_deref() == Some(parent_id)
    }) {
        seen.insert(child.session_id.clone());
        let catalog_entry = catalog.iter().find(|entry| entry.id == child.session_id);
        let name = catalog_entry
            .map(|entry| entry.name.clone())
            .unwrap_or_else(|| ledger_short_id(&child.session_id));
        let label = catalog_entry
            .map(|entry| entry.label.clone())
            .filter(|label| !label.trim().is_empty())
            .unwrap_or_else(|| ledger_session_title(child));
        let mode = catalog_entry
            .map(|entry| entry.mode.clone())
            .unwrap_or_else(|| "continuable".to_string());
        let live = agent_live.get(&child.session_id);
        let created_at = catalog_entry
            .map(|entry| entry.created_at)
            .filter(|created| *created > 0)
            .or_else(|| live.and_then(|live| live.created_at))
            .unwrap_or(child.updated_at);
        let stream_entries = live.map(|live| live.stream.entries()).unwrap_or_default();
        let mut tools = 0_usize;
        let mut replies = 0_usize;
        let mut prompt = String::new();
        let mut outcome = String::new();
        let mut progress = String::new();
        let mut last_ms = None;
        let mut activity = Vec::new();
        if let Some(live) = live {
            for entry in live.entries.iter().chain(stream_entries.iter()) {
                if let Some(time) = entry.time_ms {
                    last_ms = Some(last_ms.map_or(time, |old: u64| old.max(time)));
                }
                match &entry.kind {
                    EntryKind::User { text, .. } => {
                        if prompt.is_empty() && !text.trim().is_empty() {
                            prompt = ledger_clip(text, 420);
                        }
                    }
                    EntryKind::Assistant { text, .. } if !text.trim().is_empty() => {
                        replies += 1;
                        outcome = ledger_clip(text, 520);
                        activity.push(LedgerActivityItem {
                            time_ms: entry.time_ms,
                            kind: "reply".to_string(),
                            text: comms_preview(text, 72),
                        });
                    }
                    EntryKind::Thinking { text } if !text.trim().is_empty() => {
                        activity.push(LedgerActivityItem {
                            time_ms: entry.time_ms,
                            kind: "think".to_string(),
                            text: comms_preview(text, 72),
                        });
                    }
                    EntryKind::Tool(call) => {
                        tools += 1;
                        let preview = tool_call_preview(&call.arguments);
                        let text = if preview.trim().is_empty() {
                            call.name.clone()
                        } else {
                            preview
                        };
                        activity.push(LedgerActivityItem {
                            time_ms: entry.time_ms,
                            kind: call.name.clone(),
                            text: comms_preview(&text, 72),
                        });
                    }
                    _ => {}
                }
            }
        }
        if activity.len() > 4 {
            let excess = activity.len() - 4;
            activity.drain(0..excess);
        }
        if live.is_some_and(|live| live.stream.is_active()) && !outcome.is_empty() {
            progress = ledger_clip(&outcome, 360);
        } else if let Some(last) = activity.last() {
            progress = last.text.clone();
        }
        let running = child.running;
        let ended_at = if running {
            now_ms
        } else {
            last_ms.unwrap_or(child.updated_at)
        };
        let status = if running {
            "Working".to_string()
        } else {
            "Done".to_string()
        };
        agents.push(LedgerAgentInfo {
            id: child.session_id.clone(),
            name,
            label,
            mode,
            status,
            running,
            external: false,
            created_at,
            ended_at,
            elapsed: ledger_elapsed(ended_at.saturating_sub(created_at)),
            tools,
            replies,
            prompt,
            outcome: if running { String::new() } else { outcome },
            progress,
            activity,
        });
    }
    for entry in catalog {
        if seen.contains(&entry.id) {
            continue;
        }
        agents.push(LedgerAgentInfo {
            id: entry.id,
            name: entry.name,
            label: entry.label,
            mode: entry.mode,
            status: "External".to_string(),
            running: false,
            external: true,
            created_at: entry.created_at,
            ended_at: entry.created_at,
            elapsed: "—".to_string(),
            tools: 0,
            replies: 0,
            prompt: String::new(),
            outcome: String::new(),
            progress: String::new(),
            activity: Vec::new(),
        });
    }
    agents.sort_by(|left, right| {
        left.created_at
            .cmp(&right.created_at)
            .then_with(|| left.name.cmp(&right.name))
    });
    agents
}

fn ledger_action_button(
    ui: &mut Ui,
    icon: Option<Icon>,
    label: &str,
    active: bool,
    c: &LedgerColors,
) -> egui::Response {
    let font = crate::typography::sans(12.5, 550);
    let text_w = ui
        .painter()
        .layout_no_wrap(label.to_string(), font.clone(), c.ink2)
        .size()
        .x;
    let width = if icon.is_some() {
        20.0 + 14.0 + 6.0 + text_w
    } else {
        20.0 + text_w
    };
    let (rect, response) = ui.allocate_exact_size(egui::vec2(width, 32.0), Sense::click());
    let fill = if active {
        c.accent_bg
    } else if response.hovered() {
        c.button_hover
    } else {
        c.button
    };
    ui.painter().rect(
        rect,
        egui::CornerRadius::same(8),
        fill,
        Stroke::new(1.0, if active { c.accent_border } else { c.line2 }),
        egui::StrokeKind::Inside,
    );
    let mut x = rect.min.x + 10.0;
    if let Some(icon) = icon {
        vn_ui::icons::draw(
            ui.painter(),
            egui::Rect::from_min_size(egui::pos2(x, rect.center().y - 7.0), egui::vec2(14.0, 14.0)),
            if active { c.accent } else { c.muted },
            icon,
        );
        x += 20.0;
    }
    ui.painter().text(
        egui::pos2(x, rect.center().y),
        egui::Align2::LEFT_CENTER,
        label,
        font,
        if active { c.ink } else { c.ink2 },
    );
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response
}

/// The Agents header button: 12.5/550 label plus the mockup's 12/600 count
/// badge. The count is not part of the label's font run.
fn ledger_agents_action_button(
    ui: &mut Ui,
    count: usize,
    active: bool,
    c: &LedgerColors,
) -> egui::Response {
    let label_font = crate::typography::sans(12.5, 550);
    let count_font = crate::typography::sans(12.0, 600);
    let label = "Agents";
    let count_text = count.to_string();
    let text_w = ui
        .painter()
        .layout_no_wrap(label.to_string(), label_font.clone(), c.ink2)
        .size()
        .x;
    let count_w = ui
        .painter()
        .layout_no_wrap(count_text.clone(), count_font.clone(), c.muted)
        .size()
        .x;
    let badge_w = (count_w + 10.0).max(18.0);
    let width = 10.0 + 14.0 + 6.0 + text_w + 6.0 + badge_w + 10.0;
    let (rect, response) = ui.allocate_exact_size(egui::vec2(width, 32.0), Sense::click());
    let fill = if active {
        c.accent_bg
    } else if response.hovered() {
        c.button_hover
    } else {
        c.button
    };
    ui.painter().rect(
        rect,
        egui::CornerRadius::same(8),
        fill,
        Stroke::new(1.0, if active { c.accent_border } else { c.line2 }),
        egui::StrokeKind::Inside,
    );
    let icon_rect = egui::Rect::from_min_size(
        egui::pos2(rect.min.x + 10.0, rect.center().y - 7.0),
        egui::vec2(14.0, 14.0),
    );
    vn_ui::icons::draw(
        ui.painter(),
        icon_rect,
        if active { c.accent } else { c.muted },
        Icon::Network,
    );
    let text_x = rect.min.x + 30.0;
    ui.painter().text(
        egui::pos2(text_x, rect.center().y),
        egui::Align2::LEFT_CENTER,
        label,
        label_font,
        if active { c.ink } else { c.ink2 },
    );
    let badge = egui::Rect::from_min_size(
        egui::pos2(text_x + text_w + 6.0, rect.center().y - 9.0),
        egui::vec2(badge_w, 18.0),
    );
    ui.painter().rect(
        badge,
        egui::CornerRadius::same(5),
        c.well,
        Stroke::new(1.0, if active { c.accent_border } else { c.line2 }),
        egui::StrokeKind::Inside,
    );
    ui.painter().text(
        badge.center(),
        egui::Align2::CENTER_CENTER,
        count_text,
        count_font,
        if active { c.accent } else { c.muted },
    );
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response
}

fn ledger_action_group_width(ui: &Ui, agents_count: usize) -> f32 {
    let label_font = crate::typography::sans(12.5, 550);
    let text_width = |label: &str| {
        ui.painter()
            .layout_no_wrap(label.to_owned(), label_font.clone(), Color32::WHITE)
            .size()
            .x
    };
    let refresh = 40.0 + text_width("Refresh");
    let copy = 40.0 + text_width("Copy all");
    let count_width = ui
        .painter()
        .layout_no_wrap(
            agents_count.to_string(),
            crate::typography::sans(12.0, 600),
            Color32::WHITE,
        )
        .size()
        .x;
    let badge_w = (count_width + 10.0).max(18.0);
    let agents = 46.0 + text_width("Agents") + badge_w;
    refresh + copy + agents + 14.0
}

/// The tool-name chip is a fixed 19-point box with a 12-point mono label on
/// its own 12-point line box; Cascadia's default row height would otherwise
/// grow the chip to more than 30 points.
fn ledger_tool_tag(ui: &mut Ui, name: &str, palette: &Palette) -> egui::Response {
    let font = crate::typography::mono(12.0, 600);
    let fitted = ledger_fit(ui.painter(), name, &font, 268.0);
    let text_w = ui
        .painter()
        .layout_no_wrap(fitted.clone(), font.clone(), Color32::WHITE)
        .size()
        .x;
    let (rect, response) = ui.allocate_exact_size(egui::vec2(text_w + 14.0, 19.0), Sense::click());
    ui.painter().rect(
        rect,
        egui::CornerRadius::same(5),
        palette.tool_bg,
        Stroke::new(1.0, palette.tool_border),
        egui::StrokeKind::Inside,
    );
    ui.painter().text(
        egui::pos2(rect.min.x + 7.0, rect.center().y),
        egui::Align2::LEFT_CENTER,
        fitted,
        font,
        Color32::from_rgb(0xd1, 0xc1, 0xff),
    );
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response
}

fn ledger_text_button(
    ui: &mut Ui,
    label: &str,
    selected: bool,
    c: &LedgerColors,
) -> egui::Response {
    ledger_text_button_weight(ui, label, selected, 550, c)
}

fn ledger_text_button_weight(
    ui: &mut Ui,
    label: &str,
    selected: bool,
    weight: u16,
    c: &LedgerColors,
) -> egui::Response {
    let font = crate::typography::sans(12.0, weight);
    let text_w = ui
        .painter()
        .layout_no_wrap(label.to_string(), font.clone(), c.ink2)
        .size()
        .x;
    let (rect, response) = ui.allocate_exact_size(egui::vec2(text_w + 18.0, 26.0), Sense::click());
    let fill = if selected {
        Color32::from_rgb(0x1a, 0x32, 0x4a)
    } else if response.hovered() {
        c.hover
    } else {
        Color32::TRANSPARENT
    };
    ui.painter().rect(
        rect,
        egui::CornerRadius::same(6),
        fill,
        if selected {
            Stroke::new(1.0, c.accent_border)
        } else {
            Stroke::NONE
        },
        egui::StrokeKind::Inside,
    );
    ui.painter().text(
        rect.center(),
        egui::Align2::CENTER_CENTER,
        label,
        font,
        if selected { c.ink } else { c.muted },
    );
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response
}

fn ledger_icon_only_button(
    ui: &mut Ui,
    icon: Icon,
    tooltip: &str,
    c: &LedgerColors,
) -> egui::Response {
    let (rect, response) = ui.allocate_exact_size(egui::vec2(28.0, 28.0), Sense::click());
    ui.painter().rect(
        rect,
        egui::CornerRadius::same(7),
        if response.hovered() {
            c.button_hover
        } else {
            Color32::TRANSPARENT
        },
        if response.hovered() {
            Stroke::new(1.0, c.line2)
        } else {
            Stroke::NONE
        },
        egui::StrokeKind::Inside,
    );
    vn_ui::icons::draw(
        ui.painter(),
        egui::Rect::from_center_size(rect.center(), egui::vec2(14.0, 14.0)),
        c.muted,
        icon,
    );
    response.on_hover_text(tooltip)
}

fn ledger_follow_switch(ui: &mut Ui, checked: bool, c: &LedgerColors) -> egui::Response {
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(egui::vec2(width, 38.0), Sense::click());
    if response.hovered() {
        ui.painter().rect(
            rect,
            egui::CornerRadius::same(9),
            c.hover,
            Stroke::new(1.0, c.line2),
            egui::StrokeKind::Inside,
        );
    }
    let track = egui::Rect::from_min_size(
        egui::pos2(rect.min.x + 4.0, rect.center().y - 9.0),
        egui::vec2(32.0, 18.0),
    );
    ui.painter().rect(
        track,
        egui::CornerRadius::same(255),
        if checked {
            Color32::from_rgba_unmultiplied(98, 198, 245, 45)
        } else {
            Color32::from_rgb(0x0a, 0x16, 0x24)
        },
        Stroke::new(1.0, if checked { c.accent_border } else { c.line2 }),
        egui::StrokeKind::Inside,
    );
    let thumb_x = track.min.x + 2.0 + if checked { 14.0 } else { 0.0 };
    ui.painter().circle_filled(
        egui::pos2(thumb_x + 6.0, track.center().y),
        6.0,
        if checked {
            c.accent
        } else {
            Color32::from_rgb(0x7f, 0x96, 0xad)
        },
    );
    ui.painter().text(
        egui::pos2(track.max.x + 9.0, rect.center().y - 7.0),
        egui::Align2::LEFT_CENTER,
        if checked {
            "Following newest"
        } else {
            "Pinned view"
        },
        crate::typography::sans(12.5, 600),
        c.ink2,
    );
    if width > 190.0 {
        ui.painter().text(
            egui::pos2(track.max.x + 9.0, rect.center().y + 9.0),
            egui::Align2::LEFT_CENTER,
            if checked {
                "Newest in this workspace"
            } else {
                "Selection stays put"
            },
            crate::typography::sans(12.0, 400),
            c.faint,
        );
    }
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response
}

fn ledger_scope_glyph(ui: &mut Ui, violet: bool, c: &LedgerColors) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(30.0, 30.0), Sense::hover());
    let (fill, stroke, colour) = if violet {
        (
            Color32::from_rgba_unmultiplied(190, 169, 255, 20),
            Color32::from_rgba_unmultiplied(190, 169, 255, 51),
            c.violet,
        )
    } else {
        (
            Color32::from_rgba_unmultiplied(98, 198, 245, 20),
            Color32::from_rgba_unmultiplied(98, 198, 245, 51),
            c.accent,
        )
    };
    ui.painter().rect(
        rect,
        egui::CornerRadius::same(8),
        fill,
        Stroke::new(1.0, stroke),
        egui::StrokeKind::Inside,
    );
    let glyph = rect.shrink(7.5);
    if violet {
        // The mockup's message bubble; vn-ui has no Message icon.
        let bubble = egui::Rect::from_min_size(
            egui::pos2(glyph.min.x + 0.8, glyph.min.y + 2.0),
            egui::vec2(glyph.width() - 1.6, glyph.height() - 4.0),
        );
        ui.painter().rect_stroke(
            bubble,
            egui::CornerRadius::same(1),
            Stroke::new(1.35, colour),
            egui::StrokeKind::Inside,
        );
        ui.painter().line_segment(
            [
                egui::pos2(bubble.min.x + 3.0, bubble.min.y + 4.0),
                egui::pos2(bubble.max.x - 3.0, bubble.min.y + 4.0),
            ],
            Stroke::new(1.35, colour),
        );
        ui.painter().line_segment(
            [
                egui::pos2(bubble.min.x + 3.0, bubble.min.y + 7.0),
                egui::pos2(bubble.max.x - 5.0, bubble.min.y + 7.0),
            ],
            Stroke::new(1.35, colour),
        );
    } else {
        vn_ui::icons::draw(ui.painter(), glyph, colour, Icon::Folder);
    }
}

fn ledger_scope_chevron(ui: &mut Ui, c: &LedgerColors) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(16.0, 16.0), Sense::hover());
    let centre = rect.center();
    let stroke = Stroke::new(1.35, c.faint);
    ui.painter().line_segment(
        [
            egui::pos2(centre.x - 3.5, centre.y - 2.0),
            egui::pos2(centre.x, centre.y + 1.5),
        ],
        stroke,
    );
    ui.painter().line_segment(
        [
            egui::pos2(centre.x, centre.y + 1.5),
            egui::pos2(centre.x + 3.5, centre.y - 2.0),
        ],
        stroke,
    );
}

fn ledger_picker_ws_row(
    ui: &mut Ui,
    workspace: &LedgerWorkspaceInfo,
    selected_path: &str,
    c: &LedgerColors,
) -> egui::Response {
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(egui::vec2(width, 48.0), Sense::click());
    let selected = workspace.path == selected_path;
    if selected {
        ui.painter().rect(
            rect,
            egui::CornerRadius::same(8),
            c.accent_bg,
            Stroke::new(1.0, c.accent_border),
            egui::StrokeKind::Inside,
        );
    } else if response.hovered() {
        ui.painter()
            .rect_filled(rect, egui::CornerRadius::same(8), c.hover);
    }
    let glyph = egui::Rect::from_min_size(
        egui::pos2(rect.min.x + 7.0, rect.center().y - 14.0),
        egui::vec2(28.0, 28.0),
    );
    ui.painter().rect(
        glyph,
        egui::CornerRadius::same(7),
        if selected { c.accent_bg } else { c.well },
        Stroke::new(1.0, if selected { c.accent_border } else { c.line }),
        egui::StrokeKind::Inside,
    );
    vn_ui::icons::draw(
        ui.painter(),
        glyph.shrink(7.0),
        if selected { c.accent } else { c.faint },
        Icon::Folder,
    );
    let text_x = rect.min.x + 44.0;
    ui.painter().text(
        egui::pos2(text_x, rect.center().y - 9.0),
        egui::Align2::LEFT_CENTER,
        ledger_clip(&workspace.name, 28),
        crate::typography::sans(12.5, 600),
        if selected { c.ink } else { c.ink2 },
    );
    ui.painter().text(
        egui::pos2(text_x, rect.center().y + 9.0),
        egui::Align2::LEFT_CENTER,
        ledger_clip(&workspace.path, 30),
        crate::typography::sans(12.0, 400),
        c.faint,
    );
    let count = workspace.session_indices.len();
    let pill = egui::Rect::from_min_size(
        egui::pos2(rect.max.x - 26.0, rect.center().y - 9.5),
        egui::vec2(19.0, 19.0),
    );
    ui.painter().rect(
        pill,
        egui::CornerRadius::same(5),
        c.well,
        Stroke::new(1.0, c.line),
        egui::StrokeKind::Inside,
    );
    ui.painter().text(
        pill.center(),
        egui::Align2::CENTER_CENTER,
        count.to_string(),
        crate::typography::sans(12.0, 600),
        c.muted,
    );
    if workspace.has_live {
        ui.painter()
            .circle_filled(egui::pos2(pill.min.x - 7.0, pill.center().y), 3.0, c.live);
    }
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response
}

fn ledger_picker_session_row(
    ui: &mut Ui,
    session: &LedgerSessionRow,
    current_id: Option<&str>,
    c: &LedgerColors,
) -> egui::Response {
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(egui::vec2(width, 58.0), Sense::click());
    let current = current_id == Some(session.id.as_str());
    if current {
        ui.painter().rect(
            rect,
            egui::CornerRadius::same(9),
            Color32::from_rgba_unmultiplied(98, 198, 245, 19),
            Stroke::new(1.0, c.accent_border),
            egui::StrokeKind::Inside,
        );
    } else if response.hovered() {
        ui.painter()
            .rect_filled(rect, egui::CornerRadius::same(9), c.hover);
    }
    let dot = egui::pos2(rect.min.x + 14.0, rect.min.y + 17.0);
    ui.painter()
        .circle_filled(dot, 4.0, if session.running { c.live } else { c.muted });
    let text_x = rect.min.x + 27.0;
    let text_right = rect.max.x - 70.0;
    let state = if session.running { "Live" } else { "Done" };
    let state_colour = if session.running { c.live } else { c.muted };
    let pill_w = 46.0;
    let pill = egui::Rect::from_min_size(
        egui::pos2(text_right - pill_w, rect.min.y + 7.0),
        egui::vec2(pill_w, 19.0),
    );
    let title_width = (pill.min.x - 8.0 - text_x).max(80.0);
    let title = ledger_clip(&session.title, ((title_width / 6.4) as usize).clamp(14, 60));
    ui.painter().text(
        egui::pos2(text_x, rect.min.y + 16.0),
        egui::Align2::LEFT_CENTER,
        title,
        crate::typography::sans(12.5, 600),
        if current { c.ink } else { c.ink2 },
    );
    ui.painter().rect(
        pill,
        egui::CornerRadius::same(255),
        if session.running { c.live_bg } else { c.well },
        Stroke::new(
            1.0,
            if session.running {
                c.live_border
            } else {
                c.line2
            },
        ),
        egui::StrokeKind::Inside,
    );
    ui.painter().text(
        pill.center(),
        egui::Align2::CENTER_CENTER,
        state,
        crate::typography::sans(12.0, 600),
        state_colour,
    );
    let meta = format!(
        "{} · {} subagent{}",
        ledger_short_id(&session.id),
        session.agents,
        if session.agents == 1 { "" } else { "s" }
    );
    ui.painter().text(
        egui::pos2(text_x, rect.min.y + 38.0),
        egui::Align2::LEFT_CENTER,
        ledger_clip(&meta, 52),
        crate::typography::sans(12.0, 400),
        c.faint,
    );
    ui.painter().text(
        egui::pos2(rect.max.x - 10.0, rect.min.y + 16.0),
        egui::Align2::RIGHT_CENTER,
        &session.updated_label,
        crate::typography::sans(12.0, 400),
        c.faint,
    );
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response
}

fn ledger_vn_palette(c: &LedgerColors) -> Palette {
    let mut palette = Palette::dark(vn_ui::theme::Accent::AZURE);
    palette.bg = c.bg;
    palette.surface = c.panel;
    palette.surface_2 = c.well;
    palette.surface_3 = c.raised;
    palette.border = c.line;
    palette.border_2 = c.line2;
    palette.text = c.ink;
    palette.text_2 = c.ink2;
    palette.text_3 = c.muted;
    palette.text_4 = c.faint;
    palette.accent = c.accent;
    palette.accent_2 = c.accent;
    palette.accent_fg = c.bg;
    palette.accent_bg = c.accent_bg;
    palette.accent_border = c.accent_border;
    palette.ok = c.live;
    palette.ok_bg = c.live_bg;
    palette.ok_border = c.live_border;
    palette.warn = c.warn;
    palette.warn_bg = c.raised;
    palette.warn_border = c.line2;
    palette.danger = Color32::from_rgb(0xf0, 0x8f, 0x86);
    palette.tool = c.violet;
    palette.tool_bg = Color32::from_rgba_unmultiplied(190, 169, 255, 24);
    palette.tool_border = Color32::from_rgba_unmultiplied(190, 169, 255, 66);
    palette.scroll = c.line2;
    palette.scroll_hover = c.line3;
    palette
}

fn ledger_panel_toggle(
    ui: &mut Ui,
    pointing_left: bool,
    pressed: bool,
    tooltip: &str,
    c: &LedgerColors,
) -> egui::Response {
    let (rect, response) = ui.allocate_exact_size(egui::vec2(28.0, 28.0), Sense::click());
    ui.painter().rect(
        rect,
        egui::CornerRadius::same(7),
        if pressed {
            c.accent_bg
        } else if response.hovered() {
            c.button_hover
        } else {
            c.button
        },
        Stroke::new(1.0, if pressed { c.accent_border } else { c.line2 }),
        egui::StrokeKind::Inside,
    );
    let icon = if pointing_left {
        Icon::ChevronLeft
    } else {
        Icon::ChevronRight
    };
    for dx in [-3.0_f32, 3.0_f32] {
        vn_ui::icons::draw(
            ui.painter(),
            egui::Rect::from_center_size(
                egui::pos2(rect.center().x + dx, rect.center().y),
                egui::vec2(12.0, 12.0),
            ),
            if pressed { c.accent } else { c.muted },
            icon,
        );
    }
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response.on_hover_text(tooltip)
}

fn ledger_turn_toggle(ui: &mut Ui, expanded: bool, c: &LedgerColors) -> egui::Response {
    let (rect, response) = ui.allocate_exact_size(egui::vec2(64.0, 24.0), Sense::click());
    if response.hovered() {
        ui.painter().rect(
            rect,
            egui::CornerRadius::same(6),
            c.hover,
            Stroke::new(1.0, c.line2),
            egui::StrokeKind::Inside,
        );
    }
    let cx = rect.min.x + 12.0;
    let cy = rect.center().y;
    let points = if expanded {
        vec![
            (egui::pos2(cx - 4.0, cy + 2.0), egui::pos2(cx, cy - 2.0)),
            (egui::pos2(cx, cy - 2.0), egui::pos2(cx + 4.0, cy + 2.0)),
        ]
    } else {
        vec![
            (egui::pos2(cx - 4.0, cy - 2.0), egui::pos2(cx, cy + 2.0)),
            (egui::pos2(cx, cy + 2.0), egui::pos2(cx + 4.0, cy - 2.0)),
        ]
    };
    for (a, b) in points {
        ui.painter().line_segment([a, b], Stroke::new(1.5, c.muted));
    }
    ui.painter().text(
        egui::pos2(rect.min.x + 22.0, cy),
        egui::Align2::LEFT_CENTER,
        "Turns",
        crate::typography::sans(12.0, 600),
        c.muted,
    );
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response.on_hover_text(if expanded {
        "Collapse turns"
    } else {
        "Expand turns"
    })
}

fn ledger_turn_row(
    ui: &mut Ui,
    turn: u64,
    summary: &TurnSummary,
    selected: bool,
    c: &LedgerColors,
) -> egui::Response {
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(egui::vec2(width, 30.0), Sense::click());
    if selected {
        ui.painter().rect(
            rect,
            egui::CornerRadius::same(7),
            Color32::from_rgba_unmultiplied(98, 198, 245, 24),
            Stroke::new(1.0, c.accent_border),
            egui::StrokeKind::Inside,
        );
    } else if response.hovered() {
        ui.painter()
            .rect_filled(rect, egui::CornerRadius::same(7), c.hover);
    }
    let text_colour = if selected { c.ink } else { c.ink2 };
    ui.painter().text(
        egui::pos2(rect.min.x + 8.0, rect.center().y),
        egui::Align2::LEFT_CENTER,
        format!("Turn {turn}"),
        crate::typography::sans(12.5, 600),
        text_colour,
    );
    let mut metrics = turn_metrics(summary);
    if summary.active {
        if !metrics.is_empty() {
            metrics.push_str(" · ");
        }
        metrics.push_str("in progress");
    }
    ui.painter().text(
        egui::pos2(rect.max.x - 8.0, rect.center().y),
        egui::Align2::RIGHT_CENTER,
        ledger_clip(&metrics, 84),
        crate::typography::sans(12.0, 400),
        if selected { c.muted } else { c.faint },
    );
    if summary.active {
        let dot = egui::pos2(rect.min.x + 68.0, rect.center().y);
        ui.painter().circle_filled(dot, 3.0, c.live);
        ui.painter().text(
            egui::pos2(dot.x + 9.0, rect.center().y),
            egui::Align2::LEFT_CENTER,
            "live",
            crate::typography::sans(12.0, 600),
            c.live,
        );
    }
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response
}

/// The mockup's filter well is 32 points tall: a 26-point button row with two
/// points of padding and a one-point inside border. A plain Frame here would
/// inherit the full 54-point toolbar height, so the well and its buttons are
/// laid out at their measured size explicitly.
fn ledger_filter_set(ui: &mut Ui, filter: &mut CommsFilter, c: &LedgerColors) {
    let font = crate::typography::sans(12.0, 550);
    let button_widths: Vec<f32> = CommsFilter::ALL
        .iter()
        .map(|option| {
            ui.painter()
                .layout_no_wrap(option.label().to_owned(), font.clone(), c.muted)
                .size()
                .x
                + 18.0
        })
        .collect();
    let width = 4.0
        + button_widths.iter().sum::<f32>()
        + 2.0 * CommsFilter::ALL.len().saturating_sub(1) as f32;
    let (rect, _) = ui.allocate_exact_size(egui::vec2(width, 32.0), Sense::hover());
    ui.painter().rect(
        rect,
        egui::CornerRadius::same(8),
        c.well,
        Stroke::new(1.0, c.line),
        egui::StrokeKind::Inside,
    );
    let mut set = ui.new_child(
        egui::UiBuilder::new()
            .max_rect(rect.shrink(2.0))
            .layout(egui::Layout::left_to_right(egui::Align::Center)),
    );
    set.spacing_mut().item_spacing.x = 2.0;
    for option in CommsFilter::ALL {
        if ledger_text_button(&mut set, option.label(), *filter == option, c).clicked() {
            *filter = option;
        }
    }
}

/// A 238x32 search well with the mockup's 14-point icon and 26-point input
/// line. The well's outside size is fixed instead of taking the toolbar's
/// available height.
fn ledger_transcript_search(ui: &mut Ui, query: &mut String, c: &LedgerColors) {
    let painter = ui.painter().clone();
    let (rect, _) = ui.allocate_exact_size(egui::vec2(238.0, 32.0), Sense::hover());
    painter.rect(
        rect,
        egui::CornerRadius::same(8),
        c.well,
        Stroke::new(1.0, c.line),
        egui::StrokeKind::Inside,
    );
    let focused = {
        let mut field = ui.new_child(
            egui::UiBuilder::new()
                .max_rect(rect.shrink2(egui::vec2(9.0, 3.0)))
                .layout(egui::Layout::left_to_right(egui::Align::Center)),
        );
        field.set_clip_rect(rect);
        field.spacing_mut().item_spacing.x = 7.0;
        let (icon, _) = field.allocate_exact_size(egui::vec2(14.0, 14.0), Sense::hover());
        vn_ui::icons::draw(field.painter(), icon, c.faint, Icon::Search);
        field
            .add(
                TextEdit::singleline(query)
                    .frame(egui::Frame::NONE)
                    .font(crate::typography::sans(12.5, 400))
                    .hint_text("Search this session")
                    .align(egui::Align2::LEFT_CENTER)
                    .desired_width(f32::INFINITY),
            )
            .has_focus()
    };
    if focused {
        painter.rect_stroke(
            rect,
            egui::CornerRadius::same(8),
            Stroke::new(1.0, c.accent_border),
            egui::StrokeKind::Inside,
        );
    }
}

/// A 28-point toggle between search and the pane control. On: every frame
/// pins the transcript to its last row, including newly streamed content.
/// Off: the same scroll area is left entirely to the reader.
fn ledger_tail_toggle(ui: &mut Ui, following: bool, c: &LedgerColors) -> egui::Response {
    let (rect, response) = ui.allocate_exact_size(egui::vec2(28.0, 28.0), Sense::click());
    let fill = if following {
        c.accent_bg
    } else if response.hovered() {
        c.button_hover
    } else {
        c.button
    };
    ui.painter().rect(
        rect,
        egui::CornerRadius::same(7),
        fill,
        Stroke::new(1.0, if following { c.accent_border } else { c.line2 }),
        egui::StrokeKind::Inside,
    );
    let colour = if following { c.accent } else { c.muted };
    let centre = rect.center();
    let stroke = Stroke::new(1.5, colour);
    ui.painter().line_segment(
        [
            egui::pos2(centre.x, centre.y - 7.0),
            egui::pos2(centre.x, centre.y + 2.0),
        ],
        stroke,
    );
    ui.painter().line_segment(
        [
            egui::pos2(centre.x - 4.0, centre.y - 2.0),
            egui::pos2(centre.x, centre.y + 2.0),
        ],
        stroke,
    );
    ui.painter().line_segment(
        [
            egui::pos2(centre.x, centre.y + 2.0),
            egui::pos2(centre.x + 4.0, centre.y - 2.0),
        ],
        stroke,
    );
    ui.painter().line_segment(
        [
            egui::pos2(centre.x - 5.0, centre.y + 7.0),
            egui::pos2(centre.x + 5.0, centre.y + 7.0),
        ],
        Stroke::new(1.2, colour),
    );
    response.widget_info(|| {
        egui::WidgetInfo::selected(egui::Role::Button, true, following, "Follow latest")
    });
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    response.on_hover_text(if following {
        "Following the latest message — click to stop following"
    } else {
        "Follow latest — always show the newest message"
    })
}

// The pane owns its drawing inputs explicitly so no state cache is global.
#[allow(clippy::too_many_arguments)]
fn ledger_transcript_pane(
    parent: &mut Ui,
    rect: egui::Rect,
    state: &mut CommsUiState,
    entries: &[CommsEntry],
    stream_entries: &[CommsEntry],
    live_active: bool,
    pending_switch: bool,
    markdown_cache: &mut MarkdownCache,
    previews: &mut PreviewCache,
    preview_worker: &PreviewWorker,
    session_key: &str,
    c: &LedgerColors,
) {
    let painter = parent.painter().clone();
    painter.rect(
        rect,
        egui::CornerRadius::same(14),
        c.panel,
        Stroke::new(1.0, c.line2),
        egui::StrokeKind::Inside,
    );
    let inner = rect.shrink(1.0);
    let clip = inner.intersect(parent.clip_rect());
    let toolbar = egui::Rect::from_min_size(inner.min, egui::vec2(inner.width(), 54.0));
    let mut bar = parent.new_child(
        egui::UiBuilder::new()
            .max_rect(toolbar.shrink2(egui::vec2(13.0, 0.0)))
            .layout(egui::Layout::left_to_right(egui::Align::Center)),
    );
    bar.set_clip_rect(clip);
    bar.spacing_mut().item_spacing.x = 10.0;
    ledger_filter_set(&mut bar, &mut state.filter, c);
    bar.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
        ui.spacing_mut().item_spacing.x = 10.0;
        let expanded = state.panel_mode == LedgerPanelMode::Transcript;
        if ledger_panel_toggle(
            ui,
            expanded,
            expanded,
            if expanded {
                "Restore split view"
            } else {
                "Expand transcript to full width"
            },
            c,
        )
        .clicked()
        {
            state.panel_mode = if expanded {
                LedgerPanelMode::Split
            } else {
                LedgerPanelMode::Transcript
            };
        }
        let tail_active = state.tail_follow;
        if ledger_tail_toggle(ui, tail_active, c).clicked() {
            state.tail_follow = !tail_active;
        }
        ledger_transcript_search(ui, &mut state.search, c);
    });
    painter.line_segment(
        [
            egui::pos2(inner.min.x, toolbar.max.y - 0.5),
            egui::pos2(inner.max.x, toolbar.max.y - 0.5),
        ],
        Stroke::new(1.0, c.line),
    );

    let tail_follow = state.tail_follow;
    let summaries = summarize_turns(entries, stream_entries, live_active);
    let turn_count = summaries.len();
    let active_turn = state
        .selected_turn
        .filter(|turn| summaries.contains_key(turn))
        .or_else(|| summaries.keys().next_back().copied());
    let query = state.search.trim().to_lowercase();
    let rows_total = turn_count * 30 + turn_count.saturating_sub(1) * 3;
    let list_height = rows_total.min(107) as f32;
    let shelf_h = if turn_count == 0 {
        0.0
    } else if state.turns_collapsed {
        43.0
    } else {
        10.0 + 24.0 + 6.0 + list_height + 9.0
    };
    if shelf_h > 0.0 {
        let shelf = egui::Rect::from_min_size(
            egui::pos2(inner.min.x, toolbar.max.y),
            egui::vec2(inner.width(), shelf_h),
        );
        painter.rect_filled(shelf, 0.0, Color32::from_rgba_unmultiplied(6, 15, 26, 78));
        painter.line_segment(
            [
                egui::pos2(inner.min.x, shelf.max.y - 0.5),
                egui::pos2(inner.max.x, shelf.max.y - 0.5),
            ],
            Stroke::new(1.0, c.line),
        );
        let mut header = parent.new_child(
            egui::UiBuilder::new()
                .max_rect(egui::Rect::from_min_size(
                    egui::pos2(inner.min.x + 13.0, shelf.min.y + 10.0),
                    egui::vec2(inner.width() - 26.0, 24.0),
                ))
                .layout(egui::Layout::left_to_right(egui::Align::Center)),
        );
        header.set_clip_rect(clip);
        header.spacing_mut().item_spacing.x = 0.0;
        if ledger_turn_toggle(&mut header, !state.turns_collapsed, c).clicked() {
            state.turns_collapsed = !state.turns_collapsed;
        }
        let mut summary_text = if !query.is_empty() {
            let matches = entries
                .iter()
                .chain(stream_entries.iter())
                .filter(|entry| {
                    entry.is_row()
                        && state.filter.accepts(entry)
                        && entry_matches_query(entry, &query)
                })
                .count();
            let turns_with_matches = summaries
                .keys()
                .filter(|turn| {
                    entries.iter().chain(stream_entries.iter()).any(|entry| {
                        entry.turn == Some(**turn)
                            && entry.is_row()
                            && state.filter.accepts(entry)
                            && entry_matches_query(entry, &query)
                    })
                })
                .count();
            format!(
                "{matches} {} across {turns_with_matches} {}",
                if matches == 1 { "match" } else { "matches" },
                if turns_with_matches == 1 {
                    "turn"
                } else {
                    "turns"
                }
            )
        } else if state.turns_collapsed {
            match active_turn.and_then(|turn| summaries.get(&turn).map(|summary| (turn, summary))) {
                Some((turn, summary)) => {
                    let mut metrics = turn_metrics(summary);
                    if summary.active {
                        if !metrics.is_empty() {
                            metrics.push_str(" · ");
                        }
                        metrics.push_str("in progress");
                    }
                    format!("Turn {turn} · {metrics}")
                }
                None => "No turns yet".to_string(),
            }
        } else {
            format!(
                "{turn_count} {} · newest at the bottom",
                if turn_count == 1 { "turn" } else { "turns" }
            )
        };
        summary_text = ledger_clip(&summary_text, 80);
        header.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            ui.label(ledger_text(&summary_text, 12.0, 400, c.faint));
        });
        if !state.turns_collapsed {
            let list_rect = egui::Rect::from_min_size(
                egui::pos2(inner.min.x + 13.0, shelf.min.y + 40.0),
                egui::vec2(inner.width() - 26.0, list_height),
            );
            let mut list = parent.new_child(
                egui::UiBuilder::new()
                    .max_rect(list_rect)
                    .layout(egui::Layout::top_down(egui::Align::Min)),
            );
            list.set_clip_rect(clip);
            list.spacing_mut().item_spacing.y = 3.0;
            ScrollArea::vertical()
                .id_salt("vn-code-ledger-turn-list")
                .auto_shrink([false, false])
                .show(&mut list, |ui| {
                    ui.set_width(ui.available_width());
                    for (turn, summary) in &summaries {
                        let selected = query.is_empty() && Some(*turn) == active_turn;
                        if ledger_turn_row(ui, *turn, summary, selected, c).clicked() {
                            state.selected_turn = Some(*turn);
                            state.search.clear();
                            state.filter = CommsFilter::All;
                        }
                    }
                });
        }
    }

    let scroll_rect =
        egui::Rect::from_min_max(egui::pos2(inner.min.x, toolbar.max.y + shelf_h), inner.max);
    let mut scroll_ui = parent.new_child(
        egui::UiBuilder::new()
            .max_rect(scroll_rect)
            .layout(egui::Layout::top_down(egui::Align::Min)),
    );
    scroll_ui.set_clip_rect(clip.intersect(scroll_rect));
    scroll_ui.spacing_mut().item_spacing = egui::vec2(0.0, 0.0);
    let palette = ledger_vn_palette(c);
    let source = TranscriptSource {
        workspace: "—",
        conversation: session_key,
    };
    let mut visible: Vec<(usize, &CommsEntry, bool)> = Vec::new();
    for entry in entries.iter() {
        if !entry.is_row()
            || !state.filter.accepts(entry)
            || (!query.is_empty() && !entry_matches_query(entry, &query))
            || (query.is_empty()
                && active_turn.is_some()
                && entry.turn.is_some()
                && entry.turn != active_turn)
        {
            continue;
        }
        visible.push((visible.len(), entry, false));
    }
    for entry in stream_entries {
        if !entry.is_row()
            || !state.filter.accepts(entry)
            || (!query.is_empty() && !entry_matches_query(entry, &query))
            || (query.is_empty()
                && active_turn.is_some()
                && entry.turn.is_some()
                && entry.turn != active_turn)
        {
            continue;
        }
        let index = visible.len();
        visible.push((index, entry, true));
    }
    let has_visible_rows = !visible.is_empty();
    ScrollArea::vertical()
        .id_salt(("vn-code-ledger-transcript", session_key))
        .auto_shrink([false, false])
        .show(&mut scroll_ui, |ui| {
            egui::Frame::new()
                .inner_margin(Margin {
                    left: 16,
                    right: 16,
                    top: 14,
                    bottom: 26,
                })
                .show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    ui.spacing_mut().item_spacing.y = 7.0;
                    if visible.is_empty() {
                        ui.add_space(38.0);
                        ui.vertical_centered(|ui| {
                            ui.label(ledger_bold(
                                if pending_switch {
                                    "Switching conversation…"
                                } else if !query.is_empty() {
                                    "No matching entries"
                                } else if state.filter == CommsFilter::Issues {
                                    "No issues in this turn"
                                } else {
                                    "Nothing to show yet"
                                },
                                13.0,
                                600,
                                c.ink2,
                            ));
                            ui.add_space(4.0);
                            ui.label(
                                ledger_text(
                                    if pending_switch {
                                        "Waiting for the first snapshot from the selected session."
                                    } else if !query.is_empty() {
                                        "Try a shorter query or clear the filter."
                                    } else {
                                        "The selected session has not produced this kind of activity yet."
                                    },
                                    12.5,
                                    400,
                                    c.muted,
                                )
                                .line_height(Some(18.75)),
                            );
                        });
                    }
                    let mut row_ctx = RowContext {
                        palette: &palette,
                        source: &source,
                        markdown_cache,
                        previews,
                        preview_worker,
                    };
                    let mut last_turn = None;
                    for (index, entry, streaming) in visible {
                        if !query.is_empty() && entry.turn.is_some() && entry.turn != last_turn {
                            last_turn = entry.turn;
                            ui.add_space(4.0);
                            ui.label(
                                ledger_text(
                                    &format!("Turn {}", entry.turn.unwrap_or(0)),
                                    12.0,
                                    600,
                                    c.muted,
                                ),
                            );
                            ui.add_space(2.0);
                        }
                        show_comms_entry(ui, index, entry, streaming, &mut row_ctx);
                    }
                    if tail_follow && has_visible_rows {
                        ui.scroll_to_cursor(Some(egui::Align::BOTTOM));
                    }
                });
        });
}

fn ledger_agent_root_row(
    ui: &mut Ui,
    session_title: &str,
    live: bool,
    state_label: &str,
    c: &LedgerColors,
) {
    let width = ui.available_width();
    let (rect, _) = ui.allocate_exact_size(egui::vec2(width, 48.0), Sense::hover());
    let glyph = egui::Rect::from_min_size(
        egui::pos2(rect.min.x + 8.0, rect.center().y - 14.0),
        egui::vec2(28.0, 28.0),
    );
    ui.painter().rect(
        glyph,
        egui::CornerRadius::same(8),
        c.accent_bg,
        Stroke::new(1.0, c.accent_border),
        egui::StrokeKind::Inside,
    );
    vn_ui::icons::draw(ui.painter(), glyph.shrink(7.0), c.accent, Icon::Spark);
    ui.painter().text(
        egui::pos2(rect.min.x + 46.0, rect.center().y - 8.0),
        egui::Align2::LEFT_CENTER,
        "lead",
        crate::typography::sans(12.5, 650),
        c.ink,
    );
    let root_label_font = crate::typography::sans(12.0, 400);
    let root_label = ledger_fit(
        ui.painter(),
        &format!("{session_title} · root agent"),
        &root_label_font,
        (rect.width() - 46.0 - 64.0).max(80.0),
    );
    ui.painter().text(
        egui::pos2(rect.min.x + 46.0, rect.center().y + 9.0),
        egui::Align2::LEFT_CENTER,
        root_label,
        root_label_font,
        c.muted,
    );
    let colour = if live { c.live } else { c.muted };
    let state_font = crate::typography::sans(12.0, 400);
    let state_width = ui
        .painter()
        .layout_no_wrap(state_label.to_string(), state_font.clone(), colour)
        .size()
        .x;
    ui.painter().circle_filled(
        egui::pos2(rect.max.x - 8.0 - state_width - 7.0, rect.center().y),
        3.0,
        colour,
    );
    ui.painter().text(
        egui::pos2(rect.max.x - 8.0, rect.center().y),
        egui::Align2::RIGHT_CENTER,
        state_label,
        state_font,
        colour,
    );
}

fn ledger_agent_block(
    ui: &mut Ui,
    agent: &LedgerAgentInfo,
    state: &mut CommsUiState,
    c: &LedgerColors,
) {
    let expanded = state.expanded_agents.contains(&agent.id);
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(egui::vec2(width, 50.0), Sense::click());
    if expanded {
        ui.painter().rect(
            rect,
            egui::CornerRadius::same(9),
            c.well,
            Stroke::new(1.0, c.line2),
            egui::StrokeKind::Inside,
        );
    } else if response.hovered() {
        ui.painter()
            .rect_filled(rect, egui::CornerRadius::same(9), c.hover);
    }
    let cx = rect.min.x + 12.0;
    let cy = rect.center().y;
    let stroke = Stroke::new(1.4, c.faint);
    if expanded {
        ui.painter().line_segment(
            [
                egui::pos2(cx - 3.0, cy - 2.0),
                egui::pos2(cx + 1.0, cy + 2.0),
            ],
            stroke,
        );
        ui.painter().line_segment(
            [
                egui::pos2(cx + 1.0, cy + 2.0),
                egui::pos2(cx + 5.0, cy - 2.0),
            ],
            stroke,
        );
    } else {
        ui.painter()
            .line_segment([egui::pos2(cx, cy - 4.0), egui::pos2(cx + 4.0, cy)], stroke);
        ui.painter()
            .line_segment([egui::pos2(cx + 4.0, cy), egui::pos2(cx, cy + 4.0)], stroke);
    }
    let glyph = egui::Rect::from_min_size(
        egui::pos2(rect.min.x + 24.0, cy - 12.5),
        egui::vec2(25.0, 25.0),
    );
    let (glyph_fill, glyph_stroke, glyph_colour) = if agent.running {
        (c.raised, c.warn, c.warn)
    } else if agent.external {
        (c.well, c.line2, c.muted)
    } else {
        (c.live_bg, c.live_border, c.live)
    };
    ui.painter().rect(
        glyph,
        egui::CornerRadius::same(7),
        glyph_fill,
        Stroke::new(1.0, glyph_stroke),
        egui::StrokeKind::Inside,
    );
    vn_ui::icons::draw(ui.painter(), glyph.shrink(5.5), glyph_colour, Icon::Chip);
    let text_x = rect.min.x + 57.0;
    let side_w = 68.0;
    let title_available = (rect.width() - 57.0 - side_w - 12.0).max(80.0);
    let name_font = crate::typography::mono(12.0, 650);
    let name = ledger_fit(ui.painter(), &agent.name, &name_font, title_available);
    let name_width = ui
        .painter()
        .layout_no_wrap(name.clone(), name_font.clone(), c.ink)
        .size()
        .x;
    ui.painter().text(
        egui::pos2(text_x, cy - 9.0),
        egui::Align2::LEFT_CENTER,
        name,
        name_font,
        c.ink,
    );
    let mode_available = title_available - name_width - 6.0;
    if mode_available > 24.0 {
        let mode_font = crate::typography::sans(12.0, 400);
        let mode = ledger_fit(ui.painter(), &agent.mode, &mode_font, mode_available);
        ui.painter().text(
            egui::pos2(text_x + name_width + 6.0, cy - 9.0),
            egui::Align2::LEFT_CENTER,
            mode,
            mode_font,
            c.faint,
        );
    }
    let label_font = crate::typography::sans(12.0, 400);
    let label = ledger_fit(ui.painter(), &agent.label, &label_font, title_available);
    ui.painter().text(
        egui::pos2(text_x, cy + 9.0),
        egui::Align2::LEFT_CENTER,
        label,
        label_font,
        c.muted,
    );
    let status_colour = if agent.running {
        c.warn
    } else if agent.external {
        c.muted
    } else {
        c.live
    };
    ui.painter().circle_filled(
        egui::pos2(rect.max.x - side_w + 2.0, cy - 8.0),
        3.0,
        status_colour,
    );
    ui.painter().text(
        egui::pos2(rect.max.x - 8.0, cy - 8.0),
        egui::Align2::RIGHT_CENTER,
        &agent.status,
        crate::typography::sans(12.0, 600),
        status_colour,
    );
    ui.painter().text(
        egui::pos2(rect.max.x - 8.0, cy + 9.0),
        egui::Align2::RIGHT_CENTER,
        &agent.elapsed,
        crate::typography::sans(12.0, 400),
        c.faint,
    );
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    if response.clicked() {
        if expanded {
            state.expanded_agents.remove(&agent.id);
        } else {
            state.expanded_agents.insert(agent.id.clone());
        }
    }
    if !state.expanded_agents.contains(&agent.id) {
        return;
    }
    egui::Frame::new()
        .inner_margin(Margin {
            left: 47,
            right: 8,
            top: 8,
            bottom: 10,
        })
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            let section_label = if agent.running { "Now" } else { "Outcome" };
            let narrative = if agent.running {
                if agent.progress.is_empty() {
                    "Waiting for the first block…"
                } else {
                    agent.progress.as_str()
                }
            } else if agent.outcome.is_empty() {
                if agent.external {
                    "No local transcript was captured for this agent."
                } else {
                    "No final reply was recorded."
                }
            } else {
                agent.outcome.as_str()
            };
            ui.label(ledger_text(section_label, 12.0, 600, c.muted));
            ui.add_space(3.0);
            ui.add(
                Label::new(ledger_text(narrative, 12.5, 400, c.ink2).line_height(Some(19.375)))
                    .wrap()
                    .selectable(true),
            );
            ui.add_space(6.0);
            let facts = if agent.external {
                format!("Started {}", ledger_clock_hms(agent.created_at))
            } else {
                format!(
                    "{} → {}    {} tool call{}    {} repl{}",
                    ledger_clock_hms(agent.created_at),
                    ledger_clock_hms(agent.ended_at),
                    agent.tools,
                    if agent.tools == 1 { "" } else { "s" },
                    agent.replies,
                    if agent.replies == 1 { "y" } else { "ies" }
                )
            };
            ui.label(ledger_text(&facts, 12.0, 400, c.faint).line_height(Some(16.8)));
            if !agent.activity.is_empty() {
                ui.add_space(7.0);
                ui.horizontal(|ui| {
                    ui.label(ledger_text("Recent activity", 12.0, 600, c.muted));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.label(ledger_text(
                            &format!("{} events", agent.activity.len()),
                            12.0,
                            400,
                            c.faint,
                        ));
                    });
                });
                ui.add_space(3.0);
                for event in &agent.activity {
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = 8.0;
                        ui.add_sized(
                            [52.0, 16.0],
                            Label::new(ledger_mono_text(
                                &event
                                    .time_ms
                                    .map(ledger_clock_hms)
                                    .unwrap_or_else(|| "—".to_string()),
                                12.0,
                                400,
                                c.faint,
                            )),
                        );
                        let mut job = egui::text::LayoutJob::default();
                        job.wrap.max_width = ui.available_width().max(80.0);
                        job.append(
                            &event.kind,
                            0.0,
                            egui::TextFormat {
                                font_id: crate::typography::sans(12.0, 600),
                                color: c.muted,
                                line_height: Some(17.4),
                                ..Default::default()
                            },
                        );
                        job.append(
                            &format!("  {}", event.text),
                            0.0,
                            egui::TextFormat {
                                font_id: crate::typography::sans(12.0, 400),
                                color: c.ink2,
                                line_height: Some(17.4),
                                ..Default::default()
                            },
                        );
                        ui.add(Label::new(job).wrap());
                    });
                }
            }
            if !agent.prompt.is_empty() {
                ui.add_space(7.0);
                egui::CollapsingHeader::new(ledger_text("Task prompt", 12.0, 600, c.muted))
                    .id_salt(("vn-code-ledger-prompt", agent.id.as_str()))
                    .default_open(false)
                    .show(ui, |ui| {
                        ui.label(
                            ledger_text(&agent.prompt, 12.0, 400, c.muted).line_height(Some(18.6)),
                        );
                    });
            }
        });
}

fn ledger_agents_pane(
    parent: &mut Ui,
    rect: egui::Rect,
    state: &mut CommsUiState,
    agents: &[LedgerAgentInfo],
    session_title: &str,
    live: bool,
    c: &LedgerColors,
) {
    let painter = parent.painter().clone();
    painter.rect(
        rect,
        egui::CornerRadius::same(14),
        c.panel,
        Stroke::new(1.0, c.line2),
        egui::StrokeKind::Inside,
    );
    let inner = rect.shrink(1.0);
    let clip = inner.intersect(parent.clip_rect());
    let mut ui = parent.new_child(
        egui::UiBuilder::new()
            .max_rect(inner)
            .layout(egui::Layout::top_down(egui::Align::Min)),
    );
    ui.set_clip_rect(clip);
    ui.spacing_mut().item_spacing = egui::vec2(0.0, 0.0);
    let running = agents.iter().filter(|agent| agent.running).count();
    let finished = agents
        .iter()
        .filter(|agent| !agent.running && !agent.external)
        .count();
    let external = agents.iter().filter(|agent| agent.external).count();
    let subtitle = if agents.is_empty() {
        "Subagents created in this session".to_string()
    } else {
        let mut parts = Vec::new();
        if running > 0 {
            parts.push(format!("{running} working"));
        }
        if finished > 0 {
            parts.push(format!("{finished} finished"));
        }
        if external > 0 {
            parts.push(format!("{external} external"));
        }
        parts.join(" · ")
    };
    let header = egui::Frame::new()
        .inner_margin(Margin {
            left: 14,
            right: 12,
            top: 11,
            bottom: 9,
        })
        .show(&mut ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                ui.vertical(|ui| {
                    ui.spacing_mut().item_spacing.y = 0.0;
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = 7.0;
                        ui.label(ledger_bold("Agents", 14.0, 640, c.ink));
                        egui::Frame::new()
                            .fill(Color32::from_rgba_unmultiplied(190, 169, 255, 22))
                            .stroke(Stroke::new(
                                1.0,
                                Color32::from_rgba_unmultiplied(190, 169, 255, 64),
                            ))
                            .corner_radius(egui::CornerRadius::same(6))
                            .inner_margin(Margin::symmetric(6, 1))
                            .show(ui, |ui| {
                                ui.label(ledger_text(
                                    &agents.len().to_string(),
                                    12.0,
                                    650,
                                    Color32::from_rgb(0xd5, 0xc6, 0xff),
                                ));
                            });
                    });
                    ui.add_space(3.0);
                    ui.label(ledger_text(&subtitle, 12.0, 400, c.muted).line_height(Some(16.8)));
                });
                ui.with_layout(egui::Layout::right_to_left(egui::Align::TOP), |ui| {
                    let expanded = state.panel_mode == LedgerPanelMode::Agents;
                    if ledger_panel_toggle(
                        ui,
                        expanded,
                        expanded,
                        if expanded {
                            "Restore split view"
                        } else {
                            "Expand agents to full width"
                        },
                        c,
                    )
                    .clicked()
                    {
                        state.panel_mode = if expanded {
                            LedgerPanelMode::Split
                        } else {
                            LedgerPanelMode::Agents
                        };
                    }
                });
            });
            if !agents.is_empty() {
                ui.add_space(8.0);
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = 2.0;
                    if ledger_text_button(
                        ui,
                        &format!("All {}", agents.len()),
                        state.agent_filter == LedgerAgentFilter::All,
                        c,
                    )
                    .clicked()
                    {
                        state.agent_filter = LedgerAgentFilter::All;
                    }
                    if ledger_text_button(
                        ui,
                        &format!("Active {running}"),
                        state.agent_filter == LedgerAgentFilter::Active,
                        c,
                    )
                    .clicked()
                    {
                        state.agent_filter = LedgerAgentFilter::Active;
                    }
                    let any_open = agents
                        .iter()
                        .any(|agent| state.expanded_agents.contains(&agent.id));
                    if any_open {
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if ledger_text_button_weight(ui, "Collapse all", false, 600, c)
                                .clicked()
                            {
                                state.expanded_agents.clear();
                            }
                        });
                    }
                });
            }
        });
    painter.line_segment(
        [
            egui::pos2(inner.min.x, header.response.rect.max.y + 0.5),
            egui::pos2(inner.max.x, header.response.rect.max.y + 0.5),
        ],
        Stroke::new(1.0, c.line),
    );
    let filtered: Vec<&LedgerAgentInfo> = agents
        .iter()
        .filter(|agent| state.agent_filter == LedgerAgentFilter::All || agent.running)
        .collect();
    ScrollArea::vertical()
        .id_salt("vn-code-ledger-agents")
        .auto_shrink([false, false])
        .show(&mut ui, |ui| {
            egui::Frame::new()
                .inner_margin(Margin {
                    left: 10,
                    right: 10,
                    top: 9,
                    bottom: 16,
                })
                .show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    ui.spacing_mut().item_spacing.y = 0.0;
                    let root_state = if live {
                        "Live"
                    } else if session_title == "No session yet" {
                        "Offline"
                    } else if session_title == "Session log" {
                        "Log"
                    } else {
                        "Done"
                    };
                    ledger_agent_root_row(ui, session_title, live, root_state, c);
                    if agents.is_empty() {
                        ui.add_space(24.0);
                        ui.vertical_centered(|ui| {
                            ui.label(ledger_bold(
                                "No subagents here yet",
                                12.5,
                                600,
                                c.ink2,
                            ));
                            ui.add_space(5.0);
                            ui.label(
                                ledger_text(
                                    "When this session delegates work, each child agent appears here with what it did and when.",
                                    12.0,
                                    400,
                                    c.muted,
                                )
                                .line_height(Some(18.0)),
                            );
                        });
                        return;
                    }
                    if filtered.is_empty() {
                        ui.add_space(24.0);
                        ui.vertical_centered(|ui| {
                            ui.label(ledger_bold(
                                "No active subagents",
                                12.5,
                                600,
                                c.ink2,
                            ));
                            ui.add_space(5.0);
                            ui.label(
                                ledger_text(
                                    "All agents finished. Switch back to All to read their outcomes.",
                                    12.0,
                                    400,
                                    c.muted,
                                )
                                .line_height(Some(18.0)),
                            );
                        });
                        return;
                    }
                    let mut index = 0;
                    while index < filtered.len() {
                        let stamp = ledger_clock_hhmm(filtered[index].created_at);
                        let mut end = index + 1;
                        while end < filtered.len()
                            && ledger_clock_hhmm(filtered[end].created_at) == stamp
                        {
                            end += 1;
                        }
                        let wave = &filtered[index..end];
                        let working = wave.iter().filter(|agent| agent.running).count();
                        let done = wave.len().saturating_sub(working);
                        ui.add_space(7.0);
                        ui.horizontal(|ui| {
                            ui.label(
                                ledger_text(&format!("Started {stamp}"), 12.0, 600, c.muted),
                            );
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                let meta = match (working, done) {
                                    (0, done) => format!("{done} finished"),
                                    (working, 0) => format!("{working} working"),
                                    (working, done) => format!("{working} working · {done} finished"),
                                };
                                ui.label(ledger_text(&meta, 12.0, 500, c.faint));
                            });
                        });
                        for agent in wave {
                            ledger_agent_block(ui, agent, state, c);
                        }
                        index = end;
                    }
                    let expanded = agents.iter().any(|agent| state.expanded_agents.contains(&agent.id));
                    if !expanded {
                        ui.add_space(12.0);
                        ui.horizontal_wrapped(|ui| {
                            ui.spacing_mut().item_spacing.x = 6.0;
                            ui.label(ledger_text(
                                "Select an agent to see its outcome, timeline and task prompt.",
                                12.0,
                                400,
                                c.faint,
                            ));
                        });
                    }
                });
        });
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
        let agent_live = BTreeMap::new();
        let mut output = ctx.run_ui(input, |ui| {
            look::apply_controls(ui.ctx());
            let mut page = PageState {
                web,
                comms,
                live_comms: live,
                agent_live: &agent_live,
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
