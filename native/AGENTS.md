# AGENTS.md — the native companion

`native/` is a separate, optional Rust desktop app built with `vn-core` and the
fork's `dsh-rust-sdk`. It is not a plugin and no installer builds or loads it. The
release zip is the tracked tree and carries its source, but nothing in the pack launches
it. The root `AGENTS.md` still owns the plugin pack; this file owns this crate.

## Rules

- **Safe Rust only.** `unsafe` is forbidden. The crate lints deny `unwrap`,
  `expect`, and `panic` outside tests.
- **Never run an SDK call or launcher wait on the frame thread.** `worker.rs` owns
  the SDK runtime and its Tokio runtime; `web_worker.rs` owns the web launcher
  process tree. The egui thread only sends `Command`s and polls `Event`s.
  Dropping the window must send `Shutdown` and join both supervisors, so the
  owned runtime/launcher tree is force-closed before the process exits.
- **The worker boundary is the contract.** Do not add a direct
  `DeepSeekHarness`/`HarnessClient` call, an `.await`, or a blocking channel receive
  to `app.rs`.
- **Pin the dependencies.** `vn-core` is tag `v0.5.8`; `deepseek-harness-sdk` is
  pinned by `rev` in `Cargo.toml`. Update the rev and `Cargo.lock` deliberately.
- **No script launchers.** The web target launches the pinned DSH web command
  directly with Node (`node <dsh>/lib/bin.js web --no-open [--port]`). It
  synchronizes the web profile in Rust (`profile.rs`: manifest, bundle links,
  skills) and opens the browser itself. Do not call `scripts/run-web`,
  `scripts/setup/install-all`, PowerShell, cmd, npm shims or a shell from the
  app. The only helper processes allowed are Node running the DSH package itself
  and Node's npm CLI for the one-time DSH install when no matching package
  exists. The SDK target still requires a directly executable runtime; npm's
  `.cmd`/`.ps1` shims are rejected by the SDK.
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
- **One target at a time, no prompts.** The target switch stays disabled while a
  runtime is active. Stop is a process-level forced close because there is no
  per-turn cancel RPC. Do not present it as turn cancellation.
- **Do not add attach-to-a-running-DSH code here.** That is future SDK work and
  needs a separate application-API adapter; see `dsh-rust-sdk`'s architecture.

## Build and check

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo build
```

Run these from `native/`. `cargo run -- --version` is a quick headless smoke test.
