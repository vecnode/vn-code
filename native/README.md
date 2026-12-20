# vn-code native companion

A small, optional Rust desktop app for the **Web harness** of the vn-code pack.

- **Web harness** — starts the pinned DSH web profile directly with Node from
  this checkout. It synchronizes the web profile's bundle links and skills
  itself, opens the browser at the ready URL, and stops the whole process tree.
  No PowerShell, batch file, npm wrapper or repository script is called.

It is built with [vn-core](https://github.com/vecnode/vn-core) and the optional
web-attach adapter of the Rust DSH SDK. It is not a plugin, not installed by the
pack's installer and not loaded by the web profile. The release zip is the tracked repository tree, so this
crate's source travels with it, but no installer builds or launches it. The
plugin pack still runs with only Node.js and npm; this crate is a separate
consumer for people who want a native control surface.

## What it does

- **Web harness:** Start/Stop runs `node <dsh>/lib/bin.js web --no-open` for the
  pinned `@deepseek-ai/dsh` package, with `DSH_HOME` set and `--port` when Setup
  has a port. The app finds that package in its own runtime directory,
  `DSH_INSTALL_DIR`, or an npm npx cache; if no matching package exists it runs
  Node's `npm-cli.js install` once into the app's runtime directory. The address
  is shown without its launch token, the token is redacted from the app log, and
  the browser receives the full loopback URL directly. The same token is handed
  in memory only to the web-attach reader for Comms; it is never displayed,
  written to disk, or included in error text.
- **Profile sync:** before the harness starts, `profile.rs` creates
  `$DSH_HOME/profiles/web` when missing, keeps this checkout's bundles in its
  manifest (`dsh-vn-master` last), writes `link:` dependencies, joins every
  bundle in `packages/` into the profile's `node_modules` with a Windows junction
  (or a symlink elsewhere), and copies each bundle's skills into
  `$DSH_HOME/skills`. A skill folder that vn-code did not create is left alone.
  A live link is what makes code edits, bundled skills and plugin rows load on
  the next boot.
- **Logs and Setup:** both are modals opened from the page header. They open centred,
  then can be dragged by the title bar and resized from the lower-right grip; the body
  scrolls instead of growing past the window. The Log button shows a bounded, read-only
  terminal-style text surface (drag or Ctrl+A to select, Ctrl+C to copy) with a Copy all
  button. Setup holds the web port or shows the harness's pin, home, repository, DSH
  runtime and address.
- **Comms:** a read-only modal for the running session. When the harness is
  active it attaches through the SDK's optional web-attach adapter, lists the
  session for this checkout, follows `session/follow` in real time, and renders
  the user and assistant text including the streaming assistant text. Messages
  appear as one-line collapsed rows with a short preview and open on click, so a
  long session reads as a list with a scroll bar instead of flooding the dialog.
  The modal can be moved, resized and scrolled like Log and Setup. When the
  harness is not running (or attach is unavailable) it falls back to reading the
  newest web session log for this checkout (`sessions/.../session.vN.jsonl.zstd`)
  on a worker thread. It never sends a prompt or mutates the session; reasoning
  and tool calls are available in the raw attach frames but are not rendered.
- **Lifecycle:** the web DSH process uses a killable process group / Windows Job
  Object. Dropping the window sends `Shutdown` and joins the supervisor.
- **Home:** the web harness resolves `DSH_HOME` with the same ladder as
  `scripts/run-web` (an inherited `DSH_HOME`, then the portable
  `<tree>/.vncode/home`, then `~/.dsh`), so it reaches the same sessions and
  chats. The app's own data folder holds window preferences and its npm cache.

The app can attach read-only to the web process it launched (and only through the
SDK's web-attach adapter) to render Comms. Session mutations and prompts stay in
the browser; this window starts, observes, reads and stops the server.

## Run and build permissions

Requirements:

- Rust 1.95 or newer.
- The repository checkout (so `.dsh-version.json` and `packages/` are present),
  Node.js, and a browser. The app finds a matching DSH package or installs it
  once. DSH 0.2.2 declares Node >= 24.9; this app uses the Node already on the
  machine and does not bundle one.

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

The executable does not have to sit directly in the parent folder - it only has
to live outside a Low-labeled workspace. `web_worker.rs` finds the checkout
through `VNCODE_REPO`, the working directory, the executable's ancestors, and the
compile-time checkout path, so a copy run from elsewhere still finds it.

Start/Stop, Log and Setup act on the single web harness target. Setup → Port
passes `--port` to DSH when set; leave it empty (or 0) for DSH's default (3080).
The status strip shows the live port once DSH is listening.

Set `DSH_NODE_EXECUTABLE` to choose Node explicitly, and `DSH_INSTALL_DIR` to
choose a DSH package explicitly. Without them the app searches PATH/common Node
locations and the app runtime, `DSH_INSTALL_DIR`, the checkout, and npm's npx
caches for the pinned version.

## Design

```
egui frame thread                    Web supervisor (web_worker.rs)
┌───────────────────────┐  Command   ┌────────────────────────────────────┐
│ worker.send(...)      │ ─────────▶ │ own current_thread Tokio runtime   │
│ events.try_recv()     │ ◀───────── │ profile sync → Node → DSH web      │
│ Chrome / vn-ui pages  │  Event     │ stdout/stderr → redacted lines     │
└───────────────────────┘            └────────────────────────────────────┘
```

The frame thread never awaits the launcher and never waits for the web harness.
It drains worker events once per frame, draws, and sends commands. Profile sync,
runtime discovery, the one-time npm install (when needed), browser launch and all
blocking I/O belong to the dedicated supervisor thread. **Stop** drops the owned
process tree.

The crate forbids `unsafe`; the workspace lints also reject `unwrap`, `expect`,
and `panic` outside tests.

## Dependencies

- `vn-core`, `vn-platform`, `vn-shell`, `vn-ui` pinned to the modal title-bar,
  draggable and resizable modal commit from
  [vn-core#62](https://github.com/vecnode/vn-core/pull/62) on `main`, just after tag
  `v0.5.8`.
- `deepseek-harness-sdk` with its `attach` feature, pinned to
  [dsh-rust-sdk#41](https://github.com/42ch-dev/dsh-rust-sdk/pull/41) until that
  adapter is released.
- `ruzstd` for reading the web session log fallback.
- `command-group` 5 with Tokio support, for the process group / Windows Job
  Object that owns DSH.
- `junction` 2.1 on Windows, for the profile's bundle links without requiring
  admin rights or Developer Mode.
- `serde_json` for reading `.dsh-version.json`, the profile manifest and DSH
  output.
- `egui`/`eframe` 0.37, matching vn-core's pinned window stack.

The lockfile is committed. `cargo fmt --check`, `cargo clippy --all-targets -- -D
warnings`, and `cargo test` are the local gates.

## Limits

- Read-only attach only: Comms never prompts, approves, cancels or mutates a web
  session. Reasoning, tool calls and the browser's other panels are not rendered
  by Comms (the raw attach frames are available from the SDK).
- No per-turn cancellation; Stop is a process-level forced close.
- The app uses the machine's Node rather than bundling one; if Node is absent it
  reports how to set `DSH_NODE_EXECUTABLE`. Installing the pinned DSH package
  when it is missing uses Node's own npm CLI once.
- The native app's own CI job does not exist yet; the Node pack's CI proves the
  plugin side. Run the Cargo gates above before pushing a native change.
