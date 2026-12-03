---
'@idle-screens/schema': patch
---

The text-contrast advisory now counts an additive layer's `links` as paint.
A `lighter`/`screen` layer whose link lines are at least a glyph tall and run
through a `role: 'read'` caption lights the plate under it, in `links.color`
or, without one, in the colour of each line's start entity — as the canvas
draws them. Lines between static entities are judged where they lie; lines on
a moving or transformed layer may reach anywhere. Thinner lines, like smaller
sprites, still never count.
