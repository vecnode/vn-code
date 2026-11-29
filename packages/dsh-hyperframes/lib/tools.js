/**
 * dsh-hyperframes - the six tools.
 *
 * The shape of the surface is the ladder: readiness (`anim_status`), authoring
 * (`anim_new`, `anim_scene`), proof (`anim_check`, `anim_snapshot`) and delivery
 * (`anim_render`). Nothing here runs `hyperframes` through `npx`, installs a
 * package, downloads a browser, or touches the network on its own.
 *
 * WHAT THE ANSWER OWES THE READER: the rung actually reached, the findings as the
 * CLI wrote them, and the paths of the files that came out. A render never claims
 * the composition is CORRECT - `anim_check` does that, and `anim_render` says which
 * check it saw.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

import {
  DEFAULT_LOCK_WAIT_MS,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  buildArgs,
  buildToolContext,
  childEnv,
  parseJsonDocument,
  parseResultLine,
  readEvents,
  resolveBrowser,
  resolveCli,
  resolveFfmpeg,
  runCli,
} from './cli.js'
import { assertInside, projectInfo, resolveProject, scaffoldProject, addScene, SCENE_ID, sourceCheck } from './project.js'
import {
  RUNGS,
  collectFindings,
  formatFinding,
  rungFor,
  rungLine,
  summariseCheck,
  summariseDoctor,
  summariseLint,
  summariseRender,
  summariseSnapshot,
} from './report.js'

const OUTPUT = {
  schema: {
    type: 'object',
    properties: { text: { type: 'string' }, view: { type: 'object' } },
    required: ['text', 'view'],
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
  presentationMeta: (_args, value) => value.view,
}

const ANSWER_CHARS = 16_000
const MAX_FINDINGS_SHOWN = 14

function clip(text, max = ANSWER_CHARS) {
  const value = String(text === undefined || text === null ? '' : text)
  if (value.length <= max) return value
  return value.slice(0, max) + '\n\u2026 [' + (value.length - max) + ' more characters; the answer is cut]'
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

/** The slug a folder name or a title becomes. */
function slug(value, fallback = 'animation') {
  const text = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return text === '' ? fallback : text
}

/** What this host can do, resolved once per call (paths change, a boot does not). */
function preflight(deps) {
  const cli = resolveCli(deps.env, deps.platform)
  const browser = resolveBrowser(deps.env, deps.platform)
  const ffmpeg = resolveFfmpeg(deps.env, deps.platform)
  const env = childEnv(deps.env, { browser, ffmpegDir: ffmpeg.dir })
  return { cli, browser, ffmpeg, env }
}

/** Run one verb and give back `{ run, json, events }`. */
async function call(preflightResult, verb, options, { timeoutMs = DEFAULT_TIMEOUT_MS, cwd, review = null } = {}) {
  const args = buildArgs(verb, options)
  const eventsPath = eventsFile(preflightResult, verb)
  const toolContext = buildToolContext({
    eventsPath,
    waitMs: Math.min(DEFAULT_LOCK_WAIT_MS, Math.max(5_000, timeoutMs - 15_000)),
    checkReview: review,
  })
  const env = toolContext === '' ? preflightResult.env : { ...preflightResult.env, HF_TOOL_CONTEXT: toolContext }
  const run = await runCli(preflightResult.cli, args, { env, cwd, timeoutMs })
  const json = parseJsonDocument(run.stdout)
  return { run, json, events: eventsPath === '' ? [] : readEvents(eventsPath), eventsPath, args }
}

/** A per-call NDJSON path for `HF_TOOL_CONTEXT`; a missing one loses only the images. */
function eventsFile(preflightResult, verb) {
  try {
    const base = preflightResult.env.TEMP || preflightResult.env.TMPDIR || path.join(process.cwd(), '.hf-events')
    const dir = path.join(base, 'dsh-hyperframes-events')
    mkdirSync(dir, { recursive: true })
    const stamp = process.pid + '-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36)
    return path.join(dir, verb + '-' + stamp + '.ndjson')
  } catch {
    return ''
  }
}

function eventArtifacts(events, role) {
  const files = []
  for (const event of events) {
    const artifact = event && event.artifact
    if (!artifact || typeof artifact.path !== 'string') continue
    if (role && artifact.role !== role) continue
    files.push({ role: String(artifact.role ?? ''), path: artifact.path, mediaType: String(artifact.mediaType ?? '') })
  }
  return files
}

/** Build the tools. @param deps - `{ ctx, env, platform, log }` from the row. */
export function buildTools(deps) {
  const env0 = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  /**
   * The last browser check per conversation, so a render can say what it saw.
   * Kept in memory only: a restart forgets it, which is correct - a check from a
   * previous boot says nothing about the file on disk now.
   */
  const lastCheck = new Map()

  const status = {
    name: 'anim_status',
    description: [
      'Report what this machine can do before any other anim_* call: the HyperFrames CLI (and where it was found), Node, a Chromium-family browser, and ffmpeg/ffprobe.',
      'Call it FIRST. `node_version_unsupported`, `chrome_not_found` and `ffmpeg_not_found` are the CLI\'s own error codes, and every one of them is cheaper to discover here than in a five-minute render.',
      'It installs nothing and downloads nothing: when the CLI is missing it names the install line and stops. The four facts fail independently - a missing ffmpeg still allows lint, and a missing browser still allows lint and authoring.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        probe: { type: 'boolean', description: 'Also run `--version` and `doctor --json` (about a second). Default true.' },
      },
    },
    output: OUTPUT,
    presentCall: () => ({ card: 'generic', title: 'Animation engine', kind: 'other' }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Animation engine', content: result && result.text ? result.text : '' }),
    async execute(args) {
      const { cli, browser, ffmpeg } = preflight({ env: env0, platform })
      const nodeMajor = Number(process.versions.node.split('.')[0])
      const lines = []
      if (cli.command === '') {
        lines.push('The HyperFrames CLI is NOT installed (no `hyperframes` on PATH, none in the npx cache, and DSH_HYPERFRAMES_CLI is ' + (cli.source === 'missing-override' ? 'set to a path that does not exist: ' + cli.path : 'not set') + ').')
        lines.push('')
        lines.push('Install it once:')
        lines.push('    npm install --global hyperframes')
        lines.push('This row installs nothing itself and never runs `npx` - that would download a package, which is an install with another name.')
        lines.push('')
      } else {
        lines.push('HyperFrames CLI: ' + (cli.version ? 'v' + cli.version : '(version not read)') + ' — ' + cli.source)
        lines.push('  ' + cli.path)
        if (cli.source === 'npx-cache') lines.push('  (a copy an earlier npx run left on this disk; run through this Node, not through npx)')
      }
      lines.push('Node: ' + process.version + (nodeMajor >= 22 ? ' (meets the CLI\'s >= 22 floor)' : ' — TOO OLD: the CLI needs >= 22 (`node_version_unsupported`)'))
      lines.push('browser: ' + (browser === '' ? 'NOT FOUND — `snapshot`/`check`/`render` need a Chromium-family browser (`chrome_not_found`)' : browser))
      lines.push('ffmpeg: ' + (ffmpeg.command === '' ? 'NOT FOUND — `render` needs it (`ffmpeg_not_found`); lint and authoring do not' : ffmpeg.command + ' (' + ffmpeg.source + ')'))

      let doctor = null
      if (cli.command !== '' && args.probe !== false) {
        const probe = await call({ cli, browser, ffmpeg, env: childEnv(env0, { browser, ffmpegDir: ffmpeg.dir }) }, 'doctor', {}, { timeoutMs: 90_000 })
        doctor = summariseDoctor(probe.json)
        if (doctor === null) {
          lines.push('', 'doctor: no JSON answer (exit ' + probe.run.code + ')')
          const tail = clip(probe.run.stderr || probe.run.stdout, 1_200)
          if (tail !== '') lines.push(tail)
        } else {
          lines.push('', 'doctor says:')
          for (const [key, gate] of Object.entries(doctor.gates)) {
            if (gate === null) continue
            lines.push('  ' + (gate.ok ? 'ok  ' : 'FAIL') + ' ' + gate.name + ': ' + gate.detail)
          }
          const failing = doctor.others.filter((row) => row.ok === false)
          if (failing.length > 0) {
            lines.push('  optional, absent: ' + failing.map((row) => row.name).join(', ') + ' (none of these stop a render)')
          }
          lines.push('  render-ready: ' + (doctor.ready ? 'yes — a browser and ffmpeg are both there' : 'no — see the FAIL lines above'))
        }
      }

      const ready = cli.command !== '' && nodeMajor >= 22 && browser !== '' && ffmpeg.command !== ''
      if (ready) lines.push('', 'Next: `anim_new` to write a project, or `anim_check` on one that already exists. Nothing has been queued or rendered.')
      return {
        text: lines.join('\n'),
        view: {
          ok: ready,
          cli: cli.command === '' ? null : { path: cli.path, source: cli.source, version: cli.version ?? (doctor ? doctor.version : '') },
          node: process.version,
          browser,
          ffmpeg: ffmpeg.command === '' ? null : { path: ffmpeg.command, source: ffmpeg.source },
          gates: doctor ? doctor.gates : null,
          rung: RUNGS[0].id,
        },
      }
    },
  }

  const create = {
    name: 'anim_new',
    description: [
      'Write a new HyperFrames project inside the session workspace: `index.html` (the root composition and its scene host), `compositions/<scene>.html`, `assets/theme.css` and `caption.md`.',
      'The template is correct against the CLI\'s linter as shipped - the root registers its own paused timeline, which is the error `missing_timeline_registry` - so a fresh project passes `anim_check` at the `a1-lint` rung without edits.',
      'Defaults: 1920x1080, 30 fps, 12 s. `caption.md` is where the poster frame\'s alt text and the transcript live; it is what makes the animation citable.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        dir: { type: 'string', description: 'Project folder, relative to the workspace. Default videos/<slug of title>.' },
        title: { type: 'string', description: 'The project\'s title; also the declared variable `title` in the root.' },
        width: { type: 'number', description: 'Composition width in pixels. Default 1920.' },
        height: { type: 'number', description: 'Composition height in pixels. Default 1080.' },
        fps: { type: 'number', description: 'Frame rate. Default 30.' },
        duration: { type: 'number', description: 'Composition length in seconds. Default 12.' },
        scene: { type: 'string', description: 'The first scene\'s id. Default "title".' },
        allowRoot: { type: 'string', description: 'A folder authorised for THIS call when the project belongs outside the workspace.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'New animation project', kind: 'other', summary: String(args && args.title ? args.title : '') }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Project written', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const workspace = workspaceOf(deps.ctx, exec, sessionOf(exec))
      if (workspace === '') return refuse('No session workspace is known, so a project has nowhere allowed to go.')
      const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : 'Untitled animation'
      const wanted = typeof args.dir === 'string' && args.dir !== '' ? args.dir : path.join('videos', slug(title))
      let root
      try {
        root = assertInside({ target: path.resolve(workspace, wanted), workspace, allowRoot: args.allowRoot, platform })
      } catch (error) {
        return refuse(String(error && error.message ? error.message : error))
      }
      const width = numberOr(args.width, 1920)
      const height = numberOr(args.height, 1080)
      const fps = numberOr(args.fps, 30)
      const duration = numberOr(args.duration, 12)
      const sceneId = typeof args.scene === 'string' && args.scene !== '' ? args.scene : 'title'
      if (!SCENE_ID.test(sceneId)) return refuse('`scene` must be a scene id: lower case letters, digits and dashes.')
      if (width < 64 || height < 64 || width > 7680 || height > 7680) return refuse('width/height must be between 64 and 7680.')
      if (fps < 1 || fps > 120) return refuse('fps must be between 1 and 120.')
      if (duration < 0.5 || duration > 600) return refuse('duration must be between 0.5 and 600 seconds.')
      let made
      try {
        made = scaffoldProject({ root, title, width, height, fps, duration, sceneId })
      } catch (error) {
        return refuse(String(error && error.message ? error.message : error))
      }
      return {
        text: [
          'Project: ' + root,
          ...made.files.map((file) => '  ' + path.relative(root, file)),
          '',
          'The root registers its own paused timeline and the first scene animates the title, so `anim_check` should reach a1-lint immediately.',
          'The title scene holds the first ' + Math.min(duration, 3.2) + ' s of the ' + duration + ' s composition; `anim_scene` appends after it, so the rest is empty until you add scenes.',
          'Next: `anim_scene` to add a figure, or edit `compositions/' + sceneId + '.html` directly; `anim_snapshot` shows a still; `anim_render` writes the MP4.',
          'Fill in the poster frame\'s alt text in `caption.md` before delivering - a video without one is not citable.',
          '',
          rungLine({ rung: RUNGS[0], why: sourceCheck(root).ok ? 'the template passes the static contract as written' : 'the static contract has problems (see anim_check)' }),
        ].join('\n'),
        view: { ok: true, root, files: made.files, scene: sceneId, duration, fps, width, height, rung: RUNGS[0].id },
      }
    },
  }

  const scene = {
    name: 'anim_scene',
    description: [
      'Add one scene to an existing project from a FIGURE FILE - an SVG from `diagram_write`, a PNG from `table_write`, a still from `shot_url`, or any other picture in the workspace.',
      'The figure is copied into the project\'s `assets/`, a scene file is written with a caption and alt text, and a host div is added to the root composition after the last one (or at `start`). Nothing else in `index.html` is rewritten.',
      'This is the bridge between the pack\'s figure tools and a moving picture: HyperFrames has no TeX and no chart library, so an equation or a mechanism diagram arrives as a vector the pack already produced.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project', 'id', 'source'],
      properties: {
        project: { type: 'string', description: 'The project folder, relative to the workspace.' },
        id: { type: 'string', description: 'The scene id (lower case, digits, dashes). One scene per id.' },
        source: { type: 'string', description: 'The figure: an .svg/.png/.jpg/.webp inside the workspace (or an allowRoot).' },
        start: { type: 'number', description: 'Start time in seconds. Default: after the last scene ends.' },
        duration: { type: 'number', description: 'How long the scene shows, in seconds. Default 4.' },
        caption: { type: 'string', description: 'The line that appears under the figure. Also the alt text when `alt` is absent.' },
        alt: { type: 'string', description: 'What a reader who cannot see the picture must still know.' },
        reveal: { type: 'string', enum: ['rise', 'fade', 'scale'], description: 'How the figure arrives. Default rise.' },
        allowRoot: { type: 'string', description: 'A folder authorised for THIS call when the project or the figure is outside the workspace.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'Add a scene', kind: 'other', summary: String(args && args.id ? args.id : '') }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Scene added', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const workspace = workspaceOf(deps.ctx, exec, sessionOf(exec))
      if (workspace === '') return refuse('No session workspace is known.')
      let project
      let figure
      try {
        project = resolveProject({ project: args.project, workspace, allowRoot: args.allowRoot, platform })
        const source = String(args.source ?? '')
        if (source === '') return refuse('`source` is required: the figure file to place.')
        figure = assertInside({ target: path.resolve(workspace, source), workspace, allowRoot: args.allowRoot, platform })
      } catch (error) {
        return refuse(String(error && error.message ? error.message : error))
      }
      let added
      try {
        added = addScene({
          root: project,
          id: String(args.id ?? ''),
          figurePath: figure,
          start: typeof args.start === 'number' ? args.start : null,
          duration: typeof args.duration === 'number' ? args.duration : 4,
          caption: typeof args.caption === 'string' ? args.caption : '',
          alt: typeof args.alt === 'string' ? args.alt : '',
          reveal: typeof args.reveal === 'string' ? args.reveal : 'rise',
        })
      } catch (error) {
        return refuse(String(error && error.message ? error.message : error))
      }
      const info = projectInfo(project)
      return {
        text: [
          'Scene `' + args.id + '` added at ' + added.start + 's for ' + added.duration + 's (track ' + added.track + ').',
          '  scene: ' + added.scene,
          '  figure: ' + added.asset,
          '  root: ' + added.index,
          'The project now has ' + info.scenes.length + ' scene(s) over ' + info.duration + 's at ' + info.fps + ' fps.',
          'Next: `anim_snapshot` at a time inside this scene to see the frame, then `anim_render`.',
        ].join('\n'),
        view: { ok: true, scene: added.scene, asset: added.asset, start: added.start, duration: added.duration, rung: RUNGS[0].id },
      }
    },
  }

  const check = {
    name: 'anim_check',
    description: [
      'Check a project the way the CLI defines it: `lint --json` always (a parser, no browser), then `check --json` in a real browser (layout, motion, contrast) when this host has one.',
      'Findings are passed through as the CLI wrote them - code, message, fixHint, file, selector - and the frames around them come back too, because the CLI is told to save a still and a crop per finding.',
      'The answer states the rung it reached: `a1-lint` when only the parser ran, `a2-checked` when the browser did. A `browserSkipped` report is NOT a pass: its layout and contrast sections are empty, not clean.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project'],
      properties: {
        project: { type: 'string', description: 'The project folder, relative to the workspace.' },
        at: { type: 'array', items: { type: 'number' }, description: 'Sample the timeline at these seconds instead of the default sweep.' },
        range: { type: 'string', description: 'A time range like "2,8" to restrict the audit.' },
        browser: { type: 'boolean', description: 'Set false to run only the linter. Default true when a browser is found.' },
        allowRoot: { type: 'string', description: 'A folder authorised for THIS call when the project is outside the workspace.' },
        timeoutMs: { type: 'number', description: 'Deadline. Default ' + DEFAULT_TIMEOUT_MS + ', at most ' + MAX_TIMEOUT_MS + '.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'Check animation', kind: 'other', summary: String(args && args.project ? args.project : '') }),
    presentResult: (args, result) => ({ card: 'generic', title: 'Animation check', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const workspace = workspaceOf(deps.ctx, exec, sessionOf(exec))
      if (workspace === '') return refuse('No session workspace is known.')
      let project
      try {
        project = resolveProject({ project: args.project, workspace, allowRoot: args.allowRoot, platform })
      } catch (error) {
        return refuse(String(error && error.message ? error.message : error))
      }
      const source = sourceCheck(project)
      const pre = preflight({ env: env0, platform })
      if (pre.cli.command === '') {
        const lines = ['a0-source: ' + (source.ok ? 'passes' : source.problems.length + ' problem(s)')]
        for (const problem of source.problems.slice(0, 12)) lines.push('  ' + path.relative(project, problem.file) + ': ' + problem.message)
        lines.push('', 'The HyperFrames CLI is not installed, so a1-lint and above cannot run. Run `anim_status` for the install line.')
        return refuse(lines.join('\n'), { rung: RUNGS[0].id, source: source.ok })
      }

      const lint = summariseLint((await call(pre, 'lint', { dir: project }, { timeoutMs: 120_000 })).json)
      if (lint === null) {
        const again = await call(pre, 'lint', { dir: project }, { timeoutMs: 120_000 })
        return refuse('`lint --json` did not return a JSON envelope (exit ' + again.run.code + ').\n' + clip(again.run.stderr || again.run.stdout, 2_000))
      }

      const wantBrowser = args.browser !== false && pre.browser !== ''
      let checked = null
      let artifacts = []
      if (wantBrowser) {
        const ran = await call(
          pre,
          'check',
          { dir: project, at: Array.isArray(args.at) ? args.at : undefined, range: typeof args.range === 'string' ? args.range : undefined },
          { timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 300_000, review: { findingFrames: true, skipContrastInMotion: false } },
        )
        checked = summariseCheck(ran.json)
        artifacts = eventArtifacts(ran.events).filter((file) => /frame|finding|check-report/i.test(file.role))
        if (checked === null) {
          checked = { ok: false, ran: false, skipped: true, reason: 'no JSON came back (exit ' + ran.run.code + ')', findings: [], phases: {}, snapshots: 0, version: '' }
        }
      }

      const sessionId = sessionOf(exec)
      lastCheck.set(sessionId === '' ? 'default' : sessionId, {
        at: new Date().toISOString(),
        lintOk: lint.ok,
        checkOk: checked ? checked.ok : null,
        errors: lint.errors,
      })

      const rung = rungFor({ sourceOk: source.ok, lint, check: checked, stilled: 0, rendered: null })
      const shown = [...lint.findings, ...(checked ? checked.findings : [])].slice(0, MAX_FINDINGS_SHOWN)
      const lines = []
      lines.push('a0-source: ' + (source.ok ? 'passes (' + source.hosts + ' scene host(s))' : source.problems.length + ' problem(s)'))
      for (const problem of source.problems.slice(0, 8)) lines.push('  ' + path.relative(project, problem.file) + ': ' + problem.message)
      lines.push('lint: ' + (lint.ok ? 'no errors' : lint.errors + ' error(s)') + ' · ' + lint.warnings + ' warning(s) · ' + lint.infos + ' info · ' + lint.filesScanned + ' file(s) scanned' + (lint.version ? '  [CLI ' + lint.version + ']' : ''))
      if (checked === null) {
        lines.push('check: NOT RUN' + (args.browser === false ? ' (`browser:false`)' : ' (no Chromium-family browser on this host)') + ' - layout, motion and contrast are unaudited')
      } else if (checked.skipped) {
        lines.push('check: SKIPPED - ' + checked.reason)
      } else {
        const phases = Object.entries(checked.phases).filter(([, count]) => count > 0)
        lines.push('check: ' + (checked.ok ? 'clean' : 'found problems') + (phases.length === 0 ? '' : ' · ' + phases.map(([name, count]) => name + ':' + count).join(' · ')))
      }
      if (shown.length > 0) {
        lines.push('', shown.length + ' finding(s)' + (shown.length < lint.findings.length + (checked ? checked.findings.length : 0) ? ' (showing the first ' + shown.length + ')' : '') + ':')
        shown.forEach((finding, index) => {
          const text = formatFinding(finding, index)
          if (text !== '') lines.push(text)
        })
      }
      if (artifacts.length > 0) {
        lines.push('', 'frames the CLI saved around those findings:')
        for (const file of artifacts.slice(0, 10)) lines.push('  ' + file.path + (file.role ? '  (' + file.role + ')' : ''))
      }
      lines.push('', rungLine(rung))
      return {
        text: lines.join('\n'),
        view: {
          ok: lint.ok && checked !== null && checked.ok === true,
          lint: { ok: lint.ok, errors: lint.errors, warnings: lint.warnings, infos: lint.infos },
          check: checked === null ? { ran: false } : { ran: checked.ran, ok: checked.ok, skipped: checked.skipped, phases: checked.phases },
          findings: shown.length,
          artifacts: artifacts.map((file) => file.path),
          rung: rung.rung.id,
        },
      }
    },
  }

  const snapshot = {
    name: 'anim_snapshot',
    description: [
      'Capture stills of a composition WITHOUT rendering video (`snapshot --at 3,9 --json`), and copy them into the project so they can be looked at and cited.',
      'This is the cheap review loop: a still costs a browser seek, a render costs every frame plus an encode. Look before you render.',
      'The frames land in `<project>/snapshots/<run>/`, with the CLI\'s contact sheet beside them. Use `at` for exact beats, `range` to sample a span, or `review:true` for the review sheet (beats and seams).',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project'],
      properties: {
        project: { type: 'string', description: 'The project folder, relative to the workspace.' },
        at: { type: 'array', items: { type: 'number' }, description: 'Exact times in seconds, e.g. [3, 9, 10.5]. At most 24.' },
        range: { type: 'string', description: 'A span like "2,8" to sample evenly instead of exact times.' },
        frames: { type: 'number', description: 'How many frames to sample across the whole composition when neither `at` nor `range` is given.' },
        review: { type: 'boolean', description: 'Also produce the review sheet (beats, seams, phone crop).' },
        allowRoot: { type: 'string', description: 'A folder authorised for THIS call when the project is outside the workspace.' },
        timeoutMs: { type: 'number', description: 'Deadline. Default ' + DEFAULT_TIMEOUT_MS + ', at most ' + MAX_TIMEOUT_MS + '.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'Capture stills', kind: 'other', summary: String(args && args.project ? args.project : '') }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Stills captured', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const workspace = workspaceOf(deps.ctx, exec, sessionOf(exec))
      if (workspace === '') return refuse('No session workspace is known.')
      let project
      try {
        project = resolveProject({ project: args.project, workspace, allowRoot: args.allowRoot, platform })
      } catch (error) {
        return refuse(String(error && error.message ? error.message : error))
      }
      const pre = preflight({ env: env0, platform })
      if (pre.cli.command === '') return refuse('The HyperFrames CLI is not installed. Run `anim_status` for the install line.')
      if (pre.browser === '') return refuse('No Chromium-family browser was found, and `snapshot` needs one (`chrome_not_found`). `anim_check` with `browser:false` still lints.')

      const options = { dir: project }
      if (Array.isArray(args.at) && args.at.length > 0) options.at = args.at
      else if (typeof args.range === 'string' && args.range !== '') options.range = args.range
      else options.frames = typeof args.frames === 'number' ? args.frames : 5
      if (args.review === true) options.review = true

      const ran = await call(pre, 'snapshot', options, { timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 240_000 })
      const summary = summariseSnapshot(ran.json)
      if (summary === null) {
        return refuse('`snapshot --json` did not return a JSON envelope (exit ' + ran.run.code + ').\n' + clip(ran.run.stderr || ran.run.stdout, 2_500))
      }
      if (!summary.ok) return refuse('snapshot reported no frames.\n' + clip(ran.run.stderr, 2_000), { rung: RUNGS[1].id })

      const label = options.at ? 'at-' + options.at.join('-') : options.range ? 'range-' + options.range.replace(/[^\d.]+/g, '-') : 'frames-' + (options.frames ?? 5)
      const runDir = path.join(project, 'snapshots', slug(label, 'stills'))
      mkdirSync(runDir, { recursive: true })
      const copied = []
      for (const frame of summary.frames) {
        if (!existsSync(frame.path)) continue
        const name = frame.time === null ? path.basename(frame.path) : 'at-' + String(frame.time).replace(/\./g, '_') + 's' + path.extname(frame.path)
        const target = path.join(runDir, name)
        try {
          copyFileSync(frame.path, target)
          copied.push({ path: target, time: frame.time })
        } catch {
          // one unreadable frame does not lose the rest
        }
      }
      const sheets = []
      for (const sheet of summary.contactSheets) {
        if (!existsSync(sheet)) continue
        const target = path.join(runDir, 'contact-sheet' + path.extname(sheet))
        try {
          copyFileSync(sheet, target)
          sheets.push(target)
        } catch {
          // as above
        }
      }
      const rung = rungFor({ sourceOk: true, lint: { ok: true }, check: null, stilled: copied.length, rendered: null })
      return {
        text: [
          copied.length + ' still(s) captured' + (sheets.length > 0 ? ' + ' + sheets.length + ' contact sheet' : '') + '.',
          ...copied.map((frame) => '  ' + frame.path + (frame.time === null ? '' : '  (' + frame.time + 's)')),
          ...sheets.map((sheet) => '  ' + sheet + '  (every frame in one grid — look at this first)'),
          '',
          'These are pictures, not a video: nothing was encoded. Look at them before `anim_render`.',
          'Paste the one you want into `caption.md` as the poster frame and describe it for a reader who cannot play the file.',
          rungLine(rung),
        ].join('\n'),
        view: { ok: true, dir: runDir, frames: copied.length, contactSheets: sheets, rung: rung.rung.id },
      }
    },
  }

  const render = {
    name: 'anim_render',
    description: [
      'Render a project to a file with `render --output <path>`: MP4 by default, or webm/mov/gif/png-sequence by `format`.',
      'It REFUSES when this conversation\'s last `anim_check` found errors, unless `force:true` - "it rendered" and "it is correct" are different claims, and a render that paints a broken frame is the expensive way to find out.',
      'The answer reports the file\'s real facts from ffprobe (duration, frame rate, size, codec), the provenance tags the CLI writes, and the rung reached. Use `quality:"draft"` while iterating; `looks` is the default and `delivery` is for the master.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project'],
      properties: {
        project: { type: 'string', description: 'The project folder, relative to the workspace.' },
        out: { type: 'string', description: 'Output file, relative to the project. Default renders/<project name>.<ext>.' },
        format: { type: 'string', enum: ['mp4', 'webm', 'mov', 'gif'], description: 'Container. Default mp4.' },
        quality: { type: 'string', enum: ['draft', 'looks', 'delivery'], description: 'Encode tier. Default looks (CRF 16).' },
        fps: { type: 'number', description: 'Override the composition\'s frame rate.' },
        composition: { type: 'string', description: 'Render one composition file instead of the root.' },
        variables: { type: 'object', description: 'Values for the composition\'s declared variables, one render each.' },
        force: { type: 'boolean', description: 'Render even when the last check found errors.' },
        allowRoot: { type: 'string', description: 'A folder authorised for THIS call when the project is outside the workspace.' },
        timeoutMs: { type: 'number', description: 'Deadline. Default ' + DEFAULT_TIMEOUT_MS + ', at most ' + MAX_TIMEOUT_MS + '.' },
      },
    },
    output: OUTPUT,
    presentCall: (args) => ({ card: 'generic', title: 'Render animation', kind: 'other', summary: String(args && args.project ? args.project : '') }),
    presentResult: (_args, result) => ({ card: 'generic', title: 'Rendered', content: result && result.text ? result.text : '' }),
    async execute(args, exec) {
      const workspace = workspaceOf(deps.ctx, exec, sessionOf(exec))
      if (workspace === '') return refuse('No session workspace is known.')
      let project
      try {
        project = resolveProject({ project: args.project, workspace, allowRoot: args.allowRoot, platform })
      } catch (error) {
        return refuse(String(error && error.message ? error.message : error))
      }
      const pre = preflight({ env: env0, platform })
      if (pre.cli.command === '') return refuse('The HyperFrames CLI is not installed. Run `anim_status` for the install line.')
      if (pre.browser === '') return refuse('No Chromium-family browser was found, and a render needs one (`chrome_not_found`).')
      if (pre.ffmpeg.command === '') return refuse('No ffmpeg was found, and a render needs one (`ffmpeg_not_found`). `anim_status` says where it looked.')

      const seen = lastCheck.get(sessionOf(exec) === '' ? 'default' : sessionOf(exec))
      if (seen && seen.lintOk !== true && args.force !== true) {
        return refuse(
          'Refusing to render: the last `anim_check` on this conversation found ' + seen.errors + ' lint error(s).\n' +
            'Run `anim_check` and fix them, or pass `force:true` to render anyway (the file will be named beside that fact).',
          { blockedBy: 'check', errors: seen.errors },
        )
      }

      const format = typeof args.format === 'string' ? args.format : 'mp4'
      const ext = format === 'mov' ? '.mov' : format === 'webm' ? '.webm' : format === 'gif' ? '.gif' : '.mp4'
      const outWanted = typeof args.out === 'string' && args.out !== '' ? args.out : path.join('renders', slug(path.basename(project)) + ext)
      let outPath
      try {
        outPath = assertInside({ target: path.resolve(project, outWanted), workspace, allowRoot: args.allowRoot, platform })
      } catch (error) {
        return refuse(String(error && error.message ? error.message : error))
      }
      mkdirSync(path.dirname(outPath), { recursive: true })

      const ran = await call(
        pre,
        'render',
        {
          dir: project,
          out: outPath,
          format,
          quality: typeof args.quality === 'string' ? args.quality : undefined,
          fps: typeof args.fps === 'number' ? args.fps : undefined,
          composition: typeof args.composition === 'string' ? args.composition : undefined,
          variables: typeof args.variables === 'object' && args.variables !== null ? args.variables : undefined,
        },
        { timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 900_000 },
      )
      if (ran.run.timedOut) {
        return refuse('The render did not finish inside the deadline and was killed, with the browser it started. A 10 s 1080p30 composition is 300 frames; raise `timeoutMs` or use `quality:"draft"`.')
      }
      if (ran.run.code !== 0 || !existsSync(outPath)) {
        return refuse('The render exited with code ' + ran.run.code + ' and wrote no file at ' + outPath + '.\n' + clip(ran.run.stderr || ran.run.stdout, 4_000))
      }

      const facts = await probeFile(pre, outPath, workspace)
      const result = summariseRender(parseResultLine(ran.run.stderr))
      const rung = rungFor({ sourceOk: true, lint: { ok: true }, check: seen && seen.checkOk !== null ? { ran: true, ok: seen.checkOk === true } : null, stilled: 0, rendered: { ok: true, file: outPath } })
      const size = (() => {
        try {
          return statSync(outPath).size
        } catch {
          return 0
        }
      })()
      const lines = [
        'Rendered: ' + outPath,
        '  ' + (size / (1024 * 1024)).toFixed(2) + ' MB · ' + format + ' · quality ' + (args.quality ?? 'looks'),
      ]
      if (facts) {
        lines.push('  ffprobe: ' + [facts.duration == null ? '' : facts.duration.toFixed(2) + ' s', facts.fps == null ? '' : facts.fps + ' fps', facts.width && facts.height ? facts.width + 'x' + facts.height : '', facts.codec, facts.provenance ? 'renderer ' + facts.provenance : ''].filter((part) => part !== '').join(' · '))
      } else {
        lines.push('  ffprobe: no answer, so the file\'s duration and frame rate are unconfirmed')
      }
      if (result && result.background) lines.push('  the CLI measured the composition\'s background as ' + JSON.stringify(result.background))
      lines.push('')
      if (seen) {
        lines.push(seen.checkOk === true ? 'The last check on this conversation PASSED in a browser.' : 'The last check on this conversation did NOT pass (browser check: ' + (seen.checkOk === null ? 'not run' : 'problems found') + ').')
      } else {
        lines.push('No `anim_check` was run in this conversation, so this render is unreviewed: it produced a file, nothing more.')
      }
      if (args.force === true) lines.push('`force:true` was given: any check errors were overridden deliberately.')
      lines.push('Play it with the video tab (`dsh-video`), or probe it with `media_probe`.')
      lines.push(rungLine(rung))
      return {
        text: lines.join('\n'),
        view: { ok: true, file: outPath, bytes: size, format, facts, rung: rung.rung.id, checked: seen ? seen.checkOk : null },
      }
    },
  }

  return [status, create, scene, check, snapshot, render]
}

/** ffprobe the file this row just asked ffmpeg to write: the claim, checked. */
async function probeFile(pre, file, workspace) {
  const probe = resolveFfmpeg(pre.env, process.platform)
  const dir = path.dirname(probe.command)
  const names = process.platform === 'win32' ? ['ffprobe.exe', 'ffprobe'] : ['ffprobe']
  let command = ''
  for (const name of names) {
    const candidate = path.join(dir, name)
    if (existsSync(candidate)) {
      command = candidate
      break
    }
  }
  if (command === '') return null
  const run = await runCli({ command, prefixArgs: [] }, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], {
    env: pre.env,
    cwd: workspace,
    timeoutMs: 60_000,
  })
  const json = parseJsonDocument(run.stdout)
  if (!json) return null
  const streams = Array.isArray(json.streams) ? json.streams : []
  const video = streams.find((stream) => stream && stream.codec_type === 'video') ?? null
  const format = json.format ?? {}
  const duration = Number(format.duration)
  const rate = video && typeof video.r_frame_rate === 'string' ? video.r_frame_rate : ''
  let fps = null
  if (rate.includes('/')) {
    const [a, b] = rate.split('/').map(Number)
    if (Number.isFinite(a) && Number.isFinite(b) && b !== 0) fps = Math.round((a / b) * 1000) / 1000
  }
  const tags = format.tags ?? {}
  return {
    duration: Number.isFinite(duration) ? duration : null,
    fps,
    width: video ? Number(video.width) : null,
    height: video ? Number(video.height) : null,
    codec: video ? String(video.codec_name ?? '') : '',
    provenance: String(tags.hyperframes_renderer ?? tags.HYPERFRAMES_RENDERER ?? ''),
  }
}

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}
