/**
 * dsh-audio — Node half.
 *
 * The viewer is browser-only, but the browser half needs ONE thing from the
 * host: the vendored WaveSurfer.js build. A profile installs a bundle as a live
 * link, so there is no node_modules to resolve from the page - the library is
 * committed under lib/vendor/ and served from this package's one read-only
 * route, the way dsh-p5js serves p5.js.
 *
 * Everything else (the file bytes) comes from the harness's own
 * `remote.workspaceFiles` namespace, which already enforces the workspace path
 * policy and the byte caps. This row adds no state and writes nothing.
 */
import fsp from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-audio'

/** Waits for the authenticated fetch registry. */
export const inject = ['connection']

/** This build's marker. It must equal package.json's version. */
export const PLUGIN_VERSION = '0.1.0-alpha.9'

/** The one route this package registers. */
export const VENDOR_ROUTE = '/api/dsh-audio/vendor/wavesurfer.js'

/** The vendored WaveSurfer.js (classic UMD build), read once per host. */
export const VENDOR_FILE = fileURLToPath(new URL('./vendor/wavesurfer.min.js', import.meta.url))

let vendorState = null

/** The vendored library's bytes and an ETag, cached in memory. */
export async function serveVendor() {
  if (vendorState === null) {
    const bytes = await fsp.readFile(VENDOR_FILE)
    const etag = '"' + createHash('sha1').update(bytes).digest('hex') + '"'
    vendorState = { bytes, etag }
  }
  return new Response(vendorState.bytes, {
    status: 200,
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      etag: vendorState.etag,
      'x-content-type-options': 'nosniff',
      'x-dsh-audio-vendor': 'wavesurfer',
    },
  })
}

/** Activate the row: register the one GET/HEAD route WaveSurfer is loaded from. */
export function apply(ctx) {
  ctx.effect(() => {
    const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
    if (!connection || !connection.fetch || typeof connection.fetch.register !== 'function') {
      ctx.logger?.warn?.('[dsh-audio] connection service unavailable - the WaveSurfer.js route was not registered')
      return () => {}
    }
    const dispose = connection.fetch.register({
      path: VENDOR_ROUTE,
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: async () => {
        try {
          return await serveVendor()
        } catch (err) {
          return new Response(JSON.stringify({ ok: false, error: String((err && err.message) || err) }), {
            status: 500,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          })
        }
      },
    })
    return () => {
      try {
        dispose()
      } catch (err) {
        /* an unregister that throws must not keep the row mounted */
      }
      vendorState = null
    }
  }, 'dsh-audio: WaveSurfer.js vendor route')
}

/** Exported for the tracked checks. */
export const __internals = {
  VENDOR_ROUTE,
  VENDOR_FILE,
  serveVendor,
  PLUGIN_VERSION,
}
