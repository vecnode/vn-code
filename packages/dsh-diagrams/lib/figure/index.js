/**
 * dsh-diagrams — the figure compiler.
 *
 * `buildFigure(source)` is the whole engine behind one call: parse, measure, place,
 * route, emit, and check the result against the geometry contract. It is pure and
 * synchronous — no browser, no clock, no disk — so the same spec always produces the
 * same bytes, which is what lets the corpus check assert determinism and lets the
 * artifact cache key on the source alone.
 *
 * The rungs it reports, in the same shape the shader row uses:
 *
 *   f0-spec      the JSON parsed and every block/link resolved
 *   f1-layout    boxes were measured and placed inside the page
 *   f2-paper     no overlap, no clipping, no colour-only distinction, type legible
 *   f3-drawn     the browser rendered it (reported by the panel, not by this file)
 */
import { MIN_PRINT_TEXT, PRESETS, THEME_NAMES } from './constants.js'
import { buildBlock, collectAnchors, num } from './layout.js'
import { emitLink, emitNode, escapeXml } from './emit.js'
import { paletteFor, contrast, luminance } from './theme.js'
import { parseFigure } from './spec.js'

/** Round a diagnostic number for the model's eyes. */
function round(value) {
  return Math.round(value * 10) / 10
}

/**
 * Compile one figure.
 *
 * @param source - the JSON spec.
 * @param options - `{ theme }` overrides the spec's theme (the panel's toggle).
 * @returns `{ ok, status, rung, svg, width, height, diagnostics, warnings, stats, ms }`.
 */
export function buildFigure(source, { theme = null } = {}) {
  const started = Date.now()
  const parsed = parseFigure(source)
  if (parsed.problems.length > 0) {
    return { ok: false, status: 'error', rung: 'f0-spec', svg: null, width: 0, height: 0, diagnostics: parsed.problems, warnings: [], stats: null, ms: Date.now() - started }
  }
  const spec = parsed.spec
  const palette = paletteFor(theme && THEME_NAMES.includes(theme) ? theme : spec.figure.theme)
  const margin = spec.figure.margin
  const contentWidth = Math.max(20, spec.figure.width - margin * 2)
  const ctx = { palette, gap: spec.figure.gap, base: spec.figure.size }
  const root = buildBlock({ type: 'rows', children: spec.blocks, gap: spec.figure.gap }, ctx, margin, margin, contentWidth)
  const contentBottom = root.y + root.h + margin
  const height = spec.figure.height !== null ? spec.figure.height : Math.ceil(contentBottom)
  const { anchors, solids } = collectAnchors(root)
  const diagnostics = []
  const warnings = []

  // --- f1: everything inside the page -------------------------------------
  const nodes = []
  const walk = (node, parent, inStack) => {
    nodes.push({ node, parent, inStack })
    for (const child of node.children ?? []) walk(child, node, inStack || node.type === 'stack')
  }
  walk(root, null, false)
  for (const entry of nodes) {
    const { node } = entry
    if (node.w <= 0 || node.h <= 0) continue
    if (node.x < -0.5 || node.y < -0.5 || node.x + node.w > spec.figure.width + 0.5) {
      diagnostics.push({ kind: 'bounds', text: labelOf(node) + ' extends outside the ' + spec.figure.width + 'pt page (x ' + round(node.x) + '..' + round(node.x + node.w) + ').' })
    }
    if (spec.figure.height !== null && node.y + node.h > height + 0.5) {
      diagnostics.push({ kind: 'bounds', text: labelOf(node) + ' runs past the fixed height of ' + height + 'pt; raise `figure.height` or shorten the content.' })
    }
  }

  // --- f2: nothing overlaps, nothing is hidden ----------------------------
  const solidNodes = nodes.filter((entry) => entry.node.solid && !entry.inStack).map((entry) => entry.node)
  for (let first = 0; first < solidNodes.length; first += 1) {
    for (let second = first + 1; second < solidNodes.length; second += 1) {
      const a = solidNodes[first]
      const b = solidNodes[second]
      if (isAncestor(nodes, a, b) || isAncestor(nodes, b, a)) continue
      const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
      const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
      if (overlapX > 0.8 && overlapY > 0.8) {
        diagnostics.push({
          kind: 'overlap',
          text: labelOf(a) + ' and ' + labelOf(b) + ' overlap by ' + round(overlapX) + '×' + round(overlapY) + 'pt around (' + round(Math.max(a.x, b.x)) + ', ' + round(Math.max(a.y, b.y)) + ').',
        })
      }
    }
  }

  // --- connectors ---------------------------------------------------------
  for (const link of spec.links) {
    for (const field of ['from', 'to']) {
      if (!resolveReference(anchors, link[field])) {
        diagnostics.push({ kind: 'link', text: 'link ' + (link.id ? '"' + link.id + '" ' : '') + 'points at "' + String(link[field]) + '", which does not resolve. A segment anchor is "strip.<segment>.top".' })
      }
    }
  }

  // --- warnings: the figure is valid, but a reader would complain ---------
  const usedTones = new Set()
  const collectTones = (blocks) => {
    for (const block of blocks) {
      for (const tone of [block.tone, block.color]) if (typeof tone === 'string') usedTones.add(tone)
      if (Array.isArray(block.segments)) for (const segment of block.segments) if (segment.tone) usedTones.add(segment.tone)
      if (Array.isArray(block.cells)) for (const cell of block.cells) if (cell.tone) usedTones.add(cell.tone)
      if (Array.isArray(block.items)) for (const item of block.items) if (item && item.tone) usedTones.add(item.tone)
      if (Array.isArray(block.children)) for (const child of block.children) collectTones(child.block ? [child.block] : [child])
    }
  }
  collectTones(spec.blocks)

  const accents = [...usedTones].filter((tone) => palette.tones[tone] && !['ink', 'muted', 'soft'].includes(tone))
  for (let first = 0; first < accents.length; first += 1) {
    for (let second = first + 1; second < accents.length; second += 1) {
      const a = palette.tone(accents[first]).bar
      const b = palette.tone(accents[second]).bar
      if (contrast(a, b) < 1.25) {
        warnings.push({ kind: 'grey', text: 'tones "' + accents[first] + '" and "' + accents[second] + '" have almost the same luminance (' + round(luminance(a) * 100) + '% vs ' + round(luminance(b) * 100) + '%); they will merge in a black-and-white print. Use a legend label or a different pair.' })
      }
    }
  }

  const smallest = smallestText(nodes)
  if (smallest && smallest.size < MIN_PRINT_TEXT) {
    warnings.push({ kind: 'print', text: labelOf(smallest.node) + ' is set at ' + round(smallest.size) + 'pt, below the ' + MIN_PRINT_TEXT + 'pt a printed figure can carry.' })
  }
  for (const entry of nodes) {
    if (entry.node.overflow) {
      warnings.push({ kind: 'fit', text: labelOf(entry.node) + ' has a line wider than its pane; at ' + round(entry.node.w) + 'pt wide the pane needs ' + round(entry.node.measured.widest + entry.node.code.pad * 2) + 'pt. Widen the column or break the line.' })
    }
  }
  if (!spec.figure.caption) {
    warnings.push({ kind: 'caption', text: 'The spec carries no `figure.caption`. A paper figure is read with its caption; add one so the export can print it.' })
  }
  if (usedTones.size > 7) {
    warnings.push({ kind: 'palette', text: usedTones.size + ' distinct tones is more than a reader can hold; five or six roles with a legend is the useful ceiling.' })
  }

  const svg = emitDocument({ spec, palette, root, anchors, width: spec.figure.width, height })
  const status = diagnostics.length > 0 ? 'error' : 'ok'
  return {
    ok: status === 'ok',
    status,
    rung: status === 'ok' ? 'f2-paper' : 'f0-spec',
    svg,
    width: spec.figure.width,
    height,
    diagnostics,
    warnings: warnings.slice(0, 8),
    stats: {
      blocks: nodes.length,
      links: spec.links.length,
      tones: [...usedTones],
      smallestText: smallest ? round(smallest.size) : null,
      preset: spec.figure.preset,
      caption: spec.figure.caption,
    },
    ms: Date.now() - started,
  }
}

/** A readable name for a node in a diagnostic. */
function labelOf(node) {
  if (node.id) return '"' + node.id + '"'
  if (node.block && typeof node.block.title === 'string') return 'the "' + node.block.title.slice(0, 24) + '" panel'
  return 'a ' + String(node.type)
}

/** Whether `ancestor` sits above `descendant` in the tree. */
function isAncestor(nodes, ancestor, descendant) {
  const parents = new Map()
  for (const entry of nodes) parents.set(entry.node, entry.parent)
  let cursor = parents.get(descendant)
  let depth = 0
  while (cursor && depth < 40) {
    if (cursor === ancestor) return true
    cursor = parents.get(cursor)
    depth += 1
  }
  return false
}

/** The smallest text size anywhere in the tree. */
function smallestText(nodes) {
  let found = null
  const consider = (node, size) => {
    if (typeof size !== 'number' || size <= 0) return
    if (!found || size < found.size) found = { node, size }
  }
  for (const entry of nodes) {
    const node = entry.node
    if (node.textStyle) consider(node, node.textStyle.size)
    if (node.list) consider(node, node.list.size)
    if (node.code) consider(node, node.code.size)
    if (node.node) {
      consider(node, node.node.size)
      if ((node.subLines ?? []).length > 0) consider(node, node.node.subSize)
    }
    if (node.panel) consider(node, node.panel.titleSize)
    if (node.badge) consider(node, node.badge.size)
    if (node.matrix) consider(node, node.matrix.labelSize)
    if (node.legend) consider(node, node.legend.size)
    if (node.strip) consider(node, node.strip.labelSize)
  }
  return found
}

/** Resolve one `id`, `id.side` or `id.segment.side` reference, or null. */
function resolveReference(anchors, reference) {
  const text = String(reference ?? '')
  if (anchors.has(text)) return true
  const parts = text.split('.')
  if (parts.length === 1) return null
  const side = parts[parts.length - 1]
  const id = parts.slice(0, -1).join('.')
  const found = anchors.get(id)
  if (!found) return null
  return found[side] ? true : null
}

/** The document every consumer sees: the tab, the export, the corpus check. */
function emitDocument({ spec, palette, root, anchors, width, height }) {
  const title = spec.figure.title ?? spec.figure.caption ?? 'Figure'
  const description =
    spec.figure.description ??
    (spec.figure.caption ? spec.figure.caption : 'A figure composed of ' + countText(spec.blocks) + ' blocks.')
  const slug = slugify(title)
  const links = spec.links.map((link) => emitLink(link, palette, anchors)).join('')
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width +
    'pt" height="' +
    height +
    'pt" viewBox="0 0 ' +
    width +
    ' ' +
    height +
    '" role="img" aria-labelledby="' +
    slug +
    '-title ' +
    slug +
    '-desc" font-family="' +
    palette.font +
    '" shape-rendering="geometricPrecision" text-rendering="geometricPrecision">\n' +
    '<title id="' +
    slug +
    '-title">' +
    escapeXml(title) +
    '</title>\n' +
    '<desc id="' +
    slug +
    '-desc">' +
    escapeXml(description) +
    '</desc>\n' +
    '<rect width="100%" height="100%" fill="' +
    (spec.figure.background ?? palette.paper) +
    '"/>\n' +
    emitNode(root, palette) +
    '\n' +
    links +
    '\n</svg>\n'
  )
}

/** A count of the top-level blocks, for the default description. */
function countText(blocks) {
  return String(blocks.length)
}

/** A safe element id prefix. */
function slugify(value) {
  const slug = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return slug.length > 0 ? slug : 'figure'
}

export { PRESETS, num }
