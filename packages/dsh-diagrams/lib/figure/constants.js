/**
 * dsh-diagrams — the figure grammar's fixed vocabulary.
 *
 * Sizes are POINTS, because a paper figure is specified in points: a 7 in
 * two-column figure is 516 pt wide and its body text is 7 pt, and neither number
 * should need a conversion to be read. The SVG's viewBox is in the same units, so
 * `font-size="7"` in the document is 7 pt on the page.
 */

/** The column widths a paper actually uses, in points (1 in = 72 pt). */
export const PRESETS = {
  'ieee-single': { width: 252, label: 'IEEE single column (3.5 in)' },
  'ieee-double': { width: 516, label: 'IEEE double column (7.16 in)' },
  'acm-single': { width: 240, label: 'ACM single column (3.33 in)' },
  'acm-double': { width: 504, label: 'ACM double column (7 in)' },
  neurips: { width: 397, label: 'NeurIPS text width (5.5 in)' },
  cvpr: { width: 495, label: 'CVPR text width (6.87 in)' },
  slide: { width: 720, label: 'Slide (10 in)' },
  web: { width: 540, label: 'Web / README (7.5 in)' },
  free: { width: 0, label: 'Explicit width' },
}

/** The theme names a spec may carry. */
export const THEME_NAMES = ['paper', 'editorial', 'dark']

/** Everything a `blocks` entry may be. */
export const PRIMITIVES = [
  'rows',
  'columns',
  'panel',
  'text',
  'list',
  'code',
  'strip',
  'node',
  'matrix',
  'badge',
  'legend',
  'rule',
  'spacer',
  'stack',
]

/** The three connector kinds. */
export const LINK_KINDS = ['leader', 'arrow', 'brace']

/** The smallest type a printed figure may carry, in points. */
export const MIN_PRINT_TEXT = 5.5

/** The smallest stroke a 300 dpi print resolves, in points. */
export const MIN_PRINT_STROKE = 0.4

/** Default type ramp, in points. */
export const TYPE = {
  body: 7,
  small: 6.2,
  tiny: 5.6,
  title: 9,
  panel: 8,
  code: 6.2,
}

/** Default spacing, in points. */
export const SPACE = {
  margin: 10,
  gap: 8,
  pad: 5,
  radius: 3,
  leader: 6,
}
