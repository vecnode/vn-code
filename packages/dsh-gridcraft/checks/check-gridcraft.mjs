// check-gridcraft.mjs - dsh-gridcraft's own contract, driven directly.
//
// The row is an argv builder, a command-id parser, a scoped path policy and a
// catalog parser; none of that needs GridCraft installed. The live half drives
// `gridcraft-cli version` when a binary is found and says so when not.
//
// Run:  node checks/check-gridcraft.mjs
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  assertPathAllowed,
  buildConvertArgs,
  buildProbeArgs,
  buildReadArgs,
  buildRunArgs,
  isCommandId,
  parseCommandCatalog,
  resolveGridCli,
  runGrid,
} from '../lib/grid.js'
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

console.log('# dsh-gridcraft')

// --------------------------------------------------------------- the row
check('the package names the row', pkg.name, 'dsh-gridcraft')
check('the marker matches package.json', PLUGIN_VERSION, pkg.version)
check('the bundle points at its patch', pkg.dsh.bundle.patch, './cordis.patch.yml')
check('no npm dependency is declared', Object.keys(pkg.dependencies ?? {}).length, 0)
check('host-only: no browser half is declared', pkg.dsh.client === undefined && pkg.exports['./client'] === undefined, true)
check('the patch inserts one row', /id:\s*gridcraft\b/.test(readFileSync(path.join(here, '..', 'cordis.patch.yml'), 'utf8')))
check('createDeps carries the row context', Boolean(createDeps({ logger: {} }, { env: {}, platform: 'linux' }).ctx))
check('the activation line names the install source when missing', /DSH_GRIDCRAFT_CLI/.test(activationLine({ command: '' })))

// --------------------------------------------------------------- the tools
const tools = buildTools({ ctx: { get: () => undefined }, env: {}, platform: 'win32' })
check('five tools are registered', tools.length, 5)
check(
  'their names are the documented surface',
  tools.map((tool) => tool.name).join(','),
  'grid_status,grid_commands,grid_run,grid_export,grid_read',
)
for (const tool of tools) {
  check(tool.name + ': has a closed schema', Boolean(tool.parameters && tool.parameters.type === 'object' && tool.parameters.additionalProperties === false))
  check(tool.name + ': answers text and a view', Boolean(tool.output && tool.output.schema && tool.output.schema.required.join(',') === 'text,view'))
  check(tool.name + ': describes itself', typeof tool.description === 'string' && tool.description.length > 80)
  check(tool.name + ': is executed by a function', Boolean(typeof tool.execute === 'function' && typeof tool.presentCall === 'function' && typeof tool.presentResult === 'function'))
}

// --------------------------------------------------------------- the ids
check('camelCase and dotted ids are commands', isCommandId('cell.set') && isCommandId('file.saveAs') && isCommandId('range.setValues'), true)
check('a bare word is not a command', isCommandId('set'), false)
check('a flag-shaped id is not a command', isCommandId('--out'), false)
check('an id with a space is not a command', isCommandId('cell. set'), false)

const catalog = parseCommandCatalog(JSON.stringify([
  { id: 'cell.set', label: 'Set Cell', menu: ['Home'], params: '{cell, input}', shortcut: null },
  { id: 'not a command', label: 'bad' },
  { id: 'range.setValues', label: 'Set Range', params: '{range?, values}' },
]))
check('the JSON catalog parser keeps the valid rows', catalog.map((row) => row.id).join(','), 'cell.set,range.setValues')
check('the parser keeps the label and parameters', catalog[0].label + '|' + catalog[0].params, 'Set Cell|{cell, input}')
check('an invalid JSON answer is an empty catalog, not a crash', parseCommandCatalog('not json').length, 0)

// --------------------------------------------------------------- the argv
check(
  'a new workbook runs each command in order and writes --out',
  JSON.stringify(buildRunArgs({ commands: ['cell.set={"cell":"A1","input":"Hello"}'], out: 'C:/w/sheets/a.xlsx' })),
  JSON.stringify(['run', '--cmd', 'cell.set={"cell":"A1","input":"Hello"}', '--out', 'C:/w/sheets/a.xlsx']),
)
check(
  'editing an existing workbook passes --in',
  JSON.stringify(buildRunArgs({ file: 'C:/w/in.xlsx', commands: ['cell.set={"cell":"C3","input":"42"}'], out: 'C:/w/out.xlsx' })),
  JSON.stringify(['run', '--in', 'C:/w/in.xlsx', '--cmd', 'cell.set={"cell":"C3","input":"42"}', '--out', 'C:/w/out.xlsx']),
)
check(
  'a sample, print range and out stay in argv',
  JSON.stringify(buildRunArgs({ sample: 'budget', commands: ['cell.set={"cell":"A1","input":"x"}'], out: 'C:/w/a.xlsx', print: 'A1:D20' })),
  JSON.stringify(['run', '--sample', 'budget', '--cmd', 'cell.set={"cell":"A1","input":"x"}', '--print', 'A1:D20', '--out', 'C:/w/a.xlsx']),
)
let both = false
try {
  buildRunArgs({ file: 'a.xlsx', sample: 'budget', out: 'b.xlsx' })
} catch {
  both = true
}
check('file and sample together are refused', both, true)
let badId = false
try {
  buildRunArgs({ commands: ['not a command'], out: 'C:/w/a.xlsx' })
} catch {
  badId = true
}
check('a bad command id is refused before the CLI', badId, true)
let badJson = false
try {
  buildRunArgs({ commands: ['cell.set={oops'], out: 'C:/w/a.xlsx' })
} catch {
  badJson = true
}
check('a bad JSON argument is refused before the CLI', badJson, true)
check('convert names input, output and optional sheet', JSON.stringify(buildConvertArgs({ file: 'a.xlsx', out: 'a.pdf', sheet: 'Sales' })), JSON.stringify(['convert', 'a.xlsx', 'a.pdf', '--sheet', 'Sales']))
check('info read asks for JSON', JSON.stringify(buildReadArgs({ file: 'a.xlsx', mode: 'info' })), JSON.stringify(['info', 'a.xlsx', '--json']))
check(
  'cat read carries sheet, range, formulas and csv',
  JSON.stringify(buildReadArgs({ file: 'a.xlsx', mode: 'cat', sheet: 'Sales', range: 'A1:D20', formulas: true, csv: true })),
  JSON.stringify(['cat', 'a.xlsx', '--sheet', 'Sales', '--range', 'A1:D20', '--formulas', '--csv']),
)
check('the version probe uses the version subcommand', JSON.stringify(buildProbeArgs('version')), JSON.stringify(['version']))
check('the commands probe asks for JSON', JSON.stringify(buildProbeArgs('commands')), JSON.stringify(['commands', '--json']))

// --------------------------------------------------------------- the scope
{
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-gridcraft-scope-'))
  const workspace = path.join(root, 'workspace')
  const outside = path.join(root, 'outside')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(outside, { recursive: true })
  const insideFile = path.join(workspace, 'a.xlsx')
  const outsideFile = path.join(outside, 'b.xlsx')
  writeFileSync(insideFile, 'x')
  writeFileSync(outsideFile, 'x')
  check('a path inside the workspace is allowed', assertPathAllowed({ target: insideFile, workspace, platform: 'win32' }).toLowerCase(), insideFile.toLowerCase())
  let escaped = false
  try {
    assertPathAllowed({ target: path.join(workspace, '..', 'outside', 'b.xlsx'), workspace, platform: 'win32' })
  } catch {
    escaped = true
  }
  check('a path outside the workspace is refused', escaped, true)
  let outsideRead = false
  try {
    assertPathAllowed({ target: outsideFile, workspace, platform: 'win32' })
  } catch {
    outsideRead = true
  }
  check('an absolute outside path is refused too', outsideRead, true)
  check('an allowRoot admits that folder for this call', assertPathAllowed({ target: outsideFile, workspace, allowRoot: outside, platform: 'win32' }).toLowerCase(), outsideFile.toLowerCase())
  rmSync(root, { recursive: true, force: true })
}

// --------------------------------------------------------------- resolution
{
  const override = resolveGridCli({ DSH_GRIDCRAFT_CLI: process.execPath, PATH: '' }, 'linux')
  check('DSH_GRIDCRAFT_CLI wins when it exists', override.command + '|' + override.source, process.execPath + '|DSH_GRIDCRAFT_CLI')
  check('a missing override is named, not silently ignored', resolveGridCli({ DSH_GRIDCRAFT_CLI: path.join(tmpdir(), 'no-such-gridcraft-cli'), PATH: '' }, 'linux').source, 'missing-override')
  const missing = resolveGridCli({ PATH: path.join(tmpdir(), 'no-such-dir-gridcraft'), DSH_GRIDCRAFT_CLI: '' }, 'linux')
  check('no binary anywhere is an honest empty command', missing.command === '' && missing.source === 'missing', true)
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-gridcraft-install-'))
  const fake = path.join(root, 'GridCraft', 'gridcraft-cli.exe')
  mkdirSync(path.dirname(fake), { recursive: true })
  writeFileSync(fake, 'x')
  const viaStandard = resolveGridCli({ PATH: '', ProgramFiles: root, DSH_GRIDCRAFT_CLI: '' }, 'win32')
  check('the normal Windows install folder is found without PATH', viaStandard.command.toLowerCase(), fake.toLowerCase())
  const binDir = path.join(root, 'bin')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(path.join(binDir, 'gridcraft-cli.cmd'), 'x')
  const viaPath = resolveGridCli({ PATH: binDir, DSH_GRIDCRAFT_CLI: '' }, 'win32')
  check('a PATH entry is found before a standard folder', viaPath.source + '|' + path.basename(viaPath.command), 'PATH|gridcraft-cli.cmd')
  rmSync(root, { recursive: true, force: true })
}

// --------------------------------------------------------------- the runner
{
  const ran = await runGrid(process.execPath, ['-e', 'console.log("gridcraft runner ok")'], { env: process.env, timeoutMs: 20_000 })
  check('runGrid spawns argv without a shell and captures stdout', ran.code + '|' + ran.stdout.trim(), '0|gridcraft runner ok')
  const missing = await runGrid(path.join(tmpdir(), 'no-such-gridcraft-cli-xyz'), ['version'], { env: process.env, timeoutMs: 5_000 })
  check('a missing binary answers with a code, not a throw', missing.code === -1 && missing.stderr.length > 0, true)
}

// --------------------------------------------------------------- the skills
{
  const skillsRoot = path.join(here, '..', 'skills')
  const names = ['gridcraft-commands', 'gridcraft-sheets', 'gridcraft-export']
  for (const name of names) {
    const file = path.join(skillsRoot, name, 'SKILL.md')
    check('skill ' + name + ' has a SKILL.md', existsSync(file), true)
    if (!existsSync(file)) continue
    const text = readFileSync(file, 'utf8')
    check('skill ' + name + ' has frontmatter', text.startsWith('---\n'), true)
    check('skill ' + name + ' names the plugin surface', /grid_(status|commands|run|export|read)/.test(text), true)
  }
}

// --------------------------------------------------------------- live half
const live = resolveGridCli(process.env, process.platform)
if (live.command === '') {
  console.log('skip the live GridCraft probe (no gridcraft-cli found; the pure half above is the contract)')
} else {
  const version = await runGrid(live.command, buildProbeArgs('version'), { env: process.env, timeoutMs: 20_000 })
  check('the live CLI answers version', version.code, 0)
  check('the live CLI names itself', /gridcraft/i.test(version.stdout + version.stderr), true)
}

console.log('')
if (failures > 0) {
  console.log(failures + ' check(s) FAILED of ' + checks)
  process.exit(1)
}
console.log('all ' + checks + ' checks passed')
