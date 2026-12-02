---
'@idle-screens/schema': minor
---

A polygon's `color` is optional when nothing paints it.

The validator used to refuse every polygon with no `color` or `colors`, even
one whose fill is a gradient, whose only ink is a stroke, or whose parts all
carry their own paint (F141: "`color` is required … a gradient or stroke does
not stand in for it"). It now requires the entity colour exactly when something
paints it:

- a plain polygon (`sides`, or `points` with no path paint) fills with it;
- a `path` or points drawing fills with it unless it has a `gradient`, or
  `fill: false` leaves only the stroke (a stroke on a filled shape outlines the
  fill, so `path` + `stroke` alone still needs a colour);
- a part of `parts` inherits it unless the part has its own `color`, a
  `gradient` or `fill: false` — the error names the first such part;
- the layer's `links` draw in it unless `links.color` is set.

The error says which of these applies, e.g. "`color` is required (or a `colors`
palette): parts[1] has no `color` or `gradient` of its own, so it inherits the
sprite's". No other sprite kind changes: a circle, ring, rect, bar, streak or
stroke always paints its colour.

Nothing is written into the spec. Renderers and perception resolve the entity
colour through the new `entityColor(sprite, colorIndex)`, which answers
`UNPAINTED_COLOR` (`#e6e8ef`, the engine's default ink) for a polygon with no
colour; on a valid spec that value never reaches a pixel or a number, and it
keeps a state the validator never saw from assigning an undefined canvas style.
`polygonColorUse(sprite, links?)` is the rule itself, exported.

**For TypeScript consumers:** the polygon variant of `SpriteSpec` now has
`color?: string`. Code that reads a polygon's `sprite.color` as a `string`
needs `entityColor(sprite, e.colorIndex)` (or its own fallback).

Also:

- `spriteRgb` and the text-contrast advisory estimate a see-through gradient
  stop as part stop, part flat colour. With no flat colour the stop stands for
  itself. Specs that declare a colour read exactly as before.
- The text-contrast advisory's additive plate (a `lighter`/`screen` layer
  under `role: 'read'` text) is now lit by the inks a path drawing actually
  paints — its parts' fills, gradient stops and strokes, brightest first —
  instead of the entity colour. A drawing whose paint is all its own no
  longer lights the plate with a colour it never draws, declared or not; a
  drawing with one bright part is judged by that part.
- `lerpSpec` at exactly `k = 0` keeps a sprite's or part's outgoing `color`
  when the target has none, so a morph from a coloured drawing to a colourless
  one starts on the outgoing look. Every `k > 0`, and `k = 1`, is unchanged.
- The JSON Schema requires `color`, `colors` or `parts` on a polygon, or a
  `gradient` or `stroke` on a `path`/`points` drawing, instead of `color`
  alone (a `colors`-only polygon, which the validator always accepted, now
  passes it too); the validator holds the exact rule.
