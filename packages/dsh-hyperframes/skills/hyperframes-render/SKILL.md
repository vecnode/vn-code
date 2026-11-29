---
name: hyperframes-render
description: The loop that turns a composition into a file worth sending, and what each step proves - `anim_status` for the four facts that fail independently, `anim_check` for the linter and the browser audit, `anim_snapshot` for the cheap stills, `anim_render` for the MP4. Covers the rung ladder, quality tiers and formats, the arithmetic of render time, ffprobe verification, the CLI's error codes, and the commands this row deliberately never runs.
whenToUse: Use when a composition is written and has to be checked or rendered, when a render failed or took hours, when choosing format/quality/resolution, or when an answer must state how far the work was actually verified.
---

# From a composition to a file

The expensive mistake this loop prevents is rendering a broken composition: a 12-second
1080p30 film is 360 headless seeks plus an encode, and it will happily do all of it over a
layout that overflows and a caption nobody can read.

## The ladder, and what each rung actually proves

| Rung | Reached by | What it proves |
|---|---|---|
| `a0-source` | the project is on disk | the files exist and this package's own structure check passed |
| `a1-lint` | `anim_check` (parser only) | the contract holds: registrations, clip attributes, no banned APIs |
| `a2-checked` | `anim_check` (browser) | layout, motion, contrast and craft were audited **in a browser** |
| `a3-stilled` | `anim_snapshot` | pixels came back; the frames are worth looking at |
| `a4-rendered` | `anim_render` | the file exists and ffprobe agrees with what was asked for |

Say the rung. "It rendered" is not "it is correct", and a `check` that reports
`browserSkipped: true` is **not** a pass - its layout and contrast sections are empty
because nothing looked at them.

## The order

1. **`anim_status`** - CLI, Node ≥ 22, a browser, ffmpeg. The four fail independently:
   no ffmpeg still lints and stills; no browser still lints; no CLI does nothing at all.
2. **`anim_new`** or an existing project. A fresh one lints clean as written.
3. **`anim_check`** - fix every error. Read the `fixHint`; the CLI writes one per finding.
4. **`anim_snapshot` at the beats you care about** - `at: [2, 5.5, 9]`. Look at the
   contact sheet first: it is every frame in one grid and it is how an overflow is caught
   in one glance.
5. **`anim_render`** with `quality: "draft"` while iterating, `looks` (the default) for
   the cut you will show, `delivery` for the master you hand off.
6. **Read the file back.** `anim_render` reports ffprobe's duration, frame rate, size and
   codec, plus the container tags the CLI writes (`hyperframes_renderer`,
   `hyperframes_version`). A duration that does not match the composition's
   `data-duration` means the composition was cut - the root's duration is the film's
   length.

## Time and size, before you ask for 4K

`frames = seconds × fps`, and every frame is a browser seek.

| Composition | Frames | Expect |
|---|---|---|
| 6 s @ 1080p 30 | 180 | a minute or two |
| 12 s @ 1080p 30 | 360 | a few minutes |
| 12 s @ 4K 60 | 720 at 4× the pixels | tens of minutes, and a 3–5× larger file |

4K is a render-time **supersample** of the authored size: it sharpens text, SVG and CSS,
and does nothing for a 1920-wide `<video>` or a fixed-size canvas. It must be a whole
multiple (1080p → 4K is exactly 2×) and the orientation has to match. Ask for it when the
delivery surface needs it, not by reflex.

For a master that is mostly text and UI, `--chroma-subsampling 444` keeps thin coloured
edges sharp - but 4:4:4 MP4 is a **master**: Firefox and Windows Media Player will not play
it.

## Formats

| Format | Use it for |
|---|---|
| `mp4` (default) | everything. H.264, plays everywhere |
| `webm` | a transparent overlay, for the browser only; editors render its alpha black |
| `mov` | ProRes 4444 with alpha, an editing intermediate |
| `gif` | a short loop for a chat or a PR; no audio, capped at 30 fps |
| `png-sequence` | frame handoff to compositing; also the honest way to check one frame |

## Determinism, stated honestly

Same composition, same engine, same fonts → the same frames. "Same input, identical
output" is the promise, and its caveats are real: a different Chrome version or a font
that resolved differently can shift a pixel. `render --docker` pins all three; this row
does not drive Docker, so claim **reproducible given the same engine**, never "identical
on every machine".

## When a render fails

| Symptom | Code / first move |
|---|---|
| `node_version_unsupported` | Node is below 22. `anim_status` reports the version |
| `chrome_not_found` | no browser, or none the CLI could install. Point `HYPERFRAMES_BROWSER_PATH` at the one you have |
| `ffmpeg_not_found` | no ffmpeg on PATH. `anim_status` reports where it looked |
| `render_locked` | another render holds `.hyperframes/project.lock` |
| `COMPOSITION_TOO_LARGE` | a composition file over 16 MB, or mounts over 64 MB. Move media into `assets/` |
| `COMPILE_TIMEOUT` | a compile over 10 minutes - almost always a giant page or thousands of style rules |
| killed by the deadline | raise `timeoutMs`, or render `quality: "draft"` to judge the cut first |

Then `anim_check` again: a render that fails on a layout error usually also failed the
check a minute earlier.

## What this row never runs

`npx` (it downloads), `browser ensure` (it downloads Chrome), `skills`, `events` (the
usage beacon), `auth`, `share`, `publish`, `cloud`, `lambda`, `tts`, `models`, `capture`,
`init`. Every child gets `HYPERFRAMES_NO_TELEMETRY=1`, `DO_NOT_TRACK=1`,
`NO_UPDATE_CHECK`, `NO_AUTO_INSTALL`, `NO_OPTIONAL_INSTALL` and `SKIP_SKILLS`, so a tool
call starts no network egress of its own. If you want a website captured into a project,
that is the user's own `hyperframes capture` call, in their terminal, with their consent -
it fetches the public web.

## Handing it over

A render is finished when three files exist: the video, `caption.md` with the poster's alt
text and the transcript, and the still you would print. `dsh-video` plays the MP4 through
`dsh-media`'s Range route; `media_probe` re-reads its real structure if anything about it
is in doubt.
