<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo/vn-code-white-512.png">
  <img src="assets/logo/vn-code-512.png" alt="vn-code" width="112">
</picture>

<br>

# vn-code

<p>
  <img alt="Language: JavaScript" src="https://img.shields.io/badge/language-JavaScript-f7df1e?logo=javascript&logoColor=black"> <img alt="Runtime: Node.js" src="https://img.shields.io/badge/runtime-Node.js-339933?logo=nodedotjs&logoColor=white"> <img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-blue"> <img alt="Platforms: Windows | macOS | Linux" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey"> <img alt="DeepSeek Harness 0.2.2-rc.5" src="https://img.shields.io/badge/dsh-0.2.2--rc.5-4f8cff">
</p>

<p>
  Agent-Human ADE ⌨️<br>
  Bundles <a href="packages/">Plugins</a>, <a href="docs/">Skills</a> and <a href="docs/">Interfaces</a>
</p>

</div>

![vncode: the plugin pack, a Node application - the vncode README header](./assets/vncode-banner7.png)

Cross-platform Node ADE with core [DSH](https://www.deepseek.com/harness/en/) for professional Engineering and Design: every plugin is **Node.js** (plain JavaScript bundles, zero npm dependencies), and so is every launcher - the **plugin pack** has no native code and nothing to compile. The launchers run on **Windows, macOS and Linux**.

A separate optional **native companion** app - a Rust desktop control surface for an owned headless DSH runtime - lives in [`native/`](native/README.md). It is built with [vn-core](https://github.com/vecnode/vn-core) and is not part of the plugin install target or the web profile; nothing in the pack installs, loads, or builds it, so the pack still runs on Node.js and npm alone. The release zip is the tracked repository tree, so the companion's source travels with it, but it is not a bundle or a launcher.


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
harness** mode that starts/stops the same `scripts/run-web` worker as `run_web.bat`, and
an **SDK session** mode that owns a headless `dsh --profile sdk` child for non-prompt
session control (Resume, New session, working directory, Wait for idle) and live
observation. Logs and Setup are modals; prompting is disabled. The supervisor threads are
separate from the egui frame thread, so no SDK call or launcher wait blocks the window.

```sh
cargo run --manifest-path native/Cargo.toml
```

It needs Rust 1.95 or newer. The web target uses the checkout's run-web worker (so
`.dsh-version.json` and `scripts/run-web` must be present, with Node/npx as run_web
requires); the SDK target needs a directly executable DSH runtime (a `.exe` on Windows;
npm's `.cmd`/`.ps1` shim is rejected by the SDK). The app keeps its own data folder and
harness home for the SDK target, and uses run_web's home for the web target. It cannot
attach to a DSH web process that is already running yet; skills/plugins inventory and
session history also wait on upstream protocol APIs.

## Plugins

Every package's own README is the reference for what it does, why it is built that
way and what it touches. The exact versions are in
[`.dsh-version.json`](.dsh-version.json).

| Package | What it adds |
|---|---|
| [`dsh-audio`](packages/dsh-audio/README.md) | A waveform surface for WAV, AIFF and FLAC: one track per channel, dBFS, selection and playback. It also draws the Media panel, which lists every audio, image, video and GIF file in the workspace. No microphone, no device list, no output routing. |
| [`dsh-browser`](packages/dsh-browser/README.md) | The Browser tab, replacing the shipped iframe one: a page rendered on the host in a disposable engine behind an https-only egress gate. It answers with a screenshot, post-script text and measured styles, for the tab and for three `browser_*` tools. Built and shipped but turned OFF, because the master layer disables the row. |
| [`dsh-cmdbar`](packages/dsh-cmdbar/README.md) | The command bar: the agent's own commands in a bottom dock, as a read-only transcript of the conversation log. It follows whichever conversation is on screen. |
| [`dsh-comfyui`](packages/dsh-comfyui/README.md) | ComfyUI as a surface the agent can build against: seven `comfy_*` tools turn a small readable project spec into the canvas the app opens and the prompt `/prompt` accepts, validate it against the server's own `/object_info` with ComfyUI's own error types, and report what a run produced. Every answer names the rung it reached (`v1-structural` to `v4-executed`), so a graph that compiles is never called one that runs, and with no server it still checks the files on disk and names a missing checkpoint beside the nearest one. `comfy_cli` drives comfy-cli as a second, independent path, and six skills teach the fundamentals, the two workflow formats and how to write a node class. |
| [`dsh-deckcraft`](packages/dsh-deckcraft/README.md) | Slides from the chat: four `deck_*` tools over the DeckCraft CLI (MIT OR Apache-2.0). `deck_commands` lists the command ids the build offers, `deck_run` saves a `.deckcraft` in the workspace, `deck_export` renders the slides to PNG so you can look at them. Nothing is hardcoded: DeckCraft's "every button is a command" contract is the API. |
| [`dsh-deliverables`](packages/dsh-deliverables/README.md) | The turn's changed-files card and its Review tab, as a generated fork of the shipped deliverables bundle. Its one behavior change: a PNG/JPEG/GIF/WebP/SVG change is drawn as the picture in the Review tab and its hover preview, instead of "Binary file; changes cannot be shown". Text diffs, deleted files and non-image binaries keep the shipped view. |
| [`dsh-diagrams`](packages/dsh-diagrams/README.md) | Mermaid, TikZ and the Diagram Design kit as tabs and as seven `diagram_*` tools. The kit 204 examples and 44 documented types are vendored at a pinned commit and browsable on the index page. Every write, including a self-contained HTML document, is validated before it is stored. A fourth kind, `figure`, goes further: a JSON spec is measured, laid out and routed on the host into one vector figure at a paper's column width, and `reference/figures/` rebuilds two published figures as its benchmark. |
| [`dsh-docker`](packages/dsh-docker/README.md) | Docker or Podman as a surface: nine `docker_*` tools over the machine's own CLI, argv-only, with every removal confirmed by repeating the target. `docker_start` launches Docker Desktop or a podman machine and waits for the **daemon**. A Docker tab lists containers and images with their logs, and there is no `exec`, no `system prune` and no free-form `run`. |
| [`dsh-editor`](packages/dsh-editor/README.md) | Text and code tabs over a vendored CodeMirror 6, with save/create and a Markdown preview. The preview exports the file as a PDF on the Desktop (the browser on the machine does the printing). Every extension is mapped through a guard, so an older engine opens the document unhighlighted instead of killing the tab. It also backs the `.scd`, diagram-source and research-document editors. |
| [`dsh-frontend-craft`](packages/dsh-frontend-craft/README.md) | Front-end design craft: Impeccable's Apache-2.0 corpus vendored at a pinned commit, plus its 61-rule detector built to WebAssembly inside the package. Five `fe_*` tools include `fe_render`, which renders a page in headless Chrome or Edge and measures contrast, tap targets and overflow. There is no `npx impeccable`, no engine download and no network. A Frontend tab shows findings, artifacts and the direction round. |
| [`dsh-gittree`](packages/dsh-gittree/README.md) | A read-only History tab: the workspace commits as a graph rail with lanes, merges and PR chips. Each commit lists the files it touched. It never runs a write. |
| [`dsh-huggingface`](packages/dsh-huggingface/README.md) | The Hub as a surface the agent can interrogate before it downloads: five `hf_*` tools over the machine's own `hf` CLI and the cache on disk. `hf_repo` gives one repo's licence, gated flag, weight (the Hub's `used_storage`, labelled as such) and whether this disk already has it — complete, metadata-only, stale or absent; `hf_status` counts the stubs that look cached and cannot load; `hf_cache` verifies and reclaims, with an unconfirmed removal being the CLI's own dry run; `hf_download` reports the weight, refuses over a ceiling, and needs the repo id repeated back. For a repo already cached it also sizes the LOAD — parameters from the weight bytes, the KV cache per token from the checkpoint's own attention heads, and a context table that says FITS against the `freeBytes` you pass — without loading the model. Two skills teach the CLI and the cache layout. Host-only, zero npm dependencies, no bundled engine. |
| [`dsh-hyperframes`](packages/dsh-hyperframes/README.md) | Moving figures: six `anim_*` tools author a composition as HTML, check it, look at its stills and render it to MP4 through the HyperFrames CLI (Apache-2.0). `anim_check` runs the linter and then a real browser audit, passing every finding through with the frames around it; a `browserSkipped` report is never reported as a pass. `anim_scene` places a figure the pack already produced, because HyperFrames has no TeX and no chart library. Every answer names the rung it reached (`a0-source` to `a4-rendered`), and a render that follows a failing check is refused. It never runs `npx` and never installs anything, and three worked UI examples ship as lint-clean projects with a caption file each. |
| [`dsh-image`](packages/dsh-image/README.md) | An image viewer that fits, zooms and pans, and reads the source pixel under the pointer. It opens from the Files tab and the Media panel. |
| [`dsh-image-upscale`](packages/dsh-image-upscale/README.md) | Four `upscale_*` tools over Real-ESRGAN, through the Python and torch this machine already has. It writes a NEW file and never the original, a manifest batch is a dry run by default, and the weight fetch refuses without `confirm`. Host-only, with no engine bundled. |
| [`dsh-media`](packages/dsh-media/README.md) | The pack ffmpeg owner: `media_probe`, `media_run` and `media_frames` over a pinned, SHA-256-verified ffmpeg copy. It also serves the Range routes the video tab streams through. No other package ships ffmpeg. |
| [`dsh-modal`](packages/dsh-modal/README.md) | The shared dialog surface (`modals` service) every control in the pack draws through. One dismissal and one focus model, instead of one per panel. |
| [`dsh-ocr`](packages/dsh-ocr/README.md) | One `ocr` tool over `tesseract` from PATH or, on Windows with nothing installed, the OCR engine Windows itself ships. It names the engine, the language and the page count, and refuses a missing language with the list of what it can read. Every answer is stated to be a transcription. |
| [`dsh-ollama`](packages/dsh-ollama/README.md) | Five `ollama_*` tools over the machine's own daemon: status that names `ollama serve` when nothing answers, one bounded inference with the daemon's own token counts and durations, and a benchmark that refuses fewer than 3 runs and reports a median with spread. Pull and delete require the tag repeated back, and embeddings report cosine similarity. A loopback fence refuses a daemon on another machine before any request. |
| [`dsh-open-in-app`](packages/dsh-open-in-app/README.md) | The file-manager half of *Open In…*, patched to open the OS file browser directly. `explorer.exe` on Windows, `open` on macOS, `xdg-open` elsewhere, WSL-aware. |
| [`dsh-pdf`](packages/dsh-pdf/README.md) | PDF as a surface the agent can read: `pdf_info`, `pdf_read`, `pdf_find`, `pdf_render` and `pdf_scan` over vendored pdf.js. A reader tab adds thumbnails and bookmarks. A scanned page is reported as a scan rather than returned empty. |
| [`dsh-proto-lab`](packages/dsh-proto-lab/README.md) | A prototyping lab the agent fills: five `lab_*` tools write a run into the workspace own `lab/<runtime>/<slug>/`. p5.js sketches open in a browser, and openFrameworks runs are three real C++ files built with your own projectGenerator and `make`. A runtime registry makes a third language one module and one line, and verification is a ladder that names the tier it reached. |
| [`dsh-rea`](packages/dsh-rea/README.md) | Reverse engineering as a surface, over your own REA install (MIT): `rea_status`, `rea_inspect` (a target becomes a stored investigation), `rea_read` (walk it by line range), `rea_snapshot` (export/import one JSON bundle) and `rea_report` (a Markdown evidence report). The target is scoped to the workspace or an `allowRoot`; a URL needs an explicit opt-in, and nothing is ever installed. |
| [`dsh-research`](packages/dsh-research/README.md) | Research as a folder you keep: `RUN.json` plus a `passport.json` that records your instruction and every gate answer in your own words. Nine `rs_*` tools work over an append-only claim and source ledger, where numbers are data and a method record screening counts cannot increase. A disclosure record must be complete before the submission folder prints it, and two frame gates are answered by a person. Eight skills teach the tool surface, the method layer and the ethics layer. |
| [`dsh-rightbar`](packages/dsh-rightbar/README.md) | The right bar: tab strip, docking panel, expand button, Start page, and the `sidebarRight` service every tab type registers into. It is a generated fork of the shipped bar, so its layer disables the original rows. |
| [`dsh-rightbar-files`](packages/dsh-rightbar-files/README.md) | The Files tab type on that bar: a fork of the shipped file tree with open, rename and delete. It hands a file to the editor, image, audio or video tab that owns it. |
| [`dsh-rust-dev`](packages/dsh-rust-dev/README.md) | Rust as a surface: six tools over the machine's own `cargo`, `rustc` and `rustup`. `rust_status` reports the four facts that fail independently, `cargo_check` parses `--message-format=json` into codes and `file:line:column` with duplicates collapsed, and `rust_deps` answers duplicate versions and feature chains. `rust_backtrace` classes frames into your code, a dependency or the runtime. Four skills cover workspaces, diagnostics, debugging and egui/eframe/wgpu apps, and every cargo call is `--offline` unless `fetch: true`. |
| [`dsh-screenshot`](packages/dsh-screenshot/README.md) | Screenshots worth publishing: `shot_url` renders a page in a disposable headless Chrome or Edge with every other name resolved to `NOTFOUND`, at a named viewport with dpr, dark, full page or an element clip. `shot_window` and `shot_screen` capture a real application window or the display on Windows, and say so in one sentence elsewhere. `shot_place` writes a deterministic file plus a manifest and returns the README `<img>` block with alt text required. No git, no credential, no bundled engine, three skills. |
| [`dsh-shaders`](packages/dsh-shaders/README.md) | GLSL that compiles for real: seven `shader_*` tools drive the machine's own browser, and every answer names the rung it actually reached (`v1-static` to `v4-measured`). Five dialects are kept apart because they are not interchangeable, and desktop GLSL is refused rather than faked. `shader_target` emits a web page, a `.frag` pair, ISF, an FFGL scaffold or Shadertoy names. A Shaders tab draws the live preview with one slider per `@param`. |
| [`dsh-skills`](packages/dsh-skills/README.md) | The Skills browser: a header button opens every skill this conversation loads, with its markdown and inline editing. It reads the same registry the agent does, so what you see is what is in effect. |
| [`dsh-sql-server`](packages/dsh-sql-server/README.md) | Seven `sql_*` tools over a container this row owns or the `sqlcmd` already on PATH. It keeps apart the four facts that fail independently: a server, a client, a listening port and the machine-wide ODBC driver. `sql_server start` waits until the server answers a statement, and `sql_script` loads a dump with BOM-aware code pages. |
| [`dsh-supercollider`](packages/dsh-supercollider/README.md) | SuperCollider the agent can play: eleven `sc_*` tools over one warm `sclang` session (about 31 ms a call, with state kept) and a hand-written OSC client to `scsynth`. The installed `.schelp` reference is indexed for `sc_help`, and the `.scd` workflow opens in the editor. Five skills teach the language, SynthDefs and live coding, and every example in them is compiled by a check. |
| [`dsh-tables`](packages/dsh-tables/README.md) | Tables a paper can print: one JSON spec (grouped headers with derived spans, row and column spans, tinted bands, best-value emphasis per column per family, maths) compiles to LaTeX booktabs, Markdown, DOCX and CSV from one resolved grid, plus a PNG of the LaTeX actually setting. `table_write` states the rung it reached (`t0-spec` to `t4-drawn`), and `reference/tables/` rebuilds three published tables as its benchmark. |
| [`dsh-themes`](packages/dsh-themes/README.md) | Header controls for themes (Nord, Monokai, Hacker, Cyber), screenshot and page zoom, the Markdown paper and the pack branding, the app-wide scrollbars (16px on both axes), and the left band's row of Settings, Plugins, Media, Skills, Feedback and Sign in. It also hides the shipped account-menu Feedback row, whose door the band now carries. |
| [`dsh-ui-state`](packages/dsh-ui-state/README.md) | The pack's own UI state, remembered host-side: zoom, theme, dock and column widths. It outlives the process, so a restart keeps the layout you left. |
| [`dsh-video`](packages/dsh-video/README.md) | A player tab that streams and seeks any container the browser can decode. An ffprobe facts panel names codec, size and frame rate, and one click remuxes when the browser cannot decode it. |
| [`dsh-vn-master`](packages/dsh-vn-master/README.md) | The pack's final layer: it installs last, so its row decisions win. It disables the four feedback/telemetry rows and the pack's own `browser` row, which is built and shipped deliberately off. Pack-wide row patches belong here. |
| [`dsh-wsl`](packages/dsh-wsl/README.md) | The POSIX half of this pack, testable on Windows: `wsl_status`, `wsl_run` and `wsl_path` over the machine's own WSL. `wsl_run` takes one argv array, never a shell string, with a deadline, a tree kill and a 1 MB cap per stream. The distribution is always named, because a Docker Desktop machine defaults to `docker-desktop-data`. |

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
