#!/usr/bin/env node
//  scripts/tools/logo/banner.mjs - the README banner.
//
//  The banner was hand-made once and would have been re-made by hand every time a
//  plugin is added. It is generated instead, from the tree: the counts, the plugin
//  names and the skill names below are all read at render time, so the picture
//  cannot list an older pack than the repository carries.
//
//  The palette is black, white and neutral grey - no jade accent - and the app is
//  described as a Rust application. The shared header sits above two panels: a
//  narrow PLUGINS panel in four columns on the left and a wider SKILLS panel in
//  five columns on the right, separated by a vertical hairline. Both panels start
//  at the same height; the taller grid sets the banner height (1280 x 440 at the
//  committed 41 plugins and 69 skills).
//
//  Run:
//    node scripts/tools/logo/banner.mjs              write assets/vncode-banner8.png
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
const out = path.join(repo, 'assets', 'vncode-banner8.png')

const INK = '#05060A'
const PAPER = '#FFFFFF'
const LIGHT = '#D4D4D4'
const MUTED = '#C7C7C7'
const FAINT = '#8E8E8E'
const LINE = '#303237'
const COLUMNS = { plugins: 4, skills: 5 }
const ROW_HEIGHT = 16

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

const rows = (count, columns) => Math.ceil(count / columns)
// The shared header, both panel headings, the gaps and the bottom padding. The
// taller grid adds its rows at ROW_HEIGHT; 216 + 14 * 16 = 440 for this tree.
const CHROME_HEIGHT = 216
const tallestRows = Math.max(rows(plugins.length, COLUMNS.plugins), rows(skills.length, COLUMNS.skills))
const SIZE = { width: 1280, height: CHROME_HEIGHT + tallestRows * ROW_HEIGHT }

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
      radial-gradient(780px 560px at 1018px 64px, rgba(255,255,255,0.115) 0%, rgba(255,255,255,0.035) 42%, rgba(5,6,10,0) 74%),
      radial-gradient(1500px 900px at 1080px 160px, rgba(255,255,255,0.035) 0%, rgba(5,6,10,0) 70%); }
  .rings { position:absolute; inset:0;
    background: repeating-radial-gradient(circle at 1010px 70px,
      rgba(0,0,0,0) 0 109px, rgba(255,255,255,0.075) 109px 110px);
    -webkit-mask-image: radial-gradient(ellipse 940px 225px at 1010px 16px,
      rgba(0,0,0,1) 0%, rgba(0,0,0,0.72) 42%, rgba(0,0,0,0) 88%);
            mask-image: radial-gradient(ellipse 940px 225px at 1010px 16px,
      rgba(0,0,0,1) 0%, rgba(0,0,0,0.72) 42%, rgba(0,0,0,0) 88%); }
  .shell { position:relative; box-sizing:border-box; height:100%; padding:36px 56px 28px;
    display:flex; flex-direction:column }
  .eyebrow { font-size:12px; font-weight:600; letter-spacing:0.18em; color:${FAINT};
    line-height:15px; margin:0 0 9px }
  .headline { font-size:48px; font-weight:700; letter-spacing:-0.02em; line-height:1.05;
    white-space:nowrap; color:${LIGHT} }
  .headline .n { color:${PAPER} }
  .subhead { font-size:24px; font-weight:600; color:${PAPER}; line-height:1.2;
    margin:2px 0 16px }
  .lists { flex:1; min-height:0; display:grid; grid-template-columns:408px minmax(0,1fr) }
  .pane { min-width:0; min-height:0 }
  .pane.left { padding-right:30px }
  .pane.right { position:relative; padding-left:30px }
  .pane.right::before { content:""; position:absolute; left:0; top:0; bottom:0; width:1px;
    background:linear-gradient(180deg, #3A3D43 0%, ${LINE} 48%, #222428 100%) }
  .paneHead { height:18px; display:flex; align-items:center; gap:9px; margin:0 0 11px }
  .label { font-size:10px; font-weight:600; letter-spacing:0.16em; line-height:14px; color:${FAINT} }
  .count { box-sizing:border-box; height:18px; padding:0 7px; border:1px solid #34363B;
    border-radius:999px; background:#121316; color:#EDEDED; font-size:10px; font-weight:600;
    line-height:16px; letter-spacing:0.02em; font-variant-numeric:tabular-nums }
  .grid { display:grid; column-gap:12px; row-gap:0; font-size:10.5px; line-height:${ROW_HEIGHT}px;
    color:${MUTED}; margin:0 }
  .left .grid { grid-template-columns:repeat(${COLUMNS.plugins}, minmax(0, 1fr)) }
  .right .grid { grid-template-columns:repeat(${COLUMNS.skills}, minmax(0, 1fr)) }
  .item { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
</style></head><body>
  <div class="bg"></div>
  <div class="rings"></div>
  <div class="shell">
    <div class="eyebrow">${copy.eyebrow}</div>
    <div class="headline"><span class="n">${copy.count}</span> ${copy.countTail} <span class="n">${copy.skillCount}</span> ${copy.skillsTail}</div>
    <div class="subhead">${copy.subhead}</div>
    <div class="lists">
      <section class="pane left">
        <div class="paneHead"><span class="label">${copy.pluginLabel}</span><span class="count">${copy.count}</span></div>
        <div class="grid">
      ${grid(copy.pluginNames)}
        </div>
      </section>
      <section class="pane right">
        <div class="paneHead"><span class="label">${copy.skillLabel}</span><span class="count">${copy.skillCount}</span></div>
        <div class="grid">
      ${grid(copy.skillNames)}
        </div>
      </section>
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
    if (!fs.existsSync(out)) throw new Error('assets/vncode-banner8.png is missing')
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
      `${rows(plugins.length, COLUMNS.plugins)} plugin rows, ${rows(skills.length, COLUMNS.skills)} skill rows`,
  )
} catch (error) {
  console.error('banner.mjs: ' + error.message)
  process.exit(1)
}
