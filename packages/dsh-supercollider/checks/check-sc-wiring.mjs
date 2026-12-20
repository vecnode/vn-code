// check-sc-wiring.mjs — drive the package's OWN contract, without the harness.
//
// Why this exists: the vncode pack has tracked checks that judge a bundle -
// route registrations, client bundles, launchers and the manifest - but none of
// them can tell you HERE whether this row mounts or whether its tools declare the
// output contract the registry enforces.
//
// The SuperCollider console tab was removed on request: this package is host-only
// now (no dsh.client, no lib/client.js, no right-bar seats). This check pins that
// absence, then drives the host row against a stub cordis context: eleven tools,
// three host routes and five skills, and that every tool declares what the tool
// registry requires.
//
// Run:  node scripts/checks/check-sc-wiring.mjs

const { readFileSync } = await import('node:fs')
const path = (await import('node:path')).default
const { fileURLToPath, pathToFileURL } = await import('node:url')

const repo = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const plugin = repo

let failures = 0
function check(label, actual, expected) {
  const ok = expected === undefined ? Boolean(actual) : actual === expected
  if (!ok) failures += 1
  console.log((ok ? 'ok   ' : 'FAIL ') + label.padEnd(58) + (ok ? '' : ' got ' + JSON.stringify(actual) + ' want ' + JSON.stringify(expected)))
  return ok
}

/** What a client bundle is allowed to require of the platform. */
const ALLOWED_REQUIRES = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom/client',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/cordis',
])

// ---------------------------------------------------------------- 1. the manifest
const pkg = JSON.parse(readFileSync(path.join(plugin, 'package.json'), 'utf8'))
check('package name is the row name', pkg.name, 'dsh-supercollider')
check('declares dsh.bundle.patch', pkg.dsh?.bundle?.patch, './cordis.patch.yml')
check('the SuperCollider tab is removed: no dsh.client', pkg.dsh?.client === undefined, true)
check('the SuperCollider tab is removed: no client export', pkg.exports?.['./client'] === undefined, true)
check('the SuperCollider tab is removed: no client bundle on disk', (await import('node:fs')).existsSync(path.join(plugin, 'lib', 'client.js')), false)
check('exports the engine on its own', pkg.exports?.['./engine'] !== undefined, true)
const patchSource = readFileSync(path.join(plugin, 'cordis.patch.yml'), 'utf8')
check('the patch file inserts the row', patchSource.includes('id: supercollider'), true)
// It may mention the word in prose (the file explains why there is none), so the
// KEY is what is checked, not the word.
check('the patch disables no core row', /^\s*disabled:\s*true/m.test(patchSource), false)
check('the patch has exactly one insert', (patchSource.match(/^\s*- insert:/gm) ?? []).length, 1)
check('the package ships no dependencies', pkg.dependencies === undefined, true)

// ---------------------------------------------------------------- 3. the row, under a stub context
const index = await import(pathToFileURL(path.join(plugin, 'lib', 'index.js')).href)
check('the row is named', index.name, pkg.name)
check('the row injects connection and tools', JSON.stringify(index.inject), JSON.stringify(['connection', 'tools']))
check('the row PLUGIN_VERSION matches package.json', index.PLUGIN_VERSION, pkg.version)

const registered = { tools: [], routes: [], skills: [], effects: 0 }
const connection = {
  fetch: {
    register: (route) => {
      registered.routes.push({ path: route.path, methods: route.methods })
      return () => {}
    },
  },
}
// `inject: ['connection', 'tools']` makes cordis expose those as `ctx.connection`
// / `ctx.tools`; the skill registry is resolved lazily through `ctx.get`. Both
// access paths are provided because the row uses both.
const ctx = {
  connection,
  tools: {
    register: (tool) => {
      registered.tools.push(tool)
      return () => {}
    },
  },
  effect: (fn) => {
    registered.effects += 1
    const off = fn()
    return typeof off === 'function' ? off : () => {}
  },
  logger: { info() {}, warn() {}, debug() {} },
  get(name) {
    if (name === 'connection') return connection
    if (name === 'skills') {
      return {
        register: (skill) => {
          registered.skills.push(skill)
          return () => {}
        },
      }
    }
    return undefined
  },
}

index.apply(ctx)

check('eleven tools registered', registered.tools.length, 11)
check(
  'the tool names are the documented eleven',
  JSON.stringify(registered.tools.map((tool) => tool.name)),
  JSON.stringify(['sc_status', 'sc_help', 'sc_check', 'sc_exec', 'sc_play', 'sc_capture', 'sc_project', 'sc_load', 'sc_synthdef', 'sc_nodes', 'sc_server']),
)
check('three routes registered', registered.routes.length, 3)
check(
  'the three host routes remain registered',
  JSON.stringify(registered.routes.map((route) => route.path)),
  JSON.stringify(['/api/dsh-supercollider/state', '/api/dsh-supercollider/console', '/api/dsh-supercollider/eval']),
)
check('every route is GET/HEAD/POST only', registered.routes.every((route) => route.methods.every((m) => ['GET', 'HEAD', 'POST'].includes(m))), true)
check('five skills registered', registered.skills.length, 5)
check('every skill carries a source string', registered.skills.every((skill) => typeof skill.source === 'string'), true)
check('every skill carries a file path', registered.skills.every((skill) => typeof skill.path === 'string'), true)
check('every skill carries content', registered.skills.every((skill) => typeof skill.content === 'string' && skill.content.length > 2000), true)
check('every skill carries a description', registered.skills.every((skill) => typeof skill.description === 'string' && skill.description.length > 40), true)

// The tool registry validates a returned value against `output.schema` and
// rejects a lossless-JSON violation. A declaration that cannot be satisfied is
// a tool that fails at the first call, so the shapes are checked here.
const problems = []
for (const tool of registered.tools) {
  if (typeof tool.execute !== 'function') problems.push(tool.name + ': no execute')
  if (typeof tool.description !== 'string' || tool.description.length < 80) problems.push(tool.name + ': thin description')
  const output = tool.output
  if (output === undefined || typeof output.render !== 'function') problems.push(tool.name + ': no output.render')
  if (output === undefined || output.schema === undefined) problems.push(tool.name + ': no output.schema')
  if (output !== undefined && typeof output.presentationMeta !== 'function') problems.push(tool.name + ': no presentationMeta')
  const parameters = tool.parameters
  if (parameters === undefined || parameters.type !== 'object') problems.push(tool.name + ': parameters is not an object schema')
  if (parameters?.additionalProperties !== false) problems.push(tool.name + ': parameters must refuse extra properties')
  if (typeof tool.presentCall !== 'function') problems.push(tool.name + ': no presentCall')
  if (typeof tool.presentResult !== 'function') problems.push(tool.name + ': no presentResult')
}
check('every tool satisfies the tool contract', JSON.stringify(problems), JSON.stringify([]))
if (problems.length > 0) for (const problem of problems) console.log('     ' + problem)

// The example library is reached THROUGH a tool, so the action has to be
// declared or the catalogue is unreachable however good the files are.
{
  const project = registered.tools.find((tool) => tool.name === 'sc_project')
  const actions = project?.parameters?.properties?.action?.enum ?? []
  check('sc_project offers the examples action', actions.includes('examples'), true)
  check('sc_project still offers its file actions', ['list', 'read', 'write', 'send'].every((entry) => actions.includes(entry)), true)
  check('the examples action is documented', /examples/.test(String(project?.description ?? '')), true)
}

// ---------------------------------------------------------------- done
console.log('')
console.log('dsh-supercollider wiring: ' + (failures === 0 ? 'ok' : failures + ' FAILURE(S)'))
process.exitCode = failures === 0 ? 0 : 1
