# dsh-tables (alpha.1)

**A table compiler: one JSON spec, four artifacts, and a PNG of the LaTeX actually
setting.** Grouped headers, row and column spans, tinted bands, best-value emphasis
and maths are described once; LaTeX, Markdown, DOCX and CSV are all derived from the
same resolved grid, so they cannot disagree about a number or about a winner.

Host-only, zero dependencies, no TeX package installed on demand: the one child
process is the `pdflatex` (and `pdftoppm`) the machine already has.

## What it adds

- **Two tools.** `table_write` takes a spec, resolves the grid, typesets every
  format and writes them beside the spec in `tables/<id>/`, stating the rung it
  reached. `table_read` lists the tables in the workspace or returns one's spec and
  build receipt.
- **One skill**, `paper-tables`: the spec, the four facts that make a table, the
  rung ladder, and what each output format cannot do.
- **Five artifacts per table**: `spec.json`, `table.tex` (booktabs),
  `table.md` (GFM), `table.csv` (data, merged values repeated), `table.docx` (a real
  OOXML table with `gridSpan`, `vMerge`, shading and horizontal rules), and
  `table.png` — page 1 of the compiled PDF at 200 dpi, which is what the model
  looks at.

## The spec, in one line each

| part | it says |
|---|---|
| `table` | id, caption, label, style, body size, notes |
| `columns` | key, title, `group` (the header span), alignment, `best: max\|min`, `digits` |
| `groups` | the row bands: a `title` (section row) and/or `band: true` (tinted rows) |
| `rows` | `cells` by column key, `group`, `emphasis: "total"`, `span`, `rowSpan` |

**Header spans are derived** from `column.group`, never written by hand — a
hand-written `\multicolumn{6}` is the way a table silently loses a column when
someone adds one. **Best marks are computed per column per row group**, because a
2B family and an 8B family are separate races.

## The rungs

`t0-spec` (JSON resolved) → `t1-grid` (every row covers the header) → `t2-data`
(numbers formatted, winners resolved) → `t3-typeset` (`pdflatex` compiled it) →
`t4-drawn` (a PNG exists). A table at `t2-data` has never been SET, and the answer
says so rather than implying it is verified.

## The reference corpus

Three published tables, rebuilt from their structure, in `reference/tables/`:
`vqa-results` (two header levels, four family bands, best-per-family bolding),
`dataset-summary` (row spans over prose blocks, alternating bands) and
`implementation-details` (column spans in the body, maths in cells). Each carries a
target, `SOURCE.md`, `anatomy.md`, `spec.json`, `rubric.json` and its built
artifacts. `reference/THIRD-PARTY.md` records each target's licence and sha256, and
deleting a target degrades the check to its structural tier instead of breaking it.

## Limits

- **One line per cell in LaTeX.** This host's `colortbl` refuses paragraph columns
  (`p{}`), and a band matters more than a wrap, so a cell that must wrap gets its
  own row. Word wraps on its own.
- **DOCX has no maths.** A `$…$` cell is written as plain text and the result says
  the DOCX degraded; a silently wrong formula would be worse.
- **No table editor, no spreadsheet import**, and nothing reads the network.
- **The preview is the tabular**, not the float: no caption, no notes in the PNG —
  a standalone page sizes to its widest line, and one caption would frame a 12 cm
  table in a 40 cm page.
- **One table per file.** Assembling several into a document is `dsh-research`'s
  job, not this row's.

## Verify

```sh
node packages/dsh-tables/checks/check-tables-node.mjs
```

91 checks: every corpus table builds, is byte-identical twice, its committed
artifacts do not drift, every rubric row is traced to a count or a string in the
real output, the DOCX is re-read from its ZIP, both tools run through a temp
workspace, and — where `pdflatex` is installed — the table compiles to one page and
is rasterised.
