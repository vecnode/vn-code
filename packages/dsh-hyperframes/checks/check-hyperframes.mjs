/**
 * dsh-hyperframes - the tracked check.
 *
 * WHAT IT PROVES, and what it deliberately cannot:
 *
 * It proves the parts that are this package's own: the resolver (including the
 * `.cmd`-shim trap and the npx-cache fallback), the argv builder, the child env
 * policy, the `HF_TOOL_CONTEXT` declaration, every JSON reader against REAL
 * envelopes captured from hyperframes 0.9.106, the rung ladder, the project
 * template and the scene writer, the six tools' registration, and that each of the
 * three examples still passes `a0-source`.
 *
 * It CANNOT prove a render, because that needs the CLI and a browser. That is the
 * live half: when `hyperframes` is on this machine the examples are linted too, and
 * when it is not the check says so loudly and still passes - the same shape
 * `dsh-deckcraft`'s check uses.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_LOCK_WAIT_MS,
  buildArgs,
  buildToolContext,
  childEnv,
  entryFor,
  parseJsonDocument,
  parseResultLine,
  readEvents,
  resolveBrowser,
  resolveCli,
  resolveFfmpeg,
  runCli,
  times,
} from '../lib/cli.js'
import { addScene, assertInside, captionMarkdown, projectInfo, resolveProject, scaffoldProject, sourceCheck } from '../lib/project.js'
import {
  RUNGS,
  collectFindings,
  formatFinding,
  rungFor,
  rungLine,
  summariseCheck,
  summariseDoctor,
  summariseLint,
  summariseSnapshot,
} from '../lib/report.js'
import { buildTools } from '../lib/tools.js'
import { PLUGIN_VERSION } from '../lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, '..')

let passed = 0
const failures = []
const skipped = []

function ok(condition, label, detail = '') {
  if (condition) {
    passed += 1
    return true
  }
  failures.push(label + (detail === '' ? '' : ' — ' + detail))
  return false
}

function eq(actual, expected, label) {
  return ok(actual === expected, label, 'expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual))
}

function section(title) {
  process.stdout.write('\n' + title + '\n')
}

function skip(label, reason) {
  skipped.push(label + ' — ' + reason)
  process.stdout.write('  SKIP ' + label + ' (' + reason + ')\n')
}

/* ---------------------------------------------------------------- fixtures */
/* Captured from hyperframes 0.9.106 on this machine, not invented. */

const LINT_OK = {
  ok: true,
  errorCount: 0,
  warningCount: 0,
  infoCount: 0,
  findings: [],
  filesScanned: 2,
  unmountedCompositions: [],
  _meta: { version: '0.9.106', updateAvailable: false },
}

const LINT_BAD = {
  ok: false,
  errorCount: 1,
  warningCount: 0,
  infoCount: 0,
  findings: [
    {
      code: 'missing_timeline_registry',
      severity: 'error',
      message: 'Missing `window.__timelines` registration.',
      fixHint: 'Register each composition timeline on `window.__timelines[compositionId]`.',
      file: 'C:\\proj\\index.html',
    },
  ],
  filesScanned: 2,
  unmountedCompositions: [],
  _meta: { version: '0.9.106' },
}

const SNAPSHOT_OK = {
  ok: true,
  outputDir: 'C:\\proj\\.hyperframes\\artifacts\\snapshots\\abc',
  frames: [
    { path: 'C:\\proj\\.hyperframes\\artifacts\\snapshots\\abc\\frame-00-at-1s.png', time: 1 },
    { path: 'C:\\proj\\.hyperframes\\artifacts\\snapshots\\abc\\frame-01-at-3s.png', time: 3 },
  ],
  contactSheets: ['C:\\proj\\.hyperframes\\artifacts\\snapshots\\abc\\contact-sheet.jpg'],
  _meta: { version: '0.9.106' },
}

const DOCTOR_MIXED = {
  ok: false,
  platform: 'win32',
  arch: 'x64',
  checks: [
    { name: 'Node.js', ok: true, detail: 'v22.20.0 (win32 x64)' },
    { name: 'Chrome', ok: true, detail: 'system: C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
    { name: 'FFmpeg', ok: true, detail: 'ffmpeg 2023-06-08 at C:\\ffmpeg\\bin\\ffmpeg.exe' },
    { name: 'FFprobe', ok: true, detail: 'ffprobe 2023-06-08 at C:\\ffmpeg\\bin\\ffprobe.exe' },
    { name: 'whisper-cpp', ok: false, detail: 'Not found (optional — needed for transcription)' },
    { name: 'Docker running', ok: false, detail: 'Not running' },
  ],
  _meta: { version: '0.9.106' },
}

const CHECK_OK = {
  ok: true,
  browserSkipped: false,
  lint: { findings: [] },
  layout: { findings: [] },
  motion: { findings: [] },
  contrast: { findings: [{ code: 'contrast_low', severity: 'error', message: 'text is 3.1:1', selector: '#doc-sub' }] },
  craft: { findings: [] },
  snapshots: [],
  _meta: { version: '0.9.106' },
}

const CHECK_SKIPPED = { ok: false, browserSkipped: true, lint: { findings: [] }, layout: {}, contrast: {}, _meta: { version: '0.9.106' } }

const scratch = mkdtempSync(path.join(tmpdir(), 'dsh-hyperframes-check-'))

/* ---------------------------------------------------------------- 1. the row */

section('the row and its manifest')
{
  const pkg = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'))
  eq(pkg.name, 'dsh-hyperframes', 'package name')
  eq(pkg.version, PLUGIN_VERSION, 'PLUGIN_VERSION is in step with package.json')
  eq(pkg.engines.node, '>=22', 'the Node floor matches the CLI\'s own (>= 22)')
  eq(Object.keys(pkg.dependencies ?? {}).length, 0, 'zero npm dependencies')
  ok(Array.isArray(pkg.files) && pkg.files.includes('examples'), 'the examples ship in the package')
  ok(existsSync(path.join(pkgRoot, 'cordis.patch.yml')), 'the bundle layer exists')
  const patch = readFileSync(path.join(pkgRoot, 'cordis.patch.yml'), 'utf8')
  ok(/id: hyperframes/.test(patch), 'the bundle layer inserts the hyperframes row')
  ok(!/disablesRows:/.test(patch), 'the row disables no core row')
}

/* ---------------------------------------------------------------- 2. resolver */

section('the CLI resolver')
{
  const home = path.join(scratch, 'home')
  mkdirSync(home, { recursive: true })

  const missing = resolveCli({ PATH: '', LOCALAPPDATA: path.join(scratch, 'no-npx') }, 'win32', home)
  eq(missing.command, '', 'no CLI anywhere resolves to an empty command')
  eq(missing.source, 'missing', 'and says so as `missing`')

  const emptyCache = resolveCli({ PATH: '', LOCALAPPDATA: path.join(scratch, 'local-empty') }, 'win32', home)
  eq(emptyCache.source, 'missing', 'an npx cache with no hyperframes in it is not a candidate')

  // The cache this machine's own `npx` writes: %LOCALAPPDATA%\npm-cache\_npx\<hash>\node_modules\hyperframes
  const localApp = path.join(scratch, 'local')
  const hashDir = path.join(localApp, 'npm-cache', '_npx', 'abc123', 'node_modules', 'hyperframes', 'bin')
  mkdirSync(hashDir, { recursive: true })
  writeFileSync(path.join(hashDir, 'hyperframes.mjs'), 'export {}\n', 'utf8')
  writeFileSync(path.join(hashDir, '..', 'package.json'), '{"version":"0.9.107"}', 'utf8')
  const fromCache = resolveCli({ PATH: '', LOCALAPPDATA: localApp }, 'win32', home)
  eq(fromCache.source, 'npx-cache', 'a copy in the npx cache is found')
  eq(fromCache.command, process.execPath, 'and is run through THIS node, never npx')
  ok(typeof fromCache.prefixArgs?.[0] === 'string' && fromCache.prefixArgs[0].endsWith('hyperframes.mjs'), 'with the .mjs as its first argument')
  eq(fromCache.version, '0.9.107', 'and its version read from the tree, without spawning')

  // A redirected cache (npm_config_cache) is asked FIRST: this repository's own
  // harness moves it to <repo>/.vncode/npm-cache, so the platform default is not
  // where an `npx hyperframes` run lands here.
  const redirect = path.join(scratch, 'npmcache')
  const redirectMjs = path.join(redirect, '_npx', 'zzz', 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs')
  mkdirSync(path.dirname(redirectMjs), { recursive: true })
  writeFileSync(redirectMjs, 'export {}\n', 'utf8')
  const redirected = resolveCli({ PATH: '', npm_config_cache: redirect }, 'win32', home)
  eq(redirected.source, 'npx-cache', 'an npm_config_cache pointing elsewhere is honoured')
  eq(redirected.path, redirectMjs, 'and that is the copy used')

  const binDir = path.join(scratch, 'bin')
  mkdirSync(binDir, { recursive: true })
  const shim = path.join(binDir, 'hyperframes')
  writeFileSync(shim, '#!/bin/sh\n', 'utf8')
  const onPath = resolveCli({ PATH: binDir }, 'linux', home)
  eq(onPath.source, 'PATH', 'a binary on PATH wins over the cache')
  eq(onPath.command, shim, 'and is the command itself (POSIX)')

  const cmdShim = path.join(scratch, 'npm-shim', 'hyperframes.cmd')
  mkdirSync(path.dirname(cmdShim), { recursive: true })
  writeFileSync(cmdShim, '@echo off\n', 'utf8')
  eq(entryFor(cmdShim, 'win32'), null, 'a .cmd with no sibling .mjs is REFUSED rather than routed through cmd.exe')
  const sibling = path.join(scratch, 'npm-shim', 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs')
  mkdirSync(path.dirname(sibling), { recursive: true })
  writeFileSync(sibling, 'export {}\n', 'utf8')
  const viaShim = entryFor(cmdShim, 'win32')
  ok(viaShim !== null && viaShim.command === process.execPath, 'a .cmd WITH a sibling .mjs is resolved to node + .mjs')
  eq(entryFor(path.join(scratch, 'nope'), 'win32'), null, 'a path that is not there is not an entry')

  const override = resolveCli({ PATH: '', DSH_HYPERFRAMES_CLI: path.join(scratch, 'gone') }, 'win32', home)
  eq(override.source, 'missing-override', 'a bad DSH_HYPERFRAMES_CLI is reported by name')
  const good = resolveCli({ PATH: '', DSH_HYPERFRAMES_CLI: sibling }, 'win32', home)
  eq(good.source, 'DSH_HYPERFRAMES_CLI', 'a working DSH_HYPERFRAMES_CLI wins over everything')
}

/* ---------------------------------------------------------------- 3. argv */

section('the argv builder')
{
  eq(JSON.stringify(buildArgs('version')), '["--version"]', 'version')
  eq(JSON.stringify(buildArgs('doctor')), '["doctor","--json"]', 'doctor asks for JSON')
  eq(JSON.stringify(buildArgs('lint', { dir: 'C:\\p' })), '["lint","C:\\\\p","--json"]', 'lint takes the project dir, not a file')
  eq(times([3, 9.5, '12s']), '3,9.5,12', '`at` becomes one comma-separated argument')
  ok(throws(() => times([Number.NaN])), 'a non-numeric time is refused')
  ok(throws(() => times(new Array(25).fill(1))), 'more than 24 times is refused')
  ok(throws(() => buildArgs('nope')), 'an unknown verb throws instead of reaching the CLI')
  ok(throws(() => buildArgs('render', { dir: 'p' })), 'a render with no output throws')
  ok(throws(() => buildArgs('lint', {})), 'a command with no project dir throws')

  const snap = buildArgs('snapshot', { dir: 'p', at: [3, 9], review: true })
  ok(snap.includes('--at') && snap.includes('3,9'), 'snapshot carries --at')
  ok(snap.includes('--review'), 'snapshot carries --review when asked')
  const check = buildArgs('check', { dir: 'p', range: '2,8' })
  ok(check.includes('--snapshots') && check.includes('--range'), 'check asks for snapshots and honours --range')
  const render = buildArgs('render', { dir: 'p', out: 'C:\\p\\out.mp4', format: 'mp4', quality: 'draft', fps: 30, variables: { title: 'Q3' } })
  eq(render[0], 'render', 'render is the verb')
  ok(render.includes('--output') && render.includes('C:\\p\\out.mp4'), 'render carries --output as ONE argv element')
  ok(render.includes('--quality') && render.includes('draft'), 'render carries the quality tier')
  ok(render.some((part) => part === '{"title":"Q3"}'), 'variables are passed as JSON, in one argument')
}

function throws(fn) {
  try {
    fn()
    return false
  } catch {
    return true
  }
}

/* ---------------------------------------------------------------- 4. env */

section('the child env policy')
{
  const env = childEnv({ PATH: 'C:\\a', ProgramFiles: 'C:\\Program Files' }, { browser: 'C:\\chrome.exe', ffmpegDir: 'C:\\ffmpeg\\bin' })
  eq(env.HYPERFRAMES_NO_TELEMETRY, '1', 'telemetry is off')
  eq(env.DO_NOT_TRACK, '1', 'DO_NOT_TRACK is set too')
  eq(env.HYPERFRAMES_NO_UPDATE_CHECK, '1', 'no update check')
  eq(env.HYPERFRAMES_NO_OPTIONAL_INSTALL, '1', 'no optional install')
  eq(env.HYPERFRAMES_NO_AUTO_INSTALL, '1', 'no auto-install (this is what keeps Chrome from being downloaded)')
  eq(env.HYPERFRAMES_NO_CAPTURE_DOTENV, '1', 'no .env pickup')
  eq(env.HYPERFRAMES_SKIP_SKILLS, '1', 'no skill install')
  eq(env.HYPERFRAMES_AGENT, '1', 'declared as an agent run')
  eq(env.HYPERFRAMES_BROWSER_PATH, 'C:\\chrome.exe', 'the browser this host already has is named, so none is fetched')
  ok(env.PATH.startsWith('C:\\ffmpeg\\bin' + path.delimiter), 'the ffmpeg directory is PREPENDED to PATH (the CLI has no ffmpeg-path variable)')
  ok(!('HF_TOOL_CONTEXT' in childEnv({}, {})), 'HF_TOOL_CONTEXT is not set globally - only per call')

  const ff = resolveFfmpeg({ PATH: 'C:\\a', ProgramFiles: 'C:\\Program Files' }, 'win32', scratch, 'x64')
  eq(ff.source, 'missing', 'no ffmpeg on PATH and none provisioned resolves to missing')
  const provDir = path.join(scratch, '.dsh', 'dsh-media', 'bin', 'win32-x64')
  mkdirSync(provDir, { recursive: true })
  writeFileSync(path.join(provDir, 'ffmpeg.exe'), 'x', 'utf8')
  const prov = resolveFfmpeg({ PATH: '', DSH_HOME: path.join(scratch, '.dsh') }, 'win32', scratch, 'x64')
  eq(prov.source, 'dsh-media', 'the copy dsh-media provisioned is found by reading its own variables')
  ok(resolveBrowser({ ProgramFiles: 'C:\\nope', 'ProgramFiles(x86)': 'C:\\nope' }, 'win32') === '', 'no browser is reported as an empty string, not guessed')
}

/* ---------------------------------------------------------------- 5. context + json */

section('HF_TOOL_CONTEXT and the JSON readers')
{
  const context = JSON.parse(buildToolContext({ eventsPath: 'C:\\tmp\\e.ndjson', waitMs: 60000, checkReview: { findingFrames: true } }))
  eq(context.version, 1, 'the declaration is version 1')
  eq(context.capabilities.events.transport.type, 'ndjson-file', 'events travel as an ndjson file')
  eq(context.capabilities.events.transport.path, 'C:\\tmp\\e.ndjson', 'with an absolute path')
  eq(context.capabilities['project-lock'].waitMs, 60000, 'the project lock waits rather than racing')
  eq(context.capabilities['check-review'].findingFrames, true, 'check-review asks for a frame per finding')
  eq(buildToolContext({ waitMs: 0 }), '', 'no capabilities means no variable at all')
  eq(DEFAULT_LOCK_WAIT_MS, 60000, 'the default lock wait is a minute')

  const noisy = '◆ Capturing 2 frames\n' + JSON.stringify(LINT_OK) + '\n[done]\n'
  const parsed = parseJsonDocument(noisy)
  ok(parsed !== null && parsed.ok === true, 'the JSON envelope is cut out of a noisy stream')
  eq(parseJsonDocument('not json at all'), null, 'and nothing is invented when there is none')
  const line = parseResultLine('noise\n@hf-result {"operation":"render","reference_background":{"kind":"solid"}}\n')
  ok(line !== null && line.operation === 'render', 'the @hf-result line is read')
  const eventsPath = path.join(scratch, 'events.ndjson')
  writeFileSync(eventsPath, '{"version":1,"type":"artifact.created","artifact":{"role":"frame","path":"a.png"}}\nnot json\n', 'utf8')
  eq(readEvents(eventsPath).length, 1, 'one bad event line does not lose the good one')
  eq(readEvents(path.join(scratch, 'gone.ndjson')).length, 0, 'a missing event file is empty, not an error')
}

/* ---------------------------------------------------------------- 6. report */

section('the report readers and the rung ladder')
{
  const lint = summariseLint(LINT_OK)
  ok(lint.ok === true && lint.errors === 0, 'a clean lint envelope reads clean')
  eq(lint.version, '0.9.106', 'and carries the CLI version')
  const bad = summariseLint(LINT_BAD)
  eq(bad.errors, 1, 'a lint error is counted')
  const text = formatFinding(bad.findings[0], 0)
  ok(text.includes('missing_timeline_registry'), 'the finding keeps its code')
  ok(text.includes('Fix:'), 'and its fixHint')

  const doctor = summariseDoctor(DOCTOR_MIXED)
  eq(doctor.ok, false, 'doctor\'s top-level ok is false here')
  eq(doctor.ready, true, 'but the RENDER GATES are all green: an optional whisper or Docker is not a render gate')
  eq(doctor.gates.chrome.ok, true, 'Chrome is a gate and it is read by name')
  ok(doctor.others.some((row) => row.name === 'whisper-cpp' && row.ok === false), 'optional absences are kept apart from the gates')

  const checked = summariseCheck(CHECK_OK)
  eq(checked.ran, true, 'a check with a browser ran')
  eq(checked.findings.length, 1, 'and its nested finding is found')
  eq(checked.findings[0].phase, 'contrast', 'with the phase it came from')
  const skippedCheck = summariseCheck(CHECK_SKIPPED)
  eq(skippedCheck.skipped, true, 'browserSkipped is reported as skipped')
  eq(skippedCheck.ran, false, 'and NOT as ran')
  ok(skippedCheck.reason.includes('EMPTY, not clean'), 'and the answer says what that means')

  const snap = summariseSnapshot(SNAPSHOT_OK)
  eq(snap.frames.length, 2, 'two frames read')
  eq(snap.frames[1].time, 3, 'with their times')
  eq(snap.contactSheets.length, 1, 'and the contact sheet')

  const nested = collectFindings({ a: { findings: [{ code: 'x', message: 'm' }] }, b: [{ code: 'y', severity: 'error' }] })
  eq(nested.length, 2, 'findings are collected from any depth')
  eq(nested[0].phase, 'a', 'with the key path they were found under')

  const r0 = rungFor({ sourceOk: true })
  eq(r0.rung.id, 'a0-source', 'source only reaches a0')
  const rBad = rungFor({ sourceOk: true, lint: bad })
  eq(rBad.rung.id, 'a0-source', 'a lint error does NOT reach a1')
  const r1 = rungFor({ sourceOk: true, lint })
  eq(r1.rung.id, 'a1-lint', 'a clean lint reaches a1')
  const r2 = rungFor({ sourceOk: true, lint, check: checked })
  eq(r2.rung.id, 'a2-checked', 'a browser check reaches a2 even when it found problems')
  const r2s = rungFor({ sourceOk: true, lint, check: skippedCheck })
  eq(r2s.rung.id, 'a1-lint', 'a SKIPPED browser check does not reach a2')
  const r3 = rungFor({ sourceOk: true, lint, check: checked, stilled: 2 })
  eq(r3.rung.id, 'a3-stilled', 'stills reach a3')
  const r4 = rungFor({ sourceOk: true, lint, check: checked, stilled: 2, rendered: { ok: true, file: 'x.mp4' } })
  eq(r4.rung.id, 'a4-rendered', 'a render reaches a4')
  eq(RUNGS.length, 5, 'the ladder has five rungs')
  ok(rungLine(r4).startsWith('Reached: a4-rendered'), 'the rung line names the rung')
}

/* ---------------------------------------------------------------- 7. project */

section('the project template and the scene writer')
{
  const workspace = path.join(scratch, 'ws')
  mkdirSync(workspace, { recursive: true })
  const root = path.join(workspace, 'videos', 'demo')
  const made = scaffoldProject({ root, title: 'Demo', width: 1920, height: 1080, fps: 30, duration: 8, sceneId: 'title' })
  eq(made.files.length, 4, 'four files are written')
  ok(existsSync(path.join(root, 'index.html')), 'index.html')
  ok(existsSync(path.join(root, 'compositions', 'title.html')), 'the first scene')
  ok(existsSync(path.join(root, 'assets', 'theme.css')), 'the theme')
  ok(existsSync(path.join(root, 'caption.md')), 'the caption')
  const source = sourceCheck(root)
  eq(source.ok, true, 'the template passes a0-source as written: ' + source.problems.map((p) => p.message).join('; '))
  eq(source.hosts, 1, 'with one scene host')

  const html = readFileSync(path.join(root, 'index.html'), 'utf8')
  ok(html.includes('window.__timelines["root"]'), 'the root registers its own timeline')
  ok(html.includes('data-fps="30"'), 'the root carries the frame rate')
  ok(html.includes('data-composition-variables'), 'the root declares its variables')
  ok(!html.includes('Date.now('), 'no clock in the template')

  const info = projectInfo(root)
  eq(info.duration, 8, 'the project reports its own duration')
  eq(info.fps, 30, 'and its fps')
  eq(info.scenes.length, 1, 'and its scenes')

  const figure = path.join(workspace, 'figure.svg')
  writeFileSync(figure, '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#7dd3fc"/></svg>', 'utf8')
  const added = addScene({ root, id: 'figure', figurePath: figure, duration: 4, caption: 'A blue rectangle.', alt: 'A flat blue rectangle.' })
  ok(existsSync(added.scene), 'a scene file is written')
  ok(existsSync(added.asset), 'the figure is copied into assets/')
  eq(added.start, 3.2, 'a new scene starts after the title scene ends (the template leaves room on purpose)')
  const after = sourceCheck(root)
  eq(after.ok, true, 'and the project still passes a0-source: ' + after.problems.map((p) => p.message).join('; '))
  eq(after.hosts, 2, 'with two hosts now')
  const sceneText = readFileSync(added.scene, 'utf8')
  ok(sceneText.includes('<template'), 'the scene is a template')
  ok(sceneText.includes('#root'), 'and styles #root')
  ok(sceneText.includes('window.__timelines["figure"]'), 'and registers its own timeline')
  ok(sceneText.includes('alt="A flat blue rectangle."'), 'the figure carries its alt text')
  ok(throws(() => addScene({ root, id: 'figure', figurePath: figure })), 'the same scene id twice is refused')
  ok(throws(() => addScene({ root, id: 'too-long', figurePath: figure, start: 6, duration: 6 })), 'a scene that would overrun the composition is refused')
  ok(throws(() => addScene({ root, id: 'Bad Id', figurePath: figure })), 'a scene id that is not a slug is refused')

  eq(resolveProject({ project: 'videos/demo', workspace }), path.resolve(root), 'a project resolves inside the workspace')
  ok(throws(() => resolveProject({ project: 'videos/nope', workspace })), 'a missing project is refused')
  ok(assertInside({ target: path.join(workspace, 'a.mp4'), workspace }).endsWith('a.mp4'), 'an output inside the workspace is allowed')
  ok(throws(() => assertInside({ target: path.join(scratch, 'outside.mp4'), workspace })), 'an output outside the workspace is refused')
  ok(throws(() => assertInside({ target: path.join(scratch, 'outside.mp4'), workspace: '' })), 'no workspace means no output at all')

  const caption = captionMarkdown({ title: 'Demo', width: 1920, height: 1080, fps: 30, duration: 8, scenes: ['title', 'figure'] })
  ok(caption.includes('| Duration | 8 s |'), 'the caption records the duration')
  ok(caption.includes('`figure`'), 'and lists the scenes')
  ok(caption.includes('poster frame'), 'and asks for a poster description')
}

/* ---------------------------------------------------------------- 8. tools */

section('the six tools')
{
  const deps = { ctx: { get: () => undefined, logger: {} }, env: { PATH: '', LOCALAPPDATA: path.join(scratch, 'no-npx'), DSH_HOME: path.join(scratch, 'no-dsh') }, platform: 'win32' }
  const tools = buildTools(deps)
  eq(tools.length, 6, 'six tools')
  const names = tools.map((tool) => tool.name)
  eq(names.join(','), 'anim_status,anim_new,anim_scene,anim_check,anim_snapshot,anim_render', 'with the documented names')
  ok(new Set(names).size === 6, 'the names are unique')
  for (const tool of tools) {
    ok(typeof tool.description === 'string' && tool.description.length > 80, tool.name + ' has a description that teaches something')
    ok(tool.parameters && tool.parameters.type === 'object', tool.name + ' declares an object schema')
    ok(typeof tool.execute === 'function', tool.name + ' has an execute')
  }
  const scene = tools.find((tool) => tool.name === 'anim_scene')
  ok(scene.parameters.required.includes('project') && scene.parameters.required.includes('source'), 'anim_scene requires a project and a source')
  const render = tools.find((tool) => tool.name === 'anim_render')
  ok(render.parameters.properties.format.enum.includes('mp4'), 'anim_render offers the formats it can spell')

  const status = await tools[0].execute({ probe: false }, {})
  ok(status.text.includes('NOT installed'), 'anim_status with no CLI says so plainly')
  ok(status.text.includes('npm install --global hyperframes'), 'and names the install line')
  ok(status.text.includes('never runs `npx`'), 'and why it will not fetch it itself')
  eq(status.view.ok, false, 'and does not claim the host is ready')

  const created = await tools.find((tool) => tool.name === 'anim_new').execute({ dir: 'videos/second', title: 'Second demo' }, { agent: { session: { id: 's1', header: { cwd: path.join(scratch, 'ws') } } } })
  eq(created.view.ok, true, 'anim_new writes into the workspace')
  ok(created.text.includes('a0-source'), 'and reports the rung')
  const escaped = await tools.find((tool) => tool.name === 'anim_new').execute({ dir: '..\\..\\outside', title: 'nope' }, { agent: { session: { id: 's1', header: { cwd: path.join(scratch, 'ws') } } } })
  eq(escaped.view.ok, false, 'anim_new refuses to write outside the workspace')
}

/* ---------------------------------------------------------------- 9. examples */

section('the three examples')
{
  const examplesRoot = path.join(pkgRoot, 'examples')
  const expected = ['dashboard-ui', 'chat-ui', 'saas-landing']
  for (const slug of expected) {
    const dir = path.join(examplesRoot, slug)
    if (!existsSync(dir)) {
      ok(false, 'example ' + slug + ' exists')
      continue
    }
    const source = sourceCheck(dir)
    eq(source.ok, true, slug + ' passes a0-source: ' + source.problems.map((problem) => problem.message).join('; '))
    const captionPath = path.join(dir, 'caption.md')
    ok(existsSync(captionPath), slug + ' has a caption.md')
    ok(existsSync(path.join(dir, 'SPEC.md')), slug + ' has a SPEC.md')
    if (existsSync(captionPath)) {
      const caption = readFileSync(captionPath, 'utf8')
      ok(caption.includes('## The poster frame'), slug + ' caption describes a poster frame')
      ok(caption.includes('## Transcript'), slug + ' caption carries a transcript')
    }
    const rootPath = path.join(dir, 'index.html')
    if (existsSync(rootPath)) {
      const rootHtml = readFileSync(rootPath, 'utf8')
      ok(rootHtml.includes('data-fps="30"'), slug + ' is authored at 30 fps')
      ok(rootHtml.includes('data-composition-id="root"'), slug + ' has a root composition')
    }
  }
  const all = existsSync(examplesRoot) ? readdirSync(examplesRoot).filter((name) => !name.startsWith('.')) : []
  eq(all.sort().join(','), expected.slice().sort().join(','), 'exactly three examples ship (no strays)')
}

/* ---------------------------------------------------------------- 10. skills */

section('the skills')
{
  const skillsRoot = path.join(pkgRoot, 'skills')
  const dirs = existsSync(skillsRoot) ? readdirSync(skillsRoot).filter((name) => !name.startsWith('.')) : []
  eq(dirs.length, 3, 'three skills ship')
  for (const dir of dirs) {
    const file = path.join(skillsRoot, dir, 'SKILL.md')
    if (!existsSync(file)) {
      ok(false, dir + ' has a SKILL.md')
      continue
    }
    const text = readFileSync(file, 'utf8')
    ok(/^---\n/.test(text), dir + ' starts with frontmatter')
    ok(new RegExp('name: ' + dir).test(text), dir + ' names itself in the frontmatter')
    ok(/description: .{80,}/.test(text), dir + ' has a real description')
    ok(/whenToUse: /.test(text), dir + ' says when to use it')
    const fences = (text.match(/^```/gm) ?? []).length
    eq(fences % 2, 0, dir + ' has balanced code fences')
  }
}

/* ---------------------------------------------------------------- 11. the live half */

section('the live half (needs the CLI)')
{
  const cli = resolveCli(process.env, process.platform)
  if (cli.command === '') {
    skip('every example is linted by the real CLI', 'no `hyperframes` on this machine (npm install --global hyperframes)')
    skip('a draft render of the dashboard example', 'no `hyperframes` on this machine')
  } else {
    for (const slug of ['dashboard-ui', 'chat-ui', 'saas-landing']) {
      const dir = path.join(pkgRoot, 'examples', slug)
      if (!existsSync(dir)) continue
      // Judged by the CLI's own `ok`, not by its exit code: a lint WARNING (a scene
      // file over ~300 lines) is advisory and still exits non-zero on some builds.
      const run = await runCli(cli, ['lint', dir, '--json'], { env: childEnv(process.env, {}), timeoutMs: 180_000 })
      const parsed = parseJsonDocument(run.stdout)
      ok(
        parsed !== null && parsed.ok === true,
        slug + ' lints clean with the real CLI',
        parsed === null ? (run.stdout || run.stderr).slice(0, 400) : 'errors=' + parsed.errorCount + ' warnings=' + parsed.warningCount,
      )
    }
  }
}

/* ---------------------------------------------------------------- summary */

rmSync(scratch, { recursive: true, force: true })

process.stdout.write('\n' + '-'.repeat(72) + '\n')
for (const line of skipped) process.stdout.write('SKIPPED: ' + line + '\n')
if (failures.length > 0) {
  process.stdout.write('\nFAILED (' + failures.length + ' of ' + (passed + failures.length) + '):\n')
  for (const failure of failures) process.stdout.write('  ✗ ' + failure + '\n')
  process.exitCode = 1
} else {
  process.stdout.write('ok — ' + passed + ' assertions passed' + (skipped.length > 0 ? ', ' + skipped.length + ' skipped loudly' : '') + '\n')
}
