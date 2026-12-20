# dsh-wordcraft

Word documents from the chat, over the user's own [WordCraft](https://getartcraft.com/apps/wordcraft)
CLI. Five `word_*` tools, three skills, no engine bundled.

## Why this shape

WordCraft is a real word processor whose every action is a command with a stable
id, and `wordcraft-cli` runs those commands headlessly. This row takes that CLI
contract: discover the ids with `word_commands`, run a batch with `word_run`, read
with `word_read`, prove with `word_export`, check readiness with `word_status`.
No hundreds of generated tool wrappers, and nothing installed: WordCraft is the
user's app.

## The tools

| Tool | What it answers |
|---|---|
| `word_status` | Is the CLI installed, which version, where WordCraft keeps settings. It installs nothing. |
| `word_commands` | The ids this build offers (`wordcraft-cli commands --json`), with label and JSON parameters. Filter by `prefix` / `search`. |
| `word_run` | One command or a batch (`id=<JSON>` each, in order, in one document), saved as a `.docx` in the workspace. No `file`: a blank document starts (or `file.new` with a template); `file: existing`: changes it, saving in place unless `save` names a copy. |
| `word_export` | `wordcraft-cli convert` to PDF/HTML/Markdown/text/RTF, or `render` a PNG page. Optional markup/strict. |
| `word_read` | `text`, `info` or `inspect` for a document in the workspace. |

## The rules this row keeps

- **Argv, never a shell**: a title, a path or a JSON argument is one argv element.
- **Paths are scoped**: `file`, `save`, `word_export` input/output and `word_read`
  input must resolve inside the session workspace, or inside a folder the user
  authorised for that call (`allowRoot`). Symlinks are resolved first.
- **Nothing is hardcoded**: a command id this build does not offer fails at the
  CLI with its own message; `word_commands` is how the model finds one that works.
  The catalog JSON parser reads only `id`, `label`, `params` and the flags.
- **Nothing is installed**: `wordcraft-cli` is found through `DSH_WORDCRAFT_CLI`, PATH,
  or the normal WordCraft install folder; the row downloads nothing and has zero
  npm dependencies.

## Requirements

- WordCraft, with its CLI: the per-OS `wordcraft-cli` archive from ArtCraft /
  `https://getartcraft.com/apps/wordcraft`. `DSH_WORDCRAFT_CLI` pins a binary at
  another path. On Windows the normal `C:\Program Files\WordCraft\wordcraft-cli.exe`
  is found without PATH. A missing CLI is reported by `word_status`, not hidden.

## Check

```sh
npm run check      # node checks/check-wordcraft.mjs - the pure contract, no WordCraft needed
```

The check drives the argv builders, scoped-path policy and resolution against
temp folders, then runs the real CLI's version when it is found and says loudly
when it is not. The live create/edit/export round is an integration test on the
machine that has WordCraft, not a requirement for the check to pass.
