---
name: wordcraft-commands
description: The WordCraft command contract - every action is a command with a stable id, `word_commands` lists what this build offers, `word_run` takes `id=<JSON>` entries in order on one document, and the five word_* tools cover read, create/edit and export. Covers discovering ids and their parameters, the JSON argument shape, batching, saving, and why an id must never be invented.
whenToUse: Use before running any WordCraft command, when a command fails with "unknown command" or a parameter error, when you need to know whether WordCraft is installed, or when a batch must be split because one entry failed.
---

# The WordCraft command contract

WordCraft is a real word processor whose buttons are commands with stable ids.
`wordcraft-cli` runs those commands headlessly, so this row never wraps hundreds of
tools: you discover the ids (`word_commands`) and run a batch (`word_run`).

## Discover, do not guess

`word_commands` returns `id  label  parameters` lines from
`wordcraft-cli commands --json`. Start broad, then narrow:

- `file.` - new/open/save, properties, exportPdf/exportPng, print markup
- `text.` - insert, delete, paragraphs, breaks, tabs, smart punctuation
- `format.` - bold/italic/underline, fonts, sizes, colours, styles
- `select.` and `caret.` - what the next command acts on
- `insert.` - tables, pictures, cover pages, headers and fields
- `view.` - view modes and windows

Use `prefix: "text."` or `search: "bold"` to keep the answer readable. A command id
that is not in the list does not exist in this build; a plausible spelling is a
wasted step. The `params` column is the JSON shape the command expects.

## The run shape

`word_run` builds an argv array (never a shell):

```
wordcraft-cli run [--file IN] --cmd 'id={...}' --cmd 'id={...}' --save OUT
```

- `commands: ['text.insert={"text":"Hello","paragraphs":true}']` writes a
  paragraph. With no `file`, `word_run` prepends `file.new={"template":"blank"}`
  unless the batch opens a document itself.
- `file.new={"template":"sample"|"letter"|"resume"|"report"}` is a richer start
  than a blank page; put it first in the batch.
- Each `id` is followed by `=<JSON>`; a command with no parameters can be bare
  (`edit.undo`) or use `{}`.
- A batch is one document and one order. If an entry fails, the CLI stops; split
  the batch at the failing command and inspect its parameters with
  `word_commands(search:"...")` before retrying.
- `save` is a workspace path. With `file` and no `save`, the document is saved
  back in place; with neither, the default is `documents/document.docx`.
  `save` can also be a `.pdf`, `.html`, `.md` or `.png` where the CLI accepts it;
  `word_export` is the explicit proof step.
- `author` names who tracked changes and comments belong to.
- Paths are scoped to the session workspace; use `allowRoot` for an authorised
  folder outside it.

## Editing safely

Read first: `word_read mode:"text"` for the content, `mode:"info"` for pages and
properties, `mode:"inspect"` for structure. Then aim the batch at the real
paragraphs. Selection commands matter - `text.insert` replaces the current
selection if there is one. `select.all` followed by `text.insert` replaces the
whole document; `caret.docEnd` moves to the end for an append. If a change makes
the document worse, re-run from a copy rather than stacking guesses.

Finish with a proof: `word_read` shows text, `word_export` to PDF or PNG shows what
a person will see. Do not call a document done before one of those is read.
