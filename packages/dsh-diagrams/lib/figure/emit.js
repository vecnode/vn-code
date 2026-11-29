/**
 * dsh-diagrams — the figure SVG emitter.
 *
 * The layout tree goes in; one self-contained SVG document comes out. Text stays
 * TEXT (selectable, searchable, editable in Illustrator or Inkscape) rather than
 * outlines, which is what a paper needs: a reviewer can copy a label out of the
 * PDF, and the file stays small.
 *
 * Every colour is resolved from the palette at emit time, so a spec never names a
 * hex value and the same figure can be re-emitted for paper, page or screen.
 */

/** XML-escape one text node. */
export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Round to two decimals: SVG needs no more, and it keeps the bytes stable. */
function n(value) {
  return Math.round(value * 100) / 100
}

/** One line's `<text>` element, with a `<tspan>` per run. */
function textElement({ x, y, line, size, palette, anchor = null }) {
  if (!line || line.runs.length === 0) return ''
  const parts = line.runs.map((run) => {
    const tone = palette.tone(run.tone)
    const families = []
    if (run.mono) families.push('font-family="' + palette.mono + '"')
    else families.push('font-family="' + palette.font + '"')
    if (run.bold) families.push('font-weight="bold"')
    return '<tspan fill="' + tone.text + '" ' + families.join(' ') + '>' + escapeXml(run.text) + '</tspan>'
  })
  return (
    '<text xml:space="preserve" x="' +
    n(x) +
    '" y="' +
    n(y) +
    '" font-size="' +
    n(size) +
    '"' +
    (anchor ? ' text-anchor="' + anchor + '"' : '') +
    '>' +
    parts.join('') +
    '</text>'
  )
}

/** Where one line starts, given the block's alignment. */
function lineX(node, line, align) {
  if (align === 'center') return node.x + (node.w - line.width) / 2
  if (align === 'right') return node.x + node.w - line.width
  return node.x
}

/** Every line of a text-like node. */
function emitLines(node, palette, { align = 'left', x = null, size, lineTop = null } = {}) {
  const lines = node.lines ?? []
  const style = node.textStyle ?? {}
  const font = size ?? style.size ?? 7
  const out = []
  let cursor = lineTop === null ? node.y : lineTop
  for (const line of lines) {
    out.push(textElement({ x: x === null ? lineX(node, line, align) : x, y: cursor + font * 0.98, line, size: font, palette }))
    cursor += font * 1.32
  }
  return out.join('')
}

/** The frame of a panel, node, code pane or badge. */
function frame(node, { fill, stroke, dash, radius = 0, width = 0.5 }) {
  return (
    '<rect x="' +
    n(node.x) +
    '" y="' +
    n(node.y) +
    '" width="' +
    n(node.w) +
    '" height="' +
    n(node.h) +
    '"' +
    (radius > 0 ? ' rx="' + n(radius) + '"' : '') +
    ' fill="' +
    (fill ?? 'none') +
    '" stroke="' +
    (stroke ?? 'none') +
    '" stroke-width="' +
    n(width) +
    '"' +
    (dash ? ' stroke-dasharray="2.6 1.8"' : '') +
    '/>'
  )
}

/** Draw one built node and its children. */
export function emitNode(node, palette) {
  const out = []
  const type = node.type
  if (type === 'text') {
    out.push(emitLines(node, palette, { align: node.textStyle?.align ?? 'left' }))
  } else if (type === 'list') {
    const { size, markerWidth } = node.list
    for (const child of node.children) {
      out.push(
        textElement({
          x: node.x,
          y: child.y + size * 0.98,
          line: { runs: [{ text: child.marker, tone: 'muted', mono: false, bold: false }], width: markerWidth },
          size,
          palette,
        }),
      )
      out.push(emitLines({ ...child, lines: child.lines }, palette, { align: 'left', x: node.x + markerWidth, size, lineTop: child.y }))
    }
  } else if (type === 'code') {
    const { size, pad, tone, dash, frame: framed, fill } = node.code
    if (framed) {
      out.push(
        frame(node, {
          fill: fill ?? (tone === 'soft' ? palette.tone('soft').fill : palette.tone(tone).fill),
          stroke: palette.tone(tone).stroke,
          dash,
          radius: node.code.radius,
        }),
      )
    }
    let cursor = node.y + pad
    for (const line of node.lines) {
      out.push(textElement({ x: node.x + pad, y: cursor + size * 0.98, line, size, palette }))
      cursor += size * 1.32
    }
  } else if (type === 'panel') {
    const panel = node.panel
    const tone = palette.tone(panel.tone)
    const fill = panel.fill === 'paper' ? palette.paper : panel.fill
    out.push(frame(node, { fill: fill ?? 'none', stroke: tone.stroke, dash: panel.dash, radius: panel.radius }))
    if (panel.title && panel.titleLines.length > 0) {
      let cursor = node.y + node.measured.pad
      for (const line of panel.titleLines) {
        const x = panel.titleAlign === 'center' ? node.x + (node.w - line.width) / 2 : node.x + node.measured.pad
        out.push(textElement({ x, y: cursor + panel.titleSize * 0.98, line, size: panel.titleSize, palette }))
        cursor += panel.titleSize * 1.32
      }
    }
  } else if (type === 'node') {
    const tone = palette.tone(node.node.tone)
    const radius = node.shape === 'round' || node.shape === 'pill' ? node.h / 2 : node.node.radius
    out.push(
      frame(node, {
        fill: tone.fill,
        stroke: tone.stroke,
        dash: node.node.dash,
        radius,
        width: node.node.tone === 'ink' ? 0.8 : 0.6,
      }),
    )
    let cursor = node.y + node.node.pad
    for (const line of node.titleLines ?? []) {
      out.push(textElement({ x: node.x + (node.w - line.width) / 2, y: cursor + node.node.size * 0.98, line, size: node.node.size, palette }))
      cursor += node.node.size * 1.32
    }
    cursor += node.subLines.length > 0 ? 1 : 0
    for (const line of node.subLines) {
      out.push(textElement({ x: node.x + (node.w - line.width) / 2, y: cursor + node.node.subSize * 0.98, line, size: node.node.subSize, palette }))
      cursor += node.node.subSize * 1.32
    }
  } else if (type === 'badge') {
    const badge = node.badge
    const tone = palette.tone(badge.tone)
    out.push(
      '<rect x="' +
        n(badge.x) +
        '" y="' +
        n(node.y) +
        '" width="' +
        n(badge.w) +
        '" height="' +
        n(node.h) +
        '" rx="' +
        n(node.h / 2) +
        '" fill="' +
        (badge.fill ?? tone.fill) +
        '" stroke="' +
        tone.stroke +
        '" stroke-width="0.5"/>',
    )
    if (badge.line) {
      out.push(
        textElement({
          x: badge.x + badge.w / 2,
          y: node.y + node.h / 2 + badge.size * 0.35,
          line: badge.line,
          size: badge.size,
          palette,
          anchor: 'middle',
        }),
      )
    }
  } else if (type === 'legend') {
    const { items, size, gap } = node.legend
    let cursorX = node.x
    let cursorY = node.y
    for (const item of items) {
      if (cursorX > node.x && cursorX + item.width > node.x + node.w) {
        cursorX = node.x
        cursorY += size * 1.32
      }
      out.push(
        '<rect x="' +
          n(cursorX) +
          '" y="' +
          n(cursorY + size * 0.28) +
          '" width="8" height="3.2" rx="0.6" fill="' +
          palette.tone(item.tone).bar +
          '"/>',
      )
      out.push(
        textElement({
          x: cursorX + 11,
          y: cursorY + size * 0.98,
          line: { runs: [{ text: item.label, tone: 'muted', bold: false, mono: false }], width: 0 },
          size,
          palette,
        }),
      )
      cursorX += item.width + gap
    }
  } else if (type === 'strip') {
    const strip = node.strip
    const barTop = node.y + strip.labelHeight
    for (const segment of node.segments ?? []) {
      const tone = palette.tone(segment.tone)
      const y = barTop
      const h = strip.bar
      out.push(
        '<rect x="' +
          n(segment.x) +
          '" y="' +
          n(y) +
          '" width="' +
          n(Math.max(0.6, segment.w)) +
          '" height="' +
          n(h) +
          '" fill="' +
          tone.bar +
          '"/>',
      )
      if (strip.labels && segment.label) {
        const line = { runs: [{ text: segment.label, tone: 'ink', bold: false, mono: false }], width: 0 }
        const width = lineWidthOf(segment.label, strip.labelSize)
        out.push(
          textElement({
            x: segment.x + segment.w / 2,
            y: node.y + strip.labelSize * 0.98,
            line: { ...line, width },
            size: strip.labelSize,
            palette,
            anchor: 'middle',
          }),
        )
        out.push(
          '<line x1="' +
            n(segment.x + segment.w / 2) +
            '" y1="' +
            n(node.y + strip.labelSize * 1.1) +
            '" x2="' +
            n(segment.x + segment.w / 2) +
            '" y2="' +
            n(barTop - 0.6) +
            '" stroke="' +
            palette.ink +
            '" stroke-width="0.4"/>',
        )
      }
    }
    if (strip.tail && node.tailBox) {
      const text = strip.tail.text
      const box = node.tailBox
      out.push(
        '<rect x="' +
          n(box.x) +
          '" y="' +
          n(box.y) +
          '" width="' +
          n(box.w) +
          '" height="' +
          n(box.h) +
          '" fill="' +
          palette.paper +
          '" stroke="' +
          palette.ink +
          '" stroke-width="0.4"/>',
      )
      out.push(
        textElement({
          x: box.x + box.w / 2,
          y: box.y + box.h / 2 + 2,
          line: { runs: [{ text, tone: 'ink', bold: false, mono: true }], width: box.w },
          size: 5.6,
          palette,
          anchor: 'middle',
        }),
      )
    }
  } else if (type === 'matrix') {
    const matrix = node.matrix
    for (let row = 0; row < matrix.rows; row += 1) {
      for (let col = 0; col < matrix.cols; col += 1) {
        const cell = findCell(matrix.cells, row, col)
        const tone = palette.tone(cell?.tone ?? null)
        const x = matrix.x + col * (matrix.cell + matrix.gap)
        const y = matrix.y + row * (matrix.cell + matrix.gap)
        out.push(
          '<rect x="' +
            n(x) +
            '" y="' +
            n(y) +
            '" width="' +
            n(matrix.cell) +
            '" height="' +
            n(matrix.cell) +
            '" rx="' +
            n(matrix.radius) +
            '" fill="' +
            (cell ? tone.fill : palette.paper) +
            '" stroke="' +
            (cell ? tone.stroke : palette.rule) +
            '" stroke-width="0.4"/>',
        )
      }
    }
    matrix.colLabels.forEach((label, index) => {
      out.push(
        textElement({
          x: matrix.x + index * (matrix.cell + matrix.gap) + matrix.cell / 2,
          y: node.y + matrix.labelSize * 0.98,
          line: { runs: [{ text: label, tone: 'muted', bold: false, mono: false }], width: 0 },
          size: matrix.labelSize,
          palette,
          anchor: 'middle',
        }),
      )
    })
    matrix.rowLabels.forEach((label, index) => {
      const y = matrix.y + index * (matrix.cell + matrix.gap) + matrix.cell / 2 + matrix.labelSize * 0.35
      if (matrix.rotateRowLabels) {
        out.push(
          '<text xml:space="preserve" x="0" y="0" font-size="' +
            n(matrix.labelSize) +
            '" fill="' +
            palette.muted +
            '" text-anchor="middle" transform="translate(' +
            n(matrix.x - 2.5) +
            ' ' +
            n(y) +
            ') rotate(-90)">' +
            escapeXml(label) +
            '</text>',
        )
      } else {
        out.push(
          textElement({
            x: matrix.x - 2.5,
            y,
            line: { runs: [{ text: label, tone: 'muted', bold: false, mono: false }], width: 0 },
            size: matrix.labelSize,
            palette,
            anchor: 'end',
          }),
        )
      }
    })
  } else if (type === 'rule') {
    out.push(
      '<line x1="' + n(node.x) + '" y1="' + n(node.y) + '" x2="' + n(node.x + node.w) + '" y2="' + n(node.y) + '" stroke="' + palette.rule + '" stroke-width="0.4"/>',
    )
  }

  for (const child of node.children ?? []) out.push(emitNode(child, palette))
  return out.join('')
}

/** One grid cell by row/column. */
function findCell(cells, row, col) {
  for (const cell of cells) {
    if (Number(cell.r) === row && Number(cell.c) === col) return cell
  }
  return null
}

/** The width of a plain string at a size, for labels the emitter places itself. */
function lineWidthOf(text, size, mono = false) {
  let total = 0
  for (const character of String(text)) total += characterWidth(character, size, mono)
  return total
}

/** One glyph's advance, read from the same table the layout uses. */
function characterWidth(character, size, mono) {
  if (mono) return size * 0.6
  const code = character.charCodeAt(0)
  if (code === 32) return size * 0.278
  if (code >= 48 && code <= 57) return size * 0.556
  if (code >= 65 && code <= 90) return size * 0.667
  if (code >= 97 && code <= 122) return size * 0.556
  return size * 0.5
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/** A point offset outward from an anchor along its side's normal. */
function offset(point, side, distance) {
  if (side === 'top') return { x: point.x, y: point.y - distance }
  if (side === 'bottom') return { x: point.x, y: point.y + distance }
  if (side === 'left') return { x: point.x - distance, y: point.y }
  if (side === 'right') return { x: point.x + distance, y: point.y }
  return point
}

/** Route an elbow: out of the source, across, and into the target along its normal. */
export function elbowPoints(source, target, distance = 5) {
  const p0 = source.point
  const p3 = target.point
  if (source.side === 'center' || target.side === 'center') return [p0, p3]
  const vertical = source.side === 'top' || source.side === 'bottom'
  // The clearance is half the room between the two anchor lines, capped by what
  // the caller asked for. Without this a 5pt elbow in an 8pt gutter overshoots
  // its own target and draws a hook.
  const span = vertical ? Math.abs(p3.y - p0.y) : Math.abs(p3.x - p0.x)
  const clear = Math.max(1.2, Math.min(distance, span / 2))
  const p1 = offset(p0, source.side, clear)
  const p2 = offset(p3, target.side, clear)
  const corner = vertical ? { x: p2.x, y: p1.y } : { x: p1.x, y: p2.y }
  const points = [p0, p1]
  if (Math.abs(corner.x - p1.x) > 0.2 || Math.abs(corner.y - p1.y) > 0.2) points.push(corner)
  if (Math.abs(p2.x - corner.x) > 0.2 || Math.abs(p2.y - corner.y) > 0.2) points.push(p2)
  points.push(p3)
  return dedupe(points)
}

/** Remove consecutive duplicate points. */
function dedupe(points) {
  const out = []
  for (const point of points) {
    const last = out[out.length - 1]
    if (!last || Math.abs(last.x - point.x) > 0.05 || Math.abs(last.y - point.y) > 0.05) out.push(point)
  }
  return out
}

/** A polyline with rounded corners. */
function roundedPath(points, radius = 2.4) {
  if (points.length < 2) return ''
  let d = 'M ' + n(points[0].x) + ' ' + n(points[0].y)
  for (let index = 1; index < points.length - 1; index += 1) {
    const previous = points[index - 1]
    const current = points[index]
    const next = points[index + 1]
    const inLength = Math.hypot(current.x - previous.x, current.y - previous.y)
    const outLength = Math.hypot(next.x - current.x, next.y - current.y)
    const cut = Math.min(radius, inLength / 2, outLength / 2)
    if (cut < 0.2) {
      d += ' L ' + n(current.x) + ' ' + n(current.y)
      continue
    }
    const enter = { x: current.x + ((previous.x - current.x) / inLength) * cut, y: current.y + ((previous.y - current.y) / inLength) * cut }
    const leave = { x: current.x + ((next.x - current.x) / outLength) * cut, y: current.y + ((next.y - current.y) / outLength) * cut }
    d += ' L ' + n(enter.x) + ' ' + n(enter.y) + ' Q ' + n(current.x) + ' ' + n(current.y) + ' ' + n(leave.x) + ' ' + n(leave.y)
  }
  const last = points[points.length - 1]
  d += ' L ' + n(last.x) + ' ' + n(last.y)
  return d
}

/** A small solid arrowhead at the end of a segment. */
function arrowHead(from, to, color) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  const length = 3.4
  const width = 2.2
  const tip = to
  const left = { x: tip.x - Math.cos(angle) * length + Math.cos(angle + Math.PI / 2) * width * 0.5, y: tip.y - Math.sin(angle) * length + Math.sin(angle + Math.PI / 2) * width * 0.5 }
  const right = { x: tip.x - Math.cos(angle) * length - Math.cos(angle + Math.PI / 2) * width * 0.5, y: tip.y - Math.sin(angle) * length - Math.sin(angle + Math.PI / 2) * width * 0.5 }
  return '<path d="M ' + n(tip.x) + ' ' + n(tip.y) + ' L ' + n(left.x) + ' ' + n(left.y) + ' L ' + n(right.x) + ' ' + n(right.y) + ' Z" fill="' + color + '"/>'
}

/** Draw one connector. */
export function emitLink(link, palette, anchors) {
  const tone = palette.tone(link.tone ?? 'muted')
  const dash = link.dash === true ? ' stroke-dasharray="2.4 1.8"' : ''
  if (link.kind === 'brace') {
    const first = anchors.get(String(link.from))
    const second = anchors.get(String(link.to))
    if (!first || !second) return ''
    const x0 = first.left.x
    const x1 = second.right.x
    const y = Math.max(first.bottom.y, second.bottom.y) + 2.5
    const middle = (x0 + x1) / 2
    const d =
      'M ' + n(x0) + ' ' + n(y - 2.5) + ' L ' + n(x0) + ' ' + n(y) + ' L ' + n(middle - 1.5) + ' ' + n(y) +
      ' L ' + n(middle) + ' ' + n(y + 2.5) + ' L ' + n(middle + 1.5) + ' ' + n(y) + ' L ' + n(x1) + ' ' + n(y) +
      ' L ' + n(x1) + ' ' + n(y - 2.5)
    const label = link.label
      ? '<text x="' + n(middle) + '" y="' + n(y + 10) + '" font-size="6" fill="' + palette.muted + '" text-anchor="middle">' + escapeXml(link.label) + '</text>'
      : ''
    return '<path d="' + d + '" fill="none" stroke="' + tone.stroke + '" stroke-width="0.5"/>' + label
  }
  const source = resolve(anchors, link.from, 'bottom')
  const target = resolve(anchors, link.to, 'top')
  if (!source || !target) return ''
  const points = link.route === 'straight' ? [source.point, target.point] : elbowPoints(source, target, link.out ?? 5)
  const path = '<path d="' + roundedPath(points) + '" fill="none" stroke="' + tone.stroke + '" stroke-width="0.5"' + dash + '/>'
  const dot = link.dot ? '<circle cx="' + n(source.point.x) + '" cy="' + n(source.point.y) + '" r="1.3" fill="' + tone.stroke + '"/>' : ''
  const head =
    link.head === false
      ? ''
      : arrowHead(points[points.length - 2], points[points.length - 1], tone.stroke)
  const label =
    link.label && points.length > 1
      ? labelAt(link.label, points, palette)
      : ''
  return path + dot + head + label
}

/** A label on the longest segment, with a paper mask so the line never shows through. */
function labelAt(text, points, palette) {
  let best = null
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (!best || length > best.length) best = { a, b, length }
  }
  if (!best) return ''
  const mid = { x: (best.a.x + best.b.x) / 2, y: (best.a.y + best.b.y) / 2 }
  const width = lineWidthOf(text, 5.8) + 4
  return (
    '<rect x="' + n(mid.x - width / 2) + '" y="' + n(mid.y - 8) + '" width="' + n(width) + '" height="7.5" fill="' + palette.paper + '"/>' +
    '<text x="' + n(mid.x) + '" y="' + n(mid.y - 2.4) + '" font-size="5.8" fill="' + palette.muted + '" text-anchor="middle">' + escapeXml(text) + '</text>'
  )
}

/** Resolve a reference, preferring an explicit side and falling back to the nearest. */
function resolve(anchors, reference, fallback) {
  const text = String(reference ?? '')
  if (anchors.has(text)) {
    const found = anchors.get(text)
    return { point: found.center, side: 'center', box: found }
  }
  const parts = text.split('.')
  if (parts.length === 1) return null
  const side = parts[parts.length - 1]
  const id = parts.slice(0, -1).join('.')
  const found = anchors.get(id)
  if (!found) return null
  return { point: found[side] ?? found[fallback], side: found[side] ? side : fallback, box: found }
}
