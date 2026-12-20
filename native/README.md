# vn-code native companion

A small, optional Rust desktop app with two local runtimes in one window:

- **Web harness** — starts the pinned DSH web profile directly with Node from
  this checkout. It synchronizes the web profile's bundle links and skills
  itself, opens the browser at the ready URL, and stops the whole process tree.
  No PowerShell, batch file, npm wrapper or repository script is called.
- **SDK session** — an owned headless `dsh --profile sdk` runtime for non-prompt
  session control and live observation.

It is built with [vn-core](https://github.com/vecnode/vn-core) and
[`dsh-rust-sdk`](https://github.com/vecnode/dsh-rust-sdk) `v0.2.5` plus the
session-observation API. It is not a plugin, not installed by the pack's
installer and not loaded by the web profile. The release zip is the tracked
repository tree, so this crate's source travels with it, but no installer builds
or launches it. The plugin pack still runs with only Node.js and npm; this crate
is a separate consumer for people who want a native control surface.

## What it does

- **Web harness:** Start/Stop runs `node <dsh>/lib/bin.js web --no-open` for the
  pinned `@deepseek-ai/dsh` package, with `DSH_HOME` set and `--port` when Setup
  has a port. The app finds that package in its own runtime directory,
  `DSH_INSTALL_DIR`, or an npm npx cache; if no matching package exists it runs
  Node's `npm-cli.js install` once into the app's runtime directory. The address
  is shown without its launch token, the token is redacted from the app log, and
  the browser receives the full loopback URL directly.
- **Profile sync:** before the harness starts, `profile.rs` creates
  `$DSH_HOME/profiles/web` when missing, keeps this checkout's bundles in its
  manifest (`dsh-vn-master` last), writes `link:` dependencies, joins every
  bundle in `packages/` into the profile's `node_modules` with a Windows junction
  (or a symlink elsewhere), and copies each bundle's skills into
  `$DSH_HOME/skills`. A skill folder that vn-code did not create is left alone.
  A live link is what makes code edits, bundled skills and plugin rows load on
  the next boot.
- **SDK session:** Start/Stop owns a headless `dsh --profile sdk` child. Resume a
  session id, create a new session, read or set its working directory, and wait
  for its tree to become idle. Prompting is deliberately disabled.
- **Live inspection:** a session-tree subscription feeds Events, Notifications,
  tool-call and active-subagent counts, the latest method, and an Activity list.
  Resumed history is not replayed by the current protocol.
- **Logs and Setup:** both are modals opened from the page header. The Log
  button is per target and the log is bounded; the log is a read-only
  terminal-style text surface (drag or Ctrl+A to select, Ctrl+C to copy) with a
  Copy all button. Setup holds the SDK runtime path or shows the web harness's
  pin, home, repository, DSH runtime, address and port.
- **Lifecycle:** the SDK runtime uses the SDK's process ownership; the web DSH
  process uses a killable process group / Windows Job Object. Dropping the
  window sends `Shutdown` and joins both supervisors.
- The SDK target keeps its own data folder and harness home, separate from the
  web profile's `$DSH_HOME`.

It cannot yet attach to an already-running DSH web process, list a session
history, or list skills/plugins through the SDK protocol. The web profile's
bundles and skills are synchronized by the app; the SDK's inventory waits on
upstream protocol APIs.

## Run and build permissions

Requirements:

- Rust 1.95 or newer.
- For the **web harness** target: the repository checkout (so `.dsh-version.json`
  and `packages/` are present), Node.js, and a browser. The app finds a matching
  DSH package or installs it once. DSH 0.2.2 declares Node >= 24.9; this app uses
  the Node already on the machine and does not bundle one.
- For the **SDK session** target: a **directly executable** DSH runtime. On
  Windows that means the wheel/build `.exe`, not npm's `.cmd`/`.ps1` shim (the
  SDK rejects shims before spawn).

```sh
cd native
cargo run
```

or from the repository root, `cargo run --manifest-path native/Cargo.toml`.

### Windows and the DSH sandbox label

DSH's Windows sandbox gives a workspace the **Low mandatory integrity label**.
An executable linked inside that workspace inherits the label, so Windows starts
it at Low integrity and its children cannot write `%APPDATA%`,
`%LOCALAPPDATA%`, `%TEMP%` or `~/.dsh`. npm then fails with `EPERM` and DSH cannot
write its home. The repository's `.cargo/config.toml` keeps Cargo's output in
`../.vncode-target` (next to the checkout, outside the labeled tree), so:

```powershell
cd native
cargo clean
cargo build --release
# executable: ..\.vncode-target\release\vn-code.exe
```

That copy runs at the normal Medium integrity. If `CARGO_TARGET_DIR` is set, that
wins and must also point outside the workspace. The app also probes its data
folder and npm cache at startup and warns when it cannot write them, naming this
situation. Do not launch an old copy from `native\target\release`.

Pick a target in the page header. Start/Stop, Log and Setup always act on the
selected target. The target switch is disabled while a runtime is starting,
running or stopping.

Set `DSH_RUNTIME_BIN` or use Setup → Runtime executable for the SDK target. The
runtime working directory becomes `initialize.cwd`; the session working
directory is set separately in the Session card. For the web target, Setup →
Port passes `--port` to DSH when set; leave it empty (or 0) for DSH's default
(3080).

Set `DSH_NODE_EXECUTABLE` to choose Node explicitly, and `DSH_INSTALL_DIR` to
choose a DSH package explicitly. Without them the app searches PATH/common Node
locations and the app runtime, `DSH_INSTALL_DIR`, the checkout, and npm's npx
caches for the pinned version.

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
                                         │ profile sync → Node → DSH web       │
                                         │ stdout/stderr → redacted lines     │
                                         └────────────────────────────────────┘
```

The frame thread never awaits an SDK call, never holds a protocol lock, and
never waits for the web harness. It drains worker events once per frame, reads
the lock-free `ProcessMonitor` status, draws, and sends commands. Profile sync,
runtime discovery, the one-time npm install (when needed), browser launch and
all blocking I/O belong to the dedicated supervisor threads. `Wait for idle` and
the other session controls run inside a `select!` so **Stop** can drop the
in-flight wait and force-close the SDK runtime.

The crate forbids `unsafe`; the workspace lints also reject `unwrap`, `expect`,
and `panic` outside tests.

## Dependencies

- `vn-core`, `vn-platform`, `vn-shell`, `vn-ui` at tag `v0.5.8`.
- `deepseek-harness-sdk` pinned to the session-observation revision
  `dc9c26807c1e7fae91474cb0749f2560a50370c6` in
  `https://github.com/vecnode/dsh-rust-sdk`. Bump the `rev` when the fork moves.
- `command-group` 5 with Tokio support, for the process group / Windows Job
  Object that owns DSH and the SDK runtime.
- `junction` 2.1 on Windows, for the profile's bundle links without requiring
  admin rights or Developer Mode.
- `serde_json` for reading `.dsh-version.json`, the profile manifest and the live
  event payloads.
- `egui`/`eframe` 0.37, matching vn-core's pinned window stack.

The lockfile is committed. `cargo fmt --check`, `cargo clippy --all-targets -- -D
warnings`, and `cargo test` are the local gates.

## Limits

- One target at a time; switch targets only after stopping the active runtime.
- No prompts are sent in this build. The SDK target is session control and
  observation only.
- No attach to an already-running DSH web process.
- No per-turn cancellation; Stop is a process-level forced close.
- No skills/plugins inventory through the SDK protocol. The web profile's
  bundles, skills and live links are synchronized by the app.
- The app uses the machine's Node rather than bundling one; if Node is absent it
  reports how to set `DSH_NODE_EXECUTABLE`. Installing the pinned DSH package
  when it is missing uses Node's own npm CLI once.
- The native app's own CI job does not exist yet; the Node pack's CI proves the
  plugin side. Run the Cargo gates above before pushing a native change.
