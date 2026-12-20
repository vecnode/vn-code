# vn-code native companion

A small, optional Rust desktop app with two local runtimes in one window:

- **Web harness** — the same pinned `scripts/run-web` worker as `run_web.bat`,
  with the pack's home, npx/Node lookup and Chrome handoff.
- **SDK session** — an owned headless `dsh --profile sdk` runtime for
  non-prompt session control and live observation.

It is built with [vn-core](https://github.com/vecnode/vn-core) and
[`dsh-rust-sdk`](https://github.com/vecnode/dsh-rust-sdk) `v0.2.5` plus the
session-observation API. It is not a plugin, not installed by the pack's
installer and not loaded by the web profile. The release zip is the tracked
repository tree, so this crate's source travels with it, but no installer builds
or launches it. The plugin pack still runs with only Node.js and npm; this crate
is a separate consumer for people who want a native control surface.

## What it does

- **Web harness:** Start/Stop launches the repository's existing
  `scripts/run-web` worker, exactly as `run_web.bat` does. It uses the pinned DSH
  version, pack home, npx handling and Chrome handoff; the app does not
  reimplement them. The address is shown without its launch token, and the token
  is redacted from the in-app log.
- **Profile sync:** before the harness starts, the app checks the selected web
  profile from the same home `run-web` will use. If any bundle this checkout
  ships is missing from the profile or resolves somewhere other than this
  checkout's `packages/`, it runs the repository's own
  `scripts/setup/install-all` installer first (`-Force`, streaming output into
  the log). A live link into this checkout is what makes code edits, bundled
  skills and plugin rows load on the next boot; a stale link to a moved or
  deleted checkout used to load none of them.
- **Its own npm cache:** run-web and the installer receive
  `npm_config_cache=<app cache>/npm-cache`, a directory this app creates and
  owns. The machine's shared `npm-cache` is written by every other npm/npx run
  and a stale or locked entry there failed a harness start with `EPERM`; the
  app's cache is not shared with them.
- **SDK session:** Start/Stop owns a headless `dsh --profile sdk` child. Resume a
  session id, create a new session, read or set its working directory, and wait
  for its tree to become idle. Prompting is deliberately disabled.
- **Live inspection:** a session-tree subscription feeds Events, Notifications,
  tool-call and active-subagent counts, the latest method, and an Activity list.
  Resumed history is not replayed by the current protocol.
- **Logs and Setup:** both are modals opened from the page header. The Log
  button is per target and the log is bounded; the log is a read-only
  terminal-style text surface (drag or Ctrl+A to select, Ctrl+C to copy) with a
  Copy all button. Setup holds the SDK runtime path or shows the web launcher's
  read-only facts.
- **Lifecycle:** the SDK runtime uses the SDK's process ownership; the web
  launcher uses a killable process group / Windows Job Object. Dropping the
  window sends `Shutdown` and joins both supervisors.
- The SDK target keeps its own data folder and harness home, separate from the
  web profile's `$DSH_HOME`.

It cannot yet attach to an already-running DSH web process, list a session
history, or list skills/plugins: the current SDK stdio protocol has no RPC for
those. Skills/plugin inventory is deferred until upstream exposes it; that
requirement is recorded in the native notes.

## Run

Requirements:

- Rust 1.95 or newer.
- For the **web harness** target: the repository checkout (so `scripts/run-web`
  and `.dsh-version.json` are present), Node/npx as required by `run_web`, and a
  browser. `run_web` opens Chrome; the app's log shows the loopback address with
  the token omitted.
- For the **SDK session** target: a **directly executable** DSH runtime. On
  Windows that means the wheel/build `.exe`, not npm's `.cmd`/`.ps1` shim (the
  SDK rejects shims before spawn).

```sh
cargo run --manifest-path native/Cargo.toml
```

### Windows: do not launch the copy built inside a DSH-sandboxed workspace

DSH's Windows sandbox marks a workspace with the **Low mandatory integrity
label**. Every executable built inside that workspace inherits the label, so
Windows starts it at Low integrity. A Low process can only write to the
Low-labeled workspace: it cannot write to `%APPDATA%`, `%LOCALAPPDATA%`,
`%TEMP%` or `~/.dsh`. npm then fails with `EPERM` writing its cache, and the
web harness never starts. The same exe copied out of the workspace runs at the
normal Medium integrity and works.

Build into a folder outside the workspace and launch that copy:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File native\build.ps1
# builds into %LOCALAPPDATA%\vn-code\build and copies the launchable exe to
# %LOCALAPPDATA%\vn-code\bin\vn-code.exe
```

or, on macOS/Linux, `./native/build.sh` (the Low label is Windows-only; the
helper still installs a stable copy under `~/.local/bin/vn-code`). Do not run
`native\target\release\vn-code.exe` from a labeled workspace. The app also
checks its data folder and npm cache at startup and warns when it cannot write
them, naming this exact situation.

Pick a target in the page header. Start/Stop, Log and Setup always act on the
selected target. The target switch is disabled while a runtime is starting,
running or stopping.

Set `DSH_RUNTIME_BIN` or use Setup → Runtime executable for the SDK target. The
runtime working directory becomes `initialize.cwd`; the session working
directory is set separately in the Session card. For the web target, Setup →
Port passes `-Port` to run-web when set; leave it empty (or 0) for run-web's
default.

## Design

```
egui frame thread                         SDK supervisor (worker.rs)
┌───────────────────────┐  Command      ┌────────────────────────────────────┐
│ worker.send(...)      │ ─────────────▶ │ own current_thread Tokio runtime   │
│ events.try_recv()     │ ◀───────────── │ DeepSeekHarness + ProcessMonitor   │
│ Chrome / vn-ui pages  │  Event        │ session controls + subscription    │
└───────────────────────┘               └────────────────────────────────────┘

                                          Web supervisor (web_worker.rs)
                                         ┌────────────────────────────────────┐
                                         │ current_thread Tokio runtime       │
                                         │ scripts/run-web process tree       │
                                         │ stdout/stderr → redacted lines     │
                                         └────────────────────────────────────┘
```

The frame thread never awaits an SDK call, never holds a protocol lock, and
never waits for the web launcher. It drains worker events once per frame, reads
the lock-free `ProcessMonitor` status, draws, and sends commands. All async and
blocking I/O belongs to the dedicated threads. `Wait for idle` and the other
session controls run inside a `select!` so **Stop** can drop the in-flight wait
and force-close the SDK runtime.

The crate forbids `unsafe`; the workspace lints also reject `unwrap`, `expect`,
and `panic` outside tests.

## Dependencies

- `vn-core`, `vn-platform`, `vn-shell`, `vn-ui` at tag `v0.5.8`.
- `deepseek-harness-sdk` pinned to the session-observation revision
  `dc9c26807c1e7fae91474cb0749f2560a50370c6` in
  `https://github.com/vecnode/dsh-rust-sdk`. Bump the `rev` when the fork moves.
- `command-group` 5 with Tokio support, for the web launcher process
  group/Windows Job Object.
- `serde_json` for reading `.dsh-version.json` and the live event payloads.
- `egui`/`eframe` 0.37, matching vn-core's pinned window stack.

The lockfile is committed. `cargo fmt --check`, `cargo clippy --all-targets -- -D
warnings`, and `cargo test` are the local gates.

## Limits

- One target at a time; switch targets only after stopping the active runtime.
- No prompts are sent in this build. The SDK target is session control and
  observation only.
- No attach to an already-running DSH web process.
- No per-turn cancellation; Stop is a process-level forced close.
- No skills/plugins inventory yet: the current SDK stdio protocol has no list
  RPC. The web host has its own inventory APIs, but this app is not attached to
  the web host. It does sync the web profile's bundle links so the harness it
  starts loads this checkout's code, skills and rows.
- The native app's own CI job does not exist yet; the Node pack's CI proves the
  plugin side. Run the Cargo gates above before pushing a native change.
