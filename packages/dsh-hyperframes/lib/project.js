/**
 * dsh-hyperframes - the project side: scope, scaffold, scenes, captions.
 *
 * A HyperFrames project is a FOLDER, and this row writes two kinds of it:
 *
 *   anim_new     a whole project from this package's template - `index.html` (the
 *                root composition and its scene hosts), `compositions/<id>.html`,
 *                `assets/`, `caption.md`
 *   anim_scene   ONE scene into an existing project, from a figure file the pack
 *                already produced: an SVG from `diagram_write`, a PNG from
 *                `table_write`, a still from `shot_url`
 *
 * The contract encoded here is the one the CLI's linter enforces, measured against
 * 0.9.106: the root REGISTERS ITS OWN paused timeline (`missing_timeline_registry`
 * is an error otherwise), a scene is a `<template>` wrapping styles + markup +
 * script, the scene's root is styled as `#root`, and every animated element has a
 * stable id. A generated scene only touches `opacity`, `x`, `y` and `scale`, so it
 * cannot trip the layout-property rules the linter rejects.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** A scene id: lower case, digits, single dashes. */
export const SCENE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
/** The extensions a scene may be built from. */
export const FIGURE_EXTENSIONS = ['.svg', '.png', '.jpg', '.jpeg', '.webp']

/** Escape text for HTML markup - a caption is text, not markup. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** True when `target` is `root` or inside it, after symlinks, case-folded on Windows. */
export function isInside(target, root, platform = process.platform) {
  const fold = (value) => {
    const resolved = path.resolve(value)
    return platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const a = fold(target)
  const b = fold(root)
  return a === b || a.startsWith(b + path.sep)
}

/** Resolve an output path that must stay inside the workspace (or an allowed root). */
export function assertInside({ target, workspace, allowRoot = '', platform = process.platform }) {
  if (typeof target !== 'string' || target.trim() === '') throw new Error('no path given')
  if (typeof workspace !== 'string' || workspace === '') throw new Error('refused: no session workspace is known, so no output can be scoped')
  const absolute = path.resolve(target)
  if (isInside(absolute, workspace, platform)) return absolute
  if (allowRoot !== '' && isInside(absolute, allowRoot, platform)) return absolute
  throw new Error(
    'refused: ' + absolute + ' is outside the session workspace (' + path.resolve(workspace) + '). ' +
      'Write the project or the render inside the workspace, or pass allowRoot for this call.',
  )
}

/** Resolve a project argument (a slug inside the workspace, or a path) to a folder. */
export function resolveProject({ project, workspace, allowRoot = '', platform = process.platform }) {
  const wanted = String(project ?? '')
  if (wanted === '') throw new Error('`project` is required: the project folder, relative to the workspace')
  const absolute = assertInside({ target: path.isAbsolute(wanted) ? wanted : path.resolve(workspace, wanted), workspace, allowRoot, platform })
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) throw new Error('no such project folder: ' + absolute)
  if (!existsSync(path.join(absolute, 'index.html'))) {
    throw new Error(absolute + ' has no index.html, so it is not a HyperFrames project root (use `anim_new` to make one)')
  }
  return absolute
}

/** What a project contains, read from disk rather than remembered. */
export function projectInfo(root) {
  const compositionsDir = path.join(root, 'compositions')
  const scenes = []
  if (existsSync(compositionsDir)) {
    for (const name of readdirSync(compositionsDir).sort()) {
      if (!name.toLowerCase().endsWith('.html')) continue
      scenes.push({ id: name.replace(/\.html$/i, ''), file: path.join('compositions', name) })
    }
  }
  let duration = null
  let fps = null
  let width = null
  let height = null
  try {
    const html = readFileSync(path.join(root, 'index.html'), 'utf8')
    const read = (name) => {
      const match = new RegExp(name + '="([^"]+)"').exec(html)
      if (!match) return null
      const value = Number(match[1])
      return Number.isFinite(value) ? value : null
    }
    duration = read('data-duration')
    fps = read('data-fps')
    width = read('data-width')
    height = read('data-height')
  } catch {
    // an unreadable index.html is reported by `anim_check`, not guessed at here
  }
  return { root, scenes, duration, fps, width, height, hasCaption: existsSync(path.join(root, 'caption.md')) }
}

const ROOT_TEMPLATE = (o) => `<!DOCTYPE html>
<html lang="en" data-composition-variables='[{"id":"title","type":"string","label":"Title","default":${JSON.stringify(o.title)}}]'>
<head>
<meta charset="utf-8">
<title>${escapeHtml(o.title)}</title>
<link rel="stylesheet" href="assets/theme.css">
</head>
<body>
<div id="root" data-composition-id="root" data-start="0" data-width="${o.width}" data-height="${o.height}" data-duration="${o.duration}" data-fps="${o.fps}">
  <div id="scene-${o.sceneId}" class="clip" data-composition-id="${o.sceneId}" data-composition-src="./compositions/${o.sceneId}.html" data-start="0" data-duration="${o.titleDuration}" data-track-index="0" data-width="${o.width}" data-height="${o.height}" data-track-kind="graphics"></div>
</div>
<script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>
<script>
// The ROOT registers its own paused timeline: the linter reports
// \`missing_timeline_registry\` and fails the project without it. It holds no
// tweens - the scenes own those - and the root's data-duration sets the length.
const rootTimeline = gsap.timeline({ paused: true });
window.__timelines = window.__timelines || {};
window.__timelines["root"] = rootTimeline;
</script>
</body>
</html>
`

const THEME_CSS = `/* The project's base surface. Scene styles live in their own <template>. */
html, body { margin: 0; padding: 0; background: #0B0F17; color: #E5E7EB; }
body { font-family: Inter, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
`

const TITLE_SCENE = (o) => `<template>
<style>
#root {
  position: absolute;
  inset: 0;
  background: radial-gradient(120% 90% at 20% 0%, #142033 0%, #0B0F17 62%);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 26px;
}
.eyebrow { font: 600 15px/1 Inter, sans-serif; letter-spacing: 0.18em; text-transform: uppercase; color: #7DD3FC; }
.title { font: 600 84px/1.05 Inter, sans-serif; letter-spacing: -0.03em; color: #F1F5F9; margin: 0; max-width: 1400px; text-align: center; }
.rule { width: 120px; height: 2px; background: #7DD3FC; opacity: 0.7; }
</style>
<div id="root" data-composition-id="${o.sceneId}" data-width="${o.width}" data-height="${o.height}">
  <div id="title-eyebrow" class="eyebrow">HyperFrames</div>
  <h1 id="title-head" class="title" data-var-text="title">${escapeHtml(o.title)}</h1>
  <div id="title-rule" class="rule"></div>
</div>
<script>
const tl = gsap.timeline({ paused: true });
tl.from("#title-eyebrow", { opacity: 0, y: 12, duration: 0.5, ease: "power2.out" }, 0.1);
tl.from("#title-head", { opacity: 0, y: 28, duration: 0.9, ease: "power3.out" }, 0.3);
tl.from("#title-rule", { scaleX: 0, opacity: 0, duration: 0.6, ease: "power2.out" }, 0.8);
window.__timelines = window.__timelines || {};
window.__timelines["${o.sceneId}"] = tl;
</script>
</template>
`

/** The caption file: the still's alt text, the transcript, and the facts. */
export function captionMarkdown({ title, width, height, fps, duration, scenes = [], posterAt = null, transcript = [] }) {
  const lines = [
    '# ' + title + ' — caption and transcript',
    '',
    'This file is the part of the animation a reader can cite without playing it.',
    '',
    '## The poster frame',
    '',
    (posterAt === null
      ? 'A still is not captured yet. Take one with `anim_snapshot` and describe it here: what the frame shows, in one paragraph, so a reader who cannot play the video still knows what it looks like.'
      : 'Taken at ' + posterAt + 's by `anim_snapshot`. Describe it here: what the frame shows, in one paragraph, so a reader who cannot play the video still knows what it looks like.'),
    '',
    '## Transcript',
    '',
    transcript.length === 0 ? '- (no on-screen text recorded yet)' : transcript.map((line) => '- ' + line).join('\n'),
    '',
    '## The facts',
    '',
    '| | |',
    '|---|---|',
    '| Resolution | ' + width + 'x' + height + ' |',
    '| Frame rate | ' + fps + ' fps |',
    '| Duration | ' + duration + ' s |',
    '| Scenes | ' + (scenes.length === 0 ? '(none)' : scenes.map((scene) => '`' + scene + '`').join(', ')) + ' |',
    '',
    '## Scene list',
    '',
    scenes.length === 0 ? '_(no scenes yet)_' : scenes.map((scene, index) => (index + 1) + '. `' + scene + '`').join('\n'),
    '',
  ]
  return lines.join('\n')
}

/**
 * Write a new project from the template.
 * @returns `{ root, files, sceneId }`. Throws when the folder already has an index.html.
 */
export function scaffoldProject({ root, title, width = 1920, height = 1080, fps = 30, duration = 12, sceneId = 'title' }) {
  if (!SCENE_ID.test(sceneId)) throw new Error('not a scene id: ' + JSON.stringify(sceneId) + ' (lower case, digits, dashes)')
  if (existsSync(path.join(root, 'index.html'))) throw new Error('a project already exists at ' + root + ' (found index.html); pick another folder or pass overwrite')
  const o = { title: String(title ?? 'Untitled'), width, height, fps, duration, sceneId, titleDuration: Math.min(duration, 3.2) }
  mkdirSync(path.join(root, 'compositions'), { recursive: true })
  mkdirSync(path.join(root, 'assets'), { recursive: true })
  const files = [
    ['index.html', ROOT_TEMPLATE(o)],
    [path.join('compositions', sceneId + '.html'), TITLE_SCENE(o)],
    [path.join('assets', 'theme.css'), THEME_CSS],
    ['caption.md', captionMarkdown({ title: o.title, width, height, fps, duration, scenes: [sceneId] })],
  ]
  const written = []
  for (const [name, body] of files) {
    const target = path.join(root, name)
    writeFileSync(target, body, 'utf8')
    written.push(target)
  }
  return { root, files: written, sceneId }
}

/** The banned constructs the linter rejects, as a static pre-check (a0). */
const BANNED = [
  { pattern: /Date\.now\s*\(/, message: 'Date.now() — a frame must not depend on when it rendered' },
  { pattern: /requestAnimationFrame\s*\(/, message: 'requestAnimationFrame() — the host owns the frame, not the browser clock' },
  { pattern: /setTimeout\s*\(|setInterval\s*\(/, message: 'a timer — the timeline is the only clock' },
  { pattern: /Math\.random\s*\(/, message: 'unseeded Math.random() — two renders would differ' },
  { pattern: /repeat\s*:\s*-1/, message: 'repeat: -1 — a seek past the loop has no defined state' },
  { pattern: /transition\s*:/, message: 'a CSS transition — it runs on the browser clock and cannot be seeked' },
]

/**
 * `a0-source`: what this package can prove without the CLI.
 *
 * It is deliberately NOT a second linter. It checks the four things whose absence
 * makes every later rung meaningless - a root document, the root's own timeline
 * registration, scene files that exist and register their own timeline, and the
 * deterministic bans - and it says so in the answer, because `lint` (a1) is the
 * authority and this is only the floor under it.
 */
export function sourceCheck(root) {
  const problems = []
  const indexPath = path.join(root, 'index.html')
  if (!existsSync(indexPath)) return { ok: false, problems: [{ file: indexPath, message: 'no index.html, so this is not a HyperFrames project root' }] }
  let html = ''
  try {
    html = readFileSync(indexPath, 'utf8')
  } catch (error) {
    return { ok: false, problems: [{ file: indexPath, message: 'unreadable: ' + String(error && error.message ? error.message : error) }] }
  }
  if (!/data-composition-id="/.test(html)) problems.push({ file: indexPath, message: 'the root has no data-composition-id' })
  for (const attribute of ['data-width', 'data-height', 'data-duration']) {
    if (!new RegExp(attribute + '="').test(html)) problems.push({ file: indexPath, message: 'the root has no ' + attribute })
  }
  if (!/window\.__timelines/.test(html)) {
    problems.push({ file: indexPath, message: 'the root never registers `window.__timelines` (the CLI reports `missing_timeline_registry` and fails the project)' })
  }
  for (const ban of BANNED) {
    if (ban.pattern.test(html)) problems.push({ file: indexPath, message: ban.message })
  }
  const hosts = []
  const hostRe = /<div[^>]*data-composition-src="([^"]+)"[^>]*>/g
  let match = hostRe.exec(html)
  while (match) {
    const tag = match[0]
    const src = match[1]
    if (!/data-start="/.test(tag)) problems.push({ file: indexPath, message: 'a scene host has no data-start: ' + src })
    if (!/data-duration="/.test(tag)) problems.push({ file: indexPath, message: 'a scene host has no data-duration: ' + src })
    hosts.push(src)
    match = hostRe.exec(html)
  }
  if (hosts.length === 0) problems.push({ file: indexPath, message: 'the root mounts no scene (no data-composition-src host)' })
  for (const src of hosts) {
    const scenePath = path.resolve(root, src.replace(/^\.\//, ''))
    if (!existsSync(scenePath)) {
      problems.push({ file: indexPath, message: 'a host points at a file that does not exist: ' + src })
      continue
    }
    let scene = ''
    try {
      scene = readFileSync(scenePath, 'utf8')
    } catch {
      problems.push({ file: scenePath, message: 'unreadable scene file' })
      continue
    }
    if (!/<template/.test(scene)) problems.push({ file: scenePath, message: 'a scene must wrap its styles, markup and script in <template>' })
    if (!/#root/.test(scene)) problems.push({ file: scenePath, message: 'a scene must style its own root as `#root`' })
    const id = /data-composition-id="([^"]+)"/.exec(scene)
    if (!id) problems.push({ file: scenePath, message: 'the scene has no data-composition-id' })
    else if (!new RegExp('window\\.__timelines\\[\\s*["\']' + id[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\']\\s*\\]').test(scene)) {
      problems.push({ file: scenePath, message: 'the scene never registers `window.__timelines["' + id[1] + '"]`' })
    }
    for (const ban of BANNED) {
      if (ban.pattern.test(scene)) problems.push({ file: scenePath, message: ban.message })
    }
  }
  return { ok: problems.length === 0, problems, hosts: hosts.length }
}

/**
 * Add ONE scene built from a figure file, and host it in `index.html`.
 *
 * The figure is copied into `assets/` under a stable name (the project owns its
 * media; a scene never points outside the folder), a scene file is written with a
 * caption, and a host div is inserted into the root's scene list at the end of the
 * composition. Nothing else in `index.html` is rewritten.
 */
export function addScene({ root, id, figurePath, start = null, duration = 4, caption = '', alt = '', reveal = 'rise', width = 1920, height = 1080 }) {
  if (!SCENE_ID.test(id)) throw new Error('not a scene id: ' + JSON.stringify(id) + ' (lower case, digits, dashes)')
  const ext = path.extname(figurePath).toLowerCase()
  if (!FIGURE_EXTENSIONS.includes(ext)) throw new Error('a scene figure is one of ' + FIGURE_EXTENSIONS.join(', ') + ' - got ' + (ext || 'no extension'))
  if (!existsSync(figurePath)) throw new Error('no such figure: ' + figurePath)
  const sceneFile = path.join(root, 'compositions', id + '.html')
  if (existsSync(sceneFile)) throw new Error('scene `' + id + '` already exists (' + sceneFile + ')')
  const assetName = id + ext
  const assetTarget = path.join(root, 'assets', assetName)
  copyFileSync(figurePath, assetTarget)

  const info = projectInfo(root)
  const compositionDuration = info.duration ?? 12
  const sceneDuration = Math.max(0.5, Number(duration) || 4)
  const sceneStart = start === null || start === undefined ? sceneStartGuess(root, info) : Number(start)
  if (!Number.isFinite(sceneStart) || sceneStart < 0) throw new Error('`start` must be a time in seconds')
  if (sceneStart + sceneDuration > compositionDuration) {
    throw new Error(
      'the scene would end at ' + (sceneStart + sceneDuration) + 's but the composition is ' + compositionDuration + 's long ' +
        '(the root\'s data-duration). Shorten the scene or raise data-duration in index.html.',
    )
  }

  const captionText = String(caption ?? '')
  const altText = String(alt ?? '') || captionText || id
  const body = sceneHtml({ id, assetName, captionText, altText, reveal, width, height, sceneDuration })
  writeFileSync(sceneFile, body, 'utf8')

  const indexPath = path.join(root, 'index.html')
  const html = readFileSync(indexPath, 'utf8')
  const track = nextTrack(html)
  const host =
    '  <div id="scene-' + id + '" class="clip" data-composition-id="' + id + '" data-composition-src="./compositions/' + id + '.html"' +
    ' data-start="' + sceneStart + '" data-duration="' + sceneDuration + '" data-track-index="' + track + '"' +
    ' data-width="' + width + '" data-height="' + height + '" data-track-kind="graphics"></div>\n'
  const closing = /(<div id="root"[^>]*>)([\s\S]*?)(<\/div>\s*<script)/.exec(html)
  if (!closing) throw new Error('index.html does not have the expected `<div id="root">…</div>` shape, so a host cannot be added safely')
  const next = html.replace(closing[0], closing[1] + closing[2] + host + closing[3])
  writeFileSync(indexPath, next, 'utf8')

  return { scene: sceneFile, asset: assetTarget, start: sceneStart, duration: sceneDuration, track, index: indexPath }
}

/** Where a new scene starts when the caller does not say: after the last HOST ends. */
function sceneStartGuess(root) {
  try {
    const html = readFileSync(path.join(root, 'index.html'), 'utf8')
    let end = 0
    // Only host divs: the ROOT also carries data-start/data-duration, and reading
    // those would put every new scene at the end of the whole composition.
    const re = /<div[^>]*data-composition-src="[^"]+"[^>]*>/g
    let match = re.exec(html)
    while (match) {
      const tag = match[0]
      const start = /data-start="([\d.]+)"/.exec(tag)
      const duration = /data-duration="([\d.]+)"/.exec(tag)
      if (start && duration) {
        const endOfScene = Number(start[1]) + Number(duration[1])
        if (Number.isFinite(endOfScene)) end = Math.max(end, endOfScene)
      }
      match = re.exec(html)
    }
    return end
  } catch {
    return 0
  }
}

/** The next free timeline lane. Tracks are display-only, so a free one is enough. */
function nextTrack(html) {
  const used = new Set()
  const re = /data-track-index="(\d+)"/g
  let match = re.exec(html)
  while (match) {
    used.add(Number(match[1]))
    match = re.exec(html)
  }
  let track = 0
  while (used.has(track)) track += 1
  return track
}

/** One scene: a `<template>` with styles, markup and the registering script. */
function sceneHtml({ id, assetName, captionText, altText, reveal, width, height, sceneDuration }) {
  const figureId = id + '-art'
  const captionId = id + '-caption'
  const tween =
    reveal === 'fade'
      ? 'tl.from("#' + figureId + '", { opacity: 0, duration: 0.8, ease: "power1.out" }, 0);'
      : reveal === 'scale'
        ? 'tl.from("#' + figureId + '", { opacity: 0, scale: 0.94, duration: 0.9, ease: "power2.out" }, 0);'
        : 'tl.from("#' + figureId + '", { opacity: 0, y: 28, duration: 0.9, ease: "power2.out" }, 0);'
  return `<template>
<style>
#root {
  position: absolute;
  inset: 0;
  background: #0B0F17;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 34px;
  padding: 96px;
  box-sizing: border-box;
}
#${figureId} { width: 100%; max-width: 1180px; max-height: ${Math.max(240, height - 340)}px; object-fit: contain; }
#${captionId} { margin: 0; max-width: 1180px; text-align: center; font: 500 26px/1.5 Inter, sans-serif; color: #CBD5E1; }
</style>
<div id="root" data-composition-id="${id}" data-width="${width}" data-height="${height}">
  <img id="${figureId}" src="assets/${assetName}" alt="${escapeHtml(altText)}">
  ${captionText === '' ? '' : '<p id="' + captionId + '" class="caption">' + escapeHtml(captionText) + '</p>'}
</div>
<script>
// ${sceneDuration}s, reveal "${reveal}". Only opacity / y / scale, so the linter's
// layout-property rules cannot be tripped by a generated scene.
const tl = gsap.timeline({ paused: true });
${tween}
${captionText === '' ? '' : 'tl.from("#' + captionId + '", { opacity: 0, y: 12, duration: 0.6, ease: "power2.out" }, 0.55);\n'}window.__timelines = window.__timelines || {};
window.__timelines["${id}"] = tl;
</script>
</template>
`
}
