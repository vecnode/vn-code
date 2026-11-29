# GGUF file layout — provenance

| | |
|---|---|
| target | `../../targets/gguf-file-layout.jpg`, 2000×1456, JPEG, 226 062 bytes |
| sha256 | `31d4b9632f665e23a2d6e4be4556aab3fe1be3b54c420553e08a6e53ebdae9b9` |
| origin | not yet pinned. The figure is the explainer diagram that circulates with the GGUF documentation; the exact page and author have to be established before this entry claims a canonical source. |
| rights | unconfirmed → tier 2 (evaluation target, removed on request). See `../../THIRD-PARTY.md`. |

## What the figure is evidence of

That a **byte layout** can be read in one pass: a single bar carries the file's
fields in order, each field is named directly under the bytes it occupies, and the
two variable-length sections open into the records they contain. Nothing is
decorative; every colour is a section the reader will meet again in the code
panes.

## What our rebuild changes, and why

| target | rebuild |
|---|---|
| four annotation cards staggered left, joined by long dashed leaders | four cards stacked under the bar, joined by a brace and by section colour |
| section colours reused on the `tensor_count` / `metadata_kv_count` cards | kept: the count of a section is that section's colour |
| no legend | a three-item legend, because a paper figure prints in black and white |
| the `offset` callout points at the bit string through a routed elbow | kept, with the tail box addressable as `strip.tail` |
| caption carried outside the image | carried in `figure.caption`, so the export can print it |

The rebuild deliberately does **not** copy the target's leader topology: at this
resolution the target's four drop lines are ambiguous about which header field
each card names. The rebuild follows the format's byte order, which is the thing a
reader has to be able to trust.

## Rebuilding it

```sh
node .scratch/render-figure.mjs packages/dsh-diagrams/reference/figures/gguf-file-layout
```

writes `out/figure.svg` plus a 4× preview; the committed artifact is the SVG.
