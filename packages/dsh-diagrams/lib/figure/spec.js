/**
 * dsh-diagrams — the figure spec: parse, normalize, validate.
 *
 * A spec is JSON, so the model can patch one field with `diagram_patch` without
 * re-emitting the figure. This module is the only place that knows the shape, and
 * it answers with the offending BLOCK PATH (`blocks[2].children[0].type`) rather
 * than a position in a string — the model has to be able to act on the error.
 */
import { PRIMITIVES, PRESETS, SPACE, THEME_NAMES, TYPE, LINK_KINDS } from './constants.js'

/** A number, or the fallback. */
function num(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** One validation problem, shaped like every other diagnostic in this plugin. */
function problem(kind, text) {
  return { kind, text }
}

/**
 * Parse and normalize one figure spec.
 *
 * @param source - the JSON text a diagram stores.
 * @returns `{ spec, problems }`. `problems` non-empty means nothing was built.
 */
export function parseFigure(source) {
  const text = String(source ?? '').trim()
  if (text.length === 0) return { spec: null, problems: [problem('source', 'The figure spec is empty. A spec is a JSON object with a `blocks` array.')] }
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return { spec: null, problems: [problem('json', 'The spec is not valid JSON: ' + String(error.message) + '. A figure is `{ "figure": {...}, "blocks": [...] }`.')] }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { spec: null, problems: [problem('json', 'The spec must be a JSON object, not an array or a bare value.')] }
  }
  const problems = []
  const figureRaw = raw.figure && typeof raw.figure === 'object' ? raw.figure : {}
  const presetName = typeof figureRaw.preset === 'string' ? figureRaw.preset : null
  let width = num(figureRaw.width, 0)
  if (width <= 0) {
    if (presetName && PRESETS[presetName] && PRESETS[presetName].width > 0) width = PRESETS[presetName].width
    else width = PRESETS.web.width
  }
  if (presetName && !PRESETS[presetName]) problems.push(problem('figure', 'Unknown preset "' + presetName + '". Use one of: ' + Object.keys(PRESETS).join(', ') + '.'))
  if (width < 120 || width > 2000) problems.push(problem('figure', 'Width ' + width + 'pt is outside 120..2000. Use a preset, or a width a page can carry.'))
  const themeName = typeof figureRaw.theme === 'string' ? figureRaw.theme : 'paper'
  if (!THEME_NAMES.includes(themeName)) problems.push(problem('figure', 'Unknown theme "' + themeName + '". Use: ' + THEME_NAMES.join(', ') + '.'))
  const figure = {
    preset: presetName ?? 'free',
    width,
    height: num(figureRaw.height, null),
    theme: themeName,
    margin: Math.max(0, num(figureRaw.margin, SPACE.margin)),
    gap: Math.max(0, num(figureRaw.gap, SPACE.gap)),
    size: Math.max(4, num(figureRaw.size, TYPE.body)),
    caption: typeof figureRaw.caption === 'string' ? figureRaw.caption : null,
    title: typeof figureRaw.title === 'string' ? figureRaw.title : null,
    description: typeof figureRaw.description === 'string' ? figureRaw.description : null,
    background: typeof figureRaw.background === 'string' ? figureRaw.background : null,
  }
  const blocks = Array.isArray(raw.blocks) ? raw.blocks : null
  if (!blocks) problems.push(problem('figure', 'The spec has no `blocks` array; that is the figure.'))
  else if (blocks.length === 0) problems.push(problem('figure', '`blocks` is empty, so the figure would draw nothing.'))
  const ids = new Set()
  if (blocks) validateBlocks(blocks, 'blocks', problems, ids)
  const links = Array.isArray(raw.links) ? raw.links : []
  validateLinks(links, ids, problems)
  if (problems.length > 0) return { spec: null, problems }
  return { spec: { figure, blocks, links }, problems: [] }
}

/** Walk every block, checking its type and the fields that type requires. */
function validateBlocks(blocks, path, problems, ids) {
  blocks.forEach((block, index) => {
    const here = path + '[' + index + ']'
    if (!block || typeof block !== 'object' || Array.isArray(block)) {
      problems.push(problem('block', here + ' is not an object.'))
      return
    }
    const type = String(block.type ?? '')
    if (!PRIMITIVES.includes(type)) {
      problems.push(problem('block', here + '.type "' + type + '" is not a primitive. Use one of: ' + PRIMITIVES.join(', ') + '.'))
      return
    }
    if (typeof block.id === 'string' && block.id.length > 0) {
      if (ids.has(block.id)) problems.push(problem('block', here + '.id "' + block.id + '" is used twice; every id must be unique.'))
      ids.add(block.id)
    }
    if (type === 'rows' || type === 'columns' || type === 'panel' || type === 'stack') {
      if (!Array.isArray(block.children)) problems.push(problem('block', here + ' (' + type + ') needs a `children` array.'))
      else if (type === 'stack') {
        block.children.forEach((child, childIndex) => {
          if (!child || typeof child !== 'object' || !child.block) problems.push(problem('block', here + '.children[' + childIndex + '] must be `{ block, x, y }`; a stack places its children explicitly.'))
          else validateBlocks([child.block], here + '.children[' + childIndex + '].block', problems, ids)
        })
      } else if (type === 'columns') {
        block.children.forEach((child, childIndex) => {
          if (child && typeof child === 'object' && child.block) validateBlocks([child.block], here + '.children[' + childIndex + '].block', problems, ids)
          else validateBlocks([child], here + '.children[' + childIndex + ']', problems, ids)
        })
      } else validateBlocks(block.children, here + '.children', problems, ids)
    }
    if (type === 'text' && typeof block.text !== 'string') problems.push(problem('block', here + ' (text) needs a `text` string.'))
    if (type === 'code' && !Array.isArray(block.lines)) problems.push(problem('block', here + ' (code) needs a `lines` array.'))
    if (type === 'strip') {
      if (!Array.isArray(block.segments) || block.segments.length === 0) problems.push(problem('block', here + ' (strip) needs a non-empty `segments` array.'))
      else {
        block.segments.forEach((segment, segmentIndex) => {
          if (!segment || typeof segment !== 'object') problems.push(problem('block', here + '.segments[' + segmentIndex + '] is not an object.'))
          else if (segment.id && ids.has(String(block.id) + '.' + String(segment.id))) problems.push(problem('block', here + '.segments[' + segmentIndex + '].id is used twice.'))
          else if (segment.id) ids.add(String(block.id) + '.' + String(segment.id))
        })
      }
    }
    if (type === 'matrix') {
      if (!num(block.rows, 0) || !num(block.cols, 0)) problems.push(problem('block', here + ' (matrix) needs `rows` and `cols` greater than zero.'))
    }
    if (type === 'list' && !Array.isArray(block.items)) problems.push(problem('block', here + ' (list) needs an `items` array.'))
  })
}

/** Every connector must point at something that exists. */
function validateLinks(links, ids, problems) {
  links.forEach((link, index) => {
    const here = 'links[' + index + ']'
    if (!link || typeof link !== 'object') {
      problems.push(problem('link', here + ' is not an object.'))
      return
    }
    const kind = String(link.kind ?? 'leader')
    if (!LINK_KINDS.includes(kind)) {
      problems.push(problem('link', here + '.kind "' + kind + '" is not one of: ' + LINK_KINDS.join(', ') + '.'))
      return
    }
    for (const field of ['from', 'to']) {
      const reference = String(link[field] ?? '')
      if (reference.length === 0) {
        problems.push(problem('link', here + ' needs `' + field + '`. Point at a block id, optionally with a side: "callout.top".'))
        continue
      }
      const base = reference.split('.')[0]
      if (!ids.has(base) && !hasSegment(ids, base)) {
        problems.push(problem('link', here + '.' + field + ' "' + reference + '" names no block id in this figure.'))
      }
    }
  })
}

/** Whether `base` is a strip that registered `base.segment` addresses. */
function hasSegment(ids, base) {
  for (const id of ids) if (id.startsWith(base + '.')) return true
  return false
}
