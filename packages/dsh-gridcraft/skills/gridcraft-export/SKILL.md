---
name: gridcraft-export
description: Get a workbook out of GridCraft and check it - grid_export converts .xlsx to csv, tsv, json, html, pdf or back to xlsx, grid_read returns info/cells/formulas/CSV, and the CLI's check oracle compares formulas. Covers what to inspect before calling a spreadsheet done.
whenToUse: Use after creating or editing a workbook, when the user asks for a CSV/PDF/HTML copy or preview, when a formula looks wrong, or before saying a spreadsheet is finished.
---

# Reading and exporting a workbook

The `.xlsx` is the source. CSV/JSON/HTML is data you can read; PDF/HTML is what
a person sees; formulas and recalculation are what make a spreadsheet correct.

## Reads

`grid_read` has two modes:

- `mode:"info"` (default) - JSON: sheets, used ranges, tables, charts, names,
  active sheet and trust. Use it first on an unfamiliar workbook.
- `mode:"cat"` - cells from the active sheet or `sheet`. Pass `range:"A1:D20"`,
  `formulas:true` to see formulas rather than values, `csv:true` for CSV text.

`eval` through GridCraft (`gridcraft-cli eval <formula> --in FILE`) is reachable
from a `grid_run` command when a single calculation needs checking; `cat` is the
fast proof of a range.

## Exports

`grid_export` runs `convert` on the workbook:

```
grid_export file="sheets/budget.xlsx" out="exports/budget.csv"
grid_export file="sheets/budget.xlsx" out="exports/budget.html" sheet="Summary"
grid_export file="sheets/budget.xlsx" out="exports/budget.pdf"
```

`out` defaults to `exports/<name>.html`; its extension picks the format (xlsx,
csv, tsv, json, html, pdf). `sheet` chooses a sheet for the formats that accept
it. A PDF from GridCraft is the active sheet; `sheet` selects another one.

## The done check

After a batch: `grid_read` the changed range (values and formulas), then export
to CSV/HTML/PDF and read it if the user will look at it. A zero exit code proves
the commands ran, not that the totals are right. Read the totals, units and any
error values (`#REF!`, `#NAME?`, `#VALUE!`) in the result. If a formula is wrong,
inspect its inputs with `grid_read` and fix the one cell rather than rebuilding
the sheet. Do not invent command ids or claim a sheet was validated when only
the save succeeded.
