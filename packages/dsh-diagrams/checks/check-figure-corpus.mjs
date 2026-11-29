// check-figure-corpus.mjs — the reference corpus is a benchmark, so it has to run.
//
// Why this exists: `reference/figures/` is what "paper level" MEANS for this
// package. A figure compiler that nobody measures against a published figure is a
// drawing tool with an opinion. This check rebuilds every spec and asserts:
//
//   - the spec compiles with no geometry diagnostic (f2-paper);
//   - the same spec builds byte-identical SVG twice (determinism, which is what
//     lets the artifact cache key on the source);
//   - the committed `out/figure.svg` is what the current compiler produces (DRIFT
//     otherwise: the corpus is a regression target, not a screenshot);
//   - every rubric row is traceable: its block ids exist, its labels appear in the
//     built picture, its caption exists, and its type floor holds;
//   - a committed target still hashes to what its rubric records.
//
// Run: node packages/dsh-diagrams/checks/check-figure-corpus.mjs
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildFigure } from '../lib/figure/index.js'
import { MIN_PRINT_TEXT } from '../lib/figure/constants.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const packageRoot = path.resolve(here, '..')
const referenceRoot = path.join(packageRoot, 'reference')
const figuresRoot = path.join(referenceRoot, 'figures')

let failures = 0
function check(label, actual, expected = true) {
  const ok = actual === expected
  if (!ok) failures += 1
  const shown = typeof actual === 'string' || typeof actual === 'number' ? ' "' + String(actual).slice(0, 160) + '"' : ''
  console.log((ok ? 'ok   ' : 'FAIL ') + label + shown)
}

/** Every block id in a spec, including a strip's segment and tail addresses. */
function collectIds(blocks, into = new Set()) {
  for (const entry of blocks ?? []) {
    const block = entry && entry.block ? entry.block : entry
    if (!block || typeof block !== 'object') continue
    if (typeof block.id === 'string' && block.id.length > 0) {
      into.add(block.id)
      if (Array.isArray(block.segments)) {
        for (const segment of block.segments) if (segment && segment.id) into.add(block.id + '.' + String(segment.id))
        if (block.tail) into.add(block.id + '.tail')
      }
    }
    if (Array.isArray(block.children)) collectIds(block.children, into)
  }
  return into
}

/** The text a reader can see in the built SVG (tags stripped, entities decoded). */
function visibleText(svg) {
  return String(svg)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}

if (!existsSync(figuresRoot)) {
  console.log('skip: no reference figures (the package still ships the grammar)')
  process.exit(0)
}

const folders = readdirSync(figuresRoot).filter((name) => statSync(path.join(figuresRoot, name)).isDirectory()).sort()
check('the corpus has figures', folders.length > 0)

for (const slug of folders) {
  const folder = path.join(figuresRoot, slug)
  const specPath = path.join(folder, 'spec.json')
  const outPath = path.join(folder, 'out', 'figure.svg')
  console.log('\n# ' + slug)

  check(slug + ': anatomy.md is written', existsSync(path.join(folder, 'anatomy.md')))
  check(slug + ': SOURCE.md records provenance', existsSync(path.join(folder, 'SOURCE.md')))
  if (!existsSync(specPath)) {
    check(slug + ': spec.json exists', false)
    continue
  }
  const source = readFileSync(specPath, 'utf8')
  const first = buildFigure(source)
  const second = buildFigure(source)
  check(slug + ': compiles to f2-paper', first.rung, 'f2-paper')
  check(slug + ': no geometry diagnostic', first.diagnostics.length, 0)
  check(slug + ': builds byte-identical twice', first.svg === second.svg)
  check(slug + ': draws something', String(first.svg ?? '').includes('<svg'))

  if (!existsSync(outPath)) {
    check(slug + ': out/figure.svg is committed', false)
    continue
  }
  const committed = readFileSync(outPath, 'utf8')
  check(slug + ': out/figure.svg matches the compiler (no drift)', committed === first.svg)
  const metricsPath = path.join(folder, 'out', 'metrics.json')
  if (existsSync(metricsPath)) {
    const metrics = JSON.parse(readFileSync(metricsPath, 'utf8'))
    check(slug + ': metrics width', metrics.width, first.width)
    check(slug + ': metrics height', metrics.height, first.height)
  }

  const rubricPath = path.join(folder, 'rubric.json')
  if (!existsSync(rubricPath)) {
    check(slug + ': rubric.json exists', false)
    continue
  }
  const rubric = JSON.parse(readFileSync(rubricPath, 'utf8'))
  const spec = JSON.parse(source)
  const ids = collectIds(spec.blocks)
  const text = visibleText(first.svg)
  const seen = new Set()
  for (const row of rubric.checks) {
    const where = slug + ': rubric ' + row.id
    if (seen.has(row.id)) check(where + ' id is unique', false)
    seen.add(row.id)
    for (const id of row.blocks ?? []) check(where + ' names "' + id + '"', ids.has(id))
    for (const label of row.labels ?? []) check(where + ' draws "' + label.slice(0, 32) + '"', text.includes(label))
  }
  const figure = spec.figure ?? {}
  check(slug + ': the spec carries a caption', typeof figure.caption === 'string' && figure.caption.length > 20)
  check(slug + ': the spec carries a description', typeof figure.description === 'string' && figure.description.length > 20)
  check(slug + ': no type below the print floor', (first.stats?.smallestText ?? 0) >= MIN_PRINT_TEXT)

  const targetName = typeof rubric.target === 'string' ? path.basename(rubric.target) : null
  const targetPath = targetName ? path.join(referenceRoot, 'targets', targetName) : null
  if (targetPath && existsSync(targetPath)) {
    const digest = createHash('sha256').update(readFileSync(targetPath)).digest('hex')
    check(slug + ': the committed target still hashes to the rubric', digest, rubric.targetSha256)
  } else {
    console.log('ok   ' + slug + ': no target committed (structural tier only)')
  }
}

console.log('\n' + (failures === 0 ? 'figure corpus ok: ' + folders.length + ' figure(s)' : failures + ' figure-corpus check(s) FAILED'))
process.exit(failures === 0 ? 0 : 1)
