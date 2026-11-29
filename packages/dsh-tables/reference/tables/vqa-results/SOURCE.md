# VQA results — provenance

| | |
|---|---|
| target | `../../targets/vqa-results.png` |
| sha256 | `2d84562f1fb2a4063ccbe024a415468fb1a3ee1bc6b8895e0a173b8865aa150c` |
| origin | *From Pixels to Words — Towards Native Vision-Language Primitives at Scale*, Diao et al., [arXiv:2510.14979v2](https://arxiv.org/abs/2510.14979), ICLR 2026. |
| rights | © the authors; arXiv non-exclusive distribution → tier 2 (evaluation target, removed on request). |

## What it is evidence of

That a **results table** is four design decisions, not a grid of numbers:

1. **Two header levels** — eleven benchmarks fall under two capabilities, and the
   rule under each group (`\cmidrule`) is what makes the grouping visible.
2. **Families are bands.** Four blocks (modular/native × 2B/8B), each opened by a
   tinted row that says which comparison the reader is now in.
3. **The winner is local.** Bold marks the best value *within a family*: a 2B
   model is never compared with an 8B one, or every 8B row would win and say
   nothing.
4. **A missing number is a dash**, never a zero.

## What our rebuild changes

Nothing structural. The glyph in the section headings is drawn by the emitter
rather than typed into the title, the dashes are generated from `null`, and the
bold marks are computed from `best: "max"` per column per group instead of being
applied by hand — 43 of them, which is exactly the thing a hand-made table gets
wrong on the next revision.
