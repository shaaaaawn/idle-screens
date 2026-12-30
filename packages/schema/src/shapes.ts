/**
 * Shape glyph geometry — pure, renderer-free, shared by the compiler (what to
 * stroke/fill), perception (how much ink that is) and advise. Everything is
 * computed from the sprite spec + the entity's seeded size, so the canvas and
 * the analytic model agree by construction.
 *
 * Unit coordinates: `polygon.points` and `stroke.points` live in a −1..1 box
 * that is scaled by the entity's half-size (circumradius for polygons, half of
 * `length` for strokes), so the seeded size range is the glyph's bounding
 * diameter — the same rule `circle.radius` / `streak.length` already follow.
 */
import type { PathGradient, PathPart, PathStroke, SpriteSpec, StrokeDraw } from './types';

/**
 * A px size token in a CSS font shorthand: a `text` sprite whose `font`
 * matches draws at that size (rescaled to the viewport) instead of the
 * layer's seeded `size`. One pattern for the renderer (compile.ts), the
 * validator and the advisor, so they cannot disagree about which fonts carry
 * a size. No `g` flag, so it holds no state between callers.
 *
 * The digit runs are bounded on purpose. This ran as `(\d*\.?\d+)px`, where
 * `\d*` and `\d+` can split the same digit run many ways, so a long run that
 * never reaches "px" makes the engine retry every split at every start
 * position. `sprite.font` comes straight from an authored SaverSpec, so that
 * input is reachable by anyone who can publish a scene: 1 000 digits took
 * 600 ms and 5 000 took 62 SECONDS, which is a denial of service rather than
 * a slow path. Bounding each run makes the work per start position constant —
 * 200 000 chars now costs about 4 ms.
 *
 * The bounds are far past anything real: no CSS font size needs more than
 * five integer digits or four decimals. `.5px` still parses via the second
 * branch.
 *
 * The number must start the string or follow something that is not a digit
 * or a dot, so the match is the whole size token or nothing: an over-long
 * number (`1.23456px`, `123456px`) carries no size rather than lending its
 * tail (`23456px`). That lead is matched, not looked behind for (lookbehind
 * is a syntax error in the older WebKit the native clients can meet), so the
 * match may begin one character before the number — group 1 is the number.
 */
export const FONT_PX_RE = /(?:^|[^\d.])(\d{1,5}(?:\.\d{1,4})?|\.\d{1,4})px/;

export type ShapedSprite = Extract<SpriteSpec, { kind: 'circle' | 'ring' | 'streak' | 'rect' | 'polygon' | 'stroke' | 'bar' }>;
export type BarSprite = Extract<SpriteSpec, { kind: 'bar' }>;
export type PolygonSprite = Extract<SpriteSpec, { kind: 'polygon' }>;
export type StrokeSprite = Extract<SpriteSpec, { kind: 'stroke' }>;

/** Every sprite that paints with `color` / `colors[]` (as opposed to glyphs). */
export function isShapedSprite(s: SpriteSpec): s is ShapedSprite {
  return s.kind === 'circle' || s.kind === 'ring' || s.kind === 'streak' || s.kind === 'rect' || s.kind === 'polygon' || s.kind === 'stroke' || s.kind === 'bar';
}

/**
 * The ink a renderer falls back to when a polygon carries no `color` and no
 * `colors`. The validator only lets a polygon go without one when nothing
 * paints the entity colour (`polygonColorUse`), so on a valid spec this value
 * never reaches a pixel or a perception number: it exists so a state the
 * validator never saw (a morph's mid-frame, an unvalidated spec) draws the
 * engine's default ink — the one text and links already use — instead of
 * leaking the canvas's previous fill style or throwing in a hex parse. It is
 * resolved at read time and never written into a spec.
 */
export const UNPAINTED_COLOR = '#e6e8ef';

/** An entity's colour: its `colors` palette pick, else the sprite's `color`, else `UNPAINTED_COLOR`. */
export function entityColor(s: ShapedSprite, colorIndex: number): string {
  return s.colors?.[colorIndex] ?? s.color ?? UNPAINTED_COLOR;
}

/**
 * What paints a polygon's entity colour (`color`, or its `colors` pick), as a
 * clause for an error message — or null when nothing does, which is when the
 * sprite may go without one:
 *
 *  - a plain polygon (`sides`, or `points` with no path paint) fills with it;
 *  - a `path` / points-path fills with it unless it has a `gradient` or
 *    `fill: false` (then only the stroke draws, and a stroke has its own colour);
 *  - a part of `parts` inherits it unless the part has its own `color`, a
 *    `gradient`, or `fill: false`;
 *  - the layer's `links` draw in it unless they carry their own `color`.
 *
 * `soft` changes nothing: it shades the flat colour, and a gradient replaces
 * both. Takes untrusted input (the validator calls it before the sprite is
 * known to be well-formed) and never throws.
 */
export function polygonColorUse(sprite: unknown, links?: unknown): string | null {
  const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!obj(sprite)) return null;
  const fillsFlat = (piece: Record<string, unknown>): boolean => piece.fill !== false && piece.gradient === undefined;
  if (Array.isArray(sprite.parts)) {
    const inheriting: number[] = [];
    sprite.parts.forEach((part, i) => { if (obj(part) && part.color === undefined && fillsFlat(part)) inheriting.push(i); });
    if (inheriting.length > 0) {
      const more = inheriting.length > 1 ? ` (and ${inheriting.length - 1} more)` : '';
      return `parts[${inheriting[0]}]${more} has no \`color\` or \`gradient\` of its own, so it inherits the sprite's`;
    }
  } else {
    const pathPaint = typeof sprite.path === 'string' || (Array.isArray(sprite.points) && (sprite.stroke !== undefined || sprite.fill === false || sprite.gradient !== undefined));
    if (!pathPaint) return 'the polygon fills with it';
    if (fillsFlat(sprite)) return 'the fill paints it (a `gradient`, or `fill: false` with a stroke, would not)';
  }
  if (obj(links) && links.color === undefined) return "this layer's `links` have no `color`, so the lines take the sprite's";
  return null;
}

/** 0..1 fill of bar `index`: `values[i] / max`, `max` defaulting to the largest value. Read at paint time so steered values glide. */
export function barFraction(s: BarSprite, index: number): number {
  const n = s.values.length;
  if (n === 0) return 0;
  const v = s.values[((index % n) + n) % n] ?? 0;
  const max = s.max ?? s.values.reduce((m, x) => Math.max(m, x), 0);
  if (!(max > 0)) return 0;
  return Math.max(0, Math.min(1, v / max));
}

/** Box of a bar `len` long and `thick` thick growing from (0,0) toward `direction`: centre + half extents, px. */
export function barBox(direction: NonNullable<BarSprite['direction']>, len: number, thick: number): { cx: number; cy: number; halfX: number; halfY: number } {
  switch (direction) {
    case 'left': return { cx: -len / 2, cy: 0, halfX: len / 2, halfY: thick / 2 };
    case 'up': return { cx: 0, cy: -len / 2, halfX: thick / 2, halfY: len / 2 };
    case 'down': return { cx: 0, cy: len / 2, halfX: thick / 2, halfY: len / 2 };
    default: return { cx: len / 2, cy: 0, halfX: len / 2, halfY: thick / 2 };
  }
}

export const DEFAULT_POLYGON_SIDES = 6;
/** Minimum samples along a stroke path; grows with the control-point count (6 per segment). */
export const STROKE_SAMPLES = 24;

/** Polygon vertices centred on (0,0), unrotated, circumradius `radius` px. Regular n-gons point up. */
export function polygonPoints(s: PolygonSprite, radius: number): Array<{ x: number; y: number }> {
  if (isPathPolygon(s)) {
    const unit = flattenSprite(s);
    if (unit.points.length >= 3) return unit.points.map(([x, y]) => ({ x: x * radius, y: y * radius }));
  }
  if (s.points && s.points.length >= 3) {
    return s.points.map(([x, y]) => ({ x: x * radius, y: y * radius }));
  }
  const n = Math.max(3, Math.round(s.sides ?? DEFAULT_POLYGON_SIDES));
  const out: Array<{ x: number; y: number }> = [];
  for (let k = 0; k < n; k++) {
    const a = -Math.PI / 2 + (2 * Math.PI * k) / n;
    out.push({ x: Math.cos(a) * radius, y: Math.sin(a) * radius });
  }
  return out;
}

/**
 * Signed-area magnitude of a polygon (shoelace), px². Exact for simple
 * polygons; a self-intersecting outline (a bow-tie) has lobes of opposite
 * winding that cancel here while the canvas's nonzero fill paints both, so
 * perception under-reports such glyphs. Author facets as simple polygons.
 */
export function polygonArea(pts: Array<{ x: number; y: number }>): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

/**
 * Fraction of the circumscribed disc a polygon fills — the perception weight of
 * a SMALL polygon splat. Polygons spanning more than a few grid cells are
 * rasterized by their real outline instead (`luminanceGrid`).
 */
export function polygonFill(s: PolygonSprite, radius: number): number {
  if (radius <= 0) return 0;
  const disc = Math.PI * radius * radius;
  return Math.min(1, polygonInkArea(s, radius) / disc);
}

/** Scanlines across a ring when checking how it fills (`ringFill`). */
const RULE_SCANLINES = 512;
const ringFills = new WeakMap<object, { nonzero?: { simple: boolean; area: number }; evenodd?: { simple: boolean; area: number } }>();

/**
 * How a ring fills under its rule, memoised on the ring array: `simple` while
 * every point is wound 0 or (all one sign) 1 — a plain outline, or holes the
 * auto rule wound against their container — where the shoelace area is
 * exact. Otherwise (a hole drawn the same way round under `evenodd`, two
 * solids overlapping, a self-crossing star) `area` is what the rule paints,
 * summed on scanlines exact in x.
 */
export function ringFill(ring: ReadonlyArray<readonly [number, number]>, evenodd: boolean): { simple: boolean; area: number } {
  const memo = ringFills.get(ring) ?? {};
  const hit = evenodd ? memo.evenodd : memo.nonzero;
  if (hit) return hit;
  let y0 = Infinity, y1 = -Infinity;
  for (const [, y] of ring) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  let simple = true;
  let sign = 0;
  let area = 0;
  if (ring.length >= 3 && y1 > y0) {
    const dy = (y1 - y0) / RULE_SCANLINES;
    const hits: Array<{ x: number; d: number }> = [];
    for (let i = 0; i < RULE_SCANLINES; i++) {
      const y = y0 + (i + 0.5) * dy;
      hits.length = 0;
      for (let j = 0; j < ring.length; j++) {
        const [px, py] = ring[j]!;
        const [qx, qy] = ring[(j + 1) % ring.length]!;
        const down = py <= y && qy > y;
        if (!down && !(qy <= y && py > y)) continue;
        hits.push({ x: px + ((y - py) / (qy - py)) * (qx - px), d: down ? 1 : -1 });
      }
      hits.sort((m, n) => m.x - n.x);
      let wind = 0;
      for (let k = 0; k < hits.length - 1; k++) {
        wind += hits[k]!.d;
        if (wind === 0) continue;
        if (Math.abs(wind) > 1 || (sign !== 0 && Math.sign(wind) !== sign)) simple = false;
        sign = Math.sign(wind);
        if (!evenodd || (wind & 1) !== 0) area += (hits[k + 1]!.x - hits[k]!.x) * dy;
      }
    }
  }
  const out = { simple, area };
  ringFills.set(ring, evenodd ? { ...memo, evenodd: out } : { ...memo, nonzero: out });
  return out;
}

/**
 * The area a unit-space ring paints under its fill rule once scaled by
 * (sx, sy): the shoelace area while the ring is simple (`ringFill`), else the
 * rule's own area, scaled.
 */
export function ruleArea(ring: ReadonlyArray<readonly [number, number]>, evenodd: boolean, sx: number, sy: number): number {
  const f = ringFill(ring, evenodd);
  return f.simple ? polygonArea(ring.map(([x, y]) => ({ x: x * sx, y: y * sy }))) : f.area * Math.abs(sx * sy);
}

/** Unit rings of `points` / `sides` outlines, by content; cleared past this many. */
const UNIT_RING_CACHE_MAX = 256;
const polygonUnitRings = new Map<string, Array<[number, number]>>();

/**
 * A polygon sprite's unit-radius outline as a ring, memoised on the OUTLINE,
 * not the sprite object. A timeline resolves a fresh sprite for every sample
 * (any keyed sprite field does it), so a per-object memo missed on every
 * entity of every grid, and `ringFill`'s 512 scanlines ran each time: the
 * flash gate's report on a 28-tile drawing went from 0.14 s to 1.8 s. A path
 * outline is `flattenPath`'s own result, cached by its `d`; points and sides
 * outlines are cached by their content here. `ringFill` memoises on the ring
 * array, so a stable ring is what makes its memo hit.
 */
export function polygonUnitRing(s: PolygonSprite): ReadonlyArray<readonly [number, number]> {
  if (isPathPolygon(s)) {
    const unit = flattenSprite(s);
    if (unit.points.length >= 3) return unit.points;
  }
  const key = s.points && s.points.length >= 3
    ? `p:${JSON.stringify(s.points)}`
    : `n:${Math.max(3, Math.round(s.sides ?? DEFAULT_POLYGON_SIDES))}`;
  const hit = polygonUnitRings.get(key);
  if (hit) return hit;
  const ring = polygonPoints(s, 1).map((q) => [q.x, q.y] as [number, number]);
  if (polygonUnitRings.size >= UNIT_RING_CACHE_MAX) polygonUnitRings.clear();
  polygonUnitRings.set(key, ring);
  return ring;
}

/** The area a polygon sprite paints at circumradius `radius`, by its fill rule (a self-crossing star's centre once, an even-odd hole not at all). */
export function polygonInkArea(s: PolygonSprite, radius: number): number {
  const f = ringFill(polygonUnitRing(s), polygonFillRule(s) === 'evenodd');
  return f.simple ? polygonArea(polygonPoints(s, radius)) : f.area * radius * radius;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

/**
 * The stroke's path, sampled: `n` points (default STROKE_SAMPLES) centred on
 * (0,0) and scaled so the unit box spans `halfSize` px each way. `curve:
 * 'smooth'` (default) is an open Catmull-Rom through the control points with
 * clamped ends; `'linear'` samples the polyline, every vertex among the
 * samples (so a default `'linear'` count can exceed STROKE_SAMPLES by up to
 * `segments − 1`). Two control points give a
 * straight segment either way.
 */
export function strokeSamples(s: StrokeSprite, halfSize: number, n?: number): Array<{ x: number; y: number }> {
  const pts = s.points.map(([x, y]) => ({ x: x * halfSize, y: y * halfSize }));
  const m = pts.length;
  if (m < 2) return pts;
  const smooth = s.curve !== 'linear' && m >= 3;
  const segs = m - 1;
  // Enough samples that every spline segment gets interior points — a
  // 24-point stroke must not collapse to its control polyline.
  // A polyline's corners are its authored vertices: by default it samples a
  // whole number of steps per segment, so every vertex is a sample. Uniform
  // steps that skipped a vertex chamfered each corner by up to half a step (X566).
  if (n === undefined) {
    n = Math.max(STROKE_SAMPLES, segs * 6 + 1);
    if (!smooth) n = Math.ceil((n - 1) / segs) * segs + 1;
  }
  const at = (k: number): { x: number; y: number } => pts[Math.max(0, Math.min(m - 1, k))]!;
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < n; i++) {
    const u = (i / (n - 1)) * segs;
    const seg = Math.min(segs - 1, Math.floor(u));
    const local = u - seg;
    const p1 = at(seg);
    const p2 = at(seg + 1);
    if (!smooth) {
      out.push({ x: p1.x + (p2.x - p1.x) * local, y: p1.y + (p2.y - p1.y) * local });
    } else {
      const p0 = at(seg - 1);
      const p3 = at(seg + 2);
      out.push({ x: catmullRom(p0.x, p1.x, p2.x, p3.x, local), y: catmullRom(p0.y, p1.y, p2.y, p3.y, local) });
    }
  }
  return out;
}

/** A stroke sprite's sampled path as painted: `strokeSamples`, cut to its `draw` span when it has one. */
export function strokeDrawnSamples(s: StrokeSprite, halfSize: number): Array<{ x: number; y: number }> {
  const pts = strokeSamples(s, halfSize);
  const span = drawSpan(s.draw);
  return span ? trimPolyline(pts, span[0], span[1]) : pts;
}

/**
 * Each drawn sample's position along the WHOLE mark (0..1 by arc length), for
 * a tapered stroke with a `draw` span: the brush width belongs to the mark,
 * so revealing more of it must not reshape ink already down. Undefined when
 * the stroke has no `draw` (its taper runs by sample index, as it always has).
 */
export function strokeDrawnAt(s: StrokeSprite, halfSize: number, drawn: Array<{ x: number; y: number }>): number[] | undefined {
  if (!s.draw) return undefined;
  const total = pathLength(strokeSamples(s, halfSize));
  if (!(total > 0)) return undefined;
  const a = drawSpan(s.draw)?.[0] ?? 0;
  let run = 0;
  return drawn.map((p, i) => {
    if (i > 0) run += Math.hypot(p.x - drawn[i - 1]!.x, p.y - drawn[i - 1]!.y);
    return a + run / total;
  });
}

/** Total length of a sampled path, px. */
export function pathLength(pts: Array<{ x: number; y: number }>): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i]!.x - pts[i - 1]!.x;
    const dy = pts[i]!.y - pts[i - 1]!.y;
    l += Math.sqrt(dx * dx + dy * dy);
  }
  return l;
}

/**
 * The [start, end] arc-length fractions a `draw` paints, clamped to 0..1 — or
 * null when it paints the whole line (absent, or 0..1), so the caller keeps
 * its untrimmed (cached) geometry.
 */
export function drawSpan(d: StrokeDraw | undefined): [number, number] | null {
  if (!d) return null;
  const a = Math.max(0, Math.min(1, d.start ?? 0));
  const b = Math.max(0, Math.min(1, d.end ?? 1));
  return a <= 0 && b >= 1 ? null : [a, b];
}

/** The stretch of a polyline between arc-length fractions `a` and `b` (a ≥ b ⇒ empty). Endpoints are interpolated. */
export function trimPolyline(pts: Array<{ x: number; y: number }>, a: number, b: number): Array<{ x: number; y: number }> {
  if (pts.length < 2 || b <= a) return [];
  const total = pathLength(pts);
  if (!(total > 0)) return [];
  const from = a * total;
  const to = b * total;
  const out: Array<{ x: number; y: number }> = [];
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1]!;
    const q = pts[i]!;
    const seg = Math.hypot(q.x - p.x, q.y - p.y);
    const s0 = run;
    const s1 = run + seg;
    run = s1;
    if (s1 < from || seg <= 0) continue;
    if (s0 > to) break;
    const at = (s: number): { x: number; y: number } => {
      const k = Math.max(0, Math.min(1, (s - s0) / seg));
      return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
    };
    if (out.length === 0) out.push(s0 >= from ? { x: p.x, y: p.y } : at(from));
    out.push(s1 <= to ? { x: q.x, y: q.y } : at(to));
    if (s1 >= to) break;
  }
  return out.length >= 2 ? out : [];
}

/**
 * A part's subpaths cut to a `draw` span: the lines are one pen run in draw
 * order (a closed ring counts its closing edge), so `end` sweeps through the
 * first subpath, then the next. With `mode: 'each'` every line is cut to the
 * same fractions of its own length instead, so all of them draw at once. A
 * trimmed ring comes back open; untouched lines are returned as they were.
 * Memoised per (lines, span, mode).
 */
export function trimLines(lines: Array<{ points: Array<[number, number]>; closed: boolean }>, a: number, b: number, mode: StrokeDraw['mode'] = 'run'): Array<{ points: Array<[number, number]>; closed: boolean }> {
  const each = mode === 'each';
  const key = `${a}|${b}|${each ? 'each' : 'run'}`;
  let byLines = trimCache.get(lines);
  const hit = byLines?.get(key);
  if (hit) return hit;
  const lens = lines.map((l) => {
    const pts = l.points.map(([x, y]) => ({ x, y }));
    if (l.closed && pts.length > 1) pts.push(pts[0]!);
    return pathLength(pts);
  });
  const total = lens.reduce((m, v) => m + v, 0);
  const out: Array<{ points: Array<[number, number]>; closed: boolean }> = [];
  if (each && b > a) {
    lines.forEach((l, i) => {
      if (!(lens[i]! > 0)) return;
      if (a <= 0 && b >= 1) { out.push(l); return; }
      const pts = l.points.map(([x, y]) => ({ x, y }));
      if (l.closed && pts.length > 1) pts.push(pts[0]!);
      const cut = trimPolyline(pts, a, b);
      if (cut.length >= 2) out.push({ points: cut.map((q) => [q.x, q.y] as [number, number]), closed: false });
    });
  } else if (total > 0 && b > a) {
    const from = a * total;
    const to = b * total;
    let run = 0;
    lines.forEach((l, i) => {
      const len = lens[i]!;
      const s0 = run;
      run += len;
      if (len <= 0 || run < from || s0 > to) return;
      if (s0 >= from && run <= to) { out.push(l); return; }
      const pts = l.points.map(([x, y]) => ({ x, y }));
      if (l.closed && pts.length > 1) pts.push(pts[0]!);
      const cut = trimPolyline(pts, (Math.max(from, s0) - s0) / len, (Math.min(to, run) - s0) / len);
      if (cut.length >= 2) out.push({ points: cut.map((q) => [q.x, q.y] as [number, number]), closed: false });
    });
  }
  if (!byLines) { byLines = new Map(); trimCache.set(lines, byLines); }
  if (byLines.size > 64) byLines.clear();
  byLines.set(key, out);
  return out;
}
const trimCache = new WeakMap<object, Map<string, Array<{ points: Array<[number, number]>; closed: boolean }>>>();

/** A part's stroke lines as drawn: its subpaths, cut to its stroke's `draw` span when it has one. */
export function strokeLines(part: { flat: { lines: Array<{ points: Array<[number, number]>; closed: boolean }> }; stroke?: PathStroke }): Array<{ points: Array<[number, number]>; closed: boolean }> {
  const span = drawSpan(part.stroke?.draw);
  return span ? trimLines(part.flat.lines, span[0], span[1], part.stroke?.draw?.mode) : part.flat.lines;
}

/**
 * Taper profile along a stroke, 0..1 of the way along: a brush mark that
 * thins to (almost) nothing at both ends. Floored so a stroke never vanishes
 * mid-mark on a coarse display.
 */
export function strokeTaper(u: number): number {
  return Math.max(0.15, Math.sin(Math.PI * Math.max(0, Math.min(1, u))));
}

/** Stroke width in px for a sprite, with the same default rule as `ring`/`streak`. */
export function strokeWidthPx(s: { width?: number }, scale: number): number {
  return Math.max(0.5, (s.width ?? (scale === 1 ? 2 : 0.002)) * scale);
}

/** What a line sprite paints at size `sz`, in px²: the length it draws × its width, not the disc or box it spans. */
export function lineInkArea(s: Extract<SpriteSpec, { kind: 'ring' | 'streak' | 'stroke' }>, sz: number, scale: number): number {
  if (s.kind === 'stroke') return pathLength(strokeDrawnSamples(s, sz / 2)) * strokeWidthPx(s, scale) * (s.taper ? 0.64 : 1); // ∫ sin(πu) du = 2/π
  return (s.kind === 'ring' ? Math.PI : 1) * sz * ((s.width ?? (scale === 1 ? 2 : 0.002)) * scale);
}

/**
 * A feathered rect's opacity at normalised box coordinates `(u, v)` (0..1
 * across its width and height): a separable linear ramp, `featherRamp(u) ×
 * featherRamp(v)`, where `feather` of the half-size fades out on every side.
 * Smooth by construction — no nested fills, so no bands (X383) — and its
 * integral is exactly the `(1 − feather/2)²` perception weighs a feathered
 * rect's splat by.
 */
export function featherRamp(u: number, feather: number): number {
  const band = Math.max(0, Math.min(1, feather)) / 2; // fraction of the full width, per side
  const d = Math.min(u, 1 - u);
  if (band <= 0) return d >= 0 ? 1 : 0;
  return Math.max(0, Math.min(1, d / band));
}

/** Side of the square alpha mask a feathered rect is painted from (stretched to the rect, smoothed). */
export const FEATHER_MASK_SIZE = 128;

/**
 * The two sides of a ribbon through `pts` with half-width `half[i]` at point
 * i: each point offset along its joint's bisector normal (mitred so a corner
 * keeps its width, the miter capped at 2×). `left` is the +normal side
 * (−ty, tx). Shared by the tapered stroke outline and the trail ribbon.
 */
export function ribbonSides(pts: Array<{ x: number; y: number }>, half: readonly number[]): { left: Array<{ x: number; y: number }>; right: Array<{ x: number; y: number }> } {
  const n = pts.length;
  const left: Array<{ x: number; y: number }> = [];
  const right: Array<{ x: number; y: number }> = [];
  if (n < 2) return { left, right };
  const dir = (a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number } => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l = Math.hypot(dx, dy);
    return l > 1e-9 ? { x: dx / l, y: dy / l } : { x: 1, y: 0 };
  };
  for (let i = 0; i < n; i++) {
    const tIn = i > 0 ? dir(pts[i - 1]!, pts[i]!) : dir(pts[0]!, pts[1]!);
    const tOut = i < n - 1 ? dir(pts[i]!, pts[i + 1]!) : tIn;
    let tx = tIn.x + tOut.x;
    let ty = tIn.y + tOut.y;
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-9) { tx = tOut.x; ty = tOut.y; } else { tx /= tl; ty /= tl; }
    const hw = half[i]! / Math.max(0.5, tx * tOut.x + ty * tOut.y);
    const p = pts[i]!;
    left.push({ x: p.x - ty * hw, y: p.y + tx * hw });
    right.push({ x: p.x + ty * hw, y: p.y - tx * hw });
  }
  return { left, right };
}

/**
 * A tapered stroke's filled outline (X386): the sampled path offset by ±half
 * its tapered width on each side, with round end caps, as one closed polygon.
 * Filling it once paints every pixel once — the per-segment strokes it
 * replaces overlapped at every joint, and a translucent mark showed each
 * overlap as a bead. Widths: `lw × strokeTaper(i / (n − 1))` at sample i,
 * floored at 0.5 px. Joints are mitred (the offset scaled by 1/cos of the
 * half-turn, capped at 2×) so a polyline corner keeps its width.
 */
export function strokeOutline(pts: Array<{ x: number; y: number }>, lw: number, taper = true, at?: readonly number[]): Array<{ x: number; y: number }> {
  const n = pts.length;
  if (n < 2) return [];
  // `at`: each sample's position along the whole mark, when `pts` is only a stretch of it.
  const half = (i: number): number => Math.max(0.5, taper ? lw * strokeTaper(at?.[i] ?? i / (n - 1)) : lw) / 2;
  const dir = (a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number } => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l = Math.hypot(dx, dy);
    return l > 1e-9 ? { x: dx / l, y: dy / l } : { x: 1, y: 0 };
  };
  const { left, right } = ribbonSides(pts, Array.from({ length: n }, (_, i) => half(i)));
  // Round caps: half circles about each end, from one side to the other.
  const cap = (c: { x: number; y: number }, r: number, from: number): Array<{ x: number; y: number }> => {
    const out: Array<{ x: number; y: number }> = [];
    const steps = 6;
    for (let k = 1; k < steps; k++) {
      const a = from - (Math.PI * k) / steps; // clockwise in screen terms: left side → right side
      out.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
    }
    return out;
  };
  const endT = dir(pts[n - 2]!, pts[n - 1]!);
  const startT = dir(pts[0]!, pts[1]!);
  // Left is +normal (−ty, tx), at heading + 90°. The end cap sweeps from the
  // left side through the heading to the right side; the start cap from the
  // right side back round to the left.
  const endA = Math.atan2(endT.y, endT.x) + Math.PI / 2;
  const startA = Math.atan2(startT.y, startT.x) - Math.PI / 2;
  return [
    ...left,
    ...cap(pts[n - 1]!, half(n - 1), endA),
    ...right.reverse(),
    ...cap(pts[0]!, half(0), startA),
  ];
}

// ---------------------------------------------------------------------------
// polygon.path — an SVG path `d` string in the −1..1 unit box, flattened once
// into the polygon's outline. Every consumer (canvas, perception, advise,
// cohesion) reads polygonPoints(), so a path sprite is a polygon everywhere.
// ---------------------------------------------------------------------------

/** Most outline points one flattened path may produce. */
export const MAX_PATH_POINTS = 4096;
/**
 * Scene budget for path outlines: Σ over path layers of flattened points ×
 * entity count — the vertices the canvas fills per frame. Detail spends it
 * wherever the drawing needs it, rather than a fixed allowance per layer.
 */
export const MAX_SCENE_PATH_POINTS = 16384;
/** Flattening tolerance, unit-box units: a chord never strays further than this from its curve (≈0.27 px for a full-box glyph at radius 0.5 on 1080p, ≈0.5 px on 4K). */
const PATH_TOLERANCE = 0.0005;

export interface FlattenedPath {
  /** One closed ring: subpaths joined by zero-width bridges, inner ones wound as holes. Joined on first read. */
  readonly points: Array<[number, number]>;
  /** `points.length`, without joining: all the validator needs of a path that is never drawn. */
  readonly pointCount: number;
  /** `lines.length`, without simplifying them. */
  readonly lineCount: number;
  /** Whether every point stays within `limit` of the centre on both axes: the rings `points` joins and every line. */
  within(limit: number): boolean;
  subpaths: number;
  /** Every subpath as drawn (simplified, no bridges), for strokes: open unless it ended in Z. Simplified on first read. */
  readonly lines: Array<{ points: Array<[number, number]>; closed: boolean }>;
  /** Parse error, if the string is not a usable path. */
  error?: string;
}

/**
 * How a path's subpaths combine. `auto` (default): containment decides which
 * subpaths are holes (see traceRings) — for authors who never think about
 * winding. `nonzero` / `evenodd`: SVG's own fill rules, honouring the winding
 * as drawn — for pasted SVG, and for a deliberate same-colour shape that sits
 * inside another (auto would read it as a hole).
 */
export type PathFillRule = 'auto' | 'nonzero' | 'evenodd';

// Keyed by the d string itself (one map per rule): V8 caches a string's hash
// on the string, so a frame that hands back the same path string looks it up
// in O(1) — a `${rule}|${d}` key would re-hash a 60 kB string every call.
/** Joining rings costs their points squared, and a glide's in-between outlines are only measured: so it waits for a reader. */
class Flattened implements FlattenedPath {
  private joined?: Pt[];
  private drawn?: FlattenedPath['lines'];
  /** `traced`: the rings to join. `raw`: every subpath before simplifying, `ringOf` the simplified ring of a closed one, `reach` the furthest coordinate. */
  constructor(private readonly traced: Pt[][], readonly subpaths: number, private readonly raw: FlattenedPath['lines'], private readonly ringOf: ReadonlyMap<number, Pt[]>, private readonly reach: number, readonly error?: string) {}
  get points(): Pt[] {
    return (this.joined ??= bridge(this.traced));
  }
  get lines(): FlattenedPath['lines'] {
    return (this.drawn ??= this.raw.map((l, n) => ({ points: l.closed ? strokeRing(l.points, this.ringOf.get(n)) : simplifyLine(l.points), closed: l.closed })));
  }
  within(limit: number): boolean {
    // Simplifying only drops points, and a hole's cut lies inside its rings (to a rounding error, hence the margin).
    if (this.reach <= limit - 1e-5) return true;
    const ok = ([x, y]: Pt): boolean => Math.abs(x) <= limit && Math.abs(y) <= limit;
    return this.traced.every((r) => r.every(ok)) && this.lines.every((l) => l.points.every(ok));
  }
  get lineCount(): number {
    return this.raw.length;
  }
  get rawPoints(): number {
    return this.raw.reduce((n, l) => n + l.points.length, 0);
  }
  get pointCount(): number {
    // bridge() adds each later ring's points and the two that carry the seam there and back.
    return this.traced.reduce((n, r) => n + r.length, 0) + 2 * Math.max(0, this.traced.length - 1);
  }
}

// A full cache steps down to `old` rather than being emptied: a glide's
// in-between paths are each new, and emptying it for them threw away the poses
// every sample asks for again. What is asked for is moved back up.
const pathCache = { auto: new Map<string, Flattened>(), nonzero: new Map<string, Flattened>(), evenodd: new Map<string, Flattened>() };
const pathCacheOld = { auto: new Map<string, Flattened>(), nonzero: new Map<string, Flattened>(), evenodd: new Map<string, Flattened>() };
const pathCacheBytes = { auto: 0, nonzero: 0, evenodd: 0 };
// Both bounds sit above what one scene holds: a cache smaller than the scene's
// distinct paths is cleared on every pass, and each frame or sampled key then
// flattens every path again (X1517: ~7x slower past 256). Every drawn path
// costs at least two of the scene's points, so half that budget is the most a
// scene can draw. The bytes are what limit memory; entries alone hold ~4 MB.
const MAX_PATH_CACHE_BYTES = 6_000_000;
const MAX_PATH_CACHE_ENTRIES = MAX_SCENE_PATH_POINTS / 2;
// Parse-time ceilings that keep one path's flattening bounded (the O(n²)
// simplify and the O(rings²) containment pass in traceRings, and bridge). Set well
// above real drawings: across ~13.5k distinct paths in shipped presets and eval
// takes (2026-12) the largest needed 3,756 raw points, 729 closed rings, 1,410
// subpaths and 729 traced rings — a Sierpinski control and frost/guilloche
// presets — so each ceiling leaves at least 2.5× headroom.
const MAX_PATH_INPUT_CHARS = 262_144;
const MAX_RAW_PATH_POINTS = 16_384;
const MAX_RAW_RINGS = 2048;
const MAX_RAW_LINES = 4096;
const MAX_TRACED_RINGS = 4096;
const MAX_TRACED_POINTS = 65_536;

export function flattenPath(d: string, rule: PathFillRule = 'auto'): FlattenedPath {
  const key = rule === 'nonzero' || rule === 'evenodd' ? rule : 'auto';
  const hit = pathCache[key].get(d);
  if (hit) return hit;
  const older = pathCacheOld[key].get(d);
  if (older) {
    keepFlattened(key, d, older);
    return older;
  }
  let out: Flattened;
  try {
    // Before tokenizing: a huge string would otherwise be split into tokens in full first.
    if (d.length > MAX_PATH_INPUT_CHARS) throw new Error(`path is longer than ${MAX_PATH_INPUT_CHARS} characters`);
    const parsed = parseAndFlatten(d);
    const simplified = parsed.rings.map((r) => simplifyRing(r));
    const rings = simplified.filter((r) => r.length >= 3);
    const ringOf = new Map(simplified.map((r, n) => [parsed.ringOf[n]!, r]));
    out = new Flattened(rule === 'auto' ? traceRings(rings) : rings, rings.length, parsed.lines, ringOf, parsed.reach);
  } catch (e) {
    // Errors are cached too: validation and every render ask again for the same string.
    out = new Flattened([], 0, [], new Map(), 0, e instanceof Error ? e.message : String(e));
  }
  keepFlattened(key, d, out);
  return out;
}

function keepFlattened(key: PathFillRule, d: string, out: Flattened): void {
  const approxBytes = d.length * 2 + (out.pointCount + out.rawPoints) * 32;
  if (approxBytes > MAX_PATH_CACHE_BYTES) return;
  if (pathCache[key].size >= MAX_PATH_CACHE_ENTRIES || pathCacheBytes[key] + approxBytes > MAX_PATH_CACHE_BYTES) {
    pathCacheOld[key] = pathCache[key];
    pathCache[key] = new Map();
    pathCacheBytes[key] = 0;
  }
  pathCache[key].set(d, out);
  pathCacheBytes[key] += approxBytes;
}

const spriteFlat = new WeakMap<object, { d: string; rule: PathFillRule; flat: FlattenedPath }>();
/**
 * flattenPath for a polygon sprite, memoised on the sprite object: every
 * frame asks for the same outline, and hashing a 60,000-character path
 * string as a Map key each time cost more than drawing it.
 */
export function flattenSprite(s: PolygonSprite): FlattenedPath {
  // A multi-part drawing's outline is its filled parts together (bbox, area,
  // small-entity perception); parts draw and perceive individually elsewhere.
  const d = s.parts ? s.parts.filter((p) => p.fill !== false).map((p) => p.path).join(' ') : spritePathD(s) ?? '';
  const rule = s.parts ? 'auto' : s.fillRule ?? 'auto';
  const hit = spriteFlat.get(s);
  if (hit && hit.d === d && hit.rule === rule) return hit.flat;
  const flat = flattenPath(d, rule);
  spriteFlat.set(s, { d, rule, flat });
  return flat;
}

/** The canvas fill rule for a polygon: evenodd only for a path that asks for it. */
export function polygonFillRule(s: PolygonSprite): 'nonzero' | 'evenodd' {
  return typeof s.path === 'string' && s.fillRule === 'evenodd' ? 'evenodd' : 'nonzero';
}

/**
 * A polygon drawn from SVG paths: one `path`, a multi-colour drawing of
 * `parts`, or a `points` polygon that carries path paint (see
 * `isPointsPath`).
 */
export function isPathPolygon(s: SpriteSpec): boolean {
  return s.kind === 'polygon' && (typeof s.path === 'string' || Array.isArray(s.parts) || isPointsPath(s));
}

/**
 * A `points` polygon with path paint — a `stroke`, `fill: false` or a
 * `gradient` (X711): it draws as the closed path through its points, so a
 * keyed `points` array is line art (a stick figure, a wire rig) whose joints
 * lerp. Gated on that paint, so every plain `points` polygon keeps its own
 * fill path untouched.
 */
export function isPointsPath(s: SpriteSpec): boolean {
  return s.kind === 'polygon' && typeof s.path !== 'string' && !Array.isArray(s.parts) && Array.isArray(s.points) && s.points.length >= 2
    && (s.stroke !== undefined || s.fill === false || s.gradient !== undefined);
}

const pointsDs = new WeakMap<object, string>();
/** The closed SVG path through unit-box `points`: `M x0 y0 L x1 y1 … Z`. Memoised per points array. */
export function pointsPathD(points: ReadonlyArray<readonly [number, number] | readonly number[]>): string {
  const hit = pointsDs.get(points);
  if (hit !== undefined) return hit;
  const d = `${points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x} ${y}`).join(' ')} Z`;
  pointsDs.set(points, d);
  return d;
}

/** The path a polygon draws: its `path`, or the closed path through a points-path's `points`; undefined otherwise. */
export function spritePathD(s: PolygonSprite): string | undefined {
  if (typeof s.path === 'string') return s.path;
  return isPointsPath(s) ? pointsPathD(s.points!) : undefined;
}

/** One drawable piece of a path polygon, resolved: its outline, paint and part-space box. */
export interface ResolvedPart {
  flat: FlattenedPath;
  /** Its own colour, or null to use the entity's (sprite colour / palette pick). */
  color: string | null;
  fill: boolean;
  rule: 'nonzero' | 'evenodd';
  gradient?: PathGradient;
  stroke?: PathStroke;
  opacity: number;
  /** The fill's bounding box in the unit box (centre + half extents) — the space of `gradient.units: 'part'`. */
  box: { cx: number; cy: number; hw: number; hh: number };
}

const spriteParts = new WeakMap<object, { key: unknown; parts: ResolvedPart[] }>();

/**
 * A path polygon as an ordered list of parts, back to front. A single
 * `path` is a drawing of one part (its colour the entity's), so the renderer,
 * perception and the budget treat both forms one way. Memoised per sprite.
 */
export function pathParts(s: PolygonSprite): ResolvedPart[] {
  // `points` too: a points-path whose array is replaced (a keyed glide) re-resolves.
  const key = s.parts ?? s.path ?? s.points;
  const hit = spriteParts.get(s);
  if (hit && hit.key === key) return hit.parts;
  const d = s.parts ? undefined : spritePathD(s);
  // A points-path takes no fillRule (it is one ring; the validator says so).
  const src: Array<PathPart & { color?: string }> = s.parts ?? (d !== undefined
    ? [{ path: d, fillRule: typeof s.path === 'string' ? s.fillRule : undefined, fill: s.fill, gradient: s.gradient, stroke: s.stroke }]
    : []);
  const parts = src.map((p): ResolvedPart => {
    const flat = flattenPath(p.path, p.fillRule ?? 'auto');
    return {
      flat,
      color: s.parts ? p.color ?? null : null,
      fill: p.fill !== false,
      rule: p.fillRule === 'evenodd' ? 'evenodd' : 'nonzero',
      gradient: p.gradient,
      stroke: p.stroke,
      opacity: p.opacity ?? 1,
      box: boxOfFlat(flat),
    };
  });
  spriteParts.set(s, { key, parts });
  return parts;
}

/**
 * What one part of a path drawing paints, in px² for a frame of `sx`·`sy` px
 * per unit: its fill (holes out) and its stroke (drawn length × width), each
 * already times its own opacity. The stroke is `width · r` px wide however the
 * frame stretches (`r` the entity radius, as the renderer draws it). Zero for an invisible part (X609); an open
 * `fill: false` line is its stroke, not the area its points enclose (X605).
 */
export function partInkArea(part: ResolvedPart, sx: number, sy: number, r: number): { fill: number; stroke: number } {
  if (part.opacity <= 0) return { fill: 0, stroke: 0 };
  const fill = part.fill ? ruleArea(part.flat.points, part.rule === 'evenodd', sx, sy) * part.opacity : 0;
  let stroke = 0;
  if (part.stroke && part.stroke.width > 0) {
    for (const l of strokeLines(part)) {
      const pts = l.points.map(([x, y]) => ({ x: x * sx, y: y * sy }));
      if (l.closed && pts.length > 1) pts.push(pts[0]!);
      stroke += pathLength(pts) * part.stroke.width * r;
    }
    stroke *= (part.stroke.opacity ?? 1) * part.opacity;
  }
  return { fill, stroke };
}

/**
 * The share of a gradient's extent each stop's colour governs: the mean colour
 * of a linear ramp is its stops weighted by the span half-way to each
 * neighbour (flat beyond the ends). A redundant stop beside another barely
 * moves it.
 */
export function gradientStopWeights(stops: ReadonlyArray<{ at: number }>): number[] {
  const at = stops.map((st) => Math.min(1, Math.max(0, st.at)));
  const order = at.map((_, i) => i).sort((a, b) => at[a]! - at[b]!);
  const out = new Array<number>(stops.length).fill(0);
  order.forEach((i, rank) => {
    const prev = rank > 0 ? at[order[rank - 1]!]! : null;
    const next = rank < order.length - 1 ? at[order[rank + 1]!]! : null;
    const a = at[i]!;
    out[i] = (prev === null ? a : (a - prev) / 2) + (next === null ? 1 - a : (next - a) / 2);
  });
  const sum = out.reduce((x, y) => x + y, 0);
  return sum > 0 ? out.map((x) => x / sum) : out.map(() => 1 / Math.max(1, stops.length));
}

/** The total a path drawing paints (see `partInkArea`). */
export function pathInkArea(s: PolygonSprite, sx: number, sy: number, r: number): number {
  let area = 0;
  for (const part of pathParts(s)) {
    const a = partInkArea(part, sx, sy, r);
    area += a.fill + a.stroke;
  }
  return area;
}

/**
 * How a path drawing's −1..1 unit box lands on screen, in px: scale per axis
 * (sx, sy) and the unit-box point (ox, oy) that sits at the entity position.
 *   span 'box' (default): uniform, the entity radius r on both axes — the
 *     classic square box sized by the short side;
 *   'width': x spans the full screen width (sx = w/2), y keeps r — skylines,
 *     hills and ground bands that must reach both side edges on any aspect;
 *   'height': y spans the full height, x keeps r;
 *   'screen': both — a frame or wash that hugs every edge.
 * `origin` [ox, oy] picks the anchored point: [0, 1] with position y = 1 sets
 * the drawing's bottom on the screen's bottom edge. Strokes keep the uniform
 * r for their width, so stretching never fattens an outline sideways.
 */
export function pathFrame(s: PolygonSprite, r: number, w: number, h: number): { sx: number; sy: number; ox: number; oy: number; uniform: boolean } {
  const span = s.span ?? 'box';
  const sx = span === 'width' || span === 'screen' ? w / 2 : r;
  const sy = span === 'height' || span === 'screen' ? h / 2 : r;
  const [ox, oy] = s.origin ?? [0, 0];
  return { sx, sy, ox, oy, uniform: sx === sy };
}

const flatBoxes = new WeakMap<FlattenedPath, ResolvedPart['box']>();
/** A flattened path's bounding box (centre + half extents), memoised on the (cached) flattening. */
function boxOfFlat(flat: FlattenedPath): ResolvedPart['box'] {
  const hit = flatBoxes.get(flat);
  if (hit) return hit;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of flat.points.length ? flat.points : flat.lines.flatMap((l) => l.points)) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  if (!Number.isFinite(x0)) { x0 = -1; x1 = 1; y0 = -1; y1 = 1; }
  const box = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hw: Math.max((x1 - x0) / 2, 1e-6), hh: Math.max((y1 - y0) / 2, 1e-6) };
  flatBoxes.set(flat, box);
  return box;
}

const pathIds = new Map<string, number>();
let pathIdsBytes = 0;
const MAX_PATH_IDS_BYTES = 2_000_000;
let pathSeq = 0;
const paintSigs = new WeakMap<object, string>();
/**
 * A content signature for a path polygon's appearance: every field, with each
 * d string replaced by an interned id. Two sprite objects that draw the same
 * thing share it — a glide or a timeline hands the renderer a new object every
 * frame, so the caches key on this, never on object identity. Memoised per
 * object: specs are treated as immutable (steers and glides always build new
 * objects), so a sprite must never be edited in place after it is drawn.
 */
export function pathPaintSig(s: PolygonSprite): string {
  const hit = paintSigs.get(s);
  if (hit !== undefined) return hit;
  const sig = JSON.stringify(s, (k, v) => {
    if (k !== 'path' || typeof v !== 'string') return v;
    let id = pathIds.get(v);
    if (id === undefined) {
      const bytes = v.length * 2;
      if (pathIds.size >= 4096 || pathIdsBytes + bytes > MAX_PATH_IDS_BYTES) {
        pathIds.clear(); // ids keep counting up, so a cleared table never reuses one
        pathIdsBytes = 0;
      }
      id = ++pathSeq;
      if (bytes <= MAX_PATH_IDS_BYTES) {
        pathIds.set(v, id);
        pathIdsBytes += bytes;
      }
    }
    return `#${id}`;
  });
  paintSigs.set(s, sig);
  return sig;
}

/** A unit-box point in a gradient's own space: the drawing box, or (units 'part') the part's box mapped to −1..1. */
export function gradientSpace(part: ResolvedPart, u: number, v: number): [number, number] {
  if (part.gradient?.units !== 'part') return [u, v];
  return [(u - part.box.cx) / part.box.hw, (v - part.box.cy) / part.box.hh];
}

type Pt = [number, number];

function segmentsFor(chord: number, curvature: number): number {
  // Error of a chord on a curve with control-polygon deviation `curvature` ~ curvature / (4 n²).
  const n = Math.ceil(Math.sqrt(Math.max(curvature, chord * 0.05) / (4 * PATH_TOLERANCE)));
  return Math.max(2, Math.min(64, n));
}

/** The path tokenizer: a command letter, or a number. validate.ts reads a path's numbers with it too, so it checks exactly what this parses. */
export const PATH_TOKENS = /[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

/** Whether a `PATH_TOKENS` token is a command letter: no number token starts with a letter. */
export function isPathCommand(token: string): boolean {
  const c = token.charCodeAt(0) | 32;
  return c >= 97 && c <= 122;
}

/** `ringOf[n]` is the index in `lines` of the subpath ring `n` was drawn by; `reach` is the largest |x| or |y| drawn. */
function parseAndFlatten(d: string): { rings: Pt[][]; lines: Array<{ points: Pt[]; closed: boolean }>; ringOf: number[]; reach: number } {
  const tokens = d.match(PATH_TOKENS) ?? [];
  let i = 0;
  const num = (): number => {
    const t = tokens[i++];
    if (t === undefined || isPathCommand(t)) throw new Error('expected a number');
    return Number(t);
  };
  const flag = (): number => {
    // Arc flags may be written without separators ("a1 1 0 011 1"); the tokenizer keeps "011" whole.
    const t = tokens[i];
    if (t !== undefined && /^[01]{2,}/.test(t)) {
      tokens[i] = t.slice(1);
      return Number(t[0]);
    }
    return num();
  };
  const rings: Pt[][] = [];
  const ringOf: number[] = [];
  let ring: Pt[] = [];
  let cx = 0, cy = 0, sx = 0, sy = 0;
  let lastCtrl: Pt | null = null; // reflected by S/T
  let lastCmd = '';
  let totalRawPoints = 0;
  let reach = 0;
  const push = (x: number, y: number): void => {
    if (++totalRawPoints > MAX_RAW_PATH_POINTS) throw new Error(`path exceeds ${MAX_RAW_PATH_POINTS} flattened points`);
    ring.push([x, y]); cx = x; cy = y;
    // Not a number (0 / 0 in a degenerate arc) must count as out of reach, never as inside.
    if (!(Math.abs(x) <= reach)) reach = Number.isNaN(x) ? Infinity : Math.abs(x);
    if (!(Math.abs(y) <= reach)) reach = Number.isNaN(y) ? Infinity : Math.abs(y);
  };
  const lines: Array<{ points: Pt[]; closed: boolean }> = [];
  const close = (closed = false): void => {
    if (ring.length >= 2) {
      if (lines.length >= MAX_RAW_LINES) throw new Error(`path exceeds ${MAX_RAW_LINES} subpaths`);
      lines.push({ points: ring.slice(), closed });
    }
    if (ring.length >= 3) {
      if (rings.length >= MAX_RAW_RINGS) throw new Error(`path exceeds ${MAX_RAW_RINGS} closed rings`);
      rings.push(ring);
      ringOf.push(lines.length - 1);
    }
    ring = [];
  };
  const cubic = (x1: number, y1: number, x2: number, y2: number, x: number, y: number): void => {
    const dev = Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x - x2, y - y2) - Math.hypot(x - cx, y - cy);
    const n = segmentsFor(Math.hypot(x - cx, y - cy), dev * 4);
    const x0 = cx, y0 = cy;
    for (let k = 1; k <= n; k++) {
      const t = k / n, u = 1 - t;
      push(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y);
    }
    lastCtrl = [x2, y2];
  };
  const quad = (x1: number, y1: number, x: number, y: number): void => {
    const dev = Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x - x1, y - y1) - Math.hypot(x - cx, y - cy);
    const n = segmentsFor(Math.hypot(x - cx, y - cy), dev * 4);
    const x0 = cx, y0 = cy;
    for (let k = 1; k <= n; k++) {
      const t = k / n, u = 1 - t;
      push(u * u * x0 + 2 * u * t * x1 + t * t * x, u * u * y0 + 2 * u * t * y1 + t * t * y);
    }
    lastCtrl = [x1, y1];
  };
  const arc = (rx: number, ry: number, phiDeg: number, large: number, sweep: number, x: number, y: number): void => {
    // SVG endpoint → centre parameterisation (SVG 1.1 F.6.5).
    const x0 = cx, y0 = cy;
    if (rx === 0 || ry === 0 || (x0 === x && y0 === y)) { push(x, y); return; }
    rx = Math.abs(rx); ry = Math.abs(ry);
    const phi = (phiDeg * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi);
    const dx = (x0 - x) / 2, dy = (y0 - y) / 2;
    const x1p = cp * dx + sp * dy, y1p = -sp * dx + cp * dy;
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const num2 = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    let co = Math.sqrt(Math.max(0, num2 / den));
    if (large === sweep) co = -co;
    const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
    const ccx = cp * cxp - sp * cyp + (x0 + x) / 2, ccy = sp * cxp + cp * cyp + (y0 + y) / 2;
    const ang = (ux: number, uy: number, vx: number, vy: number): number => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    if (sweep && dt < 0) dt += 2 * Math.PI;
    const r = Math.max(rx, ry);
    const n = Math.max(2, Math.min(96, Math.ceil(Math.abs(dt) / (2 * Math.acos(Math.max(0, 1 - PATH_TOLERANCE / r))))));
    for (let k = 1; k <= n; k++) {
      const t = t1 + (dt * k) / n;
      const ex = rx * Math.cos(t), ey = ry * Math.sin(t);
      push(cp * ex - sp * ey + ccx, sp * ex + cp * ey + ccy);
    }
  };
  while (i < tokens.length) {
    let cmd = tokens[i]!;
    if (isPathCommand(cmd)) i++;
    else if (lastCmd === 'Z' || lastCmd === 'z') throw new Error('expected a command after Z (a number cannot repeat Z)'); // Z takes no arguments: repeating it would never advance
    else if (lastCmd) cmd = lastCmd === 'M' ? 'L' : lastCmd === 'm' ? 'l' : lastCmd; // implicit repeat
    else throw new Error('path must start with M');
    const rel = cmd === cmd.toLowerCase() && cmd !== 'z' ? true : false;
    const ox = rel ? cx : 0, oy = rel ? cy : 0;
    const C = cmd.toUpperCase();
    const prevCmd = lastCmd.toUpperCase();
    if (C !== 'S' && C !== 'T') lastCtrl = null;
    switch (C) {
      case 'M': {
        close();
        const x = num() + ox, y = num() + oy;
        push(x, y); sx = x; sy = y;
        break;
      }
      case 'L': push(num() + ox, num() + oy); break;
      case 'H': push(num() + ox, cy); break;
      case 'V': push(cx, num() + oy); break;
      case 'C': { const a = num() + ox, b = num() + oy, c = num() + ox, e = num() + oy; cubic(a, b, c, e, num() + ox, num() + oy); break; }
      case 'S': {
        const r: Pt = lastCtrl && (prevCmd === 'C' || prevCmd === 'S') ? [2 * cx - lastCtrl[0], 2 * cy - lastCtrl[1]] : [cx, cy];
        const c = num() + ox, e = num() + oy;
        cubic(r[0], r[1], c, e, num() + ox, num() + oy);
        break;
      }
      case 'Q': { const a = num() + ox, b = num() + oy; quad(a, b, num() + ox, num() + oy); break; }
      case 'T': {
        const r: Pt = lastCtrl && (prevCmd === 'Q' || prevCmd === 'T') ? [2 * cx - lastCtrl[0], 2 * cy - lastCtrl[1]] : [cx, cy];
        quad(r[0], r[1], num() + ox, num() + oy);
        break;
      }
      case 'A': { const rx = num(), ry = num(), ph = num(), la = flag(), sw = flag(); arc(rx, ry, ph, la, sw, num() + ox, num() + oy); break; }
      case 'Z': cx = sx; cy = sy; close(true); break;
      default: throw new Error(`unsupported path command '${cmd}'`);
    }
    lastCmd = cmd;
  }
  close();
  for (const r of rings) {
    // Drop a closing point that repeats the start.
    const a = r[0]!, b = r[r.length - 1]!;
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9) r.pop();
  }
  for (const l of lines) {
    const a = l.points[0]!, b = l.points[l.points.length - 1]!;
    if (l.closed && l.points.length > 2 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9) l.points.pop();
  }
  return { rings, lines, ringOf, reach };
}

/**
 * The point between `a` and `b` that runs furthest past either end of their chord, or −1 when none does by more than
 * the tolerance. Asked once every point is within tolerance of the chord's LINE: that distance reads 0 for a stroke
 * that doubles back (`M -1 0 L 1 0 L 0 0`), so on its own it dropped the tip and drew the line short (F179). A second
 * look, rather than one distance to the segment, so every split the line distance makes stays where it was and an
 * outline without a turn-back flattens to exactly the points it always did.
 */
function turnBack(at: (k: number) => Pt, a: number, b: number): number {
  const A = at(a), B = at(b);
  const dx = B[0] - A[0], dy = B[1] - A[1], len2 = dx * dx + dy * dy;
  let best = -1, bd = PATH_TOLERANCE * PATH_TOLERANCE; // squared: this scan runs once per kept point, and hypot is slow
  for (let k = a + 1; k < b; k++) {
    const P = at(k);
    const px = P[0] - A[0], py = P[1] - A[1], along = px * dx + py * dy;
    const d = along < 0 ? px * px + py * py : along > len2 ? (P[0] - B[0]) ** 2 + (P[1] - B[1]) ** 2 : 0;
    if (d > bd) { bd = d; best = k; }
  }
  return best;
}

/** Douglas–Peucker on an open polyline at the flattening tolerance. */
function simplifyLine(r: Pt[]): Pt[] {
  if (r.length <= 2) return r;
  const keep = new Uint8Array(r.length);
  keep[0] = 1; keep[r.length - 1] = 1;
  const at = (k: number): Pt => r[k]!;
  const stack: Array<[number, number]> = [[0, r.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const A = r[a]!, B = r[b]!;
    const dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy);
    let best = -1, bd = 0;
    for (let k = a + 1; k < b; k++) {
      const P = r[k]!;
      const d = len > 1e-12 ? Math.abs(dx * (A[1] - P[1]) - dy * (A[0] - P[0])) / len : Math.hypot(P[0] - A[0], P[1] - A[1]);
      if (d > bd) { bd = d; best = k; }
    }
    if (!(bd > PATH_TOLERANCE)) best = turnBack(at, a, b);
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return r.filter((_, k) => keep[k] === 1);
}

/**
 * Douglas–Peucker on a closed ring at the flattening tolerance: drops points
 * that sit on (or within PATH_TOLERANCE of) the line through their neighbours,
 * so a hand-sampled polyline costs only the points that change its outline.
 * `stroked`: also keep a turn-back's tip (see turnBack). A fill leaves it out:
 * a spur along one line encloses nothing to paint.
 */
function simplifyRing(r: Pt[], stroked = false): Pt[] {
  if (r.length <= 4) return r;
  // Split the ring at vertex 0 and the vertex farthest from it; simplify both halves.
  let far = 0, fd = -1;
  for (let k = 1; k < r.length; k++) {
    const d = (r[k]![0] - r[0]![0]) ** 2 + (r[k]![1] - r[0]![1]) ** 2;
    if (d > fd) { fd = d; far = k; }
  }
  const keep = new Uint8Array(r.length);
  keep[0] = 1; keep[far] = 1;
  const at = (k: number): Pt => r[k % r.length]!;
  const stack: Array<[number, number]> = [[0, far], [far, r.length]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const A = at(a), B = at(b);
    const dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy);
    let best = -1, bd = 0;
    // `b` is at most the ring's length, so every point between is in range without the wrap.
    for (let k = a + 1; k < b; k++) {
      const P = r[k]!;
      const d = len > 1e-12 ? Math.abs(dx * (A[1] - P[1]) - dy * (A[0] - P[0])) / len : Math.hypot(P[0] - A[0], P[1] - A[1]);
      if (d > bd) { bd = d; best = k; }
    }
    if (!(bd > PATH_TOLERANCE)) best = stroked ? turnBack(at, a, b) : -1;
    if (best >= 0) {
      keep[best % r.length] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  return r.filter((_, k) => keep[k] === 1);
}

/**
 * A closed subpath as its stroke draws it. Its fill `ring` has the same points
 * unless one of the ring's edges skips a turn-back's tip, so only then is it
 * simplified again.
 */
function strokeRing(raw: Pt[], ring: Pt[] | undefined): Pt[] {
  if (!ring) return simplifyRing(raw, true);
  if (ring.length === raw.length) return ring;
  const at = (k: number): Pt => raw[k % raw.length]!;
  let a = 0, next = 1;
  for (let k = 1; k <= raw.length; k++) {
    if (k < raw.length && raw[k] !== ring[next]) continue;
    if (turnBack(at, a, k) >= 0) return simplifyRing(raw, true);
    a = k;
    next++;
  }
  return ring;
}

function signedArea(r: Pt[]): number {
  let a = 0;
  for (let k = 0; k < r.length; k++) {
    const p = r[k]!, q = r[(k + 1) % r.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function inside(pt: Pt, r: Pt[]): boolean {
  let c = false;
  for (let k = 0, j = r.length - 1; k < r.length; j = k++) {
    const a = r[k]!, b = r[j]!;
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/** How close to an edge counts as on it: twice the flattening tolerance, so a flattened curve still meets the vertex it was drawn through. */
const ON_EDGE = 2 * PATH_TOLERANCE;

/** `pt` within ON_EDGE of one of `r`'s edges. */
function onEdge(pt: Pt, r: Pt[]): boolean {
  for (let k = 0, j = r.length - 1; k < r.length; j = k++) {
    const a = r[j]!, b = r[k]!;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / len2)) : 0;
    const ex = a[0] + dx * t - pt[0], ey = a[1] + dy * t - pt[1];
    if (ex * ex + ey * ey <= ON_EDGE * ON_EDGE) return true;
  }
  return false;
}

/**
 * Every vertex of `sub` inside `r` or on its edge, and `sub` not lying wholly
 * on the edge (bbox first): `sub` is nested in `r`, not merely overlapping
 * it. A vertex ON the edge counts as inside (X585): a hole cut into a wall
 * from its rim, a notch, a mouth touching the face's outline, is still a
 * hole. A ray cast decides a point exactly on an edge by which side of the
 * ray it falls, so a hole touching the top edge used to cut while the same
 * hole touching the bottom was filled.
 */
function containsRing(r: Pt[], rb: Box, sub: Pt[], sb: Box): boolean {
  if (sb.x0 < rb.x0 - ON_EDGE || sb.x1 > rb.x1 + ON_EDGE || sb.y0 < rb.y0 - ON_EDGE || sb.y1 > rb.y1 + ON_EDGE) return false;
  let strictly = false;
  for (const p of sub) {
    if (inside(p, r)) strictly = true;
    else if (!onEdge(p, r)) return false;
  }
  if (strictly) return true;
  // Every vertex on the edge (a triangle notch with its corners on the
  // rim): nested when its centre is inside.
  let cx = 0, cy = 0;
  for (const p of sub) { cx += p[0]; cy += p[1]; }
  const c: Pt = [cx / sub.length, cy / sub.length];
  return !onEdge(c, r) && inside(c, r);
}

interface Box { x0: number; x1: number; y0: number; y1: number }
function boxOf(r: Pt[]): Box {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const [x, y] of r) { b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); }
  return b;
}

/**
 * Subpaths → one ring the nonzero fill paints as the author meant, whatever
 * direction each was drawn in or which came first. Containment decides
 * (every vertex inside, not just one):
 *   - a subpath inside nothing is solid;
 *   - inside a filled region (its smallest container is filled), a hole;
 *   - inside a hole, solid again (an island: a pupil in an eye-spot ring);
 *   - one that only partly overlaps another stays solid and merges with it
 *     (a vein crossing a vein, a leaflet over its stem), never cutting it.
 * Each subpath gets a winding multiplicity m so the net winding just inside
 * it is exactly 1 (filled) or 0 (empty), counting every container — so a
 * window through two overlapping walls is wound −2 and still opens. A ring
 * with |m| > 1 is traced |m| times; m = 0 drops it. Pieces join the ring so
 * far by zero-width bridges at the closest vertex pair: the "retrace the
 * hole" trick FORMAT.md teaches by hand, done by the compiler.
 */
function traceRings(rings: Pt[][]): Pt[][] {
  if (rings.length === 0) return [];
  const boxes = rings.map(boxOf);
  const areas = rings.map((r) => Math.abs(signedArea(r)));
  // Largest first, so every container is decided before what it contains.
  const order = rings.map((_, i) => i).sort((p, q) => areas[q]! - areas[p]!);
  const mult = new Array<number>(rings.length).fill(0);
  const net = new Array<number>(rings.length).fill(0);
  const done: number[] = [];
  for (const n of order) {
    const containers = done.filter((m) => areas[m]! > areas[n]! && containsRing(rings[m]!, boxes[m]!, rings[n]!, boxes[n]!));
    const around = containers.reduce((sum, m) => sum + mult[m]!, 0);
    let want = 1;
    if (containers.length) {
      const parent = containers.reduce((p, m) => (areas[m]! < areas[p]! ? m : p));
      want = net[parent] !== 0 ? 0 : 1;
    }
    net[n] = want;
    mult[n] = want - around;
    done.push(n);
  }
  const traced: Pt[][] = [];
  let tracedPoints = 0;
  const trace = (r: Pt[], m: number): void => {
    const o = Math.sign(signedArea(r)) === Math.sign(m) ? r : r.slice().reverse();
    const reps = Math.abs(m);
    // Bound what tracing emits (rings × their points), not just the ring count:
    // a ring traced m times flattens to m copies of its points.
    tracedPoints += reps * r.length;
    if (traced.length + reps > MAX_TRACED_RINGS) throw new Error(`path exceeds ${MAX_TRACED_RINGS} overlapping rings`);
    if (tracedPoints > MAX_TRACED_POINTS) throw new Error(`path traces more than ${MAX_TRACED_POINTS} points`);
    for (let k = 0; k < reps; k++) traced.push(o);
  };
  for (let n = 0; n < rings.length; n++) {
    if (mult[n] !== 0) trace(rings[n]!, mult[n]!);
  }
  // In auto a hole is a stencil cut-out through the whole layer. A solid that
  // only partly crosses a hole (a window across the seam where a tower's top
  // overlaps its base; a spoke across a ring's opening) is cancelled where it
  // covers the hole: add (solid ∩ hole) wound against it. Exact for a convex
  // hole (windows, ovals, circles); a concave hole cuts only what contains it.
  // For each solid, the holes it partly crosses; only the OUTERMOST of those
  // cut it — a hole inside another hole is already in the cut region, and
  // cutting twice would wind the solid back to −1 (visible again).
  const holes = rings.map((_, n) => n).filter((n) => net[n] === 0 && mult[n] !== 0 && isConvex(rings[n]!));
  for (let m = 0; m < rings.length; m++) {
    if (mult[m]! <= 0) continue;
    const bm = boxes[m]!;
    const crossing = holes.filter((n) => {
      const bn = boxes[n]!;
      if (n === m || bm.x1 <= bn.x0 || bm.x0 >= bn.x1 || bm.y1 <= bn.y0 || bm.y0 >= bn.y1) return false;
      return !containsRing(rings[m]!, bm, rings[n]!, bn) && !containsRing(rings[n]!, bn, rings[m]!, bm);
    });
    for (const n of crossing) {
      if (crossing.some((o) => o !== n && areas[o]! > areas[n]! && containsRing(rings[o]!, boxes[o]!, rings[n]!, boxes[n]!))) continue;
      const piece = clipToConvex(rings[m]!, rings[n]!);
      if (piece.length >= 3 && Math.abs(signedArea(piece)) > 1e-9) trace(piece, -mult[m]!);
    }
  }
  return traced;
}

function isConvex(r: Pt[]): boolean {
  let sign = 0;
  for (let k = 0; k < r.length; k++) {
    const a = r[k]!, b = r[(k + 1) % r.length]!, c = r[(k + 2) % r.length]!;
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 1e-12) continue;
    if (sign === 0) sign = Math.sign(z);
    else if (Math.sign(z) !== sign) return false;
  }
  return true;
}

/** Sutherland–Hodgman: `subject` clipped to the convex polygon `clip`. */
function clipToConvex(subject: Pt[], clip: Pt[]): Pt[] {
  const o = Math.sign(signedArea(clip)) || 1;
  let out = subject;
  for (let k = 0; k < clip.length && out.length; k++) {
    const a = clip[k]!, b = clip[(k + 1) % clip.length]!;
    const side = (p: Pt): number => o * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
    const cut = (p: Pt, q: Pt): Pt => { const sp = side(p), sq = side(q), t = sp / (sp - sq); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; };
    const next: Pt[] = [];
    for (let i = 0; i < out.length; i++) {
      const p = out[i]!, q = out[(i + 1) % out.length]!;
      const pin = side(p) >= 0, qin = side(q) >= 0;
      if (pin) next.push(p);
      if (pin !== qin) next.push(cut(p, q));
    }
    out = next;
  }
  return out;
}

/** Join rings into one by zero-width bridges at the closest vertex pairs; windings kept as given. */
function bridge(rings: Pt[][]): Pt[] {
  if (rings.length === 0) return [];
  let ring = rings[0]!.slice();
  for (let n = 1; n < rings.length; n++) {
    const sub = rings[n]!;
    let bi = 0, bj = 0, best = Infinity;
    for (let a = 0; a < ring.length; a++) {
      const ax = ring[a]![0], ay = ring[a]![1];
      for (let b = 0; b < sub.length; b++) {
        const dx = ax - sub[b]![0], dy = ay - sub[b]![1];
        const dd = dx * dx + dy * dy;
        if (dd < best) { best = dd; bi = a; bj = b; }
      }
    }
    const rot = sub.slice(bj).concat(sub.slice(0, bj));
    ring = ring.slice(0, bi + 1).concat(rot, [rot[0]!, ring[bi]!], ring.slice(bi + 1));
  }
  return ring;
}

/** Points a path polygon draws per frame: every part's fill ring (when filled) plus its stroked lines. */
export function pathPointCount(s: PolygonSprite): number {
  let n = 0;
  for (const p of pathParts(s)) {
    if (p.fill) n += p.flat.points.length;
    if (p.stroke) for (const l of p.flat.lines) n += l.points.length;
  }
  return n;
}

/**
 * Per-frame drawing cost of a path polygon in "flat fill point" units: a
 * gradient fill costs about twice a flat one, a stroked point about three
 * times. The render-once cache decides by cost, so a lightly-pointed but
 * shaded and inked drawing still earns its bitmap.
 */
export function pathDrawCost(s: PolygonSprite): number {
  let c = 0;
  for (const p of pathParts(s)) {
    if (p.fill) c += p.flat.points.length * (p.gradient ? 2 : 1);
    if (p.stroke) for (const l of p.flat.lines) c += l.points.length * 3;
  }
  return c;
}

/** A path drawing of at least this cost is painted from one bitmap of itself once it holds still. */
export const PATH_BLIT_MIN_POINTS = 128;

/** Largest bitmap (device px) a moving or turning drawing is painted from: beyond it a resampled (and maybe rotated) copy costs more than the fills. */
export const PATH_SPRITE_MAX_PIXELS = 512 * 512;
/** Outline points per million device pixels a bitmap must carry to beat a direct fill: big simple shapes (a skyline wall) fill faster than they blit. */
export const PATH_BLIT_MIN_DENSITY = 1500;

/**
 * Whether the canvas composites a drawing's parts one at a time, so overlapping
 * parts of a `lighter` / `screen` / `multiply` (or translucent) drawing build
 * up on each other. A drawing heavy for its size is composited once, as one
 * picture, when it is painted from its bitmap.
 *
 * `sx`, `sy` are the device pixels one unit of the drawing's box covers per
 * axis (`pathFrame`): a big sparse drawing is never worth a bitmap, nor is a
 * big or stretched one that `moves` (travels, turns or changes size). Without
 * them only the drawing's weight is judged.
 *
 * True is certain; false means "once its paint holds still": while a colour or
 * shape glides, or past the bitmap memory cap, any drawing is painted part by part.
 */
export function partsCompositeAlone(s: PolygonSprite, sx?: number, sy = sx, moves = false): boolean {
  const cost = pathDrawCost(s);
  if (cost < PATH_BLIT_MIN_POINTS) return true;
  if (sx === undefined || sy === undefined) return false;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const { box: b } of pathParts(s)) {
    x0 = Math.min(x0, b.cx - b.hw); x1 = Math.max(x1, b.cx + b.hw);
    y0 = Math.min(y0, b.cy - b.hh); y1 = Math.max(y1, b.cy + b.hh);
  }
  const px = (x1 - x0) * sx * (y1 - y0) * sy;
  return moves ? px > PATH_SPRITE_MAX_PIXELS || sx !== sy : cost / (px / 1e6) < PATH_BLIT_MIN_DENSITY;
}

/**
 * A part's stroke as thin quads (one per segment, `width` unit-box units
 * wide), scaled by `radius` px and centred on (0,0): what perception
 * rasterises for a stroke. Joints overlap a little; perception clamps.
 */
export function partStrokeQuads(part: ResolvedPart, radius: number): Array<Array<{ x: number; y: number }>> {
  if (!part.stroke) return [];
  const hw = (part.stroke.width * radius) / 2;
  const out: Array<Array<{ x: number; y: number }>> = [];
  for (const l of strokeLines(part)) {
    const pts = l.points;
    const n = l.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      const ax = a[0] * radius, ay = a[1] * radius, bx = b[0] * radius, by = b[1] * radius;
      const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * hw, ny = (dx / len) * hw;
      out.push([{ x: ax + nx, y: ay + ny }, { x: bx + nx, y: by + ny }, { x: bx - nx, y: by - ny }, { x: ax - nx, y: ay - ny }]);
    }
  }
  return out;
}

/** Every part's stroke quads together (see partStrokeQuads). */
export function pathStrokeQuads(s: PolygonSprite, radius: number): Array<Array<{ x: number; y: number }>> {
  return pathParts(s).flatMap((p) => partStrokeQuads(p, radius));
}
