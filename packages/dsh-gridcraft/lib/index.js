/**
 * dsh-gridcraft - Node half.
 *
 * One row, five tools, no browser surface and no route: a workbook is a file in
 * the workspace, and its HTML/CSV/PDF export is a file beside it.
 *
 * WHY IT EXISTS: GridCraft (storytold/gridcraft, ArtCraft) is the spreadsheet app
 * whose every action is a command with a stable id, and whose CLI can run those
 * commands headlessly. This row discovers the ids, runs a batch, saves/edits an
 * .xlsx (or csv/json/html/pdf), reads info/cat and converts to a lookable file.
 */

import { resolveGridCli } from './grid.js'
import { buildTools } from './tools.js'

export const name = 'dsh-gridcraft'
export const inject = ['tools']

/** Kept in step with package.json by the tracked check. */
export const PLUGIN_VERSION = '0.1.0-alpha.1'

/** The row's shared dependencies, one per boot. */
export function createDeps(ctx, options = {}) {
  return {
    ctx,
    platform: options.platform ?? process.platform,
    env: options.env ?? process.env,
    log: {
      warn: (text) => ctx.logger?.warn?.('[dsh-gridcraft] ' + text),
      info: (text) => ctx.logger?.info?.('[dsh-gridcraft] ' + text),
    },
  }
}

/** The one activation line: is the CLI found, and nothing more. */
export function activationLine(found) {
  if (!found || found.command === '') {
    return 'The GridCraft CLI is not installed; the grid_* tools will name the install source until it is (getartcraft.com/apps/gridcraft or DSH_GRIDCRAFT_CLI).'
  }
  return 'GridCraft CLI: ' + found.command + ' (' + found.source + ').'
}

/** The one activation line. */
export function apply(ctx) {
  const deps = createDeps(ctx)
  deps.log.info(activationLine(resolveGridCli(deps.env, deps.platform)))
  for (const tool of buildTools(deps)) {
    ctx.effect(() => ctx.tools.register(tool), 'dsh-gridcraft: tool ' + tool.name)
  }
}

/** Exported for the tracked checks. */
export const __internals = { buildTools, createDeps, activationLine }
