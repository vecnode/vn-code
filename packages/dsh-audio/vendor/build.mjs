/**
 * dsh-audio — the vendored WaveSurfer.js build.
 *
 * WaveSurfer.js is the one engine the audio viewer needs in the browser. The
 * harness profile installs a bundle as a live LINK, so a package dependency is
 * never installed and the browser half cannot `import 'wavesurfer.js'` - the
 * library is therefore vendored, exactly like dsh-pdf's pdf.js, dsh-diagrams'
 * Mermaid and the p5.js build under dsh-p5js.
 *
 * The classic UMD build (`dist/wavesurfer.min.js`) is one self-contained file:
 * it needs no module graph and exposes `window.WaveSurfer`. The host serves
 * those exact bytes from the package's read-only vendor route.
 *
 * Usage:
 *   node build.mjs            rebuild the vendored library from the pinned version
 *   node build.mjs --check    report drift against lib/vendor/VERSION.json
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.dirname(here)
const outDir = path.join(pkgRoot, 'lib', 'vendor')
const versionFile = path.join(outDir, 'VERSION.json')
const check = process.argv.includes('--check')

const pin = JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8'))
const version = pin.dependencies['wavesurfer.js']
if (typeof version !== 'string' || version.length === 0) {
  console.error('[dsh-audio/vendor] vendor/package.json pins no wavesurfer.js version')
  process.exit(1)
}

/** The files copied out of the installed package: source path -> published name. */
const FILES = [
  ['dist/wavesurfer.min.js', 'wavesurfer.min.js'],
  ['LICENSE', 'LICENSE'],
]

/** `sha256` of one file's bytes. */
function hash(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/** Install the pin when it is not installed yet. */
function install() {
  if (existsSync(path.join(here, 'node_modules', 'wavesurfer.js', 'package.json'))) return true
  console.log('[dsh-audio/vendor] installing wavesurfer.js@' + version + ' ...')
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const result = spawnSync(npm, ['install', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: here,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (result.status !== 0) {
    console.error('[dsh-audio/vendor] npm install failed with status ' + String(result.status))
    return false
  }
  return existsSync(path.join(here, 'node_modules', 'wavesurfer.js', 'package.json'))
}

if (check) {
  const failures = []
  if (!existsSync(versionFile)) {
    console.error('[dsh-audio/vendor] lib/vendor/VERSION.json is missing - run `node build.mjs`')
    process.exit(1)
  }
  const recorded = JSON.parse(readFileSync(versionFile, 'utf8'))
  if (recorded.version !== version) {
    failures.push('VERSION.json records WaveSurfer.js ' + String(recorded.version) + ', vendor/package.json pins ' + version)
  }
  for (const [, published] of FILES) {
    const file = path.join(outDir, published)
    if (!existsSync(file)) {
      failures.push(published + ' is missing from lib/vendor/')
      continue
    }
    const entry = recorded.files?.['lib/vendor/' + published]
    if (entry === undefined) {
      failures.push(published + ' is not recorded in VERSION.json')
      continue
    }
    const size = statSync(file).size
    const sha256 = hash(file)
    if (entry.bytes !== size) failures.push(published + ': recorded ' + entry.bytes + ' bytes, is ' + size)
    if (entry.sha256 !== sha256) failures.push(published + ': sha256 differs from the recorded one')
  }
  if (failures.length > 0) {
    console.error('[dsh-audio/vendor] the vendored library does not match its record:')
    for (const failure of failures) console.error('  - ' + failure)
    process.exit(1)
  }
  console.log('[dsh-audio/vendor] ok - WaveSurfer.js ' + version + ' matches lib/vendor/VERSION.json (checked offline)')
  process.exit(0)
}

if (!install()) {
  console.error('[dsh-audio/vendor] wavesurfer.js is not installed and could not be installed')
  process.exit(1)
}
const packageRoot = path.join(here, 'node_modules', 'wavesurfer.js')
const installed = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'))
if (installed.version !== version) {
  console.error('[dsh-audio/vendor] node_modules holds wavesurfer.js ' + String(installed.version) + ', the pin is ' + version)
  process.exit(1)
}

mkdirSync(outDir, { recursive: true })
const files = {}
for (const [source, published] of FILES) {
  const from = path.join(packageRoot, source)
  if (!existsSync(from)) {
    console.error('[dsh-audio/vendor] wavesurfer.js ' + version + ' has no ' + source + ' - the pin is wrong for this layout')
    process.exit(1)
  }
  const to = path.join(outDir, published)
  copyFileSync(from, to)
  files['lib/vendor/' + published] = { bytes: statSync(to).size, sha256: hash(to) }
}

const record = {
  package: 'wavesurfer.js',
  version,
  upstream: 'https://github.com/katspaugh/wavesurfer.js',
  license: 'BSD-3-Clause',
  files,
  notices: ['lib/vendor/LICENSE'],
  why: 'the self-contained classic-script build the audio tab hands to a page with no bundler and no node_modules link',
  note: 'GENERATED by vendor/build.mjs - never hand-edit anything under lib/vendor/.',
}
writeFileSync(versionFile, JSON.stringify(record, null, 2) + '\n')
console.log('[dsh-audio/vendor] wrote WaveSurfer.js ' + version + ' -> lib/vendor/wavesurfer.min.js (' + files['lib/vendor/wavesurfer.min.js'].bytes + ' bytes)')
