/**
 * dsh-hyperframes - reading what the CLI said.
 *
 * Every function here is PURE: text or a parsed document in, a summary out. That is
 * what lets the package's own check drive the whole ladder offline, against the
 * three real envelopes captured from hyperframes 0.9.106.
 *
 * THE RUNG RULE: an answer never claims more than it saw. `lint` is a parser,
 * `check` is a browser, `snapshot` is pixels, `render` is a file. Each answers a
 * different question and only the last one produces a video.
 *
 * AND A SHAPE RULE: a finding is PASSED THROUGH, never rebuilt. The CLI is young
 * and its inner keys move; `collectFindings` walks whatever the report holds and
 * keeps every object that names a `code`, so a renamed field degrades a table
 * instead of breaking a tool.
 */

/** The ladder, weakest to strongest. Stated on every answer. */
export const RUNGS = [
  { id: 'a0-source', label: 'source', meaning: 'the project is on disk and passes the static contract this package checks itself' },
  { id: 'a1-lint', label: 'lint', meaning: '`lint --json` ran with no errors (a parser, no browser)' },
  { id: 'a2-checked', label: 'checked', meaning: '`check --json` ran in a real browser: layout, motion and contrast were audited' },
  { id: 'a3-stilled', label: 'stilled', meaning: '`snapshot` wrote frames and the pictures came back' },
  { id: 'a4-rendered', label: 'rendered', meaning: '`render` wrote a file, and ffprobe agrees with what was asked for' },
]

/** The index of a rung id, or -1. */
export function rungIndex(id) {
  return RUNGS.findIndex((rung) => rung.id === id)
}

/** The rung a set of observations reached, and why. */
export function rungFor({ sourceOk = false, lint = null, check = null, stilled = 0, rendered = null }) {
  let reached = sourceOk ? 0 : -1
  let why = sourceOk ? 'the project is on disk' : 'the project is not on disk yet'
  if (lint && lint.ok === true) {
    reached = 1
    why = 'lint found no errors'
  } else if (lint) {
    why = 'lint reported ' + (lint.errors ?? 0) + ' error(s)'
  }
  if (check && check.ran === true && check.ok === true) {
    reached = 2
    why = 'the browser check passed'
  } else if (check && check.ran === true) {
    reached = Math.max(reached, 2)
    why = 'the browser check ran and found problems'
  } else if (check && check.skipped === true) {
    why = 'the browser check was SKIPPED: ' + (check.reason || 'no browser')
  }
  if (stilled > 0) {
    reached = Math.max(reached, 3)
    why = stilled + ' still(s) captured'
  }
  if (rendered && rendered.ok === true) {
    reached = 4
    why = 'the render wrote ' + (rendered.file || 'a file')
  }
  return { index: Math.max(0, reached), rung: RUNGS[Math.max(0, reached)], why }
}

/** The lint envelope: `{ ok, errorCount, warningCount, infoCount, findings[], filesScanned, unmountedCompositions, _meta }`. */
export function summariseLint(value) {
  if (!value || typeof value !== 'object') return null
  const findings = Array.isArray(value.findings) ? value.findings : []
  return {
    ok: value.ok === true,
    errors: number(value.errorCount, countSeverity(findings, 'error')),
    warnings: number(value.warningCount, countSeverity(findings, 'warning')),
    infos: number(value.infoCount, countSeverity(findings, 'info')),
    findings,
    filesScanned: number(value.filesScanned, 0),
    unmounted: Array.isArray(value.unmountedCompositions) ? value.unmountedCompositions.length : 0,
    version: versionOf(value),
  }
}

/** The check envelope: `{ ok, browserSkipped, lint, runtime, layout, motion, contrast, craft, audio, hdr, snapshots }`. */
export function summariseCheck(value) {
  if (!value || typeof value !== 'object') return null
  const skipped = value.browserSkipped === true
  const findings = collectFindings(value)
  const phases = {}
  for (const key of ['lint', 'runtime', 'layout', 'motion', 'contrast', 'craft', 'audio', 'hdr']) {
    if (value[key] === undefined) continue
    phases[key] = countObjectsWithCode(value[key])
  }
  return {
    ok: value.ok === true,
    ran: !skipped,
    skipped,
    reason: skipped ? 'the CLI reported browserSkipped: true, so layout, motion and contrast are EMPTY, not clean' : '',
    findings,
    phases,
    snapshots: countObjectsWithCode(value.snapshots),
    version: versionOf(value),
  }
}

/** The snapshot envelope: `{ ok, outputDir, frames:[{path,time}], contactSheets:[], _meta }`. */
export function summariseSnapshot(value) {
  if (!value || typeof value !== 'object') return null
  const frames = Array.isArray(value.frames) ? value.frames : []
  const sheets = Array.isArray(value.contactSheets) ? value.contactSheets : []
  return {
    ok: value.ok === true,
    outputDir: typeof value.outputDir === 'string' ? value.outputDir : '',
    frames: frames
      .filter((frame) => frame && typeof frame.path === 'string')
      .map((frame) => ({ path: frame.path, time: typeof frame.time === 'number' ? frame.time : null })),
    contactSheets: sheets.filter((sheet) => typeof sheet === 'string'),
    version: versionOf(value),
  }
}

/**
 * The doctor envelope: `{ ok, platform, arch, checks:[{name, ok, detail, hint?}] }`.
 *
 * `ok: false` at the TOP level means "something optional is missing", not "cannot
 * render": measured on this machine, doctor reported false because whisper, local
 * TTS and a running Docker were absent while Chrome, FFmpeg and Node were green.
 * So the gates are read BY NAME and the top-level flag is never used as the verdict.
 */
export function summariseDoctor(value) {
  if (!value || typeof value !== 'object') return null
  const checks = Array.isArray(value.checks) ? value.checks : []
  const gates = { node: null, chrome: null, ffmpeg: null, ffprobe: null }
  const others = []
  for (const check of checks) {
    const name = String(check && check.name ? check.name : '')
    const row = { name, ok: check && check.ok === true, detail: String((check && check.detail) || '') }
    if (name === 'Node.js') gates.node = row
    else if (name === 'Chrome') gates.chrome = row
    else if (name === 'FFmpeg') gates.ffmpeg = row
    else if (name === 'FFprobe') gates.ffprobe = row
    else others.push(row)
  }
  const ready = Object.values(gates).every((gate) => gate === null || gate.ok === true)
  return { ok: value.ok === true, gates, others, ready, version: versionOf(value) }
}

/** The `@hf-result` line a piped render prints: what it measured from the composition. */
export function summariseRender(value) {
  if (!value || typeof value !== 'object') return null
  return {
    operation: value.operation === 'render' ? 'render' : String(value.operation ?? ''),
    background: value.reference_background ?? null,
    motionBlur: value.motion_blur ?? null,
  }
}

/**
 * Every object in a report that names a `code`, anywhere, with the key path it was
 * found under. Shape-tolerant on purpose: this is how a finding survives a rename.
 */
export function collectFindings(value, prefix = '', out = []) {
  if (out.length > 400) return out
  if (Array.isArray(value)) {
    for (const entry of value) collectFindings(entry, prefix, out)
    return out
  }
  if (!value || typeof value !== 'object') return out
  if (typeof value.code === 'string' && ('message' in value || 'severity' in value || 'fixHint' in value)) {
    // `contrast.findings` is the phase `contrast`: the array's own name is noise.
    const phase = prefix.replace(/\.findings$/, '')
    out.push({ ...value, phase: phase === '' ? 'root' : phase })
    return out
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === '_meta') continue
    collectFindings(child, prefix === '' ? key : prefix + '.' + key, out)
  }
  return out
}

function countObjectsWithCode(value) {
  return collectFindings(value).length
}

function countSeverity(findings, severity) {
  let count = 0
  for (const finding of findings) if (String(finding && finding.severity) === severity) count += 1
  return count
}

function number(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function versionOf(value) {
  const meta = value && value._meta
  return meta && typeof meta.version === 'string' ? meta.version : ''
}

/** One finding as two lines: the code and where, then the message and the fix. */
export function formatFinding(finding, index = 0) {
  if (!finding || typeof finding !== 'object') return ''
  const where = [finding.file, finding.selector, finding.elementId].filter((part) => typeof part === 'string' && part !== '').join(' · ')
  const head = (index + 1) + '. ' + String(finding.severity ?? 'error').toUpperCase() + ' ' + String(finding.code ?? 'finding') + (where === '' ? '' : ' — ' + where)
  const lines = [head]
  if (typeof finding.message === 'string' && finding.message !== '') lines.push('   ' + finding.message)
  if (typeof finding.fixHint === 'string' && finding.fixHint !== '') lines.push('   Fix: ' + finding.fixHint)
  if (typeof finding.phase === 'string' && finding.phase !== 'root' && finding.phase !== 'lint') lines.push('   phase: ' + finding.phase)
  return lines.join('\n')
}

/** The rung line every answer ends with. */
export function rungLine(result) {
  const rung = result && result.rung ? result.rung : RUNGS[0]
  return 'Reached: ' + rung.id + ' (' + rung.label + ') — ' + (result && result.why ? result.why : '') + '.'
}
