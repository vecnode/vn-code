# Chat UI — HyperFrames worked example

Deterministic 12 s / 1920×1080 / 30 fps mockup of an AI assistant app: 300 px thread sidebar, streaming answer, SQL card, composer, toast.

| Beat | Time | On screen |
| --- | --- | --- |
| Shell | 0.0–0.6 | app frame fades up from y:18 |
| Threads | 0.6–1.8 | 8 sidebar rows stagger from x:-8, row 1 active |
| Ask | 1.8–3.2 | user bubble rises from y:16 on the right |
| Typing | 3.2–4.4 | 3 dots pulse on finite staggered tweens |
| Stream | 4.4–8.0 | answer typed char by char, bubble grows |
| Code | 8.0–9.4 | SQL card + Copy pill fade in under the answer |
| Composer | 9.4–10.6 | input bar slides up, send button lights |
| Toast | 10.6–12.0 | "Reply generated · 1.2s" lands top-right, then holds |
Techniques to copy: (1) deterministic streaming — one tween on a plain `{ n: 0 }` whose `onUpdate` writes `ANSWER.slice(0, Math.floor(n))`, so the text is a function of the playhead and no callback order can change a frame; (2) staggered rows — one `fromTo` on `.thread-row` with `stagger: 0.12` while every row keeps its own stable id; (3) a finite pulse — three sequential scale/opacity tweens per dot instead of `repeat: -1`, so a cold worker seeking to 3.7 s and a warm one playing forward render the identical frame.
