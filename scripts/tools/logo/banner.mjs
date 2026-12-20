#!/usr/bin/env node
//  scripts/tools/logo/banner.mjs - the README banner.
//
//  The banner was hand-made once and would have been re-made by hand every time a
//  plugin is added. It is generated instead, from the tree: the counts, the plugin
//  names and the skill names below are all read at render time, so the picture
//  cannot list an older pack than the repository carries.
//
//  The palette is black, white and neutral grey - no jade accent - and the app is
//  described as a Rust application. The geometry is measured off the banner it
//  replaced: eyebrow, headline band, subhead, then two labelled lists using a
//  six-column grid so every plugin and every skill fits without being renamed.
//
//  Run:
//    node scripts/tools/logo/banner.mjs              write assets/vncode-banner7.png
//    node scripts/tools/logo/banner.mjs --check      verify the file on disk
//    node scripts/tools/logo/banner.mjs --chrome <p> use this browser binary
//    npm run banner                                  the first one

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { findBrowser, shoot } from './chrome.mjs'
import { readHeader } from './png.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..', '..', '..')
// The file the README serves. It is named here rather than remembered: the counts
// below come from the tree, and this target is the one `README.md` points at, so a
// regeneration updates the picture a reader actually sees.
const out = path.join(repo, 'assets', 'vncode-banner7.png')

const INK = '#05060A'
const PAPER = '#FFFFFF'
const LIGHT = '#D4D4D4'
const MUTED = '#A3A3A3'
const FAINT = '#7A7A7A'
const LINE = '#2E2E2E'
const COLUMNS = 6

// Read the current pack instead of listing it by hand. A package directory is a
// plugin; every directory under a package's `skills/` is a skill the installer
// copies into $DSH_HOME/skills. Sorted, so a rename moves one label, not the page.
const packages = fs
  .readdirSync(path.join(repo, 'packages'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
const plugins = packages.map((name) => name.replace(/^dsh-/, ''))
const skills = [
  ...new Set(
    packages.flatMap((name) => {
      const root = path.join(repo, 'packages', name, 'skills')
      return fs.existsSync(root)
        ? fs.readdirSync(root, { withFileTypes: true }).filter((skill) => skill.isDirectory()).map((skill) => skill.name)
        : []
    }),
  ),
].sort()

const rows = (count) => Math.ceil(count / COLUMNS)
const SIZE = { width: 1280, height: 246 + (rows(plugins.length) + rows(skills.length)) * 15 }

const COPY = {
  eyebrow: 'VNCODE \u00b7 ADE',
  count: String(plugins.length),
  countTail: 'plugins,',
  skillCount: String(skills.length),
  skillsTail: 'skills.',
  subhead: 'Rust application.',
  pluginLabel: 'PLUGINS',
  skillLabel: 'SKILLS',
  pluginNames: plugins,
  skillNames: skills,
}

const grid = (items) => items.map((item) => `<div class="item">${item}</div>`).join('\n      ')

export function bannerHtml(copy = COPY) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { margin: 0 }
  html,body { margin:0; padding:0; width:${SIZE.width}px; height:${SIZE.height}px; overflow:hidden;
    background:${INK}; color:${PAPER};
    font-family:'Inter','Segoe UI',system-ui,-apple-system,'Helvetica Neue',Arial,sans-serif;
    -webkit-font-smoothing:antialiased; font-kerning:normal }
  .bg { position:absolute; inset:0;
    background:
      radial-gradient(820px 620px at 1010px 80px, rgba(255,255,255,0.12) 0%, rgba(255,255,255,0.03) 42%, rgba(5,6,10,0) 72%),
      radial-gradient(1500px 900px at 1080px 160px, rgba(255,255,255,0.04) 0%, rgba(5,6,10,0) 70%);
  }
  .rings { position:absolute; inset:0;
    background: repeating-radial-gradient(circle at 1010px 80px,
      rgba(0,0,0,0) 0 109px, rgba(255,255,255,0.07) 109px 110px);
    -webkit-mask-image: linear-gradient(90deg, rgba(0,0,0,0) 36%, rgba(0,0,0,0.55) 62%, #000 100%);
            mask-image: linear-gradient(90deg, rgba(0,0,0,0) 36%, rgba(0,0,0,0.55) 62%, #000 100%);
  }
  .text { position:absolute; left:56px; top:40px; width:${SIZE.width - 112}px }
  .eyebrow { font-size:12px; font-weight:600; letter-spacing:0.18em; color:${FAINT};
    line-height:15px; margin:0 0 10px }
  .headline { font-size:48px; font-weight:700; letter-spacing:-0.02em; line-height:1.05;
    white-space:nowrap; color:${LIGHT} }
  .headline .n { color:${PAPER} }
  .subhead { font-size:24px; font-weight:600; color:${PAPER}; line-height:1.2;
    margin:2px 0 22px }
  .label { font-size:10px; font-weight:600; letter-spacing:0.16em; color:${FAINT};
    line-height:14px; margin:0 0 6px }
  .grid { display:grid; grid-template-columns:repeat(${COLUMNS}, minmax(0, 1fr));
    column-gap:12px; row-gap:0; font-size:10.5px; line-height:14.5px; color:${MUTED};
    margin:0 0 18px }
  .item { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
  .rule { height:1px; background:${LINE}; margin:0 0 14px }
</style></head><body>
  <div class="bg"></div>
  <div class="rings"></div>
  <div class="text">
    <div class="eyebrow">${copy.eyebrow}</div>
    <div class="headline"><span class="n">${copy.count}</span> ${copy.countTail} <span class="n">${copy.skillCount}</span> ${copy.skillsTail}</div>
    <div class="subhead">${copy.subhead}</div>
    <div class="label">${copy.pluginLabel}</div>
    <div class="grid">
      ${grid(copy.pluginNames)}
    </div>
    <div class="rule"></div>
    <div class="label">${copy.skillLabel}</div>
    <div class="grid">
      ${grid(copy.skillNames)}
    </div>
  </div>
</body></html>
`
}

const argv = process.argv.slice(2)
const check = argv.includes('--check')
const chromeAt = argv.indexOf('--chrome')
const explicit = chromeAt >= 0 ? argv[chromeAt + 1] : undefined

try {
  if (check) {
    if (!fs.existsSync(out)) throw new Error('assets/vncode-banner7.png is missing')
    const header = readHeader(fs.readFileSync(out))
    if (header.width !== SIZE.width || header.height !== SIZE.height) {
      throw new Error(`the banner is ${header.width}x${header.height}, not ${SIZE.width}x${SIZE.height}`)
    }
    console.log(`ok: the banner is ${header.width}x${header.height}, ${plugins.length} plugins, ${skills.length} skills`)
    process.exit(0)
  }
  const browser = findBrowser(explicit)
  console.log(`browser   ${browser}`)
  shoot({ browser, html: bannerHtml(), width: SIZE.width, height: SIZE.height, out })
  console.log(
    `banner    ${path.relative(repo, out)} - ${plugins.length} plugins, ${skills.length} skills, ` +
      `${rows(plugins.length)} plugin rows, ${rows(skills.length)} skill rows`,
  )
} catch (error) {
  console.error('banner.mjs: ' + error.message)
  process.exit(1)
}
