/**
 * dsh-tables — the DOCX emitter.
 *
 * A Word table is a grid of `w:tc` cells whose `w:gridSpan` and `w:vMerge` say
 * what the LaTeX `\multicolumn` / `\multirow` say. This module writes that grid
 * by hand into a minimal OPC package (three parts: content types, the package
 * relationships and `word/document.xml`), with the same rules the LaTeX emitter
 * follows: horizontal rules only, no vertical lines, a tinted band per row group,
 * bold winners, and a caption above the table.
 *
 * What it deliberately does not do: carry `$…$` maths. Word has no LaTeX maths
 * without OMML, so a maths cell is written as its plain text and the result says
 * the table degraded - a silently wrong formula is worse than an honest one.
 */
import { packZip } from './zip.js'

const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const PAGE_WIDTH = 9360

const TONES = {
  meta: 'EAF6EF',
  link: 'EAF1FB',
  soft: 'F1F3F6',
  none: null,
}

/** XML-escape one text node. */
function xml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** What a maths cell looks like in a document with no maths: its text. */
export function docxText(value) {
  return String(value ?? '').replace(/\$/g, '')
}

/** One run with the properties this table needs. */
function run(text, { bold = false, size = 7, mono = false, serif = true } = {}) {
  const font = mono ? 'Consolas' : serif ? 'Times New Roman' : 'Arial'
  return (
    '<w:r><w:rPr>' +
    (bold ? '<w:b/>' : '') +
    '<w:sz w:val="' + Math.round(size * 2) + '"/>' +
    '<w:rFonts w:ascii="' + font + '" w:hAnsi="' + font + '"/>' +
    '</w:rPr><w:t xml:space="preserve">' + xml(docxText(text)) + '</w:t></w:r>'
  )
}

/** One cell, with its span, merge, shading and alignment. */
function cell(entry, spec, { width, fill = null, merge = null, span = 1, bold = false, align = 'left', size = 7, mono = false } = {}) {
  const properties = []
  if (span > 1) properties.push('<w:gridSpan w:val="' + span + '"/>')
  if (merge === 'restart') properties.push('<w:vMerge w:val="restart"/>')
  if (merge === 'continue') properties.push('<w:vMerge/>')
  if (fill) properties.push('<w:shd w:val="clear" w:color="auto" w:fill="' + fill + '"/>')
  if (merge) properties.push('<w:vAlign w:val="center"/>')
  if (width) properties.push('<w:tcW w:w="' + width + '" w:type="dxa"/>')
  const paragraph =
    '<w:p><w:pPr><w:jc w:val="' + (align === 'right' ? 'right' : align === 'center' ? 'center' : 'left') + '"/><w:spacing w:before="0" w:after="0"/></w:pPr>' +
    (entry ? run(entry, { bold, size, mono }) : '') +
    '</w:p>'
  return '<w:tc><w:tcPr>' + properties.join('') + '</w:tcPr>' + paragraph + '</w:tc>'
}

/**
 * Every grid position of one row, and what occupies it.
 *
 * A `skip` in the resolved grid is one of two things, and Word needs to know
 * which: covered by the `gridSpan` of a cell to its left (emit nothing), or the
 * continuation of a `vMerge` started above (emit an empty merged cell).
 */
function slotsFor(spec, grid, rowIndex) {
  const slots = new Array(spec.columns.length).fill(null)
  const cells = grid.rows[rowIndex].cells
  let cursor = 0
  for (let index = 0; index < cells.length; index += 1) {
    const entry = cells[index]
    if (entry.skip) {
      slots[cursor] = { kind: 'covered' }
      cursor += 1
      continue
    }
    slots[cursor] = { kind: 'cell', entry }
    for (let offset = 1; offset < entry.span; offset += 1) slots[cursor + offset] = { kind: 'covered' }
    cursor += entry.span
  }
  for (let columnIndex = 0; columnIndex < slots.length; columnIndex += 1) {
    if (slots[columnIndex] === null) slots[columnIndex] = { kind: 'covered' }
    const key = spec.columns[columnIndex].key
    for (let earlier = rowIndex - 1; earlier >= 0; earlier -= 1) {
      const height = spec.rows[earlier].rowSpan && spec.rows[earlier].rowSpan[key]
      if (height !== undefined) {
        if (earlier + Math.round(height) > rowIndex) slots[columnIndex] = { kind: 'merge' }
        break
      }
    }
  }
  return slots
}

/** The column widths, in twips, from the spec's weights (a label column is wider by default). */
export function columnWidths(spec) {
  const weights = spec.columns.map((column, index) => column.width || (index === 0 ? 1.6 : 1))
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const widths = weights.map((weight) => Math.max(600, Math.round((PAGE_WIDTH * weight) / total)))
  // The rounding leaves a few twips over; the last column absorbs them so the
  // grid matches the page exactly.
  const drift = PAGE_WIDTH - widths.reduce((sum, width) => sum + width, 0)
  widths[widths.length - 1] += drift
  return widths
}

/** The table body: header rows, group bands, data rows. */
function tableXml(spec, grid) {
  const widths = columnWidths(spec)
  const size = spec.table.size
  const mono = (column) => column.mono === true
  const lines = []
  lines.push('<w:tbl>')
  lines.push(
    '<w:tblPr><w:tblW w:w="' + PAGE_WIDTH + '" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblBorders>' +
      '<w:top w:val="single" w:sz="12" w:space="0" w:color="000000"/>' +
      '<w:bottom w:val="single" w:sz="12" w:space="0" w:color="000000"/>' +
      '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="808080"/>' +
      '<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>' +
      '<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>' +
      '<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>' +
      '</w:tblBorders><w:tblCellMar><w:left w:w="72" w:type="dxa"/><w:right w:w="72" w:type="dxa"/></w:tblCellMar></w:tblPr>',
  )
  lines.push('<w:tblGrid>' + widths.map((width) => '<w:gridCol w:w="' + width + '"/>').join('') + '</w:tblGrid>')

  if (!spec.header.multiRow) {
    const cells = spec.columns.map((column, index) => cell(column.title, spec, { width: widths[index], bold: true, align: column.align, size }))
    lines.push('<w:tr><w:trPr><w:tblHeader/></w:trPr>' + cells.join('') + '</w:tr>')
  } else {
    const first = []
    let index = 0
    for (const run of spec.header.runs) {
      if (run.title === null) {
        first.push(cell(spec.columns[index].title, spec, { width: widths[index], bold: true, merge: 'restart', align: spec.columns[index].align, size }))
        index += 1
        continue
      }
      const span = run.columns.length
      first.push(cell(run.title, spec, { width: widths[index], bold: true, span, align: 'center', size }))
      index += span
    }
    lines.push('<w:tr><w:trPr><w:tblHeader/></w:trPr>' + first.join('') + '</w:tr>')
    const second = spec.columns.map((column, columnIndex) =>
      column.group === null
        ? cell(null, spec, { width: widths[columnIndex], merge: 'continue', size })
        : cell(column.title, spec, { width: widths[columnIndex], bold: true, align: column.align, size }),
    )
    lines.push('<w:tr><w:trPr><w:tblHeader/></w:trPr>' + second.join('') + '</w:tr>')
  }

  let previousGroup = null
  spec.rows.forEach((row, rowIndex) => {
    const group = row.group === null ? null : spec.groups[row.group]
    if (group && group.title.length > 0 && row.group !== previousGroup) {
      const fill = TONES[group.tone] ?? TONES.soft
      lines.push(
        '<w:tr>' +
          cell('▼ ' + group.title, spec, { width: PAGE_WIDTH, span: spec.columns.length, bold: true, fill, size }) +
          '</w:tr>',
      )
      previousGroup = row.group
    }
    const fill = row.emphasis === 'total' ? 'F2F4F7' : group && group.band ? (TONES[group.tone] ?? TONES.soft) : null
    const cells = []
    for (const [columnIndex, slot] of slotsFor(spec, grid, rowIndex).entries()) {
      if (slot.kind === 'covered') continue
      if (slot.kind === 'merge') {
        cells.push(cell(null, spec, { width: widths[columnIndex], merge: 'continue', size }))
        continue
      }
      const entry = slot.entry
      cells.push(
        cell(entry.text, spec, {
          width: widths[columnIndex],
          span: entry.span,
          merge: entry.rowSpan > 1 ? 'restart' : null,
          bold: entry.bold || row.emphasis === 'total',
          fill,
          align: entry.align,
          size,
          mono: mono(entry.column),
        }),
      )
    }
    lines.push('<w:tr>' + cells.join('') + '</w:tr>')
  })
  lines.push('</w:tbl>')
  return lines.join('')
}

/** The document part: caption, table, notes. */
function documentXml(spec, grid) {
  const body = []
  if (spec.table.caption) {
    body.push(
      '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="120"/></w:pPr>' +
        run(spec.table.caption, { bold: true, size: Math.max(8, spec.table.size + 1) }) +
        '</w:p>',
    )
  }
  body.push(tableXml(spec, grid))
  if (spec.table.notes.length > 0) {
    body.push(
      '<w:p><w:pPr><w:spacing w:before="120" w:after="0"/></w:pPr>' +
        run(spec.table.notes.join(' '), { size: Math.max(6, spec.table.size - 1) }) +
        '</w:p>',
    )
  }
  body.push('<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>')
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="' + NS_W + '"><w:body>' + body.join('') + '</w:body></w:document>'
  )
}

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>'

const RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>'

/**
 * Build a `.docx` holding exactly this table.
 *
 * @returns `{ bytes, degraded }` - `degraded` is the list of things Word cannot
 *   carry (maths), so the caller can say so instead of implying a faithful copy.
 */
export function emitDocx(spec, grid) {
  const degraded = []
  const hasMath = spec.rows.some((row) => Object.values(row.cells).some((value) => typeof value === 'string' && value.includes('$')))
  if (hasMath) degraded.push('maths in cells is written as plain text (Word has no LaTeX maths without OMML)')
  const files = new Map([
    ['[Content_Types].xml', CONTENT_TYPES],
    ['_rels/.rels', RELS],
    ['word/document.xml', documentXml(spec, grid)],
  ])
  return { bytes: packZip(files), degraded }
}



