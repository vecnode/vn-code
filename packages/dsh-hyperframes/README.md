# dsh-hyperframes (alpha.1)

**Moving figures.** Six `anim_*` tools over the user's own
[HyperFrames](https://github.com/heygen-com/hyperframes) CLI (Apache-2.0): write a
composition as HTML, check it, look at its stills, render it to MP4 — with the rung
that was actually reached stated on every answer.

Host-only. One row, no route, no browser half: a project is a folder in the
workspace, and the player is `dsh-video`'s tab over `dsh-media`'s Range route.

## Why this row exists

This pack could already photograph a page (`shot_url`), photograph a real window
(`shot_window`), probe and play a video (`dsh-media`, `dsh-video`), and compile a
publication figure (`dsh-diagrams`, `dsh-tables`). It could not **author time**:
every picture it made was a picture of something that already existed.

HyperFrames renders HTML to video by seeking a *paused* timeline frame by frame, so
the same input produces the same frames. That is the property worth a row, and its
CLI is the first renderer here built to be driven by an agent: `HF_TOOL_CONTEXT`
hands back the absolute paths of the frames and contact sheets a command produced,
`project-lock` waits its turn instead of racing another browser command, and
`check-review` saves a plain frame per finding.

## What it adds

| Tool | The CLI behind it | What comes back | Rung |
|---|---|---|---|
| `anim_status` | `--version`, `doctor --json` | the CLI, Node ≥ 22, a browser, ffmpeg — the four facts that fail independently — and the install line when the CLI is absent | `a0` |
| `anim_new` | none (this package's template) | a project in the workspace: `index.html`, `compositions/<scene>.html`, `assets/`, `caption.md` | `a0` |
| `anim_scene` | none (writes HTML) | one scene from a figure file — an SVG from `diagram_write`, a PNG from `table_write`, a still from `shot_url` — with a caption and alt text | `a0` |
| `anim_check` | `lint --json`, then `check --json` | findings passed through as the CLI wrote them, the frames around them, and whether the browser actually ran | `a1`/`a2` |
| `anim_snapshot` | `snapshot --at … --json` | stills and a contact sheet, copied into `<project>/snapshots/`, with no encode | `a3` |
| `anim_render` | `render --output …` | the file, its ffprobe facts (duration, fps, size, codec) and the provenance tags — and it refuses when the last check found errors | `a4` |

**The rung ladder is the contract:**

```
a0-source    the structure holds and this package's own static check passed
a1-lint      `lint --json` ran with no errors            (a parser, no browser)
a2-checked   `check --json` ran in a browser and is ok   (layout / motion / contrast)
a3-stilled   `snapshot` wrote frames and the pictures came back
a4-rendered  `render` wrote a file and ffprobe agrees with what was asked
```

A `check` that reports `browserSkipped: true` is **not** a pass — its layout and
contrast sections are empty, not clean — so it does not reach `a2`. `anim_render`
names the last check it saw, because "it rendered" and "it is correct" are different
claims.

## The policy it obeys

- **Never `npx`.** npx downloads a package when it is missing, which is an install
  with another name. The binary is `hyperframes` on PATH, `DSH_HYPERFRAMES_CLI`, or a
  copy an earlier `npx` run already extracted into the npx cache — a file this
  machine already has, run through `node`.
- **Nothing installed, no Chrome downloaded.** Every child gets
  `HYPERFRAMES_NO_TELEMETRY=1`, `DO_NOT_TRACK=1`, `NO_UPDATE_CHECK`,
  `NO_AUTO_INSTALL`, `NO_OPTIONAL_INSTALL`, `NO_CAPTURE_DOTENV`, `SKIP_SKILLS`, and
  `HYPERFRAMES_BROWSER_PATH` pointing at the browser this host already has.
- **The subcommands it never runs:** `skills`, `events` (the usage beacon), `auth`,
  `share`, `publish`, `cloud`, `lambda`, `tts`, `models`, `capture`, `browser ensure`,
  `init`.
- **ffmpeg is resolved, not assumed.** HyperFrames has no ffmpeg-path variable, so
  the row reads `dsh-media`'s own rules (`DSH_MEDIA_FFMPEG`, then PATH, then
  `$DSH_HOME/dsh-media/bin/<platform>-<arch>/`) and **prepends that directory to the
  child's PATH**. It reads the same variables instead of importing `dsh-media`'s
  files, because a bundle may not import another bundle's files.
- **Argv only, outputs scoped.** A project, a render and a snapshot folder resolve
  inside the session workspace, or inside an `allowRoot` for that call.

## The science layer

HyperFrames has no TeX, no chart library and no bundled math font — so an equation
or a mechanism diagram enters a composition as a **vector the pack already
produced**. That is what `anim_scene` is for, and it is why the caption file matters:
every project carries `caption.md` with the poster frame's alt text, the transcript,
the duration and the scene list, so a reader who cannot play the video still gets the
figure and its legend.

## Three worked examples

`examples/dashboard-ui` (an analytics console: count-ups, bars from a baseline, a
tooltip placed from the layout), `examples/chat-ui` (an assistant: staggered thread
rows, a deterministic token stream, a code block), `examples/saas-landing` (a product
page in a browser window: line-by-line headline, an auto-scrolling phone, SVG
draw-on). Each is lint-clean as written, each has a `SPEC.md` and a `caption.md`, and
each is checked at `a0` by this package's own check.

## Limits

- **The CLI is not installed by this row.** `anim_status` names
  `npm install --global hyperframes` and stops. Without it the tools answer `a0` and
  say why.
- **A render is minutes.** 12 s at 1080p30 is 360 browser seeks plus an encode; use
  `quality: "draft"` while iterating and `snapshot` before either.
- **A font can be fetched.** The compiler fetches a missing weight of a bundled
  family from Google Fonts on first use and caches it. Name only what the machine has,
  or ship a `woff2` in `assets/fonts/`.
- **Byte-exactness is per engine.** Same composition, same Chrome, same fonts →
  the same frames. A different Chrome or font resolution can shift a pixel;
  `render --docker` pins all three, and this row does not drive Docker.
- **16 MB per composition file** (`COMPOSITION_TOO_LARGE`). Media, fonts and data
  live in `assets/` and are referenced by path.
- A composition wider than 4096 px renders but cannot be inspected by `check` /
  `snapshot`, which clamp to that viewport.

## Verify

```sh
cd packages/dsh-hyperframes && npm run check
```

About 130 assertions, offline: the resolver (including the `.cmd` shim trap and the
npx-cache fallback), the argv builder, the child env policy, `HF_TOOL_CONTEXT`, every
JSON reader against real 0.9.106 envelopes, the rung ladder, the project template, the
scene writer, the six tools' registration, and each example at `a0`. The **live half**
lints the three examples with the real CLI when it is on the machine, and says loudly
when it is not.

Pack-wide: `node scripts/checks/check-node-routes.mjs`,
`check-client-bundles.mjs` (no client bundle, and it says so),
`check-no-secrets.mjs`.

## Layout

```
lib/cli.js        resolve the binary, the policy env, argv, deadlines, tree kill, HF_TOOL_CONTEXT
lib/project.js    the template, the scene writer, the caption, a0-source
lib/report.js     the four JSON readers, the rung ladder, finding formatting
lib/tools.js      the six tools
examples/         dashboard-ui, chat-ui, saas-landing
skills/           hyperframes-composition, hyperframes-render, html-ui-animation
checks/           the tracked check
```

## Install

The launcher (`scripts\setup\install.bat` / `./scripts/setup/install.sh`) auto-discovers
the package as a standard `dsh.bundle`. It is a live link in the web profile, so a
`lib/` change needs a restart of `npx @deepseek-ai/dsh web`; the examples and the
skills are read from disk.
