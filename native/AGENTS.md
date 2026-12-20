# AGENTS.md — the native companion

`native/` is a separate, optional Rust desktop app built with `vn-core`. It is
not a plugin and no installer builds or loads it. The release zip is the tracked
tree and carries its source, but nothing in the pack launches it. The root
`AGENTS.md` still owns the plugin pack; this file owns this crate.

## Rules

- **Safe Rust only.** `unsafe` is forbidden. The crate lints deny `unwrap`,
  `expect`, and `panic` outside tests.
- **Never run a launcher wait on the frame thread.** `web_worker.rs` owns the web
  launcher's process tree and its Tokio runtime. The egui thread only sends
  `Command`s and polls `Event`s. Dropping the window must send `Shutdown` and join
  the supervisor, so the owned launcher tree is force-closed before the process
  exits.
- **The worker boundary is the contract.** Do not add an `.await`, a blocking
  channel receive, or a process spawn to `app.rs`.
- **Pin the dependencies.** `vn-core` sits at the modal title-bar commit from
  [vn-core#62](https://github.com/vecnode/vn-core/pull/62) on top of tag `v0.5.8`; move
  it to the release tag when that change is released. Update the pin and `Cargo.lock`
  deliberately.
- **No script launchers.** The app launches the pinned DSH web command directly
  with Node (`node <dsh>/lib/bin.js web --no-open [--port]`). It synchronizes the
  web profile in Rust (`profile.rs`: manifest, bundle links, skills) and opens
  the browser itself. Do not call `scripts/run-web`, `scripts/setup/install-all`,
  PowerShell, cmd, npm shims or a shell from the app. The only helper processes
  allowed are Node running the DSH package itself and Node's npm CLI for the
  one-time DSH install when no matching package exists.
- **Never surface the web launch token.** `web_worker.rs` strips token values
  before emitting log lines and exposes only the loopback origin; the browser
  receives the token-bearing URL directly. Keep the redaction and never write
  DSH output to disk.
- **Own the npm cache.** The one-time DSH install and the DSH child environment
  get `npm_config_cache` pointing at `<paths.cache_dir>/npm-cache`, created by
  the app. The shared user npm cache is written concurrently by every other npm
  run and has produced EPERM start failures; do not point at the shared cache.
- **Windows sandbox label.** DSH's Windows sandbox gives a workspace the Low
  mandatory integrity label; an exe linked inside it inherits that label and
  runs Low, so its children cannot write `%APPDATA%`, `%LOCALAPPDATA%`, `%TEMP%`
  or `~/.dsh`. The repository's `.cargo/config.toml` keeps Cargo's output in
  `../.vncode-target`, outside the workspace, and `app.rs` keeps the startup
  write-probe warning. Do not try to clear the workspace label from native code.
- **Keep the checkout resolvable.** `web_worker.rs` finds the repository through
  `VNCODE_REPO`, the working directory, the executable's ancestors, and the
  compile-time `CARGO_MANIFEST_DIR` fallback. The fallback is what lets the
  executable run from `../.vncode-target` after a double-click; do not remove it.
- **Keep the plugin pack untouched.** No native code enters `packages/`,
  `scripts/`, the profile loader, or the release zip.
- **One runtime, no prompts.** The window has only the Web harness target. Stop
  is a process-level forced close because there is no per-turn cancel RPC. Do not
  present it as turn cancellation. Session work for the web profile stays in the
  browser.
- **No attach-to-a-running-DSH code here.** That is future work and needs a
  separate application-API adapter; this crate owns one DSH process it launches
  itself.

## Build and check

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo build
```

Run these from `native/`. `cargo run -- --version` is a quick headless smoke test.
