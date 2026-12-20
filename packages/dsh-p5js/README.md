# dsh-p5js (alpha.1)

**p5.js prototyping as its own plugin: five `p5js_*` tools that write a real,
runnable sketch folder, a committed example library, and the vendored p5.js
runtime.** Host-only: the p5.js preview tab and its client JS were removed on
request. openFrameworks is a separate plugin (`dsh-openframeworks`) with its own
tools and skill; neither package knows the other's runtime.

## What it adds

- **Five tools, named by intent.** `p5js_open` (where the lab is, what is in it),
  `p5js_runtimes` (the one runtime, whether this host can render it, and the
  examples it ships), `p5js_new` (write a run, or instantiate an example),
  `p5js_read` (show a run or one file), `p5js_lint` (is it still a sound p5.js
  sketch). There is no `runtime` argument: this plugin is p5.js only.
- **A run is a real folder**, on the DESKTOP by default:
  `~/Desktop/vncode-lab/runs/p5js/<slug>/` (on a machine with no Desktop,
  `<workspace>/lab/p5js/<slug>/`; `DSH_PROTO_LAB_ROOT` moves the root).
  `sketch.js` is the prototype; `index.html`, `p5.min.js`, `README.md` and
  `NOTES.md` are generated. Edit `sketch.js`; add a tunable to the shell's
  `params` array and read it through `window.__dshProtoLab__.param(name)`.
- **No preview tab.** The right-bar p5.js tab and its `lib/client.js` were removed on
  request. The host still exposes `/api/dsh-p5js/state`, `/preview` and
  `/vendor/p5.js`; use `p5js_new` to write a run and open its own `index.html`.
- **A committed, checked example library.** `flow-field` and `attractor-nodes`
  live beside the `p5js-prototypes` skill and instantiate with
  `p5js_new action=example example=<slug>`.
- **An honest verification ladder.** `t0-structure` (always), `t1-parse`, then
  the real browser render/measure tiers. `p5js_lint` reports `unseeded`,
  `remote-asset`, `shell-no-sketch`, `loads-a-file` and the other p5 rules.
  `check:render` drives a real Chromium-family browser and reads the pixels.

## How it plugs in

| Piece | Value |
|---|---|
| row | `p5js` |
| tools | 5 (`p5js_open`, `p5js_runtimes`, `p5js_new`, `p5js_read`, `p5js_lint`) |
| skills | 1 (`p5js-prototypes`) |
| examples | 2 checked p5.js runs (`flow-field`, `attractor-nodes`) |
| tab | none - the p5.js preview tab and its client JS were removed |
| routes | `GET /api/dsh-p5js/state`, `GET /api/dsh-p5js/preview?run=&seed=`, `GET /api/dsh-p5js/vendor/p5.js` |
| touches | no core row disabled, no fork, no npm dependency, no bundled binary |

The preview route composes ONE self-contained page - the vendored p5.js, the
sketch and the stylesheet inlined - and returns a CSP that permits no network at
all. It remains for callers but no right-bar tab frames it now. A run's own
`index.html` beside it works when opened directly from disk.

## Requirements and limits

- **Nothing** to write a run: p5.js 1.11.13 is vendored under `lib/vendor/`
  (`vendor/build.mjs --check` re-hashes the committed bytes offline). 1.x is the
  last line with a self-contained classic-script browser build, which a run
  opened off the filesystem and a route-registered bundle both need.
- **A Chromium-family browser** for tiers 3-4 (`check:render`); override the
  search with `DSH_PROTO_LAB_BROWSER`. Nothing at run time needs a browser.
- **p5.sound is out**: it needs cross-origin isolation, which the sandboxed
  preview cannot have.
- **The preview cannot load sibling files**: it inlines the library and sketch
  and permits no fetch. A sketch that loads `data/x.png` works when its
  `index.html` is opened directly; `p5js_lint` warns `loads-a-file`.
- Node 22+ (the harness's own floor for this package).

## Verify

```
npm run check          # offline: vendor hashes, the engine, every skill example
npm run check:render   # a real browser draws the runs and the pixels are measured
npm run check:all      # both
```

The checks live inside this package: `check-lab-node.mjs` drives the path
policy, scaffold/lint/catalog rounds and the five tools; `check-lab-examples.mjs`
executes every `lab-run` snippet and both committed examples against a stub p5;
`check-lab-render.mjs` skips loudly when no browser is available. No check is
weakened to make a change pass.

## Install

Both installers discover `dsh-p5js` under `packages/`, link the bundle, and copy
its skill into `$DSH_HOME/skills`. Restart the harness, then ask the agent for a
`p5js_new` run (or open the run's own `index.html`).
