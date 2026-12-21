//! Live Comms: follow the running web harness's current conversation through
//! the release SDK's optional web-attach adapter.
//!
//! The web harness owns the real-time chat state (durable events plus the
//! process-local assistant stream). This worker connects with the launch token
//! the web worker captured in memory, follows the most recently active
//! conversation for this checkout, and forwards every `session/follow` frame to
//! the window. While a follow is open it polls `session/list` and switches to a
//! newer conversation when the person starts one in the web profile. It never
//! logs or writes the token.

use std::sync::mpsc::{self, Receiver, SendError, Sender};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use deepseek_harness_sdk::{AttachClient, AttachConfig, FollowOptions, SessionSummary};
use egui::Context;
use serde_json::Value;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::time::MissedTickBehavior;

/// How often the follower checks whether a newer conversation is active.
const SESSION_POLL_INTERVAL: Duration = Duration::from_millis(750);

/// A command from the window to the live Comms worker.
pub(crate) enum Command {
    /// Attach to this loopback web harness with its in-memory launch token.
    Configure { base_url: String, token: String },
    /// Stop following and wait for a new configure.
    Disconnect,
    /// Stop the worker thread.
    Shutdown,
}

/// An event from the live Comms worker to the window.
pub(crate) enum Event {
    /// The follow stream is open on this session.
    Connected {
        session_id: String,
        workspace: Option<String>,
    },
    /// One raw `session/follow` frame (snapshot, durable event, or assistant stream).
    Frame { frame: Value },
    /// The sessions this attached app can currently see (`session/list`).
    Access { sessions: Vec<SessionSummary> },
    /// The client is attached, but this checkout has no conversation yet.
    Waiting,
    /// The attach failed or the stream ended.
    Error { message: String },
    /// The worker released the web harness.
    Disconnected,
}

/// The window's handle to the live Comms worker.
pub(crate) struct AttachWorker {
    commands: UnboundedSender<Command>,
    /// The event receiver the window polls each frame.
    pub(crate) events: Receiver<Event>,
    thread: Option<JoinHandle<()>>,
}

impl AttachWorker {
    /// Start the worker thread and its own Tokio runtime.
    pub(crate) fn spawn(ctx: Context) -> Self {
        let (command_tx, command_rx) = unbounded_channel();
        let (event_tx, event_rx) = mpsc::channel();
        let thread = thread::spawn(move || run_worker(command_rx, event_tx, ctx));
        Self {
            commands: command_tx,
            events: event_rx,
            thread: Some(thread),
        }
    }

    /// Send a command without blocking. Returns `false` only if the worker
    /// thread has exited.
    pub(crate) fn send(&self, command: Command) -> bool {
        self.commands.send(command).is_ok()
    }
}

impl Drop for AttachWorker {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::Shutdown);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Every attach event wakes the egui frame immediately so streamed deltas do
/// not wait for the app's periodic fallback poll.
struct EventSink {
    events: Sender<Event>,
    ctx: Context,
}

impl EventSink {
    fn send(&self, event: Event) -> Result<(), SendError<Event>> {
        let result = self.events.send(event);
        self.ctx.request_repaint();
        result
    }
}

fn run_worker(commands: UnboundedReceiver<Command>, events: Sender<Event>, ctx: Context) {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            let _ = events.send(Event::Error {
                message: format!("cannot build the Comms attach thread: {error}"),
            });
            ctx.request_repaint();
            return;
        }
    };
    let events = EventSink { events, ctx };
    runtime.block_on(run(commands, events));
}

async fn run(mut commands: UnboundedReceiver<Command>, events: EventSink) {
    let cwd = crate::web_worker::repository_root().map(|root| root.to_string_lossy().into_owned());
    let mut config: Option<(String, String)> = None;

    loop {
        if config.is_none() {
            match commands.recv().await {
                Some(Command::Configure { base_url, token }) => {
                    config = Some((base_url, token));
                }
                Some(Command::Disconnect) => {
                    let _ = events.send(Event::Disconnected);
                }
                Some(Command::Shutdown) | None => return,
            }
            continue;
        }
        let Some((base_url, token)) = config.clone() else {
            continue;
        };

        let client = match AttachClient::connect(
            AttachConfig::new(base_url, token).with_request_timeout(Duration::from_secs(20)),
        )
        .await
        {
            Ok(client) => client,
            Err(error) => {
                let _ = events.send(Event::Error {
                    message: format!("web attach: {error}"),
                });
                config = None;
                continue;
            }
        };

        // The highest update time seen across the sessions in scope. A newer
        // value while a follow is open means a different conversation became
        // active; our own followed session moving forward only raises this bar.
        let mut watermark = 0u64;
        let mut desired: Option<String> = None;
        let mut waiting = false;

        'connected: loop {
            let sessions = match client.list_sessions().await {
                Ok(sessions) => sessions,
                Err(error) => {
                    let _ = events.send(Event::Error {
                        message: format!("web attach session list: {error}"),
                    });
                    config = None;
                    break 'connected;
                }
            };
            let _ = events.send(Event::Access {
                sessions: sessions.clone(),
            });
            watermark = watermark.max(scope_activity(&sessions, cwd.as_deref()));

            if let Some(id) = desired.as_deref()
                && !sessions.iter().any(|session| session.session_id == id)
            {
                desired = None;
            }
            let target = desired
                .take()
                .or_else(|| choose_session(&sessions, cwd.as_deref()));
            let Some(session_id) = target else {
                if !waiting {
                    let _ = events.send(Event::Waiting);
                    waiting = true;
                }
                let mut delay = tokio::time::interval(SESSION_POLL_INTERVAL);
                delay.set_missed_tick_behavior(MissedTickBehavior::Skip);
                delay.tick().await;
                tokio::select! {
                    command = commands.recv() => match command {
                        Some(Command::Configure { base_url, token }) => {
                            config = Some((base_url, token));
                            break 'connected;
                        }
                        Some(Command::Disconnect) => {
                            config = None;
                            let _ = events.send(Event::Disconnected);
                            break 'connected;
                        }
                        Some(Command::Shutdown) | None => return,
                    },
                    _ = delay.tick() => continue 'connected,
                }
            };
            waiting = false;

            let mut follow = match client
                .follow_session(
                    &session_id,
                    FollowOptions::default()
                        .with_assistant_stream(true)
                        .with_max_messages(500),
                )
                .await
            {
                Ok(follow) => follow,
                Err(error) => {
                    let _ = events.send(Event::Error {
                        message: format!("web attach follow: {error}"),
                    });
                    config = None;
                    break 'connected;
                }
            };
            let workspace = sessions
                .iter()
                .find(|session| session.session_id == session_id)
                .and_then(|session| session.cwd.clone());
            let _ = events.send(Event::Connected {
                session_id: session_id.clone(),
                workspace,
            });

            let mut ticker = tokio::time::interval(SESSION_POLL_INTERVAL);
            ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
            ticker.tick().await;

            let mut leave_client = false;
            loop {
                tokio::select! {
                    command = commands.recv() => match command {
                        Some(Command::Configure { base_url, token }) => {
                            config = Some((base_url, token));
                            leave_client = true;
                            break;
                        }
                        Some(Command::Disconnect) => {
                            config = None;
                            let _ = events.send(Event::Disconnected);
                            leave_client = true;
                            break;
                        }
                        Some(Command::Shutdown) | None => {
                            let _ = follow.cancel().await;
                            return;
                        }
                    },
                    frame = follow.next() => match frame {
                        Ok(Some(frame)) => {
                            if events.send(Event::Frame { frame }).is_err() {
                                let _ = follow.cancel().await;
                                return;
                            }
                        }
                        Ok(None) => {
                            let _ = events.send(Event::Error {
                                message: "web attach: the session follow stream ended".to_string(),
                            });
                            desired = Some(session_id.clone());
                            break;
                        }
                        Err(error) => {
                            let _ = events.send(Event::Error {
                                message: format!("web attach stream: {error}"),
                            });
                            desired = Some(session_id.clone());
                            break;
                        }
                    },
                    _ = ticker.tick() => {
                        match client.list_sessions().await {
                            Ok(sessions) => {
                                let _ = events.send(Event::Access {
                                    sessions: sessions.clone(),
                                });
                                let previous = watermark;
                                watermark = watermark
                                    .max(scope_activity(&sessions, cwd.as_deref()));
                                if let Some(next) =
                                    switch_target(&sessions, cwd.as_deref(), &session_id, previous)
                                {
                                    desired = Some(next);
                                    break;
                                }
                            }
                            Err(_) => {
                                // A failed list poll must not kill a healthy follow.
                                // The next tick retries while frames keep flowing.
                            }
                        }
                    }
                }
            }
            let _ = follow.cancel().await;
            if leave_client {
                break 'connected;
            }
        }
    }
}

/// Pick the conversation pool for this checkout. Prefer this checkout's own
/// sessions, exclude blank chats when a used conversation exists, and prefer
/// root conversations over subagents so the follower stays on the chat the
/// person actually sees in the web profile.
fn scoped_sessions<'a>(
    sessions: &'a [SessionSummary],
    cwd: Option<&str>,
) -> Vec<&'a SessionSummary> {
    let matching: Vec<&SessionSummary> = match cwd {
        Some(cwd) => sessions
            .iter()
            .filter(|session| session.cwd.as_deref() == Some(cwd))
            .collect(),
        None => Vec::new(),
    };
    let base: Vec<&SessionSummary> = if matching.is_empty() {
        sessions.iter().collect()
    } else {
        matching
    };
    let used: Vec<&SessionSummary> = base
        .iter()
        .copied()
        .filter(|session| !session.blank)
        .collect();
    let pool = if used.is_empty() { base } else { used };
    let roots: Vec<&SessionSummary> = pool
        .iter()
        .copied()
        .filter(|session| session.parent_session_id.is_none())
        .collect();
    if roots.is_empty() { pool } else { roots }
}

/// The most recently updated conversation in scope.
fn choose_session(sessions: &[SessionSummary], cwd: Option<&str>) -> Option<String> {
    scoped_sessions(sessions, cwd)
        .into_iter()
        .max_by_key(|session| (session.updated_at, session.running))
        .map(|session| session.session_id.clone())
}

/// The highest activity timestamp in the current conversation pool.
fn scope_activity(sessions: &[SessionSummary], cwd: Option<&str>) -> u64 {
    scoped_sessions(sessions, cwd)
        .into_iter()
        .map(|session| session.updated_at)
        .max()
        .unwrap_or(0)
}

/// Return a different session when it has become newer than the watermark.
/// A disappeared followed session also switches to the latest remaining one.
fn switch_target(
    sessions: &[SessionSummary],
    cwd: Option<&str>,
    current_id: &str,
    watermark: u64,
) -> Option<String> {
    let scoped = scoped_sessions(sessions, cwd);
    let latest = scoped
        .iter()
        .copied()
        .max_by_key(|session| (session.updated_at, session.running))?;
    let current_exists = scoped
        .iter()
        .any(|session| session.session_id == current_id);
    if !current_exists || (latest.session_id != current_id && latest.updated_at > watermark) {
        Some(latest.session_id.clone())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str, cwd: Option<&str>, running: bool, updated_at: u64) -> SessionSummary {
        serde_json::from_value(serde_json::json!({
            "sessionId": id,
            "updatedAt": updated_at,
            "running": running,
            "cwd": cwd,
            "agentAvailable": true
        }))
        .unwrap_or_else(|_| unreachable!("the test session fixture is valid"))
    }

    #[test]
    fn the_newest_matching_conversation_wins() {
        let sessions = vec![
            session("old", Some("C:\\work\\vn-code"), false, 10),
            session("running", Some("C:\\work\\vn-code"), true, 5),
            session("newer", Some("C:\\work\\vn-code"), false, 20),
            session("other", Some("C:\\work\\other"), true, 99),
        ];
        assert_eq!(
            choose_session(&sessions, Some("C:\\work\\vn-code")).as_deref(),
            Some("newer")
        );
    }

    #[test]
    fn another_checkout_is_used_only_when_this_one_has_no_session() {
        let sessions = vec![session("other", Some("C:\\work\\other"), false, 5)];
        assert_eq!(
            choose_session(&sessions, Some("C:\\work\\vn-code")).as_deref(),
            Some("other")
        );
    }

    #[test]
    fn blank_chats_and_subagents_do_not_steal_the_follow() {
        let mut blank = session("blank", Some("C:\\work\\vn-code"), true, 999);
        blank.blank = true;
        let mut child = session("child", Some("C:\\work\\vn-code"), true, 998);
        child.parent_session_id = Some("root".to_string());
        let root = session("root", Some("C:\\work\\vn-code"), false, 10);
        let sessions = vec![root, blank, child];
        assert_eq!(
            choose_session(&sessions, Some("C:\\work\\vn-code")).as_deref(),
            Some("root")
        );
    }

    #[test]
    fn a_newer_conversation_becomes_the_follow_target() {
        let cwd = "C:\\work\\vn-code";
        let mut sessions = vec![
            session("a", Some(cwd), true, 100),
            session("b", Some(cwd), false, 90),
        ];
        assert_eq!(scope_activity(&sessions, Some(cwd)), 100);
        assert_eq!(switch_target(&sessions, Some(cwd), "a", 100), None);

        sessions[1].updated_at = 150;
        sessions[1].running = true;
        assert_eq!(
            switch_target(&sessions, Some(cwd), "a", 100).as_deref(),
            Some("b")
        );
        assert_eq!(switch_target(&sessions, Some(cwd), "b", 150), None);

        sessions[0].updated_at = 180;
        assert_eq!(
            switch_target(&sessions, Some(cwd), "b", 150).as_deref(),
            Some("a")
        );
        assert_eq!(
            switch_target(&sessions[1..], Some(cwd), "gone", 180).as_deref(),
            Some("b")
        );
    }
}
