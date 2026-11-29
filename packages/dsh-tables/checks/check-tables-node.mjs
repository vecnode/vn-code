// check-tables-node.mjs — the host half of dsh-tables, and its corpus.
//
// Why this exists: a table compiler is only as good as the tables it can set.
// This check builds every reference table, requires byte-identical output twice,
// fails on drift against the committed artifacts, traces every rubric row to a
// count or a string in the real output, re-reads the DOCX package, and — where a
// TeX engine is installed — compiles the table and requires one page.
//
// It also drives the two tools through a temp workspace, so `table_write` /
// `table_read` are proven to work and not only the library under them.
//
// Run: node packages/dsh-tables/checks/check-tables-node.mjs
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildTable, typesetTable } from '../lib/build.js'
import { unpackZip } from '../lib/zip.js'
import { buildTools } from '../lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const packageRoot = path.resolve(here, '..')
const referenceRoot = path.join(packageRoot, 'reference')
const tablesRoot = path.join(referenceRoot, 'tables')

let failures = 0
let checked = 0
function check(label, actual, expected = true) {
  checked += 1
  const ok = actual === expected
  if (!ok) failures += 1
  const shown = typeof actual === 'string' || typeof actual === 'number' ? ' "' + String(actual).slice(0, 120) + '"' : ''
  console.log((ok ? 'ok   ' : 'FAIL ') + label + shown)
}

/** The document part of a DOCX, as text. */
function docxPart(bytes) {
  const files = unpackZip(bytes)
  return files.get('word/document.xml').toString('utf8')
}

/** One built artifact by format. */
function artifact(built, format) {
  if (format === 'tex') return built.tex
  if (format === 'md') return built.markdown
  if (format === 'csv') return built.csv
  if (format === 'docx') return built.docx.toString('utf8')
  return ''
}

const folders = existsSync(tablesRoot) ? readdirSync(tablesRoot).filter((name) => statSync(path.join(tablesRoot, name)).isDirectory()).sort() : []
check('the corpus has tables', folders.length, 3)

for (const slug of folders) {
  const folder = path.join(tablesRoot, slug)
  console.log('\n# ' + slug)
  const source = readFileSync(path.join(folder, 'spec.json'), 'utf8')
  const first = buildTable(source)
  const second = buildTable(source)
  check(slug + ': compiles', first.status, 'ok')
  check(slug + ': reaches t2-data', first.rung, 't2-data')
  check(slug + ': no diagnostic', first.diagnostics.length, 0)
  check(slug + ': determinism (LaTeX)', first.tex === second.tex)
  check(slug + ': determinism (DOCX)', Buffer.compare(first.docx, second.docx), 0)

  // The DOCX is a ZIP, so it either reads back or Word will not open it.
  const document = docxPart(first.docx)
  check(slug + ': the DOCX package reads back', document.includes('<w:tbl>'))

  for (const [name, format] of [['table.tex', 'tex'], ['table.md', 'md'], ['table.csv', 'csv'], ['table.docx', 'docx']]) {
    const file = path.join(folder, 'out', name)
    if (!existsSync(file)) {
      check(slug + ': ' + name + ' is committed', false)
      continue
    }
    const onDisk = format === 'docx' ? readFileSync(file) : readFileSync(file, 'utf8')
    const expected = format === 'docx' ? first.docx : artifact(first, format)
    check(slug + ': ' + name + ' matches the compiler (no drift)', format === 'docx' ? Buffer.compare(onDisk, expected) === 0 : onDisk === expected)
  }

  const rubric = JSON.parse(readFileSync(path.join(folder, 'rubric.json'), 'utf8'))
  check(slug + ': the rubric names a target', rubric.target.endsWith('.png'))
  const targetPath = path.join(referenceRoot, 'targets', path.basename(rubric.target))
  if (existsSync(targetPath)) {
    const { createHash } = await import('node:crypto')
    check(slug + ': the target still hashes to the rubric', createHash('sha256').update(readFileSync(targetPath)).digest('hex'), rubric.targetSha256)
  } else {
    console.log('ok   ' + slug + ': no target committed (structural tier only)')
  }

  for (const row of rubric.checks) {
    const expect = row.expect ?? {}
    if (expect.columns !== undefined) check(slug + ': ' + row.id + ' columns', first.grid.columnCount, expect.columns)
    if (expect.rows !== undefined) check(slug + ': ' + row.id + ' rows', first.grid.rows.length, expect.rows)
    if (expect.marks !== undefined) check(slug + ': ' + row.id + ' marks', first.grid.marks.size, expect.marks)
    if (expect.groups !== undefined) check(slug + ': ' + row.id + ' groups', first.spec.groups.length, expect.groups)
    for (const needle of expect.texIncludes ?? []) check(slug + ': ' + row.id + ' tex has "' + needle.slice(0, 28) + '"', first.tex.includes(needle))
    for (const needle of expect.mdIncludes ?? []) check(slug + ': ' + row.id + ' md has "' + needle.slice(0, 28) + '"', first.markdown.includes(needle))
    for (const needle of expect.docxIncludes ?? []) check(slug + ': ' + row.id + ' docx has "' + needle + '"', document.includes(needle))
  }

  const metricsPath = path.join(folder, 'out', 'metrics.json')
  if (existsSync(metricsPath)) {
    const metrics = JSON.parse(readFileSync(metricsPath, 'utf8'))
    check(slug + ': metrics columns', metrics.columns, first.grid.columnCount)
    check(slug + ': metrics rows', metrics.rows, first.grid.rows.length)
  }
}

// --- the tools, through a temp workspace ---------------------------------
const workspace = mkdtempSync(path.join(os.tmpdir(), 'dsh-tables-ws-'))
try {
  const log = { info() {}, warn() {} }
  const tools = buildTools({ log })
  const write = tools.find((tool) => tool.name === 'table_write')
  const read = tools.find((tool) => tool.name === 'table_read')
  const exec = { agent: { session: { id: 'check', header: { cwd: workspace } } }, signal: new AbortController().signal }
  const spec = JSON.stringify({
    table: { caption: 'A two-column test table with a caption long enough to be real.', id: 'smoke' },
    columns: [{ key: 'name', title: 'Name' }, { key: 'value', title: 'Value', align: 'right', best: 'max', digits: 1 }],
    rows: [{ cells: { name: 'a', value: 1.5 } }, { cells: { name: 'b', value: 2.5 } }],
  })
  const written = await write.execute({ source: spec }, exec)
  check('table_write: compiles', written.status, 'ok')
  check('table_write: states a rung', /^t[0-9]-/.test(written.rung), true)
  check('table_write: writes the LaTeX', existsSync(path.join(workspace, 'tables', 'smoke', 'table.tex')))
  check('table_write: writes the DOCX', existsSync(path.join(workspace, 'tables', 'smoke', 'table.docx')))
  check('table_write: best value is bold in the LaTeX', readFileSync(path.join(workspace, 'tables', 'smoke', 'table.tex'), 'utf8').includes('\\textbf{2.5}'))
  const listed = await read.execute({}, exec)
  check('table_read: lists the table', listed.text.includes('smoke'))
  const one = await read.execute({ id: 'smoke' }, exec)
  check('table_read: returns the spec', one.text.includes('"name": "a"'))
  const broken = await write.execute({ source: '{"columns":[],"rows":[]}' }, exec)
  check('table_write: an empty spec is refused', broken.status, 'error')

  // The rung is honest: no TeX engine means t2-data, and the answer says so.
  const built = buildTable(spec)
  const without = await typesetTable(built, { engine: null })
  check('typeset: no engine stops at t2-data', without.rung, 't2-data')
  check('typeset: no engine says why', /No TeX engine/.test(without.typeset.text), true)
} finally {
  rmSync(workspace, { recursive: true, force: true })
}

// --- one real compile, when the host has TeX ------------------------------
const sample = buildTable(readFileSync(path.join(tablesRoot, 'implementation-details', 'spec.json'), 'utf8'))
const typed = await typesetTable(sample)
if (typed.typeset && typed.typeset.status === 'unavailable') {
  console.log('skip: no TeX engine here, so the compile rung was not reached')
} else {
  check('compile: pdflatex accepts the table', typed.rung, typed.png ? 't4-drawn' : 't3-typeset')
  check('compile: one page', typed.pages, 1)
  check('compile: no diagnostic', (typed.diagnostics ?? []).length, 0)
}

console.log('\n' + (failures === 0 ? 'all ' + checked + ' table check(s) passed' : failures + ' check(s) FAILED'))
process.exit(failures === 0 ? 0 : 1)


