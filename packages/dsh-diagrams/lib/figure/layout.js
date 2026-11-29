/**
 * dsh-diagrams — the figure layout engine.
 *
 * One pure function: a normalized spec goes in, an absolutely-positioned tree
 * comes out. Nothing here draws; nothing here touches the disk or the clock. That
 * is what makes a figure reproducible: the same spec produces the same tree, and
 * the same tree produces byte-identical SVG.
 *
 * Two passes, the way a typesetter works:
 *
 *   1. **measure** — how tall is this block at this width? Text is measured from
 *      the Core-14 tables (`./metrics.js`), never from a browser.
 *   2. **build** — place it, recursively, and hand back a node carrying absolute
 *      coordinates, its resolved lines and its anchors.
 *
 * `rows` and `columns` are the whole layout model. A figure that cannot be
 * expressed with them is usually a figure that should be two figures; `stack`
 * exists for the small schematic inside a panel (an inset), which is the one case
 * where absolute placement is the honest answer.
 */
import { baseline, lineHeight, textWidth } from './metrics.js'
import { SPACE, TYPE } from './constants.js'

/** A number, or the fallback. */
function num(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** Parse inline markup into runs: `**bold**`, `` `mono` ``, `{tone:text}`. */
export function parseRuns(input) {
  const text = String(input ?? '')
  const out = []
  let buffer = ''
  let bold = false
  let mono = false
  let tone = null
  const flush = () => {
    if (buffer.length > 0) out.push({ text: buffer, bold, mono, tone })
    buffer = ''
  }
  let index = 0
  while (index < text.length) {
    if (text.startsWith('**', index)) {
      flush()
      bold = !bold
      index += 2
      continue
    }
    if (text[index] === '`') {
      flush()
      mono = !mono
      index += 1
      continue
    }
    if (text[index] === '{') {
      const close = text.indexOf('}', index)
      const head = close === -1 ? '' : text.slice(index + 1, close)
      const colon = head.indexOf(':')
      if (close !== -1 && colon > 0 && /^[a-z][a-z0-9-]*$/.test(head.slice(0, colon))) {
        flush()
        const previous = tone
        tone = head.slice(0, colon)
        buffer = head.slice(colon + 1)
        flush()
        tone = previous
        index = close + 1
        continue
      }
    }
    buffer += text[index]
    index += 1
  }
  flush()
  return out
}

/** Split one string into styled atoms, one per character. */
function atomsOf(text, style) {
  const atoms = []
  for (const run of parseRuns(text)) {
    const bold = run.bold === true || style.bold === true
    const mono = run.mono === true || style.mono === true
    const tone = run.tone ?? style.tone ?? 'ink'
    for (const character of run.text) atoms.push({ character, bold, mono, tone })
  }
  return atoms
}

/** Greedy wrap at `maxWidth`, breaking on spaces and hard-breaking a long word. */
export function layoutText(text, maxWidth, style) {
  const size = num(style.size, TYPE.body)
  const atoms = atomsOf(text, style)
  if (atoms.length === 0) return []
  const widthOf = (atom) => textWidth(atom.character, { size, bold: atom.bold, mono: atom.mono })
  const lines = []
  let start = 0
  while (start < atoms.length) {
    let width = 0
    let lastSpace = -1
    let end = start
    while (end < atoms.length) {
      const next = width + widthOf(atoms[end])
      if (next > maxWidth && end > start) break
      width = next
      if (atoms[end].character === ' ') lastSpace = end
      end += 1
    }
    let breakAt = end
    if (end < atoms.length && lastSpace > start) breakAt = lastSpace
    let lineEnd = breakAt
    while (lineEnd > start && atoms[lineEnd - 1].character === ' ') lineEnd -= 1
    lines.push(mergeRuns(atoms.slice(start, lineEnd), size))
    start = breakAt
    while (start < atoms.length && atoms[start].character === ' ') start += 1
  }
  return lines
}

/** Merge styled characters back into runs, with the line's width. */
function mergeRuns(atoms, size) {
  const runs = []
  let width = 0
  for (const atom of atoms) {
    width += textWidth(atom.character, { size, bold: atom.bold, mono: atom.mono })
    const last = runs[runs.length - 1]
    if (last && last.bold === atom.bold && last.mono === atom.mono && last.tone === atom.tone) last.text += atom.character
    else runs.push({ text: atom.character, bold: atom.bold, mono: atom.mono, tone: atom.tone })
  }
  return { runs, width }
}

/** The width of one unwrapped markup string. */
export function measureText(text, style) {
  const size = num(style.size, TYPE.body)
  let width = 0
  for (const atom of atomsOf(text, style)) width += textWidth(atom.character, { size, bold: atom.bold, mono: atom.mono })
  return width
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

/**
 * How tall one block is at one width, plus whatever `build` needs to place it.
 * Pure: calling it twice returns the same answer.
 */
export function measureBlock(block, ctx, width) {
  const type = String(block.type ?? '')
  switch (type) {
    case 'rows': {
      const gap = num(block.gap, ctx.gap)
      let height = 0
      const children = block.children ?? []
      children.forEach((child, index) => {
        height += measureBlock(child, ctx, width).h
        if (index < children.length - 1) height += gap
      })
      return { h: height }
    }
    case 'columns': {
      const gap = num(block.gap, ctx.gap)
      const entries = columnEntries(block)
      const available = width - gap * Math.max(0, entries.length - 1)
      const total = entries.reduce((sum, entry) => sum + entry.weight, 0) || 1
      let height = 0
      for (const entry of entries) height = Math.max(height, measureBlock(entry.block, ctx, (available * entry.weight) / total).h)
      return { h: height }
    }
    case 'panel':
      return measurePanel(block, ctx, width)
    case 'text': {
      const style = textStyle(block, ctx)
      const lines = layoutText(block.text ?? '', width, style)
      return { h: lines.length * lineHeight(style.size), lines, style }
    }
    case 'list':
      return measureList(block, ctx, width)
    case 'code':
      return measureCode(block, ctx, width)
    case 'strip':
      return measureStrip(block, ctx, width)
    case 'node':
      return measureNode(block, ctx, width)
    case 'matrix':
      return measureMatrix(block, ctx, width)
    case 'badge': {
      const size = num(block.size, ctx.base - 0.5)
      const style = { size, tone: block.tone ?? 'ink' }
      const width2 = measureText(block.text ?? '', style) + num(block.pad, 4) * 2
      return { w: width2, h: size + num(block.pad, 3) * 2, size, style }
    }
    case 'legend':
      return measureLegend(block, ctx, width)
    case 'rule':
      return { h: 0 }
    case 'spacer':
      return { h: num(block.h, 6) }
    case 'stack':
      return { h: num(block.h, 40) }
    default:
      return { h: 0 }
  }
}

/** One text block's resolved style. */
function textStyle(block, ctx) {
  return {
    size: num(block.size, ctx.base),
    bold: block.weight === 'bold',
    mono: block.mono === true,
    tone: block.tone ?? 'ink',
  }
}

/** `columns` children: a block, or `{ block, weight }`. */
function columnEntries(block) {
  return (block.children ?? []).map((child) => {
    if (child && typeof child === 'object' && child.block) return { block: child.block, weight: num(child.weight, 1) }
    return { block: child, weight: 1 }
  })
}

function measurePanel(block, ctx, width) {
  const pad = num(block.pad, SPACE.pad)
  const gap = num(block.gap, ctx.gap * 0.75)
  const inner = Math.max(8, width - pad * 2)
  const titleSize = num(block.titleSize, TYPE.panel)
  // A panel title wraps like any other text: a paper figure names its panes in a
  // sentence ("tensors info with tensor_count values"), not in three words.
  const titleLines = block.title ? layoutText(block.title, inner, { size: titleSize, bold: true, tone: block.tone ?? 'ink' }) : []
  const titleHeight = titleLines.length > 0 ? titleLines.length * lineHeight(titleSize) + 2 : 0
  const children = block.children ?? []
  let contentHeight = 0
  children.forEach((child, index) => {
    contentHeight += measureBlock(child, ctx, inner).h
    if (index < children.length - 1) contentHeight += gap
  })
  return { h: pad * 2 + titleHeight + contentHeight, pad, gap, inner, titleHeight, titleSize, titleLines, contentHeight }
}

/** One list item's marker. */
function listMarker(block, index) {
  if (block.bullet === true) return '•'
  const marker = block.marker
  if (typeof marker === 'string') return marker.replace('{n}', String(index + 1))
  return String(index + 1) + '.'
}

function measureList(block, ctx, width) {
  const size = num(block.size, ctx.base)
  const items = block.items ?? []
  const markers = items.map((_, index) => listMarker(block, index))
  const markerWidth = Math.max(0, ...markers.map((marker) => measureText(marker, { size, tone: 'muted' }))) + num(block.markerGap, 3)
  const rows = []
  const itemGap = num(block.itemGap, 1.5)
  let height = 0
  items.forEach((item, index) => {
    const text = typeof item === 'string' ? item : String(item?.text ?? '')
    const tone = typeof item === 'object' && item?.tone ? item.tone : block.tone
    const lines = layoutText(text, Math.max(8, width - markerWidth), { size, tone: tone ?? undefined, bold: block.bold === true })
    rows.push({ marker: markers[index], lines })
    height += lines.length * lineHeight(size)
    if (index < items.length - 1) height += itemGap
  })
  return { h: height, rows, size, markerWidth }
}

function measureCode(block, ctx, width) {
  const size = num(block.size, TYPE.code)
  const pad = num(block.pad, SPACE.pad)
  const lines = (block.lines ?? []).map((line) => mergeRuns(atomsOf(line, { size, mono: true, tone: 'ink' }), size))
  const widest = Math.max(0, ...lines.map((line) => line.width))
  const height = pad * 2 + lines.length * lineHeight(size) + (block.title ? lineHeight(size) + 1 : 0)
  return { h: height, lines, size, pad, widest, radius: num(block.radius, SPACE.radius) }
}

function measureStrip(block, ctx, width) {
  const segments = (block.segments ?? []).map((segment, index) => ({
    id: String(segment.id ?? 'seg' + index),
    weight: Math.max(0.0001, num(segment.weight, num(segment.units, num(segment.bytes, 1)))),
    label: segment.label ?? '',
    tone: segment.tone ?? 'ink',
    text: segment.text ?? null,
    segment,
  }))
  const total = segments.reduce((sum, segment) => sum + segment.weight, 0) || 1
  let x = 0
  for (const segment of segments) {
    segment.w = (width * segment.weight) / total
    segment.x = x
    x += segment.w
  }
  const bar = num(block.bar, 8)
  const labelSize = num(block.labelSize, TYPE.small)
  const labels = block.labels !== 'none'
  const labelHeight = labels ? lineHeight(labelSize) + 3 : 0
  // A tail is the boxed monospace run at the right end of a byte layout (the last
  // bytes of a file, the offset a pointer lands on). It is drawn OVER the last
  // segment, and it is addressable, so a callout can point at the bytes itself.
  const tail = block.tail && block.tail.text ? { text: String(block.tail.text), tone: block.tail.tone ?? 'ink' } : null
  const tailWidth = tail ? measureText(tail.text, { size: 5.6, mono: true }) + 3 : 0
  return { h: labelHeight + bar, segments, bar, labelSize, labels, labelHeight, tail, tailWidth }
}

function measureNode(block, ctx, width) {
  const pad = num(block.pad, SPACE.pad)
  const size = num(block.size, ctx.base)
  const subSize = num(block.subSize, size - 1)
  const w = num(block.w, width)
  const titleLines = block.title ? layoutText(block.title, w - pad * 2, { size, tone: block.tone ?? 'ink', bold: true }) : []
  const subLines = block.sub ? layoutText(block.sub, w - pad * 2, { size: subSize, tone: 'muted' }) : []
  const height = num(
    block.h,
    pad * 2 + titleLines.length * lineHeight(size) + subLines.length * lineHeight(subSize) + (subLines.length > 0 ? 1 : 0),
  )
  return { w, h: height, pad, size, subSize, titleLines, subLines }
}

function measureMatrix(block, ctx, width) {
  const rows = Math.max(0, num(block.rows, 0))
  const cols = Math.max(0, num(block.cols, 0))
  const cell = num(block.cell, 9)
  const gap = num(block.gap, 1)
  const labelSize = num(block.labelSize, TYPE.tiny)
  const rowLabels = block.rowLabels ?? []
  const colLabels = block.colLabels ?? []
  const labelWidth = rowLabels.length > 0 ? Math.max(...rowLabels.map((label) => measureText(label, { size: labelSize }))) + 4 : 0
  const headerHeight = colLabels.length > 0 ? lineHeight(labelSize) + 2 : 0
  const gridWidth = cols * cell + Math.max(0, cols - 1) * gap
  return {
    w: labelWidth + gridWidth,
    h: headerHeight + rows * cell + Math.max(0, rows - 1) * gap,
    rows,
    cols,
    cell,
    gap,
    labelSize,
    labelWidth,
    headerHeight,
  }
}

function measureLegend(block, ctx, width) {
  const size = num(block.size, TYPE.small)
  const items = (block.items ?? []).map((item) => ({
    tone: item.tone ?? 'ink',
    label: String(item.label ?? ''),
    width: 11 + measureText(item.label ?? '', { size }),
  }))
  const gap = num(block.gap, 10)
  let lineWidth = 0
  let lines = 1
  for (const item of items) {
    if (lineWidth > 0 && lineWidth + gap + item.width > width) {
      lines += 1
      lineWidth = 0
    }
    lineWidth += (lineWidth > 0 ? gap : 0) + item.width
  }
  return { h: lines * lineHeight(size), items, size, gap }
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

/** Build one block at an absolute position. */
export function buildBlock(block, ctx, x, y, width) {
  const type = String(block.type ?? '')
  const id = typeof block.id === 'string' && block.id.length > 0 ? block.id : null
  const measured = measureBlock(block, ctx, width)
  const node = { type, id, block, x, y, w: width, h: measured.h, children: [], solid: false, measured }
  switch (type) {
    case 'rows':
      return buildRows(block, ctx, node, width)
    case 'columns':
      return buildColumns(block, ctx, node, width)
    case 'panel':
      return buildPanel(block, ctx, node, width, measured)
    case 'text':
      node.lines = measured.lines
      node.textStyle = { size: measured.style.size, align: block.align ?? 'left', tone: measured.style.tone }
      node.solid = false
      return node
    case 'list':
      return buildList(block, ctx, node, measured)
    case 'code':
      return buildCode(block, ctx, node, measured)
    case 'strip':
      return buildStrip(block, ctx, node, measured)
    case 'node':
      return buildNode(block, ctx, node, measured)
    case 'matrix':
      return buildMatrix(block, ctx, node, width, measured)
    case 'badge':
      return buildBadge(block, ctx, node, measured)
    case 'legend':
      return buildLegend(block, ctx, node, measured)
    case 'rule':
      node.solid = false
      return node
    case 'spacer':
      return node
    case 'stack':
      return buildStack(block, ctx, node, width, measured)
    default:
      return node
  }
}

function buildRows(block, ctx, node, width) {
  const gap = num(block.gap, ctx.gap)
  let cursor = node.y
  for (const child of block.children ?? []) {
    const built = buildBlock(child, ctx, node.x, cursor, width)
    node.children.push(built)
    cursor += built.h + gap
  }
  return node
}

function buildColumns(block, ctx, node, width) {
  const gap = num(block.gap, ctx.gap)
  const entries = columnEntries(block)
  const available = width - gap * Math.max(0, entries.length - 1)
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0) || 1
  let cursor = node.x
  entries.forEach((entry, index) => {
    const childWidth = index === entries.length - 1 ? node.x + width - cursor : (available * entry.weight) / total
    const built = buildBlock(entry.block, ctx, cursor, node.y, Math.max(4, childWidth))
    node.children.push(built)
    cursor += childWidth + gap
  })
  return node
}

function buildPanel(block, ctx, node, width, measured) {
  const { pad, gap, inner, titleHeight, titleSize } = measured
  const tone = block.tone ?? 'ink'
  node.solid = true
  node.panel = {
    tone,
    dash: block.dash === true,
    // `fill: true` means "the tone's own tint", which is what a code pane inside a
    // section wants; the default is the page so a plain panel is a frame only.
    fill: block.fill === true ? ctx.palette.tone(tone).fill : block.fill === false ? null : (typeof block.fill === 'string' ? block.fill : 'paper'),
    radius: num(block.radius, SPACE.radius),
    title: block.title ?? null,
    titleSize,
    titleLines: measured.titleLines,
    titleAlign: block.titleAlign ?? 'left',
  }
  let cursor = node.y + pad + titleHeight
  for (const child of block.children ?? []) {
    const built = buildBlock(child, ctx, node.x + pad, cursor, inner)
    node.children.push(built)
    cursor += built.h + gap
  }
  return node
}

function buildList(block, ctx, node, measured) {
  const { rows, size, markerWidth } = measured
  node.list = { size, markerWidth, gap: num(block.itemGap, 1.5), tone: block.tone ?? 'ink', align: block.align ?? 'left' }
  let cursor = node.y
  for (const row of rows) {
    node.children.push({ type: 'list-item', x: node.x, y: cursor, w: node.w, h: row.lines.length * lineHeight(size), children: [], marker: row.marker, lines: row.lines, solid: false })
    cursor += row.lines.length * lineHeight(size) + node.list.gap
  }
  return node
}

function buildCode(block, ctx, node, measured) {
  node.code = {
    size: measured.size,
    pad: measured.pad,
    radius: measured.radius,
    tone: block.tone ?? 'soft',
    dash: block.dash === true,
    frame: block.frame !== false,
    fill: block.fill,
  }
  node.lines = measured.lines
  node.solid = block.frame !== false
  node.overflow = measured.widest > node.w - measured.pad * 2 + 0.5
  return node
}

function buildStrip(block, ctx, node, measured) {
  node.solid = true
  node.strip = {
    bar: measured.bar,
    labelSize: measured.labelSize,
    labels: measured.labels,
    labelHeight: measured.labelHeight,
    tail: measured.tail,
    tone: block.tone ?? 'ink',
    radius: num(block.radius, 1),
  }
  node.segments = measured.segments.map((segment) => ({ ...segment, x: node.x + segment.x }))
  node.tailBox = measured.tail
    ? { x: node.x + node.w - measured.tailWidth, y: node.y + measured.labelHeight - 1.6, w: measured.tailWidth, h: measured.bar + 3.2 }
    : null
  return node
}

function buildNode(block, ctx, node, measured) {
  node.solid = true
  node.shape = block.shape ?? 'rect'
  node.node = { tone: block.tone ?? 'ink', dash: block.dash === true, radius: num(block.radius, SPACE.radius), size: measured.size, subSize: measured.subSize, pad: measured.pad }
  node.titleLines = measured.titleLines
  node.subLines = measured.subLines
  if (block.w !== undefined) node.w = measured.w
  return node
}

function buildMatrix(block, ctx, node, width, measured) {
  node.solid = false
  node.matrix = {
    ...measured,
    cells: block.cells ?? [],
    rowLabels: block.rowLabels ?? [],
    colLabels: block.colLabels ?? [],
    rotateRowLabels: block.rotateRowLabels === true,
    tone: block.tone ?? 'ink',
    radius: num(block.radius, 1),
    x: node.x + measured.labelWidth,
    y: node.y + measured.headerHeight,
  }
  return node
}

function buildBadge(block, ctx, node, measured) {
  const align = block.align ?? 'left'
  const w = Math.min(node.w, measured.w)
  const line = layoutText(block.text ?? '', Math.max(4, w - num(block.pad, 4) * 2), { size: measured.size, tone: block.tone ?? 'ink' })[0] ?? null
  node.badge = {
    tone: block.tone ?? 'ink',
    size: measured.size,
    pad: num(block.pad, 4),
    fill: block.fill,
    text: block.text ?? '',
    line,
    x: align === 'center' ? node.x + (node.w - w) / 2 : align === 'right' ? node.x + node.w - w : node.x,
    w,
  }
  return node
}

function buildLegend(block, ctx, node, measured) {
  node.legend = { ...measured, tone: block.tone ?? 'ink' }
  return node
}

function buildStack(block, ctx, node, width, measured) {
  node.solid = false
  for (const child of block.children ?? []) {
    const childWidth = num(child.w, width)
    const built = buildBlock(child.block, ctx, node.x + num(child.x, 0), node.y + num(child.y, 0), childWidth)
    if (child.h !== undefined) built.h = num(child.h, built.h)
    node.children.push(built)
  }
  return node
}

// ---------------------------------------------------------------------------
// Anchors
// ---------------------------------------------------------------------------

/** The four side midpoints and the centre of one box. */
function anchorsOf(box) {
  return {
    center: { x: box.x + box.w / 2, y: box.y + box.h / 2 },
    top: { x: box.x + box.w / 2, y: box.y },
    bottom: { x: box.x + box.w / 2, y: box.y + box.h },
    left: { x: box.x, y: box.y + box.h / 2 },
    right: { x: box.x + box.w, y: box.y + box.h / 2 },
  }
}

/**
 * Walk the built tree and collect what a linker can point at.
 *
 * A strip registers each SEGMENT as its own address (`strip.meta`), which is what
 * lets a callout point at one field of a byte layout instead of at the whole bar.
 */
export function collectAnchors(root) {
  const anchors = new Map()
  const solids = []
  const walk = (node) => {
    // A shrink-to-content block (a badge) is anchored to what it DREW, not to the
    // column it was given, or a leader would start in empty space beside the pill.
    const box = node.badge ? { x: node.badge.x, y: node.y, w: node.badge.w, h: node.h } : node
    if (node.id) anchors.set(node.id, anchorsOf(box))
    if (Array.isArray(node.segments)) {
      for (const segment of node.segments) {
        if (!node.id) break
        anchors.set(node.id + '.' + segment.id, anchorsOf({ x: segment.x, y: node.y + node.strip.labelHeight, w: segment.w, h: node.strip.bar }))
      }
      if (node.id && node.tailBox) anchors.set(node.id + '.tail', anchorsOf(node.tailBox))
    }
    if (node.solid) solids.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)
  return { anchors, solids }
}

/** Resolve `"id"`, `"id.side"` or `"id.segment.side"` to a point and a normal. */
export function resolveAnchor(anchors, reference, fallbackSide = 'bottom') {
  const text = String(reference ?? '')
  const parts = text.split('.')
  if (parts.length === 1) {
    const found = anchors.get(parts[0])
    return found ? { point: found.center, side: 'center', box: null } : null
  }
  const side = parts[parts.length - 1]
  const id = parts.slice(0, -1).join('.')
  const found = anchors.get(id)
  if (!found) return null
  const point = found[side] ?? found[fallbackSide]
  return point ? { point, side, box: found } : null
}

export { num }
