# Native implementation status

This branch carries the first working native pass of the Comms ledger. The
mockup remains the visual contract; this note records what the commit actually
proves and what is still open.

## Working in the native app

- Comms uses the same shared vn-code title bar and Runtime/Comms/Access rail as
  Runtime and Access. The page-title block is gone; the ledger starts with the
  source bar, which also carries Agents, Refresh and Copy all on its right.
  `Agents` remains the split-view toggle and its count is a separate 12/600
  badge.
- Ledger typography now uses the mockup's system fonts and computed sizes
  rather than Inter/JetBrains: Segoe UI Variable (with its variable weight and
  optical-size axes instantiated per CSS text run) and Cascadia Mono. See
  `TYPOGRAPHY.md` and `typography-computed.json`.
- Source scope controls use the mockup's 30-point folder/message glyph badges,
  chevrons, status dot and workspace/session column proportions. The transcript
  filter set sits on its own well surface with a search icon. Label line heights
  follow the computed CSS values.
- The Session column uses the same vertical typography as Workspace: a 13/620
  title on a 16.25-point line followed by a 12/400 sans subline on a 16.2-point
  line. The Done/Live pill is painted centred on the title line and no longer
  adds an extra layout row.
- Toolbar controls use their measured box heights: the filter well and search
  field are 32 points tall, the search field is 238 points wide, and the tool
  name chip is a 19-point box with a 12-point line. The split Agents pane is
  32% of the stage (clamped 320–500), so it reads as one-third at the review
  viewport rather than the mockup CSS clamp's narrower quarter.
- A 28-point **Follow latest** toggle sits between the search field and the pane
  control. It defaults on and pins the transcript to its newest row on every
  frame, including streamed rows. Switching it off releases the scroll area for
  navigation; switching it on returns to the newest row. The button exposes an
  accessible pressed state.
- Workspace/session source picker with search, workspace preview, pinning a
  session, and disabling auto-follow. Follow newest is scoped to the workspace
  of the current/picked session; the worker no longer widens an explicit
  workspace to every profile session. Its body is inset 20 points, both columns
  have bordered well containers, and Workspaces is 316 points wide inside the
  860-point modal.
- A pending session switch shows the new title with a loading transcript rather
  than the previous session's rows under the new title. Expansion and turn
  selection reset with the switch.
- Split transcript/Agents stage, scope-bar Agents toggle, both `>>`/`<<` pane
  toggles (centred in their 28-point button), responsive transcript pane,
  per-session search, and the existing transcript filters. The Turn shelf is
  collapsed by default and its summary names the current/latest turn. Transcript
  rows reuse the existing `show_comms_entry` renderer.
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

`native-comms-ledger.webp`, `native-comms-ledger-agent.webp` and
`native-comms-ledger-picker.webp` are captures of the debug build attached to a
second DSH web harness on port 3081 (the running app/session on 3080 was left
alone), resized to the review viewport. They show this session's own transcript,
the expanded `ledger-review` child, and the source picker with real workspace
rows.

Native gates run on the final tree: `cargo fmt --check`, `cargo clippy
--all-targets -- -D warnings`, `cargo test` (37 passed), `cargo build`, and the
repository's `check-no-secrets.mjs`.
