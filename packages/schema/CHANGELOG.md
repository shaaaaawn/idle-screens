# @idle-screens/schema

## 3.25.1

### Patch Changes

- e197721: Checking a heavy keyed drawing takes about a quarter to a third less CPU, with
  the same answers. A path halfway through a glide is no longer joined into one
  outline or simplified for a stroke unless something draws it, the poses it
  glides between are read once, and a full path cache keeps what is still in use.
  `flattenPath`'s result gains `pointCount`, `lineCount` and `within(limit)`.

## 3.25.0

### Minor Changes

- 82f0368: Wiring diagrams. `links` takes `mode: "pairs"` with the edges to draw (`pairs`),
  optionally into another layer (`to`), bent as an S-curve (`curve`) and carrying
  moving dashes (`flow`). `info.tags` plus `instance.focus(tag)` traces one route:
  marks whose `info` lacks the tag, and links off the route, dim. New example: `wiring`. Existing scenes are unchanged.

## 3.24.0

### Minor Changes

- 007dc0b: Pointable marks: an optional layer `info` (title, detail, href) and `hotspots()` / `hitTest(x, y)` on a compiled scene, for dashboards and heads-up displays. Draws nothing and changes no existing spec.

## 3.23.0

### Minor Changes

- 6f2cf66: The timeline flash check also judges keyed geometry. A shape that keys on `transform.*`, `sprite.radius` or another geometry path put over the frame and take away again strobes as an opacity key does, and `timelineFlashReport` now refuses it at more than 3 flashes a second over a quarter of the frame, alone or combined with paint keys. Verdicts from paint keys are unchanged.
  
  The new pass resolves at most 256 frames (down to 48 for a scene that is heavy to draw, and within the check's existing 512), and none for a scene in which no second is dense enough to flash. It never refuses a scene because its motion is too busy to follow: the report then passes with `geometryUnsettled: true`. `flashSamplingForecast` gives the frames it may take as `geometrySamples`, apart from `samples`.

## 3.22.2

### Patch Changes

- 369e53b: Nothing newly accepted or refused, and nothing renders differently.
  
  - The path flatten cache holds a heavy scene's distinct paths (was 256 entries, cleared in full past that), so preview and publish of a keyed scene with many paths stop flattening every path on every sample.
  - The unit-box refusal says how far the path reaches and how to fix it, and FORMAT.md has the full recipe ("Refitting a drawing"); a polygon with too many `points` is pointed at `path`.
  - FORMAT.md: `wrap` also wraps a start position outside the frame.

## 3.22.1

### Patch Changes

- 41a2bbe: Flash check: judge what a container key draws. A `timeline` key can set a whole object at once (`groups`, `layers`, one of a drawing's `parts`, a layer's `links` or `life`). `timelineFlashReport` now counts the paint inside such a value like the same change keyed field by field: a `groups` or `layers` key counts for each group or layer it changes, and whole parts, `blend`, `life`, `links`, `pulse`, `emit`, `trail` and `clock` count as paint. A group or layer that such a key only restates is not counted. `flashSamplingForecast` follows the same walk, and `patternHazardReport` takes a layer moved by a `groups` key as moving. Rendering and `validateSpec` are unchanged.

## 3.22.0

### Minor Changes

- 1dda40a: Timeline validation: gradient stops keyed together, and per-key checks without sampling.
  
  - **Gradient stops may be keyed together (F175).** A `timeline` key on a path gradient's `…gradient.stops.N.at` was checked alone against the base, so sliding several stops forward as one was refused with "must be 0..1, not decreasing" although the stops stayed in order. Such a key is now range-checked (0..1) alone, and stop order is judged on the composed scene all the way through every glide — stops that really cross are still refused (as `timeline: at t = … the keys combine into an invalid scene`). The search is bounded: a timeline with too many close, out-of-step glides to judge is refused too, with a message that says how to simplify it.
  - **The flash check counts the bands a moving gradient carries.** `timelineFlashReport` took a glide for one brightness change, so a striped gradient swept across the frame (stops keyed together, or `from` / `to`, `center`, `radius`, a whole `gradient`, a background's stops) could strobe and pass. It now counts the bands passing a point, however long the glide, and resolves the busy second around them at 60 frames a second. Scenes that really flash more than 3 times a second this way are newly refused at publish; `flashSamplingForecast` follows the same walk.
  - **`validateSpec(spec, { timelineSamples: false })` (F174).** Runs every check, a timeline's per-key ones included (each key's path resolves; the spec validates with its value applied), and skips only the composed-scene sampling, the part whose cost grows with a heavy timeline. For a caller that cannot afford the full check (idle-server's frame-only preview) but must still refuse an out-of-range key value. A pass here is not a pass of the default: keys that only fail together are not caught (gradient stops keyed only as `…stops.N.at` are caught crossing: that check reads numbers, not scenes).

### Patch Changes

- 1a9c040: Four advisories now judge what a sprite paints, not the box it sits in (F165). `additive-saturation` weighs a ring, streak or stroke by its line, so three hairline rings are no longer a full frame of light. `text-legibility` follows the fills and strokes of a path drawing that stays in place, so a thin line far below a title, or one part at a drawing's foot, is not under the text. `text-overlap` compares turned labels as turned boxes, so parallel slanted labels with a gap stay silent. `text-legibility` and `low-contrast-layer` count a static `multiply` plate as part of the ground, so knockout type on an ink plate reads, and dark type the plate swallows is now caught. What the validator accepts and how scenes render are both unchanged.
- 6546100: Advisories only; acceptance and rendering are unchanged.
  
  - `invisible-layer` and `sparse-scene` judge a pulsing layer at its peak alpha (as far as its opacity lets it through), so a layer at alpha 0 that pulses lit is no longer called invisible.
  - The slow-orbit `near-zero-speed` message says the motion plays as written instead of "will appear frozen".
- f7ef838: **Render change (F179): a stroke that doubles back on itself now draws in full.** `M -1 0 L 1 0 L 0 0` drew only from -1 to 0. The simplifier that drops redundant points measured each point against the endless line through its neighbours, so a tip that ran past the end and came back along the same line counted as already covered. Stored scenes with such a stroke (a `path`, a `parts` piece, or a stroked `points` polygon, open or closed) now show the missing length, and a `stroke.draw` on one is paced over the restored line, so a mark travelling along it sits elsewhere than before. A stroke with no such tip flattens to exactly the points it did before, and fills do not change. A kept tip counts toward the path point limits. It must also sit inside the unit box: a path whose only point outside the box was a dropped tip used to pass validation and is now refused.
- 5f00eff: Perception and the flash check follow a radial gradient's `focus`. Both measured from `center` alone, so a drawing lit off-centre was perceived with its light in the middle, and a timeline key that swings `focus` across a banded gradient could strobe the whole screen and pass. Positions now match the canvas's own focal gradient, the part a focus outside the circle leaves unpainted included. Scenes that really flash more than 3 times a second this way are newly refused at publish; rendering is unchanged.
- ff38e93: `additive-saturation` counts every part of a blended drawing as its own layer of light, wherever the canvas composites it that way. Most `parts` drawings under `lighter` or `screen` composite their parts one at a time (one heavy for its size is drawn once, as a single picture), but the advisory capped the whole drawing at one frame of light and only speaks above one, so a single drawing of stacked washes could clip to white without a word. FORMAT.md says how blended parts build up, and `partsCompositeAlone` is exported for renderers that need the same answer. Advice only: rendering and validation are unchanged.

## 3.21.0

### Minor Changes

- 02b71e7: `patternHazardReport` takes an optional `beforeRaster` hook, asked before every raster the check draws (including a sample's second and third). When it returns false the check stops and the report says `stopped: true`, which is never a pass. A caller with a CPU budget can now charge what a sample actually draws instead of reserving the most it could (F176). `PATTERN_REPORT_VERSION` (2) lets callers feature-detect it.

## 3.20.0

### Minor Changes

- 154d0db: Fixes from MCP feedback F169, F148, F171 and the rest of F160. Two of them change what saved scenes draw.
  
  - **Render change (F169): a positioned `count: 1` layer is never density-scaled.** On a viewport-unit scene a layer draws `count × min(w, h) / referenceViewport` entities, so on a screen whose short side is 1620 px or more (a 4K TV) a layer with a fixed `position` and `count: 1` drew two copies on the same point: twice the additive glow, and extra seeded draws that moved every later layer. It now draws exactly one on every screen. Saved scenes change on those screens: a positioned singleton's glow halves to what the author previewed at 1080p, and the layers after it re-seed, so scattered layers below it land in different places than they did on that screen before. Preview, perception and the canvas share the rule (`isCountScaled`, newly exported), and the native Apple TV renderer follows it. The `layout-with-position` warning no longer claims a grid only "has no effect" in passing: it says a positioned `count: 1` layer already draws one entity everywhere, so the grid can go.
  - **Render change (F148): text wraps at ASCII whitespace only** (space, tab, newline, CR, FF, VT). A no-break space (U+00A0) used to collapse into an ordinary space and break; it now holds its words together and advances like a space. U+3000 and the other Unicode spaces no longer break either. Stored text that uses them may rewrap. Caption word counts follow the same rule.
  - **F148: `textBlock` accepts `text: ""`**, as a sprite value and as a keyed timeline value. It draws nothing (a `number` counter still paints its number), the same as `strings: [""]` on a `text` sprite. FORMAT.md and the JSON Schema say so.
  - **F160: `low-contrast-layer` without a `t`.** Like `sparse-scene` and `text-legibility` since 3.18.5, a layer whose colour a timeline key changes is judged in each keyed colour and at the instants its keys settle before the advisory fires. Dots keyed to the background colour at 3 s no longer read as background at the default 5 s instant. With an explicit `t`, nothing changes.
  - **F171: `validateMetaquariumParams` reports clamped numbers.** A number outside its declared range (`cameraAzimuth: -14`) still clamps (it never wraps), and now comes back as a `clamped:` problem naming the range and the value the tank uses.

## 3.19.3

### Patch Changes

- 782a314: Messages and docs from MCP feedback F168, F166 and F171. The scene path-point error now says "at least N points (counting stopped at layers[i])" when it stopped counting early, instead of printing a partial sum as the total (accept/refuse unchanged). FORMAT.md says what the regular-pattern check costs per sample. The metaquarium guide says `crystalScale` scales signs and paths too, and that a `fogColor` glide barely shows with `water` on.

## 3.19.2

### Patch Changes

- 3b7e2a3: Validator messages and FORMAT.md, from an audit of Screen Test S1.1's refused takes. The validator accepts and refuses exactly what it did before.
  
  - **A missing required size now says it is missing.** A shape error on an absent field (a range like a polygon's `radius`, a number like a textBlock's `maxWidth`) used to read as a wrong value: "must be a [min,max] range of positive fractions of min(width, height) (circumradius)". It now ends "— missing: a polygon's `radius` is required". S1.1's cold read left out a polygon's `radius` 84 times and a textBlock's `maxWidth` 72 times.
  - **FORMAT.md's `blend` row** gave `source-over` as the default, a value the validator and the JSON Schema refuse. Models wrote it and were refused (17 takes). The row now says the default is normal paint, and that `"normal"` and `"source-over"` are not values.
  - **FORMAT.md's `clock` row** states the `rate` bounds (0.1..4) that the validator and the JSON Schema enforce. Before, it gave only `period / rate ≥ 1000`, so a pendulum wave that met that rule at rate 8 was refused (6 takes). The row also names `rock` among the motions a clock phase-locks, as the engine already does.
  - `validator-docs-agree.test.ts` checks both rows against the validator.

## 3.19.1

### Patch Changes

- d7132b7: The text-contrast advisory now counts an additive layer's `links` as paint.
  A `lighter`/`screen` layer whose link lines are at least a glyph tall and run
  through a `role: 'read'` caption lights the plate under it, in `links.color`
  or, without one, in the start entity's sprite colour where the sprite has one
  (the renderer's default ink otherwise) — as the canvas draws them, `falloff`
  fade included. Lines between static entities are judged where they lie, as
  butt-capped strokes; lines on a moving or transformed layer may reach
  anywhere. Thinner lines, like smaller sprites, still never count.

## 3.19.0

### Minor Changes

- 4537666: A polygon's `color` is optional when nothing paints it.
  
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

## 3.18.5

### Patch Changes

- 503e66f: Harden SaverSpec flash safety and DoS limits:
  
  - Flash and pattern checks measure true per-channel WCAG linear luminance, so saturated red and magenta strobes and gratings no longer pass at a fifth of their real brightness.
  - Timeline flash check: short loops are unrolled across a full one-second window, and `validateSpec` rejects keys on one path at one time whose landings (`t + dur`) are under the 200 ms floor apart — the two-keys-at-`t:0` loop strobe. A snap-then-glide pair (`dur: 0` then a long glide) stays valid.
  - `MAX_SCENE_PATH_POINTS` is enforced on timeline and steer paths too.
  - SVG paths: bounded flattening (raw points, closed rings, subpaths, traced rings and points, input length — all well above what shipped scenes use), byte-budgeted path caches that also remember failed paths, and viewport-clipped rasterizing of extreme strokes, streaks and links.
  - `ghosting` no longer replays its warm-up on a slow live frame (sequence children included), so a throttled tab cannot lock the page; a paused resize repaints the frame it was showing.
  - `validateSpec` never throws: frozen or read-only specs validate as their mutable twin would, and unprintable values, cycles and reserved group names (`__proto__`, `constructor`, `prototype`) are reported as errors.
- 9d4e1f7: Advisories and docs from MCP feedback F160 and F162:
  
  - `adviseSpec` with no `t`: a layer whose opacity (`opacity`, a textBlock's `sprite.opacity`, its group's `opacity`) or text colour is keyed on the `timeline` is judged at its most visible before `sparse-scene`, the "declared dense" density mismatch or `text-legibility` fire. A caption that fades in at 1 s and out by 4.6 s no longer reads as empty and illegible at the default 5 s instant. The peak is analytic (the largest value the path reaches; a glide that `until` cuts short counts only as far as it has got), computed only when one of those warnings is about to fire. A `role: 'read'` caption is also read at the moments its own keys settle, in the scene as it stands then, so a glow that only fades in after the caption has left does not flag it. With an explicit `t`, nothing changes.
  - The validator warns `no-effect` on a `text` layer's `size` when its `font` carries a px size, because the font's px size sets the glyph size (under `bounce` / `rise` the message notes that `size` still sets the edge margin).
  - FORMAT.md, the JSON Schema and the validator message state the path-part `stroke.width` cap (`0 < width ≤ 0.5`, unit-box units, `width × radius × min(w, h)` px). FORMAT.md no longer says that every stroke width is a fraction of `min(width, height)`.
- 6d9a51b: `text-safe-area` now also judges long undeclared text. A `text` / `textBlock` layer that is not `role: 'read'` (so an `atmosphere` caption, or none) warns when one of its lines is 5+ words and sits within 5 % of a viewport edge, where bezels hide it and the viewer's control bar covers the bottom. Short labels stay silent; `role: 'read'` layers are judged as before.
- Updated dependencies [d899b75]
  - @idle-screens/core@0.4.9

## 3.18.4

### Patch Changes

- 75d92b6: Flash safety: `analyzeFlashes` no longer misses a strobe whose first frame sits between its two levels. Before the first transition it measured every move from the first sample alone, so a 10 Hz 0.21 ↔ 0.39 square wave starting at 0.30 never moved a full 0.10 from it and read as 0 flashes (passing); starting on a peak it read 10. The first move is now measured from the lowest and highest levels seen so far. `timelineFlashReport` (the publish-time timeline check) anchors each chunk of frames on its own first sample, so it inherits the fix.
- Updated dependencies [75d92b6]
  - @idle-screens/validator@0.1.4

## 3.18.3

### Patch Changes

- 1085518: The validator refuses a path whose numbers are not finite or exceed ±1000000 (`every number in a path must be finite and within ±1000000`). An arc radius past ~9e12, or a `1e400` token anywhere in an arc or curve, made `flattenPath` clamp or silently drop the curve, so the path passed; the iPhone and Apple TV apps' flattener converted the same segment count to an integer and crashed on every screen that loaded the scene. The apps are fixed too, but only new builds get that fix: refusing the numbers here protects the builds already installed. Nothing that draws needs such a number (a drawing lives in the -1..1 box; an arc that flat is a straight line), and `flattenPath`'s own output is unchanged.

## 3.18.2

### Patch Changes

- 773f069: `sequenceSwapCompatible` (and so `hotSwapSequence`) returns `false` for anything that is not an `idle-sequence` instead of throwing on `segments.length`. A host that handed it a plain scene, as idle-server's viewer did when stepping back from a sequence to a scene at the same seed, now remounts instead of crashing.

## 3.18.1

### Patch Changes

- aaf2a5d: Fixes from an audit; no format change.
  
  - **schema:** a number after `Z` in a path (`M0 0 L1 0 L1 1 Z 5 5`) made the parser repeat `Z` forever, so `flattenPath`, `validateSpec` and `compileSaver` never returned. It is now a parse error, "expected a command after Z".
  - **schema:** the publish flash gate did not count a whole-object key on `groups.<id>` (a value like `{ opacity: 0 }`) as a luminance change, so a timeline that strobed whole groups that way passed. It is checked like `groups.<id>.opacity` now.
  - **schema:** `perceiveScene` gave `adviseSpec` the timeline-resolved spec, so the timeline-aware advisories (`life-runs-once`, `flash-near-limit`, `loop-seam`, `path-runs-once`) were missing from perception while `adviseSpec` on the same spec reported them.
  - **validator:** `analyzeFlashes([])` threw; it now returns a passing report. With `areaThreshold: 0`, a clip with no flashes no longer fails.
  - **core:** closing `<idle-screen>`, or removing it from the page, while an async saver `mount()` was still in flight let that saver install into the closed dialog and keep running hidden. Both now invalidate the pending mount.
  - **saver-metaquarium:** names in the param mini-languages were looked up through the prototype chain, so `constructor` or `toString` passed as a real kind, mark or material. `floorCover: "constructor/x"` then threw on every frame and in `validateMetaquariumParams`. `floorCover`, `vignette`, `choreography`, `pyramidMix` and the guide's mark checks now accept own names only, and `pyramidMix` refuses a weight above 1e6 (a non-finite one, or two near 1e308, broke its weighted pick). The guide also checks vignette gestures for all four actors (a–d); actor d used to read as "fish".
- 25109b7: Three more places where perception now measures what the renderer paints:
  
  - **One text width model.** The perception text box used a flat 0.62 em per glyph. The advisories used the glyph-metrics table but ignored the font. Both now use the same table, chosen by the label's font, as textBlock line breaking does: proportional faces by character class, and monospace faces by their advance. Thirty narrow "i"s at 40 px now measure 420 px proportional and 720 px monospace, where both used to read 745 px. A monospace label running off the edge is now flagged `text-off-screen`.
  - **Soft path drawings in the luminance maps.** The canvas paints a `soft` single-path drawing through a radial gradient over its unit circle, but the luminance grid painted it solid. It now lights a unit square at about 30 % of its solid ink. A path with its own `gradient` still paints only that gradient, as the renderer does.
  - **Fill rules in ink areas.** A fill's area now counts what its rule paints, in dominance, scene colour, describe's area and the colour and luma part weights. An even-odd hole is empty, an overlap counts once, and a self-crossing star's centre counts once. Before, a nested square drawn the same way round counted 1.25× its outer square under either rule (now 0.75 even-odd, 1.0 nonzero). Outlines wound 0 or 1 everywhere keep their exact shoelace area, including holes the default `auto` rule winds against their container.
  
  Among the shipped examples, only the six with text move: their labels are re-measured. No advisory, pattern-hazard verdict or top layer changes.
- Updated dependencies [aaf2a5d]
  - @idle-screens/validator@0.1.3
  - @idle-screens/core@0.4.8

## 3.18.0

### Minor Changes

- 85c07df: `path` motion can now be choreographed exactly: a fixed `phase` and a `loop` mode that stops it. Both fields are opt-in, and a spec that declares neither builds and renders exactly as before.
  
  - **`motion.phase`** (0 ≤ phase < 1) replaces the seeded starting phase. It is the fraction of the lap at t = 0, the same quantity the seed used to pick: a closed lap passes point *k* of *n* at `k / n`, and an open lap, which goes there and back, reaches its last point at 0.5. With `count` > 1, entity *i* starts at `(phase + i / count) mod 1`, which gives an evenly spaced procession. A fixed-phase layer's count is exact and is never density-scaled, the same exemption a grid gets. Without it, a count-1 dancer would gain a twin on a 4K wall. The seeded draw is still consumed, so at the reference viewport declaring `phase` moves no other seeded value. At other viewports it can change how many entities the layer builds, as changing `count` would.
  - **`motion.loop`**: `"loop"` (the default) keeps today's behaviour; `"once"` runs to the end of its lap (back at the first point) and rests there; `"hold"` runs to the last point and rests there (arrive and stay; a closed path does not run its closing segment). An entity that starts past its stopping point reaches it on the next lap.
    - Until it stops, the motion is exactly the loop's: the same speed and the same knot times. A resting `streak` or oriented `stroke` keeps the heading it arrived with.
    - The pass is a pure function of scene time, so seeks and `renderFrame(t)` agree. Under `emit` it replays from `phase` on every event, and its `trail` starts at the event rather than ribboning back across the replay. `trailEchoes` takes a new optional `since`, and the new export `trailSince` gives it.
    - A layer `clock` does not affect it, and a looping `timeline` does not replay it. The new informational advisory `path-runs-once` says so.
    - `scenePeriod` reports no repeat for a stopping path without `emit`.
  - **Steering.** `phase` is advertised by `steerablePaths` and glides. Because `motion` is structural, the scene is re-placed every frame of the glide, but nothing re-seeds. A `timeline` key on it no longer warns `timeline-structural-key`. `loop` is an enum: it resolves and steps, but it is not advertised, the same as `curve`.
  - The validator, JSON Schema, FORMAT.md and the tvOS/iOS native renderer all handle both fields.
  - New export `pathStop(loop, closed, n, phase)`: the lap progress at which a `once` / `hold` entity rests. A production tool can use it to time a scene's knots, where it used to read the seeded phase back.
- 2ee8f88: Validator messages now say what was probably meant. Each hint is appended to the existing message; the original wording, codes and paths are unchanged.
  
  - An unknown field that another type owns names that type: `sway` on a drift motion "belongs to motion type 'rise'", `sides` on a circle "belongs to sprite kind 'polygon'", `stops` on a solid background "belongs to background type 'gradient'". A sprite or motion field written on the layer (`color`, `speed`) is told which of the two it "belongs inside", and a layer field written inside a sprite (`opacity` or `position` on a circle) that it "belongs on the layer".
  - Any other unknown field gets the nearest known name at that level (`raduis` → "did you mean 'radius'?"), in scenes and sequences alike. So do the reveal/caret field errors and every `must be 'a' | 'b'` enum error (`blend: 'lightr'`, `sync: 'epoc'`).
  - A timeline key on a path that does not resolve suggests the steerable path it was likely meant to be (`layers.0.speed` → `layers.0.motion.speed`).
  - The curated hints (`delay` → `life.enter`, `id` → `key`, the F142 shape hints) still come first, and only one hint is ever added.
  - A suggestion is made only when one candidate is clearly closest: one edit for names of 3–5 characters and two for longer ones, with a transposed pair counting as one and case ignored. A tie suggests nothing.
  - New exports `nearest(name, candidates)`, `nearestPath(path, candidates)` and `suggestSpecPath(spec, path, paths?)` (index or layer-key paths, checked against `steerablePaths` or the `paths` passed), so idle-server's setParam/setTrack errors can use the same rule.
- 0e81e8f: Three fixes from a review of the agent contract.
  
  - `steerablePaths` no longer advertises `density`. It is a declared hint that changes no pixel, and `resolveSpecPath` refused it, so a setParam on an advertised path came back 400. A test over the shipped examples and fixtures now checks that every advertised path resolves.
  - `validateSequence` warns `unknown-property` on keys it does not know in the envelope, a segment, a transition (by type) and a wipe's `origin`, the same as a scene does. A typo there used to pass silently. A scene field written one level too high (`motionIntensity` on the envelope, `ghosting` on a segment) is told to move into the segment's `scene`. These are warnings, so stored sequences keep loading. The allowlists are exported as `SEQUENCE_FIELDS` and pinned to `saver-spec.schema.json`.
  - FORMAT.md no longer says perception ignores sprite rotation. `spin`, `rotate`, `rock` and `transform.rotate` turn outline-traced polygons, bars, strokes and streaks in the luminance maps.

### Patch Changes

- 25a2623: Dominance and scene colour now clip each base sprite's ink to the frame as it is painted, turned as it is turned. Before, most kinds were clipped as a square about the sprite. `text`/`textBlock` and a dominance trail or ghost still count in full off-screen. Each kind is now clipped this way:
  
  - a circle as its disc (a `soft` one weighted by its gradient);
  - a ring as its stroked annulus;
  - a small polygon as its outline;
  - a path drawing by its own outlines: each part's fill and each stroke segment, clipped as turned;
  - a streak as its segment from tail to head, weighted by its fade;
  - a stroke by the length of its path, taper-weighted.
  
  So a disc half its radius in from the edge keeps 80 % of its area, where the old square kept 75 %. A streak whose tail hangs off the edge loses that dim tail, and a long stroke counts the part of its line that shows. In the shipped examples, `signal-board`'s 1.4-long sweep stroke rises from 0.20 to 0.32 of the scene. No example changes its top layer.
- 9e2dbeb: Dominance and scene colour count the part of a `rect` that is on screen by its own box, turned as it is painted. Before, the box was a square as wide as the rect and never turned. A thin full-width rule near the top edge counted at about 60 % (the dev-dashboard example's header and footer rules), and a plank stood on end along the bottom edge counted as if it were lying flat. A `bar` also turns with its layer's or group's `transform.rotate` here now, and a turned rect or bar is clipped by its exact turned box, not its bounding box.
- 25a2623: Dominance and scene colour now weigh a `soft` circle by the ink of its gradient. The canvas fades it to nothing at its radius, so that is about 38 % of its disc. Before, it counted as a solid disc, so a dim additive haze could outrank the scene's subject. In the shipped examples, `lobby-talk`'s data bars now lead its haze, and `orrery`'s corona falls from 0.77 to 0.56 of the scene. An `emoji` is also clipped to the frame by its glyph box turned with the sprite, as the luminance maps already turn it, so a turned emoji near an edge counts only the part that shows.
- 25a2623: Three more perception weights now match what the renderer paints:
  
  - **Soft polygons weigh their gradient's ink.** The canvas fills a `soft` polygon through the same radial gradient as a soft circle, over its circumradius; a soft path drawing uses its unit circle. Both used to count as solid. A soft square now lays about 52 % of its area, and a soft unit-square drawing about 30 %. They are also clipped to the frame by that gradient, so an edge-crossing one keeps its brighter middle.
  - **A label counts every glyph.** The perception text box measured at most 48 glyphs, so a longer string's box stopped short of what the canvas paints. It now spans the whole string, in the luminance maps as well as dominance and colour.
  - **A path drawing is clipped by its own outlines.** Each part's fill is clipped to the frame by its fill rule, and each stroke segment by its length. Before, the clip used the drawing's frame box, so a small drawing whose frame box crossed an edge lost ink it never had.
  
  In the shipped examples, `dev-dashboard`'s 61- and 82-glyph footer and legend labels gain weight, and `facets`' soft hexes weigh about half. Every other example is unchanged.
- 65ab7ff: Perception now honours a paint `transform.scale` on `text` and `textBlock` layers. The luminance grid, coverage and `text[].sizePx` used to measure scaled words at their unscaled size, while the renderer, the SVG preview and dominance all scaled them (X834). Kinetic type that pulses on scale now reads the way it draws.
- febcf0f: Perception now turns a `rect`, `text`, `textBlock` and `emoji` in the luminance maps, as the renderer does (`rotate`, `spin`, `rock`, and a layer's or group's `transform.rotate`). Before, they were measured as unrotated boxes, so a plank stood on end, or a label turned to run down the screen, read as lying flat. Each one now counts by the exact area of its turned box in each grid cell. A `bar` turns the same way. It used to be measured by the bounding box of its turned box, which lit about ten times a thin bar's ink at 37°. Sprites that don't turn are measured as before. FORMAT.md's perception section and its `rock` row say so.
- 25a2623: Scene colour (`perceiveScene().colour`, `diffScenes().colour`) now weighs every sprite by the ink it lays down. That is the area dominance counts, without dominance's extra weight on thin lines. A layer's `transform.scale` now scales a sprite's weight by its square, as it does in dominance. Before, these kinds were weighted as a square of their size:
  
  - a thin rule, ring, streak or stroke counted as a box as long as itself;
  - a bar counted at its full length;
  - a small triangle counted as its circumradius square;
  - a label counted as one glyph, however long;
  - a scaled layer counted at its unscaled size.
  
  So one thin line could set a scene's colour. In the shipped examples:
  
  - `signal-board` read green from its one 0.0016-wide sweep stroke. It now reads amber, like its bars, labels and caption.
  - `lobby-talk`'s five small bars were weighted about 24× their ink.
  - `typed-cue` read as its faint scan band. It now reads as its text.

## 3.17.1

### Patch Changes

- c55a26b: `patternHazardReport`: a stripe run must now sit on a regular lattice. Its stripes are fitted to x₀ + k·p, and every stripe and every spacing must lie within one raster cell plus 15 % of the pitch. Before, each spacing was compared only with the one before it, so the spacing could wander. A dense random scatter (for example 792 small drifting polygons) then chained into long "runs" and was refused as a regular stripe pattern over most of the frame. Gratings at any angle down to the 8 px floor, bar lists, rings, spokes, dot lattices and gentle perspective gratings are still refused. Random scatters, starfields, rain and noise fields now pass. The area thresholds and the contrast rule are unchanged.
- e2151c0: `patternHazardReport` sorts each stripe patch's periods and slants once, where it re-sorted the whole patch for every run in it. That made the scan quadratic in patch size on patterned scenes. The reports are unchanged: they match a snapshot taken before the change, field for field.

## 3.17.0

### Minor Changes

- 8ff9e87: `patternHazardReport(spec, opts?)`: a publish-time photosensitivity check for regular spatial patterns, after ITU-R BT.1702-3 Annex 1. It draws the scene with the analytic perception raster at 216 cells on the short side and scans every row and column for stripes. A scene fails when more than five light-dark pairs of regular stripes, with a flash-level swing (0.1 relative luminance, darker side under 0.8), cover more than 40 % of the frame while still, or more than 25 % while they spin, rock, orbit, pulse or are keyed. One-way flow is judged as still, and fails once its stripes cross a point more than 3 times a second over 25 % of the frame. The check needs no timeline and covers `spin` and motion on its own. It returns the measured area, pitch, contrast and flicker, plus a `message` naming what would pass. Like `timelineFlashReport`, it is not part of `validateSpec` or `compileSaver`. Also exported: `patternSampleTimes`, `layerPatternMotion` and the `PATTERN_*` thresholds.
  
  `luminanceGrid`, on a grid with more cells on either axis than a `field` background's render raster (96 cells on the short side, the long side by aspect), now reads that raster nearest-neighbour, as the canvas paints it, instead of sampling the field per grid cell. Coarser grids, including every default, are unchanged.
  
  FORMAT.md's safety invariants now separate what the format guarantees by construction from what is checked at publish and what nothing checks. The validator exports its WCAG flash constants (`FLASH_SWING_THRESHOLD`, `FLASH_DARK_MAX`, `FLASH_MAX_PER_SECOND`), and the pattern check reuses them.

### Patch Changes

- 44bbd52: Advisories stop flagging established idioms, and a few messages and docs get more exact. Nothing the validator accepts or refuses changes, and no pixel changes.
  
  - `role: "atmosphere"` text is left out of `text-overlap`, `layout-text-overlap` and the validator's `list-length-mismatch` warning (X807).
  - `low-contrast-layer` and `text-legibility` judge a mark on a path drawing against the drawing: static, unblended path parts, area-weighted (X783).
  - `uniform-motion` compares an orbit's on-screen speed, angular speed × radius (X739).
  - `dense-scene` and `full-coherence` read the declared `count`, so a small preview and a 4K screen agree (X771).
  - `text-overlap` checks a pair over the piece: at the sample instant and every key boundary of a timeline that keys the text, a box counts only while it shows (opacity in force, effective scale > 2 %, a begun reveal, on screen), and only pairs visible together are reported. A sequence segment is never sampled past its end. `text-heavy` counts text as static only when no key touches it (X759, X776).
  - New informational advisory `life-runs-once`: a layer's `life` under a looping timeline plays once from mount and never replays (X808).
  - `morph-structural-mismatch` (validator and advisory) and `wrap-morph-inactive` name the fields that differ, e.g. `layers[2].layout.type: grid → list` (X810). New exports `structuralDifferences` and `describeStructuralDifferences`; `structuralSignature` is byte-identical.
  - FORMAT.md: how ghosting composites (a translucent sprite builds to a/(1−g(1−a))), `life` runs on scene time from mount, and the field raster's real resolution (X805, X808, X760).
- a329698: Repair a `size` misplaced inside an emoji/text sprite, and flag giant glyphs (F24)
  
  - `validateSpec` moves `sprite.size` on an emoji or text sprite up to the
    layer when the layer has no `size` of its own, with a `misplaced-property`
    warning: "'size' belongs on the layer, not inside sprite — move it up one
    level". Before, the field was ignored and the layer fell back to the default
    size. If `layer.size` is also set, the layer's value wins and the warning
    says `sprite.size` is ignored. On other sprite kinds (which never read
    `layer.size`) `sprite.size` stays an `unknown-property`, and the message now
    names the field that sizes that kind (`radius`, `width`, `length`,
    `fontSize`). The JSON Schema still rejects `sprite.size`.
  - New `giant-entity` advisory in `adviseSpec`: an emoji/text layer whose
    glyphs render taller than the viewport's min dimension, the usual sign of
    px numbers in a viewport-unit spec.
  - FORMAT.md: `size` is documented as a layer field next to `count`, with an
    emoji example, and the runtime repairs and `giant-entity` are described.
- Updated dependencies [8ff9e87]
  - @idle-screens/validator@0.1.2

## 3.16.1

### Patch Changes

- 425dc8d: The validator's shape-hint pattern for one-number bounds (`must be 0..1`) is linear on any input: each number in it is now unambiguous, where `[\d.]*\.\.` backtracked quadratically on a long run of dots (CodeQL js/polynomial-redos, high).
- 2c402b5: Validator messages and the loop-seam advisory, from the Screen Test cold read and Spin's reports. Nothing the validator accepts or refuses changes.
  
  - **A shape error echoes the value and the fix (F142).** A number where a `[min,max]` range belongs now reads `… — got 0.018; write [0.018, 0.018]`, a range where one number belongs reads `… — got [0.0012, 0.002]; a streak's `width` is one number`, and `region.x: {min, max}` reads `… — got {min, max}; write [0.2, 0.8]`. A reversed range says which number goes first, and a value that is out of bounds is echoed without a suggested fix. One helper builds these lines for every range and scalar field. It changes only the wording and never coerces a value. A path stroke's `width`, which had no range branch, is covered too.
  - **A missing colour is reported as missing (F141).** A sprite with no `color` and no `colors` now gets "`color` is required (or a `colors` palette)" instead of "must be a hex colour like #0a3a52". For a polygon the message adds that parts without a colour inherit it, and that a gradient or stroke does not stand in for it. A path `stroke` with no `color` says the colour is required on a stroke. Any other required colour that is missing (background `color`, gradient stops, `band`) reads "is required (a hex colour like #0a3a52)". A value that is present but malformed keeps the format error. FORMAT.md now says that `parts` and `gradient` still need an entity `color` or `colors`.
  - **Unknown keys in nested paint objects warn (F148, X761).** An unknown key inside a sprite's or a part's `stroke`, a path `gradient` (checked per type, so a radial's `from` warns), a gradient stop, a background stop, `band` or a gradient's `drift` now raises the same non-blocking `unknown-property` warning that `stroke.draw.zzz` already did. `ignoredPropertyPaths` lists these keys too. No shipped example or fixture warns.
  - **`loop-seam` leaves out spin, rock, pulse and grow (F145, X725, X823).** These parts run on scene time and change smoothly, so nothing jumps when a looping timeline wraps, and advice like "make the lap a multiple of 1800000 ms" could not be followed. The advisory now judges only the periodic parts that remain (path laps, orbits, emit, cycle, caret, background drift), and its message names only those parts. `scenePeriod` still reports the full period. Its result has a new `kinds` array, and both `scenePeriod` and `periodWithoutTimeline` take an optional set of part kinds to skip.
- 9b87e55: Fix a soft circle on `drift`, `rise` or `wander` throwing `createRadialGradient … non-finite` on every frame when its canvas is 0 wide or high (mounted hidden, collapsed or before layout). The wrap range was 0 there and `% 0` made the position NaN; it now pins to the range's edge until the first resize rebuilds the layer.

## 3.16.0

### Minor Changes

- af1449f: New export `flashSamplingForecast(spec)`: the timeline flash gate's sampling plan with no frame resolved. It takes the same walk as `timelineFlashReport` (the dense windows weighted for coincident jumps, the per-cell pre-check with keyed transforms bounded by their swept footprint, the chunked walk and its 512-frame budget), so it says for the cost of the arithmetic whether the check will run out of budget. `exhausted: true` means `timelineFlashReport` is certain to fail: `incomplete` at the same `at` and `boundariesPerSecond`, unless it finds a flash in the frames it does resolve first. It also returns `samples` (frames the check resolves if it finds no flash), `needed` (frames the whole walk would take with no budget), `budget`, and `report`, the report the check returns when it finds no flash. Both functions now share one internal walk, so the forecast cannot drift from the check. `timelineFlashReport`'s results are unchanged.
- 887c447: Small format adds from agent feedback:
  
  - **`points` polygons take path paint** (X711): `stroke`, `fill: false` and `gradient` on a `points` polygon draw the closed path through its points, so a keyed `points` array is cheap line art (a stick figure, a wire rig) instead of a path morph. Plain `points` polygons are unchanged.
  - **`textBlock.number.minDigits`** (X677): zero-pads the integer part (1..12) for fixed-width counters — `FRAME 0042`. Padded before grouping, as `Intl` does; pair with `grouping: false`.
  - **`stroke.draw.mode: "each"`** (X676): every subpath of a path stroke draws over the same span at once (bursts, tick dials, hatching); `"run"` (default) keeps the one pen run.
  - **`transform.scaleY`** (X698): vertical scale on layer and group transforms, next to `scaleX`, for squash-and-stretch. It glides and keys like `scaleX`. A stored scene that already carried a `scaleY` (previously warned as unknown and ignored) now renders it.
  - **Docs** (X707): FORMAT.md states the `glyphFade` progress→glyph mapping (glyph g of N is fully shown at `f + (g/N)(1−f)`, N = graphemes of the broken lines) and when `mode: "line"` shows line k.

### Patch Changes

- 4ed56df: Timeline flash gate: a jump that lands on another key of the same path counts as two changes. A `dur: 0` key (or a `step`-eased key's landing) that falls on another key's boundary on one path snaps the value and glides on from it, so the frame changes twice at that time. The gate counted distinct times, so a full-frame sawtooth keyed at the 200 ms floor (a step and a glide at the same `t`, every 200 ms; 5 flashes a second) never reached the density that triggers a check and passed. `timelineFlashReport` now weighs those times twice when it looks for dense seconds, per grid cell as well, and refuses the sawtooth at 5 a second. Times shared across different paths still share one check, a chain of glides that meet end to start is not double-counted, and one jump-then-glide per lap (a loop seam reset) still passes. Over 740 stored and example scenes with timelines, no verdict changed.
- dc5857a: Timeline flash gate (X681): a layer whose only geometry keys are on its own `transform` (or its group's) no longer counts as reaching every cell of the flash grid. Its reach is now everywhere the keyed transform can carry its drawing while `x`, `y`, `scale`, `scaleX` and `rotate` range over their base and keyed values: a tile turning about its anchor stays in its own cells, a turn about the viewport centre sweeps its arc, and an `x`/`y` glide covers the cells along the way. A staggered colour wave over turning tiles is no longer refused as "too dense to verify". A key the gate cannot bound, such as one that moves the pivot, still reaches every cell.
- 7cde89a: Two papercuts:
  
  - `pulse.amp: 0` is valid and means no pulse (X706). A generator can now write one layer shape for its lit and unlit variants. Negative amps and amps over 0.5 are still refused, and the message now names the real range ("must be a number from 0 (no pulse) to 0.5"). The published JSON Schema allows 0 too, and a pulse of amp 0 no longer sets a period in `scenePeriod`.
  - `scenePeriod` and the `loop-seam` advisory count a spin at its drawing's rotational symmetry (X709). A spinning circle or ring sets no period at all. A regular `sides` n-gon repeats every 360°/n. A `points` or path drawing repeats every 360°/n when each of its paints maps onto itself under that turn: for example, 18 identical spokes at `spin: 16` repeat every 1250 ms instead of 22.5 s, and the part is labelled `spin (18-fold)`. Gradients, part-drawn strokes, stretched `span`s and soft fills off their `origin` are still treated as asymmetric.
- d2bdfd3: `scenePeriod` edge cases (Greptile on the 3.15.0 release PR): a field background with `drift.amount: 0` is held still, so its drift period no longer counts towards the scene's period and no longer triggers a false `loop-seam` advisory; and a layer whose entities enter at once but staggered (`life: { enter: 0, fade: 0, stagger }`) now counts as a one-shot build, so it is no longer reported as static.

## 3.15.0

### Minor Changes

- 15f20a1: Motion vocabulary (#316): the moves a scene author reaches for first, without a timeline.
  
  - `draw` on `stroke` sprites and path strokes: a line that draws itself on, holds and draws off.
  - `in` / `out` / `spring` glide eases on timeline keys and live steers.
  - `rock` motion, `life.stagger` for a wave across a layer, and `reveal.rise` for text that rises in.
  - `textBlock.number`: a counter that eases between values.
  - The `wipe` transition between sequence segments.
  - `scenePeriod` and the `loop-seam` advisory, so a looping scene can say how long its loop is and hear when the seam shows.
  - Hints when a spec uses another tool's motion words, and the draw-span helpers (`drawSpan`, `trimPolyline`, `trimLines`, `strokeLines`, `strokeDrawnSamples`) exported for hosts.
  - The `ink-tide` example shows all of it in one scene.

### Patch Changes

- cfdcb89: Timeline flash gate: no false refusal for a busy wave of small things (F125 regression). `timelineFlashReport` now counts paint-key boundaries per cell of its 16 × 9 grid, from the keys on the layers that can paint each cell, and skips a dense window where too few cells could flash for a quarter of the frame to. A staggered wave of 28 small static dots, refused on 3.14.0 with "0 flashes a second over 0%", passes without a frame resolved; the full-frame three-path strobe still fails at 5 flashes a second. Moving, emitting and linked layers, and layers whose geometry is keyed, count as reaching every cell. When a dense window is still past the 512-frame budget, the report keeps failing closed and adds `boundariesPerSecond`, so a gate can say the timeline is too dense to verify instead of quoting zeros as a strobe. New export from perception: `layerCellFootprints`.
- e176117: Validator, JSON Schema and FORMAT.md agree (F128, F74):
  
  - `layout: { type: 'list', gap: { x?, y? } }` validates as documented (X615); `gap.x` on a one-column list warns `no-effect`.
  - drift `bob` / rise `sway` are documented in min(w,h) units (not px), and an amplitude above 0.25 warns `motion-amplitude` (X575). A warning, not an error, so stored scenes with px-sized values still recall.
  - A timeline key whose path collapses to nothing (an eye blinking shut) draws nothing at that moment instead of rejecting the scene; a live steer on that layer is accepted too (X583). A base path must still draw something.
  - `fillRule: 'auto'` treats a subpath touching its container's edge as inside it, so a notch cut from the rim is a hole on every edge, not only some (X585).
  - A `color` key on a part or path sprite with a `gradient` warns `timeline-key-no-effect` (X588).
  - FORMAT.md: a per-motion-type field table (checked against the validator's allowlist and the JSON Schema by a test), the keyable path-drawing fields, and the layer transform's order (rotate/scale about the origin, then translate in screen space) (F74, X588, X563).
- 3b58f3b: Live-render fixes (F129). A `curve: "linear"` stroke now samples every authored vertex, so a path of a few long segments keeps its corners instead of being chamfered by the 24-sample resampler (X566). The textBlock width table counts full-width glyphs (CJK ideographs, kana, Hangul, fullwidth forms) as a whole em instead of 0.55, so a centre-anchored CJK line is centred on screen, and `text-off-screen` and perception see its real extent (X614).
- e5bdefe: FORMAT.md: the timeline-steering note no longer calls `sync: 'epoch'` unwired on the site. Inside an epoch-synced sequence every viewer shares the channel clock (the idlescreens.com viewer passes `sequenceBaseT` since idle-server PR 247); a standalone timed scene or a `mount` sequence still runs on each screen's own clock.

## 3.14.0

### Minor Changes

- 058331c: `timelineFlashReport(spec)` checks a timeline's combined effect on the frame for photosensitive flashing. The validator's timeline rule is per path (keys on one path ≥ 200 ms apart), and paint keys on several paths can still combine past it. A top layer's opacity switching between its own colour and the colour beneath, with all three paths keyed at the floor 67 ms apart, flickers the full frame 5 times a second. That spec was valid.
  
  Wherever one second holds 7 or more key boundaries on paint paths, the report resolves the frame just before and after each boundary, at most 64 frames. It runs the WCAG 2.3.1 analyzer from `@idle-screens/validator` over the result: more than 3 flashes a second over a quarter of the frame fails. Most scenes have no such second and cost nothing.
  
  It is meant for publish and preview, not `validateSpec`, which runs on every viewer mount. `@idle-screens/schema` now depends on `@idle-screens/validator`.

### Patch Changes

- bf3ee22: Advisories stop flagging correct work, and name two real risks they missed.
  
  - `text-overlap` recognises the four-corner outline: copies of one string at (±d, ±d) are one caption, judged per axis rather than by diagonal distance (X611).
  - `text-legibility` judges the solid chip painted under a `role: "read"` label when it covers the whole box, not only the background (X562).
  - `overlap-seams` stays off tilings whose only seam is a palette: rows or tiles that overlap by a hairline bury their outlines but almost none of their area (new `buriedAreaOf`, X574). Translucent tilings still warn.
  - New `motion-intensity-mismatch`: a `motionIntensity: "calm"` scene whose shapes spin faster than 90°/s on average.
  - New `flash-near-limit`: a timeline that flickers at least 2 times a second over a quarter of the frame, such as a full-frame step at the 200 ms key floor, which the publish-time gate (more than 3) allows (X589).
- 904c3de: Perception and advisories now read what is actually on screen. Spin's reports X603 and X605–X610, plus X616, each gave a repro that read wrong; all eight now read right.
  
  - **Dominance and scene colour** count only the part of each entity inside the viewport (X616). A path drawing counts the ink its parts lay down: a part at opacity 0 adds nothing (X609), and an open `fill: false` line counts its stroke, not the area its points enclose (X605). The same per-part ink feeds `additive-saturation`.
  - **`low-contrast-layer`** judges a path drawing by the colours its parts paint (fills, gradient stops, strokes), not its base `color` (X608). A layer seen through a hole in an opaque drawing above it is also judged against that frame (X610).
  - **`perception.motion`** counts `spin`: a turning shape's ink moves even when its centre stands still (X607). Circles and rings are excluded, since they look the same turned.
  - **The luminance maps and centroid** turn a layer's outline by its paint `transform.rotate` (and its group's), not just its position (X606).
  - **`text-off-screen`** judges text by its box after the layer's `rotate`, so a vertical caption is no longer flagged (X603).
- 2a68258: Validating a long timeline is 2–5× cheaper, and `steerablePaths` no longer validates the timeline at all. The validator's per-key and composed-state checks used to deep-copy the whole spec at every key and sample time. They now share every subtree a key doesn't touch (an internal `applyDeltasShared`). Path-geometry verdicts are cached per d string. `ignoredPropertyPaths` (inside `steerablePaths`) skips the applied-key checks, which never produce the unknown-property warnings it reads.
  
  Measured on 13 production scenes of 64–132 KB with 48–248 keys: `validateSpec` 50–327 ms → 11–187 ms, and `steerablePaths` 29–294 ms → 1–6 ms. The server ran this work several times per `/state` read, and heavy scenes on idlescreens.com were failing with Cloudflare 1101 (Worker threw an exception); cutting it is the main lever on that.

## 3.13.0

### Minor Changes

- 37a6b06: Vector drawings on `polygon`. A polygon can take `path` — an SVG path `d` string (curves and arcs) in the −1..1 unit box — or `parts`, a multi-colour drawing of up to 256 paths drawn back to front in one layer. Holes and overlaps resolve by containment (`fillRule: 'auto'`) or SVG's `nonzero` / `evenodd`; fills take a `gradient` (linear or radial, per-stop opacity, `units: 'part'` to shade each piece in its own box); outlines take a `stroke` (open paths too, with `fill: false` for line art); `span` and `origin` anchor a drawing to the screen's edges (`span: 'width', origin: [0, 1]` puts hills on the bottom edge at every aspect). Part colours, gradient stops and stroke widths steer and glide; two paths with the same commands morph point by point. The renderer draws a steady drawing once and reuses it (moving copies are resampled), so detail costs about what a flat fill does per frame. Perception (`luminanceGrid`, `perceiveScene`) reads drawings part by part, gradients cell by cell and strokes as ink. Budget: 4096 flattened points per path, 16384 per scene.

### Patch Changes

- 060dde6: Perception reads what the canvas paints. `luminanceGrid` / `perceiveScene` were scored against rendered pixels (464 stored scenes, two sizes, two times) and corrected where they disagreed: round sprites and text light cells by the ink they lay; soft sprites follow the renderer's own radial gradient with no modelled halo (`GLOW_SPREAD` removed — additive glow had read 4× the pixels); discs smaller than a cell keep their ink; and a text sprite's px font scales with the viewport the way the renderer draws it, so `textSprites().sizePx` reports the size on screen. Fidelity to pixels on held-out scenes rose from 0.71 to 0.84. Coverage numbers fall for glow- and text-heavy scenes; that is the correction, not a regression.
- 3ee1ccf: `links` in `mode: "chain"` no longer requires `k` or `maxDist` (X541). A chain wires entities in order and reads neither, as FORMAT.md already said, but the validator and the JSON Schema demanded both for every mode. A chain may now omit both; `maxDist` is required only alongside `falloff: true`, where it is the fade distance, and either field is still range-checked when given. `nearest` and `random` are unchanged. Every reader (render, perception, advisories, `describeScene`) goes through the new `linkMaxDistPx` helper, which reads an absent `maxDist` as no cutoff and never feeds NaN into a falloff. `describeScene` now counts a chain's expected links as the chain itself instead of k-nearest. Type note: `LayerSpec.links.k` and `.maxDist` are now optional, so a consumer that reads them directly must handle `undefined`.

## 3.12.1

### Patch Changes

- 338a4cb: Field `quantize` / `octaves` glides step through whole levels (X477): a timeline key, steer or morph gliding `background.quantize` 0 → 6 no longer fails validation mid-glide — in-between values round, and a `quantize` under 1.5 resolves to 0 (smooth), as the painter already drew it. New `layout-text-overlap` advisory (X214) when cells of one `list`/`table` text layer overlap because the `gap` pitch is narrower than the labels; it names the gap that clears them. FORMAT.md: the 800-entity total in the `layers[]` table, the `wander.meander` cap (0.463), `pulse.amp` is added to alpha, `spin`'s start angle comes from the shared seeded stream, text layers have no `colors`, `gap` is a pitch, polygons fill nonzero (holes need reversed winding), keyed `points` stay in the unit box scaled by the seeded radius, ring width is centred on the radius, and `font` uses installed faces only.
- 0442656: Renderer fixes for live-vs-intent divergences. `rect.feather` paints one smooth separable falloff instead of six stepped nested fills (X383); a still or drifting feathered rect is pre-rendered once per entity (rotation baked in) and copied 1:1, so it costs less than the old fills, and feathered rects with `alpha < 1` now draw at their authored alpha (the old fills over-composited the core). A `taper` stroke fills its outline once, so a wide translucent mark no longer beads at every segment joint (X386). `trail` echoes of shaped sprites (polygon, stroke, rect, ring, streak, bar) draw the sprite's own shape at the echo's time instead of discs (X387). A hard circle's trail is one continuous tapering ribbon instead of spaced dots (X469), falling back to its echo discs when a layer's ribbons would cover more than a tenth of the screen; soft-circle trails gap-fill within a small per-layer budget. Frame time on a 4×-throttled CPU stays within ~10 % of the previous renderer for trailed and feathered scenes, apart from a single fast ribbon (+1.5 ms) and colour-gliding feathered rects (+1.7 ms with 30 rects). Perception samples trails through the same sampler.

## 3.12.0

### Minor Changes

- fec653b: Perception gains the two channels edits are usually about. They come from the MCP comprehension eval of 2026-07-28 (P2 F3/F4/F6, P3 F5/F6). They were written on 2026-09-05 (`ae85cc2`), but the commit never reached `develop` until now.
  
  - **`motionStats` (additive):**
    - `meanSpeed`/`maxSpeed` stay px/s.
    - New `meanSpeedVp`/`maxSpeedVp` give the same speeds in viewport units/s, which don't change with preview size.
    - `moving` is judged in viewport units, so it gives the same answer at every size. It used to be a 0.5 px/s floor.
    - Each layer also reports `heading` (screen degrees) and `headingSpread` (0 = conveyor, 1 = scattered).
  - **New `sceneColour()` / `perceiveScene().colour`:**
    - Hue, saturation, warmth and hex for the alpha × area weighted sprite mass and for the background plate.
    - Resolved at `t` through the timeline, and weighted by paint opacity.
    - Sequence frames report the segment's sprites over the bed's plate.
  - **`diffScenes`:**
    - New `colour` channel: `hueShift`, `saturationDelta`, and `warmthDelta`, the cooler/warmer axis that `meanLuminance` gets backwards.
    - New `motion` channel: overall and per-layer speed deltas with headings, in viewport units.
    - Advisories run at the diff's own viewport.
- a3dde3d: Advisory and analysis fixes from the MCP feedback log (F19, F20, F34.5, F35, F48, F49). They were written on 2026-09-05, but the commit never reached `develop` until now.
  
  - **`low-contrast-layer` (F19):** a layer is judged against the background sampled across its own vertical extent (region or position), not the gradient's mean. Bottom-anchored silhouettes over a warm ground no longer trip it.
  - **`off-center` (F20):** suppressed when the offset is along one axis and most composed entities come from layers region-anchored to an edge on that axis. A skyline along the bottom is the composition.
  - **New `additive-saturation` advisory (F35):** fires when `lighter`/`screen` layers stack more than 1.0 viewport-areas of alpha-weighted light. The analytic model sums glow with no ceiling and cannot see this. No shipped or prod example reaches it.
  - **`streak-on-static` (F34.5):** no longer fires for a layer with `spin`.
  - **`describeScene` (F48, F49):** an omitted `units` now means viewport, matching `compileSaver`/`perceiveScene`/`adviseSpec`. Every shipped example was being described at 1/1080th scale. Scaled counts are clamped to `LIMITS.maxTotal` like the renderer. All four builders share one `entityScales()` helper.
  - **FORMAT.md:** a negative orbit speed reverses direction, and an orbit parent layer must have `count: 1`. A path `scatter` must be > 0, and a single entity cannot show a path's curve.

### Patch Changes

- dab5e5d: Advisories no longer contradict the perception returned beside them. Each case was reproduced on idlescreens.com before the fix, and each one only removes false warnings.
  - **`low-contrast-layer`** compares a layer against the solid, static layer underneath it, not only the page background. A near-black key plate on an opaque yellow panel is content (X388).
  - **`off-center`** needs two things to agree. The entity head count must be off-centre, and so must the ink, measured on the same luminance grid perception reports. Two dozen overlapping slivers no longer outweigh one full-height stripe (X384).
  - **`text-overlap`** stays quiet for the outline / drop-shadow idiom: the same string at the same size, nudged within 15% of its glyph height (X416).
  - **Sequences:** a timed segment is judged at one moment inside it, and the message says which. Coverage now sizes text from its px `font` and scales with layer and group transforms, so one word is no longer both "empty" and "33 000 px off-screen" (X418).
  - **`perceiveScene` motion** measures layers moved only by `timeline` keys. They read 0 px/s because the timeline was resolved before motion was sampled (X437).
  - **`overlap-seams`** on a soft or feathered layer says what is true. Overlaps pool into soft lumps, which suit clouds and haze, but can never form one solid shape. It no longer claims every overlap paints a visible edge (X423, checked in pixels against a hard-edged control).
- bb581f9: Docs only.
  - **FORMAT.md Timeline:** a key's `dur` is capped at 30000 ms. A longer one fails validation for the whole spec, so split a slower glide into consecutive keys (X436).
  - **metaquarium `rayStrength`:** the guide and README now say which devices draw light shafts. The high tier draws 5 and standard draws 2. The lowest tier draws none in a room with a water surface (reef, kelp, ice or lagoon), because the surface takes that budget. Abyss, vent and universe keep 2. `perceiveChannel` reads `room.rayStrength` 0 where shafts were dropped (X442).

## 3.11.1

### Patch Changes

- 9ad212f: `luminanceGrid` (and so `perceiveScene`, `previewScene`) now weights `rect` and `bar` sprites by the area of each grid cell they cover, as the canvas `fillRect` does. A thin rect used to paint its whole grid row at full alpha: 270 scan lines at alpha 0.35 over mid grey read mean 0.035 where the canvas paints 0.41, which crushed contrast, vignette and coverage for any scene with scan lines, rules or hairline bars. Rect edges that fall mid-cell are now fractional too, so perception of rect-built scenes moves slightly closer to the canvas.
  
  `adviseSequence` no longer raises `boundary-luminance-jump` at a boundary whose outgoing segment declares a `fade` transition, the remedy FORMAT.md names. The advisory message now names that remedy.

## 3.11.0

### Minor Changes

- eaf84f7: Layer groups, `transform.origin`, and advisories that honour paint opacity. All three are opt-in, and a spec without them renders exactly as before.
  
  - `groups: {name: {transform?, opacity?}}` on a SaverSpec, joined by a layer's `group`. A member paints through its group: the group's transform, about the viewport centre, wraps the layer's own, and the group's opacity multiplies the layer's. It's paint, so `setParam("groups.moon.opacity", …)`, a timeline key or a morph moves a multi-layer subject as one thing.
  - `transform.origin: 'anchor'` scales and rotates a layer about its own `position` point instead of the viewport centre, so a word punches in place on every aspect.
  - `adviseSpec` skips layers whose paint opacity is 0 across the whole scene (checked at every timeline key boundary). Their entities no longer count toward `dense-scene`, and coverage is weighed by paint opacity.
  - `steerablePaths` no longer advertises `timeline.*`, which `setParam` can't reach, or the `group`/`origin` enums. It does list `groups.*`.
  
  Native clients ignore groups and origin (identity).

## 3.10.0

### Minor Changes

- 9f38cfd: Perception now sees polygons by their real outline. `luminanceGrid` (and everything built on it — `perceiveScene`, coverage, centroid, the row/column profiles, `diffScenes`, `perceiveSequenceFrame`) used to splat every `polygon` as the disc of its circumradius, weighted by its fill ratio. A large, non-round `points` polygon was materially wrong: a full-width flat band read as a circle, and a ridge silhouette along the bottom edge read as a dome covering ~85% of the frame.
  
  A polygon spanning three or more grid cells is now scanline-rasterized by its outline, the same path the renderer fills: rotated by `rotate`/`spin`, filled with the canvas `nonzero` rule, each cell weighted by the fraction it covers. `soft` is the renderer's centred radial gradient clipped to that outline, and a soft `lighter`/`screen` polygon's halo spreads past the outline by a band sized from the glyph's thickness (2·area/perimeter) instead of its circumradius, so a glowing band doesn't re-inflate into a dome. Polygons smaller than three cells keep the cheap disc splat.
  
  `adviseSpec`'s alpha-weighted coverage and `describeScene`'s layer coverage now count a polygon by its outline area instead of its bounding square, so a thin band no longer trips `density-mismatch` under `density: 'sparse'`.
  
  Expect coverage and mean luminance to drop for scenes with large non-round polygons. That is the fix. Small polygons and regular `sides` glyphs under the threshold are unchanged.
- 9f38cfd: Timed scenes: one spec for ambient loops and keyframed pieces. Every field is opt-in, and a spec without them renders exactly as before. The existing baselines are unchanged. More than 1,200 stored scenes, on disk and in prod, rendered identical frames before and after. The only exceptions are the first frames after a cut over a `bed`, which the fix below corrects.
  
  - `timeline` on a SaverSpec holds authored keys on the scene's own clock: `{loop?, duration?, keys: [{t, path, value, ease?, dur?}]}`. A key glides a steering path over `dur`. Under `loop` the lap is one closed cycle. Distinct key times on one path must be at least 200 ms apart. `resolveTimelineAt(spec, t)` returns the plain spec at `t`, and perception resolves it at its sample time.
  - The steering rule needs no mode flag. A live steer on a path no key touches is sticky, as today. A steer on an animated path holds until that path's next key, then glides back to the timeline.
  - Layer `opacity` and `transform {x, y, scale, scaleX, rotate}` are paint, outside the structural signature. They glide under `setParam`, a key or a morph instead of re-seeding the layer.
  - `position.dx` / `dy` offset a placement in `min(w, h)` units, so a compound form registers on every aspect.
  - `wrapMorph: true` on a looping sequence honours a last-segment morph at the wrap when the lap is one morph chain.
  - `text: 'dip'` on a morph fades the outgoing words out, then the incoming words in, so the two never overlap.
  
  Fixes found in QA:
  - A cut over a sequence `bed` no longer flashes a black frame. This bug predates the branch: a segment mounting on the shared surface resized it, which wiped the bed. Only the first frame after a cut changes, and only in sequences with a bed.
  - Under `units: 'px'`, `transform` x/y and `position.dx`/`dy` are bounded in px, not ±2.
  - Keys are validated together, not just one at a time. The validator resolves the composed scene at every key's start, end and glide points, so two keys that are each valid can't combine past a flash-safety floor. A live steer is validated the same way, now and at every key still ahead. The new `validateSpecPaths(spec, paths)` export keeps these checks cheap: it validates only the parts of a spec those paths live in.
  - Steers stay correct across sequence morphs, hot swaps and re-sent tracks. A steer the timeline has taken back stays taken back.
  
  Native clients ignore every new field. tvOS shows a timeline's base spec, identity transforms, opacity 1 and a cut or dissolve at the wrap.

## 3.9.1

### Patch Changes

- 58c0414: Validator and steering papercuts found by cold-start agents:
  
  - Size-range errors are unit-aware. `radius`, `length`, rect `width`, layer `size` and orbit `radius` now say "must be a [min,max] range of positive fractions of min(width, height)" under the default viewport units, and "positive px" only when the spec declares `units: "px"`.
  - A [min,max] range on a scalar-only field (ring/streak/stroke `width`, bar `length`/`thickness`/`max`, text `maxWidth`, textBlock `maxWidth`/`fontSize`, links `maxDist`/`width`, gradient `band.height`) now reports "must be a single number > 0, not a [min,max] range" instead of the misleading "must be > 0".
  - `steerablePaths` no longer advertises properties the validator flags as unknown or misplaced (e.g. `background.angle` on a gradient, `blend` inside a sprite), since the renderer ignores them. The new `ignoredPropertyPaths(spec)` export returns those paths without mutating the spec.

## 3.9.0

### Minor Changes

- afbb530: Examples go comprehensive: five specs and the first bundled sequence.
  
  Every feature that had **no example** now has one:
  
  - **`signal-board`** — `layout: { type: 'table' }`: nine bars and nine labels
    as two layers instead of eighteen positioned blocks. `values` are paint, so
    one `setParam` glides the whole readout.
  - **`phase-duet`** — `clock`: three layers (a `pulse.wave` dot field, swelling
    rings, a breathing heart) sharing one clock so they stay in step instead of
    drifting on seeded phases.
  - **`web-work`** — `links.mode: 'random'` + `links.falloff`: a web that crosses
    itself with edges that fade toward the cutoff, plus `stroke.orient` marks
    that turn along their heading.
  - **`shard-fall`** — `rotate` (static per-entity tilt, which `spin: [0, 0]`
    cannot express) over `blend: 'multiply'` shadows on a pale plate.
  - **`murmur`** — `density: 'dense'` doing real work: 620 entities, past the
    500-entity line where `adviseSpec` raises `dense-scene`, so the declaration
    is the thing withholding it.
  - **`three-movements`** — the first sequence example anywhere: a `bed` that
    survives every boundary, a `morph` with `text: 'crossfade'` between
    structural twins, a `fade` between unlike segments, and a sequence-level
    `finish`.
  
  New exports `EXAMPLE_SEQUENCES` and `SequenceExample`. A sequence is a
  different top-level format, so it gets its own catalog rather than widening
  `SCHEMA_EXAMPLES`'s `SaverSpec[]` contract — existing consumers are untouched.
  
  Tests pin the properties the examples teach rather than the prose: every
  example validates with zero warnings and zero (non-informational) advisories,
  the `three-movements` morph pair is structurally identical so the morph is
  real, and `murmur` stays above the threshold its declaration describes.
  
  `three-movements` carries one **deliberate** informational advisory —
  `fade-degrades-on-low-tier` — because a fade is the honest transition between
  segments with nothing structurally in common, and the lowest capability tier
  degrading it to a cut is a fact the piece accepts.

### Patch Changes

- 451308c: Two worked examples for features that had none, plus one units clarification.
  
  - **`sparse-night`** — the `density: 'sparse'` declaration in use: a star-grain
    field under the advisory's coverage threshold, one chain-linked figure, one
    satellite that flares every eighteen seconds. Shows the declaration
    withholding `sparse-scene` while opting into `density-mismatch` honesty.
  - **`typed-cue`** — `textBlock.reveal` in both moods: a typewriter block with a
    caret (`speed` makes it self-type on the scene clock) and a `glyphFade` block
    that arrives as a wave of overlapping alphas. Both declare `opacity` so the
    path is steerable. The one non-text layer (a soft scan band) keeps the scene
    off the `text-heavy` advisory.
  - **FORMAT.md** — `perceiveScene`'s `t` is milliseconds (the MCP `previewScene`
    tool's `t` is seconds and converts). Passing seconds to the library makes a
    self-typing block read as one that never finishes, which wasted a debugging
    pass on the `typed-cue` example.
  
  Determinism baselines for both new examples are pinned in the snapshot suite.

## 3.8.0

### Minor Changes

- 8a989d4: Four additive schema features, all opt-in — a spec that omits them renders exactly as before.
  
  **Field background.** A seeded value-noise sampler as a background type, rendered
  once into a cached low-res raster and stretched, so a full-frame texture costs a
  blit per frame rather than per-pixel work. Perceivable and steerable like any
  other background; `inkOverBed` advises against the bed's own seed.
  
  **Finish.** A grain-and-dither screen over the finished scene — the print-finish
  pass. It presents on its own canvas so it never feeds ghosting's persistence
  buffer, and its paths are steerable, so the grain is paint rather than a fixed
  post-effect. Its grain seed resolves the same way the scene's does, which is what
  keeps `renderFrame(t, seed)` frame-addressable with a finish attached.
  
  **`rotate`.** Static per-entity rotation. `spin: [0, 0]` zeroes the angular
  velocity but does not hold the seeded angle, so there was no way to ask for
  "tilted, not spinning" — `rotate` is that.
  
  **`SequenceInstance.hotSwapSequence`.** Publish a new sequence into a running
  instance without remounting: the swap happens in place and the retained control
  track survives it. Structural edits are refused rather than silently accepted,
  since those genuinely need a remount.
  
  Also ships the `thermal-field` example — six riso bands, warped and drifting,
  wearing the grain-and-dither finish — as the worked demonstration of both new
  background and finish paths.
  
  **metaquarium (patch).** `LogicalClock` now tracks paused state explicitly. A
  sample taken before the first `resume()`, or while paused, advanced the clock
  because `origin === null` cannot distinguish "just resumed" from "still paused" —
  both leave it null. Frozen until resumed now.

## 3.7.0

### Minor Changes

- 02b8f60: Presentation stack: sequence bed, fade between unlike segments, `sync`
  mount/epoch, textBlock anchor/font/opacity, `role: 'read'` advisories,
  morph `text: 'crossfade'`, and the phase-0 pins (`morph-nothing-morphable`).

## 3.6.1

### Patch Changes

- acd6078: FORMAT.md: a measured scale section. `radius`, text/emoji size, `speed` and
  `links.maxDist` each get a ladder of landmarks at 1920×1080 — px figures,
  `perceiveScene` coverage, and how long a given speed takes to cross the frame —
  plus four named recipes (parallax depth, glow stacking, graph web, focal pin).
  Scale intuition was the biggest blind spot for agents authoring against this
  format; every number is measured rather than estimated. Docs only, no
  behaviour change.

## 3.6.0

### Minor Changes

- cb1c4fd: Data layout — the dashboard genre stops needing one layer per number
  (idle-mono registry #49):
  
  - **`layout: { type: 'list', gap? }`** and **`{ type: 'table', columns, gap? }`**
    place a layer's entities in reading order — one column, or `columns`
    row-major — `gap` apart (viewport units of `min(w,h)`, default 0.06), from
    `position` as the block's top-left anchor (now allowed with any `count`
    under these layouts) or centred in `region`. Text and emoji sprites take
    `strings[i]` / `glyphs[i]` in order instead of a seeded pick, and palette
    `colors[i]` likewise, so N labels are one layer. The layouts burn the two
    scatter draws, so toggling one on or off leaves the rest of the layer's
    stream intact.
  - **`bar`** sprite — `{ values, length, thickness, color, max?, direction? }`.
    Entity i draws `length × values[i] / max` toward `direction` (`right`
    default, `left`, `up`, `down`). `values` are paint, read at draw time, so
    `setParam("bars.values", [...])` glides every bar; `max` defaults to the
    largest value. Perception measures each bar at its current value.
  - New advisory warning `list-length-mismatch` when a data layout's `count`
    disagrees with the number of strings / glyphs / values it will read.
  
  New shipped example `relay-board`: a six-row status chart in five layers —
  labels, bars, readouts, a title and a dust field — where the benchmark
  dashboards averaged twenty-five hand-positioned `count: 1` blocks. Existing
  entity streams are byte-identical.
- 01a6e80: `density: 'sparse' | 'normal' | 'dense'` — a declared density intent on the spec, the way `motionIntensity` declares tempo. `sparse` says the emptiness is the point: `adviseSpec` withholds `sparse-scene`, and coverage-gated scorers can read the declaration before scoring a faithful one-mark scene as broken (the holdout house style built on restraint sat at the suite floor for exactly this reason). `dense` withholds `dense-scene`. The declaration is checked against measured coverage and a new `density-mismatch` advisory fires when the scene contradicts it. Additive: specs without `density` render and advise exactly as before.
- 3142a7d: Layer cohesion — the perception channel that answers "does this read as one form, or as a pile of sprites?"
  
  Every other channel measures ink, not edges. A layer whose circles merged into a silhouette and one whose circles stayed legible as circles have the same coverage, the same luminance, the same dominance share and the same braille map, so an agent drawing a *shape* out of sprites could not tell success from failure without publishing and looking at real pixels.
  
  `layerCohesion(spec, opts)` (also `perceiveScene().form`) reports two independent facts per layer:
  
  - **`overlap`** — geometry. The mean fraction of an entity's outline buried inside a same-layer sibling, traced with 24 outline samples against every sibling. `null` for kinds where a merged silhouette is not a meaningful idea (ring, streak, stroke, bar, emoji, text, textBlock) and for single-entity layers.
  - **`seamless` / `seamCause`** — paint. Whether those overlaps vanish or draw a visible internal edge, and which field is responsible: `soft`, `rect.feather`, any `blend`, `alpha` below 1, `pulse`, or a multi-colour palette. Opacity is judged over the whole timeline, not the sampled instant, so a pulsing layer is correctly called out.
  
  `reads` combines them into `mass`, `seamed` or `marks`.
  
  A new `overlap-seams` advisory fires on the trap: a layer packed tightly enough to have been drawn as one shape, whose paint settings defeat it. It is gated to stay off deliberate washes — at least 6 entities, mean base alpha at or above 0.45, and never under `blend: lighter` / `screen`. **No shipped example trips it**, and a test pins that.
  
  Calibration is measured, not guessed: across all 42 fillable layers in `src/examples/`, particle fields top out at 0.154 while a packed silhouette measures 0.79 to 0.85, with nothing in between. `aurora`'s wander curtains are the one shipped layer in the upper band, at 0.892, correctly reported as `seamed` and correctly left un-warned.
  
  FORMAT.md also gains the positive rule this exposes: overlapping sprites merge only at one flat colour, alpha 1, no blend, no pulse and hard edges, with depth coming from layer order instead of alpha.
- 25cf7d8: Shape glyphs — the path-based sprite family nine of the fifteen style
  profiles asked for (idle-mono registry #46):
  
  - **`polygon`** — `{ radius, color, sides? | points?, soft? }`. A regular
    n-gon (3..12 sides, default 6, point up) of the seeded circumradius, or any
    facet from 3..24 unit-coordinate `points` scaled by the radius. `soft`
    feathers the fill from the centre. Rotates with `spin`; `points` are paint,
    so two polygons with the same point count `morph`.
  - **`stroke`** — `{ length, points, color, width?, curve?, taper?, orient? }`.
    A freehand mark: a Catmull-Rom spline (or polyline) through 2..24
    unit-coordinate points, scaled so the unit box spans the seeded `length`,
    stroked with round joins; `taper` thins it to almost nothing at both ends
    (a brush stroke, not a line); `orient` turns it along the heading like
    `streak`.
  - **`rect.feather`** (0..1) — a soft-edged rectangle: that fraction of the
    half-size fades out toward the border, drawn as nested fills whose
    composited alpha ramps linearly (exact under source-over, summed under
    additive blends).
  
  Both new kinds take `colors[]` / `colorWeights` like every shaped sprite,
  and every geometric fact lives in one module (`shapes.ts`) shared by the
  renderer and the perception model: polygons splat as their disc weighted by
  fill ratio, strokes stamp along their sampled path, feathered rects weigh
  their soft band at half. New shipped example `facets`. Existing entity
  streams are byte-identical (no new draws for existing kinds).
- 423b40f: Time structure — three additive, closed-form primitives the style evals kept
  asking for (idle-mono registry #47):
  
  - `layer.emit: { every, life, jitter?, grow? }` — **sparse events**. Each
    entity is dark except for a `life`-ms window every `every` ms at a
    per-entity offset (`jitter` 0 staggers entities evenly, one event at a
    time; 1, the default, seeds the offsets). Inside a window the entity fades
    in over the first quarter and out over the rest, and `grow: [from, to]`
    scales its size across the window — expansion rather than travel, the "one
    ping" primitive a house style could not author before. Flash safety:
    `every` ≥ 1000 ms, `life` ≥ 500 ms, smooth envelope always.
  - `layer.clock: { phase?, rate? }` — **phase-lock**. Replaces the seeded
    per-entity phases of `pulse`, `grow` and `cycle` with one shared phase
    (turns) and a time multiplier, so two layers can breathe in step or at a
    fixed offset. Because a clocked layer moves in unison, its periods must
    satisfy `period / rate ≥ 1000 ms`. A `pulse.wave` keeps its position-derived
    phase on top of the clock's.
  - `motion.ease: { type: 'settle' | 'buoyant', tau }` on `drift`, `rise` and
    `wander` — closed-form velocity easing: `settle` decelerates from speed to
    rest (travelling `speed × tau`), `buoyant` accelerates from rest. With
    `emit`, the eased travel restarts on every event.
  
  All three are pure functions of `t`; `perceiveScene`, `adviseSpec` (whose
  coverage now weighs an emit layer by its duty cycle) and `motionStats` see
  them through the same `alphaAt` / `sizeAt` / `positionAt` the renderer uses.
  Entity streams of existing specs are unchanged, and so are those of a spec
  you add these to: `emit` offsets come from a fixed low-discrepancy sequence
  (not the seeded stream), and `clock` and `ease` draw nothing, so declaring
  any of the three disturbs no other layer. New exports `emitWindow` /
  `emitEnvelope`; new shipped example `pings`. A validator warning
  `emit-overlap` fires when `jitter: 0` cannot keep one event at a time.

## 3.5.0

### Minor Changes

- ec9c568: The sequence clicker. `advance: 'input'` now does what FORMAT.md always said:
  a timed segment holds at the end of its `duration` until a `sequence.segment`
  steer releases it, and the held scene keeps animating rather than freezing.
  `auto` and `either` advance on the timer as before.
  
  The `sequence.segment` steer is now sticky. `applyTrack` used to switch the
  active segment and lose it on the next animation frame, because `renderFrame`
  re-derived the segment from the wall clock alone. The steer now displaces the
  sequence's clock so the target segment starts at its own `localT` 0 and then
  runs on the timer — the next frame resolves to the same segment. A steer to
  segment `n` releases every `advance: 'input'` hold before `n` and leaves the
  rest armed, so steering backwards re-arms the holds in between; in `loop`
  mode an unreleased hold blocks the wrap and a fresh lap re-arms every hold.
  
  `resolveSegment` gains an optional `{ releasedBelow }` argument and reports
  `held: true` on a waiting segment; `segmentStart(seq, index)` is exported.
  Sequences without `advance: 'input'` resolve exactly as before.
- 31f9d13: Spatial text advisories. `adviseSpec` (and so `perceiveScene().advisories`)
  gains the two checks every text-bearing scene was missing: `text-off-screen`
  when a static `text` / `textBlock` box crosses the viewport edge by more than
  1% of that dimension, and `text-overlap` when two static text layers share
  more than 10% of the smaller box (reported once per layer pair). Boxes mirror
  the renderer — `position` semantics, `align` / `baseline`, `maxWidth` as a
  hard cap for `text`, `breakTextBlock` line-breaking for `textBlock` — using
  the character-class width table the line-breaker already uses, so an author
  without eyes now hears about the most common layout bug it makes. Moving text
  is not judged. All shipped examples still produce zero advisories.
- c2d6757: `glyphFade`, the fourth `textBlock.reveal` mode — the caption look, where each glyph fades up over a staggered alpha ramp instead of appearing whole. Additive: a spec without `reveal` renders exactly as before, and the three existing modes are untouched.
  
  `mode: 'glyphFade'` gains one companion field, `fade` (each glyph's fade window as a fraction of `progress`, 0 exclusive to 1, default 0.15 — small reads as a soft typewriter, large as a wave of overlapping fades). The alpha law: glyph `g` of `total` starts at `(g/total)·(1−fade)` and ramps linearly to opaque over a `fade`-wide window, so `progress` 0 paints nothing and 1 paints everything, and the whole animation stays one steerable numeric glide rather than a burst of per-keystroke cues.
  
  The mode holds the format's load-bearing invariant — layout is computed from the full text, always, and reveal only masks paint. Per-glyph x-positions come from `measureText` prefix advances (the trick the caret already established: paint-only, never an input to layout), so a glyph's position depends only on its fixed prefix and cannot shift as its alpha ramps; a mocked-ctx test pins the same glyph to the same x at two different progress values, and a playground pixel e2e asserts ink grows monotonically with progress on a real canvas.
  
  `perceive` reports `revealed` as the **mean glyph alpha** rather than the frontier fraction — partial-alpha ink is not the same quantity as a hard frontier — and luminance/coverage scale with it, so a non-vision agent steering the mode still sees what it painted. `validate` accepts the new mode and bounds `fade`. Native clients (iOS/tvOS) route unknown modes into the typewriter arm, so a `glyphFade` spec degrades to typewriter on t3 and baked full text on t2; this is documented in FORMAT.md.
  
  Note for the release cutter: this code has been on `main` since 2026-08-22 (PR #94) with no changeset, so npm has been a release behind the source. This changeset is the version bump it never got.

### Patch Changes

- 5b194c6: FORMAT.md: the `trail` row now states that `length` is **milliseconds** (max
  5000) and `fade` is a **number 0..1** — not a boolean. `links.falloff` two rows
  down *is* a boolean, so `{"length": 1600, "fade": true}` was the natural guess
  and the validator's `must be 0..1` was the only place that said otherwise
  (mcp_feedback F16, and F9 for the millisecond half). Documentation only — the
  JSON Schema and the runtime validator already carried the type.
- a729243: glyphFade draws the fully-opaque leading run as a single fillText: long
  reveal blocks stop paying an O(n²) per-frame prefix re-measure, and a fully
  revealed block now forms ligatures and pair kerning identically to the same
  block without `reveal`. Only the still-fading tail draws glyph-by-glyph, at
  the same prefix advances as before. (#97)
- Updated dependencies [f43fb23]
  - @idle-screens/core@0.4.7

## 3.4.5

### Patch Changes

- bc403ec: core `peerDependency` is now `workspace:^` so publishes emit a caret range instead of an exact pin. Mixed-version installs of sibling savers previously failed `npm ci` with ERESOLVE. (`saver-metaquarium` ships the same change in the gateway-resilience changeset.)

## 3.4.4

### Patch Changes

- 1204859: Sequence resize now persists into the child mount context. `SequenceInstance` creates its per-segment `SpecInstance` children lazily (first rAF tick, segment cuts, morph finalization), and `resize()` only forwarded to children that already existed — the new dimensions were forgotten for every child created afterwards. A viewer that mounted in a hidden or unpainted tab (0×0 viewport) stayed a 1×1 canvas forever, and any segment cut after a resize snapped the shared canvas back to the stale mount-time size.
- Updated dependencies [1204859]
  - @idle-screens/core@0.4.5

## 3.4.3

### Patch Changes

- b12c902: Grid layers are exempt from viewport count scaling. Scaling a grid's count
  doesn't thin it like a scatter field — it truncates the lattice row-major, so
  on sub-reference viewports an 18-column single-row grid rendered only 12 cells
  and stopped at two-thirds width while the analytic perception path showed it
  full-width. Grids now always build their authored count in both directions
  (no truncated rows on small viewports, no phantom cells on large ones).

## 3.4.2

### Patch Changes

- 8d8973b: Auto-default `sprite.color` from `colors[0]` when missing (F3)

  Before validation, if a sprite declares `colors[]` but omits `color`, default
  `color` to `colors[0]`. Applies in both `validateSpec()` and per-segment scene
  normalization in `validateSequence()`.

## 3.4.1

### Patch Changes

- Updated dependencies [374814d]
  - @idle-screens/core@0.4.4

## 3.4.0

### Minor Changes

- fdefb61: Add `textBlock.reveal` — animated typing/deleting via one steerable paint param

  Optional `reveal` on textBlock sprites: `{ progress, mode: "typewriter", speed, caret }`.
  Layout always runs on the full text; reveal only masks which glyphs are painted, so
  alignment stays stable as text types. Steer `reveal.progress` (and optionally `speed`)
  live via setParam — agents can glide to 0, swap `text` while invisible, then reveal again.

  ***

### Patch Changes

- d9c0d3b: Fix idle-sequence black canvas — SequenceInstance now self-drives via rAF

  Sequences mounted but never painted in live viewers: SpecInstance runs its own
  requestAnimationFrame loop, SequenceInstance did not. Add the same
  start/stop/loop clock, keep child SpecInstances parent-driven (never forward
  pause=false to children — that double-scheduled rAF), and prefer seq.seed for
  the outer clock seed.

## 3.3.0

### Minor Changes

- 55a51d8: Add morph segue transition and adviseSequence

  Morph segue: sequence boundaries where adjacent segments share a structural
  signature now support smooth paint glides (colors, backgrounds) instead of
  hard cuts. Chained morphs use chain-root seeding for continuous entity
  placement. Falls back to cut when structures differ.

  adviseSequence: cross-segment advisory for validated sequences — boundary
  luminance jump detection, morph structural mismatch warnings, and
  per-segment adviseSpec propagation.

## 3.2.0

### Minor Changes

- f4aecf9: Add `idle-sequence` envelope format — multi-segment timelines over SaverSpecs

  New top-level format for composing multiple SaverSpecs into a sequenced
  timeline. Each segment carries an unmodified SaverSpec, a duration, and an
  advance mode (`auto`, `input`, or `either`). Global time `T` maps to
  `(segmentIndex, localT)` via prefix sums; the final segment may omit duration
  to hold indefinitely. `loop: true` wraps the timeline.

  `compileSequence()` returns an ordinary `SaverPlugin` — the viewer needs zero
  changes. The instance lazily mounts child SpecInstances and delegates
  `renderFrame(T, seed)` to the resolved child. Segment switching via
  `applyTrack` uses the `sequence.segment` path, so existing `setParam`
  machinery becomes the clicker with no new server verbs.

  Transitions are `cut`-only in v1 (`fade` rejected at validation). Flash safety
  is preserved: the minimum segment duration (1000 ms) prevents strobing cuts.
  The `advance` field is validated but not wired to runtime behavior — timer and
  input drivers are planned for a follow-up.

- f4aecf9: Add `textBlock` sprite kind — deterministic multi-line text blocks

  New sprite variant for multi-line text that wraps within a `maxWidth` boundary.
  All dimensions (fontSize, maxWidth) are viewport fractions of `min(w,h)` so
  blocks scale with the display. `units: 'px'` specs with textBlock sprites are
  now rejected at validation time (textBlock is viewport-fraction only).

  Line breaks are computed from a fixed character-class metrics table (narrow,
  normal, wide buckets) so wrapping is identical across platforms — no
  `measureText` in the layout path. Supports `align` (left/center/right) and
  `lineHeight`. Perception (`textSprites`, `luminanceGrid`, `dominanceRanking`)
  reports textBlock layers analytically.

## 3.1.1

### Patch Changes

- Updated dependencies [f0831ef]
  - @idle-screens/core@0.4.3

## 3.1.0

### Minor Changes

- bae7b6b: New `low-contrast-layer` advisory: catches a layer painted too close to its own
  background to be seen. `invisible-layer` only measures radius × alpha, so a
  full-size, fully-opaque layer in a background-matched colour previously passed
  every check in `adviseSpec` — nothing in the perception surface read colour
  against the plate behind it.

  The measure is a **colour distance, not a luminance one**, and that distinction
  is load-bearing: equal-luminance/contrasting-hue is a real technique, not a
  mistake. A pointillist field of golden `#e8c060` dots over a pale grey-blue
  ground differs by only 0.013 in luma and is perfectly visible — a luma-based
  test flags exactly the screens it should leave alone. Additive layers
  (`lighter`/`screen`) are judged instead by the light they add, since a
  background-matched colour still brightens the plate under those blends.

  Alpha and radius are deliberately excluded so that deliberately faint
  atmospheric layers — a pattern the format guidance recommends — are not
  flagged; that axis belongs to `invisible-layer`.

  Also extracts the shared luma/colour helpers into `luma.ts`, since `perceive`
  already imports `advise` and the dependency can only run one way.

- bae7b6b: Persistence-aware perception: `luminanceGrid` (and everything built on it —
  braille/density maps, coverage, meanLuminance, centroid, transects,
  `diffScenes`, `perceiveScene`) now models `ghosting` and `trail` analytically
  instead of ignoring them. Ghosting splats decayed past frames (ink from m
  frames ago at weight g^m, mirroring the renderer's bounded warm-up replay);
  trails mirror `drawTrail`'s past-position sampling with decaying alpha and
  shrinking radius. A spec at `ghosting: 0.9` no longer perceives identically to
  `ghosting: 0` — the smear agents are told to reach for is finally measurable
  without a renderer. `dominanceRanking` counts the same persistence ink as
  swept ribbons, so a comet layer is ranked by its comet rather than its head.
  Specs without persistence produce byte-identical grids to before.

### Patch Changes

- Updated dependencies [bae7b6b]
  - @idle-screens/core@0.4.2

## 3.0.1

### Patch Changes

- 3a10f2c: Fix a denial of service in font-size parsing (CodeQL `js/polynomial-redos`).

  `compileSaver` matched the size token in a CSS font shorthand with
  `(\d*\.?\d+)px`. Two quantifiers can split the same digit run many ways, so a
  run that never reaches `px` made the engine retry every split at every start
  position. `sprite.font` is authored input, which makes this reachable by
  anyone who can publish a spec:

  | `font` value   | before  | after |
  | -------------- | ------- | ----- |
  | 1 000 digits   | 600 ms  | <1 ms |
  | 5 000 digits   | 62 s    | <1 ms |
  | 200 000 digits | (hours) | 4 ms  |

  The digit runs are now bounded, making the work per start position constant.
  No behaviour change for real font shorthands — `16px`, `16.5px`, `.5px`,
  `bold 26px monospace` and `12px/1.4 system-ui` all parse exactly as before.

- Updated dependencies [3a10f2c]
  - @idle-screens/core@0.4.1

## 3.0.0

### Minor Changes

- 072780b: Add Nostalghia's Candle schema example — Tarkovsky-inspired single-flame devotion scene.
- 072780b: **savers-classic — Messages consolidated and modernized.** The two hard-coded
  CSS keyframe ports ("Out to Lunch" and "Macintosh") are now two `mode`s of ONE
  canvas saver. `messages2` is removed (its behaviour lives on as
  `mode: 'drift'`). The new saver is closed-form in `t` (the timeline scrubs
  it), worker-ready, typeset on a modern system stack instead of 1992 Times New
  Roman, and carries 7 typed params (`phrase`, `mode`, `speed`, `textScale`,
  `ink`, `glow`, `trail`) plus a demo track. Classic 19 → 18 savers.

  **core — `SaverManifest.attribution`.** Savers derived from licensed or
  third-party work now declare their lineage in the manifest itself
  (`source`, `license`, `url`), so every surface that showcases a saver can
  show its license. All ten After Dark-descended savers and Mystify carry it;
  the playground shows Source/License rows in Properties and a line in the
  fullscreen preview. CREDITS.md remains the full ledger.

  **schema — Control Center rebuilt as a real ops wall.** The example is now
  VIREO-9, Trans-Lunar Relay Operations: framed zones, three dish arrays with
  live signal bars, a cislunar orbital plot with a five-craft fleet on orbit
  motion (trails + hairline chain links as the relay web), telemetry with a
  hero signal readout, an event log, an alert chip, a relay-load meter and a
  pass schedule — booted in stages, composed deliberately against the 36-layer
  ceiling. (Entity-stream snapshot regenerated: the spec change is the point.)

- 072780b: Scale absolute `px` font sizes with the viewport in normalized specs.

  A spec using the default `units: 'viewport'` expresses every dimension as a
  fraction of `min(w, h)`, but a `sprite.font` carrying an explicit px size was
  used verbatim — so `bold 26px monospace` rendered at 26px whether the canvas was
  1920 or 320 wide. In a small viewport the text stayed full size and overlapped
  itself, which is what made `DASHBOARD_SPEC` unreadable as a thumbnail.

  Explicit px sizes in such specs are now scaled by
  `min(w, h) / referenceViewport`, matching how the rest of the spec adapts.
  Measured on `DASHBOARD_SPEC`, thumbnail-vs-fullsize ink coverage moved from
  6.5× to 0.93× (1.0 = proportional).

  Specs that opt into `units: 'px'` are asking for absolute sizes and are
  unaffected. No bundled example uses `units: 'px'`, so nothing in the shipped
  catalogue changes except the dashboard rendering correctly at small sizes.

### Patch Changes

- Updated dependencies [072780b]
- Updated dependencies [072780b]
  - @idle-screens/core@0.4.0

## 2.4.0

### Minor Changes

- 9dcfba7: Perception overhaul for non-vision authoring + spin ranges

  - **Additive-glow calibration**: `luminanceGrid`/`perceiveScene` coverage now models the halo of soft circles drawn with `blend: lighter`/`screen` (previously hard-edged, which badly under-reported glow-heavy scenes), so coverage tracks the live canvas far more closely. The spread constant is a first pass pending live calibration.
  - **Geometry-aware dominance**: thin-but-bright structures (rings, streaks, link lines) get a line-salience boost in `dominanceRanking`, so they register instead of vanishing behind filled discs.
  - **Higher-resolution density map**: new `renderDensityMap(grid)` — one ASCII density char per cell, 1:1 with the grid. Pair with a larger `cols`/`rows` (e.g. `{cols: 120, rows: 48}`) for a sharper read than braille; also exposed as `perceiveScene().density`.
  - **Text listing**: new `textSprites(spec)` / `perceiveScene().text` reports the literal strings and rendered sizes of text layers — glyphs are invisible in the luminance maps.
  - **`spin` accepts `[min, max]`**: per-entity seeded rotation speed (confetti, tumbling debris, foliage), parallel to `speed`/`alpha`. Existing scalar specs produce byte-identical entity streams (the range form draws one extra seeded value only when present).

## 2.3.0

### Minor Changes

- 3a4a5bd: v1-ceiling spec surface, perception module, and bug fixes

  **@idle-screens/schema (minor):**

  - **New sprite kinds**: `ring`, `streak`, `rect` with stroke width, gradient tails, and aspect ratios.
  - **New motion types**: `orbit`, `wander`, `warp`, `path` — orbiting parents, Brownian wander, depth-mapped warp stars, waypoint paths.
  - **Ghosting**: frame-persistence smear (`ghosting: 0..0.95`) with deterministic warm-up replay on seeks.
  - **Trails**: afterglow behind moving entities, sampled from past positions with wrap-seam break.
  - **Background drift**: slow sinusoidal gradient oscillation.
  - **Layer lifecycle**: `life: { enter, exit, fade }` for staggered layer fade-in/out.
  - **Links**: inter-entity connections with `nearest`, `chain`, `random` wiring modes.
  - **Pulse wave**: position-derived phase offsets for organic breathing.
  - **Grid layout**: regular grid spawning instead of random scatter.
  - **colorWeights**: weighted random color selection.
  - **Perception module**: `perceiveScene()` — renderer-free analytical scene analysis (luminance grid, braille map, dominance ranking, motion stats) for non-vision LLM agents.
  - **5 new example specs**: aurora, matrix-rain, polygons, night-procession, warp-tunnel.
  - **Bug fixes**: CSS font shorthand ordering, negative speed validation, perceive ring/rect area, cross-platform determinism snapshots.

  **@idle-screens/capabilities (patch):**

  - Test typecheck fix (canvas element casting).

  **@idle-screens/savers-classic (patch):**

  - Test typecheck fix (explicit `this` parameter).

## 2.2.0

### Minor Changes

- 3a4a5bd: Trails, background drift, and authoring improvements

  - **Trails** (`trail: { length, fade? }` on layers): afterglow behind moving entities, sampled analytically from past positions with wrap-seam break. Zero impact on RNG streams.
  - **Background drift** (`drift: { period, amount? }` on gradient backgrounds): slow sinusoidal oscillation of gradient stop positions with per-stop phase offsets.
  - **Comets example**: new spec showcasing trails + drift with 3 layers (stars, comets, fireflies).
  - **Density scaling**: `describeScene` and `adviseSpec` improvements for coverage-based advisories.
  - **Steer export**: `steerablePaths()` now exported for MCP/server consumption.
  - **Validation warnings**: `validateSpec` now returns non-blocking `warnings[]` for unknown properties, misplaced properties (e.g. `blend` inside sprite → "move it up one level"), common renames (`id` → `key`), and near-zero speeds. Helps MCP/server surface actionable feedback to LLM authors.
  - **Security**: esbuild override to 0.28.1, top-level permissions on release workflow.

## 2.1.0

### Minor Changes

- cf2591b: SaverSpec format upgrades: multi-color circles (colors[]), glyph/text cycling (cycle.period), inter-entity links (links with k-nearest toroidal neighbors), viewport-relative units, sparse-scene advisory, constellation example saver, and toroidal link drawing fix.

## 2.0.0

### Minor Changes

- 7c68846: Worker/OffscreenCanvas rendering for canvas savers (`workerReady`, generation-token mount races fixed); new savers (pipes, bsod, flurry, fluid, reaction-diffusion, mystify) with WebGPU dual-path where applicable and WKWebView GPU skip; schema v2 primitives (alpha, blend, region, pulse, soft) plus published SaverSpec JSON Schema + FORMAT.md; live steering via `applyTrack` on compiled specs (`steer` helpers exported); host-owned fallback slot on `<idle-screen>` (`slot="fallback"` when mount fails); `previewAt` hook for timeline-driven previews; security: prototype-pollution guard in `resolveSpecPath`, `validateSpec` gate on track deltas, worker mount clears fallback class

### Patch Changes

- Updated dependencies [7c68846]
  - @idle-screens/core@0.3.0

## 1.0.0

### Minor Changes

- 9fa2a68: Add Worker/OffscreenCanvas rendering, new savers (pipes, bsod, flurry, fluid, reaction-diffusion), and schema extensions (static motion, positioning, text alignment, dashboard support)

### Patch Changes

- Updated dependencies [9fa2a68]
  - @idle-screens/core@0.2.0
