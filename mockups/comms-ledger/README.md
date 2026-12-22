# Comms — source picker + agent ledger

An interactive, dependency-free mockup for the next vn-code Comms screen. **No vn-code or `native/` files were changed.** The data is illustrative sample data; the interaction model and feasibility notes are the point.

Open [index.html](index.html) in a modern browser. The mockup uses only local CSS, JS, SVG and system fonts.

The ordered implementation plan — click-to-open attachment previews, widget-level egui parity with [comms-ledger.png](comms-ledger.png), and the small upstream `vn-ui`/`vn-shell` hooks it needs — is in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).

| Screen | Preview |
| --- | --- |
| Default Comms view, all five subagents visible as a scannable roster | [comms-ledger.png](comms-ledger.png) |
| Turns collapsed, with the active turn kept in the header and more room for the transcript | [comms-ledger-turns-collapsed.png](comms-ledger-turns-collapsed.png) |
| Transcript expanded to the full work area | [comms-ledger-transcript.png](comms-ledger-transcript.png) |
| Agents expanded to the full work area | [comms-ledger-agents.png](comms-ledger-agents.png) |
| Source picker, including search, workspace preview and “Follow newest” | [comms-ledger-picker.png](comms-ledger-picker.png) |
| Expanded agent showing outcome, dates, counts, timeline and prompt | [comms-ledger-expanded.png](comms-ledger-expanded.png) |
| A session with no subagents | [comms-ledger-empty.png](comms-ledger-empty.png) |

## What I changed in the design

### 1. One explicit source control instead of a read-only session label

A persistent **Workspace / Session** bar sits directly under the page heading, so what you are looking at is always visible and always changeable.

- One control opens an **Observe a session** palette. The left column is the workspace scope; the right column is that workspace's sessions. Search covers both, and choosing a session commits both values together. There is no half-applied state where a workspace has changed but the session has not.
- Selecting a session **pins** the view and switches auto-follow off. This is the important behavioural change: live activity must not move the page while someone is reading it.
- **Follow newest** is an explicit switch. The picker also offers **Follow newest in \<workspace\>** after previewing a workspace, so following a different workspace's newest session is still one action.
- The picker shows live status, relative update time, turn count and subagent count per session, plus a workspace count and live marker. Session IDs and workspace paths use available width first and truncate with full values in `title` tooltips.
- The toolbar `Agents` button shows the current session's child count and collapses the ledger. With the ledger closed, the transcript takes the full width.

Review links when the folder is served over HTTP: `?picker=1`, `?agent=sdk-capability`, `?session=<session id>`, `?panel=transcript|agents|split`, `?turns=collapsed` (`?inspector=0` still aliases the transcript state). They are for screenshots and review only; normal use is entirely click-driven.

### 2. Agents become a first-class ledger instead of a transient log line

The right-hand **Agents** pane is the counterpart to the transcript. It is not another output stream.

- The root agent (`lead`, this session) is pinned at the top. Child agents are grouped by their start window (`Started 11:46`, `Started 12:10`, …). Each closed row shows its **name**, **what it was asked to do**, its mode, **state** and **elapsed time**. Collapsed, it is compact enough that all five children fit at the 1582×1044 review size.
- Opening a row reveals: the outcome (or what a running agent is doing now), start → finish time, tool-call and reply counts, a recent-activity timeline with timestamps, and its task prompt.
- The delegation entry inside the transcript carries agent chips. Clicking a chip opens the Agents pane, clears an incompatible filter if needed, expands that agent, scrolls it into view and moves keyboard focus to it. This keeps the transcript and ledger connected without duplicating the whole ledger in the transcript.
- **All / Active** filter the ledger. **Collapse all** appears only when something is open. Both panes can take the whole work area: `>>` in the transcript toolbar expands the transcript to full width, `<<` in the Agents header expands the ledger, and pressing the same button again restores the split. Inner content stays in a readable centred measure so the expanded pane does not turn into a very wide text line. The top `Agents` button remains the quick hide/show route.
- The zero-child case teaches the feature (“When this session delegates work, each child agent appears here…”). There is also an honest empty result for the Active filter.
- Running agents retain a stable position and show a restrained pulse; expansion state lives in a set keyed by agent ID, not by row index. The implementation notes below make that a requirement for the Rust version too.

The already-agreed **Turn shelf** is preserved as a bounded block between the filters and transcript, with the newest turn at the bottom. Its `^` caret collapses the rows to a single header, giving the height back to the transcript; the header then shows the active turn and its metrics. Pressing the caret again restores the rows. Search still looks across all turns of the session and labels the turn for each group of matches.

### Supporting details

- Entries set to open remain open in place; Think and tool rows stay quiet one-liners until requested.
- Long prose is capped at a readable measure (`74ch`); metadata uses tabular numerals; the whole interface has visible focus rings and 24px-minimum targets.
- Palette: base `#08111e`, pane `#0c1827`, ink `#e8f1fa`, muted `#9bb0c6`, accent `#62c6f5`, live/done `#6fd5a4`, running `#e6bd70`, agent accent `#bea9ff`. Type: Segoe UI Variable / Segoe UI, 12–13px UI, mono for IDs, tool tags and timestamps.
- The rail folds its labels at 1320px; agent mode labels hide below 1200px so names do not truncate; the transcript and ledger stay usable at 1120px.

## Is this possible with the current Rust SDK?

**Yes — for local child agents, with a few explicit limits.** The app pins `deepseek-harness-sdk 0.2.6` with the `attach` feature. Its public attach surface already exposes the pieces; it does not need a second transport or an SDK fork.

| What the mockup shows | Where it comes from in 0.2.6 |
| --- | --- |
| Workspaces | Group `SessionSummary.cwd`; sessions without a cwd fall into an explicit “No workspace” group. Use the path, not only the folder name. |
| Sessions in a workspace | `AttachClient::list_sessions() -> Vec<SessionSummary>`: `session_id`, `updated_at`, `running`, `blank`, `cwd`, `parent_session_id`, `origin`, `agent_available`, `format_status`, `projections`. |
| Parent → child agent edge | A child session has `origin == "subagent"` and `parent_session_id` pointing at its parent. The root is the session with no parent in this tree. |
| Agent names, labels, modes, creation time | `SessionSummary.projections` is `Option<serde_json::Value>`. On the current DSH build its summary values include `subagentCatalog`: `[{ id, createdAt, mode, label?, name? }]`. `mode` is `continuable`, `one-shot`, `external` or `unknown`; `name` exists on newer catalogs (v3+). Read it tolerantly. Titles also arrive in `projections.values.title`; the SDK does **not** type either field. |
| What each agent did | `AttachClient::follow_session(child_id, FollowOptions::default().with_assistant_stream(true))`. The first frame is a snapshot with header/records; durable events and assistant stream frames follow. The same fold already used by `native/src/comms.rs` produces thinking, tool calls, results, replies and notices for a child. |
| When | Start: catalog `createdAt` or the child snapshot's `header.createdAt` (epoch ms). Activity: each record's `time`. Finish: infer from `running == false` / the final record, not from a typed `finishedAt` — the SDK has none. Elapsed time is therefore derived. |
| Running vs finished | `SessionSummary.running` for the agent and the session; `agent_available` tells whether the Host still has a live Agent for that session. This is roster-level state refreshed by polling. |

### Limits to design for

- **There is no separate “agents” entity or API.** Agents are child sessions. The ledger is built from the session graph plus each child's follow stream. A dedicated agents RPC is not needed for this mockup.
- **Roster updates are polled, not pushed.** Today the native follower polls `session/list` every 750ms. The stdio SDK's `subagent.started` / `subagent.finished` notifications are not part of the web attach adapter. Child content is real-time over `session/follow`; the roster, titles and `running` flags can lag by one poll. Do not label that lag as streaming.
- **Raw projections need defensive parsing.** `title` and `subagentCatalog` are not in the typed `SessionSummary` fields. Missing, old or malformed projections must fall back to the cwd basename / short session ID and to list-derived parentage. Older catalogs may lack `name` and `label`.
- **`mode: "external"` has no local child transcript.** Those entries can show an identity, label and creation time, but the web host cannot follow a local session for them. Show “No local transcript” rather than an empty expandable.
- **No finish timestamp, and no exhaustive history.** `follow_session`'s `max_messages` bounds the opening snapshot. Call the timeline “Recent activity” unless older history is loaded from the log fallback; do not imply the snapshot is exhaustive.
- **Read-only stays read-only.** `follow_session` is a passive read (`activate` omitted), and the worker never sends prompts, approvals, cancels or settings. The selector and Follow switch change only what this window displays.

## Real-time-safe Rust shape, when you approve implementation

The present [live_comms.rs](../../native/src/live_comms.rs) worker owns one Tokio runtime and follows one selected session. The UI thread only sends commands and drains events. Keep that contract and widen the worker rather than moving logic into egui:

```
egui frame thread ──SetScope / SetFollow / OpenAgent / Refresh──▶  Comms worker (single Tokio runtime)
      ▲                                                              ├─ AttachClient (one multiplexed socket)
      │  bounded Events + Revision + ctx.request_repaint()          ├─ session/list poller (750ms)
      └──────────────────────────────────────────────────────────────┴─ child follow tasks (bounded, cancellable)
```

1. **One runtime, one client.** Keep the AttachClient in the worker. `follow_session` takes `&self`, so several child follows can live on the same socket while `list_sessions` keeps running. Do not add another HTTP/WebSocket client or spawn a runtime per agent.
2. **A follow per visible/open child, bounded.** Each `FollowHandle` has a 256-frame bounded buffer; an undrained handle becomes `StreamLagged`. Give each open child a task that drains the handle immediately. Cap the number of child follows; open active/expanded children eagerly and older/collapsed children on demand. Cancel handles on collapse, scope change and shutdown. Do not open every subagent in the profile.
3. **Immutable view models, stable keys.** Fold frames in the worker into session/agent/transcript models keyed by durable session, turn, message, tool-call and agent IDs. The egui state stores only presentation state: scope, pinned/follow, filter, search, expanded IDs. Replacing a snapshot must never move expansion to another row.
4. **Coalesce back into the frame loop.** Frames can arrive many times per token. Publish a small revision + changed IDs through a bounded channel, keep only the latest value per stream (last-wins), and call `ctx.request_repaint()` from the worker. Drain at most a fixed budget per frame; coalesce a repaint cadence while an agent is streaming. No blocking receive, file I/O, decoding or JSON folding on the egui thread.
5. **Generation-tagged scope.** `SetScope { workspace, session }` starts a new generation; events for the previous session are dropped. Late child frames, list results, and follow tasks cannot repaint or mutate the newly selected session. On scope change, cancel child follows before attaching the new transcript. Shutdown joins every task as it does today.
6. **Keep the crate's rules.** No `unsafe`, no `unwrap` / `expect` / `panic` outside tests, worker boundary intact, launch token memory-only, no new logging of URLs or IDs. The data shaping helpers (grouping, external handling, ordering, fallback names) are pure functions with unit tests; egui's immediate-mode loop should only draw the prepared state.

The work is a worker fan-out plus a new inspector model, not a rewrite of the transport. Not recommended: awaiting attach calls in `app.rs`, opening one OS thread per agent, holding a mutex across `.await`, sending raw follow frames for every token to the UI, or deriving the agent tree only from tool-call text.

## Verification

- `node checks/interactions.mjs` launches a local static server and headless Chrome through the DevTools protocol, then drives 49 real interactions: picker search, workspace preview, session selection/pinning, follow switches, empty-agent state, turn changes, the collapsible Turns shelf, transcript search, filters, agent chip → ledger link, both full-width panel toggles and their restore paths, the top Agents control, and active filtering. It also asserts that the page reported no uncaught exceptions.
- `fe_render` (frontend-craft's measured browser pass) reported **0 findings** at 1582×1044, 1280×820 and 1120×760 (contrast, tap targets, overflow, measure, heading order).
- `fe_detect` (61 source rules) reported **0 findings** after two explicit, documented waivers for the 2px segmented-filter inset and the split-pane border.
- Screenshots are in this folder: [default](comms-ledger.png), [Turns collapsed](comms-ledger-turns-collapsed.png), [transcript expanded](comms-ledger-transcript.png), [Agents expanded](comms-ledger-agents.png), [picker](comms-ledger-picker.png), [expanded ledger](comms-ledger-expanded.png), [empty state](comms-ledger-empty.png).
