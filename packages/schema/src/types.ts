/**
 * Declarative, agent-authorable saver format. A `SaverSpec` describes a saver as DATA
 * (no code), which `compileSaver` turns into a seeded, deterministic, flash-safe
 * SaverPlugin. It models the "drifting sprite field" family that covers most classic
 * savers (fish, toasters, DVD, rain, messages): a static background plus one or more
 * layers of entities that move.
 *
 * SAFETY INVARIANT: there is deliberately NO full-field strobe/flash primitive — the
 * background is static and entities are bounded sprites — so a compiled spec cannot
 * produce photosensitive flashing by construction (proven by sampling a compiled spec
 * through @idle-screens/validator).
 */
export const SCHEMA_VERSION = 1 as const;

export interface SaverSpec {
  schemaVersion: 1;
  id: string;
  label: string;
  /** Deterministic seed; falls back to the host's SaverContext.seed. */
  seed?: number;
  background?: BackgroundSpec;
  layers: LayerSpec[];
  motionIntensity?: 'calm' | 'moderate' | 'energetic';
  /**
   * Declared density intent. `sparse` says the emptiness is the point (one
   * mark on a dark ground, long silences): `adviseSpec` withholds
   * `sparse-scene`, and scorers that gate on coverage should read this before
   * calling a faithful scene broken. `dense` withholds `dense-scene` the same
   * way. Either declaration is checked against the measured coverage and a
   * `density-mismatch` advisory fires when the scene contradicts it. Omitted
   * means `normal`. A hint only — it changes no pixel.
   */
  density?: 'sparse' | 'normal' | 'dense';
  /**
   * Frame persistence (0..1, capped at LIMITS.maxGhosting). Instead of fully clearing,
   * each frame the background is painted at reduced alpha so moving entities leave
   * decaying after-images (Mystify smears, long-exposure light). Inherently
   * flash-safe: ghosting can only smooth luminance changes, never sharpen them.
   * `renderFrame(t)` stays deterministic for seeks via a fixed-step warm-up replay.
   */
  ghosting?: number;
  /**
   * The print finish — grain and a dither screen composited over the
   * finished frame as the last step of every render. See `FinishSpec`.
   * Absent ⇒ the frame is presented exactly as drawn.
   */
  finish?: FinishSpec;
  /**
   * Authored keyframes on the scene's own clock — see `Timeline`. Absent ⇒
   * the scene is exactly what it was before the field existed. **Native:**
   * ignored ⇒ the base spec (author it as the piece's rest state).
   */
  timeline?: Timeline;
  /** Named layer groups — see `LayerGroup`. Absent ⇒ no layer is grouped (today's behaviour). */
  groups?: Record<string, LayerGroup>;
  /** Dimensional unit system. 'viewport' (default) = all sizes/speeds/distances are fractions of min(w,h). */
  units?: 'viewport' | 'px';
  /**
   * Resolution at which this spec was designed. Density scaling kicks in above this
   * threshold: entity counts scale by min(w,h) / referenceViewport. Default: 1080.
   * Set to your design resolution so a spec authored at 4K doesn't over-densify.
   */
  referenceViewport?: number;
}

/**
 * A print finish over the finished frame: `grain` (0..1) screens a seeded
 * zero-mean noise tile at up to 35 % alpha; `dither` (0..1) screens an 8×8
 * ordered Bayer tile at up to 25 % — a stylistic screen, not per-pixel
 * dithering of the image. Both composite with a symmetric blend (`overlay`)
 * so the frame's mean luminance is unchanged: flash-safe by construction,
 * and invisible to `luminanceGrid`. The grain tile is generated once per
 * mount from the spec seed and sits still; `animate: true` steps its offset
 * deterministically from the frame's time bucket (12 Hz), never randomly —
 * ignored on the `basic` / `minimal` capability tiers (static tile). The
 * finish is applied on a presentation canvas, never fed back into
 * `ghosting`'s persistence. `grain` and `dither` are numeric paint paths
 * (`finish.grain`) and glide.
 */
export interface FinishSpec {
  grain?: number;
  dither?: number;
  animate?: boolean;
}

export type BackgroundSpec =
  | { type: 'solid'; color: string }
  | { type: 'gradient'; stops: GradientStop[]; band?: BandSpec; drift?: BackgroundDrift }
  | FieldBackground;

/**
 * A scalar-field background: seeded, warped value noise quantised into
 * `bands` — thermal maps, contour terrain, sonar landmasses, riso washes.
 * Pure in `(x, y, t, seed)`: the renderer paints it as a low-res raster
 * (short side 96 px; 48 on the `basic` / `minimal` tiers) scaled to the
 * canvas, recomputed once per 100 ms bucket while drifting and once ever
 * otherwise, and the perception grid samples the same function directly.
 * The sampler uses its own hash, never the entity RNG, so adding a field to
 * a spec leaves every entity where it was.
 */
export interface FieldBackground {
  type: 'field';
  /** Noise features across the short side, 0.5..8 (LIMITS.minFieldScale / maxFieldScale). */
  scale: number;
  /** Octaves of detail, integer 1..4 (default 2). */
  octaves?: number;
  /** Domain-warp amount 0..1 (default 0) — folds round blobs into smeared contours. */
  warp?: number;
  /**
   * Levels to posterise the field into, integer 2..8, or 0 for smooth
   * interpolation between bands (Aura, Mist). Default `bands.length`: one
   * hard band per level.
   */
  quantize?: number;
  /** 2..8 hex colours, darkest-to-lightest or whatever ramp the look wants. */
  bands: string[];
  /** Slow domain travel — the field's "animate". Period floored at 10 s (flash guard). */
  drift?: FieldDrift;
  /** Field seed; defaults to the spec seed. Independent of the entity stream. */
  seed?: number;
}

/** Slow travel of a field's sample domain: a circle of radius `amount` feature units per `period`. */
export interface FieldDrift {
  /** Full loop period in ms. Floor: LIMITS.minDriftPeriod (10 s) — the flash guard. */
  period: number;
  /** Radius of the domain travel in feature units, 0..1. Default 0.3. */
  amount?: number;
}

/** A vertical gradient stop (`at` 0 = top, 1 = bottom). */
export interface GradientStop {
  at: number;
  color: string;
}

/** An optional solid band at the bottom (e.g. an aquarium seafloor). */
export interface BandSpec {
  color: string;
  /** Band height — px or a viewport fraction, per the spec's `units`. */
  height: number;
}

/** Slow oscillation of gradient stop positions — makes the background feel alive. */
export interface BackgroundDrift {
  /** Full cycle period in ms. Floor: LIMITS.minDriftPeriod (10 s). */
  period: number;
  /** How far stops shift (fraction of the 0..1 range). Default 0.15, max 0.3. */
  amount?: number;
}

/**
 * A paint-level transform applied to a whole layer at draw time, about the
 * viewport centre: translate by (`x`, `y`) in `min(w, h)` units, rotate by
 * `rotate` degrees, scale by `scale` (× `scaleX` horizontally, × `scaleY`
 * vertically — `scaleX` toward 0 reads as a turn about the vertical axis). Kept out of the
 * structural signature, so it glides under steering, a `timeline` key or a
 * `morph` — a camera for timed pieces, a slow drift for ambient ones. Every
 * field optional; an empty transform is the identity. **Native:** ignored ⇒
 * identity.
 */
export interface LayerTransform {
  x?: number;
  y?: number;
  scale?: number;
  scaleX?: number;
  /**
   * Extra vertical scale, × `scale` (default 1; ±8, negative flips upside
   * down). With `scaleX` it squashes and stretches: wide-and-short on a
   * landing, narrow-and-tall on take-off.
   */
  scaleY?: number;
  rotate?: number;
  /**
   * What `scale` / `scaleX` / `scaleY` / `rotate` turn about. `'viewport'` (default) is
   * the viewport centre — a camera move. `'anchor'` is the layer's own
   * `position` point (with `dx`/`dy`; for a `list`/`table` layout, the block's
   * anchor; without `position`, the centre of its `region`) — a slam word
   * punches in place, on every aspect. Group transforms always turn about the
   * viewport centre. **Native:** ignored with the rest of `transform`.
   */
  origin?: 'viewport' | 'anchor';
}

/**
 * A named set of layers painted through one shared `transform` and
 * `opacity` (`SaverSpec.groups`, joined by `LayerSpec.group`): the group's
 * transform wraps each member's own (it turns about the viewport centre, a
 * camera), and its opacity multiplies theirs. Paint — outside the structural
 * signature — so a steer (`groups.<name>.transform.scale`), a `timeline` key
 * or a `morph` glides a whole multi-layer subject as one thing. **Native:**
 * ignored ⇒ identity, opacity 1.
 */
export interface LayerGroup {
  transform?: LayerTransform;
  opacity?: number;
}

/** One authored key of a `Timeline`: at scene time `t` (ms), glide `path` to `value` over `dur` ms. */
export interface TimelineKey {
  /** Scene time in ms (the instance's own clock — a sequence segment's `localT`). */
  t: number;
  /** A steering path (`layers.0.sprite.color`, `key.sprite.color`, `background.stops.1.color`, …). It must already exist on the spec, as for `setParam`. */
  path: string;
  /** The target value; the key must still validate when applied. */
  value: unknown;
  /** Default `smooth`. See `GlideEase`. */
  ease?: GlideEase;
  /** Glide length in ms, starting at `t`. Default 1000 (as live steering); 0 = a cut. */
  dur?: number;
}

/**
 * How a glide moves between its two values. `smooth` (default) starts and
 * ends at rest; `linear` is constant speed; `step` holds, then switches at
 * the glide's end. `in` accelerates from rest and arrives at speed (a
 * departure); `out` leaves at speed and decelerates into place (an
 * arrival); `spring` is a critically damped spring — a fast start that
 * settles with no overshoot, so every value stays between its two ends.
 * Every ease is monotone, so a glide never leaves the range its endpoints
 * bound. **Native:** an ease it does not know reads as `smooth`.
 */
export type GlideEase = 'step' | 'linear' | 'smooth' | 'in' | 'out' | 'spring';

/**
 * Authored change on the scene's own clock — keyframes. A scene without a
 * timeline is unchanged (ambient, today's behaviour); with one, each key
 * glides its path at its time, and the scene can loop. Distinct from the
 * channel's live `track`, whose `t` is a wall-clock stamp: live steering still
 * layers on top, and a steer on a path the timeline animates holds until that
 * path's next key.
 */
export interface Timeline {
  /** Repeat every `duration` ms. A looping path's value before its first key is its last key's value (the loop wraps). */
  loop?: boolean;
  /** Loop length in ms; required with `loop`, and at least the latest key's `t`. */
  duration?: number;
  keys: TimelineKey[];
}

/** Dashes that travel a link — see `links.flow`. */
export interface LinkFlow {
  /** Travel per second, in the spec's units. Negative runs from the end to the start. */
  speed: number;
  /** Start of one dash to the start of the next. At most 2 dashes may pass a point each second. */
  spacing: number;
  /** Dash length. Default: a quarter of `spacing`. */
  length?: number;
  /** Default: twice the link's width. */
  width?: number;
  /** Default: the link's colour. */
  color?: string;
  /** Default 1. */
  alpha?: number;
}

/** What one entity stands for — see `LayerSpec.info`. */
export interface LayerInfo {
  /** Short name, up to 120 characters. */
  title: string;
  /** A sentence or two, up to 400 characters. */
  detail?: string;
  /** Where to go for more: `https://…` or a root-relative `/path`. A host decides whether to follow it; nothing here does. */
  href?: string;
  /** Names this mark shares with others, for `focus(tag)`: everything without the tag dims. */
  tags?: string[];
}

export interface LayerSpec {
  count: number;
  sprite: SpriteSpec;
  /** Sprite size range in px (font size for emoji/text; ignored for circle). */
  size?: [number, number];
  motion: MotionSpec;
  /** Wrap around the opposite edge when leaving the viewport. Default true. */
  wrap?: boolean;
  /** Flip the sprite horizontally to face its heading. Default false. */
  flip?: boolean;
  /** Per-entity opacity range, both 0..1. Default [1,1]. */
  alpha?: [number, number];
  /**
   * Compositing for this layer. 'lighter' = additive (glow stacking); 'screen' =
   * gentler additive for pale backgrounds; 'multiply' = darkening (shadows,
   * silhouettes). Default source-over. None of these can strobe.
   */
  blend?: 'lighter' | 'screen' | 'multiply';
  /**
   * Fractional spawn window (0 = left/top, 1 = right/bottom). Constrains where
   * entities are PLACED, not where they may travel. Default full viewport.
   */
  region?: { x?: [number, number]; y?: [number, number] };
  /**
   * Sinusoidal opacity breathing (`amp: 0` is none). SAFETY: amp is capped (LIMITS.maxPulseAmp),
   * period has a floor (LIMITS.minPulsePeriod — max 2 Hz), and every entity gets
   * its own seeded phase, so a layer can never strobe in unison. Effective alpha
   * is clamped to 0..1.
   *
   * `wave` derives each entity's phase from its spawn position instead of a seeded
   * draw, turning independent breathing into a traveling wave across the field
   * (ripples, wind through grass). `wavelength` is dimensional (px or viewport
   * units); `angle` is the propagation direction in degrees (0 = rightward,
   * default 0). Still flash-safe: neighbors are out of phase by construction.
   */
  pulse?: { amp: number; period: number; wave?: { wavelength: number; angle?: number } };
  /**
   * Per-entity rotation speed in degrees/sec (positive = clockwise).
   * Each entity gets a seeded starting angle. Composes with any motion type.
   * A scalar applies one speed to every entity; a `[min, max]` range gives each
   * entity a seeded speed within the range (like `speed`/`alpha`) — confetti,
   * tumbling debris, foliage. Existing scalar specs are unaffected (the range
   * form draws one extra seeded value, only when present).
   */
  spin?: number | [number, number];
  /**
   * Static per-entity rotation in degrees (positive = clockwise), ±360. A
   * scalar turns every entity the same way; a `[min, max]` range gives each
   * entity a seeded angle — thrown blades, scattered glyphs, a tilted grid.
   * Composes with `spin` (added to its seeded start angle). Note that `spin:
   * [0, 0]` does NOT do this: a zero spin speed renders at angle 0, its
   * seeded phase unused. Structural (baked into entities). The range form
   * draws one seeded value per entity, only when declared, so existing
   * specs keep identical streams.
   */
  rotate?: number | [number, number];
  /**
   * Sinusoidal size breathing, parallel to `pulse` for opacity. `amp` is a
   * fraction of base size (0.3 = ±30 %). `period` in ms with the same
   * flash-safety floor as pulse. Per-entity seeded phase.
   */
  grow?: { amp: number; period: number };
  /**
   * Addressable name for this layer. Enables `setParam` to use `key.field` paths
   * instead of `layers.N.field` indices. Also makes specs self-documenting.
   */
  key?: string;
  /**
   * What the layer's entities stand for, for a host that lets a person point at
   * them (a dashboard, a heads-up display): see `LayerInfo`. One object speaks
   * for every entity; an array is read in entity order, like `list` strings, and
   * an entity past its end has none. Data only: it draws nothing, is never part
   * of the structural signature (so new data does not re-seed the layer), and
   * a host that does not ask (`hitTest`) never sees it. **Native:** ignored.
   */
  info?: LayerInfo | LayerInfo[];
  /**
   * Exact fractional position {x, y} for a single entity (0 = left/top, 1 = right/bottom).
   * Only valid when `count` is 1 — or, with a `list` / `table` layout, as the
   * top-left anchor of the whole block. Overrides `region` scatter placement.
   */
  position?: {
    x: number;
    y: number;
    /**
     * An offset from `x`/`y` in `min(w, h)` units (px under `units: 'px'`).
     * `x`/`y` are fractions of width and height while every size is a fraction
     * of `min(w, h)`, so parts placed at computed fractions only register at
     * the aspect they were computed for; anchor on a shared fraction (the
     * centre is the only aspect-safe one) and offset in size units instead.
     * Placement, like `x`/`y` (structural). Absent ⇒ 0. **Native:** tvOS
     * ignores the offset until it reads the field.
     */
    dx?: number;
    dy?: number;
  };
  /**
   * Paint-level layer opacity, 0..1 (default 1): multiplies the per-entity
   * `alpha` and the `life` envelope at draw time. Unlike `alpha` (a range baked
   * into every entity at build), it is **paint** — kept out of the structural
   * signature — so `setParam`, a `timeline` key or a sequence `morph` glides it
   * instead of re-seeding the layer. **Native:** ignored ⇒ 1.
   */
  opacity?: number;
  /** Paint-level transform of the whole layer — see `LayerTransform`. */
  transform?: LayerTransform;
  /** The name of a `SaverSpec.groups` entry this layer is painted through (see `LayerGroup`). */
  group?: string;
  /**
   * Inter-entity links. `mode` picks the wiring:
   * - 'nearest' (default): each entity's k nearest neighbors within maxDist.
   * - 'chain': entities connected in order (0-1-2-…) — Mystify polygons, string
   *   art. Ignores k/maxDist; `closed` joins the last entity back to the first.
   * - 'random': a fixed golden-ratio-stride wiring (k partners per entity,
   *   deterministic, no RNG draws) — breaks the crystalline k-nearest look.
   * `falloff` fades link alpha with distance/maxDist, killing pop-in at the cutoff.
   * - 'pairs': exactly the edges listed in `pairs`, each `[from, to]` as entity
   *   indices — a wiring diagram. With `to` (another layer's `key`) the second
   *   index counts in that layer, so links run between layers.
   * `k` and `maxDist` are required for 'nearest' and 'random'; 'chain' needs
   * neither, except `maxDist` when `falloff` is set (it is the fade distance).
   * Capped at LIMITS.maxLinksK. Layer count must be <= LIMITS.maxLinkLayerCount when set.
   */
  links?: {
    k?: number;
    maxDist?: number;
    color?: string;
    alpha?: number;
    width?: number;
    mode?: 'nearest' | 'chain' | 'random' | 'pairs';
    falloff?: boolean;
    closed?: boolean;
    /** `pairs` mode: the edges, `[from, to]`. An index past a layer's end is skipped. */
    pairs?: [number, number][];
    /** `pairs` mode: the `key` of the layer the second index counts in. Default: this layer. */
    to?: string;
    /** 'x' leaves and arrives horizontally, 'y' vertically (an S-curve). Default 'line'. */
    curve?: 'line' | 'x' | 'y';
    /** Dashes travelling along each link, from its start to its end: traffic. */
    flow?: LinkFlow;
  };
  /**
   * Afterglow trail behind moving entities. Samples past positions analytically
   * (no state, fully deterministic). `length` in ms, `fade` 0..1 (default 1 = full fade).
   */
  trail?: { length: number; fade?: number };
  /**
   * Grid placement instead of random scatter: entities fill cells row-major within
   * `region`. `columns` defaults to an aspect-fit square-ish grid; `jitter` (0..1,
   * scalar or per-axis) offsets each entity within its cell by a seeded fraction of
   * the cell size — `{ y: 1 }` keeps columns crisp while scattering vertically
   * (Matrix rain). Unlocks column effects, LED walls, mosaics, uniform dot fields.
   */
  layout?:
    | { type: 'grid'; columns?: number; jitter?: number | { x?: number; y?: number } }
    /**
     * Data layouts — entities in READING ORDER, no scatter. `list` stacks them
     * in one column `gap` apart (viewport units of min(w,h), default 0.06;
     * `{y}` alone also works — a list has no columns, so `x` does nothing);
     * `table` fills `columns` row-major with `gap` `{x, y}` (one number = both).
     * Text and emoji sprites take `strings[i]` / `glyphs[i]` in order instead of
     * a seeded pick, and palette `colors[i]` likewise, so N labels or N bars are
     * ONE layer. `position` (with any count) is the block's top-left anchor;
     * without it the block is centred in `region`.
     */
    | { type: 'list'; gap?: number | { x?: number; y?: number } }
    | { type: 'table'; columns: number; gap?: number | { x?: number; y?: number } };
  /**
   * Layer lifecycle for act structure — a pure function of t, no state. Alpha is 0
   * before `enter` (ms), ramps up over `fade` ms (default 1000), holds at 1, then
   * ramps down starting at `exit`. Entities are skipped entirely while at alpha 0.
   * `stagger` (ms, default 0) shifts entity i's whole envelope — its enter and
   * its exit — by i × stagger, in the layer's entity order (reading order for
   * `list` / `table` / `grid`), so a row of labels builds one after another
   * instead of together. Paint, like the rest of `life`: it glides, draws
   * nothing from the RNG, and on screens where density scaling changes the
   * count the whole build takes (count − 1) × stagger. **Native:** ignored ⇒
   * every entity enters together.
   */
  life?: { enter?: number; exit?: number; fade?: number; stagger?: number };
  /**
   * A swing back and forth: each entity rotates `amp` degrees either side of
   * its resting angle (`rotate` plus any `spin`), once per `period` ms, on a
   * seeded per-entity phase — a boat on a swell, a hanging sign, a lantern,
   * a jellyfish's lean. A `clock` replaces the seeded phase like `pulse`'s,
   * so a clocked layer swings in step. Structural (baked per entity like
   * `pulse`). Its phase is one seeded draw per entity, made last and only
   * when declared, so existing specs keep identical streams. **Native:**
   * ignored ⇒ no swing.
   */
  rock?: { amp: number; period: number };
  /**
   * Sparse events — marks that appear, expand and fade in place, one at a time,
   * with long silences between (the "one ping" primitive). Each entity is dark
   * except for a window of `life` ms that recurs every `every` ms at a
   * per-entity offset: `jitter` 1 (default) scatters the offsets (a fixed
   * low-discrepancy sequence — not seeded, so declaring `emit` disturbs no
   * other draw and the same spec times its events identically under every
   * seed), 0 spreads the entities evenly across the period — a metronome, one
   * event at a time as long as `life ≤ every / count`.
   * Inside a window the entity fades in over the first quarter and out over
   * the rest; `grow` scales its size from `grow[0]` to `grow[1]` across the
   * window — expansion rather than travel. A pure function of t. Flash safety:
   * `every` ≥ 1000 ms and `life` ≥ 500 ms, so no entity fires more than once a
   * second and never as a hard cut. Composes with `pulse`, `life`, `trail` and
   * every motion; with `motion.ease` the eased travel restarts on every event.
   */
  emit?: { every: number; life: number; jitter?: number; grow?: [number, number] };
  /**
   * Phase-lock. Replaces the seeded per-entity phases of `pulse`, `grow` and
   * `cycle` with one shared phase (`phase` in turns, 0..1, default 0) and runs
   * those three at `rate` × scene time (default 1). Two layers declaring the
   * same clock breathe in step; different phases give a fixed offset (call and
   * response). `pulse.wave` still adds its position-derived phase on top, so a
   * clocked wave stays a wave. Because a clocked layer moves in unison, its
   * `pulse`/`grow` periods must satisfy `period / rate ≥ 1000 ms` (1 Hz).
   */
  clock?: { phase?: number; rate?: number };
}

/**
 * Closed-form velocity easing for `drift`, `rise` and `wander`. `settle`
 * starts at the entity's speed and decelerates to rest with time constant
 * `tau` ms — it travels `speed × tau` and stops, a mark flung and coming to
 * rest. `buoyant` starts at rest and approaches the speed over `tau` — a
 * bubble reaching terminal velocity. Position stays an analytic function of
 * t (no integration state). With `emit`, the eased travel restarts from the
 * spawn point on every event. For `wander` only the base velocity eases —
 * the harmonic meander keeps breathing, so a settled wanderer hovers rather
 * than freezes.
 */
export interface MotionEase {
  type: 'settle' | 'buoyant';
  tau: number;
}

export type SpriteSpec =
  | { kind: 'emoji'; glyphs: string[]; cycle?: CycleSpec }
  | {
      kind: 'text';
      strings: string[];
      color?: string;
      font?: string;
      align?: 'left' | 'center' | 'right';
      baseline?: 'top' | 'middle' | 'bottom';
      maxWidth?: number;
      cycle?: CycleSpec;
      /** See `TextRole`. Absent ⇒ no legibility advisories, no pixel change. */
      role?: TextRole;
    }
  /** `soft` renders a radial falloff (glow orb) instead of a hard disc.
   *  `colorWeights` (same length as `colors`) biases the seeded per-entity pick —
   *  "mostly cool tones, occasional ember" without duplicating entries. */
  | { kind: 'circle'; radius: [number, number]; color: string; soft?: boolean; colors?: string[]; colorWeights?: number[] }
  /** Unfilled circle (bubbles, portals, sonar pings). `width` = stroke width. */
  | { kind: 'ring'; radius: [number, number]; color: string; width?: number; colors?: string[]; colorWeights?: number[] }
  /**
   * A line segment oriented along the entity's instantaneous heading (derived
   * analytically from its motion) with a faded tail — rain that reads as rain,
   * shooting stars, warp stars. `length` is the segment length range; `width` the
   * stroke width.
   */
  | { kind: 'streak'; length: [number, number]; color: string; width?: number; colors?: string[]; colorWeights?: number[] }
  /**
   * Axis-aligned rectangle (rotates with `spin`). `width` is the horizontal size
   * range; `aspect` the height/width ratio range (default [1,1] = squares).
   * `feather` (0..1) softens the edges: that fraction of the half-size fades
   * out toward the border — Rothko's soft-edged block at 0.5–0.8.
   * Mondrian blocks, confetti, city lights.
   */
  | { kind: 'rect'; width: [number, number]; aspect?: [number, number]; color: string; feather?: number; colors?: string[]; colorWeights?: number[] }
  /**
   * A data bar. Entity i draws a bar `length × values[i] / max` long (viewport
   * units of min(w,h)), `thickness` thick, growing from its position toward
   * `direction` (default 'right'). `values` are PAINT — steer
   * `layers.N.sprite.values` and the bars glide; `max` defaults to the largest
   * value. Pair with a `list` layout: a chart is one layer, labels another.
   */
  | {
      kind: 'bar';
      values: number[];
      length: number;
      thickness: number;
      color: string;
      max?: number;
      direction?: 'right' | 'left' | 'up' | 'down';
      colors?: string[];
      colorWeights?: number[];
    }
  /**
   * Regular or custom polygon. `sides` (3..12, default 6) draws a regular
   * n-gon of the seeded `radius` (circumradius), point up; `points` (3..24
   * unit coordinates in −1..1, scaled by the radius) draws any facet — a
   * Picasso shard, a Kandinsky triangle, a Mondrian plane. `soft` feathers
   * the fill from the centre like a soft circle. Rotates with `spin`. A
   * `points` polygon with `stroke`, `fill: false` or `gradient` draws as the
   * closed path through its points (X711) — keyed points become line art.
   *
   * `color` (or a `colors` palette) is the entity colour: required whenever
   * something paints it, optional when nothing does — the fill is a
   * `gradient`, or `fill: false` leaves only the stroke (a stroke has its own
   * colour), or every filled part of `parts` has its own `color` or
   * `gradient` — and the layer has no `links` that would borrow it. See
   * `polygonColorUse`. Readers resolve it through `entityColor`, never bare.
   */
  | { kind: 'polygon'; radius: [number, number]; color?: string; sides?: number; points?: Array<[number, number]>; path?: string; fillRule?: 'auto' | 'nonzero' | 'evenodd'; fill?: boolean; gradient?: PathGradient; stroke?: PathStroke; parts?: PathPart[]; span?: 'box' | 'width' | 'height' | 'screen'; origin?: [number, number]; soft?: boolean; colors?: string[]; colorWeights?: number[] }
  /**
   * A freehand mark: a path through `points` (2..24 unit coordinates in
   * −1..1, scaled by the seeded `length`) stroked `width` wide with round
   * joins. `curve: 'smooth'` (default) runs a Catmull-Rom spline through the
   * points, `'linear'` a polyline. `taper` thins the mark to almost nothing at
   * both ends — a brush stroke rather than a line. `orient` turns the path's
   * +x along the entity's heading (like `streak`). Rotates with `spin`. Van
   * Gogh's stroke, Hokusai's contour, O'Keeffe's petal, Basquiat's scrawl.
   */
  | {
      kind: 'stroke';
      length: [number, number];
      points: Array<[number, number]>;
      color: string;
      width?: number;
      curve?: 'smooth' | 'linear';
      taper?: boolean;
      orient?: boolean;
      /** Draw-on: the stretch of the mark that is painted — see `StrokeDraw`. Absent ⇒ the whole mark. */
      draw?: StrokeDraw;
      colors?: string[];
      colorWeights?: number[];
    }
  /**
   * Multi-line text block with deterministic line-breaking. Unlike `text` (one
   * string drawn as a single fillText call), `textBlock` wraps `text` within
   * `maxWidth` using a fixed metrics table so line breaks are identical across
   * platforms (same seed → same frames). All dimensions are viewport-fraction
   * (of `min(w,h)`), not px — addresses the absolute-font-size inconsistency.
   * Use with `count: 1`, `motion: { type: 'static' }`, and `position`.
   */
  | {
      kind: 'textBlock';
      text: string;
      /** Wrap width as a fraction of `min(w,h)` (up to 2.0 — `text-off-screen` catches overflow). */
      maxWidth: number;
      fontSize: number;
      lineHeight?: number;
      /** Moves the painted lines inside the wrap width (ragged edge); never the block. */
      align?: 'left' | 'center' | 'right';
      color?: string;
      reveal?: TextRevealSpec;
      /**
       * Which point of the rendered text (widest line × lines·lineHeight, as
       * `align` lays it out) `position` names. Absent: today's behaviour —
       * `position` is the top-left of the `maxWidth` layout box. With
       * `'center'` the block is centred at `position` on every aspect ratio.
       * Placement, so it is in the structural signature.
       */
      anchor?: TextBlockAnchor;
      /**
       * CSS font family and/or weight/style only (`"bold monospace"`,
       * `"300 'Inter', sans-serif"`). A size inside it is rejected —
       * `fontSize` owns size. Absent: `system-ui, sans-serif`.
       */
      font?: string;
      /**
       * 0..1 multiplier on the block's paint alpha (default 1). Paint, not
       * carpentry: excluded from the structural signature, so steering it
       * with `dur` glides the block in or out without a rebuild. Declare it
       * (`"opacity": 1`) to make the path steerable.
       */
      opacity?: number;
      /** See `TextRole`. Absent ⇒ no legibility advisories, no pixel change. */
      role?: TextRole;
      /** A number the block shows instead of `text` — see `TextNumber`. */
      number?: TextNumber;
    };

/**
 * A counter: the block paints `prefix + value + suffix` instead of `text`,
 * with `value` rounded to `decimals` places (default 0) and, unless
 * `grouping: false`, its thousands separated by commas — formatted the same
 * way on every device (never by locale). `value` is **paint**: steer
 * `sprite.number.value` (or key it on the timeline) and the digits roll
 * there over the glide. Line-breaking runs on the formatted string, so a
 * counter that gains a digit can re-wrap — give it room (`maxWidth`) or an
 * `anchor` that pins the edge you want still. `text` stays what clients
 * that do not read `number` show — author it as the counter's rest value.
 * **Native:** ignored ⇒ `text`.
 */
export interface TextNumber {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  grouping?: boolean;
  /**
   * Zero-pad the integer part to at least this many digits (1..12, default
   * 1): `minDigits: 4` paints 42 as `0042` — a fixed-width frame counter.
   * Padding happens before grouping, as `Intl`'s `minimumIntegerDigits`
   * does, so pair it with `grouping: false` unless you want `0,042`. The
   * sign stays outside the padding (`-0042`). Paint, like the rest.
   */
  minDigits?: number;
}

/**
 * What a text layer is *for* — a declaration, not a pixel. `read` says the
 * words must be readable from across the room and opts the layer into
 * `adviseSpec`'s legibility advisories (`text-legibility`, `text-safe-area`);
 * `text-safe-area` also judges undeclared lines of 5+ words as captions.
 * `atmosphere` says the text is texture (a haiku fading in a corner, dim
 * labels on a wall board): silent on legibility, like absent (long lines still
 * get the `text-safe-area` caption check), and also left
 * out of the layout checks (`text-overlap`, `layout-text-overlap`,
 * `list-length-mismatch`) that still judge undeclared text. Changes no
 * pixel anywhere, on any client; never part of the structural signature.
 */
export type TextRole = 'read' | 'atmosphere';

/** Compass points of a `textBlock`'s rendered box that `position` may name. */
export type TextBlockAnchor =
  | 'top-left' | 'top' | 'top-right'
  | 'left' | 'center' | 'right'
  | 'bottom-left' | 'bottom' | 'bottom-right';

/**
 * Animated typing/deleting for `textBlock`. Layout always runs on the FULL
 * text — reveal only masks which glyphs are painted, so lines never reflow
 * and the block's box never changes size. `progress` is a numeric paint
 * param (excluded from the structural signature), so steering it with
 * `dur`/`ease` animates typing client-side in one call; gliding it back to 0
 * deletes. With center/right `align`, the revealing line stays anchored to
 * its alignment as it types (only left-aligned text reads as a classic
 * typewriter).
 */
export interface TextRevealSpec {
  /**
   * 0..1 fraction of the text revealed (default 1 = fully shown). Quantized
   * by `mode`. Steerable paint — glide it to animate typing or deleting.
   */
  progress?: number;
  /**
   * Reveal granularity: per-grapheme (default), per-word, per-line, or
   * `glyphFade` — each glyph fades in over a staggered alpha ramp instead of
   * appearing whole (the caption look). Still a pure function of `progress`.
   */
  mode?: 'typewriter' | 'word' | 'line' | 'glyphFade';
  /**
   * Self-typing rate in graphemes/second from scene start (media time). The
   * effective progress is `min(progress, speed·t/total)` — so a steered
   * `progress` can hold or delete even while `speed` is set. 0 = off.
   */
  speed?: number;
  /**
   * Caret at the reveal frontier. `true` for defaults, or configure blink
   * rate (Hz, full cycles/sec, capped at 3 for flash safety) and color.
   * Blink is a square wave of `t` — deterministic like everything else.
   */
  caret?: boolean | { blink?: number; color?: string };
  /**
   * `glyphFade` only: each glyph's fade window as a fraction of progress
   * (0 exclusive to 1, default 0.15). Small = soft typewriter; large = a
   * wave of overlapping fades. Ignored by the other modes.
   */
  fade?: number;
  /**
   * `glyphFade` only: each glyph rises into place as it fades in, from
   * `rise` em below its line (0..1, default 0) — the caption that lifts as
   * it appears. A pure function of the glyph's fade, so it glides, deletes
   * and seeks like the rest of reveal; layout never moves. **Native:**
   * ignored ⇒ no rise.
   */
  rise?: number;
}

/** Rotate through sprite variants over time. Each entity offsets by its seeded phase. */
export interface CycleSpec {
  period: number;
}

export type MotionSpec =
  /**
   * Drift at a per-entity speed picked from `speed` (min(w,h) per second; px/sec under `units: 'px'`) along `angle` degrees
   * (0 = right, 90 = down; default 0). `bidirectional` randomly flips horizontal
   * direction per entity (e.g. fish swimming both ways); `bob` adds a small vertical
   * wobble amplitude, in the spec's dimensional unit like `speed` — a fraction of
   * min(w,h) (0.004 ≈ 4 px at 1080p), px only under `units: 'px'`. Covers
   * horizontal fields, diagonals (toasters) and rain (angle 90).
   */
  | { type: 'drift'; speed: [number, number]; angle?: number; bidirectional?: boolean; bob?: number; ease?: MotionEase }
  /**
   * Rise upward with an optional horizontal `sway` amplitude — bubbles. Speed
   * is min(w,h) per second and `sway` a fraction of min(w,h) (px/sec and px
   * only under `units: 'px'`).
   */
  | { type: 'rise'; speed: [number, number]; sway?: number; ease?: MotionEase }
  /** Bounce diagonally at a per-entity speed, reflecting off the edges (min(w,h) per second; px/sec under `units: 'px'`). */
  | { type: 'bounce'; speed: [number, number] }
  /** Entity stays exactly where placed. No movement. Use with `position` for pinned elements. */
  | { type: 'static' }
  /**
   * Orbit around a center point. Each entity gets a seeded radius from `radius`
   * and a seeded phase. `speed` is angular velocity in degrees/sec. `center` is
   * fractional {x, y} (default {0.5, 0.5} = viewport center) — or
   * `{ layer: key }` to orbit a single-entity parent layer (moons around a
   * wandering planet). Strictly one level deep: the parent may not itself
   * orbit a layer, and must have `count: 1`.
   */
  | { type: 'orbit'; speed: [number, number]; radius: [number, number]; center?: { x: number; y: number } | { layer: string } }
  /**
   * Organic harmonic drift — the analytic flow field. Each entity moves at a base
   * velocity from `speed` plus 3 seeded sine octaves per axis, producing flowing
   * curved paths (Flurry streams, aurora, jellyfish) with zero simulation state.
   * `angle` fixes the base heading in degrees (omit for a seeded heading per
   * entity); `meander` scales the harmonic amplitude (dimensional, default 0.05
   * viewport units); `coherence` (0..1) blends every entity's harmonics toward a
   * shared layer-level set — at 1 the field undulates in unison (fake flocking).
   */
  | { type: 'wander'; speed: [number, number]; angle?: number; meander?: number; coherence?: number; ease?: MotionEase }
  /**
   * Perspective starfield: entities live on a depth axis and stream toward the
   * viewer, projected as `screen = center + offset / z`. Size and alpha scale
   * with 1/z (small and faint at the far plane, large and fast up close), and z
   * wraps — the honest warp tunnel. `speed` is in depth-units/sec
   * (1 = full near-to-far span per second, capped at LIMITS.maxWarpSpeed).
   */
  | { type: 'warp'; speed: [number, number]; center?: { x: number; y: number } }
  /**
   * Choreographed spline motion: entities traverse `points` (fractional {x,y})
   * over `duration` ms. `curve: 'smooth'` (default) uses Catmull-Rom through the
   * points; 'linear' uses straight segments. `closed` (default true) loops the
   * path; open paths ping-pong. Each entity gets a seeded phase offset along the
   * path, and `scatter` (dimensional) adds a seeded per-entity offset so shared
   * paths don't stack. Figure-eights, sweeping arcs, patrol routes.
   *
   * `phase` (0 ≤ phase < 1) replaces the seeded phase with a fixed one: where on
   * its lap the entity is at t = 0, as a fraction of the lap (an open path's lap
   * is there and back, so 0.5 is its last point). Entity i of n gets
   * `(phase + i / n) mod 1` — an even procession — and a fixed-phase layer's
   * count is exact (never density-scaled), as a grid's is. The seeded draw is
   * still consumed, so at the reference viewport declaring `phase` shifts no
   * other seeded value; elsewhere it can change how many entities the layer
   * builds, as changing `count` would.
   *
   * `loop` (default 'loop') says where the motion stops: 'once' runs to the end
   * of the lap (back at the first point) and rests there; 'hold' runs to the
   * LAST point and rests there — arrive and stay. Until it stops the motion is
   * exactly the loop's. With `emit`, the pass replays from `phase` each event.
   */
  | {
      type: 'path';
      points: Array<{ x: number; y: number }>;
      duration: number;
      curve?: 'linear' | 'smooth';
      closed?: boolean;
      scatter?: number;
      phase?: number;
      loop?: PathLoop;
    };

/**
 * Where a `path` motion stops (see the `path` motion): 'loop' never stops,
 * 'once' rests where its lap ends (the first point), 'hold' rests on the last
 * point.
 */
export type PathLoop = 'loop' | 'once' | 'hold';

/** A validation problem, pointing at a JSON path within the spec. */
export interface SpecError {
  path: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: SpecError[];
  /** Non-blocking warnings about unknown/misplaced properties or likely authoring mistakes. */
  warnings?: SpecWarning[];
}

/** An advisory warning (non-blocking). Returned by `adviseSpec`. */
export interface SpecWarning {
  path: string;
  code: string;
  message: string;
  /**
   * Viewport-fraction boxes (`x`, `y`, `w`, `h` of `width`/`height`) the
   * warning is about — `text-overlap` carries the two text boxes so an agent
   * can move one without re-deriving the layout. Present only where a
   * warning has geometry to report.
   */
  boxes?: WarningBox[];
}

/** A rectangle in viewport fractions (x/w of width, y/h of height). */
export interface WarningBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Perf/safety caps enforced by `validateSpec`. */
export const LIMITS = {
  maxPerLayer: 400,
  maxTotal: 800,
  maxLayers: 36,
  maxSpeed: 4000, // px/sec — bounds motion so nothing teleports
  maxPulseAmp: 0.5, // opacity breathing amplitude cap
  minPulsePeriod: 500, // ms — caps pulse at 2 Hz (WCAG flash threshold is 3 Hz)
  maxSpin: 360, // degrees/sec — one full revolution per second
  maxRotate: 360, // degrees — static per-entity rotation, one turn either way
  maxGrowAmp: 0.8, // size breathing amplitude cap (fraction of base size)
  maxOrbitSpeed: 180, // degrees/sec — half a revolution per second
  maxLinksK: 8,
  maxLinkLayerCount: 200,
  minCyclePeriod: 500, // ms — same flash-safety floor as pulse
  referenceViewport: 1080, // for validating viewport-unit dimensional caps
  maxTrailLength: 5000, // ms — cap trail duration
  maxTrailSamples: 24, // dots per trail
  minDriftPeriod: 10000, // ms — background drift floor (10 s), gradient and field alike
  maxDriftAmount: 0.3, // fraction of gradient stop shift
  minFieldScale: 0.5, // features per short side — below this the field is one flat blob
  maxFieldScale: 8, // above this a 96 px raster cell spans more than one feature
  maxFieldOctaves: 4,
  minFieldBands: 2,
  maxFieldBands: 8,
  maxFieldQuantize: 8,
  maxFieldDriftAmount: 1, // feature units of domain travel
  maxGhosting: 0.95, // frame persistence cap — bounds the seek warm-up replay
  maxGhostReplayFrames: 120, // fixed-step frames replayed on a non-contiguous seek
  maxMeander: 500, // px — wander harmonic amplitude cap (viewport cap: /referenceViewport)
  maxWarpSpeed: 1.5, // depth-units/sec — full near-to-far span in ~0.7 s at max
  minPathPoints: 2,
  maxPathPoints: 24,
  minPathDuration: 2000, // ms — a path lap can't be faster than this
  maxGridColumns: 100,
  maxTextBlockLength: 2000,
  minTextBlockFontSize: 0.01,
  maxTextBlockFontSize: 0.2,
  maxTextBlockMaxWidth: 2.0, // of min(w,h) — wider than the frame is legal; text-off-screen reports the overflow
  maxRevealSpeed: 120, // graphemes/sec — faster than any readable typing
  maxCaretBlinkHz: 3, // full blink cycles/sec — WCAG 2.3.1 flash-safety cap
  maxSegments: 24,
  minSegmentDuration: 1000, // ms — flash-safety floor: segment cuts are luminance transitions
  maxTransitionDur: 5000,
  minTransitionDur: 200,
  minEmitEvery: 1000, // ms — at most one event per second per entity (flash safety)
  maxTimelineKeys: 256,
  minTimelineKeyInterval: 200, // ms — distinct key times on one path (flash safety; the timeline design's floor)
  maxTimelineKeyDur: 30000, // ms — one key's glide
  maxTimelineDuration: 86400000, // ms — a looping timeline's lap (a day)
  maxLayerTransformOffset: 2, // min(w,h) units — transform x/y and position dx/dy
  maxLayerTransformOffsetPx: 17280, // px, under `units: 'px'` — twice the largest referenceViewport
  maxLayerTransformScale: 8,
  maxLayerTransformRotate: 3600, // degrees
  maxGroups: 16,
  maxEmitEvery: 600000, // ms — ten minutes; longer silences than that are `life.enter`
  minEmitLife: 500, // ms — an event is a smooth envelope, never a cut
  maxEmitGrow: 8, // × base size across an event window
  minClockedPeriod: 1000, // ms — a `clock`ed layer breathes in unison, so 1 Hz not 2
  minClockRate: 0.1,
  maxClockRate: 4,
  maxWobble: 0.25, // min(w,h) units — drift `bob` / rise `sway` above this warn `motion-amplitude` (× referenceViewport in px specs)
  defaultListGap: 0.06, // viewport units between list/table cells (40 px in px specs)
  defaultListGapPx: 40,
  minPolygonSides: 3,
  maxPolygonSides: 12,
  maxShapePoints: 24, // polygon.points / stroke.points
  maxTextNumberDecimals: 6,
  maxTextNumberMinDigits: 12, // a counter's zero-padded integer digits
  maxTextAffix: 64, // characters of a counter's prefix / suffix
  maxRevealRise: 1, // em
  maxRockAmp: 45, // degrees either side of rest — a swing, not a spin
  minRockPeriod: 1000, // ms — a calm swing; at most once a second
  maxLifeStagger: 60000, // ms between successive entities' entrances
  minEaseTau: 100, // ms
  maxEaseTau: 120000, // ms
} as const;

// ---------------------------------------------------------------------------
// Sequence envelope — multi-segment timeline over unmodified SaverSpecs
// ---------------------------------------------------------------------------

export type SequenceTransition =
  | { type: 'cut' }
  /**
   * Interpolate numbers and hex colours into the next (structurally
   * identical) segment over `dur` ms. Strings step on the first frame —
   * unless `text: 'crossfade'`, which draws each `text` / `textBlock` layer
   * whose string(s) differ twice for the window: the outgoing string at
   * `1 − k`, the incoming at `k` (k = the morph's eased progress). `'dip'`
   * draws the same two passes one after the other instead — the outgoing
   * words fade out over the first half, the incoming fade in over the second —
   * so the two strings never overlap. Default `'step'`, today's behaviour,
   * byte for byte.
   */
  | { type: 'morph'; dur: number; text?: 'step' | 'crossfade' | 'dip' }
  /**
   * Cross-fade into the next segment over `dur` ms: the outgoing segment
   * stays alive on its own canvas and is composited over the incoming one
   * at `1 − easeSmooth(localT / dur)`. Works between unlike segments (no
   * structural requirement). Hosts on the `basic`/`minimal` capability tier
   * render it as `cut` (see `SequenceMountContext.capabilityTier`).
   */
  | { type: 'fade'; dur: number }
  /**
   * Wipe into the next segment over `dur` ms: the incoming segment is
   * revealed through a moving edge instead of a dissolve — `shape: 'circle'`
   * (default) is an iris opening from `origin` ({x, y} 0..1, default the
   * centre) until it clears the farthest corner; `'line'` sweeps a straight
   * edge across the frame along `angle` degrees (0 = left to right, 90 = top
   * to bottom). `feather` (0..1, default 0.08) softens the edge, as a
   * fraction of the distance it travels. Works between unlike segments,
   * like `fade`, on the same two-live-segment machinery and the same tier
   * gate (`basic` / `minimal` hosts cut). Every pixel changes once, so it is
   * a spatial ramp, never a flash. **Native:** cross-fades over `dur`.
   */
  | WipeTransition;

/** See the `wipe` member of `SequenceTransition`. */
export interface WipeTransition {
  type: 'wipe';
  dur: number;
  shape?: 'circle' | 'line';
  origin?: { x: number; y: number };
  angle?: number;
  feather?: number;
}

export interface SequenceSegment {
  key: string;
  scene: SaverSpec;
  /** Segment duration in ms. Only the final segment may omit this (holds until input). */
  duration?: number;
  /** How the segment advances: 'auto' (timer), 'input' (external event), 'either'. */
  advance?: 'auto' | 'input' | 'either';
  transition?: SequenceTransition;
}

export interface IdleSequence {
  format: 'idle-sequence';
  schemaVersion: 1;
  id: string;
  label: string;
  seed?: number;
  loop: boolean;
  /**
   * What the sequence clock is anchored to. `mount` (default — today's
   * behaviour): every viewer starts at T = 0 when it mounts, so a joiner sees
   * segment 0 (pre-roll semantics). `epoch`: a viewer handed `sequenceBaseT`
   * on its mount context (the host's `Date.now() − epoch`) starts its clock
   * there, so every screen in a room shows the same segment — a late joiner
   * lands mid-loop. `advance: 'input'` holds stay armed under either mode.
   */
  sync?: 'mount' | 'epoch';
  /**
   * Honour a `morph` declared on the last segment at the loop wrap (the lap
   * morphs back into segment 0 instead of cutting). Opt-in: without it a
   * last-segment morph stays a cut at the wrap, as every stored sequence
   * expects. Takes effect only when the whole loop is one morph chain (every
   * segment morphs into the next, and the last is a structural twin of the
   * first) — so every lap reuses the same child and seed; otherwise it is a
   * cut and the validator says why. Needs `loop: true`.
   */
  wrapMorph?: boolean;
  /**
   * A scene drawn under every segment on the sequence's **global** clock —
   * the ground that does not reset at a boundary or under a `sequence.segment`
   * steer. Segments render over it transparently (their `background` and
   * `ghosting` are ignored; the bed may declare its own). Its entities count
   * toward the perf cap together with the largest segment's, since the two
   * are live at once. Steer it with `bed.<path>`. Absent ⇒ every segment
   * paints its own ground, exactly as before the field existed.
   */
  bed?: SaverSpec;
  /**
   * A print finish applied once per composed frame — over bed, segment and
   * any fade together, on the sequence's presentation canvas. Overrides
   * every segment's own `finish` while set; absent, the active segment's
   * `finish` applies when it declares one (a bed's is ignored — the bed is
   * ground, finish the sequence). Children never apply their own.
   */
  finish?: FinishSpec;
  segments: SequenceSegment[];
}

/**
 * A gradient fill for a path polygon, in the path's own −1..1 unit box (so it
 * scales and rotates with the drawing). Overrides `color` for the fill;
 * `color` stays what perception and palettes read when no gradient is known.
 */
export type PathGradient =
  | { type: 'linear'; from: [number, number]; to: [number, number]; stops: PathGradientStop[]; units?: 'box' | 'part' }
  | { type: 'radial'; center: [number, number]; radius: number; focus?: [number, number]; stops: PathGradientStop[]; units?: 'box' | 'part' };
export interface PathGradientStop { at: number; color: string; opacity?: number }

/**
 * An outline drawn along every subpath of a path polygon (open ones too).
 * `width` is in unit-box units. `draw` paints only a stretch of it — see
 * `StrokeDraw`: every subpath of the part counts as one pen line, in the
 * order the path draws them (or, with `draw.mode: 'each'`, each subpath
 * draws over the whole span at once).
 */
export interface PathStroke { color: string; width: number; opacity?: number; join?: 'round' | 'miter' | 'bevel'; cap?: 'round' | 'butt' | 'square'; draw?: StrokeDraw }

/**
 * Draw-on for a line: only the stretch from `start` to `end` (fractions of
 * the line's arc length, 0..1, defaults 0 and 1) is painted, so gliding
 * `end` from 0 to 1 draws the line on as if by a pen, and gliding `start`
 * after it erases it from the tail. Paint: both glide under a steer, a
 * `timeline` key or a `morph` without a rebuild. `start ≥ end` paints
 * nothing. **Native:** ignored ⇒ the whole line.
 */
export interface StrokeDraw {
  start?: number;
  end?: number;
  /**
   * How a path stroke's subpaths share the span. `'run'` (default): one pen
   * run through every subpath in draw order — a signature, a contour.
   * `'each'`: every subpath is cut to the same `start`..`end` of its **own**
   * length, so they all draw at once — a burst, a tick dial, hatching. An
   * enum: a steer or key on it steps. No effect on a `stroke` sprite (one
   * line either way).
   */
  mode?: 'run' | 'each';
}

/**
 * One piece of a multi-colour path drawing (`polygon.parts`), drawn back to
 * front in the drawing's unit box: its own outline, colour (default: the
 * sprite's), gradient, stroke and opacity. A gradient with `units: 'part'`
 * reads its coordinates in this part's own bounding box mapped to −1..1, so
 * one gradient spec shades each piece on its own.
 */
export interface PathPart {
  path: string;
  color?: string;
  fillRule?: 'auto' | 'nonzero' | 'evenodd';
  fill?: boolean;
  gradient?: PathGradient;
  stroke?: PathStroke;
  opacity?: number;
}
