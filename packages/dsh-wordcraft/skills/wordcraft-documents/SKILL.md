---
name: wordcraft-documents
description: Build and change real Word documents with WordCraft from the chat - start blank or from the sample/letter/resume/report templates, insert paragraphs, styles, tables, pictures and headers, edit an existing .docx in place, and keep tracked changes/comments. Covers the practical commands and the read-before-edit and proof habits for word_run.
whenToUse: Use when the user asks to create, change, format or extend a Word document, .docx, letter, report or resume; when a WordCraft batch needs a sensible starting command; or when editing an existing document changed too much.
---

# Working on a Word document

## Start from a real document

`word_run` with no `file` starts from a blank document automatically. For a head
start, make the first command `file.new` with a template this build offers:

```
word_run commands=[
  "file.new={\"template\":\"report\"}",
  "text.insert={\"text\":\"Quarterly report\",\"paragraphs\":true}"
]
```

Use `word_commands(prefix:"file.")` to see all templates and save commands. Then
add content with `text.insert`: `{"text":"...","paragraphs":true}` turns each
newline into a paragraph in one undo step (the CLI caps it at 10,000 lines).

Good next commands to discover:

- headings and styles from `format.` (bold, italic, font size, paragraph format)
- `insert.table` (`{"rows":4,"cols":3,"style":"..."}`), `insert.picture`,
  `insert.coverPage`, headers and footers, page breaks (`insert.pageBreak`)
- `format.bold`/`format.italic` with `{"value":true}` around a selection
- `file.properties` for title, author, subject and keywords

## Change an existing document

Pass `file` to `word_run`; the CLI opens it with `--file` and the batch edits that
document. With no `save`, the result is written back to the same path - that is
the normal "change my document" call. Save a copy by naming `save`.

Before editing, read it:

```
word_read file="documents/report.docx" mode="text"
word_read file="documents/report.docx" mode="inspect"
```

Then be precise about the selection. `select.all={}` targets the whole document;
`caret.docEnd={}` moves to the end to append; `select.range` or find commands
target one passage. Remember that typing over a non-empty selection replaces it.
For revisions and comments, pass `author:"Your Name"`; commands from `review.`
and `comment.` are discoverable with `word_commands(search:"comment")`.

If you only need a small structural change, do that and stop - re-running a whole
creation batch over an existing document would duplicate its content.

## Finish visibly

A `.docx` is the working file. `word_export` (PDF, PNG, HTML, Markdown) and
`word_read` (text/info/inspect) are how you check what it now says and looks
like. Read the exported text or inspect the rendered page, and mention the output
path to the user.
