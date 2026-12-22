# Native typography contract

The mockup's computed styles are the typography source of truth. The Rust
ledger does not approximate them with vn-ui's Inter/JetBrains faces.

| Role | Font | Size | Weight |
| --- | --- | --- | --- |
| Page title (`Comms`) | Segoe UI Variable Text | 28 | 620 |
| Pane heading (`Agents`), dialog heading | Segoe UI Variable Text | 14 / 18 | 640 |
| Source values, entry titles | Segoe UI Variable Text | 13 / 12.5 | 620 |
| Body copy, Markdown prose | Segoe UI Variable Text | 13 | 400 |
| User prompt, Think body, agent outcome/detail copy | Segoe UI Variable Text | 12.5 | 400 |
| Navigation, filters, header buttons, agent segments | Segoe UI Variable Text | 12.5 / 12 | 550 |
| Labels, counts, timestamps, state text | Segoe UI Variable Text | 12 | 400–650 as in CSS |
| Agent names, session id, tool tags, inline code | Cascadia Mono | 12 | 650 / 600 / 400 |

The numbers come from `typography-computed.json`, produced by opening the mockup
in headless Chrome at 1582×1044 and reading `getComputedStyle` for every visible
text run.

## How the native app gets them

`native/src/typography.rs` reads `%WINDIR%/Fonts/SegUIVar.ttf` (Segoe UI
Variable) and `%WINDIR%/Fonts/CascadiaMono.ttf`. `VNCODE_SANS_FONT` and
`VNCODE_MONO_FONT` override the file paths. Both are variable fonts:

- Segoe UI Variable gets a separate egui font face for each CSS weight and
  optical size. The CSS `font-optical-sizing: auto` behaviour is represented by
  setting `wght` to the computed weight and `opsz` to the CSS font size.
- Cascadia Mono gets its own `wght` face for 400, 600 and 650.

If the system fonts are absent, the app falls back to vn-ui's bundled
Inter/JetBrains pairs; it never downloads or redistributes the Microsoft faces.

`native/src/app.rs` addresses those faces only through `typography::sans` and
`typography::mono`, and the ledger's `ledger_text`, `ledger_mono_text` and
Markdown paragraph builders carry the CSS size and weight explicitly.

Paragraph runs and inline code use the computed 13 px / 21.06 line height and
12 px code font. Other Markdown block types (lists, fenced code, tables) still
come from vn-ui's Markdown renderer and use its theme sizes until ported.
