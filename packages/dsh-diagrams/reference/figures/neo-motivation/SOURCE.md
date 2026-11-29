# NEO motivation plate — provenance

| | |
|---|---|
| target | `../../targets/neo-motivation.png`, 2640×1218, PNG, 687 528 bytes |
| sha256 | `f13d5ba00550ed0b9c5df551590e9971463220e143ed9e93860ccf433c80d4f9` |
| origin | Figure 2 of *From Pixels to Words — Towards Native Vision-Language Primitives at Scale*, Haiwen Diao et al., [arXiv:2510.14979v2](https://arxiv.org/abs/2510.14979), accepted at ICLR 2026. |
| rights | © the authors; arXiv non-exclusive distribution licence → tier 2 (evaluation target, removed on request). See `../../THIRD-PARTY.md`. |

## What the figure is evidence of

That a **motivation plate** can carry an argument, not just a taxonomy: three
"X vs. Y" cards on the left that each name a choice a modular system forces; one
column of primitives in the middle that replaces all three at once; and a right
half that shows the modular stack, the load step, and two consequences. The
reader is meant to finish it convinced, not informed.

It is also the hardest density case in the corpus: ~200 text runs, three levels
of grouping, five numbered claims and two small schematics inside one 7 in figure.

## What our rebuild changes, and why

| target | rebuild |
|---|---|
| five numbered claims on the right | two (`1. Seamlessly Load LLMs`, `2. Multi-Modal Mixed Attention`), because the other three are consequences of the same primitives and need a different figure |
| two 9-row property lists beside two encoder boxes | kept, same rows and same highlighted values |
| inline schematics for tokenize/embed and tile/encode | replaced by a one-line "one grid cell per token, or one continuous patch vector" under each comparison |
| photographs and token swatches inside the cards | dropped: they are content, not structure, and the corpus rebuilds structure |
| five colour roles | four: the modular stack (orange), the vision path (green), the language path (blue), the neutral ink |

The rebuild is a **description** of the plate's structure written from it. No
vector data, no crops, no traced paths.

## Rebuilding it

```sh
node .scratch/render-figure.mjs packages/dsh-diagrams/reference/figures/neo-motivation
```
