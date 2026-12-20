/**
 * dsh-research — the builders.
 *
 * One entry point (`runBuild`) turns the run's document and ledgers into files,
 * and one report (`build.json`) records exactly what was built, from which bytes,
 * and how far the run's claims had been checked at that moment.
 *
 * Two rules shape everything here:
 *
 *   1. **A build never quietly drops anything.** A citation whose key no source
 *      defines, a claim span with no ledger row, a section file the outline does
 *      not name - each is reported with its own code, and the report travels with
 *      the artifact. `draft=clean` additionally REFUSES to build while any of them
 *      is an error, because that is the mode whose output looks finished.
 *   2. **A draft says it is a draft.** `draft=watermark` puts a banner at the top
 *      and an endnote on every claim naming its status and its rung, so a
 *      half-checked document cannot be mistaken for a checked one. The two modes
 *      exist for exactly this difference and nothing else.
 *
 * The style registry and the import/export engine are loaded ON DEMAND. That is
 * deliberate: a build is the only thing that needs them, and a row that fails to
 * load because one module of it is missing would take the tools and the tab down
 * with it. A missing module is a refusal that names itself.
 */

import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

import { PLUGIN_VERSION, ResearchError, answerOf, messageOf, openGate, readPassport, stamp, writeJsonAtomic } from './run.js'
import {
  assembleDocument,
  blockingClaims,
  renderBody,
  renderReferences,
  runsToMarkdown,
  scanDocument,
  statisticsEntries,
  validateStructure,
  wordCount,
} from './doc.js'
import { claimsById, readClaims, readSources, sourcesByKey, statusCounts } from './ledger.js'
import { methodSummary, readMethodRecord, renderMethodFlow } from './method.js'
import { disclosureSummary, readDisclosureRecord } from './disclosure.js'

/** The formats this plugin can build, and the phase each arrived in. */
export const FORMATS = ['md', 'ris', 'bib', 'enw', 'docx', 'html', 'tex', 'package']
/**
 * The formats this build implements.
 *
 * `docx` is here because the writer is WRITTEN rather than wrapped: seven modules
 * under `lib/docx/` produce the OOXML themselves, which is the only way to keep the
 * package's promise that it spawns no process - calling pandoc would be one.
 * `package` is not a document format: it assembles the FOLDER a journal wants
 * (anonymized manuscript, title page, generated cover letter, checklist, figures).
 */
export const FORMATS_READY = ['md', 'ris', 'bib', 'enw', 'docx', 'html', 'tex', 'package']

/**
 * The formats `format=all` means.
 *
 * `package` is deliberately NOT one of them: it is a gated submission bundle rather
 * than a document format, so asking for "everything" must not silently require the
 * integrity gate that a draft build is allowed to skip.
 */
export const FORMATS_DOCUMENT = FORMATS_READY.filter((one) => one !== 'package')
/** Where a format's output goes, when the format writes one file. */
export const OUTPUT_NAMES = {
  md: 'paper.md',
  docx: 'paper.docx',
  html: 'paper.html',
  tex: 'paper.tex',
  ris: 'references.ris',
  bib: 'references.bib',
  enw: 'references.enw',
}

/** The citation-style registry, on demand. */
export async function loadStyles() {
  try {
    return await import('./styles/index.js')
  } catch (err) {
    throw new ResearchError('STYLES_UNAVAILABLE', 'the citation-style registry is not in this build: ' + messageOf(err))
  }
}

/** The RIS / BibTeX / MEDLINE / EndNote engine, on demand. */
export async function loadRefs() {
  try {
    return await import('./refs.js')
  } catch (err) {
    throw new ResearchError('REFS_UNAVAILABLE', 'the reference import/export engine is not in this build: ' + messageOf(err))
  }
}

/**
 * The DOCX writer, on demand.
 *
 * Seven modules and no dependency between them and the rest of the engine: the
 * writer takes a Markdown string and returns a Buffer, so a build is the only thing
 * that needs it and a missing one refuses by name rather than taking the row down.
 */
export async function loadDocx() {
  try {
    return await import('./docx/index.js')
  } catch (err) {
    throw new ResearchError('DOCX_UNAVAILABLE', 'the DOCX writer is not in this build: ' + messageOf(err))
  }
}

/** The HTML builder, on demand, for the same reason. */
export async function loadHtml() {
  try {
    return await import('./html.js')
  } catch (err) {
    throw new ResearchError('HTML_UNAVAILABLE', 'the HTML builder is not in this build: ' + messageOf(err))
  }
}

/**
 * The LaTeX builder, on demand.
 *
 * It produces a FILE and runs nothing: compiling is the person's step, on their own
 * machine with their own toolchain, and the build report carries the exact command.
 * A package that spawns no process cannot tell you a PDF exists, so it does not.
 */
export async function loadTex() {
  try {
    return await import('./tex.js')
  } catch (err) {
    throw new ResearchError('TEX_UNAVAILABLE', 'the LaTeX builder is not in this build: ' + messageOf(err))
  }
}

/** The submission packager, on demand: it assembles a FOLDER, not a file. */
export async function loadPackage() {
  try {
    return await import('./package.js')
  } catch (err) {
    throw new ResearchError('PACKAGE_UNAVAILABLE', 'the submission packager is not in this build: ' + messageOf(err))
  }
}

/** A SHA-256 of a string or a buffer, hex. */
export function hashOf(value) {
  return createHash('sha256').update(value).digest('hex')
}

/** Read the run's document and both ledgers, in one place. */
export async function readRunState(runDir) {
  const document = await assembleDocument(runDir)
  const { current: claims } = await readClaims(runDir)
  const { current: sources } = await readSources(runDir)
  // The method record is read HERE and handed to `validateStructure`, because r0 is
  // the rung that reports what does not add up and a search whose counts contradict
  // each other is exactly that. Reading it once, in the one place both the build and
  // the panel pass through, is what keeps the answer the same in both.
  const method = await readMethodRecord(runDir)
  const disclosure = await readDisclosureRecord(runDir)
  const map = sourcesByKey(sources)
  const scan = scanDocument(document.text)
  const structure = validateStructure({
    scan,
    claims,
    sourcesByKey: map,
    method: method.record,
    methodProblem: method.problem,
    disclosure: disclosure.record,
    disclosureProblem: disclosure.problem,
  })
  return { document, claims, sources, sourcesByKey: map, scan, structure, method, disclosure }
}

/**
 * The document as Markdown, ready for a reader.
 *
 * Footnotes are collected by `renderBody` and written at the end, which is where
 * pandoc and every Markdown reader expect them - and which is also why the
 * watermark's endnotes survive a round trip through another tool.
 */
export function composeMarkdown(state, style, draft, notes) {
  const claimsByIdMap = claimsById(state.claims)
  const rendered = renderBody({
    text: state.document.text,
    style,
    claimsById: claimsByIdMap,
    sourcesByKey: state.sourcesByKey,
    draft,
    scan: state.scan,
  })
  const references = renderReferences({ style, sourcesByKey: state.sourcesByKey, usedKeys: rendered.usedKeys, numbers: rendered.numbers })
  const counts = statusCounts(state.claims)
  const lines = []

  if (draft !== 'clean') {
    const bound = state.claims.filter((row) => Array.isArray(row.sources) && row.sources.length > 0).length
    lines.push(
      '> **DRAFT — not a verified document.** ' +
        state.claims.length +
        ' claim(s) marked in the text, ' +
        bound +
        ' bound to a source, ' +
        (counts.supported + counts['partially-supported']) +
        ' judged supported. Every claim carries an endnote below naming its status and the rung it reached; a claim that is `unverified` has been checked by nothing.',
    )
    lines.push('')
  }
  lines.push(rendered.body.trimEnd())

  // The derived apparatus - the numbers the claims rest on, then the search that
  // found the evidence for them - goes BETWEEN the body and the reference list, and
  // that placement is not cosmetic: the DOCX writer styles every paragraph after the
  // reference heading as a bibliography entry, so a table placed after it would come
  // out with a hanging indent and be counted as a reference.
  //
  // Both sections are computed from the ledger, never typed: a hand-edited build is
  // overwritten by the next one, exactly like the reference list.
  const statistics = statisticsEntries(state.claims)
  if (statistics.length > 0) {
    lines.push('')
    lines.push('## Statistics')
    lines.push('')
    if (draft === 'clean') {
      // A finished document must not cite ids that no longer appear anywhere in it,
      // so the clean table names each sentence by its own words - which is also how
      // a reader finds it in the prose.
      lines.push('| sentence | statistic |')
      lines.push('|---|---|')
      for (const row of statistics) lines.push('| ' + row.sentence.replace(/\|/g, '/') + ' | ' + row.label.replace(/\|/g, '/') + ' |')
    } else {
      lines.push('| claim | status | written as | statistic |')
      lines.push('|---|---|---|---|')
      for (const row of statistics) lines.push('| ' + row.id + ' | ' + row.status + ' | ' + row.strength + ' | ' + row.label.replace(/\|/g, '/') + ' |')
    }
  }
  const methodRecord = state.method === null || state.method === undefined ? null : state.method.record
  if (methodRecord !== null && methodRecord !== undefined) {
    lines.push('')
    for (const line of renderMethodFlow(methodRecord)) lines.push(line)
  }

  lines.push('')
  lines.push('## ' + references.heading)
  lines.push('')
  if (references.entries.length === 0) {
    lines.push('_No source is cited yet._')
  } else {
    // One BLANK LINE between entries, not one newline. Adjacent lines in Markdown
    // are ONE paragraph, so a reference list written that way is a single
    // run-together block in every renderer - and the DOCX writer, which parses this
    // same Markdown, would give the whole bibliography one hanging indent instead of
    // one per entry. A reference list is a list of paragraphs; this is what makes it
    // one.
    for (const entry of references.entries) {
      lines.push(runsToMarkdown(entry.runs))
      lines.push('')
    }
    lines.pop()
  }
  if (rendered.footnotes.length > 0) {
    lines.push('')
    for (let index = 0; index < rendered.footnotes.length; index += 1) {
      lines.push('[^' + (index + 1) + ']: ' + rendered.footnotes[index])
    }
  }
  for (const note of notes ?? []) lines.push('')
  if ((notes ?? []).length > 0) {
    lines.push('<!--')
    for (const note of notes) lines.push(note)
    lines.push('-->')
  }
  return {
    text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n',
    usedKeys: rendered.usedKeys,
    references,
  }
}

/**
 * The build report: what the run looked like at the moment of the build.
 *
 * It is written INTO `build/build.json` and stored beside the artifacts, so a
 * question about a document that was handed to somebody ("which claims had been
 * checked when this was built?") is answerable from the folder rather than from
 * anyone's memory.
 */
export function buildReport(options) {
  const counts = statusCounts(options.claims)
  return {
    schema: 1,
    plugin: PLUGIN_VERSION,
    at: stamp(options.now),
    format: options.format,
    draft: options.draft,
    style: options.styleId,
    slug: options.slug,
    document: { source: options.document.source, words: wordCount(options.document.text), parts: options.document.parts },
    claims: { total: options.claims.length, byStatus: counts },
    sources: {
      total: options.sources.length,
      withBytes: options.sources.filter((one) => Array.isArray(one.files) && one.files.length > 0).length,
      withText: options.sources.filter((one) => one.text !== undefined && one.text !== null).length,
      cited: options.usedKeys.length,
    },
    // Counted here rather than left to the reader of the artifacts: "how many claims
    // rest on a number, and was a search recorded at all" is exactly the kind of
    // question this report exists to answer from the folder.
    statistics: {
      claims: (options.claims ?? []).filter((row) => row !== null && row.statistic !== null && row.statistic !== undefined).length,
    },
    method: {
      recorded: options.method !== null && options.method !== undefined && options.method.record !== null && options.method.record !== undefined,
      summary: options.method === null || options.method === undefined || options.method.record === null || options.method.record === undefined ? null : methodSummary(options.method.record),
    },
    // The disclosure is COUNTED here and printed only into the submission folder: it
    // names people and funders, and the manuscript a reviewer receives must carry
    // none of it. A report that did not record whether one exists would leave the
    // question to the reader of the artifact, which is where it usually goes wrong.
    disclosure: {
      recorded: options.disclosure !== null && options.disclosure !== undefined && options.disclosure.record !== null && options.disclosure.record !== undefined,
      summary:
        options.disclosure === null || options.disclosure === undefined || options.disclosure.record === null || options.disclosure.record === undefined
          ? null
          : disclosureSummary(options.disclosure.record),
    },
    structure: {
      ok: options.structure.ok,
      errors: options.structure.errors.map((one) => one.code),
      warnings: options.structure.warnings.map((one) => one.code),
      problems: options.structure.problems,
    },
    outputs: options.outputs,
    notes: options.notes ?? [],
  }
}

/** Why a format is not in this build, for a caller the tool schema cannot reach. */
export function unknownFormatMessage(format) {
  return 'format ' + JSON.stringify(String(format)) + ' is not one this build writes: ' + FORMATS_READY.join(', ') + '. Nothing was written.'
}

/**
 * One report for a build that wrote several formats.
 *
 * `runBuild` no longer writes `build.json` itself, because `format=all` called it
 * once per format and each call overwrote the file - so a seven-format build left a
 * report describing ONE of them, and the answer said "the report above, stored"
 * while the stored one was the last format's. A build report that is not the whole
 * build is worse than none: it is the record a person consults about a document
 * that was already handed to somebody.
 */
export function combineReports(reports, outputs) {
  const list = Array.isArray(reports) ? reports : []
  const first = list[0] ?? null
  if (first === null) return null
  return {
    ...first,
    format: list.map((one) => one.format).join('+'),
    formats: list.map((one) => ({ format: one.format, outputs: one.outputs, document: one.document })),
    // Every file this build wrote, across every format, with its own hash.
    outputs,
    notes: [...new Set(list.flatMap((one) => (Array.isArray(one.notes) ? one.notes : [])))],
  }
}

/** Write the run's build report, atomically, where everything else can find it. */
export async function writeBuildReport(runDir, report) {
  if (report === null) return null
  const file = path.join(runDir, 'build', 'build.json')
  await writeJsonAtomic(file, report)
  return file
}

/**
 * Open the integrity gate, once, for a clean build.
 *
 * Both callers of a build - the `rs_build` tool and the panel's `POST /build`
 * route - go through here, so "what a clean build requires" cannot mean two
 * things. Opening the gate is what makes the question VISIBLE in the panel rather
 * than only present in a refusal message: the user sees what is being asked of
 * them, with the override box that records their reason.
 *
 * @returns `{ opened, answered }` - `answered` is what `runBuild` needs.
 */
export async function ensureIntegrityGate(options) {
  const draft = options.draft === 'clean' ? 'clean' : 'watermark'
  if (draft !== 'clean') return { opened: false, answered: false }
  const { passport } = await readPassport(options.root, options.slug)
  if (answerOf(passport, 'g3-integrity') !== null) return { opened: false, answered: true }
  const result = await openGate({ root: options.root, slug: options.slug, id: 'g3-integrity', now: options.now })
  return { opened: result.opened, answered: false }
}

/**
 * Build one format.
 *
 * @returns `{ outputs, report, body }` where `outputs` are paths RELATIVE to the
 * run folder, each with its own byte length and sha256.
 */
export async function runBuild(options) {
  const runDir = options.runDir
  const format = options.format ?? 'md'
  const draft = options.draft === 'clean' ? 'clean' : 'watermark'
  // A SUBMISSION is a clean build whatever the caller asked for. Packaging a run
  // whose document and ledger disagree, or that carries a claim a check found
  // unsupported, would assemble exactly the artifact the integrity gate exists to
  // hold back - and it would do it under a name ("submission") that implies more
  // care than a draft. So the gate is not optional here.
  const effectiveDraft = format === 'package' ? 'clean' : draft
  if (!FORMATS.includes(format)) {
    throw new ResearchError('BAD_FORMAT', 'format must be one of ' + FORMATS.join(', ') + ' (got ' + JSON.stringify(String(format)) + ')')
  }
  if (!FORMATS_READY.includes(format)) {
    // Unreachable through the tool's own enum, and here for a direct caller: every
    // format this package advertises is IMPLEMENTED, so there is no "not yet" left
    // to report. The check asserts that too, so a format added to FORMATS without a
    // builder fails rather than being advertised.
    throw new ResearchError('BAD_FORMAT', unknownFormatMessage(format))
  }

  const state = await readRunState(runDir)
  if (state.document.text.trim() === '') {
    throw new ResearchError('DOC_EMPTY', 'there is no document to build: write one with rs_write (doc/paper.md or doc/sections/<slug>.md)')
  }
  const styles = await loadStyles()
  const styleId = options.styleId ?? 'apa7'
  const style = styles.styleOf(styleId)
  if (style === null) {
    throw new ResearchError('UNKNOWN_STYLE', 'no citation style named ' + JSON.stringify(String(styleId)) + ' - this build has ' + (styles.STYLES ?? []).join(', '))
  }

  const blocking = blockingClaims(state.claims)
  const notes = [...state.document.notes]
  // A DRAFT is always buildable: that is what it is for. A CLEAN build is the one
  // that claims to be finished, so it is the one that has to hold up.
  if (effectiveDraft === 'clean') {
    if (state.structure.errors.length > 0) {
      throw new ResearchError(
        'BUILD_BLOCKED',
        'a clean build needs a document that agrees with its ledger, and these do not: ' +
          state.structure.errors.map((one) => one.code + ' (' + one.detail + ')').join('; ') +
          '. Build with draft=watermark to read the draft anyway.',
      )
    }
    if (blocking.length > 0) {
      throw new ResearchError(
        'BLOCKING_CLAIMS',
        'a clean build refuses to publish claims a check found unsupported: ' + blocking.map((one) => one.id + '=' + one.status).join(', ') + '. Fix them, or build a draft.',
      )
    }
    if (options.integrityAnswered !== true) {
      throw new ResearchError(
        'GATE_UNANSWERED',
        'a clean build is the point at which you say the run has been checked. That is gate `g3-integrity`, and only a person can answer it - it is waiting for a person to answer over `POST /api/dsh-research/gate`.',
      )
    }
  }

  const outputs = []
  const buildDir = path.join(runDir, 'build')
  await fsp.mkdir(buildDir, { recursive: true })

  /** Write one output and record its hash. */
  const write = async (name, content) => {
    const file = path.join(buildDir, name)
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    await fsp.writeFile(file, buffer)
    outputs.push({ path: 'build/' + name, bytes: buffer.length, sha256: hashOf(buffer) })
  }

  let composed = null
  if (format === 'md') {
    composed = composeMarkdown(state, style, effectiveDraft, notes)
    await write(OUTPUT_NAMES.md, composed.text)
  } else if (format === 'docx') {
    // The SAME Markdown the .md build writes, so the two artifacts of one run cannot
    // disagree about a sentence, a citation or a footnote.
    composed = composeMarkdown(state, style, effectiveDraft, notes)
    const docx = await loadDocx()
    const built = docx.buildDocxReport({
      markdown: composed.text,
      style: styleId,
      // The title block is the document's own name, and the style's OWN reference
      // heading - the writer applies the bibliography style to the paragraphs after
      // it, so handing it the wrong string would give the whole list the body style.
      title: options.title,
      authors: options.authors,
      referencesHeading: typeof style.referenceHeading === 'string' ? style.referenceHeading : 'References',
      created: options.created,
      toc: options.toc === true,
      images: options.images,
    })
    await write(OUTPUT_NAMES.docx, built.buffer)
    // What the writer could not render travels into the report: a construct it
    // skipped is a fact about the artifact, and a build report that omitted it would
    // describe a document nobody has.
    for (const one of built.report.unsupported) {
      notes.push('docx line ' + one.line + ': ' + one.why)
    }
  } else if (format === 'html') {
    // The same Markdown again: three artifacts, one parse, so a sentence, a
    // citation or a footnote cannot be in one and missing from another.
    composed = composeMarkdown(state, style, effectiveDraft, notes)
    const page = await loadHtml()
    const built = page.buildHtmlReport({
      markdown: composed.text,
      title: options.title,
      referencesHeading: typeof style.referenceHeading === 'string' ? style.referenceHeading : 'References',
      lang: options.lang,
    })
    await write(OUTPUT_NAMES.html, built.html)
    for (const one of built.report.unsupported) notes.push('html line ' + one.line + ': ' + one.why)
  } else if (format === 'tex') {
    composed = composeMarkdown(state, style, effectiveDraft, notes)
    const latex = await loadTex()
    const built = latex.buildTexReport({
      markdown: composed.text,
      style: styleId,
      title: options.title,
      referencesHeading: typeof style.referenceHeading === 'string' ? style.referenceHeading : 'References',
      lang: options.lang,
    })
    await write(OUTPUT_NAMES.tex, built.tex)
    for (const one of built.report.unsupported) notes.push('tex line ' + one.line + ': ' + one.why)
    // The command is PRINTED, never run: this package spawns no process, so it
    // cannot know whether a PDF exists and will not imply that it does.
    if (typeof built.report.compileWith === 'string') notes.push('to compile it yourself: ' + built.report.compileWith)
  } else if (format === 'package') {
    composed = composeMarkdown(state, style, effectiveDraft, notes)
    const packager = await loadPackage()
    const built = await packager.buildSubmission({
      dir: runDir,
      markdown: composed.text,
      style: styleId,
      title: options.title,
      referencesHeading: typeof style.referenceHeading === 'string' ? style.referenceHeading : 'References',
      created: options.created,
      passportGates: options.passportGates,
      disclosure: state.disclosure,
      hashOf,
      now: options.now,
    })
    // A packager writes a FOLDER: each file is its own output, hashed like any other.
    for (const one of built.outputs) outputs.push(one)
    notes.push('the submission folder holds ' + built.outputs.length + ' file(s) and ' + built.figures.length + ' figure(s); the manuscript is built with NO title block, so it carries nothing identifying')
    notes.push('read it once with fresh eyes before uploading: the builder removed the title block, and it cannot know what the prose reveals')
  } else {
    const refs = await loadRefs()
    // An export is the run's LIBRARY, not only the part the current draft cites:
    // a bibliography handed to Zotero is more useful complete, and pruned by hand
    // is easier than reconstructed.
    const list = format === 'ris' ? refs.renderRis(state.sources) : format === 'enw' ? refs.renderEnw(state.sources) : refs.renderBib(state.sources)
    await write(OUTPUT_NAMES[format], list)
  }

  // Reported, never blocking: a theoretical paper legitimately has no search, and a
  // build that refused without one would be inventing a requirement. But a reader of
  // an empirical review asks this question first, so the report says it out loud.
  //
  // It is pushed HERE, after every format has been composed, and not before: `notes`
  // is also what `composeMarkdown` appends to the artifact as an HTML comment, and a
  // note about the run's own record has no business in the document a reader opens.
  if (state.method.exists !== true) {
    notes.push('no plan/method.json: this run records no search, so a reader cannot reproduce how the evidence was found (rs_plan part=method method={…})')
  }
  if (state.disclosure.exists !== true) {
    notes.push('no plan/disclosure.json: this run records no authorship, ethics, funding, conflicts, data-availability or AI-use statement (rs_plan part=disclosure disclosure={…})')
  }

  const report = buildReport({
    format,
    // The EFFECTIVE draft, not the argument: `package` is a clean build whatever the
    // caller asked for, and a report that called a gated submission a watermark would
    // be describing a mode it was not built in.
    draft: effectiveDraft,
    styleId,
    slug: options.slug,
    document: state.document,
    claims: state.claims,
    sources: state.sources,
    method: state.method,
    disclosure: state.disclosure,
    usedKeys: composed === null ? state.sources.map((one) => one.key) : composed.usedKeys,
    structure: state.structure,
    outputs,
    notes,
    now: options.now,
  })
  report.source = { 'doc': state.document.source, sha256: hashOf(state.document.text) }
  // The report is RETURNED, not written: the caller knows whether this was one
  // format or seven, and only the caller can write a `build.json` that describes the
  // whole build. Writing it here overwrote the file on every format.
  return { outputs, report, body: composed === null ? null : composed.text, state }
}
