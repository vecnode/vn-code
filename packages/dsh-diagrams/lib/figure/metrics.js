/**
 * dsh-diagrams — figure text metrics.
 *
 * A figure compiler has to know how wide a string is BEFORE anything is drawn,
 * because every box, column and leader is sized from it. Measuring in a browser
 * would make the layout depend on the machine (font substitution, platform
 * rasteriser), so the widths here are the PDF Core-14 advance widths in
 * thousandths of an em — the same numbers Helvetica, Arial and Liberation Sans
 * agree on, which is why a document set in `Helvetica, Arial, sans-serif` lays
 * out identically on Windows, macOS and Linux.
 *
 *   width(px) = sum(advance[ch]) / 1000 * size
 *
 * Courier is a monospaced face at exactly 600/1000 per glyph, so its table is a
 * constant. A character outside ASCII falls back to a letter-width estimate; the
 * figure grammar is ASCII-first because a paper figure is.
 */

/** Helvetica advance widths, ASCII 32..126 (thousandths of an em). */
const SANS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
  556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]

/** Helvetica-Bold advance widths, ASCII 32..126. */
const SANS_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611,
  611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
]

/** The fallback for a character no table covers (CJK, arrows, emoji). */
const FALLBACK = { sans: 611, bold: 611, mono: 600 }

/** One character's advance in thousandths of an em. */
function advance(code, bold, mono) {
  if (mono) return 600
  if (code >= 32 && code <= 126) {
    const table = bold ? SANS_BOLD : SANS
    return table[code - 32]
  }
  return bold ? FALLBACK.bold : FALLBACK.sans
}

/**
 * The width of one string in the same units as `size`.
 *
 * @param text - the string (may contain no markup; callers pass a run's plain text).
 * @param options - `{ size, bold, mono }`.
 * @returns the advance width.
 */
export function textWidth(text, { size = 7, bold = false, mono = false } = {}) {
  const value = String(text ?? '')
  let total = 0
  for (let index = 0; index < value.length; index += 1) total += advance(value.charCodeAt(index), bold, mono)
  return (total / 1000) * size
}

/** The line box for one font size: the em box plus leading, as text editors mean it. */
export function lineHeight(size = 7) {
  return size * 1.32
}

/** The baseline offset from the top of a line box. */
export function baseline(size = 7) {
  return size * 0.98
}

/** A width that is safely wider than any glyph in the face, for a code cell. */
export function monoCell(size = 7) {
  return size * 0.6
}

export const METRIC_FONTS = { sans: SANS.length, bold: SANS_BOLD.length }
