---
name: wordcraft-export
description: Get a Word document out of WordCraft and check it - word_export to PDF, PNG, HTML, Markdown, text or RTF, word_read text/info/inspect, strict exports that fail on undrawable characters or missing pictures, tracked change and comment markup, and what to inspect before calling the document done.
whenToUse: Use after creating or editing a document, when the user asks for a PDF or preview, when an export is blank or misses a character, or before saying a Word document is finished.
---

# Reading and exporting a Word document

The `.docx` is the source. A PDF/PNG is what a person sees; text/HTML/Markdown is
what you can read back without guessing.

## Reads

`word_read` runs one of the CLI's read verbs:

- `text` - plain text (quick proof that the words went in, and where)
- `info` - JSON: pages, words, paragraphs, sections, properties
- `inspect` - JSON: the document's structure, including styles and elements

Use `info` or `inspect` when a batch needs to be aimed precisely. Use `text` after
a content edit. The answer is clipped only at the tool boundary; the file on disk
is unchanged.

## Exports

`word_export` runs `convert` for documents and PDF, and `render` for PNG:

```
word_export file="documents/report.docx" out="exports/report.pdf"
word_export file="documents/report.docx" out="exports/report.png" page=1 scale=2
word_export file="documents/report.docx" out="exports/report.md"
```

- `out` defaults to `exports/<name>.pdf`; its extension picks the format. The CLI
  lists docx, pdf, odt, rtf, html, md, tex, txt, json, png and xml as conversion
  targets. For a PNG page use `page` (1-based) and `scale`.
- `markup:true` shows comments and tracked changes (in PDF/PNG they sit beside
  each page; in HTML/Markdown/text they become a comment list).
- `strict:true` refuses a PDF/PNG with an invisible character or a missing or
  undecodable picture. Use it when fidelity matters; the error names what failed.

## The done check

After a batch: read the document (`word_read`) to prove the content, then export
the page the user will look at (`word_export`) and open/read that output. A save
with a zero exit code proves the commands ran; it does not prove the page reads
well. Say what you checked and where the file is. If an export fails, the CLI's
stderr is the location to fix (font/picture/strict), not a reason to invent a new
command id.
