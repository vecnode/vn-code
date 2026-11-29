/**
 * dsh-diagrams — figure themes.
 *
 * A tone is a ROLE, never a colour the spec spells out: `ink`, `meta`, `tensor`,
 * `link`. The palette resolves each role to four values (text, stroke, fill, bar)
 * so one spec can be set on paper, on the kit's editorial page, or on a dark
 * screen without a single edit — and so the greyscale check can ask "will these
 * two roles still be distinguishable when the paper is printed in black and
 * white?", which is the question a colour-only palette cannot answer.
 */
import { THEME_NAMES } from './constants.js'

/** Relative luminance (WCAG), 0..1. */
export function luminance(hex) {
  const value = String(hex ?? '').replace('#', '')
  if (value.length !== 6) return 0
  const channel = (index) => {
    const raw = parseInt(value.slice(index, index + 2), 16) / 255
    return raw <= 0.03928 ? raw / 12.92 : ((raw + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
}

/** WCAG contrast ratio between two colours. */
export function contrast(a, b) {
  const first = luminance(a)
  const second = luminance(b)
  const high = Math.max(first, second)
  const low = Math.min(first, second)
  return (high + 0.05) / (low + 0.05)
}

/** The tones every theme carries. A role absent from a theme falls back to `ink`. */
const ROLES = ['ink', 'muted', 'soft', 'meta', 'tensor', 'link', 'accent', 'warn', 'teal', 'yellow']

/**
 * The palettes.
 *
 * `paper` is the print theme: white ground, near-black ink, and five accents
 * whose luminance is deliberately spread so the figure survives a black-and-white
 * print. `editorial` is the kit's own paper, for a figure that lives on a page
 * rather than in a journal. `dark` is for a screen only; a figure is not exported
 * in it.
 */
const THEMES = {
  paper: {
    paper: '#ffffff',
    ink: '#111418',
    muted: '#5b6672',
    rule: '#c9ced6',
    font: "Helvetica, Arial, 'Liberation Sans', sans-serif",
    mono: "'Courier New', Courier, 'Liberation Mono', monospace",
    tones: {
      ink: { text: '#111418', stroke: '#111418', fill: '#ffffff', bar: '#1b1f24' },
      muted: { text: '#5b6672', stroke: '#9aa4b1', fill: '#f4f6f8', bar: '#8a94a1' },
      soft: { text: '#3c4652', stroke: '#d7dce2', fill: '#f5f7f9', bar: '#e3e7ec' },
      meta: { text: '#2b6b45', stroke: '#57a877', fill: '#eaf6ef', bar: '#57b26a' },
      tensor: { text: '#6540b8', stroke: '#9b7ad6', fill: '#f3eefc', bar: '#8b5cf6' },
      link: { text: '#1f4e9c', stroke: '#4f86cf', fill: '#eaf1fb', bar: '#1e40af' },
      accent: { text: '#9a4a08', stroke: '#d08a3e', fill: '#fdf3e4', bar: '#c2762a' },
      warn: { text: '#a52a20', stroke: '#d2685f', fill: '#fceceb', bar: '#c0392b' },
      teal: { text: '#0d6b63', stroke: '#4fa9a0', fill: '#e6f6f4', bar: '#14b8a6' },
      yellow: { text: '#7a5a06', stroke: '#cbaa3a', fill: '#fcf7dd', bar: '#d9b62c' },
    },
  },
  editorial: {
    paper: '#f5f5f5',
    ink: '#2d3142',
    muted: '#4f5d75',
    rule: '#cfd3d9',
    font: "'Geist', Helvetica, Arial, sans-serif",
    mono: "'Geist Mono', 'Courier New', monospace",
    tones: {
      ink: { text: '#2d3142', stroke: '#2d3142', fill: '#ffffff', bar: '#2d3142' },
      muted: { text: '#4f5d75', stroke: '#9aa4b1', fill: '#eceef1', bar: '#8a94a1' },
      soft: { text: '#3c4652', stroke: '#d7dce2', fill: '#ffffff', bar: '#e3e7ec' },
      meta: { text: '#2b6b45', stroke: '#57a877', fill: '#eaf6ef', bar: '#57b26a' },
      tensor: { text: '#6540b8', stroke: '#9b7ad6', fill: '#f3eefc', bar: '#8b5cf6' },
      link: { text: '#1f4e9c', stroke: '#4f86cf', fill: '#eaf1fb', bar: '#1e40af' },
      accent: { text: '#bf4520', stroke: '#d4693f', fill: '#fbeee1', bar: '#bf4520' },
      warn: { text: '#a52a20', stroke: '#d2685f', fill: '#fceceb', bar: '#c0392b' },
      teal: { text: '#0d6b63', stroke: '#4fa9a0', fill: '#e6f6f4', bar: '#14b8a6' },
      yellow: { text: '#7a5a06', stroke: '#cbaa3a', fill: '#fcf7dd', bar: '#d9b62c' },
    },
  },
  dark: {
    paper: '#15181d',
    ink: '#f2f4f7',
    muted: '#a7b0bd',
    rule: '#333a45',
    font: "Helvetica, Arial, 'Liberation Sans', sans-serif",
    mono: "'Courier New', Courier, monospace",
    tones: {
      ink: { text: '#f2f4f7', stroke: '#8b95a3', fill: '#1d222a', bar: '#c9d1db' },
      muted: { text: '#a7b0bd', stroke: '#6c7786', fill: '#1d222a', bar: '#6c7786' },
      soft: { text: '#cdd4dd', stroke: '#3a4452', fill: '#1d222a', bar: '#3a4452' },
      meta: { text: '#6ee7a8', stroke: '#2f7d55', fill: '#132a20', bar: '#4ade80' },
      tensor: { text: '#c4b5fd', stroke: '#6d4bb5', fill: '#1e1a33', bar: '#a78bfa' },
      link: { text: '#93c5fd', stroke: '#2c5c9e', fill: '#111c2e', bar: '#60a5fa' },
      accent: { text: '#fdba74', stroke: '#9a5a1f', fill: '#2a1c0e', bar: '#fb923c' },
      warn: { text: '#fca5a5', stroke: '#9b2c2c', fill: '#2a1414', bar: '#f87171' },
      teal: { text: '#5eead4', stroke: '#1b6b62', fill: '#0e2422', bar: '#2dd4bf' },
      yellow: { text: '#fde68a', stroke: '#8a6a12', fill: '#241d0a', bar: '#facc15' },
    },
  },
}

/**
 * Resolve one theme.
 *
 * @param name - `paper` | `editorial` | `dark`.
 * @returns `{ name, paper, ink, muted, rule, font, mono, tones, tone(name) }`.
 */
export function paletteFor(name) {
  const key = THEME_NAMES.includes(String(name)) ? String(name) : 'paper'
  const base = THEMES[key]
  return {
    name: key,
    ...base,
    /** One role, or `ink` when a spec names a role the theme does not carry. */
    tone(role) {
      return base.tones[String(role ?? 'ink')] ?? base.tones.ink
    },
    /** Every role the theme defines, in a stable order. */
    roles: ROLES.filter((role) => base.tones[role]),
  }
}

export { ROLES }



