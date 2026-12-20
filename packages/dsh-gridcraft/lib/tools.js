/**
 * dsh-gridcraft — the five tools.
 *
 * GridCraft's own commands are the API: discovery (`grid_commands`), running a
 * batch (`grid_run`), proof/export (`grid_export`), reading (`grid_read`) and
 * readiness (`grid_status`). Nothing is hardcoded: an id this build does not
 * offer fails at the CLI with its own message, and `grid_commands` is how the
 * model finds one that does.
 */

import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'

import {
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  assertPathAllowed,
  buildConvertArgs,
  buildProbeArgs,
  buildReadArgs,
  buildRunArgs,
  defaultGridPath,
  parseCommandCatalog,
  resolveGridCli,
  runGrid,
  settingsDir,
} from './grid.js'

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
    name: 'grid_status',
    description: [
      'Report whether the GridCraft CLI is installed, its version, and where GridCraft keeps its settings.',
      'Call it before `grid_commands` or `grid_run` when a call fails: a missing CLI is the difference between "the command id is wrong" and "GridCraft is not installed".',
      'It installs nothing. If the CLI is missing it names what to install (GridCraft from ArtCraft, https://getartcraft.com/apps/gridcraft, or its gridcraft-cli) and stops.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        probe: { type: 'boolean', description: 'Run `gridcraft-cli version` (a few hundred ms).' },
      },
    },
    output: OUTPUT,
    presentCall: () => ({ card: 'generic', title: 'GridCraft status', kind: 'other' }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'GridCraft status', content: result && result.text ? result.text : '' }),
    async execute(args) {
      const found = resolveGridCli(env, platform)
      const settings = settingsDir(env, platform)
      if (found.command === '') {
        return refuse(
          [
            'The GridCraft CLI is not installed (no `gridcraft-cli` found).',
            'Install GridCraft / gridcraft-cli from https://getartcraft.com/apps/gridcraft (or its GitHub releases), or point DSH_GRIDCRAFT_CLI at the binary.',
            'This row installs nothing itself: GridCraft is your app, not an engine this package ships.',
          ].join('\n'),
          { found: false },
        )
      }
      const lines = ['GridCraft CLI: ' + found.command + ' (' + found.source + ')', 'settings: ' + settings + (existsSync(settings) ? '' : ' (not created yet)')]
      let version = ''
      if (args.probe === true) {
        const probe = await runGrid(found.command, buildProbeArgs('version'), { env, timeoutMs: 20_000 })
        version = (probe.stdout || probe.stderr).trim().split('\n')[0] ?? ''
        lines.push('version: ' + (version === '' ? '(no answer)' : version))
      }
      lines.push('', 'GridCraft command ids move between builds; `grid_commands` is the source of truth for this one.')
      return { text: lines.join('\n'), view: { ok: true, found: true, command: found.command, version, settings } }
    },
  }

  const commands = {
    name: 'grid_commands',
    description: [
      'List the command ids this GridCraft build offers (`gridcraft-cli commands --json`), with each command\'s label and parameters.',
      'Use a prefix (`cell.`, `range.`, `home.`, `sheet.`) or `search` to keep the list small. The ids are what `grid_run` takes; do not invent one - a command this build does not have fails at the CLI.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        prefix: { type: 'string', description: 'Only ids starting with this prefix, e.g. "cell." or "home.".' },
        search: { type: 'string', description: 'Only ids/labels/parameters containing this text (case-insensitive).' },
        limit: { type: 'number', description: 'How many rows to return. Default 60, at most 300.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'GridCraft commands', kind: 'other', summary: String(args && (args.prefix || args.search) ? args.prefix || args.search : '') }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'GridCraft commands', content: result && result.text ? result.text : '' }),
    async execute(args) {
      const found = resolveGridCli(env, platform)
      if (found.command === '') return refuse('The GridCraft CLI is not installed. Call `grid_status`.')
      if (typeof args.prefix === 'string' && args.prefix !== '' && !/^[a-zA-Z][a-zA-Z0-9._-]{0,60}$/.test(args.prefix)) {
        return refuse('A prefix is letters, digits and dots (e.g. "cell." or "range.").')
      }
      const ran = await runGrid(found.command, buildProbeArgs('commands'), { env, timeoutMs: 60_000 })
      if (ran.code !== 0) return refuse('`gridcraft-cli commands --json` exited with code ' + ran.code + '.\n' + clip(ran.stderr || ran.stdout, 4_000))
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
      if (filtered.length === 0) lines.push('No GridCraft command matches. Try `grid_commands` with no filter, or search for a verb.')
      return { text: lines.join('\n'), view: { ok: true, count: filtered.length, shown: shown.length } }
    },
  }

  const run = {
    name: 'grid_run',
    description: [
      'Create or edit a spreadsheet by running GridCraft commands and saving a workbook in the workspace.',
      '`commands` is a list like `["cell.set={\\"cell\\":\\"A1\\",\\"input\\":\\"Region\\"}", "cell.set={\\"cell\\":\\"B2\\",\\"input\\":\\"=SUM(B1:B3)\\"}"]` - the id first, then its JSON argument after `=`. They run in order in one workbook. Without an input it starts a new workbook; `sample` (budget, sales or grades) starts from GridCraft\'s built-in sample.',
      'To CHANGE an existing workbook pass its `file` path; it is saved back in place unless `out` names another path. Use `grid_read` to inspect it first (info/cat/eval through GridCraft). Discover ids and parameters with `grid_commands`. Paths must resolve inside the workspace (or an allowRoot the user authorised).',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        commands: { type: 'array', items: { type: 'string' }, description: 'GridCraft command ids, each optionally followed by =<JSON>.' },
        file: { type: 'string', description: 'An existing .xlsx/.csv/.tsv/.json workbook inside the workspace to edit.' },
        sample: { type: 'string', description: 'Start from a built-in sample workbook instead of file: budget, sales or grades.' },
        out: { type: 'string', description: 'Workspace-relative output path. Default: the input file, or sheets/workbook.xlsx for a new workbook.' },
        print: { type: 'string', description: 'Optional range to print from the CLI after the batch, e.g. "A1:D20".' },
        allowRoot: { type: 'string', description: 'A folder authorised for THIS call when a path is outside the workspace.' },
        timeoutMs: { type: 'number', description: 'Deadline. Default ' + DEFAULT_TIMEOUT_MS + ', at most ' + MAX_TIMEOUT_MS + '.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'Build a spreadsheet', kind: 'other', summary: String(args && (args.file || args.out || args.sample || '')) }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'GridCraft', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const found = resolveGridCli(env, platform)
      if (found.command === '') return refuse('The GridCraft CLI is not installed. Call `grid_status`.')
      const sessionId = sessionOf(exec)
      const workspace = workspaceOf(ctx, exec, sessionId)
      if (!workspace) return refuse('No session workspace is known, so the workbook has nowhere allowed to go.')
      let inputPath = null
      let outPath
      try {
        if (typeof args.file === 'string' && args.file !== '') {
          inputPath = scopePath(args.file, workspace, args.allowRoot, platform)
          if (!existsSync(inputPath)) return refuse('No such workbook: ' + inputPath + '.')
        }
        const sampleName = typeof args.sample === 'string' && args.sample !== '' ? args.sample : ''
        if (sampleName !== '' && !/^[a-zA-Z0-9_-]{1,40}$/.test(sampleName)) return refuse('sample is a built-in name such as budget, sales or grades.')
        const wanted = typeof args.out === 'string' && args.out !== '' ? args.out : inputPath !== null ? inputPath : defaultGridPath(workspace, sampleName || 'workbook')
        outPath = scopePath(wanted, workspace, args.allowRoot, platform)
      } catch (error) {
        return refuse(messageOf(error))
      }
      let argv
      try {
        argv = buildRunArgs({ commands: args.commands, file: inputPath ?? undefined, sample: typeof args.sample === 'string' && args.sample !== '' ? args.sample : undefined, out: outPath, print: args.print })
      } catch (error) {
        return refuse(messageOf(error))
      }
      try {
        mkdirSync(path.dirname(outPath), { recursive: true })
      } catch (error) {
        return refuse('Could not create the output folder: ' + messageOf(error))
      }
      const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_TIMEOUT_MS
      const result = await runGrid(found.command, argv, { env, cwd: workspace, timeoutMs })
      if (result.timedOut) return refuse('GridCraft did not finish within ' + timeoutMs + ' ms and was killed. Narrow the command batch or raise timeoutMs.')
      if (result.code !== 0) return refuse('GridCraft exited with code ' + result.code + '.\n' + clip(result.stderr || result.stdout, 6_000))
      const exists = existsSync(outPath)
      return {
        text: ['wrote: ' + outPath + (exists ? '' : ' (the CLI did not create it)'), clip(result.stdout || result.stderr, 4_000)].join('\n'),
        view: { ok: true, path: outPath, exists },
      }
    },
  }

  const exporter = {
    name: 'grid_export',
    description: [
      'Convert a workbook in the workspace to xlsx/csv/tsv/json/html/pdf by the output extension (`gridcraft-cli convert <in> <out>`), so a sheet can be read or looked at.',
      'The workbook must be inside the workspace. The output defaults to exports/<name>.html. Pass `sheet` to choose a sheet for csv/html/pdf where the CLI accepts it.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['file'],
      properties: {
        file: { type: 'string', description: 'A workbook path inside the workspace (xlsx, csv, tsv, json, ...).' },
        out: { type: 'string', description: 'Output path, workspace-relative. Default exports/<name>.html. Extension picks the format (xlsx, csv, tsv, json, html, pdf).' },
        sheet: { type: 'string', description: 'Optional sheet name for the conversion.' },
        allowRoot: { type: 'string', description: 'A folder authorised for this call when the workbook or output is outside the workspace.' },
        timeoutMs: { type: 'number', description: 'Deadline. Default ' + DEFAULT_TIMEOUT_MS + ', at most ' + MAX_TIMEOUT_MS + '.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'Export a workbook', kind: 'other', summary: String(args && args.file ? args.file : '') }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Exported workbook', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const found = resolveGridCli(env, platform)
      if (found.command === '') return refuse('The GridCraft CLI is not installed. Call `grid_status`.')
      const sessionId = sessionOf(exec)
      const workspace = workspaceOf(ctx, exec, sessionId)
      if (!workspace) return refuse('No session workspace is known, so no export can be written.')
      const fileWanted = String(args.file ?? '')
      if (fileWanted === '') return refuse('`file` is required.')
      let filePath
      let outPath
      try {
        filePath = scopePath(fileWanted, workspace, args.allowRoot, platform)
        if (!existsSync(filePath)) return refuse('No such workbook: ' + filePath + '.')
        const stem = path.basename(filePath).replace(/\.[^.]+$/, '')
        const outWanted = typeof args.out === 'string' && args.out !== '' ? args.out : path.join('exports', stem + '.html')
        outPath = scopePath(outWanted, workspace, args.allowRoot, platform)
      } catch (error) {
        return refuse(messageOf(error))
      }
      let argv
      try {
        argv = buildConvertArgs({ file: filePath, out: outPath, sheet: args.sheet })
      } catch (error) {
        return refuse(messageOf(error))
      }
      try {
        mkdirSync(path.dirname(outPath), { recursive: true })
      } catch (error) {
        return refuse('Could not create the output folder: ' + messageOf(error))
      }
      const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_TIMEOUT_MS
      const result = await runGrid(found.command, argv, { env, cwd: workspace, timeoutMs })
      if (result.timedOut) return refuse('The export did not finish within ' + timeoutMs + ' ms and was killed.')
      if (result.code !== 0) return refuse('GridCraft exited with code ' + result.code + '.\n' + clip(result.stderr || result.stdout, 6_000))
      const exists = existsSync(outPath)
      return { text: ['wrote: ' + outPath + (exists ? '' : ' (the CLI did not create it)'), clip(result.stdout || result.stderr, 3_000)].join('\n'), view: { ok: true, path: outPath, exists } }
    },
  }

  const reader = {
    name: 'grid_read',
    description: [
      'Read a workbook with GridCraft: `info` (default) returns sheets, used ranges, tables, charts and names as JSON; `cat` returns cell values for a range/sheet (pass formulas to see formulas, csv for CSV text).',
      'Use it before editing so commands target real cells and sheets. `range` is an A1 range such as "A1:D20"; the file must be inside the workspace or an allowRoot.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['file'],
      properties: {
        file: { type: 'string', description: 'A workbook path inside the workspace.' },
        mode: { type: 'string', enum: ['info', 'cat'], description: 'What to read (default info).' },
        sheet: { type: 'string', description: 'For mode cat: sheet name (default active sheet).' },
        range: { type: 'string', description: 'For mode cat: A1 range such as "A1:D20".' },
        formulas: { type: 'boolean', description: 'For mode cat: show formulas instead of values.' },
        csv: { type: 'boolean', description: 'For mode cat: return CSV.' },
        allowRoot: { type: 'string', description: 'A folder authorised for this call when the workbook is outside the workspace.' },
        timeoutMs: { type: 'number', description: 'Deadline. Default ' + DEFAULT_TIMEOUT_MS + ', at most ' + MAX_TIMEOUT_MS + '.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'Read a workbook', kind: 'other', summary: String(args && args.file ? args.file : '') }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Workbook', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const found = resolveGridCli(env, platform)
      if (found.command === '') return refuse('The GridCraft CLI is not installed. Call `grid_status`.')
      const sessionId = sessionOf(exec)
      const workspace = workspaceOf(ctx, exec, sessionId)
      if (!workspace) return refuse('No session workspace is known, so no workbook can be read.')
      let filePath
      let argv
      try {
        filePath = scopePath(String(args.file ?? ''), workspace, args.allowRoot, platform)
        if (!existsSync(filePath)) return refuse('No such workbook: ' + filePath + '.')
        argv = buildReadArgs({ file: filePath, mode: typeof args.mode === 'string' ? args.mode : 'info', sheet: args.sheet, range: args.range, formulas: args.formulas === true, csv: args.csv === true })
      } catch (error) {
        return refuse(messageOf(error))
      }
      const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_TIMEOUT_MS
      const result = await runGrid(found.command, argv, { env, cwd: workspace, timeoutMs })
      if (result.timedOut) return refuse('GridCraft did not finish within ' + timeoutMs + ' ms and was killed.')
      if (result.code !== 0) return refuse('GridCraft exited with code ' + result.code + '.\n' + clip(result.stderr || result.stdout, 6_000))
      return { text: clip(result.stdout || result.stderr, 24_000), view: { ok: true, path: filePath, mode: typeof args.mode === 'string' ? args.mode : 'info' } }
    },
  }

  return [status, commands, run, exporter, reader]
}
