# Third-party targets

The files under `targets/` are **evaluation targets**: published figures this
package's figure compiler is measured against. They are not content this
repository distributes, they are not relicensed by it, and the copyright stays
with their authors.

| file | work | rights | sha256 |
|---|---|---|---|
| `gguf-file-layout.jpg` | GGUF file-format explainer figure (2000×1456, JPEG). Source not yet pinned to a canonical URL — see `figures/gguf-file-layout/SOURCE.md`. | Unconfirmed. Treated as **tier 2**: committed as an evaluation target only, and removed on request. | `31d4b9632f665e23a2d6e4be4556aab3fe1be3b54c420553e08a6e53ebdae9b9` |
| `neo-motivation.png` | Figure 2 of *From Pixels to Words — Towards Native Vision-Language Primitives at Scale*, Diao et al., arXiv:2510.14979v2, ICLR 2026 (2640×1218, PNG). | © 2025 the authors. arXiv **non-exclusive distribution** licence (arXiv:2510.14979 “view license”). This repository claims no right to redistribute it; it is committed as an evaluation target and removed on request. | `f13d5ba00550ed0b9c5df551590e9971463220e143ed9e93860ccf433c80d4f9` |

## Removal

Deleting a file from `targets/` breaks nothing: the corpus check drops to its
structural tier and reports which figure lost its target.

```sh
git rm packages/dsh-diagrams/reference/targets/neo-motivation.png
```

## What is ours

`anatomy.md`, `spec.json`, `rubric.json` and `out/` are this repository's own work
and carry the package licence (AGPL-3.0-only). The rebuild is a *description* of
the target's structure, written from it — not a trace, a copy of its vector data,
or a crop of its pixels.
