# Anatomy — VQA results

## The claim

Ten models, eleven benchmarks, two capabilities, two parameter scales. The reader
should leave knowing that NEO-ov is competitive with the modular family at the
same size, on both capabilities.

## Structure

| layer | what is drawn |
|---|---|
| header row 1 | `Model` (spans both rows) + the two capability groups |
| header row 2 | the eleven benchmark names |
| section row | a tinted, bold row naming the family |
| data row | model name, eleven numbers, a bold winner per column |

## Primitives

- **column groups** — `group: "General VQA Understanding"` on six columns and
  `"OCR Recognition"` on five. The `\multicolumn` widths and the `\cmidrule`
  spans are DERIVED from those two strings; no number is typed twice.
- **row groups** — four `groups`, each a band with its own tone (green for
  modular, blue for native).
- **best marks** — `"best": "max"` on the eleven numeric columns, resolved per
  (column × row group).
- **nulls** — `null` renders as an en dash in every format.
- **emphasis** — `"emphasis": "total"` on the NEO-ov row: the summary line is bold
  across the whole row.

## Typography

7 pt body, `\footnotesize`, `\arraystretch` 1.14, no vertical rules, thick top and
bottom rules.

## What a rebuild must keep

The four families, the eleven columns in this order, the two header groups, and one
bold winner per column per family. Not the pixel widths.
