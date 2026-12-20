//! The Comms reader: the current web session's human and assistant messages,
//! read from the web profile's append-only session log on a worker thread.
//!
//! The Rust DSH SDK speaks only the headless `sdk` profile over stdio and has
//! no history query. The web harness writes its durable chat events to
//! `<DSH_HOME>/sessions/--<project-key>--/<session-id>/session.vN.jsonl.zstd`;
//! this module follows the newest such log for the checkout's workspace and
//! extracts the user and assistant text. Decompression and file I/O stay off
//! the egui frame thread.

use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};
use std::time::SystemTime;

use serde_json::Value;
use vn_platform::paths::Paths;

/// Keep the modal's message list bounded; the latest messages are the ones a
/// chat window shows.
const MESSAGE_LIMIT: usize = 500;

/// Who wrote one message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Role {
    /// A human message (`source.kind == "user"`).
    User,
    /// Visible assistant text (reasoning and tool calls are not shown).
    Assistant,
}

/// One message shown in the Comms modal.
#[derive(Debug, Clone)]
pub(crate) struct Message {
    /// The author.
    pub(crate) role: Role,
    /// The visible text.
    pub(crate) text: String,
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
        /// The visible messages, oldest first.
        messages: Vec<Message>,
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
        messages: parse_messages(&bytes),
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

/// Extract the visible user/assistant text from the session JSONL. Runtime
/// context, system reminders, reasoning, tool calls and tool results are not
/// chat messages and are skipped.
fn parse_messages(jsonl: &[u8]) -> Vec<Message> {
    let mut messages = Vec::new();
    for line in jsonl.split(|byte| *byte == b'\n') {
        if line.is_empty() {
            continue;
        }
        let Ok(event) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        if let Some(message) = message_from_event(&event) {
            messages.push(message);
        }
    }
    if messages.len() > MESSAGE_LIMIT {
        let drop = messages.len() - MESSAGE_LIMIT;
        messages.drain(..drop);
    }
    messages
}

/// One chat message from a durable session event, if the event is a human
/// prompt or visible assistant text. Shared by the session-log reader and the
/// live web-attach frame reader so the two views cannot drift.
pub(crate) fn message_from_event(event: &Value) -> Option<Message> {
    match event.get("type").and_then(Value::as_str) {
        Some("user/message") => {
            let kind = event.pointer("/data/source/kind").and_then(Value::as_str);
            if kind != Some("user") {
                return None;
            }
            let text = text_blocks(event.pointer("/data/content"));
            (!text.trim().is_empty()).then_some(Message {
                role: Role::User,
                text,
            })
        }
        Some("assistant/message") => {
            let text = text_blocks(event.pointer("/data/message/content"));
            (!text.trim().is_empty()).then_some(Message {
                role: Role::Assistant,
                text,
            })
        }
        _ => None,
    }
}

/// Append the text carried by one assistant stream chunk. Chunk families that
/// are not visible text (reasoning, tool calls) are ignored here; the raw
/// frames remain available from the SDK's attach stream.
pub(crate) fn append_chunk_text(text: &mut String, chunk: &Value) {
    if chunk.get("type").and_then(Value::as_str) != Some("text-chunks") {
        return;
    }
    let Some(parts) = chunk.get("texts").and_then(Value::as_array) else {
        return;
    };
    for part in parts {
        if let Some(part) = part.as_str() {
            text.push_str(part);
        }
    }
}

/// Text accumulated from an `assistantStream.activeAttempt.stream` baseline.
pub(crate) fn stream_text(entries: &[Value]) -> String {
    let mut text = String::new();
    for entry in entries {
        let chunk = entry.get("chunk").unwrap_or(entry);
        append_chunk_text(&mut text, chunk);
    }
    text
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
    fn only_human_and_visible_assistant_text_is_extracted() {
        let jsonl = concat!(
            r#"{"type":"user/message","data":{"source":{"kind":"runtime-context"},"content":[{"type":"text","text":"hidden context"}]}}"#,
            "\n",
            r#"{"type":"user/message","data":{"source":{"kind":"user"},"content":[{"type":"text","text":"hello"},{"type":"image","attachment":{}}]}}"#,
            "\n",
            r#"{"type":"assistant/message","data":{"message":{"content":[{"type":"reasoning","text":"think"},{"type":"text","text":"answer"}]}}}"#,
            "\n",
            r#"{"type":"assistant/message","data":{"message":{"content":[{"type":"tool-call","name":"read"}]}}}"#,
            "\n",
            r#"{"type":"turn/end","data":{}}"#,
            "\n"
        );
        let messages = parse_messages(jsonl.as_bytes());
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, Role::User);
        assert_eq!(messages[0].text, "hello");
        assert_eq!(messages[1].role, Role::Assistant);
        assert_eq!(messages[1].text, "answer");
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
        let messages = parse_messages(&decoded);
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].text, "one");
    }
}
