/**
 * dsh-wordcraft - Node half.
 *
 * One row, five tools, no browser surface and no route: a document is a file in
 * the workspace, and a screenshot/PDF/HTML export is a file beside it.
 *
 * WHY IT EXISTS: WordCraft (storytold/wordcraft, ArtCraft) is the word processor
 * whose every action is a command with a stable id, and whose CLI can run those
 * commands headlessly. This row discovers the ids, runs a batch, saves a .docx
 * (or updates an existing one), reads text/info/inspect and exports PDF/HTML/MD.
 */

import { resolveWordCli } from './word.js'
import { buildTools } from './tools.js'

export const name = 'dsh-wordcraft'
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
      warn: (text) => ctx.logger?.warn?.('[dsh-wordcraft] ' + text),
      info: (text) => ctx.logger?.info?.('[dsh-wordcraft] ' + text),
    },
  }
}

/** The one activation line: is the CLI found, and nothing more. */
export function activationLine(found) {
  if (!found || found.command === '') {
    return 'The WordCraft CLI is not installed; the word_* tools will name the install source until it is (getartcraft.com/apps/wordcraft or DSH_WORDCRAFT_CLI).'
  }
  return 'WordCraft CLI: ' + found.command + ' (' + found.source + ').'
}

/** The one activation line. */
export function apply(ctx) {
  const deps = createDeps(ctx)
  deps.log.info(activationLine(resolveWordCli(deps.env, deps.platform)))
  for (const tool of buildTools(deps)) {
    ctx.effect(() => ctx.tools.register(tool), 'dsh-wordcraft: tool ' + tool.name)
  }
}

/** Exported for the tracked checks. */
export const __internals = { buildTools, createDeps, activationLine }
