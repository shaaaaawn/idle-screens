---
'@idle-screens/schema': minor
---

Timeline validation: gradient stops keyed together, and per-key checks without sampling.

- **Gradient stops may be keyed together (F175).** A `timeline` key on a path gradient's `…gradient.stops.N.at` was checked alone against the base, so sliding several stops forward as one was refused with "must be 0..1, not decreasing" although the stops stayed in order. Such a key is now range-checked (0..1) alone, and stop order is judged on the composed scene all the way through every glide — stops that really cross are still refused (as `timeline: at t = … the keys combine into an invalid scene`).
- **The flash check counts the bands a moving gradient carries.** `timelineFlashReport` took a glide for one brightness change, so a striped gradient swept across the frame (stops keyed together, or `from` / `to`, `center`, `radius`, a whole `gradient`, a background's stops) could strobe and pass. It now counts each band passing a point and resolves those glides at 60 frames a second. Scenes that really flash more than 3 times a second this way are newly refused at publish; `flashSamplingForecast` follows the same walk.
- **`validateSpec(spec, { timelineSamples: false })` (F174).** Runs every check, a timeline's per-key ones included (each key's path resolves; the spec validates with its value applied), and skips only the composed-scene sampling, the part whose cost grows with a heavy timeline. For a caller that cannot afford the full check (idle-server's frame-only preview) but must still refuse an out-of-range key value. A pass here is not a pass of the default: keys that only fail together are not caught (gradient stops keyed only as `…stops.N.at` are caught crossing: that check reads numbers, not scenes).
