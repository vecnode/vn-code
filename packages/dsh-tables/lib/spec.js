/**
 * dsh-tables — the table spec: parse, validate, resolve.
 *
 * A table in a paper is a GRID with a claim: grouped columns, a banded section,
 * one bold winner per column, a footnote that says what the bold means. The spec
 * says those things once; every emitter (LaTeX, Markdown, DOCX, CSV) is derived
 * from the same resolved grid, so the four outputs cannot disagree about a number
 * or about which cell is the best.
 *
 * The two things this module owns and no emitter may re-decide:
 *
 *   - **the header spans** are DERIVED from `column.group`, never written by hand,
 *     because a hand-written `\multicolumn{6}` is the classic way a table silently
 *     loses a column when someone adds one;
 *   - **the emphasis** is computed per (column × row group), which is what the
 *     papers actually do: a 2B family and an 8B family are not compared to each
 *     other, so each block gets its own winner.
 */

/** A number, or the fallback. */
function num(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** One problem, shaped like every diagnostic in this pack. */
function problem(kind, text) {
  return { kind, text }
}

/** Cell keys are ASCII so a column can be named in a CSV header and a LaTeX comment alike. */
const KEY = /^[a-z][a-z0-9_-]{0,31}$/

/** The styles a spec may ask for. */
export const STYLES = ['booktabs', 'grid']

/** The tone names a row group may carry, resolved by every emitter to a fill. */
export const GROUP_TONES = ['meta', 'link', 'soft', 'none']

/** Digits a numeric column may claim. */
const MAX_DIGITS = 6

/**
 * Parse and normalise one table spec.
 *
 * @param source - the JSON text.
 * @returns `{ spec, problems }`; a non-empty `problems` means nothing is built.
 */
export function parseTable(source) {
  const text = String(source ?? '').trim()
  if (text.length === 0) return { spec: null, problems: [problem('source', 'The table spec is empty. A spec is a JSON object with `columns` and `rows`.')] }
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return { spec: null, problems: [problem('json', 'The spec is not valid JSON: ' + String(error.message) + '.')] }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { spec: null, problems: [problem('json', 'The spec must be a JSON object.')] }
  const problems = []
  const meta = raw.table && typeof raw.table === 'object' ? raw.table : {}

  const columnsRaw = Array.isArray(raw.columns) ? raw.columns : null
  if (!columnsRaw || columnsRaw.length === 0) problems.push(problem('columns', 'The spec needs a non-empty `columns` array; each column is one field of every row.'))
  const columns = []
  const seen = new Set()
  for (const [index, column] of (columnsRaw ?? []).entries()) {
    if (!column || typeof column !== 'object') {
      problems.push(problem('columns', 'columns[' + index + '] is not an object.'))
      continue
    }
    const key = String(column.key ?? '')
    if (!KEY.test(key)) problems.push(problem('columns', 'columns[' + index + '].key "' + key + '" must match /^[a-z][a-z0-9_-]*$/.') )
    if (seen.has(key)) problems.push(problem('columns', 'columns[' + index + '].key "' + key + '" is used twice.'))
    seen.add(key)
    const align = column.align ?? 'left'
    if (!['left', 'center', 'right'].includes(align)) problems.push(problem('columns', 'columns[' + index + '].align "' + align + '" is not left, center or right.'))
    if (column.best !== undefined && !['max', 'min'].includes(column.best)) problems.push(problem('columns', 'columns[' + index + '].best must be "max" or "min".'))
    columns.push({
      key,
      title: String(column.title ?? key),
      group: column.group === undefined || column.group === null ? null : String(column.group),
      align,
      best: column.best ?? null,
      digits: Math.max(0, Math.min(MAX_DIGITS, Math.round(num(column.digits, 0)))),
      width: num(column.width, 0),
      wrap: num(column.wrap, 0),
      mono: column.mono === true,
    })
  }

  const groupsRaw = Array.isArray(raw.groups) ? raw.groups : []
  const groups = groupsRaw.map((group, index) => {
    const value = typeof group === 'string' ? { title: group } : group ?? {}
    const tone = String(value.tone ?? 'soft')
    if (!GROUP_TONES.includes(tone)) problems.push(problem('groups', 'groups[' + index + '].tone "' + tone + '" is not one of: ' + GROUP_TONES.join(', ') + '.'))
    return { title: String(value.title ?? ''), tone, band: value.band === true }
  })
  if (groups.length === 0) {
    // Rows may still name a group when the spec wants bands without a heading.
    const used = new Set((Array.isArray(raw.rows) ? raw.rows : []).map((row) => row && row.group).filter((value) => value !== undefined))
    for (const index of used) groups.push({ title: '', tone: 'soft', band: true })
  }
  for (const [index, group] of groups.entries()) if (group.title.length === 0) groups[index] = { ...group, title: '' }

  // The header: a column that names a group joins the run of columns naming the
  // same group. A run may appear only once, or the header cannot be drawn.
  const runs = []
  let current = null
  for (const column of columns) {
    if (column.group === null) {
      runs.push({ title: null, columns: [column.key] })
      continue
    }
    if (current && current.title === column.group) current.columns.push(column.key)
    else {
      current = { title: column.group, columns: [column.key] }
      runs.push(current)
    }
  }
  const titles = runs.filter((run) => run.title !== null).map((run) => run.title)
  for (const title of new Set(titles)) {
    if (titles.filter((value) => value === title).length > 1) problems.push(problem('columns', 'the header group "' + title + '" is split into two runs; a group must cover one contiguous block of columns.'))
  }
  // A grouped column before an ungrouped one would need a ragged header that no
  // renderer handles the same way, so it is refused rather than approximated.
  let sawGroup = false
  for (const run of runs) {
    if (run.title !== null) sawGroup = true
    else if (sawGroup) {
      problems.push(problem('columns', 'column "' + run.columns[0] + '" has no group but follows a grouped column; move the ungrouped columns to the left, or give them a group.'))
      break
    }
  }

  const rowsRaw = Array.isArray(raw.rows) ? raw.rows : null
  if (!rowsRaw || rowsRaw.length === 0) problems.push(problem('rows', 'The spec needs a non-empty `rows` array.'))
  const rows = []
  for (const [index, row] of (rowsRaw ?? []).entries()) {
    if (!row || typeof row !== 'object') {
      problems.push(problem('rows', 'rows[' + index + '] is not an object.'))
      continue
    }
    const cells = row.cells && typeof row.cells === 'object' ? row.cells : {}
    for (const key of Object.keys(cells)) {
      if (!seen.has(key)) problems.push(problem('rows', 'rows[' + index + '].cells names "' + key + '", which is not a column.'))
    }
    const group = row.group === undefined || row.group === null ? null : Math.round(num(row.group, -1))
    if (group !== null && (group < 0 || group >= Math.max(groups.length, 1))) problems.push(problem('rows', 'rows[' + index + '].group "' + String(row.group) + '" names no entry in `groups`.'))
    const span = row.span && typeof row.span === 'object' ? row.span : null
    const rowSpan = row.rowSpan && typeof row.rowSpan === 'object' ? row.rowSpan : null
    rows.push({
      cells,
      group,
      emphasis: row.emphasis === 'total' ? 'total' : 'normal',
      span,
      rowSpan,
    })
  }

  // Spans and row spans are checked against the grid they produce, because a span
  // that runs past the last column is a silent lost column in every renderer.
  for (const [index, row] of rows.entries()) {
    if (row.span) {
      const start = columns.findIndex((column) => column.key === Object.keys(row.span)[0])
      for (const [key, width] of Object.entries(row.span)) {
        const at = columns.findIndex((column) => column.key === key)
        if (at < 0) {
          problems.push(problem('rows', 'rows[' + index + '].span names "' + key + '", which is not a column.'))
          continue
        }
        if (at !== start) problems.push(problem('rows', 'rows[' + index + '].span must start at the first covered column, "' + String(Object.keys(row.span)[0]) + '".'))
        const count = Math.round(num(width, 1))
        if (count < 1 || at + count > columns.length) problems.push(problem('rows', 'rows[' + index + '].span "' + key + '" covers ' + count + ' columns and runs past the table.'))
        for (let offset = 1; offset < count; offset += 1) {
          const covered = columns[at + offset]
          if (covered && row.cells[covered.key] !== undefined) problems.push(problem('rows', 'rows[' + index + '].span covers "' + covered.key + '", but that cell also has a value; a spanned cell is one cell.'))
        }
      }
    }
    if (row.rowSpan) {
      for (const [key, height] of Object.entries(row.rowSpan)) {
        if (!seen.has(key)) problems.push(problem('rows', 'rows[' + index + '].rowSpan names "' + key + '", which is not a column.'))
        const count = Math.round(num(height, 1))
        if (count < 1) problems.push(problem('rows', 'rows[' + index + '].rowSpan "' + key + '" must be at least 1.'))
        for (let offset = 1; offset < count; offset += 1) {
          const next = rows[index + offset]
          if (!next) problems.push(problem('rows', 'rows[' + index + '].rowSpan "' + key + '" runs past the last row.'))
          else if (next.cells[key] !== undefined) problems.push(problem('rows', 'rows[' + (index + offset) + '] also sets "' + key + '", so the row span above it cannot merge.'))
        }
      }
    }
  }

  if (problems.length > 0) return { spec: null, problems }
  const table = {
    id: typeof meta.id === 'string' ? meta.id : null,
    caption: typeof meta.caption === 'string' ? meta.caption : null,
    label: typeof meta.label === 'string' ? meta.label : null,
    style: STYLES.includes(meta.style) ? meta.style : 'booktabs',
    font: String(meta.font ?? 'serif') === 'sans' ? 'sans' : 'serif',
    size: Math.max(5, Math.min(12, num(meta.size, 7))),
    align: meta.align === 'left' ? 'left' : 'center',
    notes: Array.isArray(meta.notes) ? meta.notes.map(String) : [],
    width: num(meta.width, 0),
  }
  return { spec: { table, columns, groups, rows, header: { runs, multiRow: runs.some((run) => run.title !== null) } }, problems: [] }
}

/** One cell's text, as the spec's value and the column's format decide. */
export function cellText(column, value) {
  if (value === null || value === undefined || value === '') return '--'
  if (typeof value === 'number') return value.toFixed(column.digits)
  return String(value)
}

/** Whether a cell is numeric (and so eligible for the best-value mark). */
function isNumeric(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Resolve the spec into the grid every emitter draws.
 *
 * @returns `{ columns, header, groups, rows, marks, columnCount }` where each row
 *   is `{ kind, group, emphasis, cells: [{ text, column, align, bold, span, rowSpan, fill }] }`.
 */
export function resolveTable(spec) {
  const { columns, groups, rows, header } = spec
  const marks = new Set()
  // Best per (column × group): a 2B family and an 8B family are separate races.
  for (const column of columns) {
    if (!column.best) continue
    const buckets = new Map()
    for (const row of rows) {
      const value = row.cells[column.key]
      if (!isNumeric(value)) continue
      const key = row.group === null ? 'all' : String(row.group)
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key).push(value)
    }
    for (const [key, values] of buckets) {
      const winner = column.best === 'max' ? Math.max(...values) : Math.min(...values)
      rows.forEach((row, index) => {
        const rowKey = row.group === null ? 'all' : String(row.group)
        if (rowKey === key && row.cells[column.key] === winner) marks.add(index + ':' + column.key)
      })
    }
  }

  const grid = rows.map((row, index) => {
    const cells = []
    const coveredBySpan = new Set()
    for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
      const column = columns[columnIndex]
      if (coveredBySpan.has(columnIndex)) continue
      if (row.span && row.span[column.key] !== undefined) {
        const count = Math.round(num(row.span[column.key], 1))
        cells.push({
          text: cellText(column, row.cells[column.key]),
          column,
          align: 'center',
          bold: row.emphasis === 'total' || marks.has(index + ':' + column.key),
          span: count,
          rowSpan: 1,
        })
        for (let offset = 1; offset < count; offset += 1) coveredBySpan.add(columnIndex + offset)
        continue
      }
      if (row.rowSpan && row.rowSpan[column.key] !== undefined) {
        cells.push({
          text: cellText(column, row.cells[column.key]),
          column,
          align: column.align,
          bold: row.emphasis === 'total' || marks.has(index + ':' + column.key),
          span: 1,
          rowSpan: Math.round(num(row.rowSpan[column.key], 1)),
        })
        continue
      }
      // A row that continues a row span above it leaves this cell empty.
      const continued = rows.slice(0, index).some((earlier, earlierIndex) => {
        const height = earlier.rowSpan && earlier.rowSpan[column.key]
        return height !== undefined && earlierIndex + Math.round(num(height, 1)) > index
      })
      if (continued) {
        cells.push({ skip: true })
        continue
      }
      cells.push({
        text: cellText(column, row.cells[column.key]),
        column,
        align: column.align,
        bold: row.emphasis === 'total' || marks.has(index + ':' + column.key),
        span: 1,
        rowSpan: 1,
      })
    }
    return { kind: 'row', group: row.group, emphasis: row.emphasis, cells }
  })

  return {
    columns,
    header,
    groups,
    rows: grid,
    marks,
    columnCount: columns.length,
  }
}





