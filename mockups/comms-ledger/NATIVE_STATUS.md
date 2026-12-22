# Native implementation status

This branch carries the first working native pass of the Comms ledger. The
mockup remains the visual contract; this note records what the commit actually
proves and what is still open.

## Working in the native app

- Comms takes over the window in a focus mode with the mockup's 50-point top
  bar, 220-point rail and local ledger colour tokens. Runtime and Access keep
  the shared vn-code shell.
- Ledger typography now uses the mockup's system fonts and computed sizes
  rather than Inter/JetBrains: Segoe UI Variable (with its variable weight and
  optical-size axes instantiated per CSS text run) and Cascadia Mono. See
  `TYPOGRAPHY.md` and `typography-computed.json`.
- Source scope controls use the mockup's 30-point folder/message glyph badges,
  chevrons, status dot and workspace/session column proportions. The transcript
  filter set sits on its own well surface with a search icon, and the header
  Agents count is a separate 12/600 badge instead of part of the 550 label.
  Label line heights follow the computed CSS values.
- Toolbar controls use their measured box heights: the filter well and search
  field are 32 points tall, the search field is 238 points wide, and the tool
  name chip is a 19-point box with a 12-point line. The split Agents pane is
  32% of the stage (clamped 320–500), so it reads as one-third at the review
  viewport rather than the mockup CSS clamp's narrower quarter.
- Workspace/session source picker with search, workspace preview, pinning a
  session, and disabling auto-follow. Follow newest is scoped to the workspace
  of the current/picked session; the worker no longer widens an explicit
  workspace to every profile session.
- A pending session switch shows the new title with a loading transcript rather
  than the previous session's rows under the new title. Expansion and turn
  selection reset with the switch.
- Split transcript/Agents stage, top Agents toggle, both `>>`/`<<` pane
  toggles, responsive transcript pane, compact Turn shelf with caret,
  per-session search, and the existing transcript filters. Transcript rows
  reuse the existing `show_comms_entry` renderer.
- Agents ledger from the root's `subagentCatalog` plus direct child Sessions:
  All/Active, Collapse all, expandable rows, outcome/progress, counts, derived
  elapsed time, recent activity and task prompt. A child snapshot's
  `header.createdAt` is retained and used when the catalog lacks a time.
- Child transcripts arrive through the pinned SDK's one multiplexed client.
  The vendored SDK patch addresses direct-subagent Sessions through their
  durable parent (`{kind:"subagent", parentSessionId, childSessionId}`); DSH
  otherwise rejects those follows with `session/agent-busy`.
- The vendored SDK also raises tungstenite's 16 MiB frame bound to 64 MiB. A
  live `session/list` response was measured at 17,548,789 bytes and previously
  failed attach before any follow started.

## Not done / still short of the approved plan

- Attachment previews: cards are not yet click-to-open, and there is no viewer
  worker or image/PDF/text modal (plan section A).
- The ledger is still assembled from borrowed state on each frame. There is no
  immutable cached view model or virtualised transcript; markdown alone is
  cached. The 64 MiB frame limit is a mitigation, not incremental session-list
  loading.
- Delegation chips in transcript rows do not focus/expand an agent yet. Picker
  rows are pointer-only; the footer no longer advertises keyboard choices that
  do not exist.
- Responsive layout and pixel geometry have been checked in the live window at
  one 1400x900-logical/1.5-DPI size, not the full 1582x1044, 1280x820 and
  1120x760 matrix. The transcript still uses the existing row structure, and
  non-paragraph Markdown blocks (lists, fenced code, tables) still come from
  vn-ui's Markdown renderer at vn-ui theme sizes.
- `NATIVE_STATUS.md`, the two native captures and this branch's new code have
  not replaced the old `comms_page`/`CommsFollow` code; it is retained under
  dead-code allowances while the old-page tests still exercise it.

## Live verification used the real app

`native-comms-ledger.webp` and `native-comms-ledger-agent.webp` are captures of
the debug build attached to a second DSH web harness on port 3081 (the running
app/session on 3080 was left alone). They show this session's own transcript
and its `ledger-review` child with the expanded outcome, counts, start/end
times and recent activity.

Native gates run on the final tree: `cargo fmt --check`, `cargo clippy
--all-targets -- -D warnings`, `cargo test` (37 passed), `cargo build`, and the
repository's `check-no-secrets.mjs`.
