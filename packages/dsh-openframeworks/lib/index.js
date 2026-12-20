/**
 * dsh-openframeworks — the row, and everything it mounts.
 *
 * Host-only: five `openframeworks_*` tools, one bundled skill, and the
 * openFrameworks runtime (detect / scaffold / lint / examples). The package has
 * no browser half and no tab. p5.js has its own separate plugin and skill.
 *
 * The engine below knows nothing about the harness: `lib/lab.js` and
 * `lib/runtimes/` take a root, an environment and a log sink, so the same code
 * is driven by this package's checks with no harness at all.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { runtimes } from './runtimes/index.js'
import { buildTools, TOOL_NAMES } from './tools.js'

/** The row's identity. */
export const name = 'dsh-openframeworks'
/** The services activation waits for: the tool registry. */
export const inject = ['tools']

/** This build's marker. It must equal package.json's version. */
export const PLUGIN_VERSION = '0.1.0-alpha.1'

/** The one skill this package ships, as a file beside this module. */
const SKILL_FILES = [{ name: 'openframeworks-prototypes', file: '../skills/openframeworks-prototypes/SKILL.md' }]

/** One error's message, whatever was thrown. */
function messageOf(err) {
  return err && err.message ? String(err.message) : String(err)
}

/** Split one skill document into its frontmatter and its body. */
export function parseSkillFile(text) {
  const normalized = String(text).replace(/\r\n?/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized)
  if (!match) return { meta: {}, content: normalized.trim() }
  const meta = {}
  for (const line of match[1].split('\n')) {
    const entry = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line)
    if (!entry) continue
    let value = entry[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    meta[entry[1]] = value
  }
  return { meta, content: normalized.slice(match[0].length).trim() }
}

/** One skill's own header, parsed out of its file. */
export function readSkill(entry) {
  const file = fileURLToPath(new URL(entry.file, import.meta.url))
  const { meta, content } = parseSkillFile(readFileSync(file, 'utf8'))
  return { file, meta, content }
}

/** Register the bundled skill. Its absence is a warning, never a tool failure. */
export function registerSkills(ctx, log) {
  const skills = typeof ctx.get === 'function' ? ctx.get('skills') : undefined
  if (!skills || typeof skills.register !== 'function') {
    log.warn('skill registry unavailable - the bundled openFrameworks skill was not registered')
    return 0
  }
  let count = 0
  for (const entry of SKILL_FILES) {
    try {
      const { file, meta, content } = readSkill(entry)
      if (content.length === 0) {
        log.warn('skill file is empty: ' + entry.file)
        continue
      }
      const skillName = typeof meta.name === 'string' && meta.name.length > 0 ? meta.name : entry.name
      ctx.effect(
        () =>
          skills.register({
            name: skillName,
            description: typeof meta.description === 'string' ? meta.description : '',
            whenToUse: typeof meta.whenToUse === 'string' ? meta.whenToUse : undefined,
            content,
            provider: 'dsh-openframeworks',
            source: 'bundled',
            path: file,
            resourceBase: { kind: 'directory', path: path.dirname(file) },
          }),
        'dsh-openframeworks: skill ' + skillName,
      )
      count += 1
    } catch (err) {
      log.warn('could not register skill ' + entry.name + ': ' + messageOf(err))
    }
  }
  return count
}

/** Activate the row: register the bundled skill and the five tools. */
export function apply(ctx) {
  const env = process.env
  const log = {
    warn: (text) => ctx.logger?.warn?.('[dsh-openframeworks] ' + text),
    info: (text) => ctx.logger?.info?.('[dsh-openframeworks] ' + text),
    debug: (text) => ctx.logger?.debug?.('[dsh-openframeworks] ' + text),
  }

  const { entries, problems } = runtimes()
  for (const problem of problems) log.warn(problem)
  log.info(
    'active: ' + entries.length + ' runtime (' + entries.map((entry) => entry.id).join(', ') + '), ' + TOOL_NAMES.length + ' tools, ' + SKILL_FILES.length + ' skill',
  )

  const skillCount = registerSkills(ctx, log)
  log.info('registered ' + skillCount + ' bundled skill(s)')

  for (const tool of buildTools({ env, log })) {
    ctx.effect(() => ctx.tools.register(tool), 'dsh-openframeworks: tool ' + tool.name)
  }
}

/** Exported for the tracked checks. */
export const __internals = {
  parseSkillFile,
  readSkill,
  registerSkills,
  SKILL_FILES,
  TOOL_NAMES,
}
