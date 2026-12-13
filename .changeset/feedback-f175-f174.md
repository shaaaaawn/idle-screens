---
'@idle-screens/schema': minor
---

Timeline validation: gradient stops keyed together, and per-key checks without sampling.

- **Gradient stops may be keyed together (F175).** A `timeline` key on a path gradient's `…gradient.stops.N.at` was checked alone against the base, so sliding several stops forward as one was refused with "must be 0..1, not decreasing" although the stops stayed in order. Such a key is now range-checked (0..1) alone, and stop order is judged on the composed scene at every key's start, end and glide quarter-points — stops that really cross there are still refused (as `timeline: at t = … the keys combine into an invalid scene`).
- **`validateSpec(spec, { timelineSamples: false })` (F174).** Runs every check, a timeline's per-key ones included (each key's path resolves; the spec validates with its value applied), and skips only the composed-scene sampling, the part whose cost grows with a heavy timeline. For a caller that cannot afford the full check (idle-server's frame-only preview) but must still refuse an out-of-range key value. A pass here is not a pass of the default: keys that only fail together are not caught.
