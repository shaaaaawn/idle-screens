---
'@idle-screens/schema': patch
---

**Render change (F179): a stroke that doubles back on itself now draws in full.** `M -1 0 L 1 0 L 0 0` drew only from -1 to 0. The simplifier that drops redundant points measured each point against the endless line through its neighbours, so a tip that ran past the end and came back along the same line counted as already covered. Stored scenes with such a stroke (a `path`, a `parts` piece, or a stroked `points` polygon, open or closed) now show the missing length, and a `stroke.draw` on one is paced over the true length. A stroke with no turn-back flattens to exactly the points it did before, and fills do not change. A kept tip counts toward the path point limits and must sit inside the unit box, like every other point.
