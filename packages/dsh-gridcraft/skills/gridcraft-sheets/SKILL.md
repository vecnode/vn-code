---
name: gridcraft-sheets
description: Build and change real spreadsheets with GridCraft from the chat - start a new .xlsx or a budget/sales/grades sample, set cells and ranges, use formulas, number formats, styles and sheets, and edit an existing workbook in place. Covers the practical commands and the read-before-edit and proof habits for grid_run.
whenToUse: Use when the user asks to create, change, format or fill an Excel/Google-export spreadsheet, .xlsx, csv or budget; when a GridCraft batch needs sensible commands; or when editing an existing workbook changed too much.
---

# Working on a spreadsheet

## Start from a workbook

With no `file` and no `sample`, `grid_run` starts a new workbook. For a realistic
starting point, `sample:"budget"`, `"sales"` or `"grades"` opens GridCraft's
built-in sample and saves it to `sheets/<sample>.xlsx` by default:

```
grid_run sample="budget" commands=["cell.set={\"cell\":\"A1\",\"input\":\"Q1\"}"]
```

For a blank sheet, set headers and values with `cell.set`:

```
grid_run commands=[
  "cell.set={\"cell\":\"A1\",\"input\":\"Item\"}",
  "cell.set={\"cell\":\"B1\",\"input\":\"Amount\"}",
  "cell.set={\"cell\":\"A2\",\"input\":\"Coffee\"}",
  "cell.set={\"cell\":\"B2\",\"input\":\"12.50\"}",
  "cell.set={\"cell\":\"B3\",\"input\":\"=SUM(B2:B2)\"}"
]
```

An `input` value starting with `=` is a formula. Discover the rest:
`range.setValues` fills a rectangle at once, `home.bold` / `home.fillColor` /
`home.numberFormat` format a range, `home.columnWidth` and `home.rowHeight` size
it, `sheet.rename` names a tab. Use `grid_commands(search:"...")` for exact
parameters and `grid_read` to see the result.

## Change an existing workbook

Pass `file` to `grid_run`; with no `out` the result is written back to the same
path - the normal "change my spreadsheet" call. Name `out` to save a copy.

Read before editing:

```
grid_read file="sheets/budget.xlsx" mode="info"
grid_read file="sheets/budget.xlsx" mode="cat" range="A1:F20"
grid_read file="sheets/budget.xlsx" mode="cat" range="A1:F20" formulas=true
```

Then target real cells and sheets. `file.saveAs`, `file.open` or `edit.clearAll`
can move/erase far more than intended; a small targeted batch is easier to undo.
Check formulas after setting them: `grid_read ... formulas=true` shows the
formula; values mode shows the calculated result.

## Finish visibly

A `.xlsx` is the working file. `grid_export` to HTML, PDF, CSV or JSON and
`grid_read` are how you check what it now contains. Read the export or the range,
and mention the saved file path to the user.
