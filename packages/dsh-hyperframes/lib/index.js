/**
 * dsh-hyperframes - Node half.
 *
 * One row, six tools, no browser surface and no route: a project is a FOLDER in
 * the workspace, a still and a render are files in it, so there is nothing for the
 * right bar to draw and nothing to serve over HTTP. (`dsh-video` already plays an
 * MP4 through `dsh-media`'s Range route, and that is the player this row points at.)
 *
 * WHY IT EXISTS: HyperFrames (heygen-com/hyperframes, Apache-2.0) renders HTML to
 * video by seeking a PAUSED timeline frame by frame, so the same input produces the
 * same frames. That is the property this pack could not offer: `shot_url` gives a
 * picture, ffmpeg gives a recording of something that already happened, and neither
 * can author time. Its CLI is also the first renderer here that was built to be
 * driven by an agent: `HF_TOOL_CONTEXT` hands back the paths of the frames and
 * contact sheets a command produced.
 *
 * WHAT IT IS NOT: not an installer (`anim_status` names `npm install --global
 * hyperframes` and stops), not a renderer of its own, not a vendored copy of
 * `@hyperframes/*`, not a screen recorder (`shot_window` and `dsh-media` own
 * capture), and not a way to write outside the workspace.
 */

import { resolveBrowser, resolveCli, resolveFfmpeg } from './cli.js'
import { buildTools } from './tools.js'

export const name = 'dsh-hyperframes'
export const inject = ['tools']

/** Kept in step with package.json by the tracked check. */
export const PLUGIN_VERSION = '0.1.0-alpha.1'

/**
 * The row's shared dependencies, one per boot.
 * @param ctx - the plugin context (inject: tools).
 * @param options - `{ platform, env }`, for the checks.
 */
export function createDeps(ctx, options = {}) {
  return {
    ctx,
    platform: options.platform ?? process.platform,
    env: options.env ?? process.env,
    log: {
      warn: (text) => ctx.logger?.warn?.('[dsh-hyperframes] ' + text),
      info: (text) => ctx.logger?.info?.('[dsh-hyperframes] ' + text),
    },
  }
}

/** The one activation line: is there a CLI, and what else would a render need. */
export function activationLine(found, extra = {}) {
  if (!found || found.command === '') {
    return 'The HyperFrames CLI is not installed; the anim_* tools name the install line until it is (`anim_status`).'
  }
  const parts = ['HyperFrames CLI ' + (found.version ? 'v' + found.version : '(version not read)') + ' (' + found.source + ')']
  if (extra.browser === '') parts.push('no browser found')
  if (extra.ffmpeg === '') parts.push('no ffmpeg found')
  return parts.join(' · ') + '.'
}

/** The one activation line. */
export function apply(ctx) {
  const deps = createDeps(ctx)
  const found = resolveCli(deps.env, deps.platform)
  const extra = { browser: resolveBrowser(deps.env, deps.platform), ffmpeg: resolveFfmpeg(deps.env, deps.platform).command }
  deps.log.info(activationLine(found, extra))
  for (const tool of buildTools(deps)) {
    ctx.effect(() => ctx.tools.register(tool), 'dsh-hyperframes: tool ' + tool.name)
  }
}

/** Exported for the tracked checks: the parts of this row worth driving directly. */
export const __internals = {
  buildTools,
  createDeps,
  activationLine,
}
