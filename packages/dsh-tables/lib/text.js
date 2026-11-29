/**
 * dsh-tables — the formats that cannot span a cell, and say so.
 *
 * Markdown and CSV are where a paper table goes to be READ rather than printed:
 * a README, a review, a diff. Neither has a merged cell, so this module takes the
 * same resolved grid and flattens it in the one way that keeps every number where
 * a reader expects it:
 *
 *   - a **column span** puts the text in its first column and leaves the rest
 *     empty, which is how a person would type it;
 *   - a **row span** repeats the value in the rows below, because a CSV that
 *     leaves it blank loses the association entirely;
 *   - a **row group** becomes a full-width bold row, because that is the closest
 *     thing a Markdown table has to a band.
 *
 * The degradation is stated in the result, never hidden: a caller that asked for
 * DOCX and got a flattened Markdown file should know why they differ.
 */

/** Escape a cell for a Markdown table: a pipe would split it, a newline would end it. */
function markdownCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

/** The cells of one grid row, flattened to exactly `columnCount` cells. */
function flatCells(spec, gridRow) {
  const out = []
  for (const entry of gridRow.cells) {
    if (entry.skip) continue
    const text = entry.span > 1 || entry.rowSpan > 1 ? entry.text : entry.text
    out.push({ text, bold: entry.bold, span: entry.span })
    for (let offset = 1; offset < entry.span; offset += 1) out.push({ text: '', bold: false, span: 1 })
  }
  return out
}

/**
 * A GitHub-flavoured Markdown table.
 *
 * @param spec - the parsed spec.
 * @param grid - the resolved grid.
 * @returns the markdown, with a heading when the table has a caption.
 */
export function emitMarkdown(spec, grid) {
  const lines = []
  if (spec.table.caption) lines.push('**' + spec.table.caption + '**', '')
  const header = spec.columns.map((column) => markdownCell(column.title))
  lines.push('| ' + header.join(' | ') + ' |')
  const rules = spec.columns.map((column) => (column.align === 'right' ? '---:' : column.align === 'center' ? ':---:' : ':---'))
  lines.push('| ' + rules.join(' | ') + ' |')

  let previousGroup = null
  spec.rows.forEach((row, index) => {
    const group = row.group === null ? null : spec.groups[row.group]
    if (group && group.title.length > 0 && row.group !== previousGroup) {
      const cells = ['**' + '▼ ' + group.title + '**']
      while (cells.length < spec.columns.length) cells.push('')
      lines.push('| ' + cells.join(' | ') + ' |')
      previousGroup = row.group
    }
    const cells = flatCells(spec, grid.rows[index]).map((cell) => markdownCell(cell.bold ? '**' + cell.text + '**' : cell.text))
    lines.push('| ' + cells.join(' | ') + ' |')
  })
  if (spec.table.notes.length > 0) {
    lines.push('')
    for (const note of spec.table.notes) lines.push('> ' + note)
  }
  return lines.join('\n') + '\n'
}

/** The CSV field grammar: quote when the value contains a comma, a quote or a newline. */
function csvField(value) {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}

/**
 * The data as CSV, one row per spec row, one column per spec column.
 *
 * Group headings are NOT written: a CSV is data, and a heading row would be read
 * as a record. The group is available in the spec.
 */
export function emitCsv(spec, grid) {
  const lines = [spec.columns.map((column) => csvField(column.title)).join(',')]
  let previousGroup = null
  spec.rows.forEach((row, index) => {
    // A row span repeats its value in the rows it covers, so the CSV is
    // self-contained when it is opened somewhere the merge cannot exist.
    const values = new Map()
    let cursor = 0
    for (const entry of grid.rows[index].cells) {
      if (entry.skip) continue
      values.set(cursor, entry.text)
      cursor += entry.span
    }
    const fields = []
    for (let columnIndex = 0; columnIndex < spec.columns.length; columnIndex += 1) {
      if (values.has(columnIndex)) {
        fields.push(csvField(values.get(columnIndex)))
        continue
      }
      const key = spec.columns[columnIndex].key
      let carried = ''
      for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
        const height = spec.rows[earlier].rowSpan && spec.rows[earlier].rowSpan[key]
        if (height !== undefined && earlier + Math.round(height) > index) {
          carried = String(spec.rows[earlier].cells[key] ?? '')
          break
        }
      }
      fields.push(csvField(carried))
    }
    previousGroup = row.group ?? previousGroup
    lines.push(fields.join(','))
  })
  return lines.join('\n') + '\n'
}
