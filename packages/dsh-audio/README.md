# dsh-audio (alpha.9)

**Audio opens as a waveform drawn by vendored WaveSurfer.js — and the left column's Media panel lists every media file the conversation can reach.** The right bar's `audio` tab covers **WAV/RIFF, AIFF/AIFC and FLAC**; every other type keeps its surface. The **Media** panel is a **Media** row in the left column's global-panel list (`sidebar.panellist`) at `order: -1`, above Plugins: it scans the workspace for audio, image, video and GIF files and previews them in place, with a one-click hand-off to the tab that owns the type.

## The waveform

The viewer does **not** hand-draw a canvas. It loads the vendored
**WaveSurfer.js 8.1.2** classic build from this package's own route
(`GET /api/dsh-audio/vendor/wavesurfer.js`) and hands it two things:

- **peaks** — the decoded samples when they are in memory, the FLAC
  `AudioBuffer`'s channels, or the level-0 peak pyramid as magnitudes for a file
  past the playback budget. The pyramid starts at 256 samples per bucket and
  groups four buckets per level;
- **playback audio** — a PCM16 WAV made from the decoded samples (WAV and AIFF
  are decoded here window by window; FLAC is decoded by the browser's
  `decodeAudioData`). Past the playback budget only peaks are handed over:
  WaveSurfer still draws the waveform and the transport is disabled.

WaveSurfer owns the canvas, the zoom (`+` / `−` / **Fit**, `minPxPerSec`),
seeking, drag-to-seek, the playhead and playback. The package's toolbar adds
Play/Pause (`Space`), the time readout, **Info** (the facts panel) and **Reload**.
Channels are drawn with WaveSurfer's `splitChannels` when there is more than one.

## What the package still reads itself

- **Container facts**, not codec guessing from the file name: RIFF/WAVE (including
  RF64-style chunk walking and `WAVE_FORMAT_EXTENSIBLE`, A-law, mu-law, `sowt`,
  float), AIFF/AIFC, and FLAC's STREAMINFO + Vorbis comments. Unsupported codecs
  are refused by name; a `fmt ` chunk whose block align is narrower than one
  frame is refused; a truncated file draws what exists and says the tail is
  UNKNOWN.
- **Bytes through the harness's own `remote.workspaceFiles`**, read in 2 MiB
  windows (`readBytes` with `{offset,length}`) and folded into the peak pyramid
  and dropped, so a large WAV draws in bounded memory. A whole-file read that
  stops at the single-read cap (`eof === false`) is refused with the reason.
- **FLAC over the single-read cap** keeps its facts from STREAMINFO and says the
  waveform cannot be drawn; the facts are exact.

## The Media panel

The left column's row is **Media**: it opens one dialog with images, GIFs, audio
and video grouped in that order. The walk is bounded (depth 5, 120 directories,
120 files; `node_modules`/`.git`/`.vncode`/`dist`/`vendor` skipped) and a cut
list is labelled. Every listing comes from the harness's own `workspaceFiles.list`
under the session id. A refused listing is shown as its reason, never as an empty
workspace. The pick previews in place through the authenticated
`/api/file?path=` route; **Open in a tab** hands the session-scoped address to
the right bar's registry. The package publishes the `media` service so the left
bar opens the dialog without swapping the main column out for the seat.

## What this package is NOT

It is about **files, not the machine**: no `enumerateDevices`, no
`getUserMedia`, no microphone meter, no `setSinkId`, no test tone, no Devices
view. The waveform library's media element plays through the OS mixer, which is
all playback should do.

## How it plugs in

| Piece | Value |
|---|---|
| `id` / kind | `dsh-audio` / `audio` |
| `patterns` / `priority` | `['*.wav','*.wave','*.aif','*.aiff','*.aifc','*.flac']` / `extension` |
| seats | `sidebar.right.pane.tab` / `.title`; panel `sidebar.panellist` row + `main` seat (`media`, `order: -1`), whose dialog is the media library |
| services | `slots`, `sidebarRightTabs`, `remote.workspaceFiles` (lazily `modals`, `layout`, `sessions`); provides `media`; one host route for the vendored WaveSurfer.js |

The audio suffixes at `extension` beat the shipped preview's `text` type at
`fallback`, while every other file keeps its surface (MP3, M4A and Ogg included).
**One address shape:** `dsh-resource://file/session/<sessionId>/<path>`; there is
no package-owned absolute form, since `session` authorizes the read.

## Limits

| | |
|---|---|
| zoom / playback | 1 to 500000 px/s; playback under 32 MiB and under 24 M samples — a larger file still draws its waveform and disables the transport |
| FLAC | up to the single-read cap (32 MiB by default); past it the facts are shown and the waveform refused |
| not claimed, no editing | MP3, M4A/AAC, Ogg/Opus and unknown codec tags; no trim, normalize, convert, re-encode or save |
| Media panel | the scan stops at depth 5 / 120 directories / 120 files inside the workspace and labels a cut list; the preview is one file at a time and the workspace is the only root |
| vendored library | WaveSurfer.js 8.1.2, BSD-3-Clause, `lib/vendor/wavesurfer.min.js`, recorded in `VERSION.json`; `node vendor/build.mjs --check` re-hashes it offline |

## Verify

```
npm run check                  # vendor hash + the host route
node scripts/checks/check-client-bundles.mjs
```

`check-client-bundles.mjs` builds RIFF/WAVE, IFF FORM and FLAC bytes in memory
and drives the container parsers, the PCM decoder, the peak pyramid and the
WaveSurfer peak/WAV adapters — and renders the viewer and Media panel. It also
pins, by absence, that no hand-written canvas renderer and no audio console
return. `packages/dsh-audio/checks/check-audio-node.mjs` drives the vendor route
(GET/HEAD, the exact vendored bytes, ETag) and the manifest.

## Install

Both installers pick it up from `packages/`; the profile learns the bundle once,
then a restart of `npx @deepseek-ai/dsh web` and a hard refresh.
