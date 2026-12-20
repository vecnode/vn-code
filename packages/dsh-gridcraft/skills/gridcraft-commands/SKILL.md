---
name: gridcraft-commands
description: The GridCraft command contract - every action is a command with a stable id, `grid_commands` lists what this build offers, `grid_run` takes `id=<JSON>` entries in order on one workbook, and `grid_read` / `grid_export` inspect and prove it. Covers discovering ids and their parameters, the JSON argument shape, batching, saving, and why an id must never be invented.
whenToUse: Use before running any GridCraft command, when a command fails with "unknown command" or a parameter error, when you need to know whether GridCraft is installed, or when a batch must be split because one entry failed.
---

# The GridCraft command contract

GridCraft is a spreadsheet app whose buttons are commands with stable ids.
`gridcraft-cli` runs them headlessly, so this row never wraps hundreds of tools:
discover the ids (`grid_commands`) and run a batch (`grid_run`).

## Discover, do not guess

`grid_commands` returns `id  label  parameters` lines from
`gridcraft-cli commands --json`. Start broad, then narrow:

- `cell.` - set one cell (`{"cell":"A1","input":"Region"}`), comments, hyperlinks
- `range.` - set values, fill, move, merge, named ranges
- `home.` - formatting, font, number format, alignment, row/column sizes
- `sheet.` - rename, move, hide/show, tab colour, active sheet, read
- `edit.` / `selection.` - copy/cut/paste, clear, select, undo/redo
- `file.` - new/open/saveAs/saveBytes, properties, exportCsv

Use `prefix: "cell."` or `search: "numberFormat"` to keep the answer readable. An
id that is not in the list does not exist in this build; inventing a plausible
spelling wastes a step. The `params` column is the JSON shape.

## The run shape

`grid_run` builds an argv array (never a shell):

```
gridcraft-cli run [--in IN | --sample NAME] --cmd 'id={...}' --cmd ... --out OUT
```

- `commands: ['cell.set={"cell":"A1","input":"Region"}','cell.set={"cell":"B2","input":"=SUM(B1:B3)"}']`
  runs them in order in one workbook.
- With no `file` and no `sample`, the CLI starts a new workbook. `sample:"budget"`,
  `"sales"` or `"grades"` starts from a built-in sample; use
  `grid_commands(search:"sample")` or `grid_read` to see what it contains.
- A batch is one workbook and one order. If an entry fails, the CLI stops; split
  the batch at the failing command and inspect its parameters first.
- `out` is a workspace path. With `file` and no `out`, the workbook is saved back
  in place; with neither, the default is `sheets/workbook.xlsx`. `sample` defaults
  to `sheets/<sample>.xlsx`. `print:"A1:D20"` prints a range in the result.
- Paths are scoped to the session workspace; use `allowRoot` for an authorised
  folder outside it.

## Inspect the real cells

`grid_read mode:"info"` lists sheets, used ranges, tables, charts and names as
JSON. `grid_read mode:"cat"` returns cell values; pass `range:"A1:D20"`, `sheet`,
`formulas:true` for formulas or `csv:true` for CSV. Read before editing existing
workbooks so cell addresses and formulas target real data.

Finish with proof: `grid_read` for the values or formulas, `grid_export` to CSV,
HTML or PDF for the table a person will see. Do not call a workbook done before
one of those has been read.
