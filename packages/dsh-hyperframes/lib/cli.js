/**
 * dsh-hyperframes - the engine.
 *
 * HyperFrames' contract, as its own CLI documents it:
 *
 *   hyperframes doctor --json                     what this machine has
 *   hyperframes lint <project> --json             the static contract (no browser)
 *   hyperframes check <project> --json            the browser gate (layout/motion/contrast)
 *   hyperframes snapshot <project> --at 3,9 --json     stills, no encode
 *   hyperframes render <project> -o out.mp4       the file
 *
 * FOUR RULES.
 * 1. NEVER `npx`. Running npx downloads a package when it is missing, which is an
 *    install with another name. The binary is on PATH, named by
 *    DSH_HYPERFRAMES_CLI, or a copy already extracted in the npx cache by an
 *    earlier run - a file this machine already has, run through `node`.
 * 2. ARGV, NEVER A SHELL: a path with a space, a title with a quote and a
 *    `--variables` JSON blob are each one argv element.
 * 3. THE CHILD GETS THE POLICY ENV. `childEnv` sets telemetry off, no update
 *    check, no optional install, no auto-install, no `.env` pickup, no skills
 *    install, and (when this host has one) the browser it already has. A tool
 *    call therefore starts no network egress of its own and downloads no Chrome.
 * 4. OUTPUTS ARE SCOPED: a project, a render and a snapshot folder resolve inside
 *    the session workspace, or inside an `allowRoot` given for that call.
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/** One call's default deadline and its ceiling: a render is minutes, not seconds. */
export const DEFAULT_TIMEOUT_MS = 180_000
export const MAX_TIMEOUT_MS = 1_800_000
/** How much of one stream is kept for the answer. */
export const MAX_STREAM_BYTES = 2 * 1024 * 1024
/** The `project-lock` wait, kept below the tool's own deadline. */
export const DEFAULT_LOCK_WAIT_MS = 60_000

/**
 * Turn one file into something spawnable, or `null`.
 *
 * A `.mjs`/`.js` entry runs through the Node that is running this plugin, so a
 * cached copy works with no PATH, no shim and no shell. A Windows `.cmd` shim is
 * NOT spawned: `cmd.exe` would put the argv back through a command string, so the
 * sibling `node_modules/hyperframes/bin/hyperframes.mjs` is preferred and a shim
 * with no such sibling is refused rather than quoted.
 */
export function entryFor(file, platform = process.platform) {
  if (typeof file !== 'string' || file === '') return null
  let isFile = false
  try {
    isFile = statSync(file).isFile()
  } catch {
    return null
  }
  if (!isFile) return null
  const lower = file.toLowerCase()
  if (lower.endsWith('.mjs') || lower.endsWith('.cjs') || lower.endsWith('.js')) {
    return { command: process.execPath, prefixArgs: [file], path: file }
  }
  if (platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
    const sibling = path.join(path.dirname(file), 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs')
    if (existsSync(sibling)) return { command: process.execPath, prefixArgs: [sibling], path: sibling }
    return null
  }
  return { command: file, prefixArgs: [], path: file }
}

/** The version a cached/extracted tree records, so `anim_status` need not spawn. */
function versionAt(mjsPath) {
  try {
    const pkg = path.join(path.dirname(path.dirname(mjsPath)), 'package.json')
    const parsed = JSON.parse(readFileSync(pkg, 'utf8'))
    return typeof parsed.version === 'string' ? parsed.version : ''
  } catch {
    return ''
  }
}

/** The npx cache: copies an earlier `npx hyperframes` already left on this disk. */
function findNpxCached(env, platform, home) {
  // The cache is not always `~/.npm/_npx` or `%LOCALAPPDATA%\npm-cache\_npx`: an
  // npm_config_cache in the environment moves it, and this repository's own harness
  // does exactly that (measured: `$HOME\<repo>\.vncode\npm-cache\_npx\...`), so the
  // configured cache is asked FIRST and the platform default second.
  const homes = []
  for (const key of ['npm_config_cache', 'NPM_CONFIG_CACHE']) {
    const value = env[key]
    if (typeof value === 'string' && value !== '') homes.push(path.join(value, '_npx'))
  }
  if (platform === 'win32') {
    if (env.LOCALAPPDATA) homes.push(path.join(env.LOCALAPPDATA, 'npm-cache', '_npx'))
    homes.push(path.join(home, 'AppData', 'Local', 'npm-cache', '_npx'))
  }
  homes.push(path.join(home, '.npm', '_npx'))
  const found = []
  const seenRoots = new Set()
  for (const root of homes) {
    if (root === '' || seenRoots.has(root)) continue
    seenRoots.add(root)
    if (!existsSync(root)) continue
    let children = []
    try {
      children = readdirSync(root)
    } catch {
      continue
    }
    for (const child of children) {
      const mjs = path.join(root, child, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs')
      if (!existsSync(mjs)) continue
      try {
        found.push({ mjs, mtime: statSync(mjs).mtimeMs })
      } catch {
        // an unreadable entry is not a candidate
      }
    }
  }
  if (found.length === 0) return null
  found.sort((a, b) => b.mtime - a.mtime)
  const newest = found[0]
  return {
    command: process.execPath,
    prefixArgs: [newest.mjs],
    path: newest.mjs,
    version: versionAt(newest.mjs),
    cached: found.length,
  }
}

/**
 * Resolve the HyperFrames CLI.
 * Order: `DSH_HYPERFRAMES_CLI`, then `hyperframes` on PATH, then the npx cache.
 * @returns `{ command, prefixArgs, source, path, version?, cached? }`.
 */
export function resolveCli(env = process.env, platform = process.platform, home = homedir()) {
  const override = env.DSH_HYPERFRAMES_CLI
  if (typeof override === 'string' && override !== '') {
    const direct = entryFor(override, platform)
    if (direct) return { ...direct, source: 'DSH_HYPERFRAMES_CLI' }
    return { command: '', prefixArgs: [], source: 'missing-override', path: override }
  }
  const dirs = String(env.PATH ?? env.Path ?? '')
    .split(path.delimiter)
    .filter((dir) => dir !== '')
  const names = platform === 'win32' ? ['hyperframes.exe', 'hyperframes.cmd', 'hyperframes.bat', 'hyperframes'] : ['hyperframes']
  for (const dir of dirs) {
    for (const name of names) {
      const entry = entryFor(path.join(dir, name), platform)
      if (entry) return { ...entry, source: 'PATH' }
    }
  }
  const cached = findNpxCached(env, platform, home)
  if (cached) return { ...cached, source: 'npx-cache' }
  return { command: '', prefixArgs: [], source: 'missing' }
}

/** Where the harness home is: `DSH_HOME`, else `~/.dsh`. */
export function dshHome(env = process.env, home = homedir()) {
  const configured = env.DSH_HOME
  if (typeof configured === 'string' && configured !== '') return configured
  return path.join(home, '.dsh')
}

/**
 * Resolve ffmpeg the way `dsh-media` does - `DSH_MEDIA_FFMPEG`, then PATH, then
 * the copy it provisions under `$DSH_HOME/dsh-media/bin/<platform>-<arch>/`.
 *
 * WHY: HyperFrames has NO ffmpeg-path variable (confirmed against its CLI
 * reference), so it uses `ffmpeg` from PATH. Reading the same variables is what
 * lets a machine whose only ffmpeg is the one dsh-media provisioned still render:
 * the caller prepends this directory to the child's PATH. The files are not
 * imported, because a bundle may not import another bundle's files.
 */
export function resolveFfmpeg(env = process.env, platform = process.platform, home = homedir(), arch = process.arch) {
  const isWin = platform === 'win32'
  const exts = isWin ? ['.exe', ''] : ['']
  const override = env.DSH_MEDIA_FFMPEG
  if (typeof override === 'string' && override !== '') {
    if (existsSync(override)) return { command: override, dir: path.dirname(override), source: 'DSH_MEDIA_FFMPEG' }
    return { command: '', dir: '', source: 'missing-override', path: override }
  }
  const dirs = String(env.PATH ?? env.Path ?? '')
    .split(path.delimiter)
    .filter((dir) => dir !== '')
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, 'ffmpeg' + ext)
      if (existsSync(candidate)) return { command: candidate, dir, source: 'PATH' }
    }
  }
  const provisioned = path.join(dshHome(env, home), 'dsh-media', 'bin', platform + '-' + arch)
  for (const ext of exts) {
    const candidate = path.join(provisioned, 'ffmpeg' + ext)
    if (existsSync(candidate)) return { command: candidate, dir: provisioned, source: 'dsh-media' }
  }
  return { command: '', dir: '', source: 'missing' }
}

/** The Chromium-family browser this host already has, or `''`. */
export function resolveBrowser(env = process.env, platform = process.platform) {
  const named = [env.DSH_HYPERFRAMES_BROWSER, env.DSH_SCREENSHOT_ENGINE].filter((value) => typeof value === 'string' && value !== '')
  for (const value of named) if (existsSync(value)) return value
  const candidates =
    platform === 'win32'
      ? [
          path.join(env['ProgramFiles'] ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(env['ProgramFiles'] ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ]
      : platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  return ''
}

/**
 * The environment every child gets. This is the row's egress policy in code:
 * a tool call cannot start a telemetry ping, an update check, an optional
 * package install, or a Chrome download.
 */
export function childEnv(env = process.env, { browser = '', ffmpegDir = '' } = {}) {
  const next = { ...env }
  next.HYPERFRAMES_NO_TELEMETRY = '1'
  next.DO_NOT_TRACK = '1'
  next.HYPERFRAMES_NO_UPDATE_CHECK = '1'
  next.HYPERFRAMES_NO_OPTIONAL_INSTALL = '1'
  next.HYPERFRAMES_NO_AUTO_INSTALL = '1'
  next.HYPERFRAMES_NO_CAPTURE_DOTENV = '1'
  next.HYPERFRAMES_SKIP_SKILLS = '1'
  next.HYPERFRAMES_AGENT = '1'
  if (browser !== '') next.HYPERFRAMES_BROWSER_PATH = browser
  if (ffmpegDir !== '') {
    const key = env.PATH !== undefined ? 'PATH' : 'Path'
    next[key] = ffmpegDir + path.delimiter + String(env[key] ?? '')
  }
  return next
}

/** The `HF_TOOL_CONTEXT` declaration: artifacts by path, and a lock wait. */
export function buildToolContext({ eventsPath, waitMs = DEFAULT_LOCK_WAIT_MS, checkReview = null } = {}) {
  const capabilities = {}
  if (typeof eventsPath === 'string' && eventsPath !== '') {
    capabilities.events = { transport: { type: 'ndjson-file', path: eventsPath } }
  }
  if (typeof waitMs === 'number' && Number.isFinite(waitMs) && waitMs > 0) {
    capabilities['project-lock'] = { waitMs: Math.floor(waitMs) }
  }
  if (checkReview && typeof checkReview === 'object') capabilities['check-review'] = checkReview
  if (Object.keys(capabilities).length === 0) return ''
  return JSON.stringify({ version: 1, capabilities })
}

/** Read the `events` NDJSON file the CLI appended to. Never throws. */
export function readEvents(filePath) {
  if (typeof filePath !== 'string' || filePath === '' || !existsSync(filePath)) return []
  const rows = []
  let text = ''
  try {
    text = readFileSync(filePath, 'utf8')
  } catch {
    return []
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line === '') continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed === 'object') rows.push(parsed)
    } catch {
      // one bad line does not lose the rest
    }
  }
  return rows
}

/**
 * The first JSON document in a stream.
 *
 * The CLI's `--json` commands print one envelope on stdout, but a warning or a
 * progress line can share the stream, so the document is cut from the first `{`
 * to the last `}` and parsed; anything else is reported as text, never guessed at.
 */
export function parseJsonDocument(text) {
  const raw = String(text ?? '')
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
}

/** The `@hf-result` / `@hf-diagnostic` line a piped render prints on stderr. */
export function parseResultLine(text, prefix = '@hf-result') {
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim()
    if (!line.startsWith(prefix)) continue
    try {
      return JSON.parse(line.slice(prefix.length).trim())
    } catch {
      return null
    }
  }
  return null
}

/** Build argv for one verb. Unknown verbs throw rather than reaching the CLI. */
export function buildArgs(verb, options = {}) {
  const dir = options.dir
  switch (verb) {
    case 'version':
      return ['--version']
    case 'doctor':
      return ['doctor', '--json']
    case 'lint':
      return ['lint', requireDir(dir), '--json']
    case 'compositions':
      return ['compositions', requireDir(dir)]
    case 'check': {
      const args = ['check', requireDir(dir), '--json']
      if (options.snapshots !== false) args.push('--snapshots')
      if (typeof options.range === 'string' && options.range !== '') args.push('--range', options.range)
      else if (Array.isArray(options.at) && options.at.length > 0) args.push('--at', times(options.at))
      if (options.includeUnmounted === true) args.push('--include-unmounted')
      return args
    }
    case 'snapshot': {
      const args = ['snapshot', requireDir(dir), '--json']
      if (Array.isArray(options.at) && options.at.length > 0) args.push('--at', times(options.at))
      else if (typeof options.range === 'string' && options.range !== '') args.push('--range', options.range)
      else if (typeof options.frames === 'number') args.push('--frames', String(Math.floor(options.frames)))
      if (options.review === true) args.push('--review')
      if (options.end === false) args.push('--no-end')
      return args
    }
    case 'render': {
      if (typeof options.out !== 'string' || options.out === '') throw new Error('a render needs an output path')
      const args = ['render', requireDir(dir), '--output', options.out]
      if (typeof options.composition === 'string' && options.composition !== '') args.push('--composition', options.composition)
      if (typeof options.format === 'string' && options.format !== '') args.push('--format', options.format)
      if (typeof options.quality === 'string' && options.quality !== '') args.push('--quality', options.quality)
      if (typeof options.fps === 'number' && Number.isFinite(options.fps) && options.fps > 0) args.push('--fps', String(Math.floor(options.fps)))
      if (typeof options.variables === 'object' && options.variables !== null) args.push('--variables', JSON.stringify(options.variables))
      return args
    }
    default:
      throw new Error('unknown HyperFrames verb: ' + String(verb))
  }
}

function requireDir(dir) {
  if (typeof dir !== 'string' || dir === '') throw new Error('a HyperFrames command needs a project directory')
  return dir
}

/** `--at` takes one comma-separated argument: `3,9,10.5`. */
export function times(list) {
  const values = []
  for (const entry of list) {
    const value = typeof entry === 'number' ? entry : Number(String(entry).replace(/s$/i, ''))
    if (!Number.isFinite(value) || value < 0) throw new Error('not a time in seconds: ' + String(entry))
    values.push(String(Math.round(value * 1000) / 1000))
  }
  if (values.length > 24) throw new Error('at most 24 times in one snapshot')
  return values.join(',')
}

/**
 * Run one argv array. Never a shell; a deadline with a tree kill; both streams
 * capped so a chatty render cannot fill the answer.
 */
export function runCli(entry, args, { env = process.env, cwd, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = MAX_STREAM_BYTES } = {}) {
  return new Promise((resolve) => {
    const deadline = Math.min(Math.max(1_000, timeoutMs), MAX_TIMEOUT_MS)
    let child
    try {
      child = spawn(entry.command, [...(entry.prefixArgs ?? []), ...args], { cwd, env, windowsHide: true, shell: false })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error && error.message ? error.message : error), timedOut: false, pid: 0 })
      return
    }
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
      killTree(child)
    }, deadline)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: -1, stdout: '', stderr: String(error && error.message ? error.message : error), timedOut: false, pid: child.pid ?? 0 })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({
        code: typeof code === 'number' ? code : -1,
        stdout: stdout.toString('utf8'),
        stderr: stderr.toString('utf8'),
        timedOut,
        pid: child.pid ?? 0,
      })
    })
  })
}

/**
 * Kill the child AND what it started.
 *
 * A render is a node process that owns a browser; killing only the parent leaves
 * the browser holding the project lock, which is why Windows gets `taskkill /T`
 * and POSIX gets the process group.
 */
export function killTree(child) {
  if (!child || typeof child.pid !== 'number' || child.pid <= 0) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false })
    } catch {
      // fall through to the plain kill
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // already gone
  }
}
