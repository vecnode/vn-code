# Reference figures

Two things this folder is, and one it is not.

It **is** a benchmark: for each figure, the published original (`targets/`), a
written decomposition of why it works (`anatomy.md`), the same figure rebuilt in
this package's grammar (`spec.json`), the built vector (`out/figure.svg`), and the
checks that decide whether a rebuild is faithful (`rubric.json`). `check-figure-corpus.mjs`
rebuilds every spec and fails on drift, non-determinism or a geometry violation.

It **is** the definition of done for `kind: "figure"`. A change to the layout
engine is measured against these two figures, not against an opinion.

It is **not** the diagram database. `docs/diagrams/` is gitignored because it holds
the user's own diagrams; this folder holds reviewed, attributed evaluation
material, which is the same distinction the vendored Diagram Design kit already
lives under (`lib/vendor/design/NOTICE.md`).

## Layout

```
reference/
  README.md                 this file
  THIRD-PARTY.md            where every target came from, its licence, its sha256
  targets/                  the published originals, as committed
  figures/<slug>/
    SOURCE.md               provenance and what the figure is evidence OF
    anatomy.md              the decomposition: grid, layers, primitives, palette
    rubric.json             the acceptance checks, one line each
    spec.json               OUR rebuild, in the figure grammar
    out/figure.svg          the build; committed so a diff shows the change
    out/metrics.json        width, height and the compiler's own stats
```

## The three tiers

1. **Ours** — `anatomy.md`, `spec.json`, `rubric.json`, `out/` — always committed.
2. **Redistributable target** — committed under `targets/`, with its licence in
   `THIRD-PARTY.md`.
3. **Not redistributable** — only the URL, the identifier and the sha256 are
   committed; the file itself is dropped into `targets/` by whoever has the right
   to it. The corpus check skips the visual tier and says so.

## Running it

```sh
node packages/dsh-diagrams/checks/check-figure-corpus.mjs
```

It reports one line per figure and exits non-zero on a failing check. Without
`targets/` it still runs every structural check.
