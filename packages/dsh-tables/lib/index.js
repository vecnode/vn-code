/**
 * dsh-tables — the row.
 *
 * One capability: turn a table SPEC into the four artifacts a paper needs (LaTeX,
 * Markdown, DOCX, CSV) plus a PNG of the LaTeX actually setting, and say which
 * rung it reached. Host-only: no route, no browser half, no tab - a table is a
 * file that goes into a document, and the document is where a person looks at it.
 *
 * Two tools, because a table has two verbs: write one, read one back.
 *
 *   table_write  spec in, files out, rung stated
 *   table_read   what tables this workspace holds, or one table's spec and build
 *
 * Nothing is installed and nothing reaches the network: the one child process is
 * the TeX engine (and `pdftoppm` for the preview), argv-only, with MiKTeX's
 * on-demand installer disabled so a missing package fails instead of downloading.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { buildTable, typesetTable } from './build.js'
import { parseTable } from './spec.js'

export const name = 'dsh-tables'

/** Services this row waits for: the tool registry only. */
export const inject = ['tools']

/** What this row offers, for the README and the package check. */
export const CAPABILITIES = {
  tools: ['table_write', 'table_read'],
  formats: ['tex', 'md', 'csv', 'docx', 'png'],
  rungs: ['t0-spec', 't1-grid', 't2-data', 't3-typeset', 't4-drawn'],
  notBuilt: ['a table editor', 'a spreadsheet import', 'a PDF of the whole paper', 'anything that reaches the network'],
}

/** The one skill, as a file beside this module. */
export const SKILL_FILES = [{ name: 'paper-tables', file: '../skills/paper-tables/SKILL.md' }]

/** One source's ceiling. A table is a document, not a dataset dump. */
export const MAX_SOURCE_BYTES = 256 * 1024

/** The formats `table_write` can produce. */
const FORMATS = ['tex', 'md', 'csv', 'docx', 'png']

/** The folder a table lands in, relative to the workspace. */
const ROOT = 'tables'

/** Split a skill file's frontmatter from its body. */
export function parseSkillFile(text) {
  const raw = String(text ?? '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (!match) return { meta: {}, content: raw.trim() }
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (pair) meta[pair[1]] = pair[2].replace(/^["']|["']$/g, '')
  }
  return { meta, content: raw.slice(match[0].length).trim() }
}

/** A slug a folder name and a LaTeX label can both carry. */
export function slugify(value) {
  const slug = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug.length > 0 ? slug : 'table'
}

/** The conversation's workspace root, or null. */
function workspaceOf(exec) {
  const session = exec && exec.agent && exec.agent.session
  const cwd = session && session.header && typeof session.header.cwd === 'string' ? session.header.cwd : session && typeof session.cwd === 'string' ? session.cwd : null
  return cwd && cwd.length > 0 ? path.resolve(cwd) : null
}

/** Resolve a folder inside the workspace, refusing anything that escapes it. */
function resolveInside(workspace, folder) {
  const target = path.resolve(workspace, folder)
  const relative = path.relative(workspace, target)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw Object.assign(new Error('`out` must be a relative folder inside the workspace, without "..": ' + folder), { code: 'BAD_PATH' })
  }
  return target
}

/** A file's size, or null. */
function sizeOf(file) {
  try {
    return statSync(file).size
  } catch (error) {
    return null
  }
}

/** The model-facing summary of one build. */
function summaryText(id, folder, built, written, relativeFolder) {
  const lines = []
  lines.push('Table "' + id + '" — ' + built.status + ', rung ' + built.rung + '.')
  if (built.rung === 't4-drawn') lines.push('It compiled with pdflatex and was rasterised: the PNG is what LaTeX actually set, not a preview of the spec.')
  else if (built.rung === 't3-typeset') lines.push('It compiled with pdflatex; there is no rasteriser (pdftoppm) on this host, so there is no PNG.')
  else lines.push('It was NOT compiled: ' + ((built.typeset && built.typeset.text) || 'no TeX engine is available here. The LaTeX is written and unverified.'))
  const grid = built.grid
  lines.push(
    grid.columnCount +
      ' columns × ' +
      grid.rows.length +
      ' rows' +
      (built.grid.marks.size > 0 ? ', ' + built.grid.marks.size + ' best-value mark(s)' : '') +
      (built.spec.groups.length > 0 ? ', ' + built.spec.groups.length + ' row group(s)' : '') +
      '.',
  )
  lines.push('Written to ' + relativeFolder + ':')
  for (const file of written) lines.push('  ' + file.name + '  ' + file.bytes + ' bytes')
  if (built.pages && built.pages > 1) lines.push('The compiled table is ' + built.pages + ' pages wide — it will not fit a column as it stands.')
  for (const diagnostic of built.diagnostics ?? []) lines.push('  - ' + diagnostic.text)
  if ((built.warnings ?? []).length > 0) {
    lines.push('Advisory (the table is valid — fix these only if they are wrong):')
    for (const warning of built.warnings) lines.push('  ! ' + warning.text)
  }
  lines.push('Open ' + path.join(relativeFolder, 'table.png') + ' to look at it, or ' + path.join(relativeFolder, 'table.tex') + ' to include it.')
  return lines.join('\n')
}

/**
 * Register the tools.
 *
 * @param deps - `{ log }`.
 * @returns the tool definitions.
 */
export function buildTools(deps) {
  const log = deps.log
  const write = {
    name: 'table_write',
    description: [
      'Create or replace ONE table from a JSON spec and typeset it to the four artifacts a paper needs: LaTeX (booktabs), Markdown, DOCX and CSV — plus a PNG of the LaTeX actually setting.',
      '',
      'The spec is `{ "table": {...}, "columns": [...], "groups": [...], "rows": [...] }`. Columns carry a `group`, so the header spans are DERIVED, never written by hand. A column with `"best": "max"` bolds the winner of that column INSIDE each row group (a 2B family and an 8B family are separate races). `rowSpan` merges a cell down, `span` merges it across, `emphasis: "total"` bolds the whole row.',
      '',
      'The answer states the rung it reached: t0-spec (parsed), t1-grid (every row covers the header), t2-data (numbers formatted, best marks resolved), t3-typeset (pdflatex compiled it), t4-drawn (a PNG exists). A table that did not compile is an error with the compiler\'s own line.',
      '',
      'Files land in `tables/<id>/` unless `out` names another workspace-relative folder: spec.json, table.tex, table.md, table.csv, table.docx, table.png (and table.pdf when TeX is there).',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        source: { type: 'string', description: 'The JSON table spec.' },
        id: { type: 'string', description: 'Folder name and default LaTeX label; lower-case letters, digits and dashes. Defaults to table.id, then the caption, then "table".' },
        out: { type: 'string', description: 'Workspace-relative folder to write into. Default: tables/<id>/.' },
        formats: { type: 'array', items: { type: 'string', enum: FORMATS }, description: 'Which artifacts to write. Default: all of them.' },
        preview: { type: 'boolean', description: 'Compile and rasterise a PNG. Default true; ignored when no TeX engine is installed.' },
      },
      required: ['source'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          id: { type: 'string' },
          status: { type: 'string' },
          rung: { type: 'string' },
          files: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, bytes: { type: 'integer' } }, required: ['name', 'bytes'] } },
          diagnostics: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string' }, text: { type: 'string' } }, required: ['kind', 'text'] } },
        },
        required: ['text', 'status', 'rung'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    presentCall: (args) => ({ card: 'generic', title: 'Write table' + (args && args.id ? ' "' + args.id + '"' : ''), kind: 'other' }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Table ' + (result.meta && result.meta.id ? '"' + result.meta.id + '" ' : '') + (result.meta ? result.meta.status : ''), content: result.content }),
    async execute(args, exec) {
      const source = String(args.source ?? '')
      if (Buffer.byteLength(source, 'utf8') > MAX_SOURCE_BYTES) {
        throw Object.assign(new Error('The table spec is larger than ' + Math.round(MAX_SOURCE_BYTES / 1024) + ' KiB.'), { code: 'TOO_LARGE' })
      }
      const built = buildTable(source)
      if (!built.ok) {
        const lines = ['Table NOT built: ' + built.status + ' at ' + built.rung + '.', 'Fix these and write again:']
        for (const diagnostic of built.diagnostics) lines.push('  - ' + diagnostic.text)
        return { text: lines.join('\n'), status: built.status, rung: built.rung, files: [], diagnostics: built.diagnostics }
      }
      const workspace = workspaceOf(exec)
      if (!workspace) throw Object.assign(new Error('This conversation has no workspace to write the table into.'), { code: 'NO_WORKSPACE' })
      const id = slugify(typeof args.id === 'string' && args.id.length > 0 ? args.id : built.spec.table.id ?? built.spec.table.caption ?? 'table')
      const folder = typeof args.out === 'string' && args.out.length > 0 ? resolveInside(workspace, args.out) : path.join(workspace, ROOT, id)
      await mkdir(folder, { recursive: true })

      const wanted = new Set(Array.isArray(args.formats) && args.formats.length > 0 ? args.formats.filter((format) => FORMATS.includes(format)) : FORMATS)
      const final = wanted.has('tex') ? await typesetTable(built, { signal: exec.signal, raster: wanted.has('png') }) : built
      const written = []
      const put = async (fileName, bytes) => {
        if (bytes === null || bytes === undefined) return
        await writeFile(path.join(folder, fileName), bytes)
        written.push({ name: fileName, bytes: Buffer.byteLength(bytes) })
      }
      await put('spec.json', JSON.stringify(JSON.parse(source), null, 2) + '\n')
      if (wanted.has('tex')) await put('table.tex', final.tex)
      if (wanted.has('md')) await put('table.md', final.markdown)
      if (wanted.has('csv')) await put('table.csv', final.csv)
      if (wanted.has('docx')) await put('table.docx', final.docx)
      if (wanted.has('tex') && final.pdf) await put('table.pdf', final.pdf)
      if (wanted.has('png') && final.png) await put('table.png', final.png)
      const build = {
        id,
        rung: final.rung,
        status: final.status,
        at: new Date().toISOString(),
        caption: final.spec.table.caption,
        columns: final.grid.columnCount,
        rows: final.grid.rows.length,
        formats: written.map((file) => path.extname(file.name).slice(1)),
        pages: final.pages ?? null,
      }
      await writeFile(path.join(folder, 'build.json'), JSON.stringify(build, null, 2) + '\n')
      const relative = path.relative(workspace, folder).split(path.sep).join('/') || '.'
      log.info('table "' + id + '" written at ' + relative + ' (' + final.rung + ')')
      return {
        text: summaryText(id, folder, final, written, relative),
        id,
        status: final.status,
        rung: final.rung,
        files: written,
        diagnostics: final.diagnostics ?? [],
      }
    },
  }

  const read = {
    name: 'table_read',
    description: [
      'Read the tables in this workspace, or one table\'s spec and last build.',
      'Without `id`: every folder under `tables/` that holds a spec, with its caption, size, rung and files.',
      'With `id`: the spec JSON and the build receipt, so a table can be edited without re-deriving it from scratch. Read before rewriting one.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'The table folder name. Omit to list.' },
        out: { type: 'string', description: 'List a different workspace-relative folder than tables/.' },
        includeSource: { type: 'boolean', description: 'With `id`, pass false for the receipt only. Default true.' },
      },
    },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' }, id: { type: 'string' }, rung: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    presentCall: (args) => ({ card: 'generic', title: 'Read table' + (args && args.id ? ' "' + args.id + '"' : ''), kind: 'other' }),
    async execute(args, exec) {
      const workspace = workspaceOf(exec)
      if (!workspace) throw Object.assign(new Error('This conversation has no workspace.'), { code: 'NO_WORKSPACE' })
      const base = typeof args.out === 'string' && args.out.length > 0 ? resolveInside(workspace, args.out) : path.join(workspace, ROOT)
      if (typeof args.id === 'string' && args.id.length > 0) {
        const id = slugify(args.id)
        const folder = path.join(base, id)
        if (!existsSync(path.join(folder, 'spec.json'))) return { text: 'No table "' + id + '" in ' + path.relative(workspace, base) + '.', id }
        const build = existsSync(path.join(folder, 'build.json')) ? JSON.parse(readFileSync(path.join(folder, 'build.json'), 'utf8')) : null
        const lines = []
        lines.push('Table "' + id + '"' + (build ? ' — ' + build.status + ', rung ' + build.rung : ' (no build receipt)'))
        if (build) lines.push(build.columns + ' columns × ' + build.rows + ' rows; files: ' + (build.formats ?? []).join(', '))
        if (args.includeSource === false) return { text: lines.join('\n'), id, rung: build ? build.rung : undefined }
        lines.push('', await readFile(path.join(folder, 'spec.json'), 'utf8'))
        return { text: lines.join('\n'), id, rung: build ? build.rung : undefined }
      }
      if (!existsSync(base)) return { text: 'No tables yet: ' + path.relative(workspace, base) + ' does not exist.' }
      const entries = readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isDirectory())
      if (entries.length === 0) return { text: 'No tables yet under ' + path.relative(workspace, base) + '.' }
      const lines = ['Tables under ' + path.relative(workspace, base).split(path.sep).join('/') + ':']
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const receipt = path.join(base, entry.name, 'build.json')
        if (!existsSync(receipt)) continue
        try {
          const build = JSON.parse(readFileSync(receipt, 'utf8'))
          lines.push('  ' + entry.name + ' — ' + (build.caption ?? '(no caption)') + ' · ' + build.columns + '×' + build.rows + ' · ' + build.rung + ' · ' + (build.formats ?? []).join('/'))
        } catch (error) {
          lines.push('  ' + entry.name + ' — unreadable build.json')
        }
      }
      return { text: lines.join('\n') }
    },
  }

  return [write, read]
}

/** Register the bundled skill on the skill registry, if there is one. */
export function registerSkills(ctx, log) {
  const skills = typeof ctx.get === 'function' ? ctx.get('skills') : undefined
  if (skills === null || skills === undefined || typeof skills.register !== 'function') {
    log.warn('skill registry unavailable - the bundled table skill was not registered')
    return 0
  }
  let count = 0
  for (const entry of SKILL_FILES) {
    try {
      const file = new URL(entry.file, import.meta.url)
      const filePath = fileURLToPath(file)
      const { meta, content } = parseSkillFile(readFileSync(file, 'utf8'))
      if (content.length === 0) continue
      ctx.effect(
        () =>
          skills.register({
            name: typeof meta.name === 'string' && meta.name.length > 0 ? meta.name : entry.name,
            description: typeof meta.description === 'string' ? meta.description : '',
            whenToUse: typeof meta.whenToUse === 'string' ? meta.whenToUse : undefined,
            content,
            provider: 'dsh-tables',
            source: 'bundled',
            path: filePath,
            resourceBase: { kind: 'directory', path: path.dirname(filePath) },
          }),
        'dsh-tables: skill ' + entry.name,
      )
      count += 1
    } catch (error) {
      log.warn('could not register skill ' + entry.name + ': ' + (error && error.message ? error.message : String(error)))
    }
  }
  return count
}

/**
 * The row.
 *
 * @param ctx - the cordis context.
 */
export function apply(ctx) {
  const log = ctx.logger ? ctx.logger('dsh-tables') : { info() {}, warn() {} }
  registerSkills(ctx, log)
  for (const tool of buildTools({ log })) {
    ctx.effect(() => ctx.tools.register(tool), 'dsh-tables: tool ' + tool.name)
  }
  log.info('active: table_write / table_read · LaTeX, Markdown, DOCX, CSV, PNG · nothing is installed')
}

/** Exported for the tracked checks. */
export const __internals = {
  buildTools,
  buildTable,
  typesetTable,
  parseTable,
  parseSkillFile,
  slugify,
  CAPABILITIES,
}

