/**
 * dsh-wordcraft — the engine.
 *
 * WordCraft's own contract is the API: every action is a command with a stable
 * id, and `wordcraft-cli` runs those commands headlessly, reads a document's
 * text/info/inspect view and converts it to PDF, HTML, Markdown or images.
 *
 * TWO RULES, the same as dsh-deckcraft's:
 * 1. ARGV, NEVER A SHELL: a title, a path or a JSON argument is one argv element.
 * 2. OUTPUTS ARE SCOPED: a save/export must resolve inside the session workspace
 *    or a root the caller authorised for that call. Inputs are checked the same
 *    way, so `file` cannot be a pointer at a document outside that scope.
 */

import { spawn } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const DEFAULT_TIMEOUT_MS = 180_000
export const MAX_TIMEOUT_MS = 900_000
export const MAX_STREAM_BYTES = 2 * 1024 * 1024

/** A wordcraft command id: `file.new`, `text.insert`, `format.allCaps`. */
const COMMAND_ID = /^[a-zA-Z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+$/

function standardPaths(env, platform) {
  const out = []
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || env.ProgramW6432 || 'C:\\Program Files'
    out.push(path.join(programFiles, 'WordCraft', 'wordcraft-cli.exe'))
    if (env['ProgramFiles(x86)']) out.push(path.join(env['ProgramFiles(x86)'], 'WordCraft', 'wordcraft-cli.exe'))
    if (env.LOCALAPPDATA) out.push(path.join(env.LOCALAPPDATA, 'Programs', 'WordCraft', 'wordcraft-cli.exe'))
  } else if (platform === 'darwin') {
    out.push('/Applications/WordCraft.app/Contents/MacOS/wordcraft-cli')
    out.push(path.join(homedir(), 'Applications', 'WordCraft.app', 'Contents', 'MacOS', 'wordcraft-cli'))
  } else {
    out.push('/usr/bin/wordcraft-cli', '/usr/local/bin/wordcraft-cli', path.join(homedir(), '.local', 'bin', 'wordcraft-cli'))
  }
  return out
}

/** Resolve the WordCraft CLI: override, PATH, then its normal install folder. */
export function resolveWordCli(env = process.env, platform = process.platform) {
  const override = env.DSH_WORDCRAFT_CLI
  if (override && override !== '') {
    return existsSync(override) ? { command: override, source: 'DSH_WORDCRAFT_CLI' } : { command: '', source: 'missing-override' }
  }
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter((dir) => dir !== '')
  const exts = platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, 'wordcraft-cli' + ext)
      if (!existsSync(candidate)) continue
      try {
        if (statSync(candidate).isFile()) return { command: candidate, source: 'PATH' }
      } catch {
        // an unreadable PATH entry is not a candidate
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

/** Whether a string is a WordCraft command id. */
export function isCommandId(value) {
  return typeof value === 'string' && value.length <= 100 && COMMAND_ID.test(value)
}

/**
 * Parse `wordcraft-cli commands --json` into `{id, label, params, ...}` rows.
 * The CLI emits a JSON array; anything else is returned as an empty list and
 * the caller falls back to the CLI's own text.
 */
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
      location: typeof item.location === 'string' ? item.location : '',
      mutates: item.mutates === true,
      shortcut: typeof item.shortcut === 'string' ? item.shortcut : '',
    })
  }
  return rows
}

/** Normalise one `id` / `id=<JSON>` command and validate it before the CLI sees it. */
function commandArg(entry) {
  const text = String(entry)
  const at = text.indexOf('=')
  const id = at === -1 ? text : text.slice(0, at)
  if (!isCommandId(id)) throw new Error('not a WordCraft command id: ' + JSON.stringify(id))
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
 * Build the argv for a run: `--cmd` per command, then the save path.
 * With no input file the CLI starts with a blank document unless the batch
 * itself opens one; `file.new` is prepended so `commands:["text.insert=..."]`
 * is enough to create a document.
 */
export function buildRunArgs({ commands, file, save, author, page, scale } = {}) {
  const list = Array.isArray(commands) ? commands.slice() : []
  if (list.length > 250) throw new Error('too many commands in one run (250)')
  if (!file && !list.some((entry) => /^file\.(new|open)(=|$)/.test(String(entry)))) {
    list.unshift('file.new={"template":"blank"}')
  }
  const args = ['run']
  if (file) args.push('--file', file)
  for (const entry of list) args.push('--cmd', commandArg(entry))
  if (author) args.push('--author', String(author))
  if (typeof page === 'number' && Number.isFinite(page) && page > 0) args.push('--page', String(page))
  if (typeof scale === 'number' && Number.isFinite(scale) && scale > 0) args.push('--scale', String(scale))
  if (save) args.push('--save', save)
  return args
}

/** Build the argv for an export: convert for documents/PDF, render for PNG. */
export function buildExportArgs({ file, out, page, scale, markup = false, strict = false } = {}) {
  if (typeof file !== 'string' || file === '') throw new Error('no document given')
  if (typeof out !== 'string' || out === '') throw new Error('no output path given')
  const lower = out.toLowerCase()
  if (lower.endsWith('.png')) {
    const args = ['render', file, out]
    if (typeof page === 'number' && Number.isFinite(page) && page > 0) args.push('--page', String(page))
    if (typeof scale === 'number' && Number.isFinite(scale) && scale > 0) args.push('--scale', String(scale))
    if (strict) args.push('--strict')
    return args
  }
  const args = ['convert', file, out]
  if (markup) args.push('--markup')
  if (strict && lower.endsWith('.pdf')) args.push('--strict')
  return args
}

/** Build the argv for a read: plain text, info JSON, or inspect JSON. */
export function buildReadArgs({ file, mode = 'text' } = {}) {
  if (typeof file !== 'string' || file === '') throw new Error('no document given')
  if (!['text', 'info', 'inspect'].includes(mode)) throw new Error('unknown read mode: ' + String(mode))
  return [mode, file]
}

/** Build the argv for a probe. */
export function buildProbeArgs(kind) {
  if (kind === 'version') return ['--version']
  if (kind === 'commands') return ['commands', '--json']
  if (kind === 'help') return ['--help']
  throw new Error('unknown probe: ' + String(kind))
}

/**
 * The output/input scope. A save, export target, or input file must resolve
 * inside the workspace (or an allowed root). Symlinks are resolved first so a
 * link inside the workspace cannot point outside it.
 */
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
export function runWord(command, args, { timeoutMs = DEFAULT_TIMEOUT_MS, cwd, env = process.env, maxBytes = MAX_STREAM_BYTES } = {}) {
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

/** Where new documents and exports belong when the caller names neither. */
export function defaultWordPath(workspace, name = 'document') {
  return path.join(workspace, 'documents', name + '.docx')
}

/** The settings folder WordCraft documents, for `word_status` to point at. */
export function settingsDir(env = process.env, platform = process.platform) {
  if (platform === 'win32') return path.join(env.APPDATA ?? path.join(homedir(), 'AppData', 'Roaming'), 'WordCraft')
  if (platform === 'darwin') return path.join(homedir(), 'Library', 'Application Support', 'WordCraft')
  return path.join(env.XDG_CONFIG_HOME ?? path.join(homedir(), '.config'), 'wordcraft')
}
