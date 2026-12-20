# dsh-gridcraft

Spreadsheets from the chat, over the user's own [GridCraft](https://getartcraft.com/apps/gridcraft)
CLI. Five `grid_*` tools, three skills, no engine bundled.

## Why this shape

GridCraft is the ArtCraft spreadsheet app whose every action is a command with a
stable id, and `gridcraft-cli` runs those commands headlessly. This row takes
that CLI contract: discover the ids with `grid_commands`, run a batch with
`grid_run`, read with `grid_read`, prove with `grid_export`, check readiness with
`grid_status`. No hundreds of generated tool wrappers, and nothing installed:
GridCraft is the user's app.

## The tools

| Tool | What it answers |
|---|---|
| `grid_status` | Is the CLI installed, which version, where GridCraft keeps settings. It installs nothing. |
| `grid_commands` | The ids this build offers (`gridcraft-cli commands --json`), with label and JSON parameters. Filter by `prefix` / `search`. |
| `grid_run` | One command or a batch (`id=<JSON>` each, in order, in one workbook), saved as `.xlsx` in the workspace. No input: new workbook; `sample: budget|sales|grades`: built-in sample; `file`: edit it, saving in place unless `out` names a copy. |
| `grid_export` | `gridcraft-cli convert` to csv/tsv/json/html/pdf/xlsx by the output extension, optional sheet. |
| `grid_read` | `info` (sheets/ranges/tables/charts as JSON) or `cat` (values, formulas, CSV, with range/sheet). |

## The rules this row keeps

- **Argv, never a shell**: a title, a path, a formula or a JSON argument is one argv element.
- **Paths are scoped**: `file`, `out`, `grid_export` input/output and `grid_read`
  input must resolve inside the session workspace, or inside a folder the user
  authorised for that call (`allowRoot`). Symlinks are resolved first.
- **Nothing is hardcoded**: a command id this build does not offer fails at the
  CLI with its own message; `grid_commands` is how the model finds one that works.
- **Nothing is installed**: `gridcraft-cli` is found through `DSH_GRIDCRAFT_CLI`, PATH,
  or the normal GridCraft install folder; the row downloads nothing and has zero
  npm dependencies.

## Requirements

- GridCraft, with its CLI: the per-OS `gridcraft-cli` archive from ArtCraft /
  `https://getartcraft.com/apps/gridcraft`. `DSH_GRIDCRAFT_CLI` pins a binary at
  another path. On Windows the normal `C:\Program Files\GridCraft\gridcraft-cli.exe`
  is found without PATH. A missing CLI is reported by `grid_status`, not hidden.

## Check

```sh
npm run check      # node checks/check-gridcraft.mjs - the pure contract, no GridCraft needed
```

The check drives the argv builders, scoped-path policy and resolution against
temp folders, then runs the real CLI's version when it is found and says loudly
when it is not. The live new/edit/export round is an integration test on the
machine that has GridCraft, not a requirement for the check to pass.
