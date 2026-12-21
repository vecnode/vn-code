//! The Comms transcript: the current web session's user, assistant, thinking and
//! tool activity, read from the web profile's append-only session log on a
//! worker thread. The live attach worker folds the same event shapes into the
//! same [`Entry`] values, so the log fallback and the live view cannot drift.
//!
//! The Rust DSH SDK's web attach adapter follows the running harness in real
//! time. The fallback reads the durable session log at
//! `<DSH_HOME>/sessions/--<project-key>--/<session-id>/session.vN.jsonl.zstd`.
//! Decompression and file I/O stay off the egui frame thread.

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};
use std::time::SystemTime;

use serde_json::Value;
use vn_platform::paths::Paths;

/// Keep the modal's transcript bounded; the latest blocks are the ones a live
/// monitor shows.
const ENTRY_LIMIT: usize = 600;

/// One row of the Comms transcript, in the order it happened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Entry {
    /// What the row means and the content it carries.
    pub(crate) kind: EntryKind,
    /// The durable id shown under the row: the user message id, the assistant
    /// message id (shared by its blocks), the tool call id, or an event id.
    pub(crate) id: String,
    /// The turn this row belongs to, when the session has recorded one.
    pub(crate) turn: Option<u64>,
    /// The step within the turn, when known.
    pub(crate) step: Option<u64>,
    /// The event wall-clock time in milliseconds, when the harness supplied it.
    pub(crate) time_ms: Option<u64>,
    /// Token accounting carried by an assistant message. A completed turn sums
    /// this over its rows; it is never shown on every block.
    pub(crate) usage: Option<Usage>,
}

/// The payload of a transcript row. Bookkeeping rows carry structure for the
/// turn header; they are never drawn as transcript content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum EntryKind {
    /// A durable human prompt (`source.kind == "user"`).
    User {
        text: String,
        attachments: Vec<Attachment>,
    },
    /// Visible assistant text. An attachment-only message has empty text.
    Assistant {
        text: String,
        attachments: Vec<Attachment>,
    },
    /// The model's reasoning, shown as a collapsible Think row.
    Thinking { text: String },
    /// One tool call, including its arguments and eventual result.
    Tool(ToolCall),
    /// A retry, compaction, command, approval or subagent notice.
    Notice(Notice),
    /// A human prompt seen in the agent inbox before its durable message.
    Queued {
        text: String,
        attachments: Vec<Attachment>,
    },
    /// Marks the first recorded event of a turn.
    TurnStart,
    /// Marks a terminal turn event and carries its outcome kind.
    TurnEnd { reason: String },
}

impl Entry {
    /// The durable id shown under the row.
    pub(crate) fn id(&self) -> &str {
        &self.id
    }

    /// Whether this row is drawn in the transcript (turn brackets are not).
    pub(crate) fn is_row(&self) -> bool {
        !matches!(self.kind, EntryKind::TurnStart | EntryKind::TurnEnd { .. })
    }

    /// Process rows that a completed turn may fold away while keeping replies.
    pub(crate) fn is_work_detail(&self) -> bool {
        matches!(
            self.kind,
            EntryKind::Thinking { .. } | EntryKind::Tool(_) | EntryKind::Notice(_)
        )
    }

    /// Whether this row should remain visible in the Issues filter.
    pub(crate) fn is_issue(&self) -> bool {
        match &self.kind {
            EntryKind::Tool(call) => call.state() == ToolState::Failed,
            EntryKind::Notice(notice) => notice.level != NoticeLevel::Info,
            _ => false,
        }
    }

    /// The kind name used by search and the copied transcript.
    pub(crate) fn kind_label(&self) -> &'static str {
        match self.kind {
            EntryKind::User { .. } => "user",
            EntryKind::Assistant { .. } => "assistant",
            EntryKind::Thinking { .. } => "thinking",
            EntryKind::Tool(_) => "tool",
            EntryKind::Notice(_) => "notice",
            EntryKind::Queued { .. } => "queued",
            EntryKind::TurnStart | EntryKind::TurnEnd { .. } => "turn",
        }
    }
}

/// Token accounting for one assistant message. The fields mirror DSH's usage
/// object; `total` is used when older logs omit it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct Usage {
    pub(crate) input_tokens: u64,
    pub(crate) output_tokens: u64,
    pub(crate) cache_read_tokens: u64,
    pub(crate) cache_write_tokens: u64,
    pub(crate) total_tokens: u64,
}

impl Usage {
    /// Total tokens reported by the provider, or the sum of its components.
    pub(crate) fn total(&self) -> u64 {
        if self.total_tokens > 0 {
            self.total_tokens
        } else {
            self.input_tokens
                + self.output_tokens
                + self.cache_read_tokens
                + self.cache_write_tokens
        }
    }

    /// The share of prompt accounting served from the provider cache.
    pub(crate) fn cache_hit_percent(&self) -> Option<u32> {
        let prompt = self.input_tokens + self.cache_read_tokens + self.cache_write_tokens;
        if prompt == 0 {
            None
        } else {
            Some(((self.cache_read_tokens.saturating_mul(100)) / prompt) as u32)
        }
    }

    /// Fold another assistant message's accounting into a turn total.
    pub(crate) fn add(&mut self, other: &Self) {
        self.input_tokens += other.input_tokens;
        self.output_tokens += other.output_tokens;
        self.cache_read_tokens += other.cache_read_tokens;
        self.cache_write_tokens += other.cache_write_tokens;
        self.total_tokens += other.total_tokens;
    }
}

/// A model-visible file or image reference attached to a message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Attachment {
    pub(crate) kind: AttachmentKind,
    /// `sha256:<hex>` for a local DSH attachment object, when the harness
    /// supplied an identity. The UI uses it only to resolve an optional preview.
    pub(crate) id: Option<String>,
    pub(crate) name: String,
    pub(crate) media_type: Option<String>,
    pub(crate) bytes: Option<u64>,
    pub(crate) width: Option<u64>,
    pub(crate) height: Option<u64>,
}

/// The two message-attachment shapes the transcript draws.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AttachmentKind {
    Image,
    File,
}

/// A read-only system or health row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Notice {
    pub(crate) level: NoticeLevel,
    pub(crate) title: String,
    pub(crate) detail: String,
}

/// How a notice should read: informational, a warning, or an error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NoticeLevel {
    Info,
    Warning,
    Error,
}

/// One tool call in the transcript.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ToolCall {
    /// The provider's call id, used to pair the result with this call.
    pub(crate) id: Option<String>,
    /// The tool name (`pwsh`, `read`, `web_search`, ...).
    pub(crate) name: String,
    /// The raw argument JSON carried by the call.
    pub(crate) arguments: String,
    /// The completed result, when one has arrived.
    pub(crate) result: Option<ToolResult>,
}

impl ToolCall {
    fn empty() -> Self {
        Self {
            id: None,
            name: String::new(),
            arguments: String::new(),
            result: None,
        }
    }

    /// How this call should read in a collapsed row.
    pub(crate) fn state(&self) -> ToolState {
        match &self.result {
            None => ToolState::Running,
            Some(result) if result.is_error => ToolState::Failed,
            Some(_) => ToolState::Done,
        }
    }
}

/// The display state of a tool call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToolState {
    /// The call is streaming or waiting for its result.
    Running,
    /// A result arrived without an error.
    Done,
    /// The result was flagged as an error.
    Failed,
}

impl ToolState {
    /// The word shown in the tool row.
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Done => "done",
            Self::Failed => "failed",
        }
    }
}

/// The text result of one tool call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ToolResult {
    /// The text blocks carried by the result message.
    pub(crate) text: String,
    /// Whether the harness marked the result as an error.
    pub(crate) is_error: bool,
}

/// A command from the window to the Comms worker.
pub(crate) enum Command {
    /// Read the newest web session log and report changes.
    Refresh,
    /// Stop the worker thread.
    Shutdown,
}

/// An event from the Comms worker to the window.
pub(crate) enum Event {
    /// The newest session log was read.
    Loaded {
        /// The session directory name (the session id).
        session_id: String,
        /// The visible transcript, oldest first.
        entries: Vec<Entry>,
    },
    /// The newest session log has not changed since the last read.
    Unchanged,
    /// No session log exists for this checkout's workspace yet.
    Empty,
    /// The read failed; the message is safe to show to the person.
    Error { message: String },
}

/// The window's handle to the Comms worker.
pub(crate) struct CommsWorker {
    commands: Sender<Command>,
    /// The event receiver the window polls each frame.
    pub(crate) events: Receiver<Event>,
    thread: Option<JoinHandle<()>>,
}

impl CommsWorker {
    /// Start the worker thread.
    pub(crate) fn spawn(paths: Paths) -> Self {
        let (command_tx, command_rx) = mpsc::channel();
        let (event_tx, event_rx) = mpsc::channel();
        let thread = thread::spawn(move || run_worker(command_rx, event_tx, paths));
        Self {
            commands: command_tx,
            events: event_rx,
            thread: Some(thread),
        }
    }

    /// Send a command without blocking. Returns `false` only if the thread has
    /// exited.
    pub(crate) fn send(&self, command: Command) -> bool {
        self.commands.send(command).is_ok()
    }
}

impl Drop for CommsWorker {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::Shutdown);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn run_worker(commands: Receiver<Command>, events: Sender<Event>, paths: Paths) {
    let mut last = None;
    while let Ok(command) = commands.recv() {
        match command {
            Command::Refresh => {
                let event = match latest_session(&paths) {
                    Ok(Some(session)) => {
                        if last.as_ref() == Some(&session.stamp) {
                            Event::Unchanged
                        } else {
                            match read_session(&session) {
                                Ok(event) => {
                                    last = Some(session.stamp);
                                    event
                                }
                                Err(message) => Event::Error { message },
                            }
                        }
                    }
                    Ok(None) => {
                        last = None;
                        Event::Empty
                    }
                    Err(message) => Event::Error { message },
                };
                if events.send(event).is_err() {
                    break;
                }
            }
            Command::Shutdown => break,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct LogStamp {
    path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
}

struct LatestSession {
    session_id: String,
    path: PathBuf,
    stamp: LogStamp,
}

/// Find the newest session log for the checkout's workspace. The project
/// directory name mirrors DSH's `projectKey(cwd)` encoding.
fn latest_session(paths: &Paths) -> Result<Option<LatestSession>, String> {
    let root = crate::web_worker::repository_root()
        .ok_or_else(|| "cannot find the vn-code checkout for the session log".to_string())?;
    let home = crate::web_worker::resolve_home(&root, paths)
        .ok_or_else(|| "cannot resolve the DSH home for the session log".to_string())?;
    let project = home
        .join("sessions")
        .join(project_key(&root.to_string_lossy()));
    let Ok(entries) = fs::read_dir(&project) else {
        return Ok(None);
    };
    let mut best: Option<LatestSession> = None;
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let Some(session_id) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let Ok(log_entries) = fs::read_dir(entry.path()) else {
            continue;
        };
        for log in log_entries.flatten() {
            let path = log.path();
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if !is_session_log(name) {
                continue;
            }
            let Ok(metadata) = log.metadata() else {
                continue;
            };
            let stamp = LogStamp {
                path: path.clone(),
                len: metadata.len(),
                modified: metadata.modified().ok(),
            };
            let newer = best
                .as_ref()
                .is_none_or(|current| stamp.modified > current.stamp.modified)
                || best.as_ref().is_some_and(|current| {
                    stamp.modified == current.stamp.modified && stamp.len >= current.stamp.len
                });
            if newer {
                best = Some(LatestSession {
                    session_id: session_id.clone(),
                    path,
                    stamp,
                });
            }
        }
    }
    Ok(best)
}

fn is_session_log(name: &str) -> bool {
    name.starts_with("session") && (name.ends_with(".jsonl") || name.ends_with(".jsonl.zstd"))
}

fn read_session(session: &LatestSession) -> Result<Event, String> {
    let raw = fs::read(&session.path).map_err(|error| {
        format!(
            "cannot read the session log at {}: {error}",
            session.path.display()
        )
    })?;
    let bytes = if session.path.to_string_lossy().ends_with(".zstd") {
        decode_zstd_frames(&raw)
    } else {
        raw
    };
    Ok(Event::Loaded {
        session_id: session.session_id.clone(),
        entries: parse_entries(&bytes),
    })
}

/// Decode every concatenated Zstandard frame in a session log. DSH writes one
/// frame per durable append batch, so a single-frame decoder would see only
/// the header. A torn final frame contributes the complete records decoded
/// before the damage and then stops, matching the backend's crash semantics.
fn decode_zstd_frames(mut data: &[u8]) -> Vec<u8> {
    let mut output = Vec::new();
    while !data.is_empty() {
        let Ok(mut decoder) = ruzstd::decoding::StreamingDecoder::new(data) else {
            break;
        };
        let mut chunk = Vec::new();
        let result = decoder.read_to_end(&mut chunk);
        let remaining = decoder.into_inner();
        if remaining.len() == data.len() {
            break;
        }
        data = remaining;
        output.extend_from_slice(&chunk);
        if result.is_err() {
            break;
        }
    }
    output
}

/// Extract the Comms transcript from the durable session JSONL: human prompts,
/// assistant text, reasoning blocks, tool calls and tool results. Runtime
/// context, system reminders and other bookkeeping events are skipped.
fn parse_entries(jsonl: &[u8]) -> Vec<Entry> {
    let mut entries = Vec::new();
    for line in jsonl.split(|byte| *byte == b'\n') {
        if line.is_empty() {
            continue;
        }
        if let Ok(event) = serde_json::from_slice::<Value>(line) {
            apply_event(&mut entries, &event);
        }
    }
    entries
}

/// Fold one durable session event into the transcript. Shared by the log
/// reader and the live web-attach frame reader. Only reads the event value;
/// the caller owns every byte that reaches the frame thread.
pub(crate) fn apply_event(entries: &mut Vec<Entry>, event: &Value) {
    apply_event_inner(entries, event);
    trim_entries(entries);
}

fn apply_event_inner(entries: &mut Vec<Entry>, event: &Value) {
    let time_ms = event.get("time").and_then(Value::as_u64);
    match event.get("type").and_then(Value::as_str) {
        Some("user/message") => {
            if event.pointer("/data/source/kind").and_then(Value::as_str) != Some("user") {
                return;
            }
            let text = text_blocks(event.pointer("/data/content"));
            let attachments = attachments_of(event.pointer("/data/content"));
            if text.trim().is_empty() && attachments.is_empty() {
                return;
            }
            let id =
                non_empty(event.pointer("/data/id")).unwrap_or_else(|| event_id(event, "user"));
            entries.retain(|entry| {
                !(matches!(entry.kind, EntryKind::Queued { .. }) && entry.id == id)
            });
            entries.push(Entry {
                kind: EntryKind::User { text, attachments },
                turn: event_turn(event).or_else(|| current_turn(entries)),
                step: event_step(event),
                id,
                time_ms,
                usage: None,
            });
        }
        Some("assistant/message") => apply_assistant_message(entries, event, time_ms),
        Some("tool/call") => {
            let Some(data) = event.get("data") else {
                return;
            };
            upsert_tool(
                entries,
                ToolCall {
                    id: non_empty(data.get("callId")),
                    name: string_field(data.get("name")),
                    arguments: string_field(data.get("arguments")),
                    result: None,
                },
                event_turn(event).or_else(|| current_turn(entries)),
                event_step(event),
                time_ms,
            );
        }
        Some("tool/result") => {
            let Some(data) = event.get("data") else {
                return;
            };
            let Some(message) = data.get("message") else {
                return;
            };
            let Some(call_id) = message
                .get("toolCallId")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
            else {
                return;
            };
            let Some(call) = entries.iter_mut().find_map(|entry| match &mut entry.kind {
                EntryKind::Tool(call) if call.id.as_deref() == Some(call_id) => Some(call),
                _ => None,
            }) else {
                return;
            };
            call.result = Some(ToolResult {
                text: text_blocks(message.get("content")),
                is_error: message
                    .get("isError")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                    || data.get("error").is_some_and(|error| !error.is_null()),
            });
        }
        Some("turn/start") => {
            let Some(turn) = event_turn(event) else {
                return;
            };
            entries.push(Entry {
                kind: EntryKind::TurnStart,
                id: event_id(event, "turn-start"),
                turn: Some(turn),
                step: None,
                time_ms,
                usage: None,
            });
        }
        Some("turn/end") => apply_turn_end(entries, event, time_ms),
        Some("agent/inbox/spliced") => apply_inbox_splice(entries, event, time_ms),
        Some("llm/retry") => apply_retry(entries, event, time_ms),
        Some("llm/retry-started") => apply_retry_started(entries, event, time_ms),
        Some("compaction/start") => {
            apply_compaction(entries, event, time_ms, CompactionPhase::Start)
        }
        Some("compaction/summary") => {
            apply_compaction(entries, event, time_ms, CompactionPhase::Summary)
        }
        Some("compaction/end") => apply_compaction(entries, event, time_ms, CompactionPhase::End),
        Some("command/run") => apply_command(entries, event, time_ms, CommandPhase::Start),
        Some("command/done") => apply_command(entries, event, time_ms, CommandPhase::Done),
        Some("approval/asked") => apply_approval(entries, event, time_ms, ApprovalPhase::Asked),
        Some("approval/decided") => apply_approval(entries, event, time_ms, ApprovalPhase::Decided),
        Some("subagent/end" | "subagent/finished") => apply_subagent_end(entries, event, time_ms),
        _ => {}
    }
}

fn apply_assistant_message(entries: &mut Vec<Entry>, event: &Value, time_ms: Option<u64>) {
    let Some(blocks) = event
        .pointer("/data/message/content")
        .and_then(Value::as_array)
    else {
        return;
    };
    let message_id = non_empty(event.pointer("/data/message/id"))
        .unwrap_or_else(|| event_id(event, "assistant"));
    let turn = event_turn(event).or_else(|| current_turn(entries));
    let step = event_step(event);
    let usage = parse_usage(event.pointer("/data/usage"));
    let start = entries.len();
    let mut attachments = Vec::new();
    for block in blocks {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => {
                if let Some(text) = block.get("text").and_then(Value::as_str)
                    && !text.trim().is_empty()
                {
                    entries.push(Entry {
                        kind: EntryKind::Assistant {
                            text: text.to_string(),
                            attachments: Vec::new(),
                        },
                        id: message_id.clone(),
                        turn,
                        step,
                        time_ms,
                        usage: None,
                    });
                }
            }
            Some("reasoning") => {
                if let Some(text) = block.get("text").and_then(Value::as_str)
                    && !text.trim().is_empty()
                {
                    entries.push(Entry {
                        kind: EntryKind::Thinking {
                            text: text.to_string(),
                        },
                        id: message_id.clone(),
                        turn,
                        step,
                        time_ms,
                        usage: None,
                    });
                }
            }
            Some("tool-call") => upsert_tool(
                entries,
                ToolCall {
                    id: non_empty(block.get("id")),
                    name: string_field(block.get("name")),
                    arguments: string_field(block.get("arguments")),
                    result: None,
                },
                turn,
                step,
                time_ms,
            ),
            Some("image" | "file") => {
                if let Some(attachment) = parse_attachment(block) {
                    attachments.push(attachment);
                }
            }
            _ => {}
        }
    }
    if !attachments.is_empty() {
        let target = entries[start..].iter_mut().rev().find_map(|entry| {
            if let EntryKind::Assistant {
                attachments,
                text: _,
            } = &mut entry.kind
            {
                Some(attachments)
            } else {
                None
            }
        });
        if let Some(existing) = target {
            existing.extend(attachments);
        } else {
            entries.push(Entry {
                kind: EntryKind::Assistant {
                    text: String::new(),
                    attachments,
                },
                id: message_id,
                turn,
                step,
                time_ms,
                usage: None,
            });
        }
    }
    if let Some(usage) = usage
        && let Some(first) = entries.get_mut(start)
    {
        first.usage = Some(usage);
    }
}

fn apply_turn_end(entries: &mut Vec<Entry>, event: &Value, time_ms: Option<u64>) {
    let Some(turn) = event_turn(event) else {
        return;
    };
    let reason = string_field(event.pointer("/data/reason/kind"));
    if !reason.is_empty() && reason != "completed" {
        let detail = failure_detail(event.pointer("/data/reason"));
        let level = if matches!(reason.as_str(), "failed" | "error" | "quota") {
            NoticeLevel::Error
        } else {
            NoticeLevel::Warning
        };
        push_notice(
            entries,
            format!("turn-{turn}-outcome"),
            level,
            format!("Turn {turn} · {reason}"),
            detail,
            Some(turn),
            None,
            time_ms,
        );
    }
    entries.push(Entry {
        kind: EntryKind::TurnEnd { reason },
        id: event_id(event, "turn-end"),
        turn: Some(turn),
        step: None,
        time_ms,
        usage: None,
    });
}

fn apply_inbox_splice(entries: &mut Vec<Entry>, event: &Value, time_ms: Option<u64>) {
    let Some(data) = event.get("data") else {
        return;
    };
    let target = data
        .get("target")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !matches!(target, "next-turn" | "next-step") {
        return;
    }
    let removed = data
        .get("removedCount")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    for _ in 0..removed {
        let Some(index) = entries
            .iter()
            .rposition(|entry| matches!(entry.kind, EntryKind::Queued { .. }))
        else {
            break;
        };
        entries.remove(index);
    }
    let Some(items) = data.get("inserted").and_then(Value::as_array) else {
        return;
    };
    let turn = current_turn(entries);
    for item in items {
        if item.pointer("/source/kind").and_then(Value::as_str) != Some("user") {
            continue;
        }
        let text = text_blocks(item.get("content"));
        let attachments = attachments_of(item.get("content"));
        if text.trim().is_empty() && attachments.is_empty() {
            continue;
        }
        let id = non_empty(item.get("id")).unwrap_or_else(|| event_id(event, "queued"));
        if let Some(existing) = entries
            .iter_mut()
            .find(|entry| entry.id == id && matches!(entry.kind, EntryKind::Queued { .. }))
        {
            existing.kind = EntryKind::Queued { text, attachments };
            existing.time_ms = time_ms;
            existing.turn = existing.turn.or(turn);
            continue;
        }
        entries.push(Entry {
            kind: EntryKind::Queued { text, attachments },
            id,
            turn,
            step: None,
            time_ms,
            usage: None,
        });
    }
}

fn apply_retry(entries: &mut Vec<Entry>, event: &Value, time_ms: Option<u64>) {
    let Some(data) = event.get("data") else {
        return;
    };
    let retry_id = non_empty(data.get("retryId")).unwrap_or_else(|| event_id(event, "retry"));
    let retry = data.get("retry").and_then(Value::as_u64).unwrap_or(1);
    let max_retries = data.get("maxRetries").and_then(Value::as_u64);
    let delay = data.get("delayMs").and_then(Value::as_u64).unwrap_or(0);
    let delay_label = if delay >= 1_000 {
        format!("{:.1}s", delay as f64 / 1_000.0)
    } else {
        format!("{delay}ms")
    };
    let title = match max_retries {
        Some(max) => format!("Retry {retry}/{max} scheduled · wait {delay_label}"),
        None => format!("Retry {retry} scheduled · wait {delay_label}"),
    };
    let detail = failure_detail(data.get("failure"));
    push_notice(
        entries,
        format!("retry-{retry_id}"),
        NoticeLevel::Warning,
        title,
        detail,
        data.get("turn")
            .and_then(Value::as_u64)
            .or_else(|| current_turn(entries)),
        data.get("step").and_then(Value::as_u64),
        time_ms,
    );
}

fn apply_retry_started(entries: &mut Vec<Entry>, event: &Value, time_ms: Option<u64>) {
    let Some(data) = event.get("data") else {
        return;
    };
    let retry_id = non_empty(data.get("retryId")).unwrap_or_else(|| event_id(event, "retry"));
    let id = format!("retry-{retry_id}");
    let retry = data.get("retry").and_then(Value::as_u64).unwrap_or(1);
    if let Some(notice) = find_notice_mut(entries, &id) {
        notice.level = NoticeLevel::Info;
        notice.title = format!("Retry {retry} started · the next attempt is in flight");
        if notice.detail.is_empty() {
            notice.detail =
                "The previous provider attempt failed; the retry wait finished.".to_string();
        }
    } else {
        push_notice(
            entries,
            id,
            NoticeLevel::Info,
            format!("Retry {retry} started · the next attempt is in flight"),
            String::new(),
            data.get("turn")
                .and_then(Value::as_u64)
                .or_else(|| current_turn(entries)),
            data.get("step").and_then(Value::as_u64),
            time_ms,
        );
    }
}

enum CompactionPhase {
    Start,
    Summary,
    End,
}

fn apply_compaction(
    entries: &mut Vec<Entry>,
    event: &Value,
    time_ms: Option<u64>,
    phase: CompactionPhase,
) {
    let Some(data) = event.get("data") else {
        return;
    };
    let compaction_id =
        non_empty(data.get("compactionId")).unwrap_or_else(|| event_id(event, "compaction"));
    let id = format!("compaction-{compaction_id}");
    let turn = data
        .get("turn")
        .and_then(Value::as_u64)
        .or_else(|| current_turn(entries));
    match phase {
        CompactionPhase::Start => push_notice(
            entries,
            id,
            NoticeLevel::Info,
            "Compacting the conversation".to_string(),
            "A new checkpoint will replace the shadowed context items.".to_string(),
            turn,
            None,
            time_ms,
        ),
        CompactionPhase::Summary => {
            let summary = text_blocks(data.get("summary"));
            let preview = summary
                .lines()
                .find(|line| !line.trim().is_empty())
                .unwrap_or("Checkpoint saved")
                .trim()
                .to_string();
            if let Some(notice) = find_notice_mut(entries, &id) {
                notice.title = "Compaction checkpoint saved".to_string();
                notice.detail = summary.clone();
            } else {
                push_notice(
                    entries,
                    id,
                    NoticeLevel::Info,
                    "Compaction checkpoint saved".to_string(),
                    summary,
                    turn,
                    None,
                    time_ms,
                );
            }
            if let Some(notice) = find_notice_mut(entries, &format!("compaction-{compaction_id}")) {
                notice.title = format!("Compaction checkpoint saved · {preview}");
            }
        }
        CompactionPhase::End => {
            if let Some(notice) = find_notice_mut(entries, &id) {
                if notice.title.starts_with("Compaction checkpoint saved") {
                    let preview = notice
                        .title
                        .split(" · ")
                        .nth(1)
                        .unwrap_or_default()
                        .to_string();
                    notice.title = if preview.is_empty() {
                        "Compaction complete".to_string()
                    } else {
                        format!("Compaction complete · {preview}")
                    };
                } else {
                    notice.title = "Compaction complete".to_string();
                }
            } else {
                push_notice(
                    entries,
                    id,
                    NoticeLevel::Info,
                    "Compaction complete".to_string(),
                    String::new(),
                    turn,
                    None,
                    time_ms,
                );
            }
        }
    }
}

enum CommandPhase {
    Start,
    Done,
}

fn apply_command(
    entries: &mut Vec<Entry>,
    event: &Value,
    time_ms: Option<u64>,
    phase: CommandPhase,
) {
    let Some(data) = event.get("data") else {
        return;
    };
    let command_id = non_empty(data.get("commandId")).unwrap_or_else(|| event_id(event, "command"));
    let id = format!("command-{command_id}");
    let turn = current_turn(entries);
    match phase {
        CommandPhase::Start => {
            let name = string_field(data.get("name"));
            let args = string_field(data.get("args"));
            let title = if args.trim().is_empty() {
                format!("Command /{name}")
            } else {
                format!("Command /{name} {args}")
            };
            push_notice(
                entries,
                id,
                NoticeLevel::Info,
                title,
                "Running…".to_string(),
                turn,
                None,
                time_ms,
            );
        }
        CommandPhase::Done => {
            let kind = string_field(data.get("kind"));
            let text = string_field(data.get("text"));
            let level = if matches!(kind.as_str(), "success" | "ok" | "completed") {
                NoticeLevel::Info
            } else {
                NoticeLevel::Error
            };
            let detail = if kind.is_empty() {
                text
            } else {
                format!("{kind} · {text}")
            };
            if let Some(notice) = find_notice_mut(entries, &id) {
                notice.level = level;
                notice.detail = detail;
            } else {
                push_notice(
                    entries,
                    id,
                    level,
                    "Command finished".to_string(),
                    detail,
                    turn,
                    None,
                    time_ms,
                );
            }
        }
    }
}

enum ApprovalPhase {
    Asked,
    Decided,
}

fn apply_approval(
    entries: &mut Vec<Entry>,
    event: &Value,
    time_ms: Option<u64>,
    phase: ApprovalPhase,
) {
    let Some(data) = event.get("data") else {
        return;
    };
    let approval_id = non_empty(data.get("id")).unwrap_or_else(|| event_id(event, "approval"));
    let id = format!("approval-{approval_id}");
    let turn = current_turn(entries);
    match phase {
        ApprovalPhase::Asked => {
            let tool = string_field(data.get("toolName"));
            let reason = string_field(data.get("reason"));
            push_notice(
                entries,
                id,
                NoticeLevel::Warning,
                if tool.is_empty() {
                    "Approval requested".to_string()
                } else {
                    format!("Approval requested · {tool}")
                },
                reason,
                turn,
                None,
                time_ms,
            );
        }
        ApprovalPhase::Decided => {
            let outcome = string_field(data.get("outcome"));
            let level = if outcome.contains("denied") || outcome.contains("rejected") {
                NoticeLevel::Warning
            } else {
                NoticeLevel::Info
            };
            if let Some(notice) = find_notice_mut(entries, &id) {
                notice.level = level;
                notice.detail = format!("Outcome: {outcome}");
            } else {
                push_notice(
                    entries,
                    id,
                    level,
                    format!("Approval {outcome}"),
                    String::new(),
                    turn,
                    None,
                    time_ms,
                );
            }
        }
    }
}

fn apply_subagent_end(entries: &mut Vec<Entry>, event: &Value, time_ms: Option<u64>) {
    let Some(data) = event.get("data") else {
        return;
    };
    let id = non_empty(data.get("runId"))
        .or_else(|| non_empty(data.get("id")))
        .unwrap_or_else(|| event_id(event, "subagent"));
    let name = non_empty(data.get("name"))
        .or_else(|| non_empty(data.get("label")))
        .or_else(|| non_empty(data.get("agentName")));
    let outcome = data
        .get("outcome")
        .or_else(|| data.get("status"))
        .map(Value::to_string)
        .unwrap_or_default();
    let failed = ["failed", "error", "canceled", "cancelled", "interrupted"]
        .iter()
        .any(|word| outcome.contains(word))
        || outcome.contains("\"kind\":\"error\"");
    let title = match &name {
        Some(name) => format!("Subagent finished · {name}"),
        None => "Subagent finished".to_string(),
    };
    let detail = [data.get("result"), data.get("summary"), data.get("outcome")]
        .into_iter()
        .map(failure_detail)
        .find(|text| !text.is_empty())
        .unwrap_or_else(|| outcome.clone());
    push_notice(
        entries,
        format!("subagent-{id}"),
        if failed {
            NoticeLevel::Error
        } else {
            NoticeLevel::Info
        },
        title,
        detail,
        current_turn(entries),
        None,
        time_ms,
    );
}

fn event_turn(event: &Value) -> Option<u64> {
    event.pointer("/data/turn").and_then(Value::as_u64)
}

fn event_step(event: &Value) -> Option<u64> {
    event.pointer("/data/step").and_then(Value::as_u64)
}

fn current_turn(entries: &[Entry]) -> Option<u64> {
    entries.iter().rev().find_map(|entry| entry.turn)
}

fn parse_usage(value: Option<&Value>) -> Option<Usage> {
    let usage = value?;
    let read = |name: &str| usage.get(name).and_then(Value::as_u64).unwrap_or(0);
    let parsed = Usage {
        input_tokens: read("inputTokens"),
        output_tokens: read("outputTokens"),
        cache_read_tokens: read("cacheReadTokens"),
        cache_write_tokens: read("cacheWriteTokens"),
        total_tokens: read("totalTokens"),
    };
    (parsed.total() > 0).then_some(parsed)
}

fn parse_attachment(block: &Value) -> Option<Attachment> {
    let kind = match block.get("type").and_then(Value::as_str) {
        Some("image") => AttachmentKind::Image,
        Some("file") => AttachmentKind::File,
        _ => return None,
    };
    let attachment = block.get("attachment").unwrap_or(block);
    let id = non_empty(attachment.get("attachmentId")).or_else(|| non_empty(attachment.get("id")));
    let media_type = non_empty(attachment.get("mediaType"));
    let name = non_empty(attachment.get("name"))
        .or_else(|| non_empty(attachment.get("filename")))
        .or_else(|| non_empty(block.get("name")))
        .unwrap_or_else(|| match kind {
            AttachmentKind::Image => "Image".to_string(),
            AttachmentKind::File => "File".to_string(),
        });
    Some(Attachment {
        kind,
        id,
        name,
        media_type,
        bytes: attachment.get("bytes").and_then(Value::as_u64),
        width: attachment.get("width").and_then(Value::as_u64),
        height: attachment.get("height").and_then(Value::as_u64),
    })
}

fn attachments_of(value: Option<&Value>) -> Vec<Attachment> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(parse_attachment)
        .collect()
}

fn failure_detail(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return String::new();
    };
    match value {
        Value::String(text) => text.clone(),
        Value::Object(_) => {
            let message = non_empty(value.get("message"))
                .or_else(|| non_empty(value.get("text")))
                .or_else(|| non_empty(value.get("summary")))
                .unwrap_or_default();
            let code = non_empty(value.get("code")).unwrap_or_default();
            match (message.is_empty(), code.is_empty()) {
                (false, false) => format!("{message} · {code}"),
                (false, true) => message,
                (true, false) => code,
                (true, true) => String::new(),
            }
        }
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn find_notice_mut<'a>(entries: &'a mut [Entry], id: &str) -> Option<&'a mut Notice> {
    entries.iter_mut().find_map(|entry| {
        if entry.id != id {
            return None;
        }
        match &mut entry.kind {
            EntryKind::Notice(notice) => Some(notice),
            _ => None,
        }
    })
}

#[allow(clippy::too_many_arguments)]
fn push_notice(
    entries: &mut Vec<Entry>,
    id: String,
    level: NoticeLevel,
    title: String,
    detail: String,
    turn: Option<u64>,
    step: Option<u64>,
    time_ms: Option<u64>,
) {
    if let Some(existing) = entries
        .iter_mut()
        .find(|entry| entry.id == id && matches!(entry.kind, EntryKind::Notice(_)))
    {
        existing.kind = EntryKind::Notice(Notice {
            level,
            title,
            detail,
        });
        existing.turn = existing.turn.or(turn);
        existing.step = existing.step.or(step);
        existing.time_ms = existing.time_ms.or(time_ms);
        return;
    }
    entries.push(Entry {
        kind: EntryKind::Notice(Notice {
            level,
            title,
            detail,
        }),
        id,
        turn,
        step,
        time_ms,
        usage: None,
    });
}

fn trim_entries(entries: &mut Vec<Entry>) {
    if entries.len() > ENTRY_LIMIT {
        let drop = entries.len() - ENTRY_LIMIT;
        entries.drain(..drop);
    }
}

fn event_id(event: &Value, prefix: &str) -> String {
    event
        .get("seq")
        .and_then(Value::as_u64)
        .map_or_else(|| prefix.to_string(), |seq| format!("{prefix}-{seq}"))
}

fn upsert_tool(
    entries: &mut Vec<Entry>,
    call: ToolCall,
    turn: Option<u64>,
    step: Option<u64>,
    time_ms: Option<u64>,
) {
    if call.id.is_none() && call.name.trim().is_empty() && call.arguments.is_empty() {
        return;
    }
    if let Some(id) = call.id.as_deref()
        && let Some(existing) = entries.iter_mut().find(|entry| {
            matches!(&entry.kind, EntryKind::Tool(existing) if existing.id.as_deref() == Some(id))
        })
    {
        if let EntryKind::Tool(existing) = &mut existing.kind {
            if !call.name.trim().is_empty() {
                existing.name = call.name;
            }
            if !call.arguments.is_empty() {
                existing.arguments = call.arguments;
            }
        }
        if existing.id.is_empty() {
            existing.id = id.to_string();
        }
        existing.turn = existing.turn.or(turn);
        existing.step = existing.step.or(step);
        existing.time_ms = existing.time_ms.or(time_ms);
        return;
    }
    let id = call.id.clone().unwrap_or_default();
    entries.push(Entry {
        kind: EntryKind::Tool(call),
        id,
        turn,
        step,
        time_ms,
        usage: None,
    });
}

fn text_blocks(value: Option<&Value>) -> String {
    let mut text = String::new();
    let Some(items) = value.and_then(Value::as_array) else {
        return text;
    };
    for item in items {
        if item.get("type").and_then(Value::as_str) != Some("text") {
            continue;
        }
        let Some(part) = item.get("text").and_then(Value::as_str) else {
            continue;
        };
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(part);
    }
    text
}

fn non_empty(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

fn string_field(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(value) if !value.is_null() => value.to_string(),
        _ => String::new(),
    }
}

/// The blocks assembled from the process-local assistant stream while a step
/// is still running. Durable snapshots store packed `*-chunks` records; live
/// frames carry the raw `block-start` / `*-delta` / `block-end` chunks.
#[derive(Debug, Default, Clone)]
pub(crate) struct LiveStream {
    blocks: BTreeMap<usize, StreamBlock>,
    active: bool,
    turn: Option<u64>,
    step: Option<u64>,
    time_ms: Option<u64>,
}

#[derive(Debug, Clone)]
enum StreamBlock {
    Text(String),
    Thinking(String),
    Tool(ToolCall),
}

impl LiveStream {
    /// Whether the assistant is still streaming this attempt.
    pub(crate) fn is_active(&self) -> bool {
        self.active
    }

    /// Whether any block has been seen for the current attempt.
    pub(crate) fn is_empty(&self) -> bool {
        self.blocks.is_empty()
    }

    /// Drop the current attempt.
    pub(crate) fn clear(&mut self) {
        self.blocks.clear();
        self.active = false;
        self.turn = None;
        self.step = None;
        self.time_ms = None;
    }

    /// Start a new live attempt, discarding the previous one.
    pub(crate) fn start(&mut self, turn: Option<u64>, step: Option<u64>, time_ms: Option<u64>) {
        self.blocks.clear();
        self.active = true;
        self.turn = turn;
        self.step = step;
        self.time_ms = time_ms;
    }

    /// The stream ended; the durable assistant message is next.
    pub(crate) fn finish(&mut self) {
        self.active = false;
    }

    /// Fold the compact opening baseline of an in-progress attempt.
    pub(crate) fn apply_baseline(
        &mut self,
        records: &[Value],
        turn: Option<u64>,
        step: Option<u64>,
        time_ms: Option<u64>,
    ) {
        self.blocks.clear();
        self.active = true;
        self.turn = turn;
        self.step = step;
        self.time_ms = time_ms;
        for record in records {
            self.apply_record(record);
        }
    }

    fn apply_record(&mut self, record: &Value) {
        let kind = record.get("type").and_then(Value::as_str);
        let index = chunk_index(record);
        match kind {
            Some("chunk") => {
                if let Some(chunk) = record.get("chunk") {
                    self.apply_chunk(chunk);
                }
            }
            Some("text-chunks") => {
                if let Some(parts) = record.get("texts").and_then(Value::as_array) {
                    for part in parts {
                        if let Some(text) = part.as_str() {
                            self.text_delta(index, text);
                        }
                    }
                }
            }
            Some("reasoning-chunks") => {
                if let Some(parts) = record.get("texts").and_then(Value::as_array) {
                    for part in parts {
                        if let Some(text) = part.as_str() {
                            self.reasoning_delta(index, text);
                        }
                    }
                }
            }
            Some("tool-call-chunks") => {
                let id = record.get("id").and_then(Value::as_str);
                let name = record.get("name").and_then(Value::as_str);
                if let Some(parts) = record.get("args").and_then(Value::as_array) {
                    for part in parts {
                        if let Some(arguments) = part.as_str() {
                            self.tool_call_delta(index, id, name, arguments);
                        }
                    }
                }
            }
            _ => self.apply_chunk(record),
        }
    }

    /// Fold one raw streaming chunk or packed chunk record.
    pub(crate) fn apply_chunk(&mut self, chunk: &Value) {
        let Some(kind) = chunk.get("type").and_then(Value::as_str) else {
            return;
        };
        let index = chunk_index(chunk);
        match kind {
            "block-start" => {
                let block_type = chunk.get("blockType").and_then(Value::as_str);
                self.ensure(index, block_type);
            }
            "text-delta" => {
                if let Some(text) = chunk.get("text").and_then(Value::as_str) {
                    self.text_delta(index, text);
                }
            }
            "reasoning-delta" => {
                if let Some(text) = chunk.get("text").and_then(Value::as_str) {
                    self.reasoning_delta(index, text);
                }
            }
            "tool-call-delta" => {
                let id = chunk.get("id").and_then(Value::as_str);
                let name = chunk.get("name").and_then(Value::as_str);
                let arguments = chunk
                    .get("argumentsDelta")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                self.tool_call_delta(index, id, name, arguments);
            }
            "text-chunks" => {
                if let Some(parts) = chunk.get("texts").and_then(Value::as_array) {
                    for part in parts {
                        if let Some(text) = part.as_str() {
                            self.text_delta(index, text);
                        }
                    }
                }
            }
            "reasoning-chunks" => {
                if let Some(parts) = chunk.get("texts").and_then(Value::as_array) {
                    for part in parts {
                        if let Some(text) = part.as_str() {
                            self.reasoning_delta(index, text);
                        }
                    }
                }
            }
            "tool-call-chunks" => {
                let id = chunk.get("id").and_then(Value::as_str);
                let name = chunk.get("name").and_then(Value::as_str);
                if let Some(parts) = chunk.get("args").and_then(Value::as_array) {
                    for part in parts {
                        if let Some(arguments) = part.as_str() {
                            self.tool_call_delta(index, id, name, arguments);
                        }
                    }
                }
            }
            "block-end" => {
                if let Some(block) = chunk.get("block") {
                    self.replace_block(index, block);
                }
            }
            _ => {}
        }
    }

    /// Turn the streamed blocks into transcript rows for the modal.
    pub(crate) fn entries(&self) -> Vec<Entry> {
        self.blocks
            .iter()
            .filter_map(|(index, block)| match block {
                StreamBlock::Text(text) if !text.trim().is_empty() => Some(Entry {
                    kind: EntryKind::Assistant {
                        text: text.clone(),
                        attachments: Vec::new(),
                    },
                    id: format!("live-{index}"),
                    turn: self.turn,
                    step: self.step,
                    time_ms: self.time_ms,
                    usage: None,
                }),
                StreamBlock::Thinking(text) if !text.trim().is_empty() => Some(Entry {
                    kind: EntryKind::Thinking { text: text.clone() },
                    id: format!("live-{index}"),
                    turn: self.turn,
                    step: self.step,
                    time_ms: self.time_ms,
                    usage: None,
                }),
                StreamBlock::Tool(call)
                    if !call.name.trim().is_empty() || !call.arguments.is_empty() =>
                {
                    let mut call = call.clone();
                    if call.id.is_none() {
                        call.id = Some(format!("live-{index}"));
                    }
                    let id = call.id.clone().unwrap_or_default();
                    Some(Entry {
                        kind: EntryKind::Tool(call),
                        id,
                        turn: self.turn,
                        step: self.step,
                        time_ms: self.time_ms,
                        usage: None,
                    })
                }
                _ => None,
            })
            .collect()
    }

    fn ensure(&mut self, index: usize, block_type: Option<&str>) {
        if self.blocks.contains_key(&index) {
            return;
        }
        let block = match block_type {
            Some("text") => StreamBlock::Text(String::new()),
            Some("reasoning") => StreamBlock::Thinking(String::new()),
            Some("tool-call") => StreamBlock::Tool(ToolCall::empty()),
            _ => return,
        };
        self.blocks.insert(index, block);
    }

    fn text_delta(&mut self, index: usize, text: &str) {
        match self
            .blocks
            .entry(index)
            .or_insert_with(|| StreamBlock::Text(String::new()))
        {
            StreamBlock::Text(existing) => existing.push_str(text),
            other => *other = StreamBlock::Text(text.to_string()),
        }
    }

    fn reasoning_delta(&mut self, index: usize, text: &str) {
        match self
            .blocks
            .entry(index)
            .or_insert_with(|| StreamBlock::Thinking(String::new()))
        {
            StreamBlock::Thinking(existing) => existing.push_str(text),
            other => *other = StreamBlock::Thinking(text.to_string()),
        }
    }

    fn tool_call_delta(
        &mut self,
        index: usize,
        id: Option<&str>,
        name: Option<&str>,
        arguments: &str,
    ) {
        let block = self
            .blocks
            .entry(index)
            .or_insert_with(|| StreamBlock::Tool(ToolCall::empty()));
        let call = match block {
            StreamBlock::Tool(call) => call,
            other => {
                *other = StreamBlock::Tool(ToolCall::empty());
                match other {
                    StreamBlock::Tool(call) => call,
                    _ => return,
                }
            }
        };
        if let Some(id) = id.filter(|id| !id.is_empty()) {
            call.id = Some(id.to_string());
        }
        if let Some(name) = name.filter(|name| !name.is_empty()) {
            call.name = name.to_string();
        }
        call.arguments.push_str(arguments);
    }

    fn replace_block(&mut self, index: usize, block: &Value) {
        let replacement = match block.get("type").and_then(Value::as_str) {
            Some("text") => StreamBlock::Text(string_field(block.get("text"))),
            Some("reasoning") => StreamBlock::Thinking(string_field(block.get("text"))),
            Some("tool-call") => StreamBlock::Tool(ToolCall {
                id: non_empty(block.get("id")),
                name: string_field(block.get("name")),
                arguments: string_field(block.get("arguments")),
                result: None,
            }),
            _ => return,
        };
        self.blocks.insert(index, replacement);
    }
}

fn chunk_index(chunk: &Value) -> usize {
    chunk
        .get("index")
        .and_then(Value::as_u64)
        .and_then(|index| usize::try_from(index).ok())
        .unwrap_or(0)
}

/// DSH's readable project directory name (`projectKey(cwd)`) for a session
/// root. Ported from `dsh-session-persistence-jsonl` so the app can find the
/// web harness's own session directory without changing DSH.
fn project_key(cwd: &str) -> String {
    let mut readable = String::new();
    let mut separator_run = false;
    for unit in cwd.encode_utf16() {
        match char::from_u32(unit as u32) {
            Some('/') | Some('\\') | Some(':') => {
                if !separator_run {
                    readable.push('-');
                }
                separator_run = true;
            }
            Some(character)
                if character != '~'
                    && (character.is_ascii_alphanumeric()
                        || matches!(character, '.' | '_' | '-')) =>
            {
                readable.push(character);
                separator_run = false;
            }
            _ => {
                readable.push('~');
                readable.push_str(&format!("{unit:04X}"));
                separator_run = false;
            }
        }
    }
    let trimmed = readable.trim_start_matches('-');
    let base = if trimmed.is_empty() { "root" } else { trimmed };
    let truncated: String = base.chars().take(251).collect();
    format!("--{truncated}--")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(kind: EntryKind, id: &str) -> Entry {
        Entry {
            kind,
            id: id.to_string(),
            turn: None,
            step: None,
            time_ms: None,
            usage: None,
        }
    }

    #[test]
    fn project_key_matches_the_web_profile_layout() {
        assert_eq!(
            project_key(r"C:\Users\luisarandas\Desktop\github\vn-code"),
            "--C-Users-luisarandas-Desktop-github-vn-code--"
        );
        assert_eq!(project_key("C:"), "--C---");
        assert_eq!(project_key(""), "--root--");
    }

    #[test]
    fn only_human_and_assistant_content_is_extracted() {
        let jsonl = concat!(
            r#"{"type":"user/message","data":{"source":{"kind":"runtime-context"},"content":[{"type":"text","text":"hidden context"}]}}"#,
            "\n",
            r#"{"type":"user/message","seq":1,"data":{"id":"msg-user","source":{"kind":"user"},"content":[{"type":"text","text":"hello"},{"type":"image","attachment":{}}]}}"#,
            "\n",
            r#"{"type":"assistant/message","seq":2,"data":{"message":{"id":"msg-assistant","content":[{"type":"reasoning","text":"think"},{"type":"tool-call","id":"call-1","name":"read","arguments":"{\"file_path\":\"a\"}"},{"type":"text","text":"answer"}]}}}"#,
            "\n",
            r#"{"type":"tool/call","data":{"callId":"call-1","name":"read","arguments":"{\"file_path\":\"a\"}"}}"#,
            "\n",
            r#"{"type":"tool/result","data":{"message":{"toolCallId":"call-1","isError":false,"content":[{"type":"text","text":"contents"}]}}}"#,
            "\n",
            r#"{"type":"turn/end","data":{}}"#,
            "\n"
        );
        let entries = parse_entries(jsonl.as_bytes());
        assert_eq!(entries.len(), 4);
        assert_eq!(
            entries[0].kind,
            EntryKind::User {
                text: "hello".to_string(),
                attachments: vec![Attachment {
                    kind: AttachmentKind::Image,
                    id: None,
                    name: "Image".to_string(),
                    media_type: None,
                    bytes: None,
                    width: None,
                    height: None,
                }],
            }
        );
        assert_eq!(entries[0].id, "msg-user");
        assert_eq!(
            entries[1].kind,
            EntryKind::Thinking {
                text: "think".to_string()
            }
        );
        assert_eq!(entries[1].id, "msg-assistant");
        if let EntryKind::Tool(call) = &entries[2].kind {
            assert_eq!(call.id.as_deref(), Some("call-1"));
            assert_eq!(call.name, "read");
            assert_eq!(call.arguments, r#"{"file_path":"a"}"#);
            assert_eq!(
                call.result,
                Some(ToolResult {
                    text: "contents".to_string(),
                    is_error: false,
                })
            );
        } else {
            assert!(matches!(entries[2].kind, EntryKind::Tool(_)));
        }
        assert_eq!(
            entries[3].kind,
            EntryKind::Assistant {
                text: "answer".to_string(),
                attachments: Vec::new(),
            }
        );
        assert_eq!(entries[3].id, "msg-assistant");
    }

    #[test]
    fn a_failed_result_marks_the_call_as_failed() {
        let jsonl = concat!(
            r#"{"type":"assistant/message","data":{"message":{"content":[{"type":"tool-call","id":"c1","name":"pwsh","arguments":"{}"}]}}}"#,
            "\n",
            r#"{"type":"tool/result","data":{"error":{"code":"X"},"message":{"toolCallId":"c1","isError":true,"content":[{"type":"text","text":"nope"}]}}}"#,
            "\n"
        );
        let entries = parse_entries(jsonl.as_bytes());
        if let EntryKind::Tool(call) = &entries[0].kind {
            assert_eq!(call.state(), ToolState::Failed);
            assert!(call.result.as_ref().is_some_and(|result| result.is_error));
        } else {
            assert!(matches!(entries[0].kind, EntryKind::Tool(_)));
        }
    }

    #[test]
    fn concatenated_zstd_frames_decode_as_one_log() {
        let first = ruzstd::encoding::compress_to_vec(
            &b"{\"type\":\"user/message\",\"data\":{\"source\":{\"kind\":\"user\"},\"content\":[{\"type\":\"text\",\"text\":\"one\"}]}}\n"[..],
            ruzstd::encoding::CompressionLevel::Fastest,
        );
        let second = ruzstd::encoding::compress_to_vec(
            &b"{\"type\":\"turn/end\",\"data\":{}}\n"[..],
            ruzstd::encoding::CompressionLevel::Fastest,
        );
        let mut joined = first;
        joined.extend_from_slice(&second);
        let decoded = decode_zstd_frames(&joined);
        let entries = parse_entries(&decoded);
        assert_eq!(entries.len(), 1);
        assert_eq!(
            entries[0],
            row(
                EntryKind::User {
                    text: "one".to_string(),
                    attachments: Vec::new(),
                },
                "user"
            )
        );
    }

    #[test]
    fn compact_snapshot_stream_records_expand_into_thinking_tools_and_text() {
        let mut stream = LiveStream::default();
        stream.apply_baseline(
            &[
                json!({"type": "chunk", "time": 1, "chunk": {"type": "block-start", "index": 0, "blockType": "reasoning"}}),
                json!({"type": "reasoning-chunks", "time0": 2, "index": 0, "dt": [1], "texts": ["Think", " more"]}),
                json!({"type": "tool-call-chunks", "time0": 3, "index": 1, "dt": [1], "id": "call-1", "name": "read", "args": ["{\"path\":", "\"a\"}"]}),
                json!({"type": "text-chunks", "time0": 4, "index": 2, "dt": [1, 2], "texts": ["Hel", "lo"]}),
            ],
            Some(7),
            Some(2),
            None,
        );
        assert!(stream.is_active());
        let entries = stream.entries();
        assert_eq!(entries.len(), 3);
        assert_eq!(
            entries[0].kind,
            EntryKind::Thinking {
                text: "Think more".to_string()
            }
        );
        assert_eq!(entries[0].turn, Some(7));
        assert_eq!(entries[0].step, Some(2));
        assert_eq!(
            entries[1].kind,
            EntryKind::Tool(ToolCall {
                id: Some("call-1".to_string()),
                name: "read".to_string(),
                arguments: r#"{"path":"a"}"#.to_string(),
                result: None,
            })
        );
        assert_eq!(
            entries[2].kind,
            EntryKind::Assistant {
                text: "Hello".to_string(),
                attachments: Vec::new()
            }
        );
        assert_eq!(entries[2].id, "live-2");
    }

    #[test]
    fn live_stream_chunks_update_blocks_in_place() {
        let mut stream = LiveStream::default();
        stream.start(None, None, None);
        stream.apply_chunk(&json!({"type": "block-start", "index": 0, "blockType": "reasoning"}));
        stream.apply_chunk(&json!({"type": "reasoning-delta", "index": 0, "text": "Need "}));
        stream.apply_chunk(&json!({"type": "reasoning-delta", "index": 0, "text": "inspect"}));
        stream.apply_chunk(&json!({"type": "block-end", "index": 0, "block": {"type": "reasoning", "text": "Need inspect"}}));
        stream.apply_chunk(&json!({"type": "tool-call-delta", "index": 1, "id": "call-1", "name": "pwsh", "argumentsDelta": "{\"command\":"}));
        stream.apply_chunk(
            &json!({"type": "tool-call-delta", "index": 1, "argumentsDelta": "\"dir\"}"}),
        );
        stream.apply_chunk(&json!({"type": "block-end", "index": 1, "block": {"type": "tool-call", "id": "call-1", "name": "pwsh", "arguments": "{\"command\":\"dir\"}"}}));
        stream.apply_chunk(&json!({"type": "text-delta", "index": 2, "text": "Checking "}));
        stream.apply_chunk(&json!({"type": "text-delta", "index": 2, "text": "now."}));

        assert!(stream.is_active());
        let entries = stream.entries();
        assert_eq!(entries.len(), 3);
        assert_eq!(
            entries[0].kind,
            EntryKind::Thinking {
                text: "Need inspect".to_string()
            }
        );
        assert_eq!(
            entries[1].kind,
            EntryKind::Tool(ToolCall {
                id: Some("call-1".to_string()),
                name: "pwsh".to_string(),
                arguments: r#"{"command":"dir"}"#.to_string(),
                result: None,
            })
        );
        assert_eq!(
            entries[2].kind,
            EntryKind::Assistant {
                text: "Checking now.".to_string(),
                attachments: Vec::new(),
            }
        );
        stream.finish();
        assert!(!stream.is_active());
    }

    #[test]
    fn turns_carry_steps_usage_and_a_terminal_marker() {
        let mut entries = Vec::new();
        for event in [
            json!({"type":"turn/start","time":1000,"data":{"turn":4}}),
            json!({"type":"agent/inbox/spliced","time":1010,"data":{"target":"next-turn","inserted":[{"id":"u1","role":"user","source":{"kind":"user"},"content":[{"type":"text","text":"hello"}]}]}}),
            json!({"type":"user/message","time":1020,"data":{"id":"u1","source":{"kind":"user"},"content":[{"type":"text","text":"hello"}]}}),
            json!({"type":"assistant/message","time":1300,"data":{"turn":4,"step":1,"usage":{"inputTokens":100,"outputTokens":20,"cacheReadTokens":900,"cacheWriteTokens":0,"totalTokens":1020},"message":{"id":"a1","content":[{"type":"reasoning","text":"plan"},{"type":"text","text":"done"}]}}}),
            json!({"type":"turn/end","time":1400,"data":{"turn":4,"reason":{"kind":"completed"}}}),
        ] {
            apply_event(&mut entries, &event);
        }
        assert_eq!(entries.len(), 5);
        assert_eq!(entries[0].kind, EntryKind::TurnStart);
        assert_eq!(entries[1].turn, Some(4));
        assert_eq!(entries[1].id, "u1");
        assert_eq!(
            entries[1].kind,
            EntryKind::User {
                text: "hello".to_string(),
                attachments: Vec::new()
            }
        );
        assert_eq!(entries[2].step, Some(1));
        assert_eq!(entries[2].id, "a1");
        assert_eq!(entries[2].usage.map(|usage| usage.total()), Some(1020));
        assert_eq!(
            entries[3].kind,
            EntryKind::Assistant {
                text: "done".to_string(),
                attachments: Vec::new()
            }
        );
        assert_eq!(
            entries[4].kind,
            EntryKind::TurnEnd {
                reason: "completed".to_string()
            }
        );
        assert_eq!(entries[4].time_ms, Some(1400));
        assert_eq!(
            entries[2].usage.unwrap_or_default().cache_hit_percent(),
            Some(90)
        );
    }

    #[test]
    fn queued_human_steering_replaces_itself_until_the_message_commits() {
        let mut entries = Vec::new();
        apply_event(
            &mut entries,
            &json!({"type":"agent/inbox/spliced","time":10,"data":{"target":"next-step","inserted":[
                {"id":"u-queue","role":"user","source":{"kind":"user"},"content":[{"type":"text","text":"check the test"}]},
                {"id":"context","role":"user","source":{"kind":"runtime-context"},"content":[{"type":"text","text":"hidden"}]}
            ]}}),
        );
        assert_eq!(entries.len(), 1);
        assert_eq!(
            entries[0].kind,
            EntryKind::Queued {
                text: "check the test".to_string(),
                attachments: Vec::new()
            }
        );
        apply_event(
            &mut entries,
            &json!({"type":"agent/inbox/spliced","time":11,"data":{"target":"next-turn","inserted":[
                {"id":"u-queue","role":"user","source":{"kind":"user"},"content":[{"type":"text","text":"check the test"}]}
            ]}}),
        );
        assert_eq!(entries.len(), 1, "the same queued prompt is upserted by id");
        apply_event(
            &mut entries,
            &json!({"type":"user/message","time":12,"data":{"id":"u-queue","source":{"kind":"user"},"content":[{"type":"text","text":"check the test"}]}}),
        );
        assert_eq!(entries.len(), 1);
        assert!(matches!(entries[0].kind, EntryKind::User { .. }));
        assert_eq!(entries[0].id, "u-queue");
    }

    #[test]
    fn health_rows_track_retry_compaction_command_and_approval_lifecycles() {
        let mut entries = Vec::new();
        apply_event(
            &mut entries,
            &json!({"type":"turn/start","time":1,"data":{"turn":2}}),
        );
        apply_event(
            &mut entries,
            &json!({"type":"llm/retry","time":2,"data":{"retryId":"r1","turn":2,"step":1,"retry":2,"maxRetries":4,"delayMs":2500,"failure":{"message":"socket closed","code":"TRANSPORT"}}}),
        );
        let retry = entries
            .iter()
            .find(|entry| entry.id == "retry-r1")
            .and_then(|entry| match &entry.kind {
                EntryKind::Notice(notice) => Some(notice),
                _ => None,
            });
        assert!(retry.is_some_and(|notice| notice.level == NoticeLevel::Warning));
        assert!(retry.is_some_and(
            |notice| notice.title.contains("2/4") && notice.detail.contains("socket closed")
        ));
        apply_event(
            &mut entries,
            &json!({"type":"llm/retry-started","time":3,"data":{"retryId":"r1","turn":2,"step":1,"retry":2}}),
        );
        assert!(
            entries
                .iter()
                .find(|entry| entry.id == "retry-r1")
                .is_some_and(|entry| match &entry.kind {
                    EntryKind::Notice(notice) =>
                        notice.level == NoticeLevel::Info && notice.title.contains("started"),
                    _ => false,
                })
        );

        apply_event(
            &mut entries,
            &json!({"type":"compaction/start","time":4,"data":{"compactionId":"c1","turn":2}}),
        );
        apply_event(
            &mut entries,
            &json!({"type":"compaction/summary","time":5,"data":{"compactionId":"c1","turn":2,"summary":[{"type":"text","text":"## Handoff\n\nkept context"}]}}),
        );
        apply_event(
            &mut entries,
            &json!({"type":"compaction/end","time":6,"data":{"compactionId":"c1","turn":2}}),
        );
        assert!(
            entries
                .iter()
                .find(|entry| entry.id == "compaction-c1")
                .is_some_and(|entry| match &entry.kind {
                    EntryKind::Notice(notice) =>
                        notice.title.starts_with("Compaction complete")
                            && notice.detail.contains("kept context"),
                    _ => false,
                })
        );

        apply_event(
            &mut entries,
            &json!({"type":"command/run","time":7,"data":{"commandId":"cmd1","name":"permission","args":" danger-full-access"}}),
        );
        apply_event(
            &mut entries,
            &json!({"type":"command/done","time":8,"data":{"commandId":"cmd1","kind":"success","text":"preset danger-full-access"}}),
        );
        assert!(
            entries
                .iter()
                .find(|entry| entry.id == "command-cmd1")
                .is_some_and(|entry| match &entry.kind {
                    EntryKind::Notice(notice) =>
                        notice.title.contains("/permission") && notice.detail.contains("preset"),
                    _ => false,
                })
        );

        apply_event(
            &mut entries,
            &json!({"type":"approval/asked","time":9,"data":{"id":"ap1","toolName":"pwsh","reason":"needs network"}}),
        );
        apply_event(
            &mut entries,
            &json!({"type":"approval/decided","time":10,"data":{"id":"ap1","outcome":"denied"}}),
        );
        assert!(
            entries
                .iter()
                .find(|entry| entry.id == "approval-ap1")
                .is_some_and(|entry| match &entry.kind {
                    EntryKind::Notice(notice) =>
                        notice.level == NoticeLevel::Warning && notice.detail.contains("denied"),
                    _ => false,
                })
        );
    }

    #[test]
    fn attachments_keep_their_kind_name_and_size() {
        let mut entries = Vec::new();
        apply_event(
            &mut entries,
            &json!({"type":"user/message","data":{"id":"u1","source":{"kind":"user"},"content":[
                {"type":"text","text":"look at this"},
                {"type":"image","attachment":{"attachmentId":"sha256:abc","mediaType":"image/png","width":1197,"height":264,"bytes":59962,"name":"Screenshot.png"}},
                {"type":"file","attachment":{"attachmentId":"sha256:def","mediaType":"application/pdf","bytes":140191,"name":"report.pdf"}}
            ]}}),
        );
        let EntryKind::User { text, attachments } = &entries[0].kind else {
            assert!(matches!(entries[0].kind, EntryKind::User { .. }));
            return;
        };
        assert_eq!(text, "look at this");
        assert_eq!(attachments.len(), 2);
        assert_eq!(attachments[0].kind, AttachmentKind::Image);
        assert_eq!(attachments[0].name, "Screenshot.png");
        assert_eq!(attachments[0].width, Some(1197));
        assert_eq!(attachments[0].id.as_deref(), Some("sha256:abc"));
        assert_eq!(attachments[1].kind, AttachmentKind::File);
        assert_eq!(attachments[1].bytes, Some(140191));
    }
}
