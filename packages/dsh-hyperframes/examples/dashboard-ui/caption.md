# Dashboard UI — caption and transcript

This file is the part of the animation a reader can cite without playing it.

## The poster frame

**At 9.4 s.** A dark analytics console fills the frame. A 264 px sidebar runs down the
left: a rounded gradient mark and the wordmark *Northwind*, then five navigation rows
with the first, *Overview*, highlighted and its bullet accented sky-blue, and a signed-in
user chip pinned to the bottom. The main column opens with the title *Revenue overview*,
the line *Last 30 days · all regions · updated 2 minutes ago*, and three controls on the
right — a green *Live* pill, the date range *May 1 – May 30*, and a stack of three
initial avatars. Four KPI cards follow: **Net revenue $482,910** (↑12.4%), **Active
customers 8,214** (↑3.2%), **Churn 1.8%** (↓0.4%, in red) and **MRR $94,200** (↑7.1%).
Below them, a card titled *Revenue by week* holds twelve vertical bars rising left to
right; ten are sky-blue and two are muted, a dashed violet average line crosses them at
48.6, and a white tooltip reading **$66.4k · week 10** floats over the tallest blue bar
with a pointer arrow resting on it. To the right, *Plans by revenue* lists Scale $241k
(50%), Growth $168k (35%) and Starter $73k (15%) with proportional bars, and a
*Retention health* card shows a green ring at 86 out of 100. Across the bottom, *Recent
invoices* lists four rows — Northwind Capital, Helix Labs, Cobalt Studio, Meridian
Freight — with invoice numbers, dates, amounts and PAID / PENDING / FAILED tags. A toast
in the bottom-right corner reads *Report exported · revenue-may.pdf*.

## Transcript

- Northwind — Overview · Revenue · Customers · Reports · Settings
- Luis Arandas — Analyst
- Revenue overview
- Last 30 days · all regions · updated 2 minutes ago
- Live · May 1 – May 30
- Net revenue $482,910 · ↑ 12.4% vs. last period
- Active customers 8,214 · ↑ 3.2% vs. last period
- Churn 1.8% · ↓ 0.4% vs. last period
- MRR $94,200 · ↑ 7.1% vs. last period
- Revenue by week — USD, thousands — W1…W12
- AVG 48.6
- $66.4k · week 10
- Plans by revenue — Scale $241k · 50%, Growth $168k · 35%, Starter $73k · 15%
- Retention health 86 — score out of 100
- Recent invoices — 12 of 1,284
- INV-4821 · May 28 · $12,400 · Paid
- INV-4820 · May 28 · $8,900 · Pending
- INV-4819 · May 27 · $4,250 · Paid
- INV-4818 · May 27 · $2,180 · Failed
- Report exported · revenue-may.pdf

## The facts

| | |
|---|---|
| Resolution | 1920x1080 |
| Frame rate | 30 fps |
| Duration | 12 s |
| Scenes | `dashboard` |
| Poster | 9.4 s (`anim_snapshot` with `at: [9.4]`) |

## Scene list

1. `dashboard` — 0.0–12.0 s
   - 0.0–0.7 shell: sidebar, header, nav rows
   - 0.65–1.6 KPI cards, then their counters count up from zero
   - 1.55–3.5 gridlines, twelve bars growing from the baseline, the average line drawing
   - 3.0–5.3 plans card and its bars, retention ring drawing to 86
   - 5.1–6.2 invoice table, rows staggered
   - 6.4–7.6 the pointer travels onto week 10 and the tooltip lands on the bar
   - 8.6–9.15 the export toast slides in
   - 9.15–12.0 hold on the finished console
