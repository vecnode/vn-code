// check-deliverables.mjs - dsh-deliverables' own contract, driven directly.
//
// This package is a GENERATED fork of the harness's deliverables bundle, so the
// check has two jobs a grep cannot do on its own:
//
//   1. the PATCH is present and is the one this package documents - a review
//      body that renders a binary image with the picture, a hover preview that
//      agrees, and a card that labels it "Image", with the shipped behaviour
//      kept for everything else;
//   2. the ADDED LOGIC behaves: the suffix test, Windows/posix/relative path
//      resolution and the `/api/file` URL are extracted from the committed
//      bundle and run, so a patch that compiles but resolves `..` wrongly (or
//      claims a text file as an image) fails here rather than in the GUI.
//
// It does not start a harness: the routes the fork serves are asserted by their
// presence, and the Review tab's React body needs the slot runtime the shell
// owns. The tracked check-client-bundles.mjs loads every browser bundle the way
// the app does; this check owns the fork's own text and helpers.
//
// Run:  node checks/check-deliverables.mjs
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkg = path.resolve(here, '..')
const read = (relative) => readFileSync(path.join(pkg, relative), 'utf8')

let checks = 0
let failures = 0
const check = (label, actual, expected) => {
  checks += 1
  const ok = expected === undefined ? Boolean(actual) : actual === expected
  if (!ok) failures += 1
  console.log((ok ? 'ok   ' : 'FAIL ') + label.padEnd(58) + (expected === undefined ? '' : ' ' + JSON.stringify(actual)))
  return ok
}

// --------------------------------------------------------------------------
// The generated files and their banner
// --------------------------------------------------------------------------
const clientPath = path.join(pkg, 'lib', 'client.js')
const hostPath = path.join(pkg, 'lib', 'index.js')
check('the generated browser half is committed', existsSync(clientPath))
check('the generated Node half is committed', existsSync(hostPath))
const client = read('lib/client.js')
const host = read('lib/index.js')

check('the browser half carries the generated banner', client.startsWith('// GENERATED - do not edit by hand.'))
check('the Node half carries the generated banner', host.startsWith('// GENERATED - do not edit by hand.'))
check('...and the browser banner names the core it forked', client.includes('@deepseek-ai/dsh-client-ui-deliverables@'))
check('...and lists the image patches', client.includes('draw an image change as the picture'))
check('...including the review-tab patch', client.includes('the review tab shows the picture for a binary image'))
check('...and the hover-preview patch', client.includes('the changed-file hover preview shows the picture'))
check('the Node banner names its inlined import patch', host.includes('inline remoteErrorOf'))

// --------------------------------------------------------------------------
// The Node half: the five routes, no harness import, the inlined marker check
// --------------------------------------------------------------------------
for (const route of ['/api/changes.summary', '/api/changes.diff', '/api/changes.open', '/api/present.open', '/api/present.host']) {
  check('the Node half still serves ' + route, host.includes(route))
}
check('the Node half imports no harness package', /^\s*import\s/m.test(host), false)
check('...because remoteErrorOf is inlined', host.includes('function remoteErrorOf(value)'))
check('...with the marker check the core used', host.includes('value.isDSHRemoteError === true'))
check('the Node half still injects the services the routes need',
  ['connection', 'sessionQuery', 'sessionController', 'workspaceFiles', 'fs', 'sandboxPolicy', 'workspaceChanges']
    .every((name) => host.includes('"' + name + '"')))

// --------------------------------------------------------------------------
// The browser half: the patch is wired where the review actually renders
// --------------------------------------------------------------------------
check('the review body renders ReviewImage for a binary image',
  client.includes('file.binary===true&&isReviewImagePath(file.path)?'))
check('...and passes the tab cwd so a relative path resolves', client.includes('(ReviewImage,{path:file.path,cwd:cwd})'))
check('the hover preview renders ReviewImage too',
  client.includes('isReviewImagePath(display)'))
check('...and passes its already-resolved display path', client.includes('(ReviewImage,{path:display,cwd:void 0})'))
check('the review header counts an image as Image', client.includes('isReviewImagePath(file.path)?"Image":t(`changes.binary`)'))
check('a single-file card labels an image as Image', client.includes('isReviewImagePath(singleFile.path)?"Image"'))
check('the image body is an img over the harness file route', client.includes('"data-review-image":true') && client.includes('"api/file?path="'))
check('a failed load says so instead of a broken picture', client.includes('This image could not be read from that path.'))
check('the shipped comparison is still the fallback', client.includes('(FileDiff,{state:diffState,split,wrap,t,retry:'))
check('the shipped binary sentence is untouched for non-images', client.includes('t(`diff.binary`)'))

// --------------------------------------------------------------------------
// The bundle layer: the core row is off, this package is on
// --------------------------------------------------------------------------
const layer = read('cordis.patch.yml')
check('the layer disables the shipped row', /-\s+id:\s*ui-deliverables\s*\n\s+disabled:\s*true/.test(layer))
check('...and inserts this package', /name:\s*'dsh-deliverables'/.test(layer))
const manifest = JSON.parse(read('package.json'))
check('the manifest carries the bundle layer', manifest.dsh && manifest.dsh.bundle && manifest.dsh.bundle.patch, './cordis.patch.yml')
check('...and is a web client module', manifest.dsh && manifest.dsh.client && manifest.dsh.client.platform, 'web')
check('...waiting for the right-bar service it registers into',
  Array.isArray(manifest.dsh.client.inject) && manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar-right'))

// --------------------------------------------------------------------------
// The added logic, RUN. Extract the helper block the patch inserted and give it
// a browser-shaped `document` to build URLs against.
// --------------------------------------------------------------------------
const start = client.indexOf('const REVIEW_IMAGE_SUFFIXES=')
const end = client.indexOf('function ReviewImage({path,cwd}){')
check('the image helpers are a contiguous block in the bundle', start >= 0 && end > start)
const helpers = client.slice(start, end)
const sandbox = { URL, document: { baseURI: 'http://127.0.0.1:3080/' } }
const api = vm.runInNewContext(
  helpers + '\n;({ isReviewImagePath, reviewImageAbsolute, reviewImageUrl, reviewImageSuffix })',
  sandbox,
)

for (const name of ['a.png', 'b.JPG', 'c.jpeg', 'd.gif', 'e.webp', 'f.avif', 'g.bmp', 'h.ico', 'i.svg', 'nested/dir/j.PNG']) {
  check('claims an image: ' + name, api.isReviewImagePath(name), true)
}
for (const name of ['a.txt', 'b.md', 'c.psd', 'd.heic', 'e.raw', 'no-extension', 'dir.png/file.txt', '.png']) {
  check('refuses a non-image: ' + name, api.isReviewImagePath(name), false)
}

check('a Windows drive path is already absolute',
  api.reviewImageAbsolute('D:/pictures/a.png', 'C:/work/repo'), 'D:/pictures/a.png')
check('a posix absolute path is left alone',
  api.reviewImageAbsolute('/tmp/a.png', '/work/repo'), '/tmp/a.png')
check('a relative path joins the working directory',
  api.reviewImageAbsolute('assets/a.png', 'C:/work/repo'), 'C:/work/repo/assets/a.png')
check('...with backslashes normalised on both sides',
  api.reviewImageAbsolute('assets\\a.png', 'C:\\work\\repo\\'), 'C:/work/repo/assets/a.png')
check('a `..` segment walks up the working directory',
  api.reviewImageAbsolute('../shared/a.png', 'C:/work/repo'), 'C:/work/shared/a.png')
check('a leading `./` is dropped',
  api.reviewImageAbsolute('./assets/a.png', 'C:/work/repo'), 'C:/work/repo/assets/a.png')

const url = api.reviewImageUrl('assets/vncode-banner6.png', 'C:/work/repo')
check('the image URL is the harness file route', url.startsWith('http://127.0.0.1:3080/api/file?path='), true)
check('...carrying the encoded absolute path',
  url, 'http://127.0.0.1:3080/api/file?path=' + encodeURIComponent('C:/work/repo/assets/vncode-banner6.png'))

console.log(failures === 0 ? 'all ' + checks + ' deliverables checks passed' : failures + ' of ' + checks + ' deliverables checks FAILED')
process.exitCode = failures === 0 ? 0 : 1
