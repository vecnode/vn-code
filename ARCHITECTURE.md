# ARCHITECTURE.md — the pack on one page

A plugin pack for **one install target**: the DeepSeek Harness **web** profile
(`npx @deepseek-ai/dsh web`, profile `web` under `$DSH_HOME`, default `~/.dsh`).
Every plugin here is a standard dsh **bundle**; nothing patches a harness file,
and there is no desktop edition and no native code in the plugin pack. `scripts/run-web.*`
is the whole front door: it decides the harness home (a portable `<tree>/.vncode/home`,
else `$DSH_HOME`, else `~/.dsh`), runs the pinned `dsh web --no-open`, watches the ready
line and opens that URL in Chrome. It owns the harness, the ready line and the browser
tab, and it is plain Node, batch and POSIX shell — there is nothing to compile for the
pack.

## Native companion

[`native/`](native/README.md) is a separate, optional Rust desktop app named `vn-code`. It
is built with [vn-core](https://github.com/vecnode/vn-core) and starts the pinned
**Web harness** directly with Node: profile links and skills are synchronized in Rust,
the ready loopback URL opens in the browser, and the process tree is stopped on request.
It uses the same brand and shell crates as the other `vn-*` apps and keeps its own data
folder for preferences and npm cache; the web harness uses the same `DSH_HOME` ladder as
`scripts/run-web`, so it reaches the same chats. It is not installed by the plugin
installer and not loaded by the web profile. The release zip is the tracked repository
tree, so the companion's source travels in it; the pack's installer still ignores it. A
dedicated supervisor thread owns all launcher I/O so the egui frame thread never blocks.
Attaching to an already-running DSH web process is future work, not a native app feature
yet.

The three planes below are the whole system — what npm ships, what the `web`
profile boots, and what the page renders:

![Three planes of one install target: npm ships the bundle and its pinned vendor trees; the web profile live-links them and composes its rows at boot from the pinned line plus the pack's layers, the host half mounting the services behind the session cookie; the page loads the client bundle into the module table and calls back over authenticated exact-path routes](./assets/architecture.svg)

## How a plugin ships

- An npm package with `dsh.bundle` plus `cordis.patch.yml`. A UI plugin adds
  `dsh.client` and an `exports["./client"]` browser bundle.
- The browser bundle is a hand-written **module table** entry
  (`window.__ModuleLoader__.load({ id, factory })`) — no build step — except the
  few bundles marked GENERATED, which are forks of shipped ones or vendored
  engines.
- The installer live-links the package folders into the profile. A bundle edit
  shows up on a **page refresh** — the host stat-polls every client bundle
  (`dsh-client-hmr`, 500 ms) and republishes it through `rebuilt()`, re-reading
  the file, so nothing has to be restarted for it; a change to a *row*, or to a
  package's `lib/index.js` host half, is composed at boot, so it needs a
  **restart**.

## Rows, and who owns them

Core rows come from the pinned line. The pack adds its own rows and may
disable/replace a core row **in its own layer** — a later layer wins per row.

- `dsh-vn-master` installs **last**, so it is the pack's final word on any row.
  Pack-wide patches belong there: today it disables the four feedback/telemetry
  rows **and** the pack's own `browser` row (built, shipped and deliberately off —
  only this layer's two lines re-enable it).
- A package that **replaces** a row carries that row's disable with it
  (`dsh-rightbar` disables `ui-sidebar-right` / `ui-sidebar-files`,
  `dsh-open-in-app` disables `ui-open-in-app`), so a partial install still mounts
  exactly one of each surface.

## The plugins

| package | row | what it is |
|---|---|---|
| `dsh-vn-master` | `master` | the final layer: no-op host row + pack-wide row patches |
| `dsh-rightbar` | `rightbar` | the right bar: tab strip, docking panel, Start page, `sidebarRightTabs` registry + `sidebarRight` controller |
| `dsh-rightbar-files` | `rightbar-files` | the Files tab type on that bar (fork of the shipped file tree) |
| `dsh-editor` | `editor` | text/code editor tab (vendored CodeMirror 6), create-on-save, Markdown preview hand-off |
| `dsh-gittree` | `gittree` | read-only **History** tab: commit graph, message, changed files |
| `dsh-image` | `image` | image viewer tab: fit/zoom/pan, pixel readout |
| `dsh-audio` | `audio` | waveform tab (WAV/AIFF/FLAC) drawn by vendored **WaveSurfer.js** from a bounded windowed decode + the left column's **Media** panel (every audio, image, video and GIF file in the workspace, previewed and handed to the tab that owns it); no microphone, no device list, no output routing |
| `dsh-video` | `video` | video player tab; the bytes stay on the host and stream through a Range route |
| `dsh-media` | `media` | the pack's ffmpeg owner: `media_probe` / `media_run` / `media_frames`, the Range file route, remux jobs |
| `dsh-supercollider` | `supercollider` | SuperCollider the agent can play: ten `sc_*` tools over one warm `sclang` session (~31 ms a call, state kept) and a hand-written OSC client to `scsynth`, the installed `.schelp` reference indexed for `sc_help`, the `.scd` file workflow, five skills whose every example is compiled by a check; host-only after the console tab was removed |
| `dsh-tables` | `tables` | a table COMPILER: one JSON spec (grouped headers with DERIVED spans, row and column spans, tinted bands, best-value emphasis per column per family, maths) → LaTeX booktabs, Markdown, DOCX and CSV from one resolved grid, plus a PNG of the LaTeX actually setting. Two tools, one skill, a three-table reference corpus, a rung ladder `t0-spec` → `t4-drawn`. Host-only: no route, no browser half |
| `dsh-diagrams` | `diagrams` | Mermaid + TikZ + the vendored **Diagram Design** kit (204 examples, 44 documented types) + a **figure compiler** (`kind:"figure"`: a JSON spec measured, laid out, routed and emitted as one vector figure at a paper's column width), the seven `diagram_*` tools, validated on the host, and a reference corpus of two published paper figures rebuilt in that grammar |
| `dsh-shaders` | `shaders` | GLSL that **compiles for real**: seven `shader_*` tools over a disposable headless browser (ANGLE/SwiftShader, argv-only, `MAP * ~NOTFOUND`), a rung ladder that is always stated (`v1-static` → `v2-compiled` → `v3-drawn` → `v4-measured`), diagnostics mapped onto the author's own line numbers, five dialects kept apart (es100, es300, shadertoy, shader-skills, and desktop GLSL, which is **refused** rather than faked), emit for web / `.frag` / ISF / FFGL-scaffold / Shadertoy, a Shaders tab with a live WebGL preview and `@param` sliders, five skills whose every example a check compiles, and three vendored corpora (106 Radiant pages with 79 extracted fragments, shader-skills' 20 modules + 11 templates + 11 pieces, and a 48-link curated index) that each re-derive offline |
| `dsh-frontend-craft` | `frontend-craft` | front-end design craft: Impeccable's Apache-2.0 corpus (24 commands, 41 references) vendored at a pinned commit, its 61-rule detector built to a 4.5 MB WebAssembly module shipped in the package, `fe_context` / `fe_detect` / `fe_direction` / `fe_render` / `fe_artifact`, and the bundled skill. Host-only: no tab. No network, no install, no engine download |
| `dsh-rust-dev` | `rust-dev` | Rust as a surface: `rust_status` (toolchain / components / targets / workspace — the four facts that fail independently), `cargo_check` (diagnostics parsed from `--message-format=json`, codes and `file:line:col`, duplicates collapsed), `cargo_test`, `cargo_build` (artefact path and size), `rust_deps` (duplicate versions, feature chains), `rust_backtrace` (demangled frames classed into your code / a dependency / the runtime), and four skills including egui/eframe/wgpu. `--offline` by default, nothing installed, a build is never presented as read-only. Host-only |
| `dsh-pdf` | `pdf` | PDF reader tab + `pdf_info` / `pdf_read` / `pdf_find` / `pdf_render` / `pdf_scan` over vendored pdf.js |
| `dsh-research` | `research` | research as a folder the agent fills: a run is `RUN.json` + a `passport.json` that records the user's instructions and every gate answer **verbatim**, nine `rs_*` tools, eight skills, and routes where a **person** — never the model — answers the two frame gates (`g1-rq`, `g2-intake`). Host-only: no tab, no socket, no child process, no vendored engine |
| `dsh-ocr` | `ocr` | the pack's OCR owner: one tool, `ocr`, over `tesseract` from PATH or the OCR engine Windows itself ships (`lib/win-ocr.ps1` + `Windows.Media.Ocr`, which rasterizes a PDF page through `Windows.Data.Pdf`). Host-only — no client, no route |
| `dsh-screenshot` | `screenshot` | screenshots that are worth publishing: `shot_url` renders a page in a disposable headless Chrome/Edge (loopback and workspace files with every other name resolved to `NOTFOUND`; a public site only with `remote: true`) at a named viewport with `dpr` / `dark` / `fullPage` / an element `clip`, reporting the PNG's own IHDR as its size; `shot_window` + `shot_screen` capture a real application window or the display through Win32 `PrintWindow` (`PW_RENDERFULLCONTENT`), a screen fallback that names itself, and `GetDpiForWindow` as the scale — one sentence elsewhere; `shot_place` writes a deterministic `<slug>-<viewport>[-dark].png` + a merged manifest and returns the README `<img>`/`<picture>` block with alt text required, a dry run by default. No git and no credential, no bundled engine, three skills. Host-only; two routes reserved for the Screenshots tab |
| `dsh-image-upscale` | `image-upscale` | the pack's upscaling owner: four `upscale_*` tools over **Real-ESRGAN** (`realesr-general-x4v3` by default) run through the machine's own Python + torch — the engine probed once per boot, one NEW file per image and never the original, a manifest batch that is a dry run by default, and a weight fetch that refuses without `confirm`. Host-only — no client, no route, no bundled engine |
| `dsh-docker` | `docker` | Docker (or Podman) as a surface: nine `docker_*` tools over the machine's CLI, a `docker_start` that launches Docker Desktop or a podman machine and waits for its **daemon**, and the `docker-cli` skill. Host-only: no tab. argv-only and validated; no `exec`, no `system prune`, no free-form `run` |
| `dsh-sql-server` | `sqlserver` | SQL Server as a surface: seven `sql_*` tools over a container this row owns (2022 image, 1433, named volume) or the `sqlcmd` on PATH, keeping apart a **server** / a **client** / a **listening port** / the machine-wide **ODBC driver** an application connects with; `start` waits until the server ANSWERS a statement, and a dump loads through `-i` (stdin silently dropped rows) with BOM-aware code pages and an optional filter for the dump's own `CREATE DATABASE` header. Host-only, no route, no browser half |
| `dsh-ollama` | `ollama` | Ollama as a **measured** surface: five `ollama_*` tools over the machine's own daemon — status (models on disk, what is loaded, and `ollama serve` when nothing answers), one bounded inference with the daemon's token counts and nanosecond durations, a benchmark that **refuses fewer than 3 runs** and reports a median with spread (cold vs warm stated at the first token), models with pull/delete confirmed by repeating the tag, embeddings with cosine similarity — three skills whose examples a check parses, and a **loopback fence** that refuses a daemon on another machine before any request. Host-only, no route, no browser half |
| `dsh-huggingface` | `huggingface` | the Hub as a surface the agent can interrogate before it downloads: five `hf_*` tools over the machine's own `hf` CLI and the cache on disk. `hf_status` resolves the cache root through the library's own precedence (`HF_HUB_CACHE` > `HUGGINGFACE_HUB_CACHE` > `HF_HOME/hub` > default, with `TRANSFORMERS_CACHE` flagged deprecated) and counts every repo with BYTE-EXACT sizes, separating complete repos from the metadata-only stubs that look identical in a listing; `hf_repo` answers one repo's licence, gated flag, architecture, parameter count, weight (the Hub's `used_storage`, labelled as the measure it is, because this CLI line reports no per-file sizes), which files each consumer would fetch, and whether the local copy is complete / a stub / stale by revision / absent; `hf_cache` lists, verifies, prunes and removes — an UNCONFIRMED removal is the CLI's own `--dry-run`, `rm` needs the repo id repeated back and `prune` the word "prune"; `hf_download` reports the weight, refuses over a byte ceiling, needs the id repeated back, and answers with the bytes the cache actually GAINED. The cache scan is of the directory tree because the CLI's JSON answers `"size": "17.9G"` and `"last_accessed": "3 months ago"`, and it is what makes the finding reportable: MEASURED on this machine, 42 of 49 cached repos are a `config.json` and nothing else. Two skills (`huggingface-hub`, `huggingface-cache`) whose examples the package check parses. For a cached repo `hf_repo` also sizes the LOAD from the files alone - parameters implied by the weight bytes, KV cache as `2 x layers x kv_heads x head_dim x dtype_bytes` per token, and a context table with a FITS column against the `freeBytes` given - with the dtype read from the safetensors HEADER rather than the config, because MEASURED `all-mpnet-base-v2` states none and stores F32, which an fp16 assumption reports as twice the parameters and half the KV cache. Host-only: one row, no route, no browser half, zero npm dependencies, no bundled engine, no socket, and no token ever read |
| `dsh-p5js` | `p5js` | **p5.js prototyping**, its own plugin: five `p5js_*` tools write a run into the lab root (`~/Desktop/vncode-lab/runs/p5js/<slug>/` by default; `DSH_PROTO_LAB_ROOT` moves it; gitignored), the p5js-prototypes skill with two checked examples, the vendored p5.js 1.11.13, the three `/api/dsh-p5js/*` host routes, and a real headless-browser render check. Host-only after the preview tab and its client JS were removed. Separate from openFrameworks |
| `dsh-openframeworks` | `openframeworks` | **openFrameworks prototyping**, its own host-only plugin: five `openframeworks_*` tools write `src/main.cpp` / `src/ofApp.h` / `src/ofApp.cpp` into the lab root, the openframeworks-prototypes skill, a structural lint and a real `g++ -fsyntax-only` check when the machine's own openFrameworks is installed. No tab, no browser half. Separate from p5.js |
| `dsh-browser` | `browser` | web surface: the host fetches and renders a page in a disposable sandboxed browser (**currently disabled by the master**) |
| `dsh-themes` | `themes` | extra palettes (Nord, Monokai, Hacker, Cyber), header controls, branding, account-menu trimming |
| `dsh-cmdbar` | `cmdbar` | the command bar: a read-only transcript of the agent's own commands |
| `dsh-modal` | `modal` | the shared dialog surface (`modals` service) |
| `dsh-skills` | `skills` | the Skills browser: list, read and edit the skills the harness loads |
| `dsh-ui-state` | `ui-state` | UI state that outlives the process (column widths, dock height, zoom) |
| `dsh-hyperframes` | `hyperframes` | Moving figures: six `anim_*` tools over the user's own HyperFrames CLI (heygen-com/hyperframes, Apache-2.0) — `anim_status` (the CLI, Node, a browser and ffmpeg, the four facts that fail independently, read by name out of `doctor --json` because its top-level `ok` is false whenever an optional extra is missing), `anim_new` (a project that lints clean as written; the root registers its own paused timeline, which is `missing_timeline_registry` otherwise), `anim_scene` (one scene from a figure the pack already produced — HyperFrames has no TeX and no chart library), `anim_check` (lint, then a real browser audit, findings passed through with the frames around them; a `browserSkipped` report is NOT a pass), `anim_snapshot` (stills and a contact sheet copied into the project, no encode) and `anim_render` (MP4/WebM/MOV/GIF, ffprobe facts, provenance, and a refusal when the conversation's last check found errors) — over a rung ladder stated on every answer (`a0-source` → `a4-rendered`), with three worked UI examples and three skills. Never `npx`, never installs, and `HYPERFRAMES_NO_TELEMETRY` / `NO_AUTO_INSTALL` / `NO_UPDATE_CHECK` on every child. Host-only: one row, no route, no browser half, zero npm dependencies, no bundled engine |
| `dsh-open-in-app` | `native-open-in-app` | the file-manager half of Open In |

## Rules that hold everywhere

- **Zero npm dependencies.** Every engine is vendored in `lib/vendor/` or resolved
  from the harness already on disk. No plugin reaches the network on its own.
- **OS-neutral JavaScript.** The only per-OS code allowed is a launcher choosing a
  command: Windows runs PowerShell (5.1 *and* 7 — never assume 7), macOS/Linux run
  POSIX shell and never PowerShell.
- **Client-only by default.** Bytes and paths come from the harness's own
  `remote.workspaceFiles` (`readBytes`) or from the plugin's own authenticated
  route under `/api`. A plugin publishes a path policy only when it must, and then
  it realpath-checks on the host side.
- **Routes are exact paths, `GET`/`HEAD`/`POST` only** (plus the editor's `PUT`),
  registered through the connection's fetch registry, all behind the harness's
  session auth.
- **State** lives under `$DSH_HOME/<package>/`, scoped per conversation where that
  is the scope, written atomically, with an LRU cap where it can grow.
- **Everything is a bundle**: to change a row, add a layer; never edit core.

## Where the detail lives

- one page per plugin: `packages/<name>/README.md`;
- operations: `docs/INSTALL.md`, `docs/BUILD.md`, `docs/DEPLOY.md`,
  `docs/RELEASE.md`, `docs/PATHS.md`,
  `docs/COMPATIBILITY.md`;
- the launcher: `scripts/run-web.bat` / `run-web.ps1` / `run-web.sh` (the flags, the
  home ladder, the ready line and the browser hand-off), and `check-scripts.mjs`, which
  drives them;
- security: `SECURITY.md`;
- **the checks are the contract**: `scripts/checks/*.mjs` pin route registrations, bundle
  wiring, budgets, the launcher contract and the credential rules. They are run by hand;
  CI runs the two that need a runner (`check-no-secrets`, `check-scripts`) in a Node
  container. `scripts/checks/README.md` lists them.
