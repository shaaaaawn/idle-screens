---
'@idle-screens/schema': patch
---

`additive-saturation` counts every part of a blended drawing as its own layer of light. A `parts` drawing under `lighter` or `screen` composites its parts one at a time, but the advisory capped the whole drawing at one frame of light and only speaks above one, so a single drawing of stacked washes could clip to white without a word. FORMAT.md says how blended parts build up, and `partsCompositeAlone(sprite)` is exported for renderers that need the same answer. Advice only: rendering and validation are unchanged.
