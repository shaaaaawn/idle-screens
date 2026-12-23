---
'@idle-screens/schema': patch
---

`additive-saturation` counts every part of a blended drawing as its own layer of light, wherever the canvas composites it that way. Most `parts` drawings under `lighter` or `screen` composite their parts one at a time (one heavy for its size is drawn once, as a single picture), but the advisory capped the whole drawing at one frame of light and only speaks above one, so a single drawing of stacked washes could clip to white without a word. FORMAT.md says how blended parts build up, and `partsCompositeAlone` is exported for renderers that need the same answer. Advice only: rendering and validation are unchanged.
