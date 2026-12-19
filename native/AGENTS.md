# AGENTS.md — the native companion

`native/` is a separate, optional Rust desktop app built with `vn-core` and the
fork's `dsh-rust-sdk`. It is not a plugin and no installer builds or loads it. The
release zip is the tracked tree and carries its source, but nothing in the pack launches
it. The root `AGENTS.md` still owns the plugin pack; this file owns this crate.

## Rules

- **Safe Rust only.** `unsafe` is forbidden. The crate lints deny `unwrap`,
  `expect`, and `panic` outside tests.
- **Never run the SDK on the frame thread.** `worker.rs` owns the runtime and its
  Tokio runtime. The egui thread only sends `Command`s and polls `Event`s.
  Dropping the window must send `Shutdown` and join the supervisor, so the owned
  runtime is force-closed before the process exits.
- **The worker boundary is the contract.** Do not add a direct
  `DeepSeekHarness`/`HarnessClient` call, an `.await`, or a blocking channel receive
  to `app.rs`.
- **Pin the dependencies.** `vn-core` is tag `v0.5.8`; `deepseek-harness-sdk` is
  pinned by `rev` in `Cargo.toml`. Update the rev and `Cargo.lock` deliberately.
- **No shell launching.** The SDK rejects npm `.cmd`/`.ps1` shims. Do not add a
  shell wrapper to work around it; require a directly executable runtime.
- **Keep the plugin pack untouched.** No native code enters `packages/`,
  `scripts/`, the profile loader, or the release zip.
- **One runtime, one turn.** Stop is a process-level forced close because the SDK
  protocol has no per-turn cancel RPC. Do not present it as turn cancellation.
- **Do not add attach-to-a-running-DSH code here.** That is future SDK work and
  needs a separate application-API adapter; see `dsh-rust-sdk`'s
  `ARCHITECTURE.md`.

## Build and check

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo build
```

Run these from `native/`. `cargo run -- --version` is a quick headless smoke test.
