# SaaS landing — animated product-page mockup (1920×1080, 30 fps, 12 s)

**Demonstrates** a browser-window mockup of a React + Vite product page — chrome, hero, CTAs, dashboard, phone and feature row — driven by one paused GSAP timeline.

| Time | Beat |
| --- | --- |
| 0.0–0.7 s | Chrome fades in: three traffic-light dots, the `localhost:5173` pill with a bolt mark, the page canvas. |
| 0.7–2.2 s | Nav, eyebrow, then each headline line rises (`y: 24 → 0`, opacity), subline fades. |
| 2.2–3.4 s | Both CTAs pop with a 0.16 s stagger; a separate glow element fades in behind the primary. |
| 3.4–6.0 s | Dashboard card rises 40 px; three KPI tiles count up; twelve bars grow from `scaleY: 0`. |
| 6.0–8.6 s | Phone slides in from the right; its tall inner list auto-scrolls upward. |
| 8.6–10.4 s | Three feature cards stagger up, each inline SVG icon drawing on. |
| 10.4–12.0 s | Vignette fades in at the edges; the layout holds to the end. |

**Three techniques worth copying** — line-by-line headline rise (one `fromTo` per line, `y: 24 → 0` with opacity, 0.16 s apart); auto-scrolling phone screen (a tall inner column translated inside `overflow: hidden`, never `scrollTop`); SVG stroke draw-on (static `d` with `pathLength="100"`, then `attr: { "stroke-dashoffset": 0 }`).
