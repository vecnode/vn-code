# Local patch — deepseek-harness-sdk 0.2.6

This directory is the crates.io `deepseek-harness-sdk` 0.2.6 source, licensed
Apache-2.0 (see `LICENSE`). It is vendored only so vn-code's attach reader can
open two things the release does not expose yet:

- **Larger bounded WebSocket frames** (`src/attach.rs`): both `connect_async`
  calls use a 64 MiB `max_frame_size` / `max_message_size`. The released reader
  inherits tungstenite's 16 MiB frame cap, and a real `session/list` response
  was observed at 17.5 MB (17,548,789 bytes) on a long-lived profile, which
  failed attach before `session/list` could be parsed.
- **Direct-subagent addresses** (`FollowOptions::with_subagent_parent` and
  `follow_request`): DSH rejects a plain `session` address for a child whose
  header says `origin: subagent` (`session/agent-busy: subagent Sessions
  require their durable parent address`). The builder emits the protocol's
  `{kind:"subagent", parentSessionId, childSessionId, mode:"unknown"}` address.
  The host still validates the child against its parent and catalog.

The remaining source and tests are unchanged. vn-code pins this copy with
`[patch.crates-io]` in `native/Cargo.toml`; remove that patch and this
directory when an upstream SDK release carries equivalent frame limits and
subagent-follow support.
