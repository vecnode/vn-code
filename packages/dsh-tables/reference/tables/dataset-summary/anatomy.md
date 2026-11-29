# Anatomy — dataset summary

## The claim

Supervised fine-tuning draws on ten task families, and the breadth is the point:
OCR alone needs four lines.

## Structure

| layer | what is drawn |
|---|---|
| header | `Task` and `Dataset` |
| block | a task label that spans the rows of its datasets |
| row | one line of datasets, with language and source |

## Primitives

- **row spans** — `rowSpan: { task: 2 }` on the first row of a block. The
  following rows leave the cell empty; every emitter omits it and the renderer
  draws the merge (LaTeX `\multirow[t]`, DOCX `vMerge`).
- **bands** — a group with `band: true` colours its data rows, alternating with
  `tone: "none"`. The heading is empty, so the band IS the only separator.
- **no best marks** — nothing here is a race.

## Typography

7 pt, one line per dataset row, top-aligned merges.

## What a rebuild must keep

Ten task families, the merge height of each (1, 2, 1, 2, 2, 2, 4, 2, 3, 2), and the
alternating bands. Not the wrap width.
