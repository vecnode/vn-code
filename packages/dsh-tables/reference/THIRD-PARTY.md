# Third-party targets

The files under `targets/` are **evaluation targets**: published tables this
package's compiler is measured against. They are not content this repository
distributes and they are not relicensed by it.

| file | work | rights | sha256 |
|---|---|---|---|
| `vqa-results.png` | Single-image benchmark table, *From Pixels to Words — Towards Native Vision-Language Primitives at Scale*, Diao et al., arXiv:2510.14979v2 (ICLR 2026). | © the authors; arXiv **non-exclusive distribution** licence. Committed as an evaluation target; removed on request. | `2d84562f1fb2a4063ccbe024a415468fb1a3ee1bc6b8895e0a173b8865aa150c` |
| `dataset-summary.png` | Table 4 (dataset summary), same paper. | as above | `3aca42df0c0623dcbc3fd95150aa8061a0a6bc5bc148e771bc2207898d758897` |
| `implementation-details.png` | Table 5 (implementation details), same paper. | as above | `fdecf14e498d6ca0d3b80aa954012a7c380d904ac812719cff6825bc16377820` |

## Removal

Deleting a file from `targets/` breaks nothing: the corpus check drops to its
structural tier and reports which table lost its target.

```sh
git rm packages/dsh-tables/reference/targets/dataset-summary.png
```

## What is ours

`anatomy.md`, `spec.json`, `rubric.json` and `out/` are this repository's own
work (AGPL-3.0-only). The rebuild is a *description* of the target's structure -
the same numbers, the same grouping, the same emphasis - not a copy of its file.
