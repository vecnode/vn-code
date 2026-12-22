//! The native companion for the vn-code plugin pack.
//!
//! It is a separate, optional consumer of the pack's DSH workflow: a pure-safe
//! Rust desktop window built on `vn-core`, with the web harness child owned by
//! a dedicated supervisor thread. The Node plugin pack's install target is
//! untouched.
//!
//! The launcher never runs on the egui frame thread. The window sends commands
//! to the supervisor and polls bounded events; see `web_worker.rs`.

#![forbid(unsafe_code)]
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod comms;
mod live_comms;
mod look;
mod previews;
mod profile;
mod typography;
mod web_worker;

use app::App;
use look::{BRAND, apply_controls};
use vn_platform::paths::Paths;
use vn_shell::launch;
use vn_shell::meta::AppMeta;
use vn_shell::prefs::Prefs;

fn main() -> eframe::Result<()> {
    if std::env::args_os().any(|argument| argument.to_string_lossy() == "--version") {
        println!("vn-code {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }

    let meta = AppMeta {
        brand: BRAND,
        app_id: "vn-code-native",
        version: env!("CARGO_PKG_VERSION"),
    };

    // The native app's own data folder holds its window prefs and npm cache.
    // The web harness resolves DSH_HOME with the same ladder as run-web
    // (inherited DSH_HOME, then the portable `<tree>/.vncode/home`, then
    // `~/.dsh`), so it reaches the same sessions and chats.
    let paths = match Paths::for_app("vn-code", "VN_CODE") {
        Ok(paths) => paths,
        Err(error) => {
            eprintln!("vn-code: {error}; using a temporary data folder");
            Paths::under("vn-code", std::env::temp_dir().join("vn-code"))
        }
    };
    if let Err(error) = paths.ensure() {
        eprintln!("vn-code: could not create its data folders: {error}");
    }

    let prefs = Prefs::load(paths.data_file("window.json"));
    let dark = prefs.value().dark;
    let options = launch::native_options(&meta);
    let title = meta.title();

    eframe::run_native(
        &title,
        options,
        Box::new(move |context| {
            launch::install(&context.egui_ctx, &meta, dark);
            apply_controls(&context.egui_ctx);
            Ok(Box::new(App::new(
                meta,
                prefs,
                paths,
                context.egui_ctx.clone(),
            )))
        }),
    )
}
