/**
 * check-audio-node.mjs — dsh-audio's host half and its vendored WaveSurfer.js.
 *
 * The browser check (scripts/checks/check-client-bundles.mjs) proves the client
 * feeds WaveSurfer and draws no waveform itself. This one proves the other end:
 * the package pins and serves the exact vendored bytes the client loads, from
 * one authenticated read-only GET/HEAD route, and declares no npm dependency.
 *
 * Run: node packages/dsh-audio/checks/check-audio-node.mjs
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.dirname(here)
let failures = 0
let checked = 0
function check(label, actual, expected) {
  const ok = expected === undefined ? Boolean(actual) : actual === expected
  if (!ok) failures += 1
  checked += 1
  console.log((ok ? 'ok   ' : 'FAIL ') + label.padEnd(64) + (expected === undefined || ok ? '' : ' -> ' + JSON.stringify(actual)))
  return ok
}

const manifest = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'))
const index = await import(pathToFileURL(path.join(pkgRoot, 'lib', 'index.js')).href)

check('the package is a dsh bundle with a patch layer', manifest.dsh?.bundle?.patch, './cordis.patch.yml')
check('the package declares no npm dependency', manifest.dependencies === undefined && manifest.peerDependencies === undefined, true)
check('the host version constant is the package version', index.PLUGIN_VERSION, manifest.version)
check('the route is the one path the client loads', index.VENDOR_ROUTE, '/api/dsh-audio/vendor/wavesurfer.js')
check('the vendored file exists', existsSync(index.VENDOR_FILE), true)

const record = JSON.parse(readFileSync(path.join(pkgRoot, 'lib', 'vendor', 'VERSION.json'), 'utf8'))
const listed = JSON.parse(readFileSync(path.join(pkgRoot, 'vendor', 'package.json'), 'utf8'))
const bytes = readFileSync(index.VENDOR_FILE)
check('the vendored build is WaveSurfer.js at the pinned version', record.package === 'wavesurfer.js' && record.version === listed.dependencies['wavesurfer.js'], true)
check('the vendored bytes are the recorded bytes', record.files['lib/vendor/wavesurfer.min.js'].sha256 === createHash('sha256').update(bytes).digest('hex') && record.files['lib/vendor/wavesurfer.min.js'].bytes === statSync(index.VENDOR_FILE).size, true)
check('the vendored build is the self-contained classic script', bytes.toString('utf8').includes('e||self).WaveSurfer=t()'), true)

const routes = []
const ctx = {
  get: (name) => (name === 'connection' ? { fetch: { register: (route) => (routes.push(route), () => {}) } } : undefined),
  effect: (fn) => fn(),
  logger: { warn() {}, debug() {} },
}
index.apply(ctx)
check('activation registers exactly one route', routes.length === 1 && routes[0].path === index.VENDOR_ROUTE, true)
check('the route is GET and HEAD only', routes[0].methods.join(','), 'GET,HEAD')
const response = await routes[0].fetch(new Request('http://127.0.0.1/api/dsh-audio/vendor/wavesurfer.js', { method: 'GET' }))
check('the route answers 200 with JavaScript', response.status === 200 && /text\/javascript/.test(response.headers.get('content-type') ?? ''), true)
check('the route serves the vendored bytes the client asked for', Buffer.from(await response.arrayBuffer()).equals(bytes), true)
check('the route names its ETag and vendor', typeof response.headers.get('etag') === 'string' && response.headers.get('x-dsh-audio-vendor'), 'wavesurfer')
check('the audio viewer still declares its web client bundle', manifest.dsh.client?.platform === 'web' && manifest.exports['./client'] === './lib/client.js', true)

console.log('')
if (failures > 0) {
  console.log('check-audio-node: ' + failures + ' FAILED of ' + checked)
  process.exit(1)
}
console.log('check-audio-node: OK — ' + checked + ' assertions')
