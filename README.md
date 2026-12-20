# vn-code

<p>
  <img alt="Language: JavaScript" src="https://img.shields.io/badge/language-JavaScript-f7df1e?logo=javascript&logoColor=black"> <img alt="Runtime: Node.js" src="https://img.shields.io/badge/runtime-Node.js-339933?logo=nodedotjs&logoColor=white"> <img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-blue"> <img alt="Platforms: Windows | macOS | Linux" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey">
</p>

Agent-Human ADE ⌨️

![vncode: the plugin pack, a Node application - the vncode README header](./assets/vncode-banner7.png)


## Run

| Windows | macOS / Linux |
|---|---|
| `scripts\run-web.bat` | `./scripts/run-web.sh` |

`run-web` starts the pinned harness (`npx @deepseek-ai/dsh@<pin> web --no-open`), watches for
the `dsh web:` ready line and opens **that URL** in Google Chrome, falling back to your default
browser. Chrome is looked for on PATH, in the standard install folders, and in the App Paths
registry on Windows; `-DefaultBrowser` skips it and `-NoBrowser` opens nothing.

The harness runs in the **foreground** of that window: Ctrl+C stops it. A machine needs the
pack installed once - `scripts\setup\install.bat` / `./scripts/setup/install.sh` - and every
run after that is the one file above. `-Help` lists every flag, `-Port <n>` moves it off the
default 3080, and `-DshHome <dir>` points one run at another harness home.

The DeepSeek key belongs to the harness, not to the launcher: it resolves `DEEPSEEK_API_KEY`
from the environment, then a `.env` beside the launcher, then `<home>/.env`. Add one in the
harness under **Settings > Models**, or put that line in `<home>/.env`.

The URL is opened only when it names a **loopback** address, and the launch token is never
written to a file - both rules are in [SECURITY.md](SECURITY.md).

## Native companion (optional)

[`native/`](native/README.md) contains `vn-code`, a pure-safe Rust desktop app built with
[vn-core](https://github.com/vecnode/vn-core) and
[dsh-rust-sdk](https://github.com/vecnode/dsh-rust-sdk). It has two targets: a **Web
harness** mode that starts the pinned DSH web command directly with Node and
synchronizes this checkout's profile links and skills itself (no PowerShell, batch file
or npm wrapper), and an **SDK session** mode that owns a headless `dsh --profile sdk`
child for non-prompt session control (Resume, New session, working directory, Wait for
idle) and live observation. Logs and Setup are modals; prompting is disabled. The
supervisor threads are separate from the egui frame thread, so no SDK call or launcher
wait blocks the window.

```sh
cargo run --manifest-path native/Cargo.toml
```

On Windows, DSH's sandbox labels the workspace Low. The repository's `.cargo/config.toml`
keeps Cargo's output in `../.vncode-target`, outside that labeled tree, so
`cargo build --release` produces a normal-permission executable at
`../.vncode-target/release/vn-code.exe`; run that copy. See [`native/README.md`](native/README.md).

It needs Rust 1.95 or newer. The web target needs the checkout (`.dsh-version.json` and
`packages/`), Node.js and a browser; it finds a matching `@deepseek-ai/dsh` package or
installs it once. The SDK target needs a directly executable DSH runtime (a `.exe` on
Windows; npm's `.cmd`/`.ps1` shim is rejected by the SDK). The app keeps its own data
folder and harness home for the SDK target, and uses the DSH home ladder for the web
target. It cannot attach to a DSH web process that is already running yet; skills/plugins
inventory and session history also wait on upstream protocol APIs.

## Plugins

Every package's own README is the reference for what it does, why it is built that
way and what it touches. The exact versions are in
[`.dsh-version.json`](.dsh-version.json).

| Package | What it adds |
|---|---|
| [`dsh-audio`](packages/dsh-audio/README.md) | Waveform audio tab, plus the Media panel. |
| [`dsh-browser`](packages/dsh-browser/README.md) | Browser tab and `browser_*` tools (shipped, disabled). |
| [`dsh-cmdbar`](packages/dsh-cmdbar/README.md) | Read-only command bar for the agent's own commands. |
| [`dsh-comfyui`](packages/dsh-comfyui/README.md) | Seven `comfy_*` tools and six skills for ComfyUI graphs. |
| [`dsh-deckcraft`](packages/dsh-deckcraft/README.md) | Four `deck_*` tools over the DeckCraft CLI for slides. |
| [`dsh-deliverables`](packages/dsh-deliverables/README.md) | Review tab: image changes drawn as pictures. |
| [`dsh-diagrams`](packages/dsh-diagrams/README.md) | Mermaid, TikZ and the Diagram Design kit as `diagram_*` tools. |
| [`dsh-docker`](packages/dsh-docker/README.md) | Nine `docker_*` tools and a Docker tab (Docker or Podman). |
| [`dsh-editor`](packages/dsh-editor/README.md) | CodeMirror 6 editor tabs with Markdown preview and PDF export. |
| [`dsh-frontend-craft`](packages/dsh-frontend-craft/README.md) | Five `fe_*` tools, a 61-rule detector and the Frontend tab. |
| [`dsh-gittree`](packages/dsh-gittree/README.md) | Read-only History tab with the workspace commit graph. |
| [`dsh-huggingface`](packages/dsh-huggingface/README.md) | Five `hf_*` tools over the `hf` CLI and the local HF cache. |
| [`dsh-hyperframes`](packages/dsh-hyperframes/README.md) | Six `anim_*` tools that author, check and render HyperFrames. |
| [`dsh-image`](packages/dsh-image/README.md) | Image viewer tab: fit, zoom, pan and inspect pixels. |
| [`dsh-image-upscale`](packages/dsh-image-upscale/README.md) | Four `upscale_*` tools over Real-ESRGAN and local torch. |
| [`dsh-media`](packages/dsh-media/README.md) | The pack's ffmpeg owner: `media_probe`, `media_run`, `media_frames`. |
| [`dsh-modal`](packages/dsh-modal/README.md) | Shared modal dialog service (open, alert, confirm, prompt). |
| [`dsh-ocr`](packages/dsh-ocr/README.md) | One `ocr` tool: tesseract or Windows OCR, with caveats stated. |
| [`dsh-ollama`](packages/dsh-ollama/README.md) | Five `ollama_*` tools over the local Ollama daemon. |
| [`dsh-open-in-app`](packages/dsh-open-in-app/README.md) | Open In... file-manager entries (Explorer, Finder, xdg-open). |
| [`dsh-pdf`](packages/dsh-pdf/README.md) | Five `pdf_*` tools over pdf.js, plus the PDF reader tab. |
| [`dsh-proto-lab`](packages/dsh-proto-lab/README.md) | Five `lab_*` tools for p5.js and openFrameworks prototypes. |
| [`dsh-rea`](packages/dsh-rea/README.md) | Five `rea_*` tools over the local REA install, with stored reports. |
| [`dsh-research`](packages/dsh-research/README.md) | Nine `rs_*` tools over a claim/source ledger, plus eight skills. |
| [`dsh-rightbar`](packages/dsh-rightbar/README.md) | The right bar: tab strip, docking panel and tab registry. |
| [`dsh-rightbar-files`](packages/dsh-rightbar-files/README.md) | Files tab type on the right bar (open, rename, delete). |
| [`dsh-rust-dev`](packages/dsh-rust-dev/README.md) | Six Rust tools over your cargo/rustc/rustup, plus four skills. |
| [`dsh-screenshot`](packages/dsh-screenshot/README.md) | Four `shot_*` tools for pages, windows, screens and README images. |
| [`dsh-shaders`](packages/dsh-shaders/README.md) | Seven `shader_*` tools that compile, draw and measure GLSL. |
| [`dsh-skills`](packages/dsh-skills/README.md) | Skills browser: read and edit every skill this conversation loads. |
| [`dsh-sql-server`](packages/dsh-sql-server/README.md) | Seven `sql_*` tools over SQL Server (container or sqlcmd). |
| [`dsh-supercollider`](packages/dsh-supercollider/README.md) | Eleven `sc_*` tools over a warm sclang session and scsynth. |
| [`dsh-tables`](packages/dsh-tables/README.md) | `table_write`/`table_read`: one JSON spec to LaTeX, DOCX, CSV, PNG. |
| [`dsh-themes`](packages/dsh-themes/README.md) | Pack header controls, themes, screenshot, zoom and left-band rows. |
| [`dsh-ui-state`](packages/dsh-ui-state/README.md) | Pack UI state persisted host-side: zoom, theme and layout. |
| [`dsh-video`](packages/dsh-video/README.md) | Video player tab with facts, chapters and remux/transcode. |
| [`dsh-vn-master`](packages/dsh-vn-master/README.md) | Pack's final layer: disables telemetry rows and `dsh-browser`. |
| [`dsh-wsl`](packages/dsh-wsl/README.md) | Three `wsl_*` tools over the machine's own WSL distribution. |

The pack used to ship its own Files panel (`dsh-files`, earlier `dsh-focus`); that
was retired when the harness grew a real right Sidebar, and the installer prunes
the old names so an upgrade cannot double-mount.

## Third-party content the pack vendors

Some bundles carry somebody else's work inside them. Nothing is fetched at run
time — the profile installs a bundle as a live link, so an engine the plugin needs
on both sides of the app has to be on disk — and every vendored tree keeps its
upstream `LICENSE` beside its bytes.

| what | bundles | how it is kept honest |
|---|---|---|
| **Mermaid** 11.17.2 (`lib/vendor/mermaid.min.js`) | `dsh-diagrams` | `node packages/dsh-diagrams/vendor/build.mjs --check` re-hashes the recorded sha256 |
| **Diagram Design** — 204 worked examples, 44 documented visual types, 62 reference documents, MIT, [`cathrynlavery/diagram-design`](https://github.com/cathrynlavery/diagram-design) | `dsh-diagrams` | `node packages/dsh-diagrams/vendor/design/build.mjs --check` re-hashes the whole 277-file tree OFFLINE against a pinned commit |
| **pdf.js** 6.3.289 (`lib/vendor/pdf.min.mjs` + worker, cmaps, fonts, wasm) | `dsh-pdf` | `node packages/dsh-pdf/vendor/build.mjs --check`, per-file hashes plus a digest per tree |
| **Impeccable** 4.6.0 (`@2f46b7a`, Apache-2.0) — the 24-command skill corpus and 41 references, the 61-rule registry, and the detector built from the same `crates/core` + `crates/foundation` to `detect_bg.wasm` (4,558,054 bytes) + its CommonJS glue | `dsh-frontend-craft` | `node packages/dsh-frontend-craft/vendor/impeccable/build.mjs --check` re-hashes every vendored file offline against a pinned commit; the engine is built HERE from that pin (`build-engine.mjs`, 54 s cold) with its Apache `LICENSE` and `NOTICE.md` beside it, and `VERSION.json` records the four textual transforms as well as every byte |
| **Radiant** — 106 shader pages, 79 extracted fragment sources, MIT, [`pbakaus/radiant`](https://github.com/pbakaus/radiant) | `dsh-shaders` | `node packages/dsh-shaders/vendor/radiant/build.mjs --check` re-derives the catalogue from the committed pages OFFLINE; pages are byte-identical, and the two that are not statically extractable are named with the reason |
| **shader-skills** — 20 GLSL modules, 11 templates, 11 gallery pieces, 14 references, MIT, [`gokayfem/shader-skills`](https://github.com/gokayfem/shader-skills) | `dsh-shaders` | `node packages/dsh-shaders/vendor/shader-skills/build.mjs --check` re-derives the dependency closure offline, and the catalogue records which gallery piece proves each template |
| **awesome-glsl** — a 48-link curated index (**no shader code**), MIT, [`vanrez-nez/awesome-glsl`](https://github.com/vanrez-nez/awesome-glsl) | `dsh-shaders` | `node packages/dsh-shaders/vendor/glsl-links/build.mjs --check` proves `links.json` still matches the vendored markdown |
| **p5.js** 1.11.13 (`lib/vendor/p5.min.js`, LGPL-2.1) | `dsh-proto-lab` | `node packages/dsh-proto-lab/vendor/build.mjs --check` re-hashes the recorded bytes offline. 1.x on purpose: it is the last line with a self-contained classic-script browser build, which is what a run opened straight off the filesystem needs |
| **Academic presentation best practices** — David Hirshleifer's checklist (PDF) plus a distilled reference, MIT, [`Gabberflast/academic-pptx-skill`](https://github.com/Gabberflast/academic-pptx-skill) | `dsh-deckcraft` | `node packages/dsh-deckcraft/checks/check-deck.mjs` re-hashes the committed PDF against `reference/SOURCE.md` and asserts the distillation still cites the source |
| **CodeMirror 6** (`lib/vendor/cm6.min.js`) and the forked shipped client bundles | `dsh-editor`, `dsh-rightbar`, `dsh-open-in-app` | the bundle's own version marker and the forked trees' hashes, both asserted by `scripts/checks/` |

A vendored tree names its pin in a `SOURCE.json`/`VERSION.json` and — where the
copy differs from upstream at all — says so in a `NOTICE.md`: the Diagram Design
kit is line-ending-normalized to LF so a Windows checkout cannot report phantom
drift, and that is the only change to it. A pin bump is deliberate — `--update-pin`,
rebuild, review the diff, run the package's own check.

## Security & license

- **AGPL-3.0-only** - see [LICENSE](LICENSE). Copyright (C) 2026 **vecnode**.
  The pack is copyleft: you may run, study, change and share it, and a version
  you **distribute or offer over a network** must carry its source under the same
  license. That is deliberate - vn-code is not to become a closed product on
  somebody else's bench. A commercial exception is available on request; see
  [CONTRIBUTING.md](CONTRIBUTING.md) for the CLA that keeps that possible, and
  [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the vendored trees that keep
  their own licenses (Apache-2.0, MIT, LGPL-2.1) and are **not** relicensed by this.
- [SECURITY.md](SECURITY.md): the threat model, the launch token, the code this pack
  runs on purpose (`dsh-supercollider`'s interpreter and its `eval` route among them),
  what the pack deliberately does not do, and how `check-no-secrets.mjs` keeps a
  credential out of a commit. Report a vulnerability privately, as described there.
- [ARCHITECTURE.md](ARCHITECTURE.md) is the deep dive; [docs/](docs) holds install,
  distribute, compatibility and per-host notes.
