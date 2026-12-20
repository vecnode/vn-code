/**
 * dsh-gridcraft — the engine.
 *
 * GridCraft's own contract is the API: `gridcraft-cli run --cmd 'id={json}'`
 * edits a workbook through stable command ids, `cat`/`info` read it and
 * `convert` writes xlsx/csv/tsv/json/html/pdf. This row drives that contract
 * through argv arrays, never a shell.
 *
 * OUTPUTS ARE SCOPED: `--out`, `convert` outputs and inputs must resolve inside
 * the session workspace or a root the caller authorised for that call.
 */

import { spawn } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const DEFAULT_TIMEOUT_MS = 180_000
export const MAX_TIMEOUT_MS = 900_000
export const MAX_STREAM_BYTES = 2 * 1024 * 1024

/** A GridCraft command id: `cell.set`, `file.saveAs`, `range.setValues`. */
const COMMAND_ID = /^[a-zA-Z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+$/

function standardPaths(env, platform) {
  const out = []
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || env.ProgramW6432 || 'C:\\Program Files'
    out.push(path.join(programFiles, 'GridCraft', 'gridcraft-cli.exe'))
    if (env['ProgramFiles(x86)']) out.push(path.join(env['ProgramFiles(x86)'], 'GridCraft', 'gridcraft-cli.exe'))
    if (env.LOCALAPPDATA) out.push(path.join(env.LOCALAPPDATA, 'Programs', 'GridCraft', 'gridcraft-cli.exe'))
  } else if (platform === 'darwin') {
    out.push('/Applications/GridCraft.app/Contents/MacOS/gridcraft-cli')
    out.push(path.join(homedir(), 'Applications', 'GridCraft.app', 'Contents', 'MacOS', 'gridcraft-cli'))
  } else {
    out.push('/usr/bin/gridcraft-cli', '/usr/local/bin/gridcraft-cli', path.join(homedir(), '.local', 'bin', 'gridcraft-cli'))
  }
  return out
}

/** Resolve the GridCraft CLI: override, PATH, then its normal install folder. */
export function resolveGridCli(env = process.env, platform = process.platform) {
  const override = env.DSH_GRIDCRAFT_CLI
  if (override && override !== '') {
    return existsSync(override) ? { command: override, source: 'DSH_GRIDCRAFT_CLI' } : { command: '', source: 'missing-override' }
  }
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter((dir) => dir !== '')
  const exts = platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, 'gridcraft-cli' + ext)
      if (!existsSync(candidate)) continue
      try {
        if (statSync(candidate).isFile()) return { command: candidate, source: 'PATH' }
      } catch {
        // skip unreadable entries
      }
    }
  }
  for (const candidate of standardPaths(env, platform)) {
    if (!existsSync(candidate)) continue
    try {
      if (statSync(candidate).isFile()) return { command: candidate, source: 'standard install' }
    } catch {
      // try the next candidate
    }
  }
  return { command: '', source: 'missing' }
}

/** Whether a string is a GridCraft command id. */
export function isCommandId(value) {
  return typeof value === 'string' && value.length <= 100 && COMMAND_ID.test(value)
}

/** Parse `gridcraft-cli commands --json` into `{id, label, params, ...}` rows. */
export function parseCommandCatalog(text) {
  let data
  try {
    data = JSON.parse(String(text ?? ''))
  } catch {
    return []
  }
  if (!Array.isArray(data)) return []
  const rows = []
  for (const item of data) {
    if (item === null || typeof item !== 'object' || typeof item.id !== 'string' || !isCommandId(item.id)) continue
    rows.push({
      id: item.id,
      label: typeof item.label === 'string' ? item.label : '',
      params: typeof item.params === 'string' ? item.params : '',
      menu: Array.isArray(item.menu) ? item.menu.filter((part) => typeof part === 'string') : [],
      shortcut: typeof item.shortcut === 'string' ? item.shortcut : null,
    })
  }
  return rows
}

/** Normalise one `id` / `id=<JSON>` command and validate it before the CLI sees it. */
function commandArg(entry) {
  const text = String(entry)
  const at = text.indexOf('=')
  const id = at === -1 ? text : text.slice(0, at)
  if (!isCommandId(id)) throw new Error('not a GridCraft command id: ' + JSON.stringify(id))
  if (at === -1) return id
  const body = text.slice(at + 1)
  if (body === '') return id
  try {
    JSON.parse(body)
  } catch {
    throw new Error('the argument of ' + id + ' is not JSON: ' + body.slice(0, 120))
  }
  return id + '=' + body
}

/**
 * Build the argv for a run. `--in FILE` opens an existing workbook, `--sample
 * NAME` opens a built-in sample, and no input starts a new empty workbook.
 */
export function buildRunArgs({ commands, file, sample, out, print } = {}) {
  const list = Array.isArray(commands) ? commands : []
  if (list.length > 250) throw new Error('too many commands in one run (250)')
  if (file && sample) throw new Error('use either --in (file) or sample, not both')
  const args = ['run']
  if (sample) args.push('--sample', String(sample))
  if (file) args.push('--in', file)
  for (const entry of list) args.push('--cmd', commandArg(entry))
  if (typeof print === 'string' && print !== '') args.push('--print', print)
  if (out) args.push('--out', out)
  return args
}

/** Build the argv for `convert` (xlsx/csv/tsv/json/html/pdf by out extension). */
export function buildConvertArgs({ file, out, sheet } = {}) {
  if (typeof file !== 'string' || file === '') throw new Error('no workbook given')
  if (typeof out !== 'string' || out === '') throw new Error('no output path given')
  const args = ['convert', file, out]
  if (typeof sheet === 'string' && sheet !== '') args.push('--sheet', sheet)
  return args
}

/** Build the argv for a read: info JSON or cat with optional range/formulas/csv. */
export function buildReadArgs({ file, mode = 'info', sheet, range, formulas = false, csv = false } = {}) {
  if (typeof file !== 'string' || file === '') throw new Error('no workbook given')
  if (!['info', 'cat'].includes(mode)) throw new Error('unknown read mode: ' + String(mode))
  if (mode === 'info') return ['info', file, '--json']
  const args = ['cat', file]
  if (typeof sheet === 'string' && sheet !== '') args.push('--sheet', sheet)
  if (typeof range === 'string' && range !== '') args.push('--range', range)
  if (formulas) args.push('--formulas')
  if (csv) args.push('--csv')
  return args
}

/** Build the argv for a probe. */
export function buildProbeArgs(kind) {
  if (kind === 'version') return ['version']
  if (kind === 'commands') return ['commands', '--json']
  if (kind === 'help') return ['help']
  throw new Error('unknown probe: ' + String(kind))
}

/** The workspace/allowRoot policy, with symlinks resolved first. */
export function assertPathAllowed({ target, workspace, allowRoot, platform = process.platform, realpath = true }) {
  if (typeof target !== 'string' || target.trim() === '') throw new Error('no path given')
  if (!workspace) throw new Error('refused: no session workspace is known, so no path can be scoped')
  const fold = (value) => (platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value))
  const resolveOne = (value) => {
    const absolute = path.resolve(value)
    if (!realpath) return absolute
    try {
      return realpathSync(absolute)
    } catch {
      return absolute
    }
  }
  const inside = (candidate, root) => {
    const a = fold(resolveOne(candidate))
    const b = fold(resolveOne(root))
    return a === b || a.startsWith(b + path.sep)
  }
  if (inside(target, workspace)) return resolveOne(target)
  if (allowRoot && allowRoot !== '' && inside(target, allowRoot)) return resolveOne(target)
  throw new Error(
    'refused: ' +
      path.resolve(target) +
      ' is outside the session workspace (' +
      path.resolve(workspace) +
      '). Use a path inside the workspace, or pass allowRoot for this call.',
  )
}

/** Run one argv array. Never a shell; never a command string. */
export function runGrid(command, args, { timeoutMs = DEFAULT_TIMEOUT_MS, cwd, env = process.env, maxBytes = MAX_STREAM_BYTES } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true, shell: false })
    let stdout = Buffer.alloc(0)
    let stderr = Buffer.alloc(0)
    let timedOut = false
    const collect = (chunk, which) => {
      const current = which === 'out' ? stdout : stderr
      if (current.length >= maxBytes) return
      const room = maxBytes - current.length
      const next = Buffer.concat([current, chunk.subarray(0, room)])
      if (which === 'out') stdout = next
      else stderr = next
    }
    child.stdout.on('data', (chunk) => collect(chunk, 'out'))
    child.stderr.on('data', (chunk) => collect(chunk, 'err'))
    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGKILL')
      } catch {
        // already gone
      }
    }, Math.min(Math.max(1_000, timeoutMs), MAX_TIMEOUT_MS))
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: -1, stdout: '', stderr: String(error && error.message ? error.message : error), timedOut: false })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: typeof code === 'number' ? code : -1, stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8'), timedOut })
    })
  })
}

/** Where new workbooks and exports belong when the caller names neither. */
export function defaultGridPath(workspace, name = 'workbook') {
  return path.join(workspace, 'sheets', name + '.xlsx')
}

/** The settings folder GridCraft documents, for `grid_status` to point at. */
export function settingsDir(env = process.env, platform = process.platform) {
  if (platform === 'win32') return path.join(env.APPDATA ?? path.join(homedir(), 'AppData', 'Roaming'), 'GridCraft')
  if (platform === 'darwin') return path.join(homedir(), 'Library', 'Application Support', 'GridCraft')
  return path.join(env.XDG_CONFIG_HOME ?? path.join(homedir(), '.config'), 'gridcraft')
}
