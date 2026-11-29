# Anatomy — NEO motivation plate

## The claim it makes

A modular VLM forces three discrete choices — tokenise or embed, tile or encode at
native resolution, fuse late or early. One native primitive stack makes all three
at once, and a language model can be loaded into it without a separate alignment
stage.

## Reading order

The plate reads **left → middle → right**, and the middle is the hinge:

1. **Left: three choices, each with a cost.** Three cards, same shape, so the eye
   compares them rather than reading three unrelated panels.
2. **Middle: the replacement.** One column: a two-block schematic (MHNA over FFN)
   and the nine primitives that stack is built from.
3. **Right: the modular stack and two consequences.** A wide panel with the two
   encoder boxes over two property lists, then numbered claims that each get a
   small visual.

## Layers

| layer | what is drawn |
|---|---|
| column 1 | three `panel`s, each a title, a ✗/✓ line and one sentence |
| column 2 | one `panel` with a `stack` schematic and a numbered `list` |
| column 3 | a wide `panel` (two `node`s over two `list`s), then a `columns` row of two numbered panels: a two-node pipeline with an `arrow`, and an 8×8 `matrix` |

## Primitives, and what each one is doing

- **`columns` with weights (29 / 22 / 49)** — the whole plate is one row. The
  middle column is narrow on purpose: it holds one idea.
- **`panel`** — three levels of grouping are visible only because the border
  weight changes: outer plate, section panel, inner card.
- **`list`** — numbering is the argument's spine (nine primitives, nine
  properties, two consequences). A list restarts its numbering per block, so the
  two property lists stay independent.
- **`node`** — a box is an actor (Vision Encoder, LLM, VLM); a `panel` is a group.
  The two are never confused in the target and must not be in the rebuild.
- **`matrix`** — 8×8, green inside the vision encoder, blue inside the language
  model, with row labels for the modality groups.
- **`arrow`** — one, and it carries the panel's whole meaning: LLM → VLM.

## Palette roles

| role | used for |
|---|---|
| `accent` (orange) | the modular stack — the thing being replaced |
| `meta` (green) | the vision path and everything native/continuous |
| `link` (blue) | the language path |
| `warn` (red) | the ✗ choice |
| `muted` | the explanatory sentence under each comparison |

## Typography

Titles 7.4–8.2 pt, body 6.4 pt, lists 5.6 pt, matrix labels 5.6 pt. The floor is
5.5 pt and this figure sits just above it — which is the point of a plate like
this: it is dense because it is printed at 7 in.

## What a rebuild must keep (see `rubric.json`)

The three-column reading order, the ✗/✓ shape of the comparison cards, the two
property lists with their highlighted values, the LLM → VLM arrow, and the
attention matrix's two colour regions.
