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
- **No ad-hoc shell wrappers.** The SDK target must use a directly executable
  runtime; npm `.cmd`/`.ps1` shims are rejected by the SDK. There are two
  controlled exceptions, both on the web target: it calls the repository's
  existing `scripts/run-web` worker so the pinned version, pack home, npx/Node
  handling and Chrome handoff have one source of truth, and it calls the
  repository's own `scripts/setup/install-all` installer when the selected web
  profile does not load this checkout's bundles. That second call is what makes
  code edits, skills and plugin rows load after a checkout move; it uses the
  same harness home `run-web` will use. Do not call npx, Node, PowerShell or a
  shell directly anywhere else in the app.
- **Never surface the web launch token.** `web_worker.rs` strips token values
  before emitting log lines and exposes only the loopback origin. Keep the
  redaction and never write launcher output to disk.
- **Own the npm cache.** Both children that run npm/npx (the run-web worker and
  the installer) get `npm_config_cache` pointing at
  `<paths.cache_dir>/npm-cache`, created by the app. The shared user npm cache
  is written concurrently by every other npm run and has produced EPERM start
  failures; do not remove this override or point it at the shared cache.
- **Windows sandbox label.** DSH's Windows sandbox gives a workspace the Low
  mandatory integrity label; an exe built inside it inherits that label and runs
  Low, so its children cannot write `%APPDATA%`, `%LOCALAPPDATA%`, `%TEMP%` or
  `~/.dsh`. Build and launch through `native/build.ps1` (or `native/build.sh`),
  which puts the executable outside the workspace, and keep the startup
  write-probe warning in `app.rs`. Do not try to clear the workspace label from
  native code.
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
