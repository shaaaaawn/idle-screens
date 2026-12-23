---
'@idle-screens/schema': patch
---

A stroked line that doubles back on itself is no longer cut short. The open-line simplifier measured distance to the chord's infinite line, so the turn point of a hairpin was dropped from the drawing and from `stroke.draw` lengths.

Changes how a stored scene with such a line renders (the missing tip now draws), and its path point count can rise against the caps.
