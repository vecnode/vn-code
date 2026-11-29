# SaaS landing — caption and transcript

This file is the part of the animation a reader can cite without playing it.

## The poster frame

Taken at 11 s by `hyperframes snapshot`. A near-black 1920×1080 field holds a rounded browser window: three muted traffic-light dots at the left of the chrome bar, a centred pill reading `localhost:5173` with a small sky-blue lightning bolt, and a dark page inside it. On the page, a nav row reads "Arclight" at the left with a small chevron mark, and "Product / Pricing / Docs" at the right. Below it a letter-spaced "PUBLIC BETA · V2.4" eyebrow in sky blue sits above a two-line headline — "Ship faster than" in white, "your roadmap." in pale blue-grey — and a two-line subline in muted grey. Under the copy, a sky-blue "Start building" button carries a soft halo, beside a bordered "Read the docs" button with a small arrow. To the right, a "Delivery overview" panel shows three KPI tiles (Velocity 48 pts, Cycle time 2.4 d, On track 93%) above a twelve-bar sky-blue throughput chart. A phone mockup stands at the right edge with a notch, a "Today / Tue, 14 May" header, an "L" avatar, a scrolled list of task rows with status chips (Docs refresh, Search filters, Invoice export, Onboarding, API tokens, Team invites, Release notes), and a three-glyph tab bar. Along the bottom, three cards — Live roadmap, Squad sync, Ship notes — each with a drawn line icon and a two-line description. A soft vignette darkens the edges of the frame.

## Transcript

1. `localhost:5173` — the browser URL pill
2. `Arclight` · `Product` · `Pricing` · `Docs` — the nav row
3. `PUBLIC BETA · V2.4` — the eyebrow
4. `Ship faster than` / `your roadmap.` — the two-line headline
5. `Arclight turns your backlog into a living plan. Every squad, every release, on one surface your team actually opens.` — the subline
6. `Start building` · `Read the docs` — the two buttons
7. `Delivery overview` · `Last 14 days` — the dashboard header
8. `Velocity 48 pts` · `Cycle time 2.4 d` · `On track 93 %` — the three KPI tiles, counted up from 0
9. `THROUGHPUT` · `PTS / WEEK` — the chart caption and axis label
10. `Today` · `Tue, 14 May` · `L` — the phone header and avatar
11. `Docs refresh / Getting started / DRAFT` — first phone row
12. `Search filters / 2 tasks · 1 owner / BUILD` — second phone row
13. `Invoice export / VAT settings / REVIEW` — third phone row
14. `Onboarding / 4 tasks · 2 owners / DRAFT` — fourth phone row
15. `API tokens / Rotation flow / SHIPPED` — fifth phone row
16. `Team invites / 1 task · 1 owner / REVIEW` — sixth phone row
17. `Release notes / v2.4 draft / DRAFT` — seventh phone row
18. `Live roadmap` — `Plans update the moment work lands, not after the Friday pass.`
19. `Squad sync` — `One board per team, and one source of truth above it.`
20. `Ship notes` — `Release notes written from the work itself, not after it.`

## The facts

| | |
|---|---|
| Resolution | 1920x1080 |
| Frame rate | 30 fps |
| Duration | 12 s |
| Scenes | `landing` |
| Fonts | Inter (UI), JetBrains Mono (URL pill) |

## Scene list

One scene, `landing`, cut into seven beats:

| Time | Beat |
| --- | --- |
| 0.0–0.7 s | Browser chrome fades in: three traffic-light dots, the `localhost:5173` pill with its bolt mark, the page canvas inside the window. |
| 0.7–2.2 s | Nav settles, then the eyebrow, the two headline lines (one at a time, rising), and the subline. |
| 2.2–3.4 s | Primary and secondary buttons pop in on a short stagger; the accent glow fades in behind the primary. |
| 3.4–6.0 s | Dashboard card rises 40 px and settles; three KPI tiles count up; twelve bars grow from the baseline. |
| 6.0–8.6 s | Phone mockup slides in from the right; its app-screen list auto-scrolls upward. |
| 8.6–10.4 s | Three feature cards stagger up from the bottom, their inline SVG icons drawing on. |
| 10.4–12.0 s | Vignette fades in at the edges; the composition holds. |

## Render notes

- `hyperframes lint` — 0 errors; one warning, `composition_file_too_large` (the scene contract keeps its markup, styles and timeline in `compositions/landing.html`).
- `hyperframes check` — 0 errors in lint, runtime, layout, motion and contrast. Two warnings are accepted on purpose: `first_frame_empty` (the brief opens on a fade from black) and `text_below_floor` (the brief's 13–18 px product-page type scale).
