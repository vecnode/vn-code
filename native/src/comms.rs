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
pub(crate) enum Entry {
    /// A human message (`source.kind == "user"`).
    User {
        /// The durable message id, used as the entry's provenance id.
        id: String,
        /// The visible prompt text.
        text: String,
    },
    /// Visible assistant text.
    Assistant {
        /// The durable message id this block belongs to.
        id: String,
        /// The visible answer text.
        text: String,
    },
    /// The model's reasoning, shown as a collapsible Think row.
    Thinking {
        /// The durable message id this block belongs to.
        id: String,
        /// The reasoning text.
        text: String,
    },
    /// One tool call, including its arguments and eventual result.
    Tool(ToolCall),
}

impl Entry {
    /// The durable id shown under the row: the user message id, the assistant
    /// message id (shared by its text/reasoning blocks), or the tool call id.
    pub(crate) fn id(&self) -> &str {
        match self {
            Self::User { id, .. } | Self::Assistant { id, .. } | Self::Thinking { id, .. } => id,
            Self::Tool(call) => call.id.as_deref().unwrap_or(""),
        }
    }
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
/// reader and the live web-attach frame reader.
pub(crate) fn apply_event(entries: &mut Vec<Entry>, event: &Value) {
    match event.get("type").and_then(Value::as_str) {
        Some("user/message") => {
            let kind = event.pointer("/data/source/kind").and_then(Value::as_str);
            if kind != Some("user") {
                return;
            }
            let text = text_blocks(event.pointer("/data/content"));
            if !text.trim().is_empty() {
                entries.push(Entry::User {
                    id: non_empty(event.pointer("/data/id"))
                        .unwrap_or_else(|| event_id(event, "user")),
                    text,
                });
            }
        }
        Some("assistant/message") => {
            let Some(blocks) = event
                .pointer("/data/message/content")
                .and_then(Value::as_array)
            else {
                return;
            };
            let message_id = non_empty(event.pointer("/data/message/id"))
                .unwrap_or_else(|| event_id(event, "assistant"));
            for block in blocks {
                match block.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        if let Some(text) = block.get("text").and_then(Value::as_str)
                            && !text.trim().is_empty()
                        {
                            entries.push(Entry::Assistant {
                                id: message_id.clone(),
                                text: text.to_string(),
                            });
                        }
                    }
                    Some("reasoning") => {
                        if let Some(text) = block.get("text").and_then(Value::as_str)
                            && !text.trim().is_empty()
                        {
                            entries.push(Entry::Thinking {
                                id: message_id.clone(),
                                text: text.to_string(),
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
                    ),
                    _ => {}
                }
            }
        }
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
            let Some(Entry::Tool(call)) = entries.iter_mut().find(
                |entry| matches!(entry, Entry::Tool(call) if call.id.as_deref() == Some(call_id)),
            ) else {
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
        _ => {}
    }
    trim_entries(entries);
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

fn upsert_tool(entries: &mut Vec<Entry>, call: ToolCall) {
    if let Some(id) = call.id.as_deref()
        && let Some(Entry::Tool(existing)) = entries.iter_mut().find(
            |entry| matches!(entry, Entry::Tool(existing) if existing.id.as_deref() == Some(id)),
        )
    {
        if !call.name.trim().is_empty() {
            existing.name = call.name;
        }
        if !call.arguments.is_empty() {
            existing.arguments = call.arguments;
        }
        return;
    }
    if call.id.is_none() && call.name.trim().is_empty() && call.arguments.is_empty() {
        return;
    }
    entries.push(Entry::Tool(call));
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
    }

    /// Start a new live attempt, discarding the previous one.
    pub(crate) fn start(&mut self) {
        self.blocks.clear();
        self.active = true;
    }

    /// The stream ended; the durable assistant message is next.
    pub(crate) fn finish(&mut self) {
        self.active = false;
    }

    /// Fold the compact opening baseline of an in-progress attempt.
    pub(crate) fn apply_baseline(&mut self, records: &[Value]) {
        self.blocks.clear();
        self.active = true;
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
                StreamBlock::Text(text) if !text.trim().is_empty() => Some(Entry::Assistant {
                    id: format!("live-{index}"),
                    text: text.clone(),
                }),
                StreamBlock::Thinking(text) if !text.trim().is_empty() => Some(Entry::Thinking {
                    id: format!("live-{index}"),
                    text: text.clone(),
                }),
                StreamBlock::Tool(call)
                    if !call.name.trim().is_empty() || !call.arguments.is_empty() =>
                {
                    let mut call = call.clone();
                    if call.id.is_none() {
                        call.id = Some(format!("live-{index}"));
                    }
                    Some(Entry::Tool(call))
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
            entries[0],
            Entry::User {
                id: "msg-user".to_string(),
                text: "hello".to_string()
            }
        );
        assert_eq!(
            entries[1],
            Entry::Thinking {
                id: "msg-assistant".to_string(),
                text: "think".to_string()
            }
        );
        if let Entry::Tool(call) = &entries[2] {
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
            assert!(matches!(entries[2], Entry::Tool(_)));
        }
        assert_eq!(
            entries[3],
            Entry::Assistant {
                id: "msg-assistant".to_string(),
                text: "answer".to_string()
            }
        );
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
        if let Entry::Tool(call) = &entries[0] {
            assert_eq!(call.state(), ToolState::Failed);
            assert!(call.result.as_ref().is_some_and(|result| result.is_error));
        } else {
            assert!(matches!(entries[0], Entry::Tool(_)));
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
            Entry::User {
                id: "user".to_string(),
                text: "one".to_string()
            }
        );
    }

    #[test]
    fn compact_snapshot_stream_records_expand_into_thinking_tools_and_text() {
        let mut stream = LiveStream::default();
        stream.apply_baseline(&[
            json!({"type": "chunk", "time": 1, "chunk": {"type": "block-start", "index": 0, "blockType": "reasoning"}}),
            json!({"type": "reasoning-chunks", "time0": 2, "index": 0, "dt": [1], "texts": ["Think", " more"]}),
            json!({"type": "tool-call-chunks", "time0": 3, "index": 1, "dt": [1], "id": "call-1", "name": "read", "args": ["{\"path\":", "\"a\"}"]}),
            json!({"type": "text-chunks", "time0": 4, "index": 2, "dt": [1, 2], "texts": ["Hel", "lo"]}),
        ]);
        assert!(stream.is_active());
        assert_eq!(
            stream.entries(),
            vec![
                Entry::Thinking {
                    id: "live-0".to_string(),
                    text: "Think more".to_string()
                },
                Entry::Tool(ToolCall {
                    id: Some("call-1".to_string()),
                    name: "read".to_string(),
                    arguments: r#"{"path":"a"}"#.to_string(),
                    result: None,
                }),
                Entry::Assistant {
                    id: "live-2".to_string(),
                    text: "Hello".to_string()
                },
            ]
        );
    }

    #[test]
    fn live_stream_chunks_update_blocks_in_place() {
        let mut stream = LiveStream::default();
        stream.start();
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
        assert_eq!(
            stream.entries(),
            vec![
                Entry::Thinking {
                    id: "live-0".to_string(),
                    text: "Need inspect".to_string()
                },
                Entry::Tool(ToolCall {
                    id: Some("call-1".to_string()),
                    name: "pwsh".to_string(),
                    arguments: r#"{"command":"dir"}"#.to_string(),
                    result: None,
                }),
                Entry::Assistant {
                    id: "live-2".to_string(),
                    text: "Checking now.".to_string()
                },
            ]
        );
        stream.finish();
        assert!(!stream.is_active());
    }
}
