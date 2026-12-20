// check-wordcraft.mjs - dsh-wordcraft's own contract, driven directly.
//
// The row is an argv builder, a command-id parser, a scoped path policy and a
// catalog parser; none of that needs WordCraft installed. The live half drives
// `wordcraft-cli --version` when a binary is found and says so when not.
//
// Run:  node checks/check-wordcraft.mjs
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  assertPathAllowed,
  buildExportArgs,
  buildProbeArgs,
  buildReadArgs,
  buildRunArgs,
  isCommandId,
  parseCommandCatalog,
  resolveWordCli,
  runWord,
} from '../lib/word.js'
import { buildTools } from '../lib/tools.js'
import { PLUGIN_VERSION, createDeps, activationLine } from '../lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8'))

let checks = 0
let failures = 0
const check = (label, actual, expected) => {
  checks += 1
  const ok = expected === undefined ? Boolean(actual) : actual === expected
  if (!ok) failures += 1
  console.log((ok ? 'ok   ' : 'FAIL ') + label.padEnd(54) + (expected === undefined ? '' : ' ' + JSON.stringify(actual)))
  return ok
}

console.log('# dsh-wordcraft')

// --------------------------------------------------------------- the row
check('the package names the row', pkg.name, 'dsh-wordcraft')
check('the marker matches package.json', PLUGIN_VERSION, pkg.version)
check('the bundle points at its patch', pkg.dsh.bundle.patch, './cordis.patch.yml')
check('no npm dependency is declared', Object.keys(pkg.dependencies ?? {}).length, 0)
check('host-only: no browser half is declared', pkg.dsh.client === undefined && pkg.exports['./client'] === undefined, true)
check('the patch inserts one row', /id:\s*wordcraft\b/.test(readFileSync(path.join(here, '..', 'cordis.patch.yml'), 'utf8')))
check('createDeps carries the row context', Boolean(createDeps({ logger: {} }, { env: {}, platform: 'linux' }).ctx))
check('the activation line names the install source when missing', /DSH_WORDCRAFT_CLI/.test(activationLine({ command: '' })))

// --------------------------------------------------------------- the tools
const tools = buildTools({ ctx: { get: () => undefined }, env: {}, platform: 'win32' })
check('five tools are registered', tools.length, 5)
check(
  'their names are the documented surface',
  tools.map((tool) => tool.name).join(','),
  'word_status,word_commands,word_run,word_export,word_read',
)
for (const tool of tools) {
  check(tool.name + ': has a closed schema', Boolean(tool.parameters && tool.parameters.type === 'object' && tool.parameters.additionalProperties === false))
  check(tool.name + ': answers text and a view', Boolean(tool.output && tool.output.schema && tool.output.schema.required.join(',') === 'text,view'))
  check(tool.name + ': describes itself', typeof tool.description === 'string' && tool.description.length > 80)
  check(tool.name + ': is executed by a function', Boolean(typeof tool.execute === 'function' && typeof tool.presentCall === 'function' && typeof tool.presentResult === 'function'))
}

// --------------------------------------------------------------- the ids
check('a dotted camelCase id is a command', isCommandId('file.new') && isCommandId('text.insert') && isCommandId('format.allCaps'), true)
check('a bare word is not a command', isCommandId('insert'), false)
check('a flag-shaped id is not a command', isCommandId('--save'), false)
check('an id with a space is not a command', isCommandId('text. insert'), false)

const catalog = parseCommandCatalog(JSON.stringify([
  { id: 'text.insert', label: 'Type Text', location: 'Editing', mutates: true, params: '{"text": string}' },
  { id: 'not a command', label: 'bad' },
  { id: 'file.new', label: 'New', params: '{"template"?: string}' },
]))
check('the JSON catalog parser keeps the valid rows', catalog.map((row) => row.id).join(','), 'text.insert,file.new')
check('the parser keeps the label and parameters', catalog[0].label + '|' + catalog[0].params, 'Type Text|{"text": string}')
check('an invalid JSON answer is an empty catalog, not a crash', parseCommandCatalog('not json').length, 0)

// --------------------------------------------------------------- the argv
check(
  'a new document gets a blank file.new and each command in order',
  JSON.stringify(buildRunArgs({ commands: ['text.insert={"text":"Hello","paragraphs":true}'], save: 'C:/w/documents/a.docx' })),
  JSON.stringify(['run', '--cmd', 'file.new={"template":"blank"}', '--cmd', 'text.insert={"text":"Hello","paragraphs":true}', '--save', 'C:/w/documents/a.docx']),
)
check(
  'an explicit template is not given a second file.new',
  JSON.stringify(buildRunArgs({ commands: ['file.new={"template":"sample"}', 'text.insert={"text":"Hi"}'], save: 'C:/w/a.docx' })),
  JSON.stringify(['run', '--cmd', 'file.new={"template":"sample"}', '--cmd', 'text.insert={"text":"Hi"}', '--save', 'C:/w/a.docx']),
)
check(
  'editing an existing document passes --file and does not invent file.new',
  JSON.stringify(buildRunArgs({ file: 'C:/w/in.docx', commands: ['format.bold={"value":true}'], save: 'C:/w/out.docx', author: 'Ada', page: 2, scale: 1.5 })),
  JSON.stringify(['run', '--file', 'C:/w/in.docx', '--cmd', 'format.bold={"value":true}', '--author', 'Ada', '--page', '2', '--scale', '1.5', '--save', 'C:/w/out.docx']),
)
let badId = false
try {
  buildRunArgs({ commands: ['not a command'], save: 'C:/w/a.docx' })
} catch {
  badId = true
}
check('a bad command id is refused before the CLI', badId, true)
let badJson = false
try {
  buildRunArgs({ commands: ['text.insert={oops'], save: 'C:/w/a.docx' })
} catch {
  badJson = true
}
check('a bad JSON argument is refused before the CLI', badJson, true)
check(
  'a PDF export is a convert, with markup/strict flags only when asked',
  JSON.stringify(buildExportArgs({ file: 'C:/w/a.docx', out: 'C:/w/a.pdf', markup: true, strict: true })),
  JSON.stringify(['convert', 'C:/w/a.docx', 'C:/w/a.pdf', '--markup', '--strict']),
)
check(
  'a PNG export is a render with page/scale and strict',
  JSON.stringify(buildExportArgs({ file: 'C:/w/a.docx', out: 'C:/w/a.PNG', page: 2, scale: 1.5, strict: true })),
  JSON.stringify(['render', 'C:/w/a.docx', 'C:/w/a.PNG', '--page', '2', '--scale', '1.5', '--strict']),
)
check('text/info/inspect are the three read modes', JSON.stringify(buildReadArgs({ file: 'a.docx', mode: 'inspect' })), JSON.stringify(['inspect', 'a.docx']))
check('the version probe uses --version', JSON.stringify(buildProbeArgs('version')), JSON.stringify(['--version']))
check('the commands probe asks for JSON', JSON.stringify(buildProbeArgs('commands')), JSON.stringify(['commands', '--json']))

// --------------------------------------------------------------- the scope
{
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-wordcraft-scope-'))
  const workspace = path.join(root, 'workspace')
  const outside = path.join(root, 'outside')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(outside, { recursive: true })
  const insideFile = path.join(workspace, 'a.docx')
  const outsideFile = path.join(outside, 'b.docx')
  writeFileSync(insideFile, 'x')
  writeFileSync(outsideFile, 'x')
  check('a path inside the workspace is allowed', assertPathAllowed({ target: insideFile, workspace, platform: 'win32' }).toLowerCase(), insideFile.toLowerCase())
  let escaped = false
  try {
    assertPathAllowed({ target: path.join(workspace, '..', 'outside', 'b.docx'), workspace, platform: 'win32' })
  } catch {
    escaped = true
  }
  check('a path outside the workspace is refused', escaped, true)
  let escapeRead = false
  try {
    assertPathAllowed({ target: outsideFile, workspace, platform: 'win32' })
  } catch {
    escapeRead = true
  }
  check('an absolute outside path is refused too', escapeRead, true)
  check('an allowRoot admits that folder for this call', assertPathAllowed({ target: outsideFile, workspace, allowRoot: outside, platform: 'win32' }).toLowerCase(), outsideFile.toLowerCase())
  rmSync(root, { recursive: true, force: true })
}

// --------------------------------------------------------------- resolution
{
  const override = resolveWordCli({ DSH_WORDCRAFT_CLI: process.execPath, PATH: '' }, 'linux')
  check('DSH_WORDCRAFT_CLI wins when it exists', override.command + '|' + override.source, process.execPath + '|DSH_WORDCRAFT_CLI')
  check('a missing override is named, not silently ignored', resolveWordCli({ DSH_WORDCRAFT_CLI: path.join(tmpdir(), 'no-such-wordcraft-cli'), PATH: '' }, 'linux').source, 'missing-override')
  const missing = resolveWordCli({ PATH: path.join(tmpdir(), 'no-such-dir-wordcraft'), DSH_WORDCRAFT_CLI: '' }, 'linux')
  check('no binary anywhere is an honest empty command', missing.command === '' && missing.source === 'missing', true)
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-wordcraft-install-'))
  const fake = path.join(root, 'WordCraft', 'wordcraft-cli.exe')
  mkdirSync(path.dirname(fake), { recursive: true })
  writeFileSync(fake, 'x')
  const viaStandard = resolveWordCli({ PATH: '', ProgramFiles: root, DSH_WORDCRAFT_CLI: '' }, 'win32')
  check('the normal Windows install folder is found without PATH', viaStandard.command.toLowerCase(), fake.toLowerCase())
  const binDir = path.join(root, 'bin')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(path.join(binDir, 'wordcraft-cli.cmd'), 'x')
  const viaPath = resolveWordCli({ PATH: binDir, DSH_WORDCRAFT_CLI: '' }, 'win32')
  check('a PATH entry is found before a standard folder', viaPath.source + '|' + path.basename(viaPath.command), 'PATH|wordcraft-cli.cmd')
  rmSync(root, { recursive: true, force: true })
}

// --------------------------------------------------------------- the runner
{
  const ran = await runWord(process.execPath, ['-e', 'console.log("wordcraft runner ok")'], { env: process.env, timeoutMs: 20_000 })
  check('runWord spawns argv without a shell and captures stdout', ran.code + '|' + ran.stdout.trim(), '0|wordcraft runner ok')
  const missing = await runWord(path.join(tmpdir(), 'no-such-wordcraft-cli-xyz'), ['--version'], { env: process.env, timeoutMs: 5_000 })
  check('a missing binary answers with a code, not a throw', missing.code === -1 && missing.stderr.length > 0, true)
}

// --------------------------------------------------------------- the skills
{
  const skillsRoot = path.join(here, '..', 'skills')
  const names = ['wordcraft-commands', 'wordcraft-documents', 'wordcraft-export']
  for (const name of names) {
    const file = path.join(skillsRoot, name, 'SKILL.md')
    check('skill ' + name + ' has a SKILL.md', existsSync(file), true)
    if (!existsSync(file)) continue
    const text = readFileSync(file, 'utf8')
    check('skill ' + name + ' has frontmatter', /^---\n[\s\S]*?name:\s*wordcraft-commands/m.test(text) || text.startsWith('---\n'), true)
    check('skill ' + name + ' names the plugin surface', /word_(status|commands|run|export|read)/.test(text), true)
  }
}

// --------------------------------------------------------------- live half
const live = resolveWordCli(process.env, process.platform)
if (live.command === '') {
  console.log('skip the live WordCraft probe (no wordcraft-cli found; the pure half above is the contract)')
} else {
  const version = await runWord(live.command, buildProbeArgs('version'), { env: process.env, timeoutMs: 20_000 })
  check('the live CLI answers --version', version.code, 0)
  check('the live CLI names itself', /wordcraft/i.test(version.stdout + version.stderr), true)
}

console.log('')
if (failures > 0) {
  console.log(failures + ' check(s) FAILED of ' + checks)
  process.exit(1)
}
console.log('all ' + checks + ' checks passed')
