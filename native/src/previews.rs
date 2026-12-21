//! Decode read-only image attachments off the egui frame thread.
//!
//! DSH stores a message image as a content-addressed object under
//! `<DSH_HOME>/attachments/v1/objects/<first two hex>/<sha256>`. The
//! transcript already carries the id, media type and dimensions; this worker
//! only turns the bytes into a bounded RGBA thumbnail. The UI thread polls the
//! channel and uploads a texture when one arrives, so a large image never
//! stalls a repaint.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};

use eframe::egui;

const MAX_PREVIEW_WIDTH: u32 = 360;
const MAX_PREVIEW_HEIGHT: u32 = 220;

/// One preview result delivered to the frame thread.
pub(crate) enum Event {
    /// A decoded thumbnail in straight RGBA8 row order.
    Loaded {
        id: String,
        width: u32,
        height: u32,
        pixels: Arc<Vec<u8>>,
    },
    /// The object is missing, unreadable, or not an image this build decodes.
    Failed { id: String },
}

/// The background decoder for attached images. One thread serves every
/// requested id and owns all file reads and image decoding.
pub(crate) struct PreviewWorker {
    commands: Sender<Command>,
    events: Receiver<Event>,
    thread: Option<JoinHandle<()>>,
    cancelled: Arc<AtomicBool>,
}

enum Command {
    Load(String),
    Shutdown,
}

impl PreviewWorker {
    /// Start the worker. With no DSH home every request is answered `Failed`
    /// without touching the disk.
    pub(crate) fn spawn(home: Option<PathBuf>, ctx: egui::Context) -> Self {
        let (command_tx, command_rx) = mpsc::channel();
        let (event_tx, event_rx) = mpsc::channel();
        let cancelled = Arc::new(AtomicBool::new(false));
        let worker_cancelled = cancelled.clone();
        let thread = thread::Builder::new()
            .name("vn-code-comms-previews".to_string())
            .spawn(move || run_worker(home, &command_rx, &event_tx, &worker_cancelled, ctx))
            .ok();
        Self {
            commands: command_tx,
            events: event_rx,
            thread,
            cancelled,
        }
    }

    /// Ask for one attachment thumbnail. This is a channel send only; it never
    /// waits for the decoder.
    pub(crate) fn request(&self, id: &str) {
        let _ = self.commands.send(Command::Load(id.to_string()));
    }

    /// Poll one finished preview without blocking.
    pub(crate) fn try_recv(&self) -> Option<Event> {
        self.events.try_recv().ok()
    }
}

impl Drop for PreviewWorker {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Relaxed);
        let _ = self.commands.send(Command::Shutdown);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn run_worker(
    home: Option<PathBuf>,
    commands: &Receiver<Command>,
    events: &Sender<Event>,
    cancelled: &AtomicBool,
    ctx: egui::Context,
) {
    while let Ok(command) = commands.recv() {
        let Command::Load(id) = command else {
            break;
        };
        if cancelled.load(Ordering::Relaxed) {
            break;
        }
        let event = match &home {
            Some(home) => decode(home, &id).unwrap_or(Event::Failed { id }),
            None => Event::Failed { id },
        };
        if cancelled.load(Ordering::Relaxed) {
            break;
        }
        let _ = events.send(event);
        ctx.request_repaint();
    }
}

fn decode(home: &Path, id: &str) -> Option<Event> {
    let hex = id.strip_prefix("sha256:")?;
    if hex.len() != 64 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let path = home
        .join("attachments")
        .join("v1")
        .join("objects")
        .join(&hex[..2])
        .join(hex);
    let bytes = std::fs::read(path).ok()?;
    let image = image::load_from_memory(&bytes).ok()?;
    let thumbnail = image.thumbnail(MAX_PREVIEW_WIDTH, MAX_PREVIEW_HEIGHT);
    let rgba = thumbnail.to_rgba8();
    let (width, height) = (rgba.width(), rgba.height());
    if width == 0 || height == 0 {
        return None;
    }
    Some(Event::Loaded {
        id: id.to_string(),
        width,
        height,
        pixels: Arc::new(rgba.into_raw()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_sha256_attachment_ids_resolve_to_object_paths() {
        let hex = "a".repeat(64);
        let image = decode(Path::new("missing-home"), &format!("sha256:{hex}"));
        assert!(image.is_none());
        assert!(decode(Path::new("missing-home"), "sha256:..").is_none());
        assert!(decode(Path::new("missing-home"), "http://example.test/x.png").is_none());
    }
}
