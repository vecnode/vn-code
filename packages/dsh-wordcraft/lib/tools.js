/**
 * dsh-wordcraft — the five tools.
 *
 * WordCraft's own commands are the API: discovery (`word_commands`), running a
 * batch (`word_run`), proof/export (`word_export`), reading (`word_read`) and
 * readiness (`word_status`). Nothing is hardcoded: an id this build does not
 * offer fails at the CLI with its own message, and `word_commands` is how the
 * model finds one that does.
 */

import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'

import {
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  assertPathAllowed,
  buildExportArgs,
  buildProbeArgs,
  buildReadArgs,
  buildRunArgs,
  defaultWordPath,
  parseCommandCatalog,
  resolveWordCli,
  runWord,
  settingsDir,
} from './word.js'

const OUTPUT = {
  schema: {
    type: 'object',
    properties: { text: { type: 'string' }, view: { type: 'object' } },
    required: ['text', 'view'],
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
  presentationMeta: (_args, value) => value.view,
}

const ANSWER_CHARS = 20_000

function clip(text, max = ANSWER_CHARS) {
  const value = String(text === undefined || text === null ? '' : text)
  if (value.length <= max) return value
  return value.slice(0, max) + '\n\u2026 [' + (value.length - max) + ' more characters; the answer is cut]'
}

function messageOf(error) {
  return String(error && error.message ? error.message : error)
}

function sessionOf(exec) {
  const session = exec && exec.agent ? exec.agent.session : undefined
  return session && typeof session.id === 'string' ? session.id : ''
}

function workspaceOf(ctx, exec, sessionId) {
  const header = exec && exec.agent && exec.agent.session ? exec.agent.session.header : undefined
  if (header && typeof header.cwd === 'string' && header.cwd !== '') return header.cwd
  try {
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
    const live = sessions && typeof sessions.get === 'function' && sessionId !== '' ? sessions.get(sessionId) : undefined
    const cwd = live && live.header ? live.header.cwd : undefined
    if (typeof cwd === 'string' && cwd !== '') return cwd
  } catch {
    // fall through
  }
  return ''
}

function refuse(text, view = {}) {
  return { text, view: { ok: false, ...view } }
}

function rootFor(workspace, allowRoot) {
  if (typeof allowRoot !== 'string' || allowRoot === '') return undefined
  return path.isAbsolute(allowRoot) ? allowRoot : path.resolve(workspace, allowRoot)
}

function scopePath(wanted, workspace, allowRoot, platform) {
  const absolute = path.isAbsolute(wanted) ? wanted : path.resolve(workspace, wanted)
  return assertPathAllowed({ target: absolute, workspace, allowRoot: rootFor(workspace, allowRoot), platform })
}

/** Build the tools. @param deps - `{ ctx, env, platform, log }` from the row. */
export function buildTools(deps) {
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const ctx = deps.ctx

  const status = {
    name: 'word_status',
    description: [
      'Report whether the WordCraft CLI is installed, its version, and where WordCraft keeps its settings.',
      'Call it before `word_commands` or `word_run` when a call fails: a missing CLI is the difference between "the command id is wrong" and "WordCraft is not installed".',
      'It installs nothing. If the CLI is missing it names what to install (WordCraft from ArtCraft, https://getartcraft.com/apps/wordcraft, or its wordcraft-cli) and stops.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        probe: { type: 'boolean', description: 'Run `wordcraft-cli --version` (a few hundred ms).' },
      },
    },
    output: OUTPUT,
    presentCall: () => ({ card: 'generic', title: 'WordCraft status', kind: 'other' }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'WordCraft status', content: result && result.text ? result.text : '' }),
    async execute(args) {
      const found = resolveWordCli(env, platform)
      const settings = settingsDir(env, platform)
      if (found.command === '') {
        return refuse(
          [
            'The WordCraft CLI is not installed (no `wordcraft-cli` found).',
            'Install WordCraft / wordcraft-cli from https://getartcraft.com/apps/wordcraft (or its GitHub releases), or point DSH_WORDCRAFT_CLI at the binary.',
            'This row installs nothing itself: WordCraft is your app, not an engine this package ships.',
          ].join('\n'),
          { found: false },
        )
      }
      const lines = ['WordCraft CLI: ' + found.command + ' (' + found.source + ')', 'settings: ' + settings + (existsSync(settings) ? '' : ' (not created yet)')]
      let version = ''
      if (args.probe === true) {
        const probe = await runWord(found.command, buildProbeArgs('version'), { env, timeoutMs: 20_000 })
        version = (probe.stdout || probe.stderr).trim().split('\n')[0] ?? ''
        lines.push('version: ' + (version === '' ? '(no answer)' : version))
      }
      lines.push('', 'WordCraft command ids move between builds; `word_commands` is the source of truth for this one.')
      return { text: lines.join('\n'), view: { ok: true, found: true, command: found.command, version, settings } }
    },
  }

  const commands = {
    name: 'word_commands',
    description: [
      'List the command ids this WordCraft build offers (`wordcraft-cli commands --json`), with each command\'s label and parameters.',
      'Use a prefix (`file.`, `text.`, `format.`, `insert.`) or `search` to keep the list small. The ids are what `word_run` takes; do not invent one - a command this build does not have fails at the CLI.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        prefix: { type: 'string', description: 'Only ids starting with this prefix, e.g. "text." or "format.".' },
        search: { type: 'string', description: 'Only ids/labels/parameters containing this text (case-insensitive).' },
        limit: { type: 'number', description: 'How many rows to return. Default 60, at most 300.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'WordCraft commands', kind: 'other', summary: String(args && (args.prefix || args.search) ? args.prefix || args.search : '') }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'WordCraft commands', content: result && result.text ? result.text : '' }),
    async execute(args) {
      const found = resolveWordCli(env, platform)
      if (found.command === '') return refuse('The WordCraft CLI is not installed. Call `word_status`.')
      if (typeof args.prefix === 'string' && args.prefix !== '' && !/^[a-zA-Z][a-zA-Z0-9._-]{0,60}$/.test(args.prefix)) {
        return refuse('A prefix is letters, digits and dots (e.g. "text." or "format.").')
      }
      const ran = await runWord(found.command, buildProbeArgs('commands'), { env, timeoutMs: 60_000 })
      if (ran.code !== 0) return refuse('`wordcraft-cli commands --json` exited with code ' + ran.code + '.\n' + clip(ran.stderr || ran.stdout, 4_000))
      const rows = parseCommandCatalog(ran.stdout)
      if (rows.length === 0) return { text: clip(ran.stdout, 6_000), view: { ok: true, count: 0 } }
      const prefix = typeof args.prefix === 'string' ? args.prefix : ''
      const search = typeof args.search === 'string' ? args.search.toLowerCase() : ''
      const filtered = rows.filter((row) => {
        if (prefix !== '' && !row.id.startsWith(prefix)) return false
        if (search === '') return true
        return (row.id + ' ' + row.label + ' ' + row.params).toLowerCase().includes(search)
      })
      const limit = Math.max(1, Math.min(300, typeof args.limit === 'number' ? args.limit : 60))
      const shown = filtered.slice(0, limit)
      const lines = shown.map((row) => row.id + (row.label ? '  ' + row.label : '') + (row.params ? '  ' + clip(row.params, 280) : ''))
      if (filtered.length > limit) lines.push('... ' + (filtered.length - limit) + ' more; use a prefix/search or raise limit (max 300)')
      if (filtered.length === 0) lines.push('No WordCraft command matches. Try `word_commands` with no filter, or search for a verb.')
      return { text: lines.join('\n'), view: { ok: true, count: filtered.length, shown: shown.length } }
    },
  }

  const run = {
    name: 'word_run',
    description: [
      'Create or edit a Word document by running WordCraft commands and saving a .docx (or another format by extension) in the workspace.',
      '`commands` is a list like `["text.insert={\\"text\\":\\"Hello\\",\\"paragraphs\\":true}", "format.bold={\\"value\\":true}"]` - the id first, then its JSON argument after `=`. They run in order, in one document. With no `file`, a blank document is created first; use `file.new={"template":"sample|letter|resume|report"}` as the first command for another template.',
      'To CHANGE an existing document pass its `file` path; it is saved back in place unless `save` names another path. Discover ids and their parameters with `word_commands`. Paths must resolve inside the workspace (or an allowRoot the user authorised).',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        commands: { type: 'array', items: { type: 'string' }, description: 'WordCraft command ids, each optionally followed by =<JSON>.' },
        file: { type: 'string', description: 'An existing .docx (or other WordCraft-readable document) inside the workspace to edit.' },
        save: { type: 'string', description: 'Workspace-relative output path. Default: the input file, or documents/document.docx for a new document.' },
        author: { type: 'string', description: 'Name recorded as the author of tracked changes and comments.' },
        page: { type: 'number', description: '1-based page for PNG saves.' },
        scale: { type: 'number', description: 'Pixel scale for PNG saves.' },
        allowRoot: { type: 'string', description: 'A folder authorised for THIS call when a path is outside the workspace.' },
        timeoutMs: { type: 'number', description: 'Deadline. Default ' + DEFAULT_TIMEOUT_MS + ', at most ' + MAX_TIMEOUT_MS + '.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'WordCraft document', kind: 'other', summary: String(args && (args.file || args.save || '')), }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'WordCraft', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const found = resolveWordCli(env, platform)
      if (found.command === '') return refuse('The WordCraft CLI is not installed. Call `word_status`.')
      const sessionId = sessionOf(exec)
      const workspace = workspaceOf(ctx, exec, sessionId)
      if (!workspace) return refuse('No session workspace is known, so the document has nowhere allowed to go.')
      let inputPath = null
      let savePath
      try {
        if (typeof args.file === 'string' && args.file !== '') {
          inputPath = scopePath(args.file, workspace, args.allowRoot, platform)
          if (!existsSync(inputPath)) return refuse('No such document: ' + inputPath + '.')
        }
        const wanted = typeof args.save === 'string' && args.save !== '' ? args.save : inputPath !== null ? inputPath : defaultWordPath(workspace)
        savePath = scopePath(wanted, workspace, args.allowRoot, platform)
      } catch (error) {
        return refuse(messageOf(error))
      }
      let argv
      try {
        argv = buildRunArgs({ commands: args.commands, file: inputPath ?? undefined, save: savePath, author: args.author, page: args.page, scale: args.scale })
      } catch (error) {
        return refuse(messageOf(error))
      }
      try {
        mkdirSync(path.dirname(savePath), { recursive: true })
      } catch (error) {
        return refuse('Could not create the output folder: ' + messageOf(error))
      }
      const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_TIMEOUT_MS
      const result = await runWord(found.command, argv, { env, cwd: workspace, timeoutMs })
      if (result.timedOut) return refuse('WordCraft did not finish within ' + timeoutMs + ' ms and was killed. Narrow the command batch or raise timeoutMs.')
      if (result.code !== 0) return refuse('WordCraft exited with code ' + result.code + '.\n' + clip(result.stderr || result.stdout, 6_000))
      const exists = existsSync(savePath)
      return {
        text: ['saved: ' + savePath + (exists ? '' : ' (the CLI did not create it - check the command ids with `word_commands`)'), clip(result.stdout || result.stderr, 4_000)].join('\n'),
        view: { ok: true, path: savePath, exists },
      }
    },
  }

  const exporter = {
    name: 'word_export',
    description: [
      'Export a Word document from the workspace: PDF/HTML/Markdown/text/RTF by `convert`, or a PNG page by `render`. It is how a document becomes something a person can look at (or a Markdown file to read).',
      'The document must be inside the workspace; `out` defaults to exports/<name>.pdf. PNG supports page (1-based) and scale; PDF/PNG accept strict (fail if anything cannot be drawn) and markup (tracked changes/comments).',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['file'],
      properties: {
        file: { type: 'string', description: 'A WordCraft-readable document inside the workspace (docx, odt, rtf, ...).' },
        out: { type: 'string', description: 'Output path, workspace-relative. Default exports/<name>.pdf. Extension picks the format (pdf, html, md, txt, rtf, png).' },
        page: { type: 'number', description: '1-based page for a PNG export.' },
        scale: { type: 'number', description: 'Pixel scale for a PNG export.' },
        markup: { type: 'boolean', description: 'Show tracked changes and comments in the export.' },
        strict: { type: 'boolean', description: 'Fail if a character cannot be drawn or a picture is missing/undecodable.' },
        allowRoot: { type: 'string', description: 'A folder authorised for this call when the document or output is outside the workspace.' },
        timeoutMs: { type: 'number', description: 'Deadline. Default ' + DEFAULT_TIMEOUT_MS + ', at most ' + MAX_TIMEOUT_MS + '.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'Export a Word document', kind: 'other', summary: String(args && args.file ? args.file : '') }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Exported document', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const found = resolveWordCli(env, platform)
      if (found.command === '') return refuse('The WordCraft CLI is not installed. Call `word_status`.')
      const sessionId = sessionOf(exec)
      const workspace = workspaceOf(ctx, exec, sessionId)
      if (!workspace) return refuse('No session workspace is known, so no export can be written.')
      const fileWanted = String(args.file ?? '')
      if (fileWanted === '') return refuse('`file` is required.')
      let filePath
      let outPath
      try {
        filePath = scopePath(fileWanted, workspace, args.allowRoot, platform)
        if (!existsSync(filePath)) return refuse('No such document: ' + filePath + '.')
        const stem = path.basename(filePath).replace(/\.[^.]+$/, '')
        const outWanted = typeof args.out === 'string' && args.out !== '' ? args.out : path.join('exports', stem + '.pdf')
        outPath = scopePath(outWanted, workspace, args.allowRoot, platform)
      } catch (error) {
        return refuse(messageOf(error))
      }
      let argv
      try {
        argv = buildExportArgs({ file: filePath, out: outPath, page: args.page, scale: args.scale, markup: args.markup === true, strict: args.strict === true })
      } catch (error) {
        return refuse(messageOf(error))
      }
      try {
        mkdirSync(path.dirname(outPath), { recursive: true })
      } catch (error) {
        return refuse('Could not create the output folder: ' + messageOf(error))
      }
      const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_TIMEOUT_MS
      const result = await runWord(found.command, argv, { env, cwd: workspace, timeoutMs })
      if (result.timedOut) return refuse('The export did not finish within ' + timeoutMs + ' ms and was killed.')
      if (result.code !== 0) return refuse('WordCraft exited with code ' + result.code + '.\n' + clip(result.stderr || result.stdout, 6_000))
      const exists = existsSync(outPath)
      return { text: ['wrote: ' + outPath + (exists ? '' : ' (the CLI did not create it)'), clip(result.stdout || result.stderr, 3_000)].join('\n'), view: { ok: true, path: outPath, exists } }
    },
  }

  const reader = {
    name: 'word_read',
    description: [
      'Read a Word document as the agent: `text` gives its plain text, `info` gives pages, words, paragraphs and properties (JSON), `inspect` gives its document structure (JSON).',
      'Read the document before changing it, so a batch of edit commands is aimed at the real paragraphs and styles. The file must be inside the workspace or an allowRoot.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['file'],
      properties: {
        file: { type: 'string', description: 'A WordCraft-readable document inside the workspace.' },
        mode: { type: 'string', enum: ['text', 'info', 'inspect'], description: 'What to read (default text).' },
        allowRoot: { type: 'string', description: 'A folder authorised for this call when the document is outside the workspace.' },
        timeoutMs: { type: 'number', description: 'Deadline. Default ' + DEFAULT_TIMEOUT_MS + ', at most ' + MAX_TIMEOUT_MS + '.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'Read a Word document', kind: 'other', summary: String(args && args.file ? args.file : '') }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Word document', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const found = resolveWordCli(env, platform)
      if (found.command === '') return refuse('The WordCraft CLI is not installed. Call `word_status`.')
      const sessionId = sessionOf(exec)
      const workspace = workspaceOf(ctx, exec, sessionId)
      if (!workspace) return refuse('No session workspace is known, so no document can be read.')
      let filePath
      let argv
      try {
        filePath = scopePath(String(args.file ?? ''), workspace, args.allowRoot, platform)
        if (!existsSync(filePath)) return refuse('No such document: ' + filePath + '.')
        argv = buildReadArgs({ file: filePath, mode: typeof args.mode === 'string' ? args.mode : 'text' })
      } catch (error) {
        return refuse(messageOf(error))
      }
      const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_TIMEOUT_MS
      const result = await runWord(found.command, argv, { env, cwd: workspace, timeoutMs })
      if (result.timedOut) return refuse('WordCraft did not finish within ' + timeoutMs + ' ms and was killed.')
      if (result.code !== 0) return refuse('WordCraft exited with code ' + result.code + '.\n' + clip(result.stderr || result.stdout, 6_000))
      return { text: clip(result.stdout || result.stderr, 24_000), view: { ok: true, path: filePath, mode: typeof args.mode === 'string' ? args.mode : 'text' } }
    },
  }

  return [status, commands, run, exporter, reader]
}
