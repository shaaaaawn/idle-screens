---
"@idle-screens/schema": patch
---

Four advisories now judge what a sprite paints, not the box it sits in (F165). `additive-saturation` weighs a ring, streak or stroke by its line, so three hairline rings are no longer a full frame of light. `text-legibility` follows the fills and strokes of a path drawing that stays in place, so a thin line far below a title, or one part at a drawing's foot, is not under the text. `text-overlap` compares turned labels as turned boxes, so parallel slanted labels with a gap stay silent. `text-legibility` and `low-contrast-layer` count a static `multiply` plate as part of the ground, so knockout type on an ink plate reads, and dark type the plate swallows is now caught. What the validator accepts and how scenes render are both unchanged.
