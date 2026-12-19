# vn-code native companion

A small, optional Rust desktop app that controls an **owned headless** DeepSeek
Harness runtime. It is built with [vn-core](https://github.com/vecnode/vn-core)
and the [`dsh-rust-sdk`](https://github.com/vecnode/dsh-rust-sdk) lifecycle branch.

It is not a plugin, not installed by the pack's installer and not loaded by the web
profile. The release zip is the tracked repository tree, so this crate's source travels
with it, but no installer builds or launches it. The plugin pack still runs with only
Node.js and npm; this crate is a separate consumer for people who want a native
control surface.

## What it does

- Starts a local `dsh --profile sdk` child and reports its pid, status, and
  `serverInfo` version.
- Sends one prompt at a time and shows the final response and finish reason.
- Follows stderr live and keeps the SDK's captured tail.
- Stops a stuck or running runtime with the SDK's forced-close path (the standard
  SDK protocol has no per-turn cancel RPC).
- Keeps its own data folder and a dedicated harness home, separate from the web
  profile's `$DSH_HOME`.

It cannot yet attach to the DSH web process the plugin pack starts, list its
sessions, or manage its settings. That is future SDK work in
[`dsh-rust-sdk`'s architecture](https://github.com/vecnode/dsh-rust-sdk/blob/feat/process-lifecycle/ARCHITECTURE.md).

## Run

Requirements:

- Rust 1.95 or newer.
- A **directly executable** DSH runtime. On Windows that means the wheel/build
  `.exe`, not npm's `.cmd`/`.ps1` shim (the SDK rejects shims before spawn).
- Node is not needed by this app at runtime.

```sh
cargo run --manifest-path native/Cargo.toml
```

Start the runtime either by:

- setting `DSH_RUNTIME_BIN` before launching the app; or
- pasting the runtime executable's path into **Runtime executable** in the
  window.

The working directory field becomes the SDK session's `initialize.cwd`. The
app creates its harness home under its own vn-core data folder (for example
`%APPDATA%\vn-code\dsh-home` on Windows).

## Design

```
egui frame thread                         supervisor thread
┌───────────────────────┐  Command      ┌────────────────────────────────────┐
│ worker.send(...)      │ ─────────────▶ │ own current_thread Tokio runtime   │
│ events.try_recv()     │ ◀───────────── │ DeepSeekHarness + ProcessMonitor   │
│ Chrome / vn-ui pages  │  Event        │ Session::run, stderr + exit tasks  │
└───────────────────────┘               └────────────────────────────────────┘
```

The frame thread never awaits an SDK call and never holds a protocol lock. It
drains worker events once per frame, reads the lock-free `ProcessMonitor` status,
draws, and sends commands. All async and blocking I/O belongs to the dedicated
thread. A prompt runs inside a `select!` so **Stop** can drop the in-flight wait
and force-close the runtime.

The crate forbids `unsafe`; the workspace lints also reject `unwrap`, `expect`,
and `panic` outside tests.

## Dependencies

- `vn-core`, `vn-platform`, `vn-shell`, `vn-ui` at tag `v0.5.8`.
- `deepseek-harness-sdk` pinned to the fork's process-lifecycle revision
  `f966d0b330f085f32f1e4fcc7ca416d2f5635b46`. Bump the `rev` when the fork moves.
- `egui`/`eframe` 0.37, matching vn-core's pinned window stack.

The lockfile is committed. `cargo fmt --check`, `cargo clippy --all-targets -- -D
warnings`, and `cargo test` are the local gates.

## Limits

- One runtime and one turn at a time.
- No attach to an already-running DSH web process.
- No per-turn cancellation; Stop is a process-level forced close.
- The native app's own CI job does not exist yet; the Node pack's CI proves the
  plugin side. Run the Cargo gates above before pushing a native change.
