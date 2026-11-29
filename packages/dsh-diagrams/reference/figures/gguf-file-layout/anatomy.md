# Anatomy — GGUF file layout

## The claim it makes

A GGUF file is four little-endian header fields (24 bytes), then the metadata
key-value pairs, then the tensor descriptors, then the tensor data to the end of
the file. A descriptor's `offset` field is an absolute pointer into that last
section.

## Reading order

1. **What the file is** — `model.gguf`, top left.
2. **The bytes** — one bar, left to right, in file order.
3. **What each header field means** — the four cards below the bar.
4. **What the variable-length sections contain** — the two code panes.
5. **Where a pointer lands** — the boxed bit string at the right end, and the
   `offset` callout above it.

## Layers

| layer | what is drawn |
|---|---|
| identity | a pill: `File name **model.gguf**` |
| the bar | one `strip`, seven segments, labels above, a `tail` box at the right |
| the header | four `panel` cards, one per field |
| the sections | two `panel`s with a tinted fill, each holding a `code` pane |
| the join | one `brace` under the header, two `leader`s from the section segments, one from `offset` |

## Primitives, and what each one is doing

- **`strip`** — the only primitive where WIDTH IS DATA. Segments carry a `weight`
  (layout share) and, separately, `bytes` (the fact the label states). The two are
  not the same number: a 4-byte field and the 400 MB tensor section cannot be
  drawn to scale on one line, and pretending otherwise is the commonest lie in
  byte-layout diagrams.
- **`braces`** — a group over segments is cheap: `from: "strip.magic"`, `to: "strip.kv_count"`.
- **`leader`** — anchored to a SEGMENT (`strip.tensors.bottom`), not to the bar.
  That address is what makes "this pane is that section" sayable.
- **`code`** — monospace at 6.2 pt, keys tinted by the section they belong to.
- **`panel` + `fill: true`** — the section tint, so the pane and its segment share
  one colour role and the leader only has to confirm it.

## Palette roles

| role | used for |
|---|---|
| `ink` | the header fields and the tensor data — the parts that are fixed or opaque |
| `meta` | the metadata section, its card, its pane |
| `tensor` | the tensor-descriptor section, its card, its pane |
| `muted` | the `offset` callout, the legend labels |
| `warn` | the token strings inside the metadata example (they are what the reader is being shown) |

## Typography

| role | size |
|---|---|
| file name | 9 pt |
| card titles | 8 pt bold |
| field values, code | 6.2 pt |
| bar labels, legend | 6.2 pt |
| the bit string | 5.6 pt |

Smallest type 5.6 pt, above the 5.5 pt floor the compiler warns under.

## What a rebuild must keep (see `rubric.json`)

The field ORDER, the four sizes, the pointer tail, the section tint reused on the
panes, and the caption. Not the leader routing.
