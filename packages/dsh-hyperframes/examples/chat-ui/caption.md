# Chat UI — caption sheet

**Duration** 12 s · **Frame rate** 30 fps · **Resolution** 1920×1080 (16:9)

## The poster frame

**At 10.0 s.**

Alt text: An illustration of a dark AI assistant chat application. A wide, softly bordered app window sits centred on a near-black canvas. Down the left, a 300 px thread sidebar shows a small cyan "A" mark beside "Assistant / Personal workspace", a "Search threads" field, a "THREADS" label, and eight recent conversations; the first, "Postgres migration plan", is outlined in cyan to mark it active, and "Ana Lima / Pro plan" is pinned at the bottom. The main column opens with a cyan "AI" avatar, the large title "Postgres migration plan", a green status dot with "Assistant · online", and "Share" and a three-dot menu on the right. Under a faint "TODAY" divider, the user's lavender message bubble sits on the right — "We're adding soft deletes to the users table. Can you outline a safe migration plan?" — beside an "AL" avatar. On the left, an "AI" avatar faces the assistant's five-line answer, which begins "Yes — four steps, each reversible:" and lists four numbered migration steps. Immediately below it is a near-black SQL card headed "SQL" with a "Copy" pill, holding two numbered lines: "ALTER TABLE users" and "ADD COLUMN deleted_at timestamptz;". At the bottom, a composer bar reads "Ask a follow-up…" with a "⌘K" hint and a circular send button that has just turned cyan. The top-right corner is still empty — the confirmation toast arrives 0.6 s later.

## Transcript

1. Assistant — Personal workspace
2. Search threads
3. THREADS
4. Postgres migration plan · 4 steps, all reversible · 2m  (active)
5. Flaky checkout test · Race in the mock server · 18m
6. Auth middleware refactor · Token rotation, step one · 1h
7. Edge cache invalidation · Purge on write, not on read · 3h
8. Q4 roadmap draft · Three bets, one page · Yesterday
9. Vector store evaluation · pgvector vs. Qdrant · Mon
10. Onboarding copy review · Step 2 is still vague · Last week
11. Sentry alert triage · Noise from one route · 2w
12. Ana Lima — Pro plan
13. Postgres migration plan — Assistant · online — Share
14. TODAY
15. **User:** We're adding soft deletes to the users table. Can you outline a safe migration plan?
16. **Assistant:** Yes — four steps, each reversible:
    1. Add deleted_at as nullable, backfill in 5k batches.
    2. Dual-write from the API, then replay the last 24h.
    3. Flip reads behind a flag and watch p99 for a day.
    4. Drop the old column one deploy later.
17. SQL — Copy
18. `ALTER TABLE users`
19. `  ADD COLUMN deleted_at timestamptz;`
20. Ask a follow-up… — ⌘K
21. Reply generated · 1.2s

## The facts

| | |
|---|---|
| Resolution | 1920x1080 |
| Frame rate | 30 fps |
| Duration | 12 s |
| Scenes | `chat` |
| Poster | 10.0 s (`anim_snapshot` with `at: [10]`) |

## Scene list

| # | Scene | Time range | What happens |
| - | ----- | ---------- | ------------ |
| 1 | Shell | 0.0–0.6 s | The app frame fades up from y:18 and settles. |
| 2 | Threads | 0.6–1.8 s | Eight sidebar rows stagger in from x:-8; the first is already the active thread. |
| 3 | Ask | 1.8–3.2 s | The user's message bubble rises from y:16 on the right. |
| 4 | Typing | 3.2–4.4 s | Three dots pulse on staggered finite tweens; the pill hands off to the answer bubble. |
| 5 | Stream | 4.4–8.0 s | The assistant's answer types in character by character while the bubble grows. |
| 6 | Code | 8.0–9.4 s | The SQL card fades in beneath the answer, then its Copy pill. |
| 7 | Composer | 9.4–10.6 s | The input bar slides up and the circular send button lights up. |
| 8 | Toast | 10.6–12.0 s | "Reply generated · 1.2s" lands top-right and the layout holds still. |
