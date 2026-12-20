/**
 * dsh-openframeworks — the single runtime this plugin ships.
 *
 * The package used to be shared with p5.js. It is not any more: this plugin is
 * openFrameworks only, and its runtime registry holds one module. The shape is
 * kept (detect / scaffold / materialize / lint / examples) so the engine and
 * its checks work against one contract instead of a special case.
 */
import { LabError } from '../lab.js'
import openframeworks from './openframeworks.js'

/** Every runtime this build knows: openFrameworks, and only openFrameworks. */
const RUNTIME_MODULES = [openframeworks]

let cached = null

/** Every registered runtime, validated once at first use. */
export function runtimes() {
  if (cached !== null) return cached
  const entries = []
  const problems = []
  for (const spec of RUNTIME_MODULES) {
    const missing = []
    if (typeof spec?.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(spec.id)) missing.push('id')
    if (typeof spec?.label !== 'string' || spec.label === '') missing.push('label')
    if (spec?.kind !== 'web' && spec?.kind !== 'native') missing.push('kind ("web" or "native")')
    if (!Array.isArray(spec?.extensions) || spec.extensions.length === 0) missing.push('extensions')
    for (const method of ['detect', 'scaffold', 'lint', 'examples']) {
      if (typeof spec?.[method] !== 'function') missing.push(method + '()')
    }
    if (missing.length > 0) {
      problems.push('a runtime module is missing: ' + missing.join(', '))
      continue
    }
    entries.push(spec)
  }
  cached = { entries, problems }
  return cached
}

/** One runtime by id. */
export function runtimeOf(id) {
  const { entries } = runtimes()
  const found = entries.find((entry) => entry.id === id)
  if (found === undefined) {
    throw new LabError('there is no runtime called ' + JSON.stringify(id) + ' - available: ' + entries.map((entry) => entry.id).join(', '), 'NO_SUCH_RUNTIME')
  }
  return found
}

/** Every registered runtime's id. */
export function runtimeIds() {
  return runtimes().entries.map((entry) => entry.id)
}
