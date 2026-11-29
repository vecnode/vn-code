# Anatomy — implementation details

## The claim

Three training stages, and the settings that differ between them are few. The
merged rows are the argument: the optimizer is not a per-stage decision.

## Structure

| layer | what is drawn |
|---|---|
| header | `Configuration` + the three stages |
| row | a setting and its value per stage |
| merged row | one value across the three stage columns |

## Primitives

- **column spans in the body** — `span: { pretrain: 3 }` on the `AdamW` row. The
  validator refuses a span whose covered columns also carry a value, because a
  spanned cell is one cell.
- **maths** — a cell that contains `$...$` is passed through; everything else is
  escaped. `latexText` is the only place that decides this.
- **nulls** — an empty stage renders as a dash.

## Typography

7 pt, no vertical rules, merged rows centred across the three columns.

## What a rebuild must keep

The three merged rows (optimizer, hyper-parameters, precision), the maths, and the
dash where a stage has no value.
