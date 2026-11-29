# Implementation details — provenance

| | |
|---|---|
| target | `../../targets/implementation-details.png` |
| sha256 | `fdecf14e498d6ca0d3b80aa954012a7c380d904ac812719cff6825bc16377820` |
| origin | Table 5 of arXiv:2510.14979v2 (Diao et al., ICLR 2026). |
| rights | © the authors; arXiv non-exclusive distribution → tier 2. |

## What it is evidence of

That **three of the four columns are one fact** and **one row is three facts**:

- `AdamW` and the optimizer hyper-parameters apply to all three stages, so the
  cell spans the three period columns;
- `bfloat16` likewise;
- everything else is per-stage.

It is also the only table in the corpus with **maths in cells** — `$256^2$`,
`$\beta_1$`, `$8e^{-4}$` — which is where every non-LaTeX renderer has to admit
what it cannot do.

## What our rebuild changes

Nothing structural. The maths is kept as LaTeX; the DOCX output says in its own
result that it degraded it to plain text, because Word has no LaTeX maths without
OMML.
