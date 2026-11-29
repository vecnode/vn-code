# Reference tables

Three published tables, rebuilt from their structure, as the acceptance test for
`dsh-tables`. The same shape as the figure corpus in `dsh-diagrams`: a target, a
prose decomposition, the spec, the built artifacts and an executable rubric.

```
reference/
  README.md
  THIRD-PARTY.md          provenance, licence and sha256 of every target
  targets/                the published originals
  tables/<slug>/
    SOURCE.md             where it came from and what our rebuild changes
    anatomy.md            the decomposition: grid, spans, bands, emphasis
    spec.json             OUR rebuild
    rubric.json           the acceptance checks, one line each
    out/                  table.tex, table.md, table.csv, table.docx, table.png
```

Run the corpus:

```sh
node packages/dsh-tables/checks/check-tables-node.mjs
```

Each table is built, compiled with `pdflatex`, re-read from its DOCX package, and
compared against its rubric. A machine with no TeX engine still runs every
structural check and says which rung it stopped at.
