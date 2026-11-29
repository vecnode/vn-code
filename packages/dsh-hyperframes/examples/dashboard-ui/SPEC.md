# Dashboard UI — what this example demonstrates

A product-demo video of an analytics console, authored as HTML and rendered to MP4 by
HyperFrames. It is the reference for the whole package: lint-clean as written, every
value a function of timeline time, and a caption file that makes the still citable.

## Beats

| Time | What happens |
|---|---|
| 0.0–0.7 | The shell: sidebar slides in, header drops, nav rows stagger |
| 0.65–1.6 | Four KPI cards rise, then their numbers count up from zero |
| 1.55–3.5 | Gridlines fade, twelve bars grow from a bottom origin, the average line draws |
| 3.0–5.3 | Plans by revenue, its proportional bars, the retention ring to 86 |
| 5.1–6.2 | The invoice table, one row after another |
| 6.4–7.6 | The pointer travels to week 10 and the tooltip lands on the bar |
| 8.6–9.15 | The export confirmation slides in |
| 9.15–12 | Hold on the finished console |

## Three techniques worth copying

1. **A count-up is a tween on a dummy object.** `tl.to(box, { v: 482910, onUpdate })`
   writes `textContent`; `box` is plain data, so the number is a function of time and
   nothing else. Never a timer, never `Date.now()`.
2. **Bars grow from their own baseline.** `transform-origin: bottom` in CSS plus
   `tl.from(".bar", { scaleY: 0, stagger: 0.055 })`. The linter rejects a `height` tween;
   a `scaleY` on a bottom origin is the same picture and is allowed.
3. **The tooltip is placed from the layout, not guessed.** `bar.offsetLeft` and
   `bar.offsetTop` are read once at build time inside the positioned `#bars`, so the
   tooltip and the pointer land on the bar in every render, at every size.

## The contract this file obeys

- `index.html` is the root composition; it registers `window.__timelines["root"]`.
- `compositions/dashboard.html` is a `<template>`: styles, markup, script; its root is
  styled as `#root`; the script ends by registering `window.__timelines["dashboard"]`.
- Only `opacity`, `x`, `y`, `scale` and `scaleY` are animated. No `left`, `width`,
  `height`, `font-size`, `transition`, `Date.now()`, `Math.random()` or `repeat: -1`.

## What the browser check says

`anim_check` reaches `a2-checked` on this project: lint, runtime, layout, motion and
contrast all pass. Three defects the stills did not show were found and fixed — a
3.75:1 contrast failure on the axis labels, a label overflowing its 1 px container,
and three occlusions (an intentionally overlapping avatar stack, and the toast sitting
over the invoice table, now marked with `data-layout-allow-occlusion`).

One **advisory** craft finding remains, and it is not a bug: `text_below_floor`, 82 text
elements under the 28 px reading floor. This is a console authored at 1× — what a
product looks like on a desktop, not what a demo shows on a phone. The alternatives are
to punch in on a region, or to accept the note. Accepting it is deliberate here; a
reference example that hid it would be teaching the wrong lesson.

