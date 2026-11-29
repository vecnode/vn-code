# Dataset summary — provenance

| | |
|---|---|
| target | `../../targets/dataset-summary.png` |
| sha256 | `3aca42df0c0623dcbc3fd95150aa8061a0a6bc5bc148e771bc2207898d758897` |
| origin | Table 4 of arXiv:2510.14979v2 (Diao et al., ICLR 2026). |
| rights | © the authors; arXiv non-exclusive distribution → tier 2. |

## What it is evidence of

That a table can be **one column of labels and one column of prose**, and still be
a table: the task cell merges down over the rows its datasets occupy, and the rows
alternate bands so the block boundaries survive a wide page.

## What our rebuild changes

The target wraps its dataset column to the paper's width. This host's `colortbl`
refuses paragraph columns, so the rebuild keeps one line per row and is wider; the
structure — merged task cells, bands, one dataset per line — is identical. The
vertical rule between the two columns is dropped: the house style is `booktabs`,
which has none.
