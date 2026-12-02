---
"@idle-screens/schema": patch
---

Harden SaverSpec flash safety and DoS limits:

- Flash and pattern checks measure true per-channel WCAG linear luminance, so saturated red and magenta strobes and gratings no longer pass at a fifth of their real brightness.
- Timeline flash check: short loops are unrolled across a full one-second window, and `validateSpec` rejects keys on one path at one time whose landings (`t + dur`) are under the 200 ms floor apart — the two-keys-at-`t:0` loop strobe. A snap-then-glide pair (`dur: 0` then a long glide) stays valid.
- `MAX_SCENE_PATH_POINTS` is enforced on timeline and steer paths too.
- SVG paths: bounded flattening (raw points, closed rings, subpaths, traced rings and points, input length — all well above what shipped scenes use), byte-budgeted path caches that also remember failed paths, and viewport-clipped rasterizing of extreme strokes, streaks and links.
- `ghosting` no longer replays its warm-up on a slow live frame (sequence children included), so a throttled tab cannot lock the page; a paused resize repaints the frame it was showing.
- `validateSpec` never throws: frozen or read-only specs validate as their mutable twin would, and unprintable values, cycles and reserved group names (`__proto__`, `constructor`, `prototype`) are reported as errors.
