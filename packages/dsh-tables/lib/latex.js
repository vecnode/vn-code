/**
 * dsh-tables — the LaTeX emitter, and the compile that proves it.
 *
 * LaTeX is the PRIMARY target, not one format among five: a paper table is a
 * `booktabs` table, and `pdflatex` is the only renderer on this machine that will
 * tell the truth about whether the thing sets. The emitter therefore produces two
 * documents from one grid:
 *
 *   - the **fragment** (`\begin{table}…\end{table}`) that goes into the paper;
 *   - the **standalone wrapper** used to compile it for the preview, with the same
 *     packages and a page wide enough that a 12-column table is not silently
 *     shrunk.
 *
 * The rule that makes the compile meaningful: every package the fragment needs is
 * declared in the wrapper, so a document that compiles here is a document that
 * compiles in the paper (given the same TeX distribution).
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/** The packages the wrapper declares; a missing one fails fast, never at the internet. */
export const LATEX_PACKAGES = ['booktabs', 'multirow', 'array', 'amsmath', 'amssymb']

/** How long one compile may take before it is killed. */
const COMPILE_TIMEOUT_MS = 30_000

/** The fill used for a row group, per tone. Deliberately pale: a band is not a highlight. */
const TONES = {
  meta: 'EAF6EF',
  link: 'EAF1FB',
  soft: 'F1F3F6',
  none: null,
}

/** The em dash and the arrow the section headings use, as LaTeX. */
const MARKER = '$\\blacktriangledown$'

/** Escape everything that is text, leaving `$…$` runs as maths. */
export function latexText(value) {
  const parts = String(value ?? '').split(/(\$[^$]*\$)/g)
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part
      return part
        .replace(/\\/g, '\\textbackslash{}')
        .replace(/([&%#_])/g, '\\$1')
        .replace(/\{/g, '\\{')
        .replace(/\}/g, '\\}')
        .replace(/~/g, '\\textasciitilde{}')
        .replace(/\^/g, '\\textasciicircum{}')
    })
    .join('')
}

/** The size command for a body size in points, in a 10 pt document. */
function sizeCommand(size) {
  if (size <= 6) return '\\scriptsize'
  if (size <= 7) return '\\footnotesize'
  if (size <= 8) return '\\small'
  if (size <= 9) return '\\normalsize'
  return '\\large'
}

/** The column specification: every column, with the outer padding removed. */
function columnSpec(spec) {
  // Plain l/c/r only: this host's colortbl breaks p{} paragraph columns
  // outright (\\@nextchar undefined), and a table whose bands matter more than
  // its wrapping is the better trade. A cell that must wrap gets its own row.
  const letters = spec.columns.map((column) => (column.align === 'right' ? 'r' : column.align === 'center' ? 'c' : 'l'))
  return '@{}' + letters.join('') + '@{}'
}

/** One rendered cell. */
function cell(spec, value, { align = null, span = 1, rowSpan = 1, bold = false, fill = null, first = false } = {}) {
  const letter = align === 'right' ? 'r' : align === 'center' ? 'c' : 'l'
  const alignment = span > 1 ? letter : null
  // `\cellcolor`, not `\rowcolor`: the row fill is emitted per cell so a band
  // survives a table whose columns are not all the same height.
  const paint = fill ? '\\cellcolor[HTML]{' + fill + '}' : ''
  const text = paint + (bold ? '\\textbf{' + latexText(value) + '}' : latexText(value))
  // Top-aligned, like the papers: a task label belongs to the first line of its
  // block, and a centred one lands on the boundary between two lines.
  const inner = rowSpan > 1 ? '\\multirow[t]{' + rowSpan + '}{*}{' + text + '}' : text
  // A single-column cell needs no `\multicolumn`: the preamble already carries its
  // alignment, and wrapping a `\multirow` in one breaks the vertical centring.
  if (span === 1) return inner
  return '\\multicolumn{' + span + '}{' + (alignment ?? 'c') + '}{' + inner + '}'
}

/**
 * The header rows.
 *
 * Derived, never written: the first row is one `\multicolumn` per run, the second
 * is the column titles, and a run's `\cmidrule` spans exactly the columns it
 * covers. Adding a column to a group widens the rule by itself.
 */
function headerLines(spec) {
  const lines = []
  const titles = spec.columns.map((column) => column.title)
  if (!spec.header.multiRow) {
    lines.push(titles.map((title) => latexText(title)).join(' & ') + ' \\\\')
    return lines
  }
  const first = []
  let cursor = 1
  const rules = []
  for (const run of spec.header.runs) {
    if (run.title === null) {
      first.push('\\multicolumn{1}{@{}l}{\\multirow{2}{*}{' + latexText(titles[spec.columns.findIndex((column) => column.key === run.columns[0])]) + '}}')
      cursor += 1
      continue
    }
    first.push('\\multicolumn{' + run.columns.length + '}{c}{' + latexText(run.title) + '}')
    if (run.columns.length > 1) rules.push('\\cmidrule(lr){' + cursor + '-' + (cursor + run.columns.length - 1) + '}')
    else rules.push('\\cmidrule(lr){' + cursor + '-' + cursor + '}')
    cursor += run.columns.length
  }
  lines.push(first.join(' & ') + ' \\\\')
  if (rules.length > 0) lines.push(rules.join(' '))
  // The second row carries one title per GROUPED column, so it is built from the
  // columns rather than from the runs: ungrouped columns are the blank multirow.
  const row = []
  for (const column of spec.columns) row.push(column.group === null ? '' : latexText(column.title))
  lines.push(row.join(' & ') + ' \\\\')
  return lines
}

/**
 * Emit the fragment a paper includes.
 *
 * @param spec - the parsed spec.
 * @param grid - the resolved grid.
 * @returns `{ fragment, document }` - the paper's bytes and a compilable wrapper.
 */
export function emitLatex(spec, grid) {
  const lines = []
  lines.push('\\begin{table}[t]')
  lines.push('\\centering')
  if (spec.table.caption) lines.push('\\caption{' + latexText(spec.table.caption) + '}')
  if (spec.table.label) lines.push('\\label{' + spec.table.label + '}')
  lines.push(sizeCommand(spec.table.size))
  lines.push('\\setlength{\\tabcolsep}{4pt}')
  lines.push('\\renewcommand{\\arraystretch}{1.06}')
  lines.push('\\begin{tabular}{' + columnSpec(spec) + '}')
  lines.push('\\toprule')
  for (const line of headerLines(spec)) lines.push(line)
  lines.push('\\midrule')

  let previousGroup = null
  let firstRow = true
  spec.rows.forEach((row, index) => {
    const gridRow = grid.rows[index]
    const group = row.group === null ? null : spec.groups[row.group] ?? null
    const heading = group && group.title.length > 0 && row.group !== previousGroup
    if (heading && !firstRow) lines.push('\\midrule')
    if (heading) {
      const fill = TONES[group.tone] ?? TONES.soft
      const paint = fill ? '\\cellcolor[HTML]{' + fill + '}' : ''
      lines.push('\\multicolumn{' + spec.columns.length + '}{@{}l}{' + paint + '\\textbf{' + MARKER + ' ' + latexText(group.title) + '}} \\\\')
      previousGroup = row.group
    }
    const fill = row.emphasis === 'total' ? 'F2F4F7' : !heading && group && group.band ? (TONES[group.tone] ?? TONES.soft) : null
    const cells = []
    let columnIndex = 0
    for (const entry of gridRow.cells) {
      if (entry.skip) continue
      cells.push(
        cell(spec, entry.text, {
          align: entry.align,
          span: entry.span,
          rowSpan: entry.rowSpan,
          bold: entry.bold,
          fill,
          first: columnIndex === 0,
        }),
      )
      columnIndex += entry.span
    }
    lines.push(cells.join(' & ') + ' \\\\')
    firstRow = false
  })
  lines.push('\\bottomrule')
  lines.push('\\end{tabular}')
  if (spec.table.notes.length > 0) {
    // A plain paragraph, not `flushleft`: a list environment cannot be used
    // inside the standalone preview box, and one source has to serve both.
    lines.push('\\par\\smallskip')
    lines.push('{\\footnotesize')
    lines.push(spec.table.notes.map((note) => latexText(note) + '\\par').join('\n'))
    lines.push('}')
  }
  lines.push('\\end{table}')
  const fragment = lines.join('\n') + '\n'

  // The preview is a STANDALONE document: it crops to the table instead of
  // setting it on a page, which is what makes the PNG worth looking at. The
  // The preview is the TABULAR only. A standalone document sizes its page to its
  // widest line, and one long caption would set a 40 cm page around a 12 cm
  // table; the caption and the notes are in the fragment, where the paper needs
  // them, and the PNG is for looking at the grid.
  const body = fragment
    .replace(/^\\begin\{table\}\[t\]\n/, '')
    .replace(/^\\centering\n/, '')
    .replace(/^\\caption\{[^\n]*\}\n/, '')
    .replace(/^\\label\{[^\n]*\}\n/, '')
    .replace(/\\end\{table\}\n$/, '')
    .replace(/\n\\par\\smallskip\n\{\\footnotesize\n[\s\S]*?\n\}\n$/, '\n')
  const document = [
    '\\documentclass[border=8pt]{standalone}',
    '\\usepackage[T1]{fontenc}',
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[table]{xcolor}',
    '\\usepackage{colortbl}',
    ...LATEX_PACKAGES.map((name) => '\\usepackage{' + name + '}'),
    '\\pagestyle{empty}',
    '\\begin{document}',
    body,
    '\\end{document}',
    '',
  ].join('\n')
  return { fragment, document }
}

/**
 * Compile one document to PDF.
 *
 * Runs twice: a table with `\label` needs a second pass for the number, and the
 * second pass is cheap compared with reading a "??" in the preview.
 *
 * @returns `{ ok, pdf, log, ms }`; `pdf` is null when the compile failed.
 */
export async function compileLatex(document, { signal = null, timeoutMs = COMPILE_TIMEOUT_MS } = {}) {
  const started = Date.now()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-tables-'))
  try {
    await writeFile(path.join(dir, 'table.tex'), document, 'utf8')
    let last = { code: 0, log: '' }
    for (let pass = 0; pass < 2; pass += 1) {
      last = await runLatex(dir, signal, timeoutMs)
      if (last.code !== 0) break
    }
    let pdf = null
    if (last.code === 0) {
      try {
        pdf = await readFile(path.join(dir, 'table.pdf'))
      } catch (error) {
        pdf = null
      }
    }
    return { ok: last.code === 0 && pdf !== null, pdf, log: last.log, ms: Date.now() - started }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** One pdflatex run, argv-only, with the network-install escape hatches closed. */
function runLatex(dir, signal, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn('pdflatex', ['-interaction=nonstopmode', '-halt-on-error', '-file-line-error', '-no-shell-escape', 'table.tex'], {
      cwd: dir,
      env: { ...process.env, MIKTEX_AUTOINSTALL: '0', openin_any: 'p', openout_any: 'p' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let log = ''
    const collect = (chunk) => {
      if (log.length < 200_000) log += chunk.toString('utf8')
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    const abort = () => child.kill('SIGKILL')
    if (signal) signal.addEventListener('abort', abort, { once: true })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: -1, log: 'pdflatex could not start: ' + String(error && error.message ? error.message : error) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', abort)
      resolve({ code, log })
    })
  })
}

/**
 * The first thing wrong with a failed compile, in the compiler's own words.
 *
 * pdflatex prints a file:line: message with `-file-line-error`, and that line is
 * worth more than the last forty: the model can find it in the fragment.
 */
export function compileError(log) {
  const lines = String(log ?? '').split('\n')
  const first = lines.find((line) => /^\.\/?table\.tex:\d+:/.test(line) || /^! /.test(line))
  if (first) return first.trim().slice(0, 300)
  const missing = lines.find((line) => /File `[^']+' not found|LaTeX Error|Undefined control sequence/.test(line))
  return (missing ?? lines.filter((line) => line.trim().length > 0).slice(-3).join(' ')).trim().slice(0, 300)
}

/** The TeX engine, or null. */
export function probeEngine() {
  return process.env.DSH_TABLES_ENGINE === undefined ? 'pdflatex' : String(process.env.DSH_TABLES_ENGINE) || null
}












