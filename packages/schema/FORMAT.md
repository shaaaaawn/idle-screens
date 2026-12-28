# SaverSpec — Format Specification (version 1)

The declarative, agent-authorable screensaver format compiled by
`@idle-screens/schema`. A spec describes a saver as **data** — a background plus
layers of moving sprites — which `compileSaver()` turns into a seeded,
deterministic `SaverPlugin` with bounded motion and work (see Safety
invariants for what is guaranteed, and what is checked at publish). There is no code in a spec: no
scripting, no network access, no DOM access.

- **Machine-readable schema:** [`saver-spec.schema.json`](./saver-spec.schema.json)
  (JSON Schema draft-07), covering SaverSpec scenes and `idle-sequence`
  envelopes (`oneOf`, discriminated by `format: "idle-sequence"`). Importable as
  `@idle-screens/schema/saver-spec.schema.json`.
- **Runtime validator:** `validateSpec(spec)` / `assertValidSpec(spec)` — used by
  `compileSaver()`, which refuses to run an invalid spec.

## Versioning

The **format version** (`schemaVersion`, currently `1`) is independent of the
npm package version. The package may ship breaking API changes without bumping
the format; the format only bumps when existing specs would parse or render
differently. New *optional* fields may be added within a format version —
older runtimes ignore unknown fields (see Validation semantics).

Additions to version 1 so far, all optional and backward compatible:
`alpha`, `blend`, `pulse`, `region` (layer appearance/placement);
`static` motion, `position`, `key` (dashboard/HUD support);
`align`, `baseline`, `maxWidth` (text sprites);
`spin`, `grow`, `cycle`, `orbit`, `links`, `units`, `referenceViewport`;
`trail`, `background.drift` (2026-07-19);
`ghosting`, `wander` / `warp` / `path` motions, `ring` / `streak` / `rect`
sprites, `colorWeights`, `pulse.wave`, `layout` (grid), `life`,
`links.mode/falloff/closed`, `blend: screen|multiply`, orbit layer-parents
(2026-07-21 — "the v1 ceiling");
`textBlock` sprite — deterministic multi-line text with viewport-unit sizing;
`textBlock.reveal` — animated typing/deleting via one steerable paint param;
`emit` (sparse events), `clock` (phase-lock), `motion.ease` (settle / buoyant)
(2026-09-05 — time structure); `polygon` / `stroke` sprites and `rect.feather`
(2026-09-05 — shape glyphs); `layout: list | table` and the `bar` sprite
(2026-09-05 — data layout); `textBlock.anchor` / `font` / `opacity`, the
`maxWidth` cap lifted to 2.0, `sync` and `bed` on the sequence envelope,
the `fade` transition, `role` on text sprites, and `text: 'crossfade'` on
`morph` (2026-09-08 — ambient presentations); `background: { type: 'field' }`
(seeded, warped noise quantised into bands), the static per-entity
`rotate`, and the print `finish` (grain + dither screen, spec- and
sequence-level) (2026-09-10 — the print look); `timeline` (keyframes on the
scene's own clock), paint-level layer `opacity` and `transform`,
`position.dx` / `dy`, `wrapMorph` on the sequence envelope and
`text: 'dip'` on `morph` (2026-09-25 — timed scenes); layer `groups` and
`transform.origin` (2026-09-26 — groups and origin); path drawings on
`polygon` — `path`, `fillRule`, `fill`, `gradient`, `stroke`, `parts`,
`span`, `origin` (2026-10-17 — vector drawings); `draw` on `stroke` sprites
and path strokes, the `in` / `out` / `spring` glide eases (timeline keys and
live steers), `rock`, `life.stagger`, `reveal.rise`, `textBlock.number`, the
`wipe` transition, `scenePeriod` and the `loop-seam` advisory
(2026-10-25 — motion vocabulary); path paint on `points` polygons,
`textBlock.number.minDigits`, `stroke.draw.mode` and `transform.scaleY`
(2026-10-27 — small format adds); `phase` and `loop` (`once` / `hold`) on
`path` motion (2026-11-06 — choreographed paths); layer `info` (2026-12-28 — pointable
marks).

## Safety invariants

Three kinds of promise, kept apart so that none is claimed for more than it
covers: what the format guarantees by construction, what is checked when a
scene is published, and what nothing checks.

**By construction.** The validator rejects any spec that breaks these, and
`compileSaver()` refuses an invalid spec:

1. **No flash primitive.** The background is static (drift is floored at 10 s
   — for a gradient's stop positions and for a `field`'s domain travel alike,
   the only way either changes over time) and entities are bounded sprites,
   so no single field switches the whole frame from one frame to the next.
   This is about primitives, not pictures: several timeline keys together,
   or a regular pattern in motion, can still flicker, which is what the
   publish checks below are for.
2. **Pulse/grow/cycle are bounded.** Breathing amplitude is capped and periods
   floored at 500 ms (2 Hz — under the WCAG 3 Hz flash threshold). Every entity
   gets its own seeded phase — and with `pulse.wave`, a position-derived phase —
   so a layer will generally not pulse in unison (edge case: if spawn positions
   alias the wavelength, phases may coincide). `ghosting` only *smooths* luminance
   changes (it composites frames over a faded copy of the last), never sharpens
   them. `clock` deliberately removes the per-entity phase, so the validator
   floors a clocked layer's periods at 1000 ms (1 Hz) instead — a layer in
   unison breathes, it never flashes. `emit` events are floored at one per
   second per entity and always ride a smooth envelope, never a cut. Distinct
   timeline key times on one path sit ≥ 200 ms apart (see Timeline).
3. **Motion is bounded.** Speeds are capped (4000 px/sec; warp at 1.5
   depth-units/sec; orbit at 180 deg/sec; path laps at ≥ 2 s).
4. **Work is bounded.** ≤ 36 layers, ≤ 400 entities per layer, ≤ 800 total,
   links layers ≤ 200 entities, trails ≤ 24 samples.
5. **Determinism.** All randomness comes from a seeded PRNG. Same spec + same
   seed ⇒ identical entity streams and identical frames at any time `t`
   (compiled savers expose `renderFrame(t, seed)`). With `ghosting`, seeks
   replay a bounded fixed-step warm-up so even the accumulated smear is
   reproducible.

**Checked at publish.** Properties of the whole picture that no per-field
rule can promise. Each is an exported, deterministic check that a host
runs before it accepts a scene, and refuses on; none is part of
`validateSpec` or `compileSaver`, which run on every screen. A spec drawn
without them carries none of these guarantees.

6. **Timeline flashes** (`timelineFlashReport`, WCAG 2.3.1): timeline keys,
   on paint or on geometry (a scale, a radius, a position), that combine into
   more than 3 flashes a second over a quarter of the screen. See Timeline for the method and its sample budget.
7. **Spatial patterns** (`patternHazardReport`, ITU-R BT.1702-3 Annex 1):
   more than five light-dark pairs of regular stripes (parallel, radial,
   curved, or rows of repeated elements such as dots) whose light and dark
   differ by a flash-level 0.1 relative luminance with the darker side under
   0.8, covering more than **40 %** of the frame while still, or more than
   **25 %** while it spins, rocks, orbits, bounces, wanders, follows a path,
   pulses, grows, emits, cycles or is keyed by the timeline. A pattern that
   only flows one way (`drift` without `bob` or `bidirectional`, `rise`
   without `sway`, `warp`) is judged as still, and is refused when the
   stripes crossing a point make more than 3 light-dark cycles a second
   (speed ÷ pitch) over 25 % of the frame. The scene is drawn by the
   analytic perception raster at 216 cells on the short side and sampled at
   t = 5 s and up to five points where timeline keys settle. Each sample
   draws the whole scene once, or up to three times when it moves (the
   flicker estimate compares nearby frames), so the check costs (distinct
   settle times) × (1–3 rasters) × (the drawing's weight: entities, parts,
   points, gradients), however few the keys; a host that cannot finish it
   within its budget refuses the scene as unverified. Sharing settle times across keys, or moving a repeating
   motion to native motion (`rock`, `pulse`, `bob`), cuts the cost.

**Not checked.** Nothing measures these; an author has to:

- Fast motion of large shapes other than regular stripes. Speeds are capped,
  but a layer's own `motion` is not analysed for flashes, and the timeline
  check counts what keys change, not everything a shape crosses on the way.
- Stripes finer than about 8 px at 1080p (1/135 of the short side), which
  the pattern raster averages to grey, and stripes coarser than 0.15 of the
  short side, which it does not count as a pattern. Text (`text`,
  `textBlock`) is left out of the pattern check: its glyphs are not drawn.
- A pattern that appears only between the sampled times, or only on a
  viewport other than the one checked (1920×1080 unless the host passes
  another), and a pattern formed only where a sequence's bed and segment
  overlap when each is checked on its own.
- Saturated-red flashes, beyond the validator's approximate red check.

## Pointable marks (`info`)

A layer may say what its entities stand for, so a host can show it when a
person points at one — a dashboard, a heads-up display.

```jsonc
{ "key": "review", "count": 2, "sprite": { ... }, "motion": { "type": "orbit", ... },
  "info": [
    { "title": "factory#81", "detail": "Tribune is reviewing it", "href": "/status/prs/shaaaaawn/factory/81" },
    { "title": "infra#66", "detail": "Ready to merge" }
  ] }
```

`info` is one object for every entity, or an array in entity order (an entity
past its end has none). `title` is 1..120 characters, `detail` up to 400,
`href` is `https://…` or a root-relative `/path`, up to 2000 characters, and
`tags` is up to 32 strings of 1..80 characters; anything else is refused.
`tags` are what `instance.focus(tag)` traces — see **Wiring diagrams** below.
It draws nothing and is not part of the structural signature, so new data
glides in without re-seeding the layer.

A compiled scene answers where those marks are in the last painted frame:
`hasHotspots(instance)`, then `instance.hotspots()` for all of them or
`instance.hitTest(x, y, slop)` for the topmost one whose box, widened by
`slop` px (default 6), holds a point (CSS px of the mount). The box is
axis-aligned and, except for path drawings and streaks, ignores an entity's own rotation; text widths are estimated. The runtime never follows `href`: that is the host's
choice. Sequences do not offer this yet, and native clients ignore `info`.

## Validation semantics

Two validators exist with deliberately different strictness:

| | unknown fields | everything else |
|---|---|---|
| `saver-spec.schema.json` | **rejected** (catches authoring typos) | identical |
| `validateSpec()` (runtime) | **ignored** (forward compatibility) | identical |

Author against the JSON Schema; ship through the runtime validator.

Two slips have one unambiguous reading, so `validateSpec()` repairs them in
place instead of ignoring them: a sprite with `colors` but no `color`
gets `color: colors[0]`, and a `size` written inside an emoji or text `sprite`
moves up to the layer (with a `misplaced-property` warning; if the layer
already has a `size`, the layer's value wins and the sprite's is ignored).
The JSON Schema still rejects `sprite.size`.

An unknown field that is another motion tool's vocabulary gets a pointer in
its `unknown-property` warning: `delay` on a layer names `life.enter`,
`duration` on a timeline key names `dur`, `fps` or `bpm` at the top level
says a scene is a pure function of time in ms. The code and path are the
same as any unknown field's; only the message says what to write instead.
Otherwise the message names where an exact name does belong (`sway` on a
drift: "belongs to motion type 'rise'"; `speed` on a layer: "belongs inside
`motion`"), or the one known field a typo is nearest (`raduis`: "did you mean
'radius'?"). Enum errors (`blend: 'lightr'`) and timeline keys on a path that
does not resolve suggest the same way. Two equally close names suggest
neither.

Rules the JSON Schema cannot fully express (the runtime enforces them):
total entities across all layers ≤ 800; every `[min, max]` range must satisfy
`min ≤ max`; `colorWeights` length must match `colors`; `emit.life ≤
emit.every`; a `clock`ed layer's `pulse`/`grow`/`cycle` period must satisfy
`period / rate ≥ 1000`; a `polygon` takes `sides` or `points`, not both (the
JSON Schema enforces this one too); orbit layer-parents
must exist, have `count: 1`, and not themselves orbit a layer.

## Structure

```jsonc
{
  "schemaVersion": 1,
  "id": "snowfall",              // unique kebab-case id
  "label": "Snowfall",
  "seed": 42,                    // optional; falls back to the host's seed
  "motionIntensity": "calm",     // optional: calm | moderate | energetic
  "density": "normal",           // optional: sparse | normal | dense — declared intent, see below
  "units": "viewport",           // optional: viewport (default) | px
  "referenceViewport": 1080,     // optional; design resolution for density scaling
  "ghosting": 0.9,               // optional 0..0.95; frame-persistence smear
  "finish": { "grain": 0.5, "dither": 0.3 },  // optional; print screen over the finished frame
  "background": { ... },         // optional; defaults to black
  "layers": [ { ... }, ... ],    // 1..36, rendered back-to-front
  "timeline": { ... },           // optional; authored keyframes — see **Timeline**
  "groups": { "moon": { ... } }  // optional; named paint groups — see **Groups**
}
```

With `units: "viewport"` (the default) every dimensional value — sizes, radii,
speeds, distances, wavelengths, stroke widths — is a fraction of
`min(width, height)`, so specs scale to any display. One exception: a path
drawing's `stroke.width` (on the sprite or on one of its `parts`) is in the
drawing's own unit box (a fraction of the sprite's `radius`, at most 0.5),
not of `min(width, height)` — see `stroke` under the path sprite. Text sprites with an
explicit `px` size in their `font` string (e.g. `"bold 14px monospace"`) are no
exception: the compiler rescales that number by
`min(width, height) / referenceViewport` so the text holds its apparent size,
and only `units: "px"` specs get it verbatim. See **Scale** below.

`ghosting` paints each frame over a faded copy of the previous one instead of
clearing: moving entities leave decaying after-images (Mystify smears, Matrix
trails, long-exposure light). 0.85–0.95 is the useful range; 0 (default) is off.
Only the background is faded in: every layer still paints in full each frame on
top, so wherever an opaque sprite (alpha 1) sits it repaints over the smear —
a static opaque sprite looks the same with ghosting as without, and only
motion leaves a trail. A static translucent sprite of alpha *a* over
bare ground builds up to an effective alpha of *a* / (1 − *g*(1 − *a*)) at
`ghosting` *g* — 0.5 at *g* = 0.9 reads as 0.91 — so a soft glow brightens
under ghosting rather than smearing. That figure is the 60 fps steady state,
the rate seeks and the warm-up replay paint at; a live display fades by
*g*^(Δt / 16.7 ms) per frame, so at 120 Hz the build-up is a little stronger.

`density` declares what the emptiness or the crowding means. `sparse` says
the scene is *meant* to be almost empty — one faint mark on a dark ground,
long silences — so `adviseSpec` withholds `sparse-scene` and a scorer that
gates on coverage should read the declaration before calling a faithful
scene broken. `dense` withholds `dense-scene` the same way. The declaration
is checked, not trusted: a `sparse` scene whose alpha-weighted coverage
exceeds 2 %, or a `dense` one that would have tripped `sparse-scene`, gets a
`density-mismatch` advisory instead. Omitted means `normal`. Like
`motionIntensity`, it is a hint — it changes no pixel.

### `background`

- `{ "type": "solid", "color": "#06060c" }`
- `{ "type": "gradient", "stops": [{ "at": 0, "color": "#06121e" }, { "at": 1, "color": "#0d2436" }], "band": { "color": "#3a2d18", "height": 0.08 }, "drift": { "period": 30000, "amount": 0.12 } }`
  — vertical gradient (`at` 0 = top → 1 = bottom); optional solid `band` at the
  bottom (e.g. an aquarium seafloor); optional `drift` slowly oscillates the
  stop positions (period ≥ 10 s) so the background breathes. All colours are
  hex (`#rgb` / `#rrggbb`).
- `{ "type": "field", "scale": 2.2, "octaves": 3, "warp": 0.4, "quantize": 6, "bands": ["#1b1a3a", "#0078bf", "#00a99d", "#ffe800", "#ff6c2f", "#ff48b0"], "drift": { "period": 40000, "amount": 0.3 } }`
  — a **scalar field**: seeded value noise, optionally domain-warped, read
  through a colour ramp. Thermal maps, contour terrain, sonar landmasses,
  riso washes; the ground under ten of the playgrnd looks. Knobs:

  | Knob | Range | Default | Meaning |
  |---|---|---|---|
  | `scale` | 0.5..8 | — | noise features across the **short side** of the viewport (so a 16:9 frame shows more of the same field than a square one) |
  | `octaves` | int 1..4 | 2 | layers of detail; each halves in amplitude and doubles in frequency |
  | `warp` | 0..1 | 0 | domain warp: 0 round blobs, 1 the folded, smeared contours of a weather chart |
  | `quantize` | 0 or int 2..8 | `bands.length` | posterise into that many levels, one read off the `bands` ramp per level — hard-edged contours (Terrain, Sonar), stepped at the field raster's resolution (see **Raster and cache**). `bands.length` is exactly one band per level; more levels step through the ramp. `0` interpolates the ramp smoothly (Aura, Mist) |
  | `bands` | 2..8 hex | — | the ramp, low end of the field to high |
  | `drift` | `{ period ≥ 10000, amount 0..1 }` | none | the field's slow **animate**: the sample domain travels a circle of radius `amount` feature units once per `period` ms, so the contours crawl and the field loops exactly. `amount` defaults to 0.3 |
  | `seed` | number | the spec seed | the field's own seed — change it to get a different field without re-seating an entity |

  **Analytic guarantee.** The field is a pure function of `(x, y, t, seed)`
  with its own hash — it never draws from the entity RNG, so adding, steering
  or reseeding a field leaves every entity exactly where it was, and
  `luminanceGrid` samples the same function the renderer paints (per cell,
  at the same bucketed time), so perception and paint agree by construction.
  A field's own contours are *ground*, not ink: the grid's `coverage`,
  centroid and profiles deviate from the field's per-cell value
  (`backgroundCells`), so a bright field scores no coverage and the
  `sparse-scene` / `low-contrast-layer` advisories judge entities against the
  field's mean band exactly as they judge them against a gradient's stops.

  **Raster and cache.** The renderer samples the field into a low-res raster
  — 96 px on the short side, the long side by aspect; 48 px on the `basic` /
  `minimal` capability tiers (`capabilityTier` on the mount context) — and
  draws it scaled to the canvas: nearest-neighbour for quantised bands
  (`quantize` ≥ 2), smoothed for `quantize: 0`. The contours are therefore
  hard but not fine — each raster pixel is about 11 px on a 1080p screen (22 px
  on the low tiers), so a band edge is a staircase of that pitch, not a smooth
  line. Draw a line with a layer when it must be crisp. A static field is
  sampled **once per mount**; a drifting one is resampled only when `t`
  crosses a 100 ms bucket, so ten times a second at most, however high the
  frame rate. Steering any knob recomputes on the next frame.

  **Flash safety.** `drift` is the only way a field changes over time, and
  its `period` is floored at 10 s like the gradient's: the domain moves at
  most 2π·`amount` feature units per period, so no region's mean luminance
  can oscillate anywhere near the 3 Hz WCAG threshold (`field.test.ts` pins
  the extreme — `scale: 0.5`, `amount: 1` at the floor — under one opposing
  10 % transition per second). Taste, not safety: at `scale` below 1 the
  whole frame breathes as one; keep `amount` ≤ 0.5 there, or the wall pulses.

  **Steering.** Every numeric knob and every band is a paint path —
  `background.scale`, `background.warp`, `background.quantize`,
  `background.bands.2`, `background.drift.amount` — and glides. `quantize`
  and `octaves` are level counts, so a glide (`setParam`, a `timeline` key, a
  `morph`) steps through **whole** levels: the in-between value rounds, and a
  `quantize` under 1.5 reads `0` (smooth) — so `quantize` 0 → 6 eases smooth,
  then 2, 3 … 6 bands. Authored values must still be whole. `background.seed` is not
  steerable. The background is paint, not structure, so a `morph` between
  two field segments glides the field; a gradient → field morph steps
  (different shape).

  **Native:** tvOS rasters the same sampler (bit-identical hash), at 96 px on
  the short side and 48 px on its sprite tier — the `basic` tier's raster.

### `finish`

`{ "grain": 0.5, "dither": 0.3, "animate": false }` — the print pass, composited
over the **finished** frame as the last step of every render, after every
layer and after `ghosting` has done its work. It is what turns flat inks
into paper: riso speckle, gold-leaf tooth, an impasto's grain. Every knob is
optional; an absent `finish` presents the frame exactly as drawn.

| Knob | Range | Meaning |
|---|---|---|
| `grain` | 0..1 | a **seeded, zero-mean noise tile** (256², generated once per mount from the spec seed) screened over the frame at `grain × 0.35` alpha |
| `dither` | 0..1 | an **8×8 ordered Bayer tile** screened at `dither × 0.25` alpha. A *stylistic screen* — the dot pattern of a halftone print — not true per-pixel dithering of the image (nothing is thresholded; the tile is simply composited) |
| `animate` | boolean | steps the grain tile's offset once per 1/12 s from the frame's **time bucket**, seeded — never `Math.random` — so two viewers at the same `t` show the same grain and a seek is exact. Default false: the tile sits still. The `basic` / `minimal` capability tiers ignore it (static tile) |

**Seeding rule.** The grain tile is a pure function of the spec seed (the
same lattice hash the `field` background uses); the offset is a pure
function of `(t, seed)`. Same spec + seed ⇒ the same grain on every
display, every time.

**Flash safety and perception.** Both tiles are centred on mid grey and
composited with `overlay` — what every shipping canvas2d implements — so
the frame's **mean luminance is unchanged** at every strength: `overlay`'s
split at the backdrop's midpoint is exactly what makes a zero-mean,
symmetric source average back to the backdrop. A finish can neither
brighten nor darken a wall, and `animate`'s 12 Hz step moves a zero-mean
texture whose regional mean is constant. The context-rejects-`overlay`
fallback chain (`soft-light`, then `multiply` as the last resort) is not
mean-preserving the same way — for the odd context that takes it, the
luminance-neutral guarantee narrows to "no worse than a very small, bounded
shift at `finish`'s already-small alpha," not exact invariance. The
analytic tools treat it as luminance-neutral:
`luminanceGrid` ignores it entirely (`finish.test.ts` pins the mean
identical with and without), `adviseSpec` says nothing about it, and
`describeScene` lists it under `spec.finish` so an agent knows the screen is
there.

**Never fed back into persistence.** With a `finish`, the scene — every
layer, and the frame `ghosting` decays into — is drawn on an offscreen
scene canvas; each frame ends by copying it to the visible canvas and
screening the finish over the *copy*. Screened into the persistence loop
instead, a static tile would reinforce itself every frame into mud;
`finish.test.ts` runs `ghosting: 0.9` with `grain: 1` for 120 frames and
asserts the scene canvas never sees a screen op and the visible one gets
exactly one copy and one screen per frame.

**Sequences.** A sequence applies the finish **once per composed frame** —
bed, segment and any `fade` composite together — on its own presentation
canvas; children never apply their own (a transparent child over a bed has
nothing to screen). Which finish: the sequence-level `finish` (a new field
on the envelope) when set; else the **active segment's** (the incoming one
during a fade) when it declares one; a bed's `finish` is ignored — the bed
is ground, finish the sequence. Absent everywhere ⇒ children draw straight
onto the visible surface as they always have.

**Steering.** `finish.grain` and `finish.dither` are numeric paint paths and
glide (`setParam("finish.grain", 0.8, { dur: 2000 })`); `finish.animate`
steps. Declare the block (`"finish": { "grain": 0 }`) to make the paths
exist — a steer cannot add a `finish` to a spec without one. A sequence's
own `finish` is not steerable; steer a segment's, or republish.

**Native:** tvOS screens the same seeded grain and Bayer tiles with `overlay`
over the composed frame; `animate` steps on the Canvas tier and holds static
on the sprite tier (the `basic` tier rule).

### `layers[]`

| Field | Type | Default | Meaning |
|---|---|---|---|
| `count` | int 1..400 | — | entities in this layer. **At most 800 entities across all layers** (and ≤ 36 layers): the validator rejects a spec whose counts sum past 800, and density scaling never takes a screen past it. **Density scaling:** on a viewport-unit scene the drawn count is `count × s` rounded, at least 1 and at most 400 (200 on a `links` layer), where `s = min(w, h) / referenceViewport` (about twice as many at 4K, half at 540p); when the screen is larger than the reference and the scaled counts would sum past 800, `s` is multiplied by `800 / that sum`, bringing the total to about 800 — except a `grid` / `list` / `table` layout, a `path` with a fixed `phase`, and a `count: 1` layer with a `position`, which draw exactly their declared count on every screen |
| `sprite` | SpriteSpec | — | what each entity looks like |
| `motion` | MotionSpec | — | how entities move |
| `size` | `[min,max]` > 0 | sprite-dependent | font size for emoji/text; ignored for shaped sprites. On a `text` sprite whose `font` carries a px size it does not set the glyph size (that px size does; the validator warns `no-effect`) — it is left setting only a `bounce` / `rise` layer's edge margin. A **layer** field: it goes next to `count`, never inside `sprite` |
| `wrap` | boolean | `true` | wrap to the opposite edge when leaving the viewport. The start position wraps too: for a drifting layer whose `position` (`dx`/`dy`) starts it outside the frame on purpose (a source below the edge), set `wrap: false` |
| `flip` | boolean | `false` | mirror the sprite to face its heading |
| `alpha` | `[min,max]` 0..1 | `[1,1]` | per-entity opacity range |
| `blend` | `lighter` \| `screen` \| `multiply` | none (normal paint) | additive glow / gentle additive / darkening. Omit it for normal paint: `"normal"` and `"source-over"` are not values, and the validator refuses them |
| `region` | `{x?, y?}` ranges 0..1 | full viewport | fractional spawn window (placement only, not travel) |
| `pulse` | `{amp 0..0.5, period ≥ 500, wave?}` | none | opacity breathing (`amp: 0` is no pulse — one layer shape can serve a lit and an unlit variant): `amp` is **added** to the entity's `alpha` (alpha ± amp, clamped to 0..1), not a fraction of it — a dim layer (`alpha` 0.2, `amp` 0.3) swings through 0 and sits fully dark for part of every period; keep `amp` ≤ the alpha floor for a breath that never blacks out. `wave: {wavelength, angle?}` turns it into a traveling wave across the field |
| `spin` | number \| `[min,max]` ±360 deg/sec | none | per-entity rotation (seeded start angle — drawn from the scene's one shared seeded stream, so it is reproducible for a given spec, seed **and viewport** but not a fixed per-entity value: density scaling changes how many entities draw before it, and declaring a `rotate` range adds a draw per entity, so either one changes the angles; use `rotate` for an angle you need to pin); a range gives each entity a seeded speed (confetti, tumbling debris). `[0, 0]` does **not** hold the seeded angle — a zero speed renders at 0; use `rotate` |
| `rotate` | number \| `[min,max]` ±360 deg | none | **static** per-entity rotation: a scalar turns the whole layer, a range gives each entity a seeded angle (thrown blades, scattered glyphs, a tilted grid). Adds to `spin`'s start angle. Structural. **Native:** rendered |
| `grow` | `{amp ≤ 0.8, period ≥ 500}` | none | size breathing (seeded phase) |
| `rock` | `{amp ≤ 45, period ≥ 1000}` (degrees, ms) | none | a **swing** about each entity's resting angle (`rotate` plus any `spin`): `amp` degrees either side, once per `period` there and back, on a seeded per-entity phase — a boat on a swell, a hanging sign, a lantern. A `clock` replaces the seeded phase (the layer swings in step) and then needs `period / rate ≥ 1000`. Structural, like `pulse`; its phases are drawn in a pass after the layer's entities, only when declared, so declaring it re-seats nothing else in the layer. Perception counts the swing as motion for every sprite but a circle or ring, and turns the sprite with it in the luminance maps: a `rect`, `bar`, text box or emoji box by its turned box, a `stroke` and a `streak` along their turned path, a `polygon` by its outline once it is large enough to be traced (see **Seeing without eyes — the perception API**). **Native:** rendered |
| `trail` | `{length ≤ 5000, fade?}` | none | analytic afterglow trail; `length` is **milliseconds** of history (max 5000), `fade` a number 0..1 (not a boolean — `links.falloff` in the next row is the boolean). Echoes of a shaped sprite (`polygon`, `stroke`, `rect`, `ring`, `streak`, `bar`) are the sprite's own shape as it was then, shrinking toward the tail; `circle`, `emoji` and text trail discs. A hard `circle`'s trail is one continuous ribbon tapering behind it, so a quick path draws a line rather than a string of dots (a layer whose ribbons would cover more than a tenth of the screen draws its echo discs instead, to bound the cost); a `soft` circle's echoes are filled in where they would part, within a small per-layer budget |
| `links` | see below | none | inter-entity lines |
| `layout` | `{type: "grid", columns?, jitter?}` \| `{type: "list", gap?}` \| `{type: "table", columns, gap?}` (`gap`: a number or `{x?, y?}`) | scatter | `grid`: cells fill `region`, `jitter` scalar or `{x?, y?}` 0..1 per axis. **`list` / `table`: data layouts** — entities in reading order from `position` (any count) or centred in `region`, `gap` apart (viewport units of `min(w,h)`, default 0.06; a number or `{x?, y?}` — a list is one column, so only its `y`, the row pitch, applies). **`gap` is the pitch between cell anchors, not the space between cells** — a label wider than the column pitch runs into its neighbour (the `layout-text-overlap` advisory names the gap that clears it), so size `gap.x` to the widest label. Text/emoji take `strings[i]` / `glyphs[i]` **in order**, so N labels are one layer; a shaped sprite's palette (`colors[i]` on `bar`, `rect`, `circle`…) is read in order too. **Text and emoji have no `colors`**: a `text` layer paints every label in its one `color` (a `colors` on it is an unknown property, ignored with a warning) — use one layer per label colour |
| `life` | `{enter?, exit?, fade?, stagger?}` ms | always on | act structure: fade the layer in at `enter`, out at `exit`. The times are **scene time from mount** (a sequence segment's own start), not the `timeline` clock: under `timeline.loop` the envelope plays once and does not replay on later laps, so an `exit` stays gone (`adviseSpec` notes it as `life-runs-once`); key `opacity` in the timeline for a build that repeats every lap. `stagger` shifts entity *i*'s whole envelope (enter and exit) by *i* × `stagger` in entity order (reading order for `list` / `table` / `grid`), so a row of labels builds one after another; paint, no RNG draws. Density scaling changes the count, so the build takes (count − 1) × `stagger`. **Native:** rendered |
| `emit` | `{every ≥ 1000, life ≥ 500, jitter?, grow?}` (`life ≤ every`) | always lit | **sparse events**: each entity is dark except a `life`-ms window every `every` ms, fading in fast and out slow; `jitter` 0 staggers entities evenly (one event at a time while `life ≤ every / count`), 1 scatters the offsets (a fixed sequence, not seeded — declaring `emit` disturbs no other draw); `grow: [from, to]` scales size across the window — expansion rather than travel |
| `clock` | `{phase?, rate?}` — `phase` 0..1, `rate` 0.1..4 | seeded phases | **phase-lock**: `pulse`, `grow`, `cycle` and `rock` share one phase (turns, 0..1) and run at `rate` × time (`rate` 0.1..4); two layers with the same clock breathe in step. Clocked periods must satisfy `period / rate ≥ 1000` |
| `key` | string | none | addressable name → `setParam("key.count", …)` for a layer field, `setParam("key.sprite.color", …)` for a sprite field (the path mirrors the JSON: sprite fields sit under `sprite`) |
| `position` | `{x, y, dx?, dy?}` — `x`/`y` 0..1, `dx`/`dy` ±2 (±17280 px under `units: "px"`) | none | exact placement; **requires `count: 1`** — except with a `list`/`table` layout, where it anchors the block's top-left; overrides `region`. `dx`/`dy` offset the point in **`min(w, h)` units** (px under `units: "px"`): `x`/`y` are fractions of width and height while every size is a fraction of `min(w, h)`, so parts placed at computed fractions only register at the aspect they were computed for — anchor a compound form's parts on one shared fraction (the centre is the only aspect-safe one) and offset each with `dx`/`dy`. Placement (structural). **Native:** rendered |
| `opacity` | number 0..1 | `1` | **paint-level** layer opacity: multiplies every entity's `alpha` and the `life` envelope at draw time. Unlike `alpha` (a range baked into each entity), it is outside the structural signature, so `setParam`, a `timeline` key or a `morph` **glides** it instead of re-seeding the layer. `0` skips the layer. **Native:** rendered |
| `transform` | `{x?, y?, scale?, scaleX?, scaleY?, rotate?, origin?}` | identity | **paint-level** transform of the whole layer, about the viewport centre — or, with `origin: "anchor"`, about the layer's own anchor (its `position` point with `dx`/`dy`; a `list`/`table` block's anchor; without `position`, the centre of its `region`), so a word scales **in place** on every aspect (`origin` is an enum: not a steer or key target, and it steps across a morph — keep one origin per layer): translate `x`/`y` (±2 in `min(w, h)` units; px under `units: "px"`, ±17280), `rotate` (degrees, ±3600), `scale` (0..8), `scaleX` (±8, × `scale` horizontally — toward 0 reads as a turn about the vertical axis, negative mirrors) and `scaleY` (±8, × `scale` vertically — key it against `scaleX` for squash-and-stretch: wide-and-short on a landing, narrow-and-tall on take-off; negative flips). **Order:** `scale`/`scaleX`/`scaleY` (along the layer's own axes) and `rotate` apply about the origin first, then `x`/`y` translate in **screen space** — an offset is never turned or stretched by the layer's own `rotate`/`scale`, so `{ "rotate": 90, "x": 0.2 }` moves the layer right, not down. A group's transform wraps the result (*group(layer(p))*), so a group's `scale` and `rotate` do act on its members' offsets. Outside the structural signature: a camera for a timed piece, a slow drift for an ambient one, and it glides under steering. Sprites are not re-rasterised, so a large `scale` enlarges pixels of soft sprites, not detail. **Native:** rendered (the sprite tier applies the summed rotation and per-axis scale, exact unless a rotated layer is scaled unevenly) |
| `group` | string | none | the name of a `groups` entry this layer paints through — see **Groups**. **Native:** rendered |

`links`: `{ k: 1..8, maxDist, color?, alpha?, width?, mode?, falloff?, closed? }`.
`mode: "nearest"` (default) wires each entity to its k nearest neighbors within
`maxDist`; `"chain"` wires entities in order (Mystify polygons — ignores
`k`/`maxDist`, `closed: true` closes the loop); `"random"` uses a fixed
deterministic wiring filtered by `maxDist`. `falloff: true` fades link alpha
with distance, removing pop-in at the cutoff. `k` and `maxDist` are required
for `"nearest"` and `"random"`; a `"chain"` may omit both, except that
`falloff: true` needs `maxDist` (the distance at which a link has faded out).

### `sprite` (one of)

- `{ "kind": "emoji", "glyphs": ["🐟", "🐠"], "cycle": { "period": 800 } }` —
  glyph picked per entity (seeded); optional `cycle` rotates variants over time.
  The glyph size is the layer's `size`, beside `count`, not a sprite field:

  ```jsonc
  { "count": 12, "size": [0.03, 0.06],
    "sprite": { "kind": "emoji", "glyphs": ["🐟"] },
    "motion": { "type": "drift", "speed": [0.02, 0.05], "bidirectional": true } }
  ```
- `{ "kind": "text", "strings": ["HELLO"], "color": "#e6e8ef", "font": "bold monospace", "align": "center", "baseline": "middle", "maxWidth": 300, "cycle": ..., "role": "read" }`
  — a `font` **with** a px size keeps that shorthand, its number rescaled to the
  viewport (verbatim only under `units: "px"`), and the layer's `size` then
  does not set the glyph size (the validator warns `no-effect` when both are
  set); a family/weight only
  (`"bold monospace"`) composes with the seeded per-entity `size` (faces
  installed on the viewer only — see `font` under `textBlock`); `role` is
  the legibility opt-in described under `textBlock` below (same field, same
  meaning on both text sprites)
- `{ "kind": "circle", "radius": [0.001, 0.003], "color": "#ffffff", "soft": true }` —
  `soft` renders a radial-falloff glow orb instead of a hard disc
- `{ "kind": "ring", "radius": [0.002, 0.005], "color": "#d8f6ff", "width": 0.001 }` —
  unfilled circle (bubbles, portals, sonar). The line is **centred on the
  radius**: half of `width` falls inside, half outside, so the outer edge is
  `radius + width / 2`
- `{ "kind": "streak", "length": [0.01, 0.03], "color": "#cfd8ff", "width": 0.002 }` —
  a line oriented along the entity's analytic heading with a faded tail
  (rain that reads as rain, shooting stars, warp stars)
- `{ "kind": "rect", "width": [0.012, 0.02], "aspect": [1.3, 1.7], "color": "#ffb347", "feather": 0.6 }` —
  rectangle; `aspect` is the height/width ratio range (rotates with `spin`);
  `feather` 0..1 softens the edges — that fraction of the half-size fades out
  toward the border in one smooth linear falloff on each axis (Rothko's block
  at 0.5–0.8)
- `{ "kind": "bar", "values": [82, 64, 91], "max": 100, "length": 0.5, "thickness": 0.02, "color": "#17e8c8", "direction": "right" }` —
  a data bar: entity *i* draws `length × values[i] / max` (viewport units),
  `thickness` thick, growing from its position toward `direction` (`right`
  default, `left`, `up`, `down`). `values` are **paint**: `setParam("bars.sprite.values", […])`
  glides every bar (the field lives under `sprite`, so the path does too —
  `bars.values` resolves nothing). With `layout: { type: "list" }` a chart is one layer and
  its labels another — the dashboard genre stops needing one layer per number
- `{ "kind": "polygon", "radius": [0.02, 0.05], "sides": 3, "color": "#f2e8c9", "soft": false }` —
  regular n-gon of the seeded circumradius, point up (`sides` 3..12, default
  6); or `"points": [[-1, 0.9], [0.2, -1], [1, 0.4]]` — 3..24 unit
  coordinates in −1..1 scaled by the radius — for any facet (a Picasso shard,
  a Kandinsky triangle, a Mondrian plane). `soft` feathers the fill from the
  centre. Rotates with `spin`. The outline fills with the **nonzero** winding
  rule: a self-crossing outline paints both lobes, and a hole needs its inner
  loop traced in the **opposite** direction (a keyhole: outer ring clockwise,
  then back round the hole counter-clockwise, joined by a zero-width slit). `points` are paint, so two polygons with the
  same point count `morph` into each other — and a `setParam`, `timeline` key
  or `morph` target for `sprite.points` is in the **same unit coordinates**,
  scaled by each entity's seeded radius (not by the keyed shape's own extent):
  keep every keyed point inside −1..1 (the validator rejects one outside), and
  shrink a target shape by scaling its points, not by exceeding the box.
  A `points` polygon also takes the path paint below — **`stroke`**,
  **`fill: false`** and **`gradient`** — and then draws as the closed path
  through its points (`M p0 L p1 … Z`, the closing edge included), so a
  keyed `points` array is cheap line art: a stick figure or a wire rig whose
  joints lerp, with `fill: false` and a `stroke`. An open figure traced as
  an out-and-back tour (`[[0,0], [0.3,0.6], [0,0], [-0.3,0.6], [0,0], [0,-0.6]]`)
  strokes each limb twice, which reads as one line. `stroke.draw` works
  too. `fillRule`, `span` and `origin` stay path-only.
  For anything more detailed than a 24-point facet, give the polygon a
  **path** instead (next entry)
- **Path drawings** — `{ "kind": "polygon", "radius": [0.3, 0.3], "color": "#2f6a3e", "path": "M 0 -0.9 C 0.5 -0.9 0.7 -0.3 0.5 0.1 … Z" }`:
  an SVG path `d` string in the same −1..1 unit box (`M L H V C S Q T A Z`,
  absolute or relative, curves and arcs included), flattened once to a smooth
  outline. Use it for illustration: leaves, creatures, lettering-like marks,
  architecture. Everything below is **only** for polygons with a `path` (or
  `parts`).
  - **Holes and pieces.** Several subpaths in one `path` are one drawing.
    `fillRule: "auto"` (default) decides by containment: a subpath lying
    entirely inside another is a hole — touching its container's edge counts
    as inside, so a notch cut from the rim or a mouth meeting the face's
    outline is a hole too (a vertex within 0.001 of the edge is on it); one inside a hole is solid again (a
    pupil in an eye-spot ring); pieces that merely overlap merge (branches,
    veins, leaflets on a stem), and a hole cuts through every overlapping
    piece of the layer (a window across two walls). `"nonzero"` /
    `"evenodd"` are SVG's own rules — use them for pasted SVG, for overlap
    patterns (a rosette of overlapping circles wants `evenodd`), and when a
    same-colour shape sits inside another on purpose (`auto` would cut it).
  - **`gradient`** replaces the flat colour of the fill, so a gradient-filled
    sprite needs no `color` (see **When a polygon needs a `color`** below):
    `{ "type": "linear", "from": [0, -1], "to": [0, 1], "stops": [{ "at": 0, "color": "#2c6a3a" }, { "at": 1, "color": "#7ab070", "opacity": 0.6 }] }`
    or `{ "type": "radial", "center": [0, 0], "radius": 1, "focus": [-0.3, -0.4], "stops": [...] }`
    (2..8 stops, `at` 0..1 non-decreasing, optional per-stop `opacity`).
    Coordinates are in the drawing's unit box, so the shading scales and
    rotates with it; `"units": "part"` reads them in the part's own bounding
    box (−1..1), so one gradient lights every piece on its own (a radial
    there is the piece's ellipse). A `focus` off-centre gives a lit sphere.
  - **`stroke`** — `{ "color": "#1f2a1c", "width": 0.006, "opacity": 0.8, "join": "round", "cap": "round" }`
    — an outline along every subpath **as drawn** (holes included; open
    subpaths too). `width` is in unit-box units (0.01 = 1% of the drawing's
    half-size), **`0 < width ≤ 0.5`**: it draws `width × radius ×
    min(width, height)` px wide (`width × radius` px under `units: "px"`;
    before `grow` and transform scale), so the widest line is half the
    sprite's radius — a `radius` 0.2 drawing at 1080p strokes at most 108 px.
    It is not a fraction of `min(width, height)` like other stroke widths:
    for a heavier line, raise the radius or fill a shape.
    Overlapping pieces show their inner edges, as in SVG.
    `draw: {start?, end?}` on a stroke paints only that stretch of it, the
    part's subpaths counted as one pen run in the order the path draws them
    (a closed ring includes its closing edge, and comes back open when cut) —
    `fill: false` line art plus a glide of `stroke.draw.end` is a drawing
    that draws itself. `draw.mode: "each"` draws every subpath at once
    instead: each is cut to the same `start`..`end` of its **own** length,
    so 12 spokes of a burst, the ticks of a dial or a field of hatching all
    grow together from one key (`"run"`, the default, is the one pen run).
    `mode` is an enum, so a steer or key on it steps. Paint;
    `…stroke.draw.end` is a key target like the stroke's width.
    **Native:** rendered.
  - **`fill: false`** draws the stroke only — line art. Then open paths
    (no `Z`) are fine: veins, hatching, antennae, rigging. The stroke has its
    own `color` (required, never inherited), so the sprite needs none.
  - **`parts`** — a multi-colour drawing in one layer:
    `"parts": [{ "path": "…", "color": "#c8501e" }, { "path": "…", "gradient": {…}, "stroke": {…}, "opacity": 0.85 }, …]`
    (1..256), drawn back to front, each with its own `path`, `color`
    (default: the entity's colour, so `colors` palettes still pick per
    entity), `fillRule`, `fill`, `gradient`, `stroke` and `opacity`. With
    `parts`, put that paint on the parts, never on the sprite. A filled part
    with no `color` and no `gradient` inherits the sprite's `color` (or its
    `colors` pick), so the sprite needs one only when some part does that;
    when every part carries its own paint, leave it off. One layer
    holds a whole illustration, and a counted layer reuses it: a balloon with
    gores, shading, ropes and basket × 7 drifting entities, all parts moving
    as one.
    Under a layer `blend`, or an alpha below 1, overlapping parts build up on
    each other: three stacked `screen` parts are three layers of light, and
    soon white. A drawing that is heavy for its size on screen (at least 128
    outline points, a stroked point counting as three, and about 1,500 for
    each million pixels it covers) is composited once instead, as one picture,
    while it holds still, and so looks darker. When a glow has to land
    exactly, give it a layer of its own.
  - **When a polygon needs a `color`.** The sprite's `color` (or a `colors`
    palette) is the entity colour, and it is required exactly when something
    paints it:
    - a plain polygon (`sides`, or `points` with no `stroke`, `gradient` or
      `fill: false`) fills with it — **required**;
    - a `path` or points drawing fills with it unless it has a `gradient`, or
      `fill: false` leaves only the stroke — a `stroke` on a filled shape
      outlines the fill, it does not replace it, so `path` + `stroke` alone
      still **requires** a `color`;
    - a part of `parts` inherits it unless the part has its own `color`, a
      `gradient`, or `fill: false` — one inheriting part makes it
      **required**, and the error names that part;
    - the layer's `links` draw in it unless `links.color` is set.

    When none of those apply, omit `color`: nothing would paint it, the spec
    is stored as written (no colour is filled in), and the canvas, the
    luminance grid, coverage and the native renderers read the sprite exactly
    as they read the same sprite with a colour nothing paints. One estimate
    is the exception: the mean colour behind dominance (`meanLuma`,
    `contrast`) and the text-contrast advisory weighs a see-through gradient
    stop (`opacity` < 1) part-way toward the flat colour when there is one,
    and reads the stop as itself when there is not. A `color` you do
    declare is still validated, still what a `colors`-less part inherits, and
    still a key and steer target; a key cannot be set on a `color` that is
    not there. No other sprite kind has this case — a circle, ring, rect,
    bar, streak or stroke always paints its colour, so theirs stays required.
  - **`span`** — how the unit box lands on screen: `"box"` (default, the
    square sized by `radius`), `"width"` (x spans the full screen width; y
    keeps `radius`), `"height"`, `"screen"` (both). **`origin`** `[x, y]` is
    the unit-box point placed at `position`: hills and ground bands are
    `span: "width", origin: [0, 1]` at `position: { x: 0.5, y: 1 }` — their
    base sits on the bottom edge, edge to edge, on 16:9, 9:16 and 1:1 alike.
    Strokes keep one width when a drawing stretches. Anything meant to sit
    at a screen position (a moon beside its glow) is its own layer, not a
    part of a big centred drawing — positions are screen fractions, a
    drawing's interior is not.
  - **Refitting a drawing.** A path that leaves the unit box is refused, and
    the error says how far it reaches. To bring it back in and keep it looking
    the same, take that number (with `parts` or keyed paths, the largest one,
    for every part and key) and change these together, in the `timeline` keys
    that set them too:
    - divide each path's coordinates and arc radii, never an arc's rotation or
      its two flags;
    - divide `stroke.width`, `origin`, and a gradient's `from`, `to`, `center`,
      `focus` and `radius` — but leave a `"units": "part"` gradient alone, it
      follows the part's own box;
    - multiply the sprite's `radius`, both ends of the range.

    Two things cannot be kept: an axis that `span` stretches ignores `radius`,
    so the drawing gets smaller along it, and a `soft` fill fades out over the
    whole box, so its falloff gets wider.
  - **Budget.** A path flattens to at most 4096 points; a scene's path
    outlines total at most 16384 (flattened points, strokes included, ×
    `count`). Curves cost points; straight segments and gentle curves are
    nearly free (flattening drops points within 0.0005 of the line; a
    stroke keeps the tip where it doubles back). Every number in a path must
    be finite and within ±1000000 — an arc with a radius that large is a
    straight line already (write `L`).
  - **Steering and morphs.** Part colours, gradient stops, stroke widths
    and opacities glide like any paint. Two paths with the **same commands**
    (same letters, same count of numbers — draw both from one template)
    morph number by number; any other path change steps. The full list of
    what a `setParam` or `timeline` key can address is under **Timeline**
    ("Path drawings: what a key can address").
  - Drawings are rendered once and reused while they look the same (moving
    copies are resampled), so a detailed still drawing costs about what a
    flat one does per frame.
- `{ "kind": "stroke", "length": [0.08, 0.18], "points": [[-1, 0.3], [-0.5, -0.6], [0.3, -0.7], [1, 0.1]], "width": 0.004, "taper": true, "color": "#f2e8c9" }` —
  a freehand mark: a path through 2..24 unit-coordinate points, scaled so the
  unit box spans the seeded `length`, stroked `width` wide with round joins.
  `curve: "smooth"` (default) is a Catmull-Rom spline, `"linear"` a polyline
  through every point (its corners stay sharp);
  `taper` thins the mark to almost nothing at both ends (a brush stroke rather
  than a line; it paints as one filled mark, so a translucent stroke has no
  overlap beads); `orient: true` turns the path's +x along the entity's heading,
  like `streak`. Rotates with `spin`. **`draw: {start?, end?}`** paints only
  the stretch of the mark between those fractions of its length (defaults 0
  and 1) — glide `end` 0 → 1 and the mark draws itself on; glide `start` after
  it and it erases from the tail. Paint (it glides, it is outside the
  structural signature), and perception scales the ink with it.
  **Native:** rendered (the sprite tier in 1/128 steps of the length). Van Gogh's stroke, Hokusai's contour,
  O'Keeffe's petal, Basquiat's scrawl
- `{ "kind": "textBlock", "text": "Multi-line text with wrapping.", "maxWidth": 0.8, "fontSize": 0.04, "lineHeight": 1.4, "align": "left", "color": "#e6e8ef", "anchor": "top-left", "font": "system-ui, sans-serif", "opacity": 1 }` —
  multi-line text block with deterministic line-breaking. All dimensions are
  viewport fractions (of `min(w,h)`), not px — `units: "px"` specs reject
  textBlock sprites at validation time. Without `anchor`, `position` is the
  **top-left corner of the `maxWidth` layout box** regardless of `align`
  (align moves text within the box, not the box itself — different from the
  `text` sprite where `align`/`baseline` shift the meaning of `position`).
  `maxWidth` may reach `2.0` — wider than the frame is legal (a wide caption
  on a portrait screen); the `text-off-screen` advisory reports what runs
  out. Line breaks are computed from a fixed character-class metrics table so
  wrapping is identical across platforms; note that the table is approximate
  — a painted line may slightly exceed `maxWidth` when the real font is wider
  than the table estimates, so `maxWidth` is a layout target, not a hard clip.
  Full-width glyphs (CJK ideographs, kana, Hangul, fullwidth forms) count a
  whole em in every table; lines break only at ASCII whitespace (space, tab,
  newline, CR, FF, VT), so an unspaced CJK run stays on one line — break it
  with spaces or `\n`. A no-break space (U+00A0) and the other Unicode spaces
  (U+3000 included) are not break points: `"10\u00a0km"` never splits, and an
  NBSP advances like a space. `text: ""` is legal and, without a `number` (which paints its formatted value instead of `text`), draws nothing — the blank
  a keyed caption swaps to between lines, like `strings: [""]` on a `text`
  sprite.
  Use with `count: 1`, `motion: { type: "static" }`, and `position`.

  `anchor` (one of nine compass points: `top-left`, `top`, `top-right`,
  `left`, `center`, `right`, `bottom-left`, `bottom`, `bottom-right`) says
  which point of the **rendered text** `position` names — the widest line
  wide, as `align` lays it inside `maxWidth`, and `lines × lineHeight` tall,
  measured after line-breaking. With `anchor: "center"` and
  `position: { "x": 0.5, "y": 0.5 }` the block is centred on **every** aspect
  ratio — `position` is in viewport fractions while `maxWidth` is in
  `min(w,h)`, so hand-computing a centred `x` for one screen misses on the
  next; the anchor removes the arithmetic. Under an anchor `align` only
  shapes the ragged edge (shorter lines sit left/centre/right of the widest);
  it no longer moves the ink. Anchor is placement, so it is part of the
  structural signature (a change rebuilds); rotation stays about the anchor
  point. The perception boxes (`text-overlap`, `text-off-screen`) follow the
  same rule. Absent ⇒ exactly the pre-anchor behaviour above. **Native:**
  rendered.

  `font` is a CSS family and/or weight/style — `"bold monospace"`,
  `"300 'Inter', sans-serif"` — composed with the scaled `fontSize` the way
  the `text` sprite composes a size-less font; a **size inside it is
  rejected** (`fontSize` owns size, so the block keeps scaling with the
  viewport). A monospace family (`monospace`, `ui-monospace`, Menlo, Courier,
  SF Mono, Fira Code, …) switches the line-breaker to a uniform 0.6 em
  advance (1 em for a full-width glyph) so mono wraps land where the real face puts them; every other
  family uses the proportional table. Default `system-ui, sans-serif`.
  **Native:** tvOS uses the first family in the stack installed on the
  device (as the web does) and the same metrics tables, else the system face
  in the stack's class (serif, monospace, rounded) at its weight and slant.
  `font` names faces **installed on the viewing device** — nothing is
  bundled and no web font is fetched, so `'Inter'` only appears where Inter
  is installed and every other screen falls through the stack. End every
  stack in a generic `sans-serif`, `serif` or `monospace`; avoid ending on
  `cursive` or `fantasy`, which resolve to a different (sometimes absurd)
  face on every platform.

  `opacity` (0–1, default 1) multiplies the block's paint alpha — the whole
  block, on top of the layer's per-entity `alpha`. It is **paint**, not
  carpentry: excluded from the structural signature, so
  `setParam("h.sprite.opacity", 0, { dur: 1500 })` glides the block out
  without a rebuild (and back in with `1`). Declare `"opacity": 1` on the
  block to make the path steerable (a `setParam` cannot create a field that
  is not there). Scales perceived ink in the luminance grid. **Native:**
  rendered.

  `role` (`"read"` | `"atmosphere"`, on `textBlock` **and** `text`) declares
  what the words are *for*, and is the only thing that turns legibility
  checking on. Absent, or `"atmosphere"`, the layer is texture — a haiku
  fading in a corner, dim labels on a wall board, the `dev-dashboard`'s
  2.6:1 telemetry — and `adviseSpec` says nothing about how readable it is,
  exactly as before the field existed. `"atmosphere"` goes one step further
  and also opts the layer out of the layout checks — `text-overlap`,
  `layout-text-overlap` and the validator's `list-length-mismatch` — since
  texture words layered over a title or packed into a dense wall are the
  look, not a collision; undeclared text is still checked for layout.
  `"read"` says the words must be read from
  across the room, and opts that layer into two advisories:
  `text-legibility` fires when the text colour's WCAG ratio falls below
  **4.5:1** against the background sampled at the box centre (gradient stops
  interpolated at rest, `band` honoured) — or, where an earlier static,
  hard-edged layer, unblended or `multiply`, covers the whole box (a backing
  chip), against that layer composited over the page — **or** against the brightest
  additive layer (`blend: lighter` / `screen`) whose entities can reach the
  box (for a path drawing that stays in place, whose fills and strokes reach it) and are at least a glyph tall, taken at its peak alpha (base + pulse)
  composited over that background — a glow parked under a caption is
  measured, dust is not; both ratios appear in the message when an additive layer is beneath — a plate-less read reports only the background ratio. `text-safe-area`
  fires when the box (a `list`'s whole extent) lies within **5 %** of any
  viewport edge, where bezels and overscan hide it. It also fires, with no declaration,
  for a `text` / `textBlock` layer that is not `role: 'read'` when one of its
  lines is **5 or more words** and lies within that 5 % — a caption is a caption
  whatever it was labelled, and the site's control bar covers the bottom edge.
  Short labels stay silent; long `atmosphere` lines are judged as captions. Each is judged at the
  viewport passed to `adviseSpec` — check the portrait one too. `role` is a
  declaration only: it changes **no pixel anywhere, on any client**, is not
  in the structural signature, and native players ignore it with nothing to
  fall back to. The shipped `lobby-talk` example declares it on every text
  layer and produces zero advisories, landscape and portrait.

  textBlock also accepts `reveal` — animated typing/deleting:
  `{ "reveal": { "progress": 1, "mode": "typewriter", "speed": 0, "caret": true } }`.
  Layout always runs on the **full** text; reveal only masks which glyphs are
  painted, so lines never reflow and the block never resizes while typing.
  `progress` (0–1, default 1) is the frontier — it is a numeric **paint**
  param, so steering it with `dur`/`ease` animates typing in a single
  `setParam` call, and gliding it back toward 0 deletes. `mode` quantizes the
  frontier per grapheme (`typewriter`, default), per `word`, or per `line`.
  `speed` (graphemes/sec, max 120) makes the block type itself from scene
  start: effective progress is `min(progress, speed·t/total)`, so a steered
  `progress` can still hold or delete a self-typing block. A fourth mode,
  `glyphFade`, fades each glyph in over a staggered alpha ramp instead of
  popping it whole (the caption look); `fade` (0–1 exclusive of 0, default
  0.15, `glyphFade` only) is each glyph's fade window as a fraction of
  progress — small reads as a soft typewriter, large as a wave of
  overlapping fades. The mapping is exact, so a key can land a beat: with
  `N` glyphs and fade `f`, glyph `g` (0-based) starts fading in at progress
  `(g/N)·(1−f)` and is **fully shown at `f + (g/N)·(1−f)`**. `N` counts the
  graphemes of the **broken** lines — line breaks (authored `\n` or wrap)
  are not glyphs, and spaces are. So the last glyph of line 1 (index
  `n₁ − 1`, where `n₁` is line 1's grapheme count) is fully shown at
  `f + ((n₁ − 1)/N)·(1−f)`, not at `n₁/N`. In `mode: "line"` whole lines
  pop: `round(progress · L)` of the `L` broken lines show, so line `k`
  (1-based) appears at progress `(k − ½)/L` — key `k/L` to show exactly `k`
  lines, and remember a wrapped line counts as its own line.
  Still a pure function of `progress`, so it glides and
  deletes exactly like the other modes (tvOS renders it glyph by glyph; its
  sprite tier re-bakes the block per 1/16 of a glyph's alpha). With `glyphFade`, `rise`
  (0..1 em, default 0) lifts each glyph into its line as it fades in, from
  `rise` em below — still a pure function of progress, and layout never
  moves (it warns and is ignored on the other modes).
  `caret` draws a
  blinking caret at the frontier (`true`, or `{ "blink": 1.2, "color": "#fff" }`;
  blink is in full cycles/sec, capped at 3 for flash safety, and is a square
  wave of `t` like every other animation). With `align: "center"`/`"right"`
  the revealing line stays anchored to its alignment as it types — only
  left-aligned text reads as a classic typewriter. `text` itself is paint
  that **steps**: a `setParam` swap or a sequence `morph` switches the string
  whole on the first frame — nothing interpolates a string — so to "edit"
  text live: glide `reveal.progress` to 0, swap `text` while nothing is
  visible, glide back to 1 (or fade the block via its `color`). Inside a
  sequence, a morph declared `text: 'crossfade'` cross-fades the old words
  under the new ones instead (see **Transitions** below).

  textBlock also accepts **`number`** — a counter:
  `{ "number": { "value": 1200, "decimals": 0, "prefix": "", "suffix": " visitors", "grouping": true } }`.
  The block paints `prefix + value + suffix` instead of `text`, `value`
  rounded to `decimals` (0..6, default 0) with its thousands grouped by
  commas unless `grouping: false` — formatted by the engine, never by the
  viewer's locale, so every screen shows the same digits. `minDigits`
  (1..12, default 1) zero-pads the integer part for a fixed-width counter:
  `{ "value": 42, "minDigits": 4, "grouping": false, "prefix": "FRAME " }`
  paints `FRAME 0042`. Padding comes before grouping (as `Intl`'s
  `minimumIntegerDigits` does), so with the default grouping 42 reads
  `0,042` — set `grouping: false` for a counter. The sign stays outside the
  padding (`-0042`). With a monospace `font` the counter keeps its width as
  it rolls. `value` is
  **paint**: `setParam("stats.sprite.number.value", 48210, { dur: 4000 })`
  rolls the digits up over the glide, and a timeline key does the same.
  Line-breaking runs on the formatted string, so a counter that gains a
  digit can re-wrap: give it width to spare and an `anchor` on the edge that
  should stay put. Perception and the text advisories read the formatted
  number. `text` is what clients that do not read `number` show — author it
  as the counter's rest value. **Native:** rendered (the same locale-free
  formatting); clients that do not read `number` show `text`.

`circle`, `ring`, `streak`, `rect`, `bar`, `polygon` and `stroke` all accept
`colors: [...]` (seeded per-entity palette pick) and `colorWeights: [...]`
(relative weights, same length — "mostly cool tones, occasional ember").

**Drawing a shape out of sprites.** Overlapping sprites merge into one seamless
silhouette under exactly one set of conditions: a single flat colour, `alpha`
of `[1, 1]`, no `blend`, no `pulse`, and hard edges (no `soft`, no
`rect.feather`). Anything else leaves every overlap visible as an internal edge,
so the layer reads as a pile of sprites rather than a form — `soft` in
particular reads as smoke, not mass. Depth then comes from *layer order* and a
different flat colour per layer, painting back to front, and a later layer can
be used to cut a clean edge across an earlier one. `layerCohesion` measures
which of the two you got; `overlap-seams` warns when you asked for the first
and configured the second.

### `motion` (one of)

Every field each motion type takes — **bold** is required; anything else
on a motion is an unknown property, ignored with a warning. Lengths are
fractions of `min(w, h)` like every size (px under `units: "px"`).

| `type` | fields | units and ranges |
| --- | --- | --- |
| `drift` | **`speed`**, `angle`, `bidirectional`, `bob`, `ease` | `speed` [min,max] per second; `angle` degrees (0 = right, 90 = down); `bob` vertical wobble amplitude (typ. 0.002–0.02) |
| `rise` | **`speed`**, `sway`, `ease` | `speed` [min,max] per second, upward; `sway` horizontal amplitude (typ. 0.002–0.02) |
| `bounce` | **`speed`** | `speed` [min,max] per second, diagonal |
| `static` | — | none |
| `orbit` | **`speed`**, **`radius`**, `center` | `speed` [min,max] **degrees** per second (negative turns the other way, ≤ 180); `radius` [min,max]; `center` `{x, y}` 0..1 or `{layer}` |
| `wander` | **`speed`**, `angle`, `meander`, `coherence`, `ease` | `speed` [min,max] per second; `angle` degrees (omit for a seeded heading); `meander` amplitude ≤ 0.463; `coherence` 0..1 |
| `warp` | **`speed`**, `center` | `speed` [min,max] **depth-units** per second (≤ 1.5); `center` `{x, y}` 0..1 |
| `path` | **`points`**, **`duration`**, `curve`, `closed`, `scatter`, `phase`, `loop` | `points` 2..24 `{x, y}` 0..1; `duration` ms per lap (≥ 2000); `curve` `"smooth"` \| `"linear"`; `closed` boolean; `scatter` > 0; `phase` 0 ≤ phase < 1; `loop` `"loop"` \| `"once"` \| `"hold"` |

`ease` is `{ "type": "settle" | "buoyant", "tau": ms }` (below). `bob` and
`sway` warn `motion-amplitude` above 0.25: `bob: 4` swings the layer four
screen-heights each way, a px value written into a viewport-unit spec.

- `{ "type": "drift", "speed": [0.02, 0.06], "angle": 0, "bidirectional": true, "bob": 0.004 }`
  — heading in degrees (0 = right, 90 = down); `bidirectional` flips horizontal
  direction per entity (fish); `bob` adds vertical wobble (0.004 ≈ 4 px at 1080p)
- `{ "type": "rise", "speed": [0.01, 0.03], "sway": 0.006 }` — upward, with horizontal sway (bubbles; 0.006 ≈ 6 px at 1080p)
- `{ "type": "bounce", "speed": [0.12, 0.24] }` — diagonal, reflecting off edges
- `{ "type": "static" }` — stays exactly where placed (use with `position` for HUD text)
- `{ "type": "orbit", "speed": [10, 40], "radius": [0.05, 0.2], "center": { "x": 0.5, "y": 0.5 } }`
  — angular speed in deg/sec; a **negative** speed orbits the other way
  (counter-rotating rings, meshing gears); `center` may instead be
  `{ "layer": "planet" }` to orbit a single-entity parent layer (moons around a
  wandering planet; strictly one level deep — and the parent must have
  `count: 1`)
- `{ "type": "wander", "speed": [0.004, 0.012], "angle": 0, "meander": 0.1, "coherence": 0.7 }`
  — organic harmonic drift: base velocity plus 3 seeded sine octaves per axis.
  Flowing curved paths with zero simulation state. `meander` scales the
  curvature (it is the harmonics' amplitude, so it also sets how fast an
  entity sways — keep it ≤ ~0.015 for a slow drift); it is capped at
  **0.463** (500 px ÷ `referenceViewport`, 1080 by default — 500 under
  `units: "px"`), and the validator rejects anything above; `coherence` 0..1 blends every entity toward a shared harmonic set
  (1 = the layer undulates as one body — fake flocking)
- `{ "type": "warp", "speed": [0.1, 0.5], "center": { "x": 0.5, "y": 0.5 } }`
  — perspective starfield: entities stream toward the viewer on a depth axis,
  size/alpha/velocity scaling with 1/z. Pair with `streak` sprites for the
  classic warp tunnel
- `{ "type": "path", "points": [{"x":0.1,"y":0.7}, ...], "duration": 30000, "curve": "smooth", "closed": true, "scatter": 0.02 }`
  — choreographed spline (Catmull-Rom, or `linear`); 2..24 waypoints, lap time
  ≥ 2 s; `closed` loops (default), open paths ping-pong; `scatter` offsets
  entities sharing the path (**must be > 0** — omit it for an exact path
  rather than writing `0`); each entity gets a seeded phase along it. A single
  entity cannot show a curve — use `count` ≥ 12 (plus `trail`/`ghosting`) to
  make the whole path read
- **Choreographed paths** — `{ "type": "path", "points": [...], "duration": 6000, "phase": 0, "loop": "hold" }`:
  - **`phase`** fixes where on its lap the entity is at t = 0 (0 ≤ phase < 1,
    a fraction of the lap), in place of the seeded phase. A closed lap passes
    point *k* of *n* at `k / n`; an open lap is there and back, so it reaches
    its last point at 0.5 and passes point *k* at `k / (n − 1) / 2` on the
    way out. With `count` > 1, entity *i* starts at `(phase + i / count) mod 1`
    — an evenly spaced procession — and the layer's `count` is exact: a
    fixed-phase layer is never thinned or thickened by viewport density (as
    a grid is not), so a count-1 dancer stays one dancer on a 4K wall. The
    seeded draw is still consumed, so declaring `phase` moves no other
    seeded value (at the reference viewport; elsewhere it can change how many
    entities the layer builds, as changing `count` would).
  - **`loop`** says where the motion stops. `"loop"` (default) never does:
    closed paths go round, open ones ping-pong. `"once"` runs to the end of
    its lap — back at the first point — and rests there. `"hold"` runs to the
    **last** point and rests there: arrive and stay (a closed path does not
    run its closing segment). An entity that starts past its stopping point
    gets there on the next lap. Until it stops, the motion is exactly the
    loop's — the same speed and the same knot times — so switching `loop`
    changes only where it ends. It stops at speed: put the last two points
    close together to decelerate into the rest. A resting `streak` or
    oriented `stroke` keeps the heading it arrived with.
  - **Time.** The pass is counted from scene time 0 — a pure function of
    `t`, so seeks, `renderFrame(t)`, previews and ghosting warm-ups agree, and
    seeking back before the stop shows it moving again. In a sequence that is
    the segment's own clock: each segment starts its pass when it starts.
    A looping `timeline` does not replay the pass (scene time keeps running
    past the lap; `adviseSpec` notes it as `path-runs-once`), and a layer
    `clock` never touches path timing. With
    **`emit`**, the pass replays from `phase` on every event (as `ease`
    restarts its travel) — a meteor that crosses on each event; its `trail`
    starts at the event, so it never ribbons back across the replay. Without
    `emit` a scene with a `once` / `hold` path has no repeat period.
  - **Steering.** `phase` is a number, so `setParam` glides it — numerically:
    0.9 → 0.1 runs back through the lap, it does not cross the seam. Because
    `motion` is structural the scene is re-placed every frame of the glide
    (the cost of any structural glide); nothing re-seeds, since the draw is
    kept, so only that layer's entities move. A `timeline` key on `phase`
    glides the same way and does not warn `timeline-structural-key`. `loop` is
    an enum: a steer on it steps, and it is not listed in `steerablePaths`
    (like `curve`). Two sequence segments that differ in `phase` are not
    structural twins, so a `morph` between them falls back to a cut, with a
    `morph-structural-mismatch` warning.
  - **Native:** rendered (tvOS / iOS place, stop and orient the same way).

All speeds are ranges; each entity draws its own value (seeded).

`drift`, `rise` and `wander` also accept **`ease`** — closed-form velocity
shaping, no integration state:
`{ "ease": { "type": "settle", "tau": 2500 } }` starts at the entity's speed
and decelerates to rest with time constant `tau` ms (it travels `speed × tau`
and stops — a mark flung and coming to rest); `"buoyant"` starts at rest and
approaches the speed over `tau` (a bubble reaching terminal velocity). With
`emit`, the eased travel restarts from the spawn point on every event. For
`wander` only the base velocity eases — the harmonic meander keeps breathing,
so a settled wanderer hovers rather than freezes.

**Time structure, composed.** `emit` is how a scene does *almost nothing,
almost never*: one ring every twelve seconds that expands and fades
(`emit: { every: 12000, life: 5000, jitter: 0, grow: [0.15, 2.4] }`) reads as
an event, where the same ring pulsing forever reads as wallpaper. Long
`every`, low `count`, `jitter: 0` for a metronome, `1` for weather; pair with
`ease: settle` so a mark is flung and comes to rest before it fades ("expand,
drift a little, settle, fade" is one layer). `clock` is the other half: two
layers on the same clock are a duet, not a coincidence. The shipped `pings`
example is the whole idea in two layers.
## Scale — what the numbers actually look like

Every dimensional value is a fraction of `min(width, height)`. On a 1920×1080
display that divisor is **1080**, so `0.01` is 10.8 px there and the same
fraction of the short side on a phone or a 4K wall. Nothing below is a rule —
they are measured landmarks, because the most common authoring failure is not
a bad idea, it is an idea rendered two orders of magnitude too small or too
large to see. The px conversions and coverage figures are measured
(`perceiveScene` at 1920×1080, 40 opaque white entities on black, unless a row
says otherwise); the "reads as" readings and the recipe advice are judgment.

### `circle.radius` (a **radius**, so a dot is twice this wide)

| radius | px radius @1080p | px across | coverage (40) | reads as |
|---|---|---|---|---|
| `0.0005` | 0.5 | 1 | 0.9 % | star grain — texture, never the subject |
| `0.002` | 2.2 | 4 | 1.0 % | dust, embers, distant snow |
| `0.005` | 5.4 | 11 | 1.6 % | a distinct dot; graph node, firefly |
| `0.02` | 21.6 | 43 | 6.2 % | a clear disc — bokeh, a planet |
| `0.05` | 54 | 108 | 21 % | a focal object, or a soft glow field |
| `0.1` | 108 | 216 | 52 % | dominant form — sun, moon, one per scene |
| `0.2` | 216 | 432 | 88 % | 40 % of the short side; only as a soft glow plate |

**Read the coverage column with its floor in mind.** `perceiveScene` samples an
80 × 48 grid, so a cell is ~24 × 22 px at 1080p and anything smaller registers as
one cell per entity. That is why the top two rungs both land near 1 % despite a
16 × difference in area — below `radius ≈ 0.01` the column counts entities, not
pixels. It becomes an area measurement from `0.02` up.

The shipped examples put entity *fields* almost entirely in `0.0003 – 0.007`
and large forms in `0.03 – 0.185` (the biggest is a `ring` gauge in
`dev-dashboard`). The gap between is thinly populated
but not empty, and the exception is instructive: `aurora` runs 60–100-entity
layers at `radius [0.045, 0.11]`, because a soft additive orb that large is
atmosphere rather than an object. Within one scene, `lanterns`' three parallax
layers step by ~2.2 × and ~2.4 × per layer; steps much smaller than that read
as one layer with a wide size range rather than as depth.

The bottom two rungs are texture, not content, and `adviseSpec` says so: a
`0.002` field stops raising `sparse-scene` at ~70 entities, while a `0.0005`
field would need over a thousand — far past `LIMITS.maxPerLayer` (400) — so it
raises `sparse-scene` at every legal count and always needs a brighter layer
above it.

### `size` (emoji), `fontSize` (textBlock), `size` (text sprites)

`0.02` ≈ 22 px, `0.035` ≈ 38 px, `0.05` ≈ 54 px, `0.1` ≈ 108 px at 1080p.
Emoji fields in the examples sit at `0.011 – 0.078`; `haiku`, the one textBlock
example, sets `fontSize: 0.05`.

An explicit px size inside a `font` string (`"bold 14px monospace"`) is **not**
absolute: under the default `viewport` units the compiler rescales it by
`min(w, h) / referenceViewport`, so it holds its apparent size across displays
(14 px at 1080p becomes 28 px at 4K and 5 px on a phone). Only `units: "px"`
specs get the number verbatim. Two consequences: a font pinned for a 4K wall
becomes illegibly small on a phone-sized viewport, and a spec that genuinely
wants fixed pixels must say `units: "px"`.

### `speed` (viewport fractions per second)

| speed | px/s @1080p | crosses the short side | crosses a 16:9 width |
|---|---|---|---|
| `0.001` | 1.1 | 17 min | 30 min |
| `0.005` | 5.4 | 3.3 min | 5.9 min |
| `0.02` | 21.6 | 50 s | 89 s |
| `0.06` | 65 | 17 s | 30 s |
| `0.15` | 162 | 7 s | 12 s |

An ambient scene meant to live on a wall for hours wants its background layers
under `0.005` — anything faster resolves as traffic rather than atmosphere.
Above `0.06` a layer reads as an event (rain, warp, a passing comet). Speeds
are ranges and each entity draws its own, so a `[0.002, 0.008]` layer already
carries internal parallax.

### Wiring diagrams: `links` with `mode: "pairs"`

The other modes find neighbours. `pairs` draws exactly the edges you name, so
a scene can show that *this* goes to *that*.

| Field | Meaning |
|---|---|
| `pairs` | required: 1..800 pairs, each `[from, to]` as entity indices counted from 0. An index past a layer's end is skipped |
| `to` | the `key` of the layer the second index counts in (default: this layer) |
| `curve` | `"line"` (default), or `"x"` / `"y"`: an S-curve that leaves and arrives along that axis |
| `flow` | `{ speed, spacing, length?, width?, color?, alpha? }`: dashes travelling start to end. Units as the spec's. `width` (default: twice the wire's) is at most 0.02 (21.6 px under `units: "px"`). Negative `speed` runs backwards; `speed` is at most 2 × `spacing` either way, so no point is passed more than twice a second |

`color`, `alpha` and `width` work as in the other modes; with no `color` each
wire takes its start mark's colour if the source is a shape (circle, rect,
polygon and the rest), so a palette there colours the routes; text and emoji
sources give `#e6e8ef`. `curve` and `flow` work in every mode. A link is painted with its
own layer, so put the layer that owns the wires before the layer they run to.
A wire between layers is refused if either layer has a `transform` or `group`.
Under viewport units `links.flow.width` is at most 0.02, and `links.to` names
another layer.
Sequence morphs treat `links` as they always have, and native clients ignore
`pairs`, `curve` and `flow`.

```jsonc
{ "key": "hosts", "count": 3, "layout": { "type": "list", "gap": 0.12 }, "position": { "x": 0.2, "y": 0.35 },
  "sprite": { "kind": "circle", "radius": [0.012, 0.012], "color": "#7cd4c4" },
  "motion": { "type": "static" },
  "info": [ { "title": "www.example.com", "tags": ["www", "cdn"] },
            { "title": "api.example.com", "tags": ["api", "box"] },
            { "title": "docs.example.com", "tags": ["docs", "cdn"] } ],
  "links": { "mode": "pairs", "to": "services", "pairs": [[0, 0], [1, 1], [2, 0]], "curve": "x",
             "width": 0.0015, "alpha": 0.5, "flow": { "speed": 0.08, "spacing": 0.06 } } },
{ "key": "services", "count": 2, "layout": { "type": "list", "gap": 0.2 }, "position": { "x": 0.8, "y": 0.4 },
  "sprite": { "kind": "circle", "radius": [0.03, 0.03], "color": "#e8b04b" },
  "motion": { "type": "static" },
  "info": [ { "title": "CDN", "tags": ["cdn", "www", "docs"] }, { "title": "Box", "tags": ["box", "api"] } ] }
```

**Tracing.** A host calls `instance.focus(tag)` to follow one thing: every
mark with `info` that lacks the tag dims, and so does every link unless both
its ends stay lit. In the example, `focus("cdn")` lights the CDN and its two
hostnames; `focus("api")` lights one wire end to end. Marks without `info`
never dim, and `focus(null)` shows everything again. It is view state: it is
not in the spec and no other screen sees it.

### `links.maxDist`

Link density is governed by `maxDist` relative to the mean spacing between
entities, `sqrt(w·h / count) / min(w, h)` — for 40 entities at 1920×1080 that
is `0.21` (228 px), for 100 it is `0.13` (144 px). Measured at `k: 3`, count 40,
averaged over 15 seeds:

| `maxDist` | edges drawn (of `k·count`) | graph |
|---|---|---|
| 0.5 × spacing | ~12 % | scattered pairs; ~45 % of nodes isolated |
| 1.0 × spacing | ~45 % | a constellation with a few loners |
| 1.5 × spacing | ~60 % | usually one connected component, rarely an isolate |
| 2.0 × spacing | ~62 % | saturated — `k` is now the binding cap |

Past ~2 × spacing, raising `maxDist` costs distance tests and buys nothing;
raise `k` instead. `describeScene` reports `linksDrawn` / `linksExpected` and
`isolatedNodes`, so connectivity is checkable per spec rather than guessed —
worth doing, since the seed moves these by several points either way.

### Recipes

**Parallax depth.** Three or four layers where size and speed rise together —
scaling size alone reads as a size distribution, not as distance. `lanterns`'
ladder, which the numbers above are drawn from: `radius [0.0005, 0.0013]` /
`speed [0.0005, 0.002]` / `alpha [0.35, 1]` far, `radius [0.0014, 0.0028]` /
`speed [0.006, 0.013]` / `alpha [0.5, 0.9]` mid, `radius [0.0032, 0.006]` /
`speed [0.015, 0.026]` / `alpha [0.6, 1]` near. Note that alpha *narrows*
toward the front rather than simply rising — the far layer spans the whole
range because distance is what varies it; the near layer is uniformly present.

**Glow stacking.** `soft: true` + `blend: "lighter"` + `alpha` around 0.5–0.9,
with `pulse: { amp: 0.2, period: 3000 }` for breathing. Glow reads only against
a dark plate — over a pale background use `"screen"`. Do not assume a soft orb
covers what a hard disc of the same radius would: `perceiveScene` models the
halo as reaching 2.4 × the radius, so a large soft additive layer measures far
*more* coverage than its hard equivalent — ~2.5 × at `radius 0.05` — while a
small one measures *less*, ~0.5 × at `radius 0.005`, because the faint outer
halo falls under the per-cell visibility threshold. The crossover sits near
`radius 0.01`. Re-measure after switching `soft` or `blend` rather than
compensating by a rule of thumb.

**Graph web.** `count 40–100`, `radius [0.002, 0.005]`, a slow `drift`
(`speed [0.002, 0.007]`) so the topology keeps re-forming, and `links` with
`k: 3`, `maxDist` at 1.5 × mean spacing (`0.3` for 40 entities, `0.2` for 100),
`alpha: 0.15`, `width: 0.0005`. Link alpha wants to be much lower than the
nodes' — at 0.15 the web is a suggestion, at 0.5 it is a diagram. Add
`falloff: true` to fade edges toward the cutoff instead of popping them.

**Focal pin.** One `count: 1` layer with `motion: { type: "static" }` and an
explicit `position`, `radius` in the `0.05 – 0.15` band, over a field of
`0.002`-scale entities. The size ratio between the two is what makes it read as
a subject rather than the largest member of the crowd — an order of magnitude
or more, which is the gap the ladder above shows between the field rungs and
the focal ones.

## Determinism contract

Entity construction consumes the seeded RNG in a **fixed draw order** per layer.
New optional fields only consume RNG draws when present, so adding features to
the format never changes the entity stream of an existing spec — a spec authored
against an older runtime renders bit-identically on a newer one
(`determinism-baseline.test.ts` guards this with snapshot streams).

The same discipline applies to **meaning**, not just RNG draws: a new field may
introduce a default, but a default must never *reinterpret* values that already
exist in published specs. Ship the field opt-in first, flip the default only in
a major, and write the stored-spec migration in the same change. (Learned the
hard way when 2.3.0's `units: "viewport"` default invalidated live channels —
see idle-server's G5 spec stamping, which now heals reads but can't excuse a
repeat.)

Positions are **analytic**: `positionAt(entity, t)` is a pure function, so
`renderFrame(t, seed)` can seek anywhere instantly, trails sample the past for
free, and streak headings derive from a finite difference. `ghosting` is the
one frame-coupled effect, and it preserves seekability by replaying a bounded
fixed-step warm-up (≤ 120 frames) from a full clear on any non-contiguous seek.

## Steering

Compiled specs accept live parameter changes via dot-paths —
`layers.0.count`, `layers.0.sprite.color`, `background.stops.0.color`,
`background.bands.2` (a field's band), or
`key`-based paths like `cpu-gauge.count` / `cpu-gauge.sprite.color` when
layers declare `key` (the key replaces `layers.N`; everything after it
mirrors the JSON, so a sprite field keeps its `sprite.` segment). Changes interpolate over a
control-track (`step` | `linear` | `smooth`). Placement/motion changes trigger
a deterministic rebuild (same seed → same stream). See `@idle-screens/core`
for `ControlTrack` and the idlescreens.com MCP `setParam` tool.

Paths that are **paint** (colours, `alpha` inside a sprite's paint, layer
`opacity` / `transform`, `textBlock.opacity`, `reveal.progress`, polygon
`points`) glide; paths that are **structure** (`count`, `position`, `motion`,
`size`, `layer.alpha`, …) rebuild — a deterministic re-seed, which reads as a
pop. Prefer `opacity` over `alpha` and `transform` over `position` for
anything that should move smoothly.

A live steer glides `smooth` unless a delta names `ease: "in"`, `"out"` or
`"spring"` (the longest delta's ease shapes the glide). `step`, `linear` and
`smooth` on a steer still mean smooth: tracks carried those names before
steers read an ease at all, and honouring them now would change how every
stored track replays.

## Timeline — keyframes on the scene's clock

A SaverSpec can carry authored change on its **own** clock — the same clock
its drift, orbit and pulse run on (from mount; a sequence segment's `localT`):

```jsonc
"timeline": {
  "loop": true,             // optional; repeat every `duration` ms
  "duration": 16000,        // required with loop; > the latest key's t
  "keys": [                 // 1..256
    { "t": 400,  "path": "sun.transform.y", "value": 0, "dur": 5200 },
    { "t": 6000, "path": "title.opacity",   "value": 1, "dur": 1400, "ease": "linear" },
    { "t": 11000, "path": "title.opacity",  "value": 0, "dur": 1200 }
  ]
}
```

- A key glides `path` from wherever it is at `t` to `value` over `dur` ms
  (default 1000, the live-steer default; `0` is a cut; at most 30000 — a
  longer `dur` fails validation for the whole spec, so split a slower glide
  into consecutive keys of ≤ 30 s each), eased `smooth`
  (default), `linear`, `step` (holds, then switches at the glide's end),
  `in` (accelerates from rest — a departure), `out` (leaves at speed and
  decelerates into place — an arrival) or `spring` (a critically damped
  spring: a quick start that settles with no overshoot). Every ease is
  monotone, so a glide never leaves the range its two values bound.
  **Native:** tvOS honours all six; an ease it does not know reads as `smooth`.
  Keys address the same dot-paths as `setParam` — index or `key` form — and a
  path must already exist on the spec (a key cannot add a field). The spec must
  still validate with each key's value applied.
- Overlapping keys on one path chain: the later glide starts from the earlier
  one's in-flight value.
- Without `loop`, a path holds the base spec's value before its first key and
  its last key's value after it. With `loop`, the value depends only on
  `t mod duration`, and **before a path's first key it has its last key's
  value** — each lap is one closed cycle, lap 7 looks exactly like lap 1.
- **Flash safety:** distinct key times on one path sit ≥ 200 ms apart
  (across the loop wrap too). Keys on different paths may share a beat.
  Keys are also checked **together**: two keys that are each valid can
  combine past a floor (a `clock.rate` and a `pulse.period` share one), so
  the validator resolves the scene at every key's start, end and glide
  quarter-points and rejects it there. Paint keys on different paths can
  also combine into a faster flicker than any one path allows: a top
  layer's `opacity` switching between its own colour and the colour
  beneath, each keyed at the floor and out of step, flickers the whole
  frame 5 times a second. So where any one second holds 7 or more key
  boundaries on paint paths (opacity, alpha, colours, stops, gradients,
  strokes, a layer's `blend`, `life`, `links`, `pulse`, `emit`, `trail` and
  `clock`; a key that sets a whole object counts too, even when only its
  geometry changes: `background`, `groups` or one group, `layers` or one
  layer, a `sprite`, its `parts` or one part), publishing resolves the frame there and refuses more than 3
  flashes a second over a quarter of the screen (WCAG 2.3.1,
  `timelineFlashReport`). A glide that **moves a gradient** (its stops' `at`,
  `from` / `to`, `center`, `radius`, `focus`, the whole `gradient`, or a
  background's stops) also counts
  the bands it carries past a point: three white bars crossing the frame in
  300 ms are three flashes in one glide. (A background with more than 32 stops
  is followed at 32 of them, spread evenly, plus the ones keyed by index.)
  Slide striped gradients slowly, or give them fewer bands. Keep big
  brightness changes at least ~170 ms
  apart across the whole frame, not just per path. The count is also taken
  per cell of the check's 16 × 9 grid, from the keys on the layers that can
  paint that cell: a staggered wave of small static dots is busy across the
  frame but sparse in every cell, so it passes without a frame resolved. A
  layer that moves, emits, links or has its geometry keyed counts as
  reaching every cell, except for keys on its own `transform` or its
  group's: those reach everywhere the transform can carry the drawing while
  `x`, `y`, `scale`, `scaleX` and `rotate` range over their base and keyed
  values (a tile turning about its anchor stays in its own cells; an `x`
  glide covers the cells it sweeps). Past 512 frames to resolve, publishing refuses and
  says the timeline is too dense to verify: put fewer paint keys in that
  second, or align them to shared times. That case is known without
  resolving a frame (`flashSamplingForecast`). **Geometry keys**
  (`transform.*`, `sprite.radius`, `count`, a drawing's `path`, …; they
  move or reshape ink rather than recolour it) are judged with
  the paint keys in a second, smaller pass: a shape that covers the frame and
  leaves it again flashes like an opacity key does. It looks only at seconds in
  which a quarter of the cells can each change 7 times, resolves at most
  256 frames (down to 48 for a scene that is heavy to draw, and never past what the
  paint keys left of the 512), densest second first, and never refuses a scene for being too busy to
  follow (the report then carries `geometryUnsettled`). A key on all of `groups` or
  `layers` counts once per key time however many of them it changes, and not at
  all for the ones it only restates.
- **Path drawings: what a key can address.** Every field of a path
  polygon is paint, so all of these glide (`N` is a part's index):
  `sprite.path` and `sprite.parts.N.path` (a morph number by number when the
  commands match, else a step); `sprite.color` / `sprite.parts.N.color`;
  `sprite.parts.N.opacity`; `…stroke.width`, `…stroke.color`,
  `…stroke.opacity`; `…gradient.stops.M.color` / `.opacity` / `.at`; and a
  gradient's `from` / `to` / `center` / `radius` / `focus`. Stops may be
  **keyed together**: a `…stops.M.at` key is range-checked (0..1) alone, but
  stop order is checked on the composed scene, all the way through every
  glide — so sliding several stops forward as one is valid as long as they
  never cross on the way. Give stops that move together the same `t`, `dur`
  and `ease`. A key can only
  address a field the spec **declares** — key `parts.N.opacity` or a
  stroke's `opacity` only after writing it on the part (`"opacity": 1`).
  A **gradient paints over the flat colour**: a `color` key on a part (or
  path sprite) that has a `gradient` changes nothing, and the validator
  warns `timeline-key-no-effect` — key its stops instead. A keyed path may
  **collapse to nothing** (an eye blinking shut, a mouth closing to a line):
  at those moments that part draws nothing, rather than the scene being
  refused. The base spec's own paths must still draw something.
- A key on a **structural** path rebuilds the scene at that key — a pop, and
  the validator warns `timeline-structural-key`. Animate paint: colours,
  `opacity`, `transform`, polygon `points` (a whole equal-length array
  lerps point by point), `reveal.progress`. A glide that runs past a loop's
  lap warns `timeline-glide-overruns-lap`.
- A timeline is **frame-addressable**: the scene at `t` is a pure function of
  `(spec, t)`, so seeks, ghosting warm-ups and perception all resolve it at
  their own time. `resolveTimelineAt(spec, t)` returns the plain spec at `t`
  (the same object when there is no timeline).

**Steering a scene with a timeline** — live steering layers on top, and the
rule falls out of the scene itself, no mode flag:

- a steer on a path **no key touches** is a sticky override — exactly today's
  behaviour on an ambient scene;
- a steer on a path the **timeline animates** holds until that path's next
  key, then glides back to the timeline over that key's `dur` — from
  wherever the steer's own glide had reached, if the key arrives mid-glide.

A steer is rejected, as on any scene, when the scene it makes is invalid —
judged with every live steer applied, now and at each key still ahead (a
sticky steer outlives the keys).

A channel's control track is not a timeline: its `t` is a wall-clock stamp the
server writes, so it is never read as a schedule. Authored time lives here.

Each steer is applied once per server stamp, so a host re-sending the whole
track (idle-server does, on every steer) never re-arms a hold the timeline has
taken back. A viewer that mounts later replays the stored track at its own
mount: a steer on an animated path shows there until that path's next key
after the mount, while screens that saw it live have already moved on. Inside
a `sync: 'epoch'` sequence every viewer shares the channel's clock (the
idlescreens.com viewer passes `sequenceBaseT` from idle-server PR 247 on), so
playback lines up. That aligns playback, not steers: a steer is still armed at
the receiving screen's current time rather than the server stamp, so a stored
track replayed at a later mount can still hold a path until a different key
than a screen that saw it live. A timed scene on its own, or a `mount`
sequence, runs on each screen's own clock, so screens mounted at different
times can briefly disagree on such a path.

**One format for both use cases.** An ambient scene is a SaverSpec without a
timeline — nothing about it changes. A timed piece (an ident, a film, a
pre-roll) is a scene whose evolution is a timeline, and a sequence only where
it genuinely cuts to a different set of layers.

**Native:** tvOS plays the timeline (every frame on its Canvas tier, at 12 Hz
on its sprite tier). Still **author the base as the piece's rest state** (its
end card): a client that does not read `timeline` shows the base, and a timed
piece then degrades to a valid ambient scene.

## Groups — one handle for a multi-layer subject

A subject drawn from several layers (a character's body, eyes and mouth; a
record's grooves and label) can be moved, scaled and faded as one thing:

```jsonc
"groups": { "moon": { "transform": { "scale": 1, "y": 0 }, "opacity": 1 } },
"layers": [ { "key": "face", "group": "moon", ... }, { "key": "eyes", "group": "moon", ... } ]
```

- A member paints through its group: the group's `transform` wraps the
  layer's own (a point lands at *group(layer(p))*), and the group's `opacity`
  multiplies the layer's. A group's transform always turns about the viewport
  centre — it is a camera; `origin: "anchor"` is for a layer's own transform.
- Up to 16 groups; names are 1–32 letters, digits, `-` or `_`, starting with a
  letter. A layer's `group` must name one of them.
- **Paint**, outside the structural signature: `setParam("groups.moon.opacity", 0)`,
  a `timeline` key on `groups.moon.transform.scale`, or a sequence `morph`
  glides the whole subject — one path instead of one per layer. A group present
  on only one end of a morph glides from the identity (no transform, opacity 1).
- Membership is fixed per scene: `layers.N.group` is not a steer or `timeline`
  target. A sequence `morph` where a layer joins or leaves a group glides (the
  end without the group paints it at the identity); moving a layer from one
  group to another steps on the morph's first frame.

**Native:** rendered. A client that does not read `groups` paints the
identity (no transform, opacity 1), so author the base to read without the
group's paint.

## Seeing without eyes — the perception API

`src/perceive.ts` translates a spec into modalities a **non-vision agent** can
reason about, computed analytically from the entity model (no canvas, no
renderer, deterministic, Node-safe). Persistence is part of the picture:
`ghosting` is modeled as a decayed sum of past-frame splats (ink from m frames
ago survives at weight gᵐ, mirroring the renderer's warm-up replay) and `trail`
mirrors the renderer's past-position sampling — so the smear an audience sees
is measurable, not invisible, in every output below. Note: the analytical model
approximates but does not perfectly match canvas rendering — blend modes are
simplified (`screen` ≈ `lighter`), wrapped link segments use straight
interpolation, and background drift is sampled at rest. These are documented
trade-offs for a zero-dependency, renderer-free analysis tool.

A `timeline` is resolved at the sample time `t` before anything is measured,
so every output below describes the scene as it is at that moment of the
piece. Layer `opacity` scales a layer's ink and weight; a layer `transform`
moves, scales and turns its positions and sizes.

Sprite rotation (`spin`, `rotate`, `rock`, and a layer's or group's
`transform.rotate`) turns sprites in the luminance maps as the renderer turns
them, about their entity. A `rect`, `bar`, `text`, `textBlock` and `emoji`
count by their **turned box**: the exact share of each grid cell the box
covers, not its bounding box. So a thin plank at 45° reads as a diagonal
line, and a left-aligned label turned a quarter runs down from its anchor. A
glyph box is still a box: the maps show where text lies, not its letterforms.
A `stroke` and a `streak` turn along their path. A `polygon` turns once it is
large enough to be traced by its outline (about 3 grid cells across, or a
path drawing with a `span` or `origin`); a smaller one is measured as its
circumscribed disc, which turning does not change. Motion counts the turn as
well: a spinning or rocking sprite's turn counts toward its speed for every
kind but a circle or ring (which look the same turned), even when its centre
stands still.

- `perceiveScene(spec, {t?, viewport?, seed?})` — one-call bundle: everything below.
  **`t` is in milliseconds** (the MCP `previewScene` tool takes seconds and
  converts; passing seconds here reads a self-typing block as one that never
  finishes typing).
- `perceiveSequenceFrame(seq, T, {viewport?, seed?, releasedBelow?})` — the
  same bundle for one frame of a **sequence** at global time `T`: resolves the
  segment (reported as `segment: {index, key, localT, held?}`) and, when the
  sequence has a `bed`, composes the bed at `T` under the segment's ink at
  `localT` with the segment's background dropped, as the renderer stacks
  them — the grids add, dominance ranks both by raw weight with bed layers
  keyed `bed:<key|index>`, and text/motion/form list bed layers first.
- `luminanceGrid(spec, opts)` — an 80×48 luminance image of the composed frame
  (background gradient + entities + link lines, blend-aware), with coverage,
  visual-mass centroid, and **row/column deviation profiles** (1D transects of
  the composition).
- `renderBrailleMap(grid)` — the compact picture: 12 lines × 40 braille chars,
  each char a 2×4 dot cell, ordered-dithered with auto-exposure. An agent reads
  the whole frame at once instead of reconstructing it entity by entity.
- `renderDensityMap(grid)` — a **higher-fidelity** picture: one ASCII density
  char (`  .:-=+*#%@`) per grid cell, so it's 1:1 with the grid. Pair with a
  larger `cols`/`rows` (e.g. `{cols: 120, rows: 48}`) to resolve structure the
  braille map smears — concentric rings, grids, text blocks. This is the sharper
  read when composition detail matters.
- `dominanceRanking(spec, opts)` — layers ranked by estimated visual weight
  (area × alpha × contrast × glow/motion boosts; links and persistence ink —
  trail ribbons, ghosting smear — count) — *where the eye goes*, normalized to
  shares. Thin-but-bright structures (rings, streaks, link lines) get a
  line-salience boost so they aren't crushed by filled discs; a `soft` circle
  or polygon counts the ink of its gradient (about 38 % of a disc), and a fill
  counts what its fill rule paints (an even-odd hole is empty, an overlap counts
  once), and a label every glyph it paints, whose width comes from the
  deterministic per-glyph table line breaking uses (monospace by its
  advance), not from browser font metrics — the same width estimate the text
  advisories use, so the two boxes agree approximately. A shape's base area counts only where it lands
  in the frame, clipped as it is painted and turned: a circle as its disc (a
  soft one by its gradient), a ring as its stroke, a `rect`, `bar` or `emoji`
  as its box, a polygon as its outline (a path drawing as its parts' fills and
  strokes), a streak along its fade, a stroke along its path (text boxes and
  persistence ink are not clipped).
- `motionStats(spec, opts)` — per-layer mean/max on-screen speed from analytic
  displacement — choreography as numbers.
- `layerCohesion(spec, opts)` — **does a layer read as one form or as N marks?**
  The luminance maps measure ink, not edges, so a layer whose sprites merged
  into a silhouette and one that stayed a pile of discs are identical in every
  other channel. Two independent facts, both reported (also on
  `perceiveScene().form`): `overlap` is geometry — the mean fraction of an
  entity's outline buried inside a sibling (shipped particle fields measure
  ≤ 0.154; a packed silhouette measures 0.79–0.85; `null` for lines, glyphs and
  text, where a merged silhouette is not a meaningful idea). `seamless` is
  paint — whether those overlaps vanish or draw an internal edge, with
  `seamCause` naming the field to change. `reads` combines them into `mass`,
  `seamed` or `marks`.
- `textSprites(spec, opts)` — the literal strings and rendered sizes of every
  text layer. Glyphs are invisible in the luminance maps, so this is the only
  way to confirm *what words* are on screen and how big. (Also on
  `perceiveScene().text`.)
- `adviseSpec(spec)` — non-blocking advisories (a layer whose paint opacity —
  its own × its group's — is 0 in the base scene and at every key boundary of
  its `timeline` never shows, so it is not judged and its entities do not count
  toward `dense-scene`; coverage is weighed by paint opacity) (also on
  `perceiveScene().advisories`). Count-based advisories (`dense-scene`,
  `full-coherence`) read the **declared** `count`, not the density-scaled
  build, so a small preview and a 4K screen agree on them. A `timeline` is
  judged at the `t` passed to `adviseSpec` (5 s without one); with no `t`, a
  layer whose paint opacity (`opacity`, a textBlock's `opacity`, its group's)
  or text colour is keyed is re-judged at its most visible key before
  `sparse-scene`, the `dense` density mismatch or `text-legibility` fires, so
  a caption that has faded out by 5 s is not reported as empty or unreadable
  (nor is one set against a glow that only fades in once it has left: it is
  also read at the moments its own keys settle, beside what is on screen then).
  `giant-entity` flags an emoji/text layer
  whose glyphs come out taller than the viewport's min dimension — usually
  px numbers in a viewport-unit spec (`size: [20, 40]` is 21,600 px at
  1080p), which blankets the frame and otherwise reads as healthy coverage.
  Three of the advisories are **spatial**, for static text:
  `text-off-screen` (a text/textBlock box crosses the viewport edge by more
  than 1%), `text-overlap` (two static text layers share more than 10% of
  the smaller box, turned boxes compared as they are turned; it carries both,
  as upright `boxes: [{x, y, w, h}]` in viewport fractions, so the fix needs no
  re-derivation) and
  `layout-text-overlap` (two cells of one `list`/`table` layer do — its
  `gap` pitch is narrower than its labels; the message names the `gap` that
  clears them, and it carries the two boxes too). A pair `text-overlap` finds
  at the sample instant is then checked over the piece: at that instant and
  at every key boundary of a `timeline` that keys the text, a box counts only
  while it shows (paint opacity in force, an effective `transform` scale above
  2 % on both axes, a `reveal` that has begun, on screen), and the pair is
  reported only if both show together while they overlap — a cross-fade
  between two cards in one place is not a collision (the message then names
  the time, `both visible at N ms`). Text declared `role: "atmosphere"` is
  texture: it is left out of `text-overlap` and `layout-text-overlap`, and the
  validator's `list-length-mismatch` does not fire on it. Boxes come from the
  same character-class width table the textBlock line-breaker uses, so they
  are estimates of the renderer's own layout — a caption that fails these
  will look wrong on the wall; one that passes may still sit a few px off.
  Two more are **opt-in** through the text sprite's `role: "read"` (see the
  `textBlock` sprite): `text-legibility` (WCAG ratio below 4.5:1 against the
  background at the box centre, or the solid chip painted under the whole box,
  or under the brightest additive layer that can sit beneath the line) and `text-safe-area` (the box within 5 % of an edge,
  with its box in `boxes`). Undeclared text is never measured for `text-legibility`; for `text-safe-area` only long (5+ word) lines are, as captions.
  `overlap-seams` catches the trap the other channels are blind to: a layer
  whose entities bury each other (so it was drawn as one shape) but whose paint
  settings make every overlap visible. It is gated to stay off deliberate
  washes — it needs at least 6 entities and a mean base alpha of 0.45, and
  never fires under `blend: lighter` / `screen`. Nor does it fire when the
  only seam is a multi-colour palette and the shapes bury their neighbours'
  outlines but under 15 % of their area — rows or tiles butted edge to edge
  (overlapping by a hairline to hide the gap) are banding, not a pile. No
  shipped example trips it.
  `motion-intensity-mismatch` fires when a scene declares
  `motionIntensity: "calm"` but a layer of shapes, glyphs or text spins
  faster than 90°/s on average (shipped calm spins stay at or under 32°/s).
  `flash-near-limit` fires when a timeline's luminance keys, resolved over
  their densest one-second window, flicker at least 2 times a second over a
  quarter of the frame — a full-frame step at the 200 ms key floor is 2.5, which
  the publish-time WCAG gate (more than 3) lets through.
  `life-runs-once` (informational) notes a layer whose `life` envelope sits
  under a looping timeline: `life` runs on scene time from mount, so it plays
  once and never replays when the lap wraps.
  `path-runs-once` (informational) is the same note for a `path` with
  `loop: "once"` or `"hold"` (and no `emit`): its pass runs on scene time, so
  its pass is not replayed when the timeline loops.
  `uniform-motion` fires when every entity of a moving layer travels at
  nearly the same on-screen speed; an orbit's is its angular speed × its
  radius, so one angular speed over a spread of radii is not uniform.
  `loop-seam` fires when a scene declares a looping timeline and the rest
  of the scene repeats too, but on a period the lap does not divide — so
  one lap can never come round to its own first frame (it names the period
  to make the lap a multiple of). `spin`, `rock`, `pulse` and `grow` are left
  out of that period: they run on scene time and change smoothly, so nothing
  jumps at the wrap, and a lap off their period still loops seamlessly on
  screen (only an exact one-lap export would differ). Keyed paths are
  continuous at the wrap by construction — each lap enters from the last
  key's value — unless a key cuts there on purpose (`t: 0, dur: 0`) or a
  glide overruns the lap (`timeline-glide-overruns-lap` warns). A scene whose other motion never repeats
  (drifting stars, wandering motes) is not judged: that is ambient by
  design. `scenePeriod(spec)` is the analysis behind it — the least common
  multiple of every periodic part (pulse, grow, rock, spin, cycle, orbit,
  path laps, emit, caret, background drift, a looping timeline), `0` for a
  static scene, or `null` with the reasons when something never repeats
  (seeded speed ranges, wrapping travel, a `life` build, a non-looping
  timeline, a self-typing reveal, animated grain) — and likewise when a part
  repeats between whole milliseconds (`spin: 7` laps every 51428.57 ms, which
  no whole-ms period reproduces) or a timeline key moves a period, rate or
  speed (the cycle itself then varies). A spin counts at its drawing's
  rotational symmetry: a circle or ring never shows its spin, a regular
  `sides` n-gon repeats every 360°/n, and a `points` or path drawing whose
  every paint (fill colour, stroke, opacity) maps onto itself under a turn
  of 360°/n (n up to 64) does too — 18 identical spokes at `spin: 16`
  repeat every 1250 ms, not 22.5 s. A gradient, a part-drawn stroke
  (`stroke.draw`), a stretched `span` or a soft fill off its `origin` is
  taken as asymmetric. An exporter reads it to cut an exact loop.
  The two density advisories read the spec's declared `density` first:
  `sparse-scene` is withheld under `density: "sparse"` and `dense-scene`
  under `"dense"`, and `density-mismatch` fires instead when the measured
  coverage contradicts the declaration (a "sparse" scene covering more than
  2 % of the frame, a "dense" one that would have read as empty).
- `diffScenes(a, b, opts)` — **relative sight**: coverage/luminance deltas,
  visual-balance shift, 3×3 region deltas, dominance-rank movement, and
  advisory codes added/removed. Agents judge "is B better than A" far more
  reliably than "is A good"; this is the edit loop's primary instrument.

Coverage is **additive-glow-calibrated**: soft circles drawn with
`blend: lighter`/`screen` bloom past their radius (as they do on the real
canvas), so `coverage` tracks what the audience sees instead of under-reporting
glow-heavy scenes by an order of magnitude.

Known approximations (deliberate): trails and ghosting are not sampled, text ink
is estimated from font size × string length. Good enough to perceive
composition, focus, balance, and motion — not a substitute for a human (or VLM)
judgement of beauty.

**Motion comes in both units.** `motion[].meanSpeed` / `maxSpeed` are px per
second at the perceived size; `meanSpeedVp` / `maxSpeedVp` are the same speeds
in viewport units per second (fractions of `min(w,h)` — the unit specs are
authored in), which do not change with the preview size; `1.0` crosses the
short side of the screen every second. `moving` is judged in viewport units,
so it gives the same answer at every size. Each layer also carries `heading` (screen degrees: 0 right, 90 down) and
`headingSpread` (0 = a conveyor, everything moving the same way — the
"screen-wipe" to avoid; 1 = scattered). Sampling a centroid over time gives the
WRONG sign for a wrapping full-viewport scatter, which is why heading is
reported directly.

**Colour is its own channel.** `perceiveScene(...).colour` and
`diffScenes(...).colour` carry the hue / saturation / warmth (red minus blue,
−1 cold … 1 warm) of the alpha × area weighted sprite mass and of the
background plate. Each sprite counts by the ink it lays down (scaled by its
layer's `transform.scale`), so a thin line adds a sliver of colour however
long it is, and a label counts by its whole line of glyphs. Judge "warmer / cooler" on `colour.warmthDelta`, not on
`meanLuminance` — plausible cool tones weigh MORE under luma than the reds they
replace, so a calming edit pushes luminance up. `diffScenes` also reports a
`motion` channel (overall and per-layer speed deltas with headings) and
advises at the diff's own viewport, so its `advisories.added/removed` agree
with `adviseSpec` at that size.

## Sequence envelope (`idle-sequence`)

A second top-level format that composes multiple SaverSpecs into a sequenced
timeline. Discriminated from SaverSpec by `format: 'idle-sequence'`.

```jsonc
{
  "format": "idle-sequence",
  "schemaVersion": 1,
  "id": "my-sequence",
  "label": "My Sequence",
  "seed": 42,           // optional; forwarded to children without their own seed
  "loop": false,
  "sync": "mount",      // optional; 'mount' (default) or 'epoch' — see **Sync**
  "bed": { /* SaverSpec */ },  // optional; the ground under every segment — see **Bed**
  "finish": { "grain": 0.4 },  // optional; one print pass over the composed frame — see `finish` above
  "segments": [
    { "key": "intro",  "scene": { /* SaverSpec */ }, "duration": 5000 },
    { "key": "main",   "scene": { /* SaverSpec */ }, "duration": 10000, "advance": "auto" },
    { "key": "outro",  "scene": { /* SaverSpec */ } }  // durationless: holds forever
  ]
}
```

**Segments:** 1–24 segments, each carrying an unmodified SaverSpec. Keys must
be unique. Duration is in milliseconds (minimum 1000 ms for flash safety). Only
the final segment may omit duration (holds indefinitely).

**Unknown fields** on the envelope, a segment or a transition are ignored with
an `unknown-property` warning, as they are in a scene (a warning, never an
error, so a stored sequence keeps loading). The exception is `text` on a
non-`morph` transition, which is invalid and reported as an error. A scene
field written one level too high, such
as `motionIntensity` on the envelope or `ghosting` on a segment, does nothing
there: it belongs inside each segment's `scene`, or in the `bed`.

**Advance mode:** `auto` (default) and `either` advance on the timer. `input`
makes a timed segment **hold** at the end of its `duration` until a
`sequence.segment` steer releases it — the clicker (see Steering below). The
held scene keeps animating (its `localT` keeps growing), so a slide waiting for
the presenter never freezes. A durationless final segment holds regardless of
`advance`. **Native:** tvOS holds the same way and takes the
`sequence.segment` cue, including a kept cue when a screen mounts.

**Transitions:** `{ type: 'cut' }` (default) performs a hard switch.
`{ type: 'morph', dur: number, text?: 'step' | 'crossfade' | 'dip' }` interpolates
**numbers and hex colours** (colour, alpha, pulse, `reveal.progress`, …) over
`dur` ms when crossing into the next segment; **every other value — strings,
and `textBlock.text` above all — switches on the first morph frame** under
the default `text: 'step'`. A caption change therefore does not cross-fade
under a plain morph: fade text via its colour (glide it into the background
and back), via `reveal.progress` — or declare **`text: 'crossfade'`**, which
draws each `text` / `textBlock` layer whose string(s) differ between the two
segments **twice** for the window: the outgoing words at alpha `1 − k` under
the incoming at `k`, where `k` is the morph's eased progress, both in the
lerped frame's paint (colour, `opacity` and layer alpha glide as usual). Only
the differing text layers cost a second draw, and only for `dur`; layers
whose words match, and every non-text layer, are untouched. It is an
internal paint pass, not a spec field — no `opacity` appears on the `text`
sprite. **`text: 'dip'`** draws the same two passes one after the other
instead: the outgoing words fade out over the first half of the morph
(alpha `1 − 2k`) and the incoming fade in over the second (`2k − 1`), so two
captions never overlap — the right choice when the words sit in the same
place. `text` is a morph option only (a `fade` already cross-fades whole
frames; a `cut` has no window) and the validator rejects it elsewhere.
**Default `step` is today's behaviour byte for byte** — the sequence
baseline pins it — and a flip to `crossfade` by default would be a major
change, with the baseline regenerated. **Native:** tvOS lerps the two
segments frame by frame on the chain root's seed and honours `text`. Morph requires structurally
identical adjacent segments (same `structuralSignature`); if they differ, the
engine falls back to cut and the validator emits a `morph-structural-mismatch`
warning that names the fields that differ (e.g. `layers[2].layout.type: grid →
list`; the first three, then a count of the rest). When the segments are structural twins whose only differences are
values morph steps (a text-only change), the morph runs but every frame of it
shows the incoming segment — it reads as a cut — and the validator emits a
`morph-nothing-morphable` warning (never an error; stored sequences stay
valid) — unless the transition declared `text: 'crossfade'` or `'dip'` and the words
differ, in which case the words are the thing that morphs and the warning is
withheld. During a morph, entity placement inherits the outgoing segment's
seed — the incoming segment's own seed is unused. `dur` must be between 200
and 5000 ms.

`{ type: 'fade', dur: number }` is the general cross-fade, for segments that
have nothing in common: the outgoing segment stays alive on a canvas of its
own for `dur` ms and is composited over the incoming one at
`1 − easeSmooth(localT / dur)`, so both keep animating through the window. The
outgoing segment renders at `duration + localT` — it continues rather than
freezing (and if it was an `advance: 'input'` hold, it resumes from its
`duration`, not from wherever the hold had reached). A fade is always from the
previous segment in the list; under `loop: true` the **last** segment's `fade`
is the wrap's transition into segment 0. It works through the clicker too — a
`sequence.segment` steer lands at `localT` 0 of the fade. Same `dur` bounds
as morph, no structural requirement, and a fade only smooths luminance, so the
flash gate is untouched; it is the remedy for a `boundary-luminance-jump`
advisory. **Tier gate:** two live segments for `dur` is over the budget of the
lowest tiers, so a host on the `basic` (canvas2d only) or `minimal` capability
tier — passed as `capabilityTier` on the `SequenceMountContext`, the tier
`computeTier` from `@idle-screens/capabilities` reports — renders `fade` as
`cut`; absent ⇒ fade enabled. `adviseSequence` says so once per sequence with
the informational `fade-degrades-on-low-tier`. **Native:** tvOS cross-fades
over `dur` on every tier (capped at 0.4 s on the pre-4K boxes); the
transition is the outgoing segment's, as here.

`{ type: 'wipe', dur, shape?, origin?, angle?, feather? }` reveals the
incoming segment through a moving edge instead of a dissolve: `shape:
'circle'` (default) is an iris opening from `origin` (`{x, y}` 0..1,
default the centre) until it clears the farthest corner; `'line'` sweeps a
straight edge along `angle` degrees (0 = left to right, 90 = top to
bottom). `feather` (0..1, default 0.08) is the edge's softness, as a
fraction of the distance it travels. It runs on `fade`'s machinery — both
segments live on canvases of their own for `dur`, each composited through
the edge's mask — with the same `dur` bounds, the same tier gate (`basic` /
`minimal` hosts cut, and `fade-degrades-on-low-tier` counts wipes), and the
same answer to `boundary-luminance-jump`: every pixel changes once, a
spatial ramp, never a flash. `text` is a morph option and is rejected on a
wipe. **Native:** rendered (the same edge, eased the same way).

**Wrap morph:** under `loop: true` a morph declared on the **last** segment
is ignored at the wrap — the lap cuts back to segment 0, and every stored
sequence expects that. `wrapMorph: true` on the envelope honours it: the lap
morphs back into segment 0 (from the second lap on; the first mount at
`T = 0` is not a wrap). It takes effect only when the whole lap is **one
morph chain** — every segment morphs into the next and the last is a
structural twin of the first — so every lap keeps the chain root's seed and
entity placement; otherwise it is still a cut and the validator warns
`wrap-morph-inactive` with the reason. With it, a looping ident is a closed
cycle of poses. A clicker jump to segment 0 (a `sequence.segment` steer)
still cuts — it arrives from wherever the presenter was, not from the last
segment. **Native:** rendered.

**Timelines in segments:** a segment's scene may carry a `timeline`; it runs
on the segment's `localT`. A morph resolves each side on its own clock — the
outgoing segment at `duration + localT`, the incoming at `localT` — and lerps
the results, so a looping timeline keeps cycling through the morph. The
retained steers follow the steering rule on both ends (a steer the outgoing
timeline has already taken back stays taken back), and a layer `opacity` or
`transform` present on only one end glides from its identity (opacity 1,
no transform) instead of stepping.

**Time mapping:** global clock `T` maps to `(segmentIndex, localT)` via prefix
sums of durations. Half-open segments: `[start, start+duration)`. With
`loop: true`, `T` wraps at the sum of all durations (loop is incompatible with
a durationless final segment). An unreleased `advance: 'input'` hold blocks the
wrap; after a wrap every hold is armed again.

**Sync:** `sync` names what the sequence clock is anchored to. `mount`
(the default, and today's behaviour for every stored sequence) starts `T` at
0 when the viewer mounts — every joiner sees segment 0, which is what makes a
pre-roll a pre-roll. `epoch` lets the host seed the clock: the viewer passes
`sequenceBaseT` (ms already elapsed on the shared clock — idlescreens.com
passes `Date.now() − scene.epoch`) on the mount context
(`SequenceMountContext`, a `SaverContext` plus that one field), and the
instance starts at that `T` instead of 0, so every screen in a room resolves
the same segment. The trade-off: a viewer joining an `epoch` sequence lands
**mid-loop**, wherever the room is; `mount` keeps pre-roll semantics. Holds
are the same under both — `advance: 'input'` is armed for every viewer, so a
late joiner whose seeded clock is already past an unreleased hold lands **on**
the held segment (still animating), not past it, and the clicker releases it
from there. `epoch` without a `sequenceBaseT` starts at 0 (a host that does
not pass the hint loses nothing). **Native:** tvOS seeds the clock from the
channel epoch, as the site does; a client that anchors at its own mount
behaves as `mount`. The default is never flipped: pre-roll depends on `mount`.

**Bed:** `bed` is one SaverSpec drawn **under every segment on the
sequence's global clock** — the ground that does not reset. Every segment still
starts at its own `localT` 0 (builds replay, `emit` phases and `reveal.speed`
key off segment time exactly as before), but the bed's `T` runs from mount (or
from `sequenceBaseT` under `sync: 'epoch'`) straight through every boundary,
and a `sequence.segment` steer displaces the *segments'* clock only — the
clicker rewinds a slide, never the bed. That is the fix for the boundary
rewind every ambient reviewer flagged: put the motion that must be continuous
(the drifting field, the runner-orb, the slow gradient) in the bed and the
slide content in the segments. Rules:

- **The bed owns the ground.** Segments render over it *transparently*: a
  segment's `background` is never painted while a bed exists (the validator
  warns `bed-hides-segment-background` on each segment that declares one), and
  a segment's `ghosting` is ignored (a smear needs an opaque ground to decay
  into; the bed may declare its own `ghosting`, and it works as usual). A
  segment's ink composites over the bed with its own `blend`/`alpha`.
- **Clock:** bed at `T`, segment at `localT`, in the same frame. Under
  `loop: true` the bed does not wrap with the segments — it keeps counting.
- **Steering:** `bed.<path>` routes to the bed with the prefix stripped
  (`setParam("bed.field.sprite.color", …)`, `bed.ghosting`, …);
  `sequenceSteerablePaths(seq)` lists them. Without a bed, `bed.*` reaches the
  segments unchanged, so a layer keyed `bed` keeps working. Bed steers are
  not part of the retained segment track — the bed is never re-created.
- **Seed:** the bed uses its own `seed`, else `seq.seed + 24` (past every
  segment's `seq.seed + index`, so it never shares a stream with segment 0 and
  adding a segment does not re-seat it).
- **Perf accounting:** the bed is live alongside whichever segment is up, so
  its entities count **together with the largest segment's** toward the 800
  cap (`validateSequence` errors on `bed` when the sum is over) and toward the
  manifest's `costTier`. A `fade` over a bed puts both segments on canvases of
  their own for `dur` (incoming at k, outgoing at 1 − k, both over the bed):
  three live instances on the lowest tier, which is why fade is tier-gated.
- **Perception:** `perceiveSequenceFrame(seq, T)` composes bed + segment (see
  the perception API above). Bed and segments are assumed to share `units` /
  `referenceViewport`.
- **Native:** tvOS draws the bed under every segment on the sequence clock,
  as the web does. A client without bed support shows each segment's own
  background, so a sequence with a bed should still carry sensible ones.
- **Not a default.** The "cheap form" — rendering a morph chain's root child at
  `T − segmentStart(chainRoot)` so twins keep one continuous clock — is **not**
  implemented and never will be as a default: stored morph-chained sequences
  pin their per-segment `t = 0` frames (`sequence-baseline.test.ts`). A bed is
  the supported way to keep motion continuous across segments; if a per-segment
  `timebase: 'sequence'` is ever wanted it will be opt-in, after this.

Absent `bed` ⇒ the code path is byte for byte what it was (the sequence
baseline proves it): every segment paints its own ground.

**Compilation:** `compileSequence()` returns an ordinary `SaverPlugin` — the
viewer needs zero changes (a host that wants `sync: 'epoch'` passes a
`SequenceMountContext`; a plain `SaverContext` still mounts). All children
share a single canvas; only the active segment's `SpecInstance` is alive at
any time — plus the `bed`'s, when one is declared, and for the `dur` of a
`fade` the outgoing segment on an offscreen canvas of its own. `workerReady`
is `false` (the worker compile-hook does not dispatch sequences).

**Steering:** segment switching uses the `sequence.segment` delta path via
`applyTrack` (`setParam("sequence.segment", n)` over MCP). The
`SequenceInstance` intercepts this path before delegation, and `bed.<path>`
deltas go to the bed (see **Bed**); every other delta
is forwarded to the active segment's `applyTrack` **and retained** (last wins
per path, merged across calls). Segment instances are created lazily and
disposed at each boundary, so the retained set is re-applied to every segment
as it comes up: **a steer persists across segment changes and lands on the
segment that owns the path.** `bars.sprite.values` steered while the title
slide is up takes effect the moment the chart slide appears (by timer or by
clicker), and stays if the show leaves and returns; on segments without a
`bars` key the delta is simply a no-op, as is any delta whose value does not
validate on that particular segment (the rest of the set still applies). A
morph's two lerp endpoints carry the retained set too, so a steered colour
rides through the glide instead of vanishing for `dur` — but a steer that
lands while the morph itself is in progress takes effect immediately rather
than gliding over its own `dur`, since the morph's cross-fade is already the
active transition on that child. Pinned by `sequence.test.ts` →
"SequenceInstance — retained track".

The steer **moves the clock, not the frame**: it displaces the timeline so the
target segment starts at its own `localT` 0 (its `life.enter` build replays)
and then runs on the timer from there — the next animation frame resolves to
the same segment instead of snapping back to the wall clock. A steer to
segment `n` also counts as the presenter clicking past every `advance: 'input'`
hold before `n`; holds at and after `n` stay armed, so steering backwards
re-arms the ones in between. This is the whole clicker: a deck is a sequence
whose slides carry `advance: 'input'`, and "next" is one `setParam`. Pinned by
`sequence.test.ts` → "sequence.segment steering is sticky" and
"advance: 'input' holds until released".

**Seed:** `seq.seed` is forwarded to children that lack a scene-level seed
(offset by segment index for independence). Children with their own seed are
unaffected.

**Hot-swapping a republished sequence:** the instance `compileSequence().mount()`
returns is a `SequenceSaverInstance` with `hotSwapSequence(next): boolean`
(feature-detect with `hasHotSwapSequence(inst)`; an older engine's instance
has no such method). When the republished sequence is
`sequenceSwapCompatible` with the running one — the same number of
segments, every segment's scene a structural twin (`structuralSignature`) of
its counterpart with the same render seed, a `bed` on both sides or neither
(twins, same seed), the same `loop` and `sync`, and the same `duration`,
`advance` and `transition` on every segment — the swap happens in place:
every live segment child and the bed take their new scene, the clock, the
active segment, every released hold and the retained track stay exactly
where they were (steered paint is re-applied on top of the republished
scene), and the next frame resolves to the same `(segment, localT)` with
every entity where it was a frame ago. Paint is free: words, colours,
`background`, ids, labels, segment keys. A structural edit (a layer added,
a count or motion changed, a layer's `alpha` range — baked per entity at
build time, like `size`), a timing edit (a duration — it would move every
later boundary under a clock that keeps running — an `advance`, a
transition's type or `dur`), a seed, `loop` or `sync` change, or a bed added
or removed returns `false` and changes nothing; the host remounts then, as
it always has. idle-server's viewer wires this so a mid-talk caption fix does
not send every screen in the room back to segment 0. Pinned by
`sequence.test.ts` → "SequenceInstance — hotSwapSequence".

## Examples

Shipped working specs (also exposed as `EXAMPLE_SPECS` /
`SCHEMA_EXAMPLES`): `aquarium`, `rain`, `snowfall`, `lanterns`, `sakura`,
`dev-dashboard`, `orrery`, `constellation`, `comets`, plus the v1-ceiling
showcases — `aurora` (wander + coherence + ghosting + pulse.wave),
`warp-tunnel` (warp + streaks), `polygons` (chain links + heavy ghosting),
`matrix-rain` (grid layout + glyph cycle + ghosting), and `procession`
(path + layer-parented orbit + life staging + ring/rect sprites);
`nostalghia-candle` and `haiku` (restraint and text); and the 2026-09 trio —
`pings` (emit + grow + ease: one event at a time), `facets` (polygon, stroke
and feathered rect) and `relay-board` (list layout + bar: a chart in five
layers); and `lobby-talk` (one screen of a quarter-in-review, every text
layer `role: "read"`, zero advisories — readable copy over additive
atmosphere); and `thermal-field` (a `field` background in six riso inks,
`quantize: 6`, warped and drifting, under a handful of screened motes, with
a grain-and-dither `finish` — the ground is the piece and the paper shows); and
`ink-tide` (the motion vocabulary in one scene: a pen line that draws itself
on with `stroke.draw` eased `out` and erases eased `in`, a boat that `rock`s on
a clock, and a caption that lifts in with `reveal.rise` — its rock period
divides the 30 s lap, so `loop-seam` stays quiet). And `wiring`
(`links` in `pairs` mode with `flow`, and `info.tags` for `focus`). See [`src/examples/`](./src/examples/). The dashboard exercises the
static/HUD subset at scale (34 layers of keyed, positioned text).
