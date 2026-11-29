/**
 * dsh-tables — build one table and say how far it got.
 *
 * The ladder is the same discipline the rest of the pack uses, and every answer
 * states the rung it reached:
 *
 *   t0-spec      the JSON parsed and every column/row/span resolved
 *   t1-grid      every row covers exactly the columns the header declares
 *   t2-data      numeric columns formatted, and the best-value mark resolved
 *   t3-typeset   LaTeX compiled (real `pdflatex`), DOCX packaged and re-read
 *   t4-drawn     a PNG exists, rendered from the compiled PDF
 *
 * A rung is not a score: it is the last thing that was CHECKED. A table with no
 * TeX engine reaches t2 and says so.
 */
import { compileLatex, compileError, emitLatex } from './latex.js'
import { emitCsv, emitMarkdown } from './text.js'
import { emitDocx } from './docx.js'
import { parseTable, resolveTable } from './spec.js'

/**
 * Everything that does not need a child process.
 *
 * @param source - the JSON spec.
 * @returns `{ ok, rung, spec, grid, tex, document, markdown, csv, docx, diagnostics, warnings, degraded }`.
 */
export function buildTable(source) {
  const started = Date.now()
  const parsed = parseTable(source)
  if (parsed.problems.length > 0) {
    return { ok: false, status: 'error', rung: 't0-spec', diagnostics: parsed.problems, warnings: [], spec: null, grid: null, ms: Date.now() - started }
  }
  const spec = parsed.spec
  const grid = resolveTable(spec)
  const diagnostics = []
  const warnings = []

  // t1: the grid. A row's cells must cover the header exactly; a span that does
  // not add up is how a table loses a column in one renderer and not another.
  for (const [index, row] of grid.rows.entries()) {
    // A span covers span positions; a row-span continuation still occupies its
    // column (the merge above covers it), so it counts as one.
    const covered = row.cells.reduce((sum, entry) => sum + (entry.skip ? 1 : entry.span), 0)
    if (covered !== grid.columnCount) {
      diagnostics.push({ kind: 'grid', text: 'row ' + (index + 1) + ' covers ' + covered + ' of ' + grid.columnCount + ' columns; check its span.' })
    }
  }

  // t2: the data. A numeric column that holds a string is a number the reader
  // will see unformatted and the best-value mark will skip.
  for (const column of spec.columns) {
    if (column.digits === 0 && column.best === null) continue
    for (const [index, row] of spec.rows.entries()) {
      const value = row.cells[column.key]
      if (value === undefined || value === null) continue
      if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
        warnings.push({ kind: 'data', text: 'row ' + (index + 1) + ', column "' + column.key + '" holds the string "' + value + '"; a quoted number is not formatted and cannot win a best-value mark.' })
      }
    }
  }
  if (!spec.table.caption) warnings.push({ kind: 'caption', text: 'The spec has no `table.caption`. A paper table is read with its caption.' })
  if (spec.table.notes.length === 0) warnings.push({ kind: 'notes', text: 'No `table.notes`: if any cell is bold, say what the bold means.' })

  const { fragment, document } = emitLatex(spec, grid)
  const markdown = emitMarkdown(spec, grid)
  const csv = emitCsv(spec, grid)
  const { bytes: docx, degraded } = emitDocx(spec, grid)
  for (const note of degraded) warnings.push({ kind: 'degraded', text: 'DOCX: ' + note })

  const status = diagnostics.length > 0 ? 'error' : 'ok'
  return {
    ok: status === 'ok',
    status,
    rung: status === 'ok' ? 't2-data' : 't1-grid',
    spec,
    grid,
    tex: fragment,
    document,
    markdown,
    csv,
    docx,
    diagnostics,
    warnings: warnings.slice(0, 8),
    ms: Date.now() - started,
  }
}

/**
 * Typeset: compile the wrapper, rasterise page 1 when a rasteriser is there.
 *
 * @param built - the result of {@link buildTable}.
 * @param options - `{ signal, engine, raster }`.
 * @returns the same object with `rung`, `pdf`, `png`, `pages` and any compile diagnostic.
 */
export async function typesetTable(built, { signal = null, engine = 'pdflatex', raster = true } = {}) {
  if (!built.ok || !built.document) return built
  if (!engine) {
    return {
      ...built,
      rung: built.rung,
      typeset: { status: 'unavailable', text: 'No TeX engine on this host, so the LaTeX was written but not compiled. Set DSH_TABLES_ENGINE=pdflatex to enable it.' },
    }
  }
  const compiled = await compileLatex(built.document, { signal })
  if (!compiled.ok) {
    return {
      ...built,
      ok: false,
      status: 'error',
      rung: 't2-data',
      diagnostics: [...built.diagnostics, { kind: 'typeset', text: 'LaTeX refused the table: ' + compileError(compiled.log) }],
      typeset: { status: 'error', ms: compiled.ms },
    }
  }
  const pages = /Output written on table\.pdf \((\d+) pages?/.exec(compiled.log)
  const pageCount = pages ? Number(pages[1]) : null
  const warnings = [...built.warnings]
  if (pageCount !== null && pageCount > 1) {
    warnings.push({ kind: 'width', text: 'The compiled table is ' + pageCount + ' pages wide; at this column count it will not fit a column. Drop a column, shrink the type, or split the table.' })
  }
  let png = null
  if (raster) png = await rasterise(compiled.pdf)
  return {
    ...built,
    rung: png ? 't4-drawn' : 't3-typeset',
    pdf: compiled.pdf,
    png,
    pages: pageCount,
    warnings: warnings.slice(0, 8),
    typeset: { status: 'ok', ms: compiled.ms },
  }
}

/**
 * Rasterise page 1 of a PDF through `pdftoppm`.
 *
 * @returns a PNG buffer, or null when no rasteriser is installed.
 */
export async function rasterise(pdf, { dpi = 200 } = {}) {
  if (!pdf) return null
  const { spawn } = await import('node:child_process')
  const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-tables-png-'))
  try {
    const file = path.join(dir, 'table.pdf')
    await writeFile(file, pdf)
    const ok = await new Promise((resolve) => {
      const child = spawn('pdftoppm', ['-png', '-r', String(dpi), '-f', '1', '-l', '1', '-singlefile', file, path.join(dir, 'table')], {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore'],
      })
      child.on('error', () => resolve(false))
      child.on('close', (code) => resolve(code === 0))
    })
    if (!ok) return null
    return await readFile(path.join(dir, 'table.png'))
  } catch (error) {
    return null
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

