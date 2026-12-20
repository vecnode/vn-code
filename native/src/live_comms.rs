//! Live Comms: follow the running web harness's current session through the
//! SDK's optional web-attach adapter.
//!
//! The web harness owns the real-time chat state (durable events plus the
//! process-local assistant stream). This worker connects with the launch token
//! the web worker captured in memory, picks the most recently active session
//! for this checkout, and forwards every `session/follow` frame to the window.
//! It never logs or writes the token.

use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use deepseek_harness_sdk::{AttachClient, AttachConfig, FollowOptions, SessionSummary};
use serde_json::Value;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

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
    Connected { session_id: String },
    /// One raw `session/follow` frame (snapshot, durable event, or assistant stream).
    Frame { frame: Value },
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
    pub(crate) fn spawn() -> Self {
        let (command_tx, command_rx) = unbounded_channel();
        let (event_tx, event_rx) = mpsc::channel();
        let thread = thread::spawn(move || run_worker(command_rx, event_tx));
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

fn run_worker(commands: UnboundedReceiver<Command>, events: Sender<Event>) {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            let _ = events.send(Event::Error {
                message: format!("cannot build the Comms attach thread: {error}"),
            });
            return;
        }
    };
    runtime.block_on(run(commands, events));
}

async fn run(mut commands: UnboundedReceiver<Command>, events: Sender<Event>) {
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

        let mut client = match AttachClient::connect(AttachConfig {
            base_url,
            token,
            request_timeout: Some(Duration::from_secs(20)),
        })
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
        let sessions = match client.list_sessions().await {
            Ok(sessions) => sessions,
            Err(error) => {
                let _ = events.send(Event::Error {
                    message: format!("web attach session list: {error}"),
                });
                config = None;
                continue;
            }
        };
        let Some(session_id) = choose_session(&sessions, cwd.as_deref()) else {
            let _ = events.send(Event::Error {
                message: "web attach: no session for this checkout yet".to_string(),
            });
            config = None;
            continue;
        };
        let mut follow = match client
            .follow_session(
                &session_id,
                FollowOptions {
                    assistant_stream: true,
                    max_messages: Some(500),
                },
            )
            .await
        {
            Ok(follow) => follow,
            Err(error) => {
                let _ = events.send(Event::Error {
                    message: format!("web attach follow: {error}"),
                });
                config = None;
                continue;
            }
        };
        let _ = events.send(Event::Connected {
            session_id: session_id.clone(),
        });

        loop {
            tokio::select! {
                command = commands.recv() => match command {
                    Some(Command::Configure { base_url, token }) => {
                        config = Some((base_url, token));
                        break;
                    }
                    Some(Command::Disconnect) => {
                        config = None;
                        let _ = events.send(Event::Disconnected);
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
                        config = None;
                        break;
                    }
                    Err(error) => {
                        let _ = events.send(Event::Error {
                            message: format!("web attach stream: {error}"),
                        });
                        config = None;
                        break;
                    }
                }
            }
        }
        let _ = follow.cancel().await;
    }
}

/// Prefer the most recently active session in this checkout; fall back to the
/// overall newest session only when this checkout has none.
fn choose_session(sessions: &[SessionSummary], cwd: Option<&str>) -> Option<String> {
    let prefer = |list: Vec<&SessionSummary>| -> Option<String> {
        list.into_iter()
            .max_by_key(|session| (session.running, session.updated_at))
            .map(|session| session.session_id.clone())
    };
    let matching: Vec<&SessionSummary> = match cwd {
        Some(cwd) => sessions
            .iter()
            .filter(|session| session.cwd.as_deref() == Some(cwd))
            .collect(),
        None => Vec::new(),
    };
    if let Some(id) = prefer(matching) {
        return Some(id);
    }
    prefer(sessions.iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str, cwd: Option<&str>, running: bool, updated_at: u64) -> SessionSummary {
        SessionSummary {
            session_id: id.to_string(),
            updated_at,
            running,
            blank: false,
            cwd: cwd.map(str::to_string),
            parent_session_id: None,
            origin: None,
            agent_available: true,
            format_status: None,
            projections: None,
        }
    }

    #[test]
    fn the_most_recent_matching_session_wins() {
        let sessions = vec![
            session("old", Some("C:\\work\\vn-code"), false, 10),
            session("running", Some("C:\\work\\vn-code"), true, 5),
            session("newer", Some("C:\\work\\vn-code"), false, 20),
            session("other", Some("C:\\work\\other"), true, 99),
        ];
        assert_eq!(
            choose_session(&sessions, Some("C:\\work\\vn-code")).as_deref(),
            Some("running")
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
}
