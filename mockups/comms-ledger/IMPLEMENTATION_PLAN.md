# Comms ledger — implementation plan

Status: **plan only**. No `native/` or `vn-core` source is changed in this round. The design contract is the 1582×1044 [comms-ledger.png](comms-ledger.png) at 1× logical scale. Pins in scope: `vn-code 0.1.0`, `deepseek-harness-sdk 0.2.6` (`attach`), `vn-core` at `8f771353e5d75a5dc1ddb960a33cf0df087b9c30`, egui/eframe 0.37.

Two features are planned here that are not in the current static mockup:

1. clicking a screenshot or document attachment in the transcript to open it in the suite's default modal;
2. a native Comms screen whose widgets, spacing, colour and behavior match the ledger mockup, not merely a page using similar vn-ui primitives.

The existing [README](README.md) owns the SDK feasibility findings and the real-time worker shape. This file turns those into an ordered implementation plan and adds the attachment viewer.

---

## A. Attachment previews

### A1. Scope

**First pass:** structured attachments already represented by `Attachment` in `native/src/comms.rs`: `Image` and `File` blocks that are already drawn as screenshot thumbnails or file chips in a message. That is where the user has a thing they can see and click.

**Not in the first pass:** arbitrary Markdown links or file paths appearing in prose. Those are untrusted text, have no verified attachment identity, and need a separate link-resolution policy. They stay text for now. A later increment can make verified local links open the same viewer, but it should not be smuggled into this change.

The preview is **read-only**. It does not download, upload, edit, extract, convert or open an external application. It only resolves the content-addressed object that the harness already put in `$DSH_HOME/attachments/v1/objects/`.

### A2. What can display

| Attachment | First-pass viewer | Why |
| --- | --- | --- |
| PNG, JPEG, GIF, WebP image | Image canvas with fit / zoom / drag-pan | The existing `image` dependency already decodes those formats; thumbnails use the same path. GIF shows its first frame in the first pass. |
| PDF | Paged canvas: page `/ total`, previous/next, fit width, bounded page rendering | `vn-pdf` already has `render` behind its `render` feature. Its documented limits apply: no forms, annotations or JavaScript; some fonts/documents can be partial or fail. |
| UTF-8 text, Markdown, JSON, CSV | Bounded text or Markdown reader, with monospace for text formats | No new engine needed: read bounded bytes, render text or `vn_ui::markdown`. Markdown images remain text links here. |
| Other file types (`.docx`, `.xlsx`, `.pptx`, archives, binaries) | Metadata card and an honest “This file type has no built-in preview” state | The suite has no generic Office/document viewer. Supporting those is a separate capability, not a button label. Do not shell out to LibreOffice/Office in this change. |

Type detection order: trusted harness `media_type`, then file extension, then magic bytes where needed (`%PDF-`, image signatures). If the classification fails, show the metadata/failure state rather than guessing a renderer.

`Attachment` today carries only `kind`, `id`, `name`, `media_type`, `bytes`, `width`, `height`; it has **no path**. The UI must pass the id/name/type to a worker; it must never turn message text into a filesystem path. Resolve ids with the same strict `sha256:<64 hex>` check and object-path construction used by `native/src/previews.rs`; a missing/invalid id stays a non-clickable card.

### A3. Trigger and modal

Make the existing attachment card the trigger; do not add a second tiny “View” button.

- **Image card:** clicking anywhere in the card opens the viewer. Keep the thumbnail in the transcript. Hover shows the accent border and pointer cursor; keyboard focus gets the same accent ring as other controls; `Enter`/`Space` activates. The tooltip changes from a description to “Open preview — \<name\>”.
- **File chip:** same hit area and focus behavior. If the file has no previewable object id, keep the chip non-interactive and explain in its tooltip; do not open an empty modal.
- Add semantic button information (`WidgetInfo`/role and accessible name) and a visible focus treatment. The card is not a decorative frame around an invisible click target.

Use **the existing vn-core modal**, exactly as Log and Setup do:

```rust
modal::show_with(ctx, "vn-code-attachment-viewer", &title, modal::Size::window(), &Labels::ENGLISH, |ui| { ... })
```

- One modal state, e.g. `attachment_viewer: Option<AttachmentView>` with `id, name, kind, media_type, bytes, load state, zoom, page, selected text`. Opening one attachment replaces any previous viewer; only one of Log, Setup and the attachment viewer should be open at a time. A small `Modal` enum is cleaner than three booleans.
- `modal::show_with` supplies the default vn-core result: centred, dimmed backdrop, draggable title bar, close chip, Escape/backdrop dismiss, lower-right resize grip, remembered position/size, bounded scrolling body. Do not copy that chrome into `app.rs`.
- Title is the attachment filename, shortened with a middle/end ellipsis; the full name sits in the viewer header. `Size::window()` is used so a screenshot or PDF is not capped by the normal 760px dialog width. Resize restraint stays with `vn_ui::modal`.
- Top strip inside the body: type pill, dimensions/size, and only the controls relevant to the format. Controls are keyboard reachable and labelled. Image zoom shortcuts (`+`, `-`, `0` fit, `1` actual) and PDF page keys only operate while the modal owns focus.
- Image: fit by default; zoom in/out; drag to pan when larger than the viewport; never upscale above a fixed bound by default. PDF: one page at a time, `‹ 1 / N ›`, fit width, bounded zoom; white page paper just like the vn-core PDF preview. Do not nest an unmanaged horizontal scroll region inside the modal's vertical scroll area.
- Loading is part of the modal: title/type/size paint immediately from message metadata, body shows a quiet loading state; failure says “Preview unavailable” with a short reason and keeps metadata visible. No raw filesystem path in error text.
- Closing cancels interest in the outstanding result and drops the full-resolution texture. A late worker result for a closed/other attachment is ignored by generation/id matching. The thumbnail cache is unaffected.

### A4. Worker and state — real-time safe

Do not decode full-resolution images, parse PDFs or read documents on the egui frame thread. The existing thumbnail worker (`previews.rs`) stays the owner of bounded thumbnails. Add one **viewer worker** (new `native/src/viewer.rs` module, not a crate) with a single queue, one outstanding job per attachment, and the same channel + `ctx.request_repaint()` contract:

- input: `Open { generation, id, kind, media_type, name, bytes }`; `Page { generation, page, width }`; `Shutdown`;
- output: `LoadedImage { id, generation, rgba, size, original_size }`, `LoadedPdfPage { id, generation, page, count, raster }`, `LoadedText { ... }`, `Failed { id, generation, reason }`.
- Each request has a monotonically increasing generation; scope/session changes or closing the viewer invalidates it. Results are never accepted for a different id/generation.
- Use bounded limits: maximum encoded bytes, pixel count and output edge; downscale during/after decode to the viewer cap; maximum PDF page width (4000 px is a sensible ceiling below `vn-pdf`'s own `MAX_WIDTH` of 2400 CSS pixels); text byte cap. Report too-large as a normal limitation, not an allocation attempt.
- Decode one PDF page and prefetch at most the adjacent page; keep one full image/texture resident. Tex uploads happen only on the frame thread when an event arrives (`ColorImage::from_rgba_unmultiplied` for the existing image decoder; check and use `from_rgba_premultiplied` for `vn-pdf` rasters, which are premultiplied RGBA on white).
- Sharing `object_path()` between thumbnail and viewer is fine; sharing one worker is not: a slow PDF should never block the transcript's thumbnail queue.
- Draw calls still happen in egui. A cached `TextureHandle` is enough; no new threads inside the UI and no channel wait in `update`.

### A5. Dependencies and upstream verdict

**No new vn-core crate is needed.**

- Modal shell: already `vn_ui::modal` (`show_with`, `Size::window`, labels); Log and Setup in `native/src/app.rs` prove the use. No upstream change for the modal itself.
- Images: existing `image` dependency in `native/Cargo.toml`; extend the viewer worker, not a new crate.
- PDF: add the existing **`vn-pdf` crate with `render`** to `native/Cargo.toml` (same pinned git revision as vn-core). That is a new dependency for vn-code and pulls the optional `hayro` rasteriser; verify build size and licence accounting before merging. It is not a new upstream crate or new upstream code.
- Text/Markdown: existing egui fonts and `vn-ui` Markdown feature; no crate.
- Office documents: out of scope. If that becomes a requirement, the right move is a separately designed document-viewer capability, likely behind a new optional module/crate with its own decoder dependencies; it is not needed for the attachment modal and should not be bundled into this plan.

If the viewer chrome becomes a reusable vn-core component later, add it as a module/feature in existing `vn-ui` (for example `vn_ui::viewer`) with data loading/policy remaining in the app. Do not create a `vn-media-viewer` crate for this first use. (`vn-media` in vn-core is a network media *finder/downloader/prober*, not an image/PDF viewer; it is not the right home.)

### A6. Acceptance

- Clicking an image card opens the default modal on the correct image; Escape and the close chip close it; the transcript selection/scroll position is unchanged afterwards.
- Clicking a PDF file chip shows page count, renders page 1, navigates pages and fit/zoom without blocking repaints.
- Unsupported/no-id/huge/corrupt attachments produce the correct non-destructive states; no panics.
- At 10 fps of streamed transcript updates, opening/closing a modal and navigating pages leaves the egui thread responsive; worker queue lengths are bounded.
- Tests: pure `viewer` queue/generation tests, path-validation traversal tests, image size caps, PDF page bounds, and interaction tests that the worker events above never overflow their channels. A live UI test opens the modal and sends Escape.

---

## B. Comms visual parity with `comms-ledger.png`

### B1. What “exactly like the mockup” means

- **Primary comparison:** 1582×1044 logical points at 1.0 scale, plus 1440×900, 1280×820 and 1120×760 for the responsive states already checked in the browser. Colors are the mockup's tokens; geometry is in logical points, matching CSS px at 1×.
- **Tolerance:** glyph rasterisation cannot be identical between a browser and egui; anti-aliasing/hinting differences are not defects. Layout boxes, type sizes, line heights, padding, radii (within 1 pt), borders, token colors and state behavior are. If a comparison number disagrees, it is resolved from the CSS/document not by eye.
- **Scope includes the shell in the screenshot.** The mockup's top bar is 50pt (current vn-shell is 58), the rail is 220pt (current 264), and the selected nav item is a rounded tinted tile without the current 3pt left marker. Its palette also differs slightly from the suite's default dark palette. Those are not Comms-page values; they require the small upstream hooks in B2. If only the page inside the rail is in scope, say so before coding — otherwise the screenshot cannot be an exact acceptance target.

### B2. Upstream capability needed (existing crates, no new crate)

1. **`vn-ui` theme override.** `vn_ui::theme::apply_theme` can build a custom palette/type/spacing/radii/geometry already, but `vn-shell::Chrome::show` calls `theme::apply` on its first frame and whenever dark mode toggles, overwriting an installed theme. Expose a small supported route for the app's theme to win: either Chrome accepts the installed theme (preferred) or a public per-window theme override. Add a regression test that a custom palette survives first paint and dark-mode toggle. This is an upstream change in existing `vn-ui`/`vn-shell`, not a new crate.
2. **`vn-shell` chrome profile.** Geometry already covers `top_bar`, `sidebar_width`, `rail_row`, `content_margin`, `window_start/min`, `content_max_width` and `rail_foot`. The remaining mismatches are typography/tile size in the top bar, the theme chip being built in, and the selected-rail-row painting. Add a small `ChromeStyle` (or equivalent) covering those: mockup top bar 50pt, brand name 13/semibold, tagline 12, mark tile 30; rail 220pt, row 38pt, rounded accent-tinted selected tile; top bar can place status and a read-only chip as the app's end content rather than the generic theme chip. Keep defaults unchanged for every other app. The `Design prototype · sample data` badge is mockup-only and is omitted natively.
3. **pnpm/no upstream work for page components.** All Comms-specific widgets live in vn-code. Add reusable paint helpers there first; only promote a helper into `vn-ui` after a second consumer exists. Do not reshape shared `vn-ui::widgets::*` globally to fit this page.

**Fonts — decision needed before pixel coding.** The mockup's CSS currently asks for Segoe UI Variable Text / Cascadia Mono; vn-ui bundles Inter / JetBrains Mono. Segoe is not redistributable and system-font loading would make layout platform-dependent, so I recommend making the bundled suite fonts canonical: add the same local Inter/JetBrains Mono files to the mockup, re-baseline `comms-ledger.png`, then build the native view against those exact fonts. Until that re-baseline, native text can match sizes and weights but not the screenshot pixel-for-pixel.

### B3. Freeze the measurement contract

Put a `CommsTokens` style table beside the view (constants, no magic numbers in draw calls). The values are read from [styles.css](styles.css):

| Group | Mockup values |
| --- | --- |
| Shell | top bar 50; rail 220; nav row 38; content padding 20/24/18/25; page gap 13 |
| Panels | radius 14; border 1px `#29425a`; pane top/bottom approximate `#0e1c2d → #0b1726`; focus bar radius 13, padding 10/12/10/14, gap 14 |
| Core ink | bg `#08111e`, pane `#0c1827`, well `#091421`, raised `#13243a`, line `#1c3044`, line-2 `#29425a` |
| Text | ink `#e8f1fa`, text-2 `#c6d5e5`, muted `#9bb0c6`, faint `#8298ad`; heading 28/620, body 13, UI meta 12, mono 12 |
| State accents | accent `#62c6f5`; live/done `#6fd5a4`; running/warn `#e6bd70`; agent violet `#bea9ff` |
| Focus bar | workspace column ≈0.72fr / session ≈1.35fr / auto follow; switch track 32×18, thumb 12, travel 14; 160ms |
| Panes | agent width `clamp(320, 24vw, 372)`; pane scrollbars thin; toolbar padding 11/13; filter option height 26; search 32 high, max 238 |
| Turns | shelf head 12pt with a 24pt caret toggle; row min 30; active accent tint; shelf max height 107; collapsed header keeps the active-turn summary |
| Entries | toggle min 34; disclosure body left inset 55 (or 18 at ≤1120); user bubble radius 10; prose measure ≤74ch; code/tool panes radius 8 |
| Agent ledger | row min 50; header 11/12/9/14; row label may wrap to 2 lines; detail inset 44; wave head padding 7/8/3; activity time column 59; counts/status 12; empty state radius 10 |
| Modal (existing vn-core chrome) | use the shared modal component, not these page radii, so it stays identical to Log/Setup |

Numbers and responsive breakpoints live in one table and are used by both the view and geometry tests. A raw `13.0` in a new widget not traceable to this table is a review finding.

### B4. Component map and implementation approach

Create `native/src/comms_view` (a module, not a crate) that renders a prepared, immutable `CommsViewModel`. Keep data collection in the workers and state transitions in pure helpers; `app.rs` keeps composing and action dispatch. The view is custom-painted enough to match the reference rather than a pile of default `ui.button` and `ui.label` calls.

| Mockup element | egui approach | Parity points to hit |
| --- | --- | --- |
| Page header + action buttons | Manual horizontal layout; local `ghost_button` helper with icon/label/count variants | 28/620 heading; 32-high bordered buttons; active Agents toggle tint; focus ring and hover; right alignment. |
| Focus bar | Fixed grid-like painter/layout inside a rounded `Frame`; two buttons with icon tiles and truncating galley ids; separate follow switch | workspace/session columns share remaining width; chevrons fixed at right; path/id ellipsis sits before status pill; toggle uses animated thumb; title/aria roles. |
| Panel stage + toggles | Three-mode layout state (`Split`, `Transcript`, `Agents`); each expanded mode has one grid track and hides the other pane; inner content is centred at a readable measure | split shows both panes; `>>` on the transcript and `<<` on Agents expand that pane across the full stage; the same control reverses it; top Agents button hides/restores the ledger; focus never falls into a hidden pane. |
| Source dialog | `egui::Modal` (custom picker chrome, not the default vn-core titlebar) + custom background/scrim; internal two-column fixed headers and separate `ScrollArea`s | dialog 860×476 (max constraints), radius 15, dim scrim, header/search, workspace 246 column, selected rows, counts, focus, backdrop and Escape; arrow/Enter keyboard behavior already demonstrated by the mockup. |
| Filter chips | Custom segmented control (`allocate_exact_size` + painter) and keyboard handling | 26 high, 2px well inset, active pill fill, 12pt; counts/labels; no browser-default button shading. |
| Search field | `TextEdit::singleline` inside a painted 32pt frame | placeholder ink at 4.5:1, inner icon left, clear affordance, Ctrl+F focuses; pixel-width search field. |
| Turn shelf | Bounded `ScrollArea::vertical().max_height(107)`; custom row buttons; a caret button in the header with `aria-expanded`/`aria-controls`; collapsed state hides the scroll area and swaps the summary to the active turn plus metrics | newest at bottom; active row tint/border; live dot and latest text alignment; selection swaps transcript without moving scrollbar policy. Toggling the shelf keeps the transcript scroll position and focus on the caret; the open-state caret points up like `^` and flips closed. |
| Transcript entries | `CollapsingState`-style rows with local painted header + separate body; reuse `vn_ui::markdown::document` for prose and local tool/think detail panes | 34pt toggle, hover, chevron rotation, preview hides when open, body measures, code pane radius. User bubble radius/border/tint and smaller text match. |
| Delegation chips | Custom pill buttons with violet tint and status dot; click yields `Action::FocusAgent(id)` | 28pt high, 7 radius, accessible label, keyboard activation, focus passes to the ledger row. |
| Agent pane | Painted header, `seg` filter, root row, wave headings, and rows; each row expands inline rather than opening a second modal | 50pt row, 25pt state glyph, label wrap/clamp 2 lines, status + elapsed right aligned; expanded detail shows outcome/now, start→finish, counts, activity timeline (59pt time column), prompt details; never shift row order. |
| Empty/loading/failure states | Shared empty-state widget with local scale, plus compact inline notices | Teaching empty state for no children and active filter; no false 0% placeholders. |
| Scroll areas | `ScrollArea::vertical` with no horizontal shrink, per-pane ids; local style for Comms scrollbars | Mockup's thin rounded handle vs theme's 12pt square bars — adopt the round handle only if egui style supports it cleanly; otherwise implement tiny custom scrollbar painting rather than ignore the difference. |
| Toast / focus / hover | `Area` bottom-centre and `ctx` temporary state | 180ms fade, role status, no pointer interception; local focus ring; hover transitions match 140ms. |

Use `Label::truncate()` / galley-aware ellipsis rather than the current character-count `comms_preview` for visual truncation; the tooltip still carries the full value. Where text needs `74ch`, compute the pixel width from the chosen body font at 13pt and cap the galley, not a constant guess.

**State:** extend `CommsUiState` to hold pinned workspace/session, auto-follow, selected turn, filter, query, `turns_collapsed`, expanded entry/agent IDs, `panel_mode` (`Split | Transcript | Agents`), picker preview workspace/search, plus viewer state. Key all expansion sets by durable IDs; reset only view defaults on scope changes. The existing `comms_follow` logic becomes the single follow-newest policy; selecting a session sets pinned and disables auto-follow. The Access page's session summaries and the worker's session-list feed are shared with the picker.

**New actions** (wired through existing `Action`/`PageState` pattern): `OpenSourcePicker`, `PreviewPickerWorkspace`, `SelectSession { workspace, session }`, `SetFollow(bool)`, `SelectTurn`, `SetCommsFilter`, `SetTranscriptQuery`, `ToggleEntry`, `ToggleAgent`, `SetAgentFilter`, `ToggleTurnShelf`, `FocusAgent`, `SetPanelMode(PanelMode)` (`Split`, `Transcript`, `Agents`), `OpenAttachment { id }`, `CloseAttachment`, `ViewerZoom`, `PdfPage`. Keep state changes in a `CommsViewAction` reducer so labels/focus rules are testable. Agent links from a full-width transcript restore split view before focusing the matching ledger row; the focused pane's toggle keeps focus and updates its label/arrow without changing scroll position.

**Reuse policy:** reuse vn-ui's markdown renderer, base typography install, icons, modal, theme and accessible widgets; paint the new Comms skin with local helpers rather than mutating generic widgets globally. Promote a primitive to `vn-ui` only if other vn-code pages need it. This preserves the rest of the suite.

### B5. Data and behavior required before skinning

The full Comms ledger depends on the worker work already described in [README](README.md): workspace/session listing, the two-pane picker, pinned vs follow-newest, multi-follow of child agents, catalog parsing with external/missing fallbacks, and agent timing/activity summaries. Build those as typed view models and test them without egui before layering the pixel skin. The skin is not allowed to parse raw JSON or iterate the session graph on every frame.

Model updates should be immutable snapshots or delta-revisions keyed by durable ids. Per-frame work is layout/painting only. The transcript and agent lists must be virtualised or bounded: do not lay out thousands of entries every frame. Cache markdown galleys and agent detail rows; invalidate by entry id + text revision.

### B6. Delivery order

| Step | Deliverable | Stops when |
| --- | --- | --- |
| 0. Contract | Freeze tokens, choose fonts, re-baseline mockup (if Inter) and record exact measurement sheet; add attachment cards + modal mockup state for review (mockup-only) | Font/scope decisions recorded; measurements match CSS |
| 1. Upstream hooks | Theme retention + `vn-shell` chrome profile (small PRs, defaults unchanged) | Tests show another app's defaults unchanged; custom theme/geometry survive first frame and dark toggle |
| 2. Worker/model | Session picker feed, multi-follow child agents, pinned/follow state, `CommsViewModel` | Worker tests pass; no UI changes yet |
| 3. View skeleton | Shell, header, focus bar, split stage, panes, scrolling, empty states | 1582×1044 structural boxes match; resizes at 1280/1120 do not overflow |
| 4. Widgets | Transcript, turns, agent ledger, source dialog, toast, hover/focus/animation parity | All mockup interactions work; screenshot diff reviewed |
| 5. Attachments | Clickable cards, viewer worker, modal content for image/PDF/text, states | Image/PDF modal acceptance and no-frame-thread-blocking tests pass |
| 6. Finish | Remove superseded old Comms rendering, docs, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `cargo build` | Existing native gates are green; review screenshots attached |

Do not remove the old Comms path until step 4 passes at the target viewports and the worker/timer tests are green. If upstream step 1 slips, the page-only scope is still shippable, but the whole-window screenshot claim must wait.

### B7. Acceptance matrix

- **Geometry:** at 1582×1044, rail 220, top bar 50, focus bar/page/panel bounds within 1 logical pt of the CSS boxes; pane gap 13; inspector width in the 320–372 range in split view; an expanded pane spans at least 95% of the stage width with inner content centred at the mockup measure; ellipsis starts at the same measured boundary.
- **Tokens:** color constants equal CSS hex values; no new untraced literals; contrast not below the measured mockup floor.
- **Behavior:** manual selection pins; follow switch/select/newest-session rule; search across session turns; filters; the Turns caret collapses/restores the rows without disturbing transcript scroll, and the collapsed header shows the active turn; turn switching; agent expand/collapse/All/Active/Collapse all; delegation chip focuses agent; `>>`/`<<` expand and restore; the top Agents button hides/restores; keyboard focus stays visible through each. Picker Escape/backdrop closes. No hidden action mutates a session.
- **Realtime:** while agents stream, no `.await`/blocking read/process spawn in the egui thread; bounded worker channels; coalesced repaint; one client, bounded child follows. Measure p95 frame cost at the target size with the fixture; document the number rather than claiming a smoothness adjective.
- **Responsive:** 1582×1044, 1440×900, 1280×820, 1120×760 behave as the mockup; window minimum 1120×760; verify Windows DPI 1.0/1.25/1.5 (logical layout remains the contract).
- **Tests/checks:** pure reducer/model tests, worker tests, native view geometry tests, a visual fixture through the real paint path where practical, and the repo's existing cargo gates. No new runtime dependency except `vn-pdf` with `render` for PDFs.

## C. Open decisions before implementation starts

1. **Fonts:** adopt bundled Inter/JetBrains Mono as the canonical type and refresh the mockup baseline, or accept that native glyphs differ from the Segoe-based screenshot? Recommended: adopt suite fonts.
2. **Shell scope:** include the 50pt top bar / 220pt rail / rounded selected tile from the mockup, requiring the small upstream theme + chrome profile hooks? Recommended: yes; otherwise the claim is page parity only.
3. **Document formats:** first pass is images + PDF + text/Markdown; Office formats get a clear no-preview state. Confirm or add specific formats before work starts.
4. **Attachment mockup extension:** add image + PDF cards and the default vn-core modal to the mockup as the visual contract for step 5. This is design work, not in the current mockup build.

The SDK feasibility table and real-time worker design remain in [README.md](README.md#is-this-possible-with-the-current-rust-sdk). This plan does not alter any of the quoted pins or add a transport.
