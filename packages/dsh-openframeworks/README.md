# dsh-openframeworks (alpha.1)

**openFrameworks prototyping as its own, host-only plugin: five
`openframeworks_*` tools that write three real C++ files and a skill that
teaches the build.** p5.js is a separate plugin (`dsh-p5js`) with its own tools,
examples and preview tab. This package ships no browser half and no tab.

## What it adds

- **Five tools, named by intent.** `openframeworks_open` (where the lab is, what
  is in it), `openframeworks_runtimes` (the one runtime, whether this machine has
  a compiler/openFrameworks, and the verification ladder), `openframeworks_new`
  (write a run, or instantiate an example), `openframeworks_read` (show a run or
  one file), `openframeworks_lint` (judge it structurally and, when the framework
  is installed, compile it). There is no `runtime` argument: this plugin is
  openFrameworks only.
- **A run is a real folder**, on the DESKTOP by default:
  `~/Desktop/vncode-lab/runs/openframeworks/<slug>/` (on a machine with no
  Desktop, `<workspace>/lab/openframeworks/<slug>/`; `DSH_PROTO_LAB_ROOT` moves
  the root). It carries `src/ofApp.h`, `src/ofApp.cpp`, `src/main.cpp`,
  `addons.make`, `bin/data/`, a per-run `.gitignore`, and generated `README.md`
  and `NOTES.md`. No build files ship; the README carries the exact
  projectGenerator + `make` recipe for one openFrameworks version and platform.
- **A structural lint that does not overclaim.** `openframeworks_lint` checks the
  class derives from `ofBaseApp`, the virtuals are declared and defined, the
  loop starts, and the manifest is present. When openFrameworks is installed
  (found through `DSH_OF_ROOT` / `OF_ROOT` or the standard locations) it runs a
  real `g++ -fsyntax-only` compile. Without an install the answer says
  `not-compiled` and names the variable to set - never a pass.
- **A bundled skill.** `openframeworks-prototypes` teaches the three-file shape,
  time in `update()` not `draw()`, seeded reproducibility, the build recipe and
  the plugin's maintenance/example-library conventions.

## How it plugs in

| Piece | Value |
|---|---|
| row | `openframeworks` |
| tools | 5 (`openframeworks_open`, `openframeworks_runtimes`, `openframeworks_new`, `openframeworks_read`, `openframeworks_lint`) |
| skills | 1 (`openframeworks-prototypes`) |
| examples | none yet; `openframeworks_runtimes action=examples` says so |
| routes | none - host-only, no browser half |
| touches | no core row disabled, no fork, no npm dependency, no bundled binary |

The lab is generated on this machine and is never committed. `DSH_PROTO_LAB_ROOT`
moves the shared lab root; the default is where a person opens prototypes:
`~/Desktop/vncode-lab/runs/`.

## Requirements and limits

- **Nothing** to write a run: an openFrameworks run is plain source.
- **The machine's own openFrameworks** (~500 MB, never downloaded by this
  package) and a C++ toolchain to compile/run it. `openframeworks_runtimes
  action=info deep=true` runs the deepest verification this host supports and
  names the tier actually reached.
- **One runtime, one skill.** Adding p5.js or another language is a new plugin,
  not another module in this package.
- Node 22+ (the harness's own floor for this package).

## Verify

```
npm run check          # offline: the engine, lint rules, catalog rounds, tools, every skill snippet
npm run check:node     # the engine and the five tools
npm run check:examples # every fenced C++ block and committed example
```

The checks live inside this package. `check-lab-node.mjs` drives the path
policy, scaffold/lint/catalog rounds and the five tools (the native compile step
skips loudly when no openFrameworks is installed); `check-lab-examples.mjs`
checks every fenced C++ block against the openFrameworks vocabulary and balanced
braces. No check is weakened to make a change pass.

## Install

Both installers discover `dsh-openframeworks` under `packages/`, link the bundle,
and copy its skill into `$DSH_HOME/skills`. Restart the harness and ask the agent
for an `openframeworks_new` run.
