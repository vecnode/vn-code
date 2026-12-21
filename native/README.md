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
- **Logs and Setup:** both are modals opened from the Runtime page header. They open centred,
  then can be dragged by the title bar and resized from the lower-right grip; the body
  scrolls instead of growing past the window. The Log button shows a bounded, read-only
  terminal-style text surface (drag or Ctrl+A to select, Ctrl+C to copy) with a Copy all
  button. Setup holds the web port or shows the harness's pin, home, repository, DSH
  runtime and address.
- **Comms:** a read-only screen beside **Runtime** in the rail. When the harness is
  active it attaches through `deepseek-harness-sdk` 0.2.6's optional web-attach
  adapter and follows the newest non-blank root conversation for this checkout
  with `session/follow`. A 750 ms `session/list` poll switches the follow to a
  newer conversation when the person starts one in the web profile; blank chats
  and subagent sessions do not take over. Every attach event wakes the egui
  frame immediately, so assistant deltas appear as they stream. Comms is an
  agent monitor in chat order: the user prompt is a tinted chat bubble, assistant
  text is an **Assistant** disclosure row (open by default) whose outlined panel
  renders Markdown through `vn-ui` (headings, emphasis, lists, quotes, tables,
  fenced code and inline code), while reasoning appears as a collapsible
  **Think** row and every tool call as a collapsible **Tool call** row with its
  name in a tinted pill, status, arguments and result. Each row carries a
  provenance line underneath with its workspace, conversation id and source id.
  Assistant, Think and tool rows keep a one-line preview and toggle on click;
  their blocks update in place while a step streams, including the live
  `block-start`, `*-delta` and `block-end` chunks. Expanded state is keyed by
  the durable message or call id, so trimming old rows does not move an open
  row onto a new message. Expanded **ARGUMENTS** and **RESULT** code panes cap
  at 600 and 440 points with their own scroll areas. The toolbar and transcript
  sit inside one bordered, rounded panel that fills the available width and
  height below the page heading.

  The toolbar has **Refresh**, **Copy all**, a transcript search box focused
  with Ctrl+F, and the filter chips **All / Replies / Think / Tools / Issues**.
  Search matches message text, thinking, tool names, arguments, results,
  notices and attachment names; filters narrow the same rows and show a match
  count. Copy all includes reasoning, arguments, results, notices, queued
  prompts and attachment metadata. Turns are grouped under a header carrying
  the live marker, distinct step count, summed token usage, cache-hit share and
  elapsed time when the turn ended. A completed turn can fold its Think, Tool
  and notice rows with **Hide work** while user and Assistant replies stay
  visible; the live turn always stays open.

  Health rows cover `llm/retry` and `llm/retry-started`, compaction
  start/summary/end, command run/done, approvals asked/decided, subagent
  results and non-completed turn endings. Their detail opens on demand and
  their level drives the warning/error styling. A human prompt spliced into
  the agent inbox while a turn is running appears as a bordered **You ·
  queued** bubble and is replaced by the durable message with the same id when
  it commits. File and image blocks on user or Assistant messages render as
  read-only chips. Image ids that resolve to DSH's content-addressed object
  store get a bounded thumbnail decoded by `previews.rs` on its own worker
  thread; texture upload happens only when that result arrives, never in the
  frame-thread file read or decoder.

  Opening Comms or switching conversations pins the transcript to its last
  row; afterwards new content follows only while the view is already at the
  bottom. Scrolling up keeps the reader's anchor and shows a floating **↓ N new
  below · Jump to latest** button; pressing it re-arms the tail. When the
  harness is not running (or attach is unavailable) Comms falls back to reading
  the newest web session log for this checkout
  (`sessions/.../session.vN.jsonl.zstd`) on a worker thread and shows the same
  transcript model. It never sends a prompt or mutates the session.
- **Access:** a read-only screen below **Comms** in the rail. It shows the DSH
  control locations (workspace, harness home, web profile, session store, pin,
  runtime and loopback origin), each workspace with its conversation and running
  counts, and every conversation returned by the attached `session/list` with
  its state, workspace, root/subagent kind and relative last-update time. The
  list is refreshed by the same 750 ms follower poll; a stopped harness shows
  the control locations and waits for the session list.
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
- `deepseek-harness-sdk` 0.2.6 from crates.io with its `attach` feature - the
  first release carrying the web `session/follow` adapter
  ([release notes](https://github.com/42ch-dev/dsh-rust-sdk/releases/tag/v0.2.6)).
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
  session. It renders reasoning, assistant text and tool calls with their
  results; the browser's other panels remain browser-only.
- No per-turn cancellation; Stop is a process-level forced close.
- The app uses the machine's Node rather than bundling one; if Node is absent it
  reports how to set `DSH_NODE_EXECUTABLE`. Installing the pinned DSH package
  when it is missing uses Node's own npm CLI once.
- The native app's own CI job does not exist yet; the Node pack's CI proves the
  plugin side. Run the Cargo gates above before pushing a native change.
