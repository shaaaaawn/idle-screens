/**
 * Perception tools for non-vision agents. Everything here is computed
 * ANALYTICALLY from the spec — positions, sizes, and alphas are pure functions
 * of (seed, t), so no canvas or renderer is involved: these run in Node, are
 * fully deterministic, and are cheap enough to call in an authoring loop.
 *
 * The design premise: a text model doesn't need mimicked eyes, it needs vision
 * translated into modalities it is already strong in —
 * - a compact PICTURE it can actually read (braille luminance map: each Unicode
 *   braille char encodes a 2×4 dot cell, ~8× ASCII resolution per token),
 * - 1D structure (row/column luminance profiles — the skeleton of a composition),
 * - OBJECT-level ranking (dominance: where does the eye go),
 * - RELATIVE judgement (diffScenes: "is B better than A" beats "is A good"),
 * - MOTION as numbers (per-layer displacement stats).
 */
import { createRng } from '@idle-screens/core';
import { adviseSpec } from './advise';
import { cohesionOf, type LayerCohesion } from './cohesion';
import { backgroundLuma, backgroundRgb, hexLuma, hexRgb, relativeLuminance, rgbLuma, spriteHex, spriteLuma, spriteRgb, type Rgb } from './luma';
import { FIELD_RASTER_SHORT_SIDE, fieldRgbAt, fieldSampleTime, rgb255Luma } from './field';
import { FONT_PX_RE, entityColor, barBox, barFraction, flattenSprite, gradientSpace, isPathPolygon, pathFrame, isShapedSprite, gradientStopWeights, lineInkArea, partInkArea, pathInkArea, pathParts, polygonArea, polygonInkArea, polygonUnitRing, ringFill, type ResolvedPart, polygonFill, polygonFillRule, polygonPoints, strokeDrawnSamples, strokeLines, strokeSamples, strokeTaper, strokeWidthPx, type PolygonSprite } from './shapes';
import { trailEchoes, trailFillBudget } from './trail';
import {
  alphaAt,
  breakTextBlock, textBlockText,
  buildEntities,
  headingAt,
  lifeAlphaAt,
  lifeStaggerAt,
  linkEdges,
  linkPoint,
  linkFlowWidth,
  linkMaxDistPx,
  positionAt,
  revealState,
  rotationAt,
  sizeAt,
  textBlockAnchorOffset,
  textMetricsClassFor,
  textWidthEm,
  entityScales,
  trailSince,
  type Entity,
} from './simulate';
import { bedRenderSeed, normalizeSeed, resolveSegment, segmentRenderSeed } from './sequence';
import { groupOf, maxAxisScale, paintMap, paintOpacity, paintRotation, paintSize, sweptBox, transformOrigin, transformRangeOf, type Pt, type TransformRange } from './paint';
import { resolveTimelineAt } from './timeline';
import { LIMITS, type IdleSequence, type LayerSpec, type PathGradient, type SaverSpec } from './types';

// ---------------------------------------------------------------------------
// Calibration constants
//
// The knob that tunes how closely this analytical model matches the real
// canvas. Kept at module level so a calibration pass has one place to look —
// it is not a per-entity detail. (A second, GLOW_SPREAD, modelled an additive
// halo past a soft sprite's radius; the canvas draws none, and pixel truth
// removed it — perception-lab S1-03b, S1-07.)
// ---------------------------------------------------------------------------

/**
 * How much more visually prominent line-like ink is than the same area of fill.
 * Rings, streaks and link lines catch the eye far more than their pixel area
 * implies, so weighting dominance by raw area alone makes a bright ring lose to
 * a dim disc. Also a first-pass estimate.
 */
const LINE_SALIENCE = 3.5;

/**
 * How many past-frame samples model the `ghosting` smear. The live renderer
 * composites every 60 fps frame with persistence `g`, so ink from m frames ago
 * survives at weight g^m; the analytic model samples that decay at GHOST_TAPS
 * points across the visible window (until weight falls below 1/255, capped at
 * LIMITS.maxGhostReplayFrames — the same bound as the renderer's seek warm-up
 * replay), each tap carrying its bracket's summed weight. More taps sharpen the
 * smear's shape; the total energy is set by `g`, not by this constant.
 */
const GHOST_TAPS = 12;

/**
 * A polygon whose bounding diameter spans at least this many grid cells is
 * rasterized by its real outline; below it, it splats as its circumscribed
 * disc weighted by `polygonFill`, exactly as before. The two do NOT agree at
 * the boundary: the disc path lights every cell whose centre is within half a
 * cell of the rim at full weight, so it over-reports a small glyph's ink (12
 * hexagons just under 3 cells: mean deviation 0.022 against an analytic 0.014;
 * the outline gives 0.013). Circles carry the same dilation, and keeping it
 * for small polygons keeps a hexagon and a disc of one size reading alike.
 * Above the threshold the disc is materially wrong for any non-round glyph — a
 * full-width flat band reads as a circle, a ridge silhouette as a dome.
 */
const POLYGON_OUTLINE_CELLS = 3;

/** Sub-scanlines per grid row when rasterizing a polygon outline. */
const POLYGON_SCANLINES = 4;

// ---------------------------------------------------------------------------
// Shared scene construction (mirrors describeScene/adviseSpec)
// ---------------------------------------------------------------------------

interface BuiltScene {
  w: number;
  h: number;
  scale: number;
  /** Normalized exactly like `SpecInstance.seed` (0 is falsy, so it lands on 1). */
  seed: number;
  layers: Array<{ layer: LayerSpec; entities: Entity[] }>;
  byKey: Map<string, Entity[]>;
  /** Entities of layers with a paint `transform` — null (every scene without one) skips the lookup. */
  transforms: Map<Entity, (p: Pt) => Pt> | null;
}


export interface PerceiveOptions {
  viewport?: { width: number; height: number };
  seed?: number;
  /** Sample time in ms. Default 5000 (past all typical life.enter staging). */
  t?: number;
}

function buildScene(spec: SaverSpec, opts: PerceiveOptions): BuiltScene {
  const { width: w, height: h } = opts.viewport ?? { width: 1920, height: 1080 };
  // Normalized exactly like `SpecInstance.seed` — a valid `seed: 0` lands on 1,
  // matching the renderer, and this same normalized value is reused for field
  // background sampling (see `luminanceGrid`) so both agree on one seed.
  const seed = normalizeSeed(opts.seed ?? spec.seed ?? 42);
  const { scale, countScale } = entityScales(spec, w, h);
  const rng = createRng(seed);
  const layers = spec.layers.map((layer) => ({ layer, entities: buildEntities(layer, rng, w, h, scale, countScale) }));
  const byKey = new Map<string, Entity[]>();
  for (const { layer, entities } of layers) if (layer.key) byKey.set(layer.key, entities);
  let transforms: Map<Entity, (p: Pt) => Pt> | null = null;
  for (const { layer, entities } of layers) {
    // Layer transform (about its origin) wrapped by its group's — see paint.ts.
    const map = paintMap(spec, layer, w, h, scale);
    if (!map) continue;
    transforms ??= new Map();
    for (const e of entities) transforms.set(e, map);
  }
  return { w, h, scale, seed, layers, byKey, transforms };
}

/** Where the marks `links.to` names are, for `pairs` links that leave their layer. */
function linkTargets(scene: BuiltScene, links: { mode?: string; to?: string }, t: number): Array<{ x: number; y: number }> | undefined {
  return links.mode !== 'pairs' || links.to === undefined ? undefined : scene.byKey.get(links.to)?.map((e) => posOf(scene, e, t));
}

/** Position with layer-parented-orbit resolution (matches the renderer). */
function posOf(scene: BuiltScene, e: Entity, t: number): { x: number; y: number } {
  const p = positionAt(e, t, scene.w, scene.h);
  if (e.orbitParent) {
    const parent = scene.byKey.get(e.orbitParent)?.[0];
    if (parent) {
      const pp = positionAt(parent, t, scene.w, scene.h);
      p.x += pp.x;
      p.y += pp.y;
    }
  }
  const map = scene.transforms?.get(e);
  return map ? map(p) : p;
}

/**
 * Text bounding box + anchor, matching the renderer's font rule: a CSS
 * shorthand containing a px size overrides the seeded per-entity size.
 * Returns the box CENTRE (accounting for align/baseline) and half-extents.
 */
/**
 * The renderer's font scale (compile.ts fontScale): a font's own px size is
 * authored for the reference viewport and drawn at min(w, h) / reference of it.
 */
function fontScaleFor(spec: SaverSpec, w: number, h: number): number {
  return spec.units === 'px' ? 1 : Math.min(w, h) / (spec.referenceViewport ?? LIMITS.referenceViewport);
}

/** Px size a text sprite draws at: its font's px × the font scale, else the entity's size. */
function textFontPx(s: Extract<LayerSpec['sprite'], { kind: 'text' }>, size: number, fontScale: number): number {
  const m = s.font ? FONT_PX_RE.exec(s.font) : null;
  return m ? Number(m[1]) * fontScale : size;
}

function textBox(
  s: Extract<LayerSpec['sprite'], { kind: 'text' }>,
  e: Entity,
  p: { x: number; y: number },
  fontScale: number,
  unitScale: number,
): { cx: number; cy: number; halfX: number; halfY: number } {
  const fh = textFontPx(s, e.size, fontScale);
  const str = s.strings[e.spriteIndex] ?? s.strings[0] ?? '';
  // `maxWidth` squeezes the string to fit (fillText's maxWidth), so the box does too.
  // The same per-glyph metrics the advisories and textBlock layout use (a
  // full-width glyph a whole em, X614; monospace by its advance), over the
  // whole string the renderer paints.
  const est = fh * textWidthEm(str, textMetricsClassFor(s.font));
  const fw = s.maxWidth ? Math.min(est, s.maxWidth * unitScale) : est;
  const align = s.align ?? 'center';
  const baseline = s.baseline ?? 'middle';
  return {
    cx: align === 'left' ? p.x + fw / 2 : align === 'right' ? p.x - fw / 2 : p.x,
    cy: baseline === 'top' ? p.y + fh * 0.6 : baseline === 'bottom' ? p.y - fh * 0.6 : p.y,
    halfX: fw / 2,
    halfY: fh * 0.6,
  };
}

function textBlockBox(
  s: Extract<LayerSpec['sprite'], { kind: 'textBlock' }>,
  _e: Entity,
  p: { x: number; y: number },
  w: number,
  h: number,
): { cx: number; cy: number; halfX: number; halfY: number } {
  const unitScale = Math.min(w, h);
  const fsPx = s.fontSize * unitScale;
  const lh = (s.lineHeight ?? 1.4) * fsPx;
  const maxWPx = s.maxWidth * unitScale;
  const maxWEm = maxWPx / fsPx;
  const lines = breakTextBlock(textBlockText(s), maxWEm, textMetricsClassFor(s.font));
  const totalH = lines.length * lh;
  const maxLineW = lines.reduce((m, l) => Math.max(m, l.widthEm), 0) * fsPx;
  const align = s.align ?? 'left';
  const cx = align === 'center' ? p.x + maxWPx / 2
    : align === 'right' ? p.x + maxWPx - maxLineW / 2
    : p.x + maxLineW / 2;
  // Anchor moves the whole block the same way the renderer does (0,0 when absent).
  const { dx, dy } = textBlockAnchorOffset(s, maxWPx, maxLineW, totalH);
  return {
    cx: cx + dx,
    cy: p.y + totalH / 2 + dy,
    halfX: maxLineW / 2,
    halfY: totalH / 2,
  };
}

/**
 * Effective reveal fraction of a textBlock at time t (1 = fully shown).
 * Mirrors the renderer's `revealState` exactly — same line breaking, same
 * grapheme counting — so the perceived ink matches the painted ink.
 */
function textBlockRevealFraction(
  s: Extract<LayerSpec['sprite'], { kind: 'textBlock' }>,
  w: number,
  h: number,
  t: number,
): number {
  if (!s.reveal) return 1;
  const unitScale = Math.min(w, h);
  const maxWEm = (s.maxWidth * unitScale) / (s.fontSize * unitScale);
  const lines = breakTextBlock(textBlockText(s), maxWEm, textMetricsClassFor(s.font));
  const rs = revealState(lines, s.reveal, t);
  if (rs.glyphAlphas) {
    // glyphFade paints partial-alpha glyphs, so the ink fraction is the mean
    // glyph alpha, not the frontier progress.
    let sum = 0;
    let n = 0;
    for (const line of rs.glyphAlphas) for (const a of line) { sum += a; n++; }
    return n > 0 ? sum / n : 1;
  }
  return rs.progress;
}

// ---------------------------------------------------------------------------
// Polygon outline rasterization
// ---------------------------------------------------------------------------

/**
 * Fraction of each cell in the window [c0..c1]×[r0..r1] that a polygon fills,
 * row-major within the window. Scanline with the canvas's own `nonzero` rule:
 * each sub-scanline collects signed edge crossings (half-open in y, so a
 * horizontal edge or a vertex on the line is counted once), and the spans where
 * the winding is nonzero are split exactly across the cells they cross. So
 * coverage is exact horizontally and POLYGON_SCANLINES-sampled vertically, and
 * a self-intersecting outline fills both lobes, as `ctx.fill()` does.
 */
/**
 * Where unit-box point (u, v) falls along a path gradient, in stop units (0..1
 * between the gradient's ends, unclamped). A radial one runs from its `focus`
 * (its centre, by default) to its circle, as the canvas draws it: the largest
 * position whose circle passes through the point. -Infinity where none does: a
 * focus on or outside the circle leaves everything beyond its cone unpainted.
 */
export function gradientPosition(gr: PathGradient, u: number, v: number): number {
  if (gr.type === 'linear') {
    const dx = gr.to[0] - gr.from[0], dy = gr.to[1] - gr.from[1];
    return ((u - gr.from[0]) * dx + (v - gr.from[1]) * dy) / (dx * dx + dy * dy || 1);
  }
  const [fx, fy] = gr.focus ?? gr.center;
  const ex = gr.center[0] - fx, ey = gr.center[1] - fy;
  if (ex === 0 && ey === 0) return Math.hypot(u - fx, v - fy) / gr.radius;
  // |p - t·e| = t·radius, with p from the focus and e the focus-to-centre step: a·t² + 2b·t - c = 0.
  const px = u - fx, py = v - fy;
  const a = gr.radius * gr.radius - ex * ex - ey * ey;
  const b = px * ex + py * ey;
  const c = px * px + py * py;
  if (Math.abs(a) < 1e-9) return b > 0 ? c / (2 * b) : -Infinity;
  const root = b * b + a * c;
  const t = a > 0 ? (Math.sqrt(root) - b) / a : (b + Math.sqrt(root)) / -a;
  return root >= 0 && t >= 0 ? t : -Infinity;
}

/** A path gradient at unit-box point (u, v): luma and opacity of the interpolated stop. */
function gradientAt(gr: PathGradient, u: number, v: number): { luma: number; rgb: Rgb; opacity: number } {
  let t = gradientPosition(gr, u, v);
  const st = gr.stops;
  if (t === -Infinity) return { luma: 0, rgb: { r: 0, g: 0, b: 0 }, opacity: 0 };
  t = Math.max(st[0]!.at, Math.min(st[st.length - 1]!.at, t));
  let k = 0;
  while (k < st.length - 2 && t > st[k + 1]!.at) k++;
  const A = st[k]!, B = st[Math.min(k + 1, st.length - 1)]!;
  const w = B.at > A.at ? (t - A.at) / (B.at - A.at) : 0;
  const ca = hexRgb(A.color), cb = hexRgb(B.color);
  return {
    luma: hexLuma(A.color) * (1 - w) + hexLuma(B.color) * w,
    rgb: { r: ca.r * (1 - w) + cb.r * w, g: ca.g * (1 - w) + cb.g * w, b: ca.b * (1 - w) + cb.b * w },
    opacity: (A.opacity ?? 1) * (1 - w) + (B.opacity ?? 1) * w,
  };
}

function polygonCellCoverage(
  pts: Array<{ x: number; y: number }>,
  cellW: number,
  cellH: number,
  c0: number,
  c1: number,
  r0: number,
  r1: number,
  evenodd = false,
): Float64Array {
  const nc = c1 - c0 + 1;
  const cov = new Float64Array(nc * (r1 - r0 + 1));
  const xMin = c0 * cellW;
  const xMax = (c1 + 1) * cellW;
  const share = 1 / POLYGON_SCANLINES;
  const hits: Array<{ x: number; dir: number }> = [];
  const addSpan = (row: number, xa: number, xb: number): void => {
    const a = Math.max(xMin, xa);
    const b = Math.min(xMax, xb);
    if (!(b > a)) return;
    const first = Math.max(c0, Math.floor(a / cellW));
    const last = Math.min(c1, Math.floor(b / cellW));
    for (let c = first; c <= last; c++) {
      const len = Math.min(b, (c + 1) * cellW) - Math.max(a, c * cellW);
      if (len > 0) cov[row * nc + (c - c0)]! += (len / cellW) * share;
    }
  };
  for (let r = r0; r <= r1; r++) {
    for (let k = 0; k < POLYGON_SCANLINES; k++) {
      const y = (r + (k + 0.5) / POLYGON_SCANLINES) * cellH;
      hits.length = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        const q = pts[(i + 1) % pts.length]!;
        const down = p.y <= y && q.y > y;
        if (!down && !(q.y <= y && p.y > y)) continue;
        hits.push({ x: p.x + ((y - p.y) / (q.y - p.y)) * (q.x - p.x), dir: down ? 1 : -1 });
      }
      if (hits.length < 2) continue;
      hits.sort((m, n) => m.x - n.x);
      let wind = 0;
      let start = 0;
      const filled = (w: number): boolean => (evenodd ? (w & 1) !== 0 : w !== 0);
      for (const hit of hits) {
        const before = filled(wind);
        wind += hit.dir;
        const after = filled(wind);
        if (!before && after) start = hit.x;
        else if (before && !after) addSpan(r - r0, start, hit.x);
      }
    }
  }
  return cov;
}

/** The part of polygon `pts` where `axis` is ≥ `v` (`above`) or ≤ `v` — one Sutherland–Hodgman plane (exact for any polygon: the clip window is convex). */
function clipHalfPlane(pts: Array<{ x: number; y: number }>, axis: 'x' | 'y', v: number, above: boolean): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    const dp = above ? p[axis] - v : v - p[axis];
    const dq = above ? q[axis] - v : v - q[axis];
    if (dp >= 0) out.push(p);
    if ((dp >= 0) !== (dq >= 0)) {
      const k = dp / (dp - dq);
      out.push({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k });
    }
  }
  return out;
}

/** The height of convex polygon `pts` along the vertical line at `x` (0 where it misses). */
function convexHeightAt(pts: Array<{ x: number; y: number }>, x: number): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    const dp = p.x - x;
    const dq = q.x - x;
    // An edge lying on the line (dp = dq = 0) is skipped: its neighbours count its ends.
    if (dp * dq > 0 || dp === dq) continue;
    const y = p.y + (dp / (dp - dq)) * (q.y - p.y);
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  return hi > lo ? hi - lo : 0;
}

/**
 * Fraction of each cell in the window [c0..c1]×[r0..r1] that a CONVEX polygon
 * covers, row-major within the window — exact. For a turned box (rect, bar, a
 * text box), where `polygonCellCoverage`'s POLYGON_SCANLINES sub-scanlines
 * would miss, or double, a plank thinner than a quarter cell tilted a few
 * degrees off level. Each grid row clips the polygon to its band; between
 * two of the band's vertex x's both its chains are straight, so its height
 * is linear there and its area left of any column edge is a sum of
 * trapezoids — a cell's share is the difference at its two edges.
 */
function convexCellCoverage(
  pts: Array<{ x: number; y: number }>,
  cellW: number,
  cellH: number,
  c0: number,
  c1: number,
  r0: number,
  r1: number,
): Float64Array {
  const nc = c1 - c0 + 1;
  const cov = new Float64Array(nc * (r1 - r0 + 1));
  const cellA = cellW * cellH;
  for (let r = r0; r <= r1; r++) {
    const band = clipHalfPlane(clipHalfPlane(pts, 'y', r * cellH, true), 'y', (r + 1) * cellH, false);
    if (band.length < 3) continue;
    const xs = band.map((q) => q.x).sort((m, n) => m - n);
    const hs = xs.map((x) => convexHeightAt(band, x));
    const cum = [0];
    for (let k = 1; k < xs.length; k++) cum.push(cum[k - 1]! + ((hs[k - 1]! + hs[k]!) / 2) * (xs[k]! - xs[k - 1]!));
    const n = xs.length - 1;
    let k = 0;
    // Area left of x; x only grows along a row, so the segment index does too.
    const areaLeft = (x: number): number => {
      if (x <= xs[0]!) return 0;
      while (k < n && xs[k + 1]! <= x) k++;
      if (k === n) return cum[n]!;
      const hx = hs[k]! + ((hs[k + 1]! - hs[k]!) * (x - xs[k]!)) / (xs[k + 1]! - xs[k]!);
      return cum[k]! + ((hs[k]! + hx) / 2) * (x - xs[k]!);
    };
    const first = Math.max(c0, Math.floor(xs[0]! / cellW));
    const last = Math.min(c1, Math.floor(xs[n]! / cellW));
    let left = areaLeft(first * cellW);
    for (let c = first; c <= last; c++) {
      const next = areaLeft((c + 1) * cellW);
      const f = (next - left) / cellA;
      if (f > 0) cov[(r - r0) * nc + (c - c0)] = Math.min(1, f);
      left = next;
    }
  }
  return cov;
}

/** Cells a side when rasterising one outline for its ink (`rasterFill`). */
const INK_RASTER_CELLS = 48;

/**
 * The ink of a filled outline — its area, each part weighted by `weight` at
 * that point when given — and, with `frame`, the ink of the part inside the
 * w × h frame. Both are read on one grid laid over the whole outline (the
 * grid's own scanline rasteriser and fill rule), so the inside share is
 * measured exactly as the whole is.
 */
function rasterFill(ring: Array<{ x: number; y: number }>, evenodd: boolean, weight?: (x: number, y: number) => number, frame?: { w: number; h: number }): { all: number; inside: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of ring) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
  if (ring.length < 3 || !(x1 > x0) || !(y1 > y0)) return { all: 0, inside: 0 };
  const n = INK_RASTER_CELLS;
  const cw = (x1 - x0) / n;
  const ch = (y1 - y0) / n;
  const ink = (pts: Array<{ x: number; y: number }>): number => {
    if (pts.length < 3) return 0;
    const cov = polygonCellCoverage(pts.map((q) => ({ x: q.x - x0, y: q.y - y0 })), cw, ch, 0, n - 1, 0, n - 1, evenodd);
    let sum = 0;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      const f = cov[r * n + c]!;
      if (f > 0) sum += f * (weight ? weight(x0 + (c + 0.5) * cw, y0 + (r + 0.5) * ch) : 1);
    }
    return sum * cw * ch;
  };
  const all = ink(ring);
  if (!frame) return { all, inside: all };
  const { w, h } = frame;
  return { all, inside: ink(clipHalfPlane(clipHalfPlane(clipHalfPlane(clipHalfPlane(ring, 'x', 0, true), 'x', w, false), 'y', 0, true), 'y', h, false)) };
}

const softPolygonFactors = new WeakMap<object, number>();

/**
 * The share of a `soft` polygon's fill its gradient lays down — the
 * renderer's radial gradient (`softProfile`) over its circumradius (a path
 * drawing's unit circle), clipped to the outline. Scale-free, so read once in
 * unit space per sprite.
 */
function softPolygonFactor(s: PolygonSprite): number {
  const hit = softPolygonFactors.get(s);
  if (hit !== undefined) return hit;
  const ring = isPathPolygon(s) ? flattenSprite(s).points.map(([x, y]) => ({ x, y })) : polygonPoints(s, 1);
  const evenodd = polygonFillRule(s) === 'evenodd';
  const plain = rasterFill(ring, evenodd).all;
  const f = plain > 0 ? Math.min(1, rasterFill(ring, evenodd, (x, y) => softProfile(Math.hypot(x, y))).all / plain) : 1;
  softPolygonFactors.set(s, f);
  return f;
}

// ---------------------------------------------------------------------------
// Luminance grid
// ---------------------------------------------------------------------------

export interface LuminanceGrid {
  cols: number;
  rows: number;
  /** Row-major luminance 0..1 including the background. */
  cells: number[];
  /** Per-row background luminance (what an empty scene would be). For a `field` background: each row's mean. */
  background: number[];
  /**
   * Per-cell background luminance, present only for a `field` background
   * (a solid or gradient varies by row alone, and `background` says it all).
   * Coverage, centroid and the profiles deviate from THIS, so the field's own
   * contours never count as content — a bright field is ground, not ink.
   */
  backgroundCells?: number[];
  meanLuminance: number;
  /** Fraction of cells deviating perceptibly (> 0.03) from the background. */
  coverage: number;
  /** Deviation-weighted centre of visual mass as viewport fractions, or null for a flat scene. */
  centroid: { x: number; y: number } | null;
  /** Mean deviation-from-background per row/column — 1D transects of the composition. */
  rowProfile: number[];
  colProfile: number[];
}

export interface LuminanceGridOptions extends PerceiveOptions {
  /** Grid resolution. Defaults 80×48 (→ a 40×12 braille map). */
  cols?: number;
  rows?: number;
}

/** Hard ceiling on any luminance grid side, internal callers included. */
const MAX_GRID_SIDE = 400;

/** The canvas's soft-sprite alpha at radius fraction u: stops 1 @ 0, 0.75 @ 0.35, 0 @ 1 (compile.ts). */
function softProfile(u: number): number {
  if (u <= 0) return 1;
  if (u >= 1) return 0;
  return u <= 0.35 ? 1 - (0.25 * u) / 0.35 : 0.75 * (1 - (u - 0.35) / 0.65);
}

/** Mean of softProfile over a disc's area, ∫₀¹ softProfile(u)·2u du. */
const SOFT_DISC_MEAN = 0.3783;

/**
 * The ink (0..1 of the cell's area) that a disc — or the annulus
 * rInner ≤ |p − (cx, cy)| ≤ rOuter — lays in the cell [x0, x0+cw) × [y0, y0+ch):
 * covered area, weighted by the soft gradient when `soft`. Exact when the cell
 * is wholly outside or inside the shape, or the shape wholly inside the cell;
 * otherwise sampled over the part of the cell the shape's box overlaps, at a
 * spacing set by the radius, so a disc smaller than a cell is never stepped
 * over (perception-lab S1-09: a field of 3 px soft dots read 6× too dark).
 */
function discCellInk(cx: number, cy: number, rOuter: number, rInner: number, soft: boolean, x0: number, y0: number, cw: number, ch: number): number {
  const nx = Math.max(x0, Math.min(cx, x0 + cw)) - cx;
  const ny = Math.max(y0, Math.min(cy, y0 + ch)) - cy;
  const near = Math.hypot(nx, ny);
  const fx = Math.max(Math.abs(x0 - cx), Math.abs(x0 + cw - cx));
  const fy = Math.max(Math.abs(y0 - cy), Math.abs(y0 + ch - cy));
  const far = Math.hypot(fx, fy);
  if (near >= rOuter || far <= rInner) return 0;
  if (far <= rOuter && near >= rInner) return soft ? softProfile(Math.hypot(x0 + cw / 2 - cx, y0 + ch / 2 - cy) / rOuter) : 1;
  if (cx - rOuter >= x0 && cx + rOuter <= x0 + cw && cy - rOuter >= y0 && cy + rOuter <= y0 + ch) {
    return (Math.PI * (soft ? rOuter * rOuter * SOFT_DISC_MEAN : rOuter * rOuter - rInner * rInner)) / (cw * ch);
  }
  const bx0 = Math.max(x0, cx - rOuter);
  const by0 = Math.max(y0, cy - rOuter);
  const sx = Math.min(x0 + cw, cx + rOuter) - bx0;
  const sy = Math.min(y0 + ch, cy + rOuter) - by0;
  if (sx <= 0 || sy <= 0) return 0;
  const step = Math.max(rOuter / 4, 1e-6);
  const ni = Math.max(4, Math.min(16, Math.ceil(sx / step)));
  const nj = Math.max(4, Math.min(16, Math.ceil(sy / step)));
  let ink = 0;
  for (let j = 0; j < nj; j++) {
    for (let i = 0; i < ni; i++) {
      const d = Math.hypot(bx0 + ((i + 0.5) * sx) / ni - cx, by0 + ((j + 0.5) * sy) / nj - cy);
      if (d <= rOuter && d >= rInner) ink += soft ? softProfile(d / rOuter) : 1;
    }
  }
  return ((ink / (ni * nj)) * sx * sy) / (cw * ch);
}

/**
 * Sample the spec into a coarse luminance image — analytically, no renderer.
 * Persistence is modeled, not simulated: because positions are pure functions
 * of (seed, t), `ghosting` is a decayed sum of past-frame splats (weight g^m
 * for ink m frames old, mirroring the renderer's warm-up replay) and `trail`
 * re-uses drawTrail's sampling — past positions with decaying alpha and
 * shrinking radius. Polygons larger than POLYGON_OUTLINE_CELLS are scanned by
 * their real (rotated) outline; smaller ones splat as a fill-weighted disc.
 * Boxes — rect, bar, text, textBlock, emoji — turn with their entity and
 * light the exact area of the turned box in each cell.
 * Remaining approximations (documented, deliberate): background drift is
 * sampled at its rest position. Good enough to perceive composition, focus,
 * balance — and now smear.
 */
/** Clip segment (x0,y0)→(x1,y1) to [0..w, 0..h] via Liang–Barsky; returns [t0, t1] in [0, 1] or null if outside. */
function clipSegmentToViewport(x0: number, y0: number, x1: number, y1: number, w: number, h: number): [number, number] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (!clip(-dx, x0) || !clip(dx, w - x0) || !clip(-dy, y0) || !clip(dy, h - y0)) return null;
  return [t0, t1];
}

export function luminanceGrid(
  spec: SaverSpec,
  opts: LuminanceGridOptions = {},
  /**
   * @internal The largest grid side. 200 for every public caller (a request
   * cannot ask for more); the pattern-hazard check raises it to resolve
   * stripes finer than a 200-cell grid can (see `pattern-hazard.ts`).
   */
  maxSide = 200,
  /**
   * @internal Compute cells in WCAG linear relative luminance (0..1) directly
   * per colour channel instead of gamma-space luma. Used by flash and pattern
   * safety checks so saturated chroma (red/magenta) is not underestimated.
   */
  linear = false,
): LuminanceGrid {
  // A `timeline` resolves at the sample time; without one this is `spec` itself.
  spec = resolveTimelineAt(spec, opts.t ?? 5000);
  const scene = buildScene(spec, opts);
  const t = opts.t ?? 5000;
  const cap = Math.max(8, Math.min(MAX_GRID_SIDE, maxSide));
  const cols = Math.max(8, Math.min(cap, opts.cols ?? 80));
  const rows = Math.max(8, Math.min(cap, opts.rows ?? 48));
  const { w, h, scale } = scene;
  const cellW = w / cols;
  const cellH = h / rows;

  // When `linear` is true (safety checks), track sRGB (R, G, B) per cell
  // through Canvas2D-matching sRGB compositing, then convert each final cell
  // to true WCAG linear relative luminance (0.2126·lin(R) + 0.7152·lin(G) + 0.0722·lin(B)).
  // This matches `srgbToLinear(Y')` identically on greys while eliminating
  // the 4–6× underestimate on saturated red/magenta.
  const rgbR = linear ? new Float64Array(cols * rows) : null;
  const rgbG = linear ? new Float64Array(cols * rows) : null;
  const rgbB = linear ? new Float64Array(cols * rows) : null;

  // Background: vertical gradient (or solid) + optional bottom band — or a
  // field, sampled per cell with the renderer's own function at the same
  // bucketed time, so the grid's ground IS what the raster paints.
  const bg = spec.background;
  const bgRow: number[] = new Array(rows).fill(0);
  let bgCells: number[] | undefined;
  if (!bg || bg.type === 'solid') {
    const col = bg?.color ?? '#05050a';
    bgRow.fill(hexLuma(col));
    if (rgbR && rgbG && rgbB) {
      const c = hexRgb(col);
      rgbR.fill(c.r); rgbG.fill(c.g); rgbB.fill(c.b);
    }
  } else if (bg.type === 'field') {
    bgCells = new Array<number>(cols * rows);
    const short = Math.max(1, Math.min(w, h));
    const seed = scene.seed;
    const ft = fieldSampleTime(bg, t);
    // The canvas paints a field from a raster FIELD_RASTER_SHORT_SIDE cells
    // on the short side (compile.ts drawField; FIELD_RASTER_SHORT_SIDE_LOW on
    // the basic and minimal tiers — this models the default). A grid finer than that reads
    // the raster cell under each grid cell's centre, as the screen shows it,
    // instead of sampling the field per grid cell (finer than any screen,
    // and the dominant cost of a fine grid).
    const fCols = Math.max(1, Math.round((FIELD_RASTER_SHORT_SIDE * w) / short));
    const fRows = Math.max(1, Math.round((FIELD_RASTER_SHORT_SIDE * h) / short));
    const viaRaster = cols > fCols || rows > fRows;
    const rasterRgb = viaRaster ? new Array<readonly [number, number, number] | undefined>(fCols * fRows) : null;
    const fieldColor = (c: number, r: number): readonly [number, number, number] => {
      if (!rasterRgb) return fieldRgbAt(((c + 0.5) * cellW) / short, ((r + 0.5) * cellH) / short, ft, bg, seed);
      const fc = Math.min(fCols - 1, Math.floor(((c + 0.5) / cols) * fCols));
      const fr = Math.min(fRows - 1, Math.floor(((r + 0.5) / rows) * fRows));
      const k = fr * fCols + fc;
      let hit = rasterRgb[k];
      if (!hit) {
        hit = fieldRgbAt(((fc + 0.5) * w) / fCols / short, ((fr + 0.5) * h) / fRows / short, ft, bg, seed);
        rasterRgb[k] = hit;
      }
      return hit;
    };
    for (let r = 0; r < rows; r++) {
      let rowSum = 0;
      for (let c = 0; c < cols; c++) {
        const rgb = fieldColor(c, r);
        const idx = r * cols + c;
        const lum = rgb255Luma(rgb);
        bgCells[idx] = lum;
        if (rgbR && rgbG && rgbB) {
          rgbR[idx] = rgb[0] / 255; rgbG[idx] = rgb[1] / 255; rgbB[idx] = rgb[2] / 255;
        }
        rowSum += lum;
      }
      bgRow[r] = rowSum / cols;
    }
  } else {
    const stops = [...bg.stops].sort((a, b) => a.at - b.at);
    const bgRowRgb: Rgb[] | null = linear ? new Array<Rgb>(rows) : null;
    for (let r = 0; r < rows; r++) {
      const y = (r + 0.5) / rows;
      let lum: number;
      let rc: Rgb | undefined;
      if (y <= stops[0]!.at) {
        lum = hexLuma(stops[0]!.color);
        if (bgRowRgb) rc = hexRgb(stops[0]!.color);
      } else if (y >= stops[stops.length - 1]!.at) {
        lum = hexLuma(stops[stops.length - 1]!.color);
        if (bgRowRgb) rc = hexRgb(stops[stops.length - 1]!.color);
      } else {
        let i = 0;
        while (i < stops.length - 1 && stops[i + 1]!.at < y) i++;
        const a = stops[i]!;
        const b = stops[i + 1]!;
        const k = b.at === a.at ? 0 : (y - a.at) / (b.at - a.at);
        lum = hexLuma(a.color) + (hexLuma(b.color) - hexLuma(a.color)) * k;
        if (bgRowRgb) {
          const ca = hexRgb(a.color), cb = hexRgb(b.color);
          rc = { r: ca.r + (cb.r - ca.r) * k, g: ca.g + (cb.g - ca.g) * k, b: ca.b + (cb.b - ca.b) * k };
        }
      }
      bgRow[r] = lum;
      if (bgRowRgb && rc) bgRowRgb[r] = rc;
    }
    if (bg.band) {
      const bandPx = bg.band.height * (spec.units === 'px' ? 1 : Math.min(w, h));
      const fromRow = Math.max(0, Math.floor((h - bandPx) / cellH));
      const bandLum = hexLuma(bg.band.color);
      const bandRgb = bgRowRgb ? hexRgb(bg.band.color) : null;
      for (let r = fromRow; r < rows; r++) {
        bgRow[r] = bandLum;
        if (bgRowRgb && bandRgb) bgRowRgb[r] = bandRgb;
      }
    }
    if (rgbR && rgbG && rgbB && bgRowRgb) {
      for (let r = 0; r < rows; r++) {
        const c = bgRowRgb[r]!;
        const base = r * cols;
        rgbR.fill(c.r, base, base + cols);
        rgbG.fill(c.g, base, base + cols);
        rgbB.fill(c.b, base, base + cols);
      }
    }
  }

  const cells = new Array<number>(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells[r * cols + c] = bgCells ? bgCells[r * cols + c]! : bgRow[r]!;
  // In linear mode the cells end up in linear light; measure the deviation
  // stats against the ground in the same space. (`background` itself stays
  // gamma luma: callers paint with it.)
  const linearGround = rgbR && rgbG && rgbB
    ? Array.from({ length: cols * rows }, (_, i) => relativeLuminance({ r: rgbR[i]!, g: rgbG[i]!, b: rgbB[i]! }))
    : undefined;

  const compose = (idx: number, lum: number, a: number, blend: LayerSpec['blend'], rgb?: Rgb): void => {
    const cur = cells[idx]!;
    if (blend === 'lighter' || blend === 'screen') cells[idx] = Math.min(1, cur + lum * a);
    else if (blend === 'multiply') cells[idx] = cur * (1 - a * (1 - lum));
    else cells[idx] = cur * (1 - a) + lum * a;
    if (rgbR && rgbG && rgbB) {
      const sr = rgb ? rgb.r : lum;
      const sg = rgb ? rgb.g : lum;
      const sb = rgb ? rgb.b : lum;
      if (blend === 'lighter') {
        rgbR[idx] = Math.min(1, rgbR[idx]! + sr * a);
        rgbG[idx] = Math.min(1, rgbG[idx]! + sg * a);
        rgbB[idx] = Math.min(1, rgbB[idx]! + sb * a);
      } else if (blend === 'screen') {
        // Canvas `screen`: B = D + S − D·S, then source-over at alpha a.
        rgbR[idx] = rgbR[idx]! + a * sr * (1 - rgbR[idx]!);
        rgbG[idx] = rgbG[idx]! + a * sg * (1 - rgbG[idx]!);
        rgbB[idx] = rgbB[idx]! + a * sb * (1 - rgbB[idx]!);
      } else if (blend === 'multiply') {
        rgbR[idx] = rgbR[idx]! * (1 - a * (1 - sr));
        rgbG[idx] = rgbG[idx]! * (1 - a * (1 - sg));
        rgbB[idx] = rgbB[idx]! * (1 - a * (1 - sb));
      } else {
        rgbR[idx] = rgbR[idx]! * (1 - a) + sr * a;
        rgbG[idx] = rgbG[idx]! * (1 - a) + sg * a;
        rgbB[idx] = rgbB[idx]! * (1 - a) + sb * a;
      }
    }
  };

  // A filled box — fillRect for a rect or bar, the glyph box of text, a
  // textBlock or an emoji — centred at (cx, cy) before the turn, turned by
  // `rot` about the entity at `p` (the renderer's translate, then rotate),
  // and lit in each cell by the area it covers there. Square to the grid (any
  // quarter turn) that is the box's overlap with each cell; turned, the exact
  // overlap of its four-corner outline — not its bounding box, which lit a
  // thin 37° plank with ten times its ink.
  const splatBox = (p: { x: number; y: number }, cx: number, cy: number, hx: number, hy: number, rot: number, lum: number, a: number, blend: LayerSpec['blend'], rgb?: Rgb): void => {
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    const ox = cx - p.x;
    const oy = cy - p.y;
    const tx = p.x + ox * cr - oy * sr;
    const ty = p.y + ox * sr + oy * cr;
    const level = Math.abs(sr) < 1e-9;
    if (level || Math.abs(cr) < 1e-9) {
      const ex = level ? hx : hy;
      const ey = level ? hy : hx;
      const r0 = Math.max(0, Math.floor((ty - ey) / cellH));
      const r1 = Math.min(rows - 1, Math.floor((ty + ey) / cellH));
      const c0 = Math.max(0, Math.floor((tx - ex) / cellW));
      const c1 = Math.min(cols - 1, Math.floor((tx + ex) / cellW));
      for (let r = r0; r <= r1; r++) {
        const fy = Math.max(0, Math.min((r + 1) * cellH, ty + ey) - Math.max(r * cellH, ty - ey)) / cellH;
        if (fy <= 0) continue;
        for (let c = c0; c <= c1; c++) {
          const fx = Math.max(0, Math.min((c + 1) * cellW, tx + ex) - Math.max(c * cellW, tx - ex)) / cellW;
          if (fx > 0) compose(r * cols + c, lum, a * fx * fy, blend, rgb);
        }
      }
      return;
    }
    const ex = Math.abs(hx * cr) + Math.abs(hy * sr);
    const ey = Math.abs(hx * sr) + Math.abs(hy * cr);
    const c0 = Math.max(0, Math.floor((tx - ex) / cellW));
    const c1 = Math.min(cols - 1, Math.floor((tx + ex) / cellW));
    const r0 = Math.max(0, Math.floor((ty - ey) / cellH));
    const r1 = Math.min(rows - 1, Math.floor((ty + ey) / cellH));
    if (!(c0 <= c1 && r0 <= r1)) return;
    const corners = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]].map(([u, v]) => ({ x: tx + u! * cr - v! * sr, y: ty + u! * sr + v! * cr }));
    const cov = convexCellCoverage(corners, cellW, cellH, c0, c1, r0, r1);
    const nc = c1 - c0 + 1;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const f = cov[(r - r0) * nc + (c - c0)]!;
        if (f > 0) compose(r * cols + c, lum, a * f, blend, rgb);
      }
    }
  };

  // Afterglow behind a moving entity — the analytic mirror of the renderer's
  // drawTrail, from the same sampler (`trailEchoes`): past positions with
  // decaying alpha and shrinking radius, gap-filled where a fast mover's
  // echoes would part, stopping at wrap seams. A large polygon echoes as its
  // own outline (as the wall paints it); everything else splats a disc.
  const splatTrail = (layer: LayerSpec, e: Entity, tPass: number, lifeA: number, alphaScale: number, layerCount: number): void => {
    const trail = layer.trail;
    if (!trail) return;
    const headAlpha = alphaAt(e, tPass) * lifeA * alphaScale;
    const headSize = sizeAt(e, tPass);
    const rgb = linear ? spriteRgb(layer, e) : undefined;
    const lum = rgb ? rgbLuma(rgb) : spriteLuma(layer, e);
    const soft = layer.sprite.kind === 'circle' && !!layer.sprite.soft;
    const echoes = trailEchoes(trail, tPass, headAlpha, headSize, (pt) => posOf(scene, e, pt), w, h, layer.wrap !== false,
      // As the renderer: a shape echoes at its time samples only; circles fill
      // (a hard circle's ribbon reads, on the coarse grid, as filled discs).
      isShapedSprite(layer.sprite) && layer.sprite.kind !== 'circle' ? 0 : trailFillBudget(layerCount), 0.004, layer.blend === 'lighter', trailSince(e, tPass));
    for (const ec of echoes) {
      const a = ec.alpha;
      const rad = ec.r;
      if (layer.sprite.kind === 'polygon' && rad * 2 >= POLYGON_OUTLINE_CELLS * Math.min(cellW, cellH)) {
        splatPolygonOutline(layer, layer.sprite, e, ec, rad * 2, Math.min(1, a), lum, ec.t, rgb);
        continue;
      }
      const pos = ec;
      const c0 = Math.max(0, Math.floor((pos.x - rad) / cellW));
      const c1 = Math.min(cols - 1, Math.floor((pos.x + rad) / cellW));
      const r0 = Math.max(0, Math.floor((pos.y - rad) / cellH));
      const r1 = Math.min(rows - 1, Math.floor((pos.y + rad) / cellH));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          let wgt = 1;
          if (soft) {
            wgt = discCellInk(pos.x, pos.y, rad, 0, true, c * cellW, r * cellH, cellW, cellH);
            if (wgt <= 0) continue;
          } else {
            const d = Math.hypot((c + 0.5) * cellW - pos.x, (r + 0.5) * cellH - pos.y);
            if (d > rad + Math.min(cellW, cellH) / 2) continue;
          }
          compose(r * cols + c, lum, Math.min(1, a * wgt), layer.blend, rgb);
        }
      }
    }
  };

  // A polygon painted by its real outline — the renderer's path, rotated by
  // `rotationAt` about the entity — instead of its circumscribed disc. Weight
  // per cell is the fraction of it the outline fills; `soft` is the renderer's
  // radial gradient (centred on the entity, radius = circumradius) clipped to
  // that outline, additive or not — nothing reaches past it (perception-lab S1-07).
  const splatPolygonOutline = (layer: LayerSpec, s: PolygonSprite, e: Entity, p: { x: number; y: number }, sz: number, a: number, lum: number, tPass: number, rgb?: Rgb): void => {
    const radius = sz / 2;
    const rot = rotationAt(e, tPass) + paintRotation(spec, layer);
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    // A path drawing lands through its frame (span stretches, origin anchors);
    // everything below maps unit-box points with `mapUnit` and back with `unitAt`.
    const fr = isPathPolygon(s) ? pathFrame(s, radius, w, h) : { sx: radius, sy: radius, ox: 0, oy: 0, uniform: true };
    const mapUnit = (u: number, v: number): { x: number; y: number } => {
      const qx = (u - fr.ox) * fr.sx, qy = (v - fr.oy) * fr.sy;
      return { x: p.x + qx * cr - qy * sr, y: p.y + qx * sr + qy * cr };
    };
    const pts = isPathPolygon(s)
      ? flattenSprite(s).points.map(([u, v]) => mapUnit(u, v))
      : polygonPoints(s, radius).map((q) => ({ x: p.x + q.x * cr - q.y * sr, y: p.y + q.x * sr + q.y * cr }));
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const q of pts) {
      minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
    }
    // A part's stroke as px quads along its mapped lines, half-width from the uniform radius.
    const strokeQuadsPx = (part: ResolvedPart): Array<Array<{ x: number; y: number }>> => {
      if (!part.stroke) return [];
      const hw = (part.stroke.width * radius) / 2;
      const out: Array<Array<{ x: number; y: number }>> = [];
      for (const l of strokeLines(part)) {
        const m = l.points.map(([u, v]) => mapUnit(u, v));
        const n = l.closed ? m.length : m.length - 1;
        for (let i = 0; i < n; i++) {
          const A = m[i]!, B = m[(i + 1) % m.length]!;
          const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1;
          const nx = (-dy / len) * hw, ny = (dx / len) * hw;
          out.push([{ x: A.x + nx, y: A.y + ny }, { x: B.x + nx, y: B.y + ny }, { x: B.x - nx, y: B.y - ny }, { x: A.x - nx, y: A.y - ny }]);
        }
      }
      return out;
    };
    if (isPathPolygon(s)) {
      // Strokes reach past the fill (and are all there is with fill: false).
      for (const part of pathParts(s)) for (const quad of strokeQuadsPx(part)) for (const q of quad) {
        minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
      }
    }
    const c0 = Math.max(0, Math.floor(minX / cellW));
    const c1 = Math.min(cols - 1, Math.floor(maxX / cellW));
    const r0 = Math.max(0, Math.floor(minY / cellH));
    const r1 = Math.min(rows - 1, Math.floor(maxY / cellH));
    if (c0 > c1 || r0 > r1) return;
    const nc = c1 - c0 + 1;
    const unitAt = (x: number, y: number): [number, number] => {
      const dx = x - p.x, dy = y - p.y;
      return [(dx * cr + dy * sr) / Math.max(fr.sx, 1e-6) + fr.ox, (-dx * sr + dy * cr) / Math.max(fr.sy, 1e-6) + fr.oy];
    };
    // Plain polygons (sides/points) keep the single-fill path below; path
    // polygons composite part by part, back to front, as the canvas paints them.
    const parts = isPathPolygon(s) ? pathParts(s) : null;
    const fillPass = (ring: Array<{ x: number; y: number }>, rule: boolean, partLum: number, partA: number, part: ResolvedPart | null, partRgb?: Rgb): void => {
      const cov = polygonCellCoverage(ring, cellW, cellH, c0, c1, r0, r1, rule);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const f = cov[(r - r0) * nc + (c - c0)]!;
          if (!(f > 0)) continue;
          const x = (c + 0.5) * cellW;
          const y = (r + 0.5) * cellH;
          let cl = partLum, crgb = partRgb, ca = 1;
          if (part?.gradient) {
            const [u, v] = unitAt(x, y);
            const [gu, gv] = gradientSpace(part, u, v);
            const g = gradientAt(part.gradient, gu, gv);
            cl = g.luma; crgb = g.rgb; ca = g.opacity;
          }
          // A soft fill is the renderer's radial gradient: a plain polygon's
          // over its circumradius, a single path drawing's over its unit
          // circle (unless the path carries its own gradient, which wins).
          const wgt = !s.soft ? f
            : !parts ? f * softProfile(Math.hypot(x - p.x, y - p.y) / Math.max(radius, 1e-6))
              : !s.parts && !part?.gradient ? f * softProfile(Math.hypot(...unitAt(x, y))) : f;
          if (wgt > 0) compose(r * cols + c, cl, a * partA * ca * Math.min(1, wgt), layer.blend, crgb);
        }
      }
    };
    if (!parts) {
      fillPass(pts, polygonFillRule(s) === 'evenodd', lum, 1, null, rgb);
      return;
    }
    for (const part of parts) {
      const partLum = part.color ? hexLuma(part.color) : lum;
      const partRgb = linear ? (part.color ? hexRgb(part.color) : rgb) : undefined;
      if (part.fill && part.flat.points.length >= 3) {
        fillPass(part.flat.points.map(([u, v]) => mapUnit(u, v)), part.rule === 'evenodd', partLum, part.opacity, part, partRgb);
      }
      if (part.stroke) {
        const sa = (part.stroke.opacity ?? 1) * part.opacity;
        const sl = hexLuma(part.stroke.color);
        const srgb = linear ? hexRgb(part.stroke.color) : undefined;
        const scov = new Float64Array(nc * (r1 - r0 + 1));
        for (const qp of strokeQuadsPx(part)) {
          let qx0 = Infinity, qx1 = -Infinity, qy0 = Infinity, qy1 = -Infinity;
          for (const q of qp) { qx0 = Math.min(qx0, q.x); qx1 = Math.max(qx1, q.x); qy0 = Math.min(qy0, q.y); qy1 = Math.max(qy1, q.y); }
          const a0 = Math.max(c0, Math.floor(qx0 / cellW)), a1 = Math.min(c1, Math.floor(qx1 / cellW));
          const b0 = Math.max(r0, Math.floor(qy0 / cellH)), b1 = Math.min(r1, Math.floor(qy1 / cellH));
          if (a0 > a1 || b0 > b1) continue;
          const qc = polygonCellCoverage(qp, cellW, cellH, a0, a1, b0, b1);
          const qn = a1 - a0 + 1;
          for (let r = b0; r <= b1; r++) for (let c = a0; c <= a1; c++) {
            const i = (r - r0) * nc + (c - c0);
            scov[i] = Math.min(1, scov[i]! + qc[(r - b0) * qn + (c - a0)]!);
          }
        }
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
          const f = scov[(r - r0) * nc + (c - c0)]!;
          if (f > 0) compose(r * cols + c, sl, a * sa * f, layer.blend, srgb);
        }
      }
    }
  };

  // One composite pass at time tPass with all ink scaled by alphaScale — the
  // analytic mirror of the renderer's paintFrame. Ghost passes call this with
  // decayed weights; the live frame calls it with alphaScale 1.
  const splatPass = (tPass: number, alphaScale: number): void => {
  for (const { layer, entities } of scene.layers) {
    const lifeA = layer.opacity === undefined && layer.group === undefined ? lifeAlphaAt(layer.life, tPass) : lifeAlphaAt(layer.life, tPass) * paintOpacity(spec, layer);
    if (lifeA <= 0) continue;

    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei]!;
      const entA = layer.life?.stagger ? lifeA * lifeStaggerAt(layer.life, tPass, ei) : lifeA;
      if (entA <= 0) continue;
      splatTrail(layer, e, tPass, entA, alphaScale, entities.length);
      const a = Math.min(1, alphaAt(e, tPass) * entA) * alphaScale;
      if (a <= 0.004) continue;
      const rgb = linear ? spriteRgb(layer, e) : undefined;
      const lum = rgb ? rgbLuma(rgb) : spriteLuma(layer, e);
      const p = posOf(scene, e, tPass);
      const sz = layer.transform || layer.group !== undefined ? sizeAt(e, tPass) * paintSize(spec, layer) : sizeAt(e, tPass);
      const s = layer.sprite;

      if (s.kind === 'polygon' && (sz >= POLYGON_OUTLINE_CELLS * Math.min(cellW, cellH) || (isPathPolygon(s) && ((s.span ?? 'box') !== 'box' || s.origin !== undefined)))) {
        splatPolygonOutline(layer, s, e, p, sz, a, lum, tPass, rgb);
        continue;
      }
      if (s.kind === 'stroke') {
        // Stamp along the sampled path (cut to its `draw` span), rotated like the renderer does.
        const pts = strokeDrawnSamples(s, sz / 2);
        let angle = rotationAt(e, tPass) + paintRotation(spec, layer);
        if (s.orient) angle += headingAt(e, tPass, w, h) ?? 0;
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        const lw = strokeWidthPx(s, scale);
        const stampWorld = (x: number, y: number, u: number): void => {
          const c = Math.floor(x / cellW);
          const r = Math.floor(y / cellH);
          if (c < 0 || c >= cols || r < 0 || r >= rows) return;
          const taper = s.taper ? strokeTaper(u) : 1;
          compose(r * cols + c, lum, a * Math.min(1, (lw * taper) / cellH), layer.blend, rgb);
        };
        // Rasterize each viewport-clipped segment at half-cell steps so a long
        // stroke leaves a continuous line of ink without unbounded iterations.
        const step = Math.min(cellW, cellH) / 2;
        const maxSteps = (cols + rows) * 2 + 2;
        if (pts.length < 2) continue; // a `draw` span that paints nothing
        const wx0 = p.x + pts[0]!.x * ca - pts[0]!.y * sa;
        const wy0 = p.y + pts[0]!.x * sa + pts[0]!.y * ca;
        stampWorld(wx0, wy0, 0);
        for (let i = 1; i < pts.length; i++) {
          const q0 = pts[i - 1]!;
          const q1 = pts[i]!;
          const x0 = p.x + q0.x * ca - q0.y * sa;
          const y0 = p.y + q0.x * sa + q0.y * ca;
          const x1 = p.x + q1.x * ca - q1.y * sa;
          const y1 = p.y + q1.x * sa + q1.y * ca;
          const clipped = clipSegmentToViewport(x0, y0, x1, y1, w, h);
          if (!clipped) continue;
          const [t0, t1] = clipped;
          const cx0 = x0 + (x1 - x0) * t0;
          const cy0 = y0 + (y1 - y0) * t0;
          const cx1 = x0 + (x1 - x0) * t1;
          const cy1 = y0 + (y1 - y0) * t1;
          const segLen = Math.hypot(cx1 - cx0, cy1 - cy0);
          const sub = Math.min(maxSteps, Math.max(1, Math.ceil(segLen / step)));
          for (let k = t0 > 0 ? 0 : 1; k <= sub; k++) {
            const f = t0 + ((t1 - t0) * k) / sub;
            stampWorld(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, (i - 1 + f) / (pts.length - 1));
          }
        }
        continue;
      }
      if (s.kind === 'streak') {
        // Stamp along the segment from tail to head, like the renderer: motion
        // heading plus the entity's own resolved rotation.
        const heading = (headingAt(e, tPass, w, h) ?? 0) + (rotationAt(e, tPass) + paintRotation(spec, layer));
        const x0 = p.x - Math.cos(heading) * sz;
        const y0 = p.y - Math.sin(heading) * sz;
        const clipped = clipSegmentToViewport(x0, y0, p.x, p.y, w, h);
        if (!clipped) continue;
        const [t0, t1] = clipped;
        const cx0 = x0 + (p.x - x0) * t0;
        const cy0 = y0 + (p.y - y0) * t0;
        const cx1 = x0 + (p.x - x0) * t1;
        const cy1 = y0 + (p.y - y0) * t1;
        const clipLen = Math.hypot(cx1 - cx0, cy1 - cy0);
        const steps = Math.min((cols + rows) * 2 + 2, Math.max(2, Math.ceil(clipLen / Math.min(cellW, cellH))));
        const wgt = Math.min(1, ((s.width ?? (scale === 1 ? 2 : 0.002)) * scale) / cellH);
        for (let i = 0; i <= steps; i++) {
          const k = t0 + ((t1 - t0) * i) / steps;
          const x = x0 + (p.x - x0) * k;
          const y = y0 + (p.y - y0) * k;
          const c = Math.floor(x / cellW);
          const r = Math.floor(y / cellH);
          if (c < 0 || c >= cols || r < 0 || r >= rows) continue;
          compose(r * cols + c, lum, a * k * wgt, layer.blend, rgb);
        }
        continue;
      }

      let centerX = p.x;
      let centerY = p.y;
      let halfX = sz / 2;
      let halfY = s.kind === 'rect' ? ((e.size2 ?? sz) * (e.size > 0 ? sz / e.size : 1)) / 2 : sz / 2;
      if (s.kind === 'text' || s.kind === 'textBlock') {
        const box = s.kind === 'text' ? textBox(s, e, p, fontScaleFor(spec, w, h), scale) : textBlockBox(s, e, p, w, h);
        // The renderer scales the glyphs about the (already mapped) anchor (X834).
        const k = layer.transform || layer.group !== undefined ? paintSize(spec, layer) : 1;
        centerX = p.x + (box.cx - p.x) * k;
        centerY = p.y + (box.cy - p.y) * k;
        halfX = box.halfX * k;
        halfY = box.halfY * k;
      } else if (s.kind === 'bar') {
        const len = sz * barFraction(s, e.barIndex ?? 0);
        if (len <= 0) continue;
        const th = e.size2 !== undefined ? e.size2 * (e.size > 0 ? sz / e.size : 1) : sz * 0.2;
        const box = barBox(s.direction ?? 'right', len, th);
        centerX = p.x + box.cx;
        centerY = p.y + box.cy;
        halfX = box.halfX;
        halfY = box.halfY;
      }
      const soft = (s.kind === 'circle' || s.kind === 'polygon') && !!s.soft;
      // A small polygon (under POLYGON_OUTLINE_CELLS) fills only part of its
      // disc; a feathered rect only part of its box. Scale the splat weight
      // rather than trace the outline — large polygons took the outline path.
      const shapeWeight = s.kind === 'polygon'
        ? polygonFill(s, sz / 2)
        : s.kind === 'rect' && s.feather
          ? (1 - s.feather / 2) * (1 - s.feather / 2)
          : 1;
      // Glyphs don't fill their box — ink is sparse. A revealing textBlock
      // has proportionally less ink lit.
      const inkWeight = (s.kind === 'text' || s.kind === 'emoji' || s.kind === 'textBlock' ? 0.55 : 1)
        * (s.kind === 'textBlock' ? textBlockRevealFraction(s, w, h, tPass) * (s.opacity ?? 1) : 1);
      // rect and bar are fillRect: the canvas paints each cell in proportion
      // to the area the box covers. Without this a 2 px scan line darkened
      // its whole 22 px grid row at full alpha, and 270 of them read as a
      // black veil (mean 0.035 where the canvas paints 0.41). Every box turns
      // about its entity as the renderer turns it — rotate, spin, rock and a
      // layer's or group's transform.rotate — text and emoji included.
      if (s.kind === 'rect' || s.kind === 'bar' || s.kind === 'text' || s.kind === 'emoji' || s.kind === 'textBlock') {
        splatBox(p, centerX, centerY, halfX, halfY, rotationAt(e, tPass) + paintRotation(spec, layer), lum, a * inkWeight * shapeWeight, layer.blend, rgb);
        continue;
      }
      // The canvas draws a soft sprite as a radial gradient that ends AT its
      // radius (compile.ts), additive or not — no halo (perception-lab S1-03b).
      const c0 = Math.max(0, Math.floor((centerX - halfX) / cellW));
      const c1 = Math.min(cols - 1, Math.floor((centerX + halfX) / cellW));
      const r0 = Math.max(0, Math.floor((centerY - halfY) / cellH));
      const r1 = Math.min(rows - 1, Math.floor((centerY + halfY) / cellH));
      // What is left is round: a circle, a ring, a polygon too small to trace.
      const inner = s.kind === 'ring' ? Math.max(0, halfX - (s.width ?? (scale === 1 ? 2 : 0.002)) * scale) : 0;
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          // The canvas averages each cell, so a disc (or ring) that covers a
          // quarter of a cell moves that cell's mean by a quarter of its
          // contrast — light it by the ink it lays there, as rect/bar are.
          const wgt = discCellInk(centerX, centerY, halfX, inner, soft, c * cellW, r * cellH, cellW, cellH);
          if (wgt <= 0) continue;
          compose(r * cols + c, lum, a * wgt * shapeWeight, layer.blend, rgb);
        }
      }
    }

    // Link lines are visual mass too (for chain scenes they ARE the scene).
    if (layer.links) {
      const positions = entities.map((e) => posOf(scene, e, tPass));
      const motionWraps = ['drift', 'rise', 'wander'].includes(layer.motion.type);
      const targets = linkTargets(scene, layer.links, tPass);
      const ends = targets ?? positions;
      const edges = linkEdges(layer.links, positions, linkMaxDistPx(layer.links, scale), layer.wrap !== false && motionWraps, w, h, targets);
      const la = Math.min(1, (layer.links.alpha ?? 0.6) * lifeA);
      const lum = layer.links.color ? hexLuma(layer.links.color) : 0.7;
      const lrgb = linear ? (layer.links.color ? hexRgb(layer.links.color) : { r: 0.7, g: 0.7, b: 0.7 }) : undefined;
      const defaultWidth = scale === 1 ? 1 : 1 / LIMITS.referenceViewport;
      const wgt = Math.min(1, ((layer.links.width ?? defaultWidth) * scale) / cellH) * la * alphaScale;
      // As the renderer: a wire into another layer shows only while that layer does.
      const toKey = layer.links.mode === 'pairs' ? layer.links.to : undefined;
      const other = toKey === undefined ? undefined : spec.layers.find((l) => l.key === toKey);
      const otherA = !other ? 1 : lifeAlphaAt(other.life, tPass) * (other.opacity === undefined && other.group === undefined ? 1 : paintOpacity(spec, other));
      const maxDistPx = linkMaxDistPx(layer.links, scale);
      // Flow dashes are light of their own: the wire's path again, at their
      // colour and width, for the share of its length they cover.
      const flow = layer.links.flow;
      const flowW = flow
        ? Math.min(1, (linkFlowWidth(layer.links, defaultWidth, spec.units) * scale) / cellH)
          * Math.min(1, (flow.length ?? flow.spacing / 4) / flow.spacing) * (flow.alpha ?? 1) * Math.min(1, lifeA) * alphaScale
        : 0;
      const flowColor = flow?.color ?? layer.links.color;
      const flowLum = flowColor ? hexLuma(flowColor) : 0.7;
      const flowRgb = linear ? (flowColor ? hexRgb(flowColor) : { r: 0.7, g: 0.7, b: 0.7 }) : undefined;
      for (const edge of edges) {
        const pi = positions[edge.i]!;
        const pj = ends[edge.j]!;
        // A link lives as long as both its ends (a staggered layer's lifeA is only its gate).
        const env = layer.life?.stagger ? Math.min(lifeStaggerAt(layer.life, tPass, edge.i), other ? 1 : lifeStaggerAt(layer.life, tPass, edge.j)) : 1;
        const farMark = other ? scene.byKey.get(toKey!)?.[edge.j] : undefined;
        const far = !other ? 1 : farMark && alphaAt(farMark, tPass) > 0 ? otherA * (other.life?.stagger ? lifeStaggerAt(other.life, tPass, edge.j) : 1) : 0;
        if (env * far <= 0) continue;
        const faded = layer.links.falloff && Number.isFinite(maxDistPx) ? Math.max(0, 1 - edge.dist / maxDistPx) : 1;
        // An S-curve stays inside its ends' box, so clipping the chord finds it too.
        const curved = layer.links.curve === 'x' || layer.links.curve === 'y';
        const clipped = curved ? ([0, 1] as const) : clipSegmentToViewport(pi.x, pi.y, pj.x, pj.y, w, h);
        if (!clipped) continue;
        const [t0, t1] = clipped;
        const cx0 = pi.x + (pj.x - pi.x) * t0;
        const cy0 = pi.y + (pj.y - pi.y) * t0;
        const cx1 = pi.x + (pj.x - pi.x) * t1;
        const cy1 = pi.y + (pj.y - pi.y) * t1;
        const clipDist = Math.hypot(cx1 - cx0, cy1 - cy0);
        const steps = Math.min((cols + rows) * 2 + 2, Math.max(1, Math.ceil(clipDist / Math.min(cellW, cellH))));
        for (let i = 0; i <= steps; i++) {
          const k = t0 + ((t1 - t0) * i) / steps;
          const pt = linkPoint(layer.links.curve, pi, pj, k);
          const c = Math.floor(pt.x / cellW);
          const r = Math.floor(pt.y / cellH);
          if (c < 0 || c >= cols || r < 0 || r >= rows) continue;
          // Falloff fades a wire as drawn; the older modes keep their unfaded reading.
          compose(r * cols + c, lum, wgt * env * far * (layer.links.mode === 'pairs' ? faded : 1), layer.blend, lrgb);
          if (flowW > 0) compose(r * cols + c, flowLum, flowW * env * far * faded, layer.blend, flowRgb);
        }
      }
    }
  }
  };

  // Ghosting: the renderer composites each 60 fps frame over the last with
  // persistence g, so ink from m frames ago survives at weight g^m. Sample
  // that decay across the visible window (weight ≥ 1/255, capped at the same
  // maxGhostReplayFrames bound as the renderer's seek replay), oldest first so
  // newer ink composites on top. Each tap stands in for the frames in its
  // bracket and carries their summed surviving weight (geometric sum).
  const ghost = spec.ghosting ?? 0;
  if (ghost > 0) {
    const dt = 1000 / 60;
    const windowFrames = Math.min(Math.ceil(Math.log(1 / 255) / Math.log(ghost)), LIMITS.maxGhostReplayFrames);
    const taps = Math.min(GHOST_TAPS, windowFrames);
    const spacing = windowFrames / taps;
    for (let i = taps; i >= 1; i--) {
      const tPass = t - i * spacing * dt;
      if (tPass < 0) continue;
      const bracketWeight =
        (Math.pow(ghost, (i - 1) * spacing + 1) * (1 - Math.pow(ghost, spacing))) / (1 - ghost);
      splatPass(tPass, Math.min(1, bracketWeight));
    }
  }
  splatPass(t, 1);

  if (rgbR && rgbG && rgbB) {
    for (let i = 0; i < cells.length; i++) {
      cells[i] = relativeLuminance({ r: rgbR[i]!, g: rgbG[i]!, b: rgbB[i]! });
    }
  }

  // Deviation stats
  return finishGrid(cols, rows, cells, bgRow, bgCells, linearGround);
}

/**
 * The stats every grid carries, from its cells and per-row background —
 * or, for a field, its per-cell background (`bgCells`), which deviation is
 * measured against instead so the field's own contours read as ground.
 */
function finishGrid(cols: number, rows: number, cells: number[], bgRow: number[], bgCells?: number[], statsGround?: number[]): LuminanceGrid {
  let sum = 0;
  let covered = 0;
  let devSum = 0;
  let cxAcc = 0;
  let cyAcc = 0;
  const rowProfile = new Array<number>(rows).fill(0);
  const colProfile = new Array<number>(cols).fill(0);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = cells[r * cols + c]!;
      sum += v;
      const dev = Math.abs(v - (statsGround ? statsGround[r * cols + c]! : bgCells ? bgCells[r * cols + c]! : bgRow[r]!));
      if (dev > 0.03) covered++;
      devSum += dev;
      cxAcc += dev * (c + 0.5);
      cyAcc += dev * (r + 0.5);
      rowProfile[r]! += dev;
      colProfile[c]! += dev;
    }
  }
  for (let r = 0; r < rows; r++) rowProfile[r] = rowProfile[r]! / cols;
  for (let c = 0; c < cols; c++) colProfile[c] = colProfile[c]! / rows;

  return {
    cols,
    rows,
    cells,
    background: bgRow,
    ...(bgCells ? { backgroundCells: bgCells } : {}),
    meanLuminance: sum / (cols * rows),
    coverage: covered / (cols * rows),
    centroid: devSum > 1e-6 ? { x: cxAcc / devSum / cols, y: cyAcc / devSum / rows } : null,
    rowProfile,
    colProfile,
  };
}

/**
 * The luminance-grid cells each layer can paint (same viewport, seed and
 * grid as `luminanceGrid` with these options), for the timeline flash gate's
 * shortcut: per layer its cell indices, or null when its footprint is not
 * fixed — it moves, emits, links, trails, orbits or cycles its text — and so may reach
 * any cell. Each entity is a disc about its position that holds its whole
 * outline at its largest size under any rotation: generous, never short.
 *
 * `sweep` (by layer index) widens a layer to everywhere its own and its
 * group's transforms can carry it while they range over the given values —
 * a timeline that glides them (X681). Either side missing is held at the
 * spec's own transform.
 */
export function layerCellFootprints(
  spec: SaverSpec,
  opts: LuminanceGridOptions = {},
  sweep?: ReadonlyMap<number, { layer?: TransformRange; group?: TransformRange }>,
): Array<number[] | null> {
  const scene = buildScene(spec, opts);
  const cols = Math.max(8, Math.min(200, opts.cols ?? 80));
  const rows = Math.max(8, Math.min(200, opts.rows ?? 48));
  const { w, h, scale } = scene;
  const cellW = w / cols;
  const cellH = h / rows;
  const fontScale = fontScaleFor(spec, w, h);
  return scene.layers.map(({ layer, entities }, li) => {
    if (layer.motion.type !== 'static' || layer.emit || layer.links || layer.trail) return null;
    const s = layer.sprite;
    const sw = sweep?.get(li);
    const own = sw ? sw.layer ?? transformRangeOf(layer.transform) : null;
    const grp = sw ? sw.group ?? transformRangeOf(groupOf(spec, layer)?.transform) : null;
    // The largest stretch either transform reaches on any axis (swept, or the static one).
    const k = own && grp ? maxAxisScale(own) * maxAxisScale(grp)
      : layer.transform !== undefined || layer.group !== undefined ? maxAxisScale(transformRangeOf(layer.transform)) * maxAxisScale(transformRangeOf(groupOf(spec, layer)?.transform))
      : 1;
    const pivot = own ? transformOrigin(layer.transform ?? {}, layer, w, h, scale) : null;
    const centre = { x: w / 2, y: h / 2 };
    const cells = new Set<number>();
    for (const e of entities) {
      if (e.orbitParent || e.cyclePeriod > 0) return null;
      // Where the entity's centre can be: one point, or (under a sweep) a box —
      // the layer's own transform about its pivot, then the group's about the
      // viewport centre over each corner of that (each map is affine, so a
      // box's image lies in its corners' images).
      let box: { x0: number; y0: number; x1: number; y1: number };
      if (own && grp && pivot) {
        const lb = sweptBox(own, positionAt(e, 0, w, h), pivot, scale);
        box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
        for (const x of [lb.x0, lb.x1]) {
          for (const y of [lb.y0, lb.y1]) {
            const gb = sweptBox(grp, { x, y }, centre, scale);
            box = { x0: Math.min(box.x0, gb.x0), y0: Math.min(box.y0, gb.y0), x1: Math.max(box.x1, gb.x1), y1: Math.max(box.y1, gb.y1) };
          }
        }
      } else {
        const q = posOf(scene, e, 0);
        box = { x0: q.x, y0: q.y, x1: q.x, y1: q.y };
      }
      const p = { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 };
      const grow = 1 + Math.abs(e.growAmp);
      const sz = e.size * grow * k;
      const per = e.size > 0 ? sz / e.size : 1;
      let reach: number;
      if (s.kind === 'circle' || s.kind === 'ring') reach = sz / 2;
      else if (s.kind === 'polygon' && isPathPolygon(s)) {
        const fr = pathFrame(s, sz / 2, w, h);
        reach = 0;
        for (const part of pathParts(s)) {
          const { cx, cy, hw, hh } = part.box;
          const dx = Math.max(Math.abs(cx - hw - fr.ox), Math.abs(cx + hw - fr.ox)) * fr.sx;
          const dy = Math.max(Math.abs(cy - hh - fr.oy), Math.abs(cy + hh - fr.oy)) * fr.sy;
          reach = Math.max(reach, Math.hypot(dx, dy) + ((part.stroke?.width ?? 0) * sz) / 4);
        }
      } else if (s.kind === 'polygon') reach = polygonPoints(s, sz / 2).reduce((m, q) => Math.max(m, Math.hypot(q.x, q.y)), sz / 2);
      else if (s.kind === 'rect') reach = Math.hypot(sz, (e.size2 ?? e.size) * per) / 2;
      else if (s.kind === 'bar') {
        const b = barBox(s.direction ?? 'right', sz * barFraction(s, e.barIndex ?? 0), e.size2 !== undefined ? e.size2 * per : sz * 0.2);
        reach = Math.hypot(Math.abs(b.cx) + b.halfX, Math.abs(b.cy) + b.halfY);
      } else if (s.kind === 'streak') reach = sz + (s.width ?? (scale === 1 ? 2 : 0.002)) * scale;
      else if (s.kind === 'stroke') reach = strokeSamples(s, sz / 2).reduce((m, q) => Math.max(m, Math.hypot(q.x, q.y)), 0) + strokeWidthPx(s, scale);
      else if (s.kind === 'text' || s.kind === 'textBlock') {
        const b = s.kind === 'text' ? textBox(s, e, p, fontScale, scale) : textBlockBox(s, e, p, w, h);
        reach = Math.hypot(Math.abs(b.cx - p.x) + b.halfX, Math.abs(b.cy - p.y) + b.halfY) * grow * Math.max(1, k);
      } else reach = sz; // emoji: a glyph about its size
      if (!Number.isFinite(reach) || ![box.x0, box.x1, box.y0, box.y1].every(Number.isFinite)) return null;
      const c0 = Math.max(0, Math.floor((box.x0 - reach - 1) / cellW));
      const c1 = Math.min(cols - 1, Math.floor((box.x1 + reach + 1) / cellW));
      const r0 = Math.max(0, Math.floor((box.y0 - reach - 1) / cellH));
      const r1 = Math.min(rows - 1, Math.floor((box.y1 + reach + 1) / cellH));
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cells.add(r * cols + c);
    }
    return [...cells].sort((a, b) => a - b);
  });
}

// ---------------------------------------------------------------------------
// Braille rendering
// ---------------------------------------------------------------------------

// Ordered-dither thresholds for a 2×4 braille cell (spatially spread).
const DITHER: number[][] = [
  [0.5 / 8, 4.5 / 8],
  [2.5 / 8, 6.5 / 8],
  [1.5 / 8, 5.5 / 8],
  [3.5 / 8, 7.5 / 8],
];
// Braille dot bit for (row 0..3, col 0..1): dots 1-2-3-7 left, 4-5-6-8 right.
const DOT_BIT: number[][] = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];

/**
 * Auto-exposure curve for a grid: most savers live in the bottom of the
 * luminance range, so cells are normalized (min → 98th percentile) with a
 * slight gamma before quantizing — like a camera exposing for the scene. Stats
 * on the grid itself stay raw.
 *
 * Shared by every renderer below, deliberately: if the curve is ever
 * recalibrated (e.g. once a calibration constant moves coverage), the braille
 * and density views must move together or they'd silently disagree about the
 * same scene.
 */
function autoExpose(grid: LuminanceGrid): (v: number) => number {
  const sorted = [...grid.cells].sort((a, b) => a - b);
  const lo = sorted[0]!;
  const hi = Math.max(sorted[Math.floor(sorted.length * 0.98)]!, lo + 0.08);
  return (v: number): number => Math.pow(Math.max(0, Math.min(1, (v - lo) / (hi - lo))), 0.8);
}

/**
 * Encode a luminance grid as a braille "image": each output character is a 2×4
 * pixel cell, ordered-dithered so mid-tones render as dot density. A grid of
 * 80×48 becomes 12 lines of 40 chars — a picture a text model can read whole.
 */
export function renderBrailleMap(grid: LuminanceGrid): string {
  const expose = autoExpose(grid);

  const outRows: string[] = [];
  for (let br = 0; br < Math.floor(grid.rows / 4); br++) {
    let line = '';
    for (let bc = 0; bc < Math.floor(grid.cols / 2); bc++) {
      let bits = 0;
      for (let dr = 0; dr < 4; dr++) {
        for (let dc = 0; dc < 2; dc++) {
          const v = expose(grid.cells[(br * 4 + dr) * grid.cols + (bc * 2 + dc)]!);
          if (v > DITHER[dr]![dc]!) bits |= DOT_BIT[dr]![dc]!;
        }
      }
      line += String.fromCharCode(0x2800 + bits);
    }
    outRows.push(line);
  }
  return outRows.join('\n');
}

// Density ramp, dark → bright. One char per grid cell (vs braille's 2×4), so a
// higher-resolution grid reads as a sharper picture — the channel agents found
// most legible for structure (rings, grids, text blocks) that braille blurs.
const DENSITY_RAMP = ' .:-=+*#%@';

/**
 * Encode a luminance grid as a one-char-per-cell ASCII density map. Unlike the
 * braille map (compact, 2×4 dots/char) this is 1:1 with the grid, so pairing it
 * with a larger `cols`/`rows` gives a non-vision agent a genuinely higher-detail
 * read: 120×48 resolves concentric rings and text blocks braille smears into a
 * blob. Shares the braille map's auto-exposure so both views agree.
 */
export function renderDensityMap(grid: LuminanceGrid): string {
  const expose = autoExpose(grid);
  const ramp = DENSITY_RAMP;
  const lines: string[] = [];
  for (let r = 0; r < grid.rows; r++) {
    let line = '';
    for (let c = 0; c < grid.cols; c++) {
      const v = expose(grid.cells[r * grid.cols + c]!);
      line += ramp[Math.min(ramp.length - 1, Math.floor(v * ramp.length))]!;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Text sprite listing
// ---------------------------------------------------------------------------

export interface TextSpriteInfo {
  layerIndex: number;
  key: string | undefined;
  /** The literal strings this layer draws (glyphs are invisible in the maps). */
  strings: string[];
  /** How many entities carry text. */
  count: number;
  /** Representative rendered glyph height in px at the sample viewport. */
  sizePx: number;
  /** For a revealing textBlock: effective 0..1 fraction shown at sample t. */
  revealed?: number;
}

/**
 * List every text layer's actual strings and rendered size. No grid resolution
 * renders glyphs legibly, so a non-vision agent otherwise can't tell whether the
 * words it wrote are on screen, how big, or whether they'll overlap. This closes
 * that blind spot analytically.
 */
export function textSprites(spec: SaverSpec, opts: PerceiveOptions = {}): TextSpriteInfo[] {
  spec = resolveTimelineAt(spec, opts.t ?? 5000);
  const scene = buildScene(spec, opts);
  const t = opts.t ?? 5000;
  const out: TextSpriteInfo[] = [];
  scene.layers.forEach(({ layer, entities }, layerIndex) => {
    if (layer.sprite.kind === 'textBlock') {
      const s = layer.sprite;
      const unitScale = Math.min(scene.w, scene.h);
      const sizePx = s.fontSize * unitScale * paintSize(spec, layer);
      const info: TextSpriteInfo = { layerIndex, key: layer.key, strings: [textBlockText(s)], count: entities.length, sizePx: Math.round(sizePx) };
      if (s.reveal) info.revealed = Math.round(textBlockRevealFraction(s, scene.w, scene.h, t) * 100) / 100;
      out.push(info);
      return;
    }
    if (layer.sprite.kind !== 'text') return;
    const s = layer.sprite;
    const sizePx = textFontPx(s, entities[0] ? sizeAt(entities[0], t) : 0, fontScaleFor(spec, scene.w, scene.h)) * paintSize(spec, layer);
    out.push({ layerIndex, key: layer.key, strings: [...s.strings], count: entities.length, sizePx: Math.round(sizePx) });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Dominance ranking
// ---------------------------------------------------------------------------

export interface DominanceEntry {
  rank: number;
  layerIndex: number;
  key: string | undefined;
  /** Normalized share of total visual weight, 0..1 (all entries sum to 1). */
  share: number;
  entityCount: number;
  meanLuma: number;
  factors: { area: number; contrast: number; blendBoost: number; motionBoost: number };
}

/**
 * Rank layers by estimated visual weight — where the eye goes. Weight is
 * on-screen area × alpha, scaled by contrast against the background, an
 * additive-glow boost, and a motion boost. Link lines count as area, and so
 * does persistence ink: trail ribbons and ghosting smear are modeled as swept
 * ribbons, so a comet layer is ranked by its comet, not just its head.
 */
export function dominanceRanking(spec: SaverSpec, opts: PerceiveOptions = {}): DominanceEntry[] {
  return rankDominance(rawDominance(spec, opts));
}

interface RawDominance {
  layerIndex: number;
  key: string | undefined;
  weight: number;
  entityCount: number;
  meanLuma: number;
  factors: DominanceEntry['factors'];
}

/** Normalize raw weights to shares and rank — shared by a scene and a composed sequence frame. */
function rankDominance(raw: RawDominance[]): DominanceEntry[] {
  const total = raw.reduce((s, r) => s + r.weight, 0) || 1;
  return raw
    .slice()
    .sort((a, b) => b.weight - a.weight)
    .map((r, i) => ({
      rank: i + 1,
      layerIndex: r.layerIndex,
      key: r.key,
      share: r.weight / total,
      entityCount: r.entityCount,
      meanLuma: r.meanLuma,
      factors: r.factors,
    }));
}

/**
 * The ink a rect or bar lays down, in px²: its own box (width × height; a
 * bar's value-scaled length × thickness), less a feathered rect's soft edge.
 */
function boxInkArea(s: Extract<LayerSpec['sprite'], { kind: 'rect' | 'bar' }>, e: Entity, sz: number): number {
  const per = e.size > 0 ? sz / e.size : 1;
  if (s.kind === 'bar') {
    const th = e.size2 !== undefined ? e.size2 * per : sz * 0.2;
    return sz * barFraction(s, e.barIndex ?? 0) * th;
  }
  const h2 = e.size2 !== undefined ? e.size2 * per : sz;
  const f = s.feather ? (1 - s.feather / 2) * (1 - s.feather / 2) : 1;
  return sz * h2 * f;
}

/**
 * The ink one entity lays down at its own (unscaled) size, in px²: what
 * dominance weighs (adding LINE_SALIENCE for rings, streaks and strokes) and
 * what scene colour mixes by. A paint transform scales it by paintSize².
 */
function entityInkArea(spec: SaverSpec, s: LayerSpec['sprite'], e: Entity, sz: number, t: number, w: number, h: number, scale: number): number {
  // A soft circle is a radial gradient to its radius: SOFT_DISC_MEAN of the disc.
  if (s.kind === 'circle') return Math.PI * (sz / 2) * (sz / 2) * (s.soft ? SOFT_DISC_MEAN : 1);
  if (s.kind === 'ring' || s.kind === 'streak' || s.kind === 'stroke') return lineInkArea(s, sz, scale);
  if (s.kind === 'rect' || s.kind === 'bar') return boxInkArea(s, e, sz);
  if (s.kind === 'polygon') {
    // A soft one paints its fill through a radial gradient (softPolygonFactor);
    // a drawing's part with its own gradient paints that instead.
    if (!isPathPolygon(s)) return polygonInkArea(s, sz / 2) * (s.soft ? softPolygonFactor(s) : 1);
    const fr = pathFrame(s, sz / 2, w, h);
    if (!s.soft || s.parts) return pathInkArea(s, fr.sx, fr.sy, sz / 2);
    let ink = 0;
    for (const part of pathParts(s)) {
      const a = partInkArea(part, fr.sx, fr.sy, sz / 2);
      ink += a.fill * (part.gradient ? 1 : softPolygonFactor(s)) + a.stroke;
    }
    return ink;
  }
  if (s.kind === 'text') {
    const box = textBox(s, e, { x: 0, y: 0 }, fontScaleFor(spec, w, h), scale);
    return box.halfX * 2 * box.halfY * 2 * 0.55;
  }
  if (s.kind === 'textBlock') {
    const box = textBlockBox(s, e, { x: 0, y: 0 }, w, h);
    return box.halfX * 2 * box.halfY * 2 * 0.55 * textBlockRevealFraction(s, w, h, t) * (s.opacity ?? 1);
  }
  return sz * sz * 0.55; // emoji
}

/** ∫₀ˣ √(r² − u²) du, x clamped to [−r, r]. */
function chordIntegral(r: number, x: number): number {
  const c = Math.max(-r, Math.min(r, x));
  return (c * Math.sqrt(Math.max(0, r * r - c * c)) + r * r * Math.asin(c / r)) / 2;
}

/** The area of the disc of radius `r` about the origin where x ≤ X and y ≤ Y — exact. */
function discQuadrantArea(r: number, X: number, Y: number): number {
  if (!(r > 0) || X <= -r || Y <= -r) return 0;
  const strip = (u: number, v: number): number => (v > u ? chordIntegral(r, v) - chordIntegral(r, u) : 0);
  const x1 = Math.min(X, r);
  if (Y >= r) return 2 * strip(-r, x1);
  // Each column runs from −√(r²−x²) up to min(Y, √(r²−x²)); the two meet at |x| = a.
  const a = Math.sqrt(r * r - Y * Y);
  const capped = (u: number, v: number): number => (v > u ? Y * (v - u) + strip(u, v) : 0);
  if (Y < 0) return capped(-a, Math.min(x1, a));
  return 2 * strip(-r, Math.min(x1, -a)) + capped(-a, Math.min(x1, a)) + 2 * strip(a, x1);
}

/** The area of the disc of radius `r` about (cx, cy) inside the w × h frame — exact. */
function discInFrame(cx: number, cy: number, r: number, w: number, h: number): number {
  const q = (X: number, Y: number): number => discQuadrantArea(r, X, Y);
  return q(w - cx, h - cy) - q(-cx, h - cy) - q(w - cx, -cy) + q(-cx, -cy);
}

/**
 * The share of a soft disc's ink inside the frame. The canvas's gradient
 * (`softProfile`) is two straight ramps in u = ρ/r, so by parts its ink in a
 * region is Σ slope · ∫ A(ρ) dρ over each ramp, A(ρ) the area of the radius-ρ
 * disc in the region; A is smooth, and Simpson's rule takes each ramp.
 */
function softDiscShareInFrame(cx: number, cy: number, r: number, w: number, h: number): number {
  const ramp = (u0: number, u1: number, slope: number): number => {
    const n = 16;
    const d = ((u1 - u0) * r) / n;
    let acc = 0;
    for (let i = 0; i <= n; i++) acc += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * discInFrame(cx, cy, u0 * r + i * d, w, h);
    return ((acc * d) / 3) * (slope / r);
  };
  const ink = ramp(0, 0.35, 0.25 / 0.35) + ramp(0.35, 1, 0.75 / 0.65);
  return Math.max(0, Math.min(1, ink / (Math.PI * r * r * SOFT_DISC_MEAN)));
}

/** The parameter span [t0, t1] of segment A→B inside the w × h frame (Liang–Barsky); t0 ≥ t1 when it misses. */
function segmentInFrame(ax: number, ay: number, bx: number, by: number, w: number, h: number): [number, number] {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  for (const [pp, q] of [[-dx, ax], [dx, w - ax], [-dy, ay], [dy, h - ay]] as const) {
    if (pp === 0) {
      if (q < 0) return [1, 0];
      continue;
    }
    const k = q / pp;
    if (pp < 0) t0 = Math.max(t0, k);
    else t1 = Math.min(t1, k);
  }
  return [t0, t1];
}

/**
 * The share of a path drawing's ink inside the frame: each part's fill
 * (`rasterFill`, by its fill rule; a soft drawing's by its gradient) and each
 * stroke segment (Liang–Barsky, by its width), weighted by the opacity each
 * paints with — the drawing's own outlines, mapped as the renderer maps
 * them (frame, origin, turn, paint scale `k`), not its frame box.
 */
function pathDrawingOnScreen(s: PolygonSprite, p: { x: number; y: number }, radius: number, k: number, cr: number, sr: number, w: number, h: number): number {
  const fr = pathFrame(s, radius, w, h);
  const sx = fr.sx * k;
  const sy = fr.sy * k;
  if (!(sx > 0) || !(sy > 0)) return 1;
  const map = (u: number, v: number): { x: number; y: number } => {
    const qx = (u - fr.ox) * sx, qy = (v - fr.oy) * sy;
    return { x: p.x + qx * cr - qy * sr, y: p.y + qx * sr + qy * cr };
  };
  const parts = pathParts(s);
  // Whole inside (or wholly outside) its frame box: no need to trace it.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  let reach = 0;
  for (const part of parts) {
    for (const [u, v] of part.flat.points) { const q = map(u, v); x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
    for (const l of part.stroke ? strokeLines(part) : []) for (const [u, v] of l.points) { const q = map(u, v); x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
    if (part.stroke) reach = Math.max(reach, (part.stroke.width * radius * k) / 2);
  }
  if (x0 - reach >= 0 && x1 + reach <= w && y0 - reach >= 0 && y1 + reach <= h) return 1;
  if (x1 + reach <= 0 || x0 - reach >= w || y1 + reach <= 0 || y0 - reach >= h) return 0;
  // A soft single drawing's gradient is the unit circle about its unit origin.
  const unitR = (x: number, y: number): number => {
    const dx = x - p.x, dy = y - p.y;
    return Math.hypot((dx * cr + dy * sr) / sx + fr.ox, (-dx * sr + dy * cr) / sy + fr.oy);
  };
  let all = 0;
  let inside = 0;
  for (const part of parts) {
    if (part.opacity <= 0) continue;
    if (part.fill && part.flat.points.length >= 3) {
      const soft = s.soft && !s.parts && !part.gradient;
      const f = rasterFill(part.flat.points.map(([u, v]) => map(u, v)), part.rule === 'evenodd', soft ? (x, y) => softProfile(unitR(x, y)) : undefined, { w, h });
      all += f.all * part.opacity;
      inside += f.inside * part.opacity;
    }
    if (part.stroke && part.stroke.width > 0) {
      const ink = part.stroke.width * radius * k * (part.stroke.opacity ?? 1) * part.opacity;
      for (const l of strokeLines(part)) {
        const m = l.points.map(([u, v]) => map(u, v));
        const segs = l.closed ? m.length : m.length - 1;
        for (let i = 0; i < segs; i++) {
          const a = m[i]!, b = m[(i + 1) % m.length]!;
          const len = Math.hypot(b.x - a.x, b.y - a.y) * ink;
          const [t0, t1] = segmentInFrame(a.x, a.y, b.x, b.y, w, h);
          all += len;
          if (t1 > t0) inside += len * (t1 - t0);
        }
      }
    }
  }
  return all > 0 ? Math.min(1, inside / all) : 1;
}

/**
 * The fraction of a box inside the w × h frame: half extents (hx, hy),
 * centred at offset (ox, oy) from `p` before the turn, turned by `rot` about
 * `p` as the renderer turns it. Square to the frame it is the overlap of two
 * spans; turned, the exact area of the turned box inside the frame (the
 * frame taken as one cell), not of its bounding box.
 */
function turnedBoxOnScreen(w: number, h: number, p: { x: number; y: number }, ox: number, oy: number, hx: number, hy: number, rot: number): number {
  const cr = Math.cos(rot);
  const sr = Math.sin(rot);
  const cx = p.x + ox * cr - oy * sr;
  const cy = p.y + ox * sr + oy * cr;
  const level = Math.abs(sr) < 1e-9;
  if (level || Math.abs(cr) < 1e-9) {
    const ex = level ? hx : hy;
    const ey = level ? hy : hx;
    const fx = Math.max(0, Math.min(cx + ex, w) - Math.max(cx - ex, 0)) / (2 * ex);
    const fy = Math.max(0, Math.min(cy + ey, h) - Math.max(cy - ey, 0)) / (2 * ey);
    return fx * fy;
  }
  const corners = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]].map(([u, v]) => ({ x: cx + u! * cr - v! * sr, y: cy + u! * sr + v! * cr }));
  return Math.min(1, (convexCellCoverage(corners, w, h, 0, 0, 0, 0)[0]! * w * h) / (4 * hx * hy));
}

/**
 * The fraction of an entity's ink inside the viewport, measured on the shape
 * the renderer paints, turned as it turns it (the entity's rotation plus its
 * layer's and group's `transform.rotate`) and scaled by the paint transform
 * `k`: a circle as its disc (a soft one weighted by its gradient), a ring as
 * its stroked annulus, a rect or bar as its own box and an emoji as its glyph
 * box, a polygon as its outline (a path drawing as its frame, which
 * `span`/`origin` can stretch and shift), a streak as its segment from tail
 * to head weighted by its fade, a stroke as the length of its path. A text
 * box is judged by the text checks, so text counts whole. Only what lands in
 * the frame is the scene's mass or colour (X616).
 */
function onScreenFraction(scene: BuiltScene, s: LayerSpec['sprite'], e: Entity, sz: number, k: number, t: number, paintRot = 0): number {
  if (s.kind === 'text' || s.kind === 'textBlock') return 1;
  const { w, h, scale } = scene;
  const p = posOf(scene, e, t);
  const half = (sz / 2) * k;
  const per = e.size > 0 ? sz / e.size : 1;
  const rot = rotationAt(e, t) + paintRot;
  if (s.kind === 'rect') {
    // Its own box about the entity: width by its own height, not a square.
    const rh = e.size2 !== undefined ? e.size2 * per : sz;
    if (!(half > 0) || !(rh > 0)) return 1;
    return turnedBoxOnScreen(w, h, p, 0, 0, half, (rh / 2) * k, rot);
  }
  if (s.kind === 'bar') {
    // A bar reaches outward from the entity in its direction, not about it.
    const len = sz * barFraction(s, e.barIndex ?? 0);
    const th = e.size2 !== undefined ? e.size2 * per : sz * 0.2;
    const b = barBox(s.direction ?? 'right', len * k, th * k);
    if (!(b.halfX > 0) || !(b.halfY > 0)) return 1;
    return turnedBoxOnScreen(w, h, p, b.cx, b.cy, b.halfX, b.halfY, rot);
  }
  // An emoji's glyph box (its size square) turns with it, as the luminance map turns it.
  if (s.kind === 'emoji') return half > 0 ? turnedBoxOnScreen(w, h, p, 0, 0, half, half, rot) : 1;
  if (s.kind === 'circle' || s.kind === 'ring') {
    // A ring is its stroke: the annulus lineWidth wide about its radius.
    const lw = s.kind === 'ring' ? Math.max(0.5, (s.width ?? (scale === 1 ? 2 : 0.002)) * scale) * k : 0;
    const outer = half + lw / 2;
    if (!(outer > 0)) return 1;
    if (p.x - outer >= 0 && p.x + outer <= w && p.y - outer >= 0 && p.y + outer <= h) return 1;
    if (p.x + outer <= 0 || p.x - outer >= w || p.y + outer <= 0 || p.y - outer >= h) return 0;
    if (s.kind === 'ring') {
      const inner = Math.max(0, half - lw / 2);
      return (discInFrame(p.x, p.y, outer, w, h) - discInFrame(p.x, p.y, inner, w, h)) / (Math.PI * (outer * outer - inner * inner));
    }
    return s.soft ? softDiscShareInFrame(p.x, p.y, half, w, h) : discInFrame(p.x, p.y, half, w, h) / (Math.PI * half * half);
  }
  if (s.kind === 'polygon') {
    const cr = Math.cos(rot), sr = Math.sin(rot);
    const onFrame = (q: { x: number; y: number }): boolean => q.x >= 0 && q.x <= w && q.y >= 0 && q.y <= h;
    if (isPathPolygon(s)) return pathDrawingOnScreen(s, p, sz / 2, k, cr, sr, w, h);
    const pts = polygonPoints(s, sz / 2).map((q) => ({ x: p.x + (q.x * cr - q.y * sr) * k, y: p.y + (q.x * sr + q.y * cr) * k }));
    if (pts.every(onFrame)) return 1;
    if (s.soft) {
      // Its ink is its gradient's, heaviest at the centre: weigh the clip by it.
      const r = half;
      const f = rasterFill(pts, polygonFillRule(s) === 'evenodd', (x, y) => softProfile(Math.hypot(x - p.x, y - p.y) / r), { w, h });
      return f.all > 0 ? Math.min(1, f.inside / f.all) : 1;
    }
    if (!ringFill(polygonUnitRing(s), false).simple) {
      // A self-crossing outline: its overlap painted once, by the rule (rasterFill).
      const f = rasterFill(pts, false, undefined, { w, h });
      return f.all > 0 ? Math.min(1, f.inside / f.all) : 1;
    }
    const all = polygonArea(pts);
    if (!(all > 0)) return 1;
    const inside = clipHalfPlane(clipHalfPlane(clipHalfPlane(clipHalfPlane(pts, 'x', 0, true), 'x', w, false), 'y', 0, true), 'y', h, false);
    return Math.min(1, polygonArea(inside) / all);
  }
  if (s.kind === 'streak') {
    // Tail to head along its heading, its fade rising 0 → 1: the ink past a
    // point a fraction u along it is (1 − u²) of the whole.
    const len = sz * k;
    if (!(len > 0)) return 1;
    const head = (headingAt(e, t, w, h) ?? 0) + rot;
    const [t0, t1] = segmentInFrame(p.x - Math.cos(head) * len, p.y - Math.sin(head) * len, p.x, p.y, w, h);
    return t1 > t0 ? t1 * t1 - t0 * t0 : 0;
  }
  if (s.kind === 'stroke') {
    // The share of its drawn path's length (taper-weighted) inside the frame.
    const local = strokeDrawnSamples(s, sz / 2);
    if (local.length < 2) return 1;
    const angle = rot + (s.orient ? headingAt(e, t, w, h) ?? 0 : 0);
    const cr = Math.cos(angle), sr = Math.sin(angle);
    const pts = local.map((q) => ({ x: p.x + (q.x * cr - q.y * sr) * k, y: p.y + (q.x * sr + q.y * cr) * k }));
    let all = 0;
    let inside = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!, b = pts[i]!;
      const len = Math.hypot(b.x - a.x, b.y - a.y) * (s.taper ? strokeTaper((i - 0.5) / (pts.length - 1)) : 1);
      const [t0, t1] = segmentInFrame(a.x, a.y, b.x, b.y, w, h);
      all += len;
      if (t1 > t0) inside += len * (t1 - t0);
    }
    return all > 0 ? Math.min(1, inside / all) : 1;
  }
  return 1;
}

/** Per-layer un-normalized visual weight at `opts.t` — the body of dominanceRanking. */
function rawDominance(spec: SaverSpec, opts: PerceiveOptions = {}): RawDominance[] {
  spec = resolveTimelineAt(spec, opts.t ?? 5000);
  const scene = buildScene(spec, opts);
  const t = opts.t ?? 5000;
  const { w, h, scale } = scene;

  const bgMean = backgroundLuma(spec);


  // Persistence smears every moving sprite into a ribbon of real visual mass —
  // for a comet layer the trail IS the visual event. Model both effects as
  // swept ribbons (path length × stroke width × mean surviving alpha), using
  // the straight-line displacement as a lower-bound path length and skipping
  // wrap seams. First-pass fidelity, not yet checked against pixels.
  const ghost = spec.ghosting ?? 0;
  let ghostWindowMs = 0;
  let ghostMeanW = 0;
  if (ghost > 0) {
    const dt = 1000 / 60;
    const frames = Math.min(Math.ceil(Math.log(1 / 255) / Math.log(ghost)), LIMITS.maxGhostReplayFrames);
    ghostWindowMs = frames * dt;
    ghostMeanW = (ghost * (1 - Math.pow(ghost, frames))) / (1 - ghost) / frames;
  }
  const sweptDistance = (e: Entity, spanMs: number): number => {
    const span = Math.min(spanMs, t);
    if (span <= 0) return 0;
    const p0 = posOf(scene, e, t - span);
    const p1 = posOf(scene, e, t);
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    if (Math.abs(dx) > w / 2 || Math.abs(dy) > h / 2) return 0; // wrapped: ambiguous
    return Math.sqrt(dx * dx + dy * dy);
  };

  const raw = scene.layers.map(({ layer, entities }, layerIndex) => {
    const lifeA = layer.opacity === undefined && layer.group === undefined ? lifeAlphaAt(layer.life, t) : lifeAlphaAt(layer.life, t) * paintOpacity(spec, layer);
    const painted = layer.transform !== undefined || layer.group !== undefined;
    const areaScale = painted ? paintSize(spec, layer) ** 2 : 1;
    let area = 0;
    let lumAcc = 0;
    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei]!;
      const a = alphaAt(e, t) * lifeA * lifeStaggerAt(layer.life, t, ei);
      const sz = sizeAt(e, t);
      const s = layer.sprite;
      let entArea = entityInkArea(spec, s, e, sz, t, w, h, scale);
      // Thin-but-bright lines draw the eye past their ink.
      if (s.kind === 'ring' || s.kind === 'streak' || s.kind === 'stroke') entArea *= LINE_SALIENCE;

      // Only what lands in the frame counts: a layer parked off screen is
      // not the main mass, however big it is (X616).
      entArea *= onScreenFraction(scene, s, e, sz, painted ? paintSize(spec, layer) : 1, t, painted ? paintRotation(spec, layer) : 0);
      area += painted ? entArea * areaScale * a : entArea * a;

      // Trail ribbon: dots shrink to 0.3× and fade along the tail, so mean
      // width ≈ 0.65×size and mean alpha ≈ (1 - fade/2) of the head's.
      if (layer.trail) {
        const fade = layer.trail.fade ?? 1;
        const span = sweptDistance(e, layer.trail.length);
        area += span * sz * 0.65 * Math.max(0, 1 - fade / 2) * a;
      }
      // Ghost smear: ink from m frames back survives at g^m, so the sweep over
      // the visible window carries the window's mean surviving weight.
      if (ghost > 0) {
        area += sweptDistance(e, ghostWindowMs) * sz * ghostMeanW * a;
      }
      lumAcc += spriteLuma(layer, e);
    }
    if (layer.links && (entities.length > 1 || layer.links.mode === 'pairs')) {
      const positions = entities.map((e) => posOf(scene, e, t));
      const motionWraps = ['drift', 'rise', 'wander'].includes(layer.motion.type);
      const edges = linkEdges(layer.links, positions, linkMaxDistPx(layer.links, scale), layer.wrap !== false && motionWraps, w, h, linkTargets(scene, layer.links, t));
      const la = (layer.links.alpha ?? 0.6) * lifeA;
      const defaultWidth = scale === 1 ? 1 : 1 / LIMITS.referenceViewport;
      const lw = (layer.links.width ?? defaultWidth) * scale;
      const toKey = layer.links.mode === 'pairs' ? layer.links.to : undefined;
      const other = toKey === undefined ? undefined : spec.layers.find((l) => l.key === toKey);
      const otherA = !other ? 1 : lifeAlphaAt(other.life, t) * (other.opacity === undefined && other.group === undefined ? 1 : paintOpacity(spec, other));
      const maxDistPx = linkMaxDistPx(layer.links, scale);
      const falls = layer.links.mode === 'pairs' && layer.links.falloff && Number.isFinite(maxDistPx);
      for (const edge of edges) {
        const faded = falls ? Math.max(0, 1 - edge.dist / maxDistPx) : 1;
        const env = layer.life?.stagger ? Math.min(lifeStaggerAt(layer.life, t, edge.i), other ? 1 : lifeStaggerAt(layer.life, t, edge.j)) : 1;
        const farMark = other ? scene.byKey.get(toKey!)?.[edge.j] : undefined;
        const far = !other ? 1 : farMark && alphaAt(farMark, t) > 0 ? otherA * (other.life?.stagger ? lifeStaggerAt(other.life, t, edge.j) : 1) : 0;
        area += edge.dist * lw * la * LINE_SALIENCE * env * far * faded;
      }
    }
    const meanLuma = entities.length ? lumAcc / entities.length : 0;
    const contrast = Math.abs(meanLuma - bgMean) + 0.1;
    const blendBoost = layer.blend === 'lighter' || layer.blend === 'screen' ? 1.3 : layer.blend === 'multiply' ? 1.1 : 1;
    const motionBoost = layer.motion.type === 'static' ? 1 : 1.2;
    const weight = (area / (w * h)) * contrast * blendBoost * motionBoost;
    return { layerIndex, key: layer.key, weight, entityCount: entities.length, meanLuma, factors: { area: area / (w * h), contrast, blendBoost, motionBoost } };
  });

  return raw;
}

// ---------------------------------------------------------------------------
// Motion stats
// ---------------------------------------------------------------------------

/**
 * Does each layer read as one merged form or as separate marks? The one thing
 * the luminance maps cannot answer — they measure ink, not edges, so a layer
 * that merged into a silhouette and one that stayed a pile of discs look
 * identical in every other channel. See `cohesion.ts`.
 */
export function layerCohesion(spec: SaverSpec, opts: PerceiveOptions = {}): LayerCohesion[] {
  spec = resolveTimelineAt(spec, opts.t ?? 5000);
  const scene = buildScene(spec, opts);
  return cohesionOf(scene.layers, opts.t ?? 5000, scene.w, scene.h);
}

export interface LayerMotionStats {
  layerIndex: number;
  key: string | undefined;
  /** Mean / max on-screen speed in px per second at the perceived size (wrap jumps excluded). */
  meanSpeed: number;
  maxSpeed: number;
  /**
   * The same speeds in **viewport units per second** — fractions of
   * min(w, h), the unit a spec's `speed` is authored in — so they do not
   * change with the size the scene is perceived at. 1.0 crosses the short side
   * of the screen every second.
   */
  meanSpeedVp: number;
  maxSpeedVp: number;
  /** meanSpeedVp above MOVING_FLOOR — the same answer at every preview size. */
  moving: boolean;
  /**
   * Direction the layer's mass is going, in screen degrees (0 = right,
   * 90 = down, 180 = left, 270 = up), or null when nothing moves. Sampling a
   * centroid over time gives the WRONG sign for a wrapping full-viewport
   * scatter, which is why this is reported directly.
   */
  heading: number | null;
  /**
   * 0 = every entity moves the same way (a conveyor — the "screen-wipe" the
   * schema warns about), 1 = headings cancel out (a scatter, an orbit, a
   * bounce field). |mean unit vector| inverted.
   */
  headingSpread: number | null;
}

/**
 * Below this many viewport units per second a layer reads as still (half a
 * pixel per second on a 1080 display — what the old px/s threshold of 0.5
 * meant at that one resolution).
 */
const MOVING_FLOOR = 0.0005;


/**
 * Per-layer displacement between t and t+dt — choreography as numbers.
 *
 * Samples the scene at both ends of the window separately (not just each
 * entity's own position within one scene) so a `timeline`-driven layer
 * `transform` — a camera pan or zoom with every entity otherwise static —
 * registers as motion instead of vanishing between two reads of the same
 * frozen transform.
 */
export function motionStats(spec: SaverSpec, opts: PerceiveOptions & { dt?: number } = {}): LayerMotionStats[] {
  const t = opts.t ?? 5000;
  const dt = opts.dt ?? 500;
  const scene0 = buildScene(resolveTimelineAt(spec, t), opts);
  const scene1 = spec.timeline ? buildScene(resolveTimelineAt(spec, t + dt), opts) : scene0;
  const { w, h } = scene0;
  const unit = Math.min(w, h);
  return scene0.layers.map(({ layer, entities }, layerIndex) => {
    const entities1 = scene1.layers[layerIndex]?.entities ?? entities;
    const spinVisible = layer.sprite.kind !== 'circle' && layer.sprite.kind !== 'ring';
    let acc = 0;
    let max = 0;
    let n = 0;
    let ux = 0;
    let uy = 0;
    let moversN = 0;
    entities.forEach((e, i) => {
      const p0 = posOf(scene0, e, t);
      const p1 = posOf(scene1, entities1[i] ?? e, t + dt);
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      if (Math.abs(dx) > w / 2 || Math.abs(dy) > h / 2) return; // wrap seam
      const dist = Math.sqrt(dx * dx + dy * dy);
      // A spinning shape moves its ink even when its centre stands still:
      // add the turn's speed at the mean ink radius (~1/3 of its size). A
      // circle or ring looks the same turned, so only shapes count (X607).
      const turn = spinVisible ? Math.abs(rotationAt(entities1[i] ?? e, t + dt) - rotationAt(e, t)) * (sizeAt(e, t) / 3) * paintSize(spec, layer) : 0;
      const speed = (Math.sqrt(dist * dist + turn * turn) / dt) * 1000;
      acc += speed;
      max = Math.max(max, speed);
      n++;
      if (dist > 0) {
        ux += dx / dist;
        uy += dy / dist;
        moversN++;
      }
    });
    const meanSpeed = n ? acc / n : 0;
    const meanSpeedVp = meanSpeed / unit;
    const maxSpeedVp = max / unit;
    const moving = meanSpeedVp > MOVING_FLOOR;
    let heading: number | null = null;
    let headingSpread: number | null = null;
    if (moving && moversN > 0) {
      const mx = ux / moversN;
      const my = uy / moversN;
      const mag = Math.sqrt(mx * mx + my * my);
      headingSpread = 1 - mag;
      heading = mag > 0.05 ? ((Math.atan2(my, mx) * 180) / Math.PI + 360) % 360 : null;
    }
    return { layerIndex, key: layer.key, meanSpeed, maxSpeed: max, meanSpeedVp, maxSpeedVp, moving, heading, headingSpread };
  });
}

// ---------------------------------------------------------------------------
// Colour — the channel edits are usually about
// ---------------------------------------------------------------------------

export interface SceneColour {
  /** Hue of the visible sprite mass in degrees (0 red, 120 green, 240 blue), null when unsaturated. */
  hue: number | null;
  /** HSL saturation 0..1 of the sprite mass. */
  saturation: number;
  /** red minus blue of the mean sprite colour, -1 (cold) .. 1 (warm). The "cooler/warmer" axis. */
  warmth: number;
  /** Mean sprite colour as hex, for a model that reads hex better than angles. */
  hex: string;
  /** The same three numbers for the background plate. */
  background: { hue: number | null; saturation: number; warmth: number; hex: string };
}

function rgbToHsl(c: { r: number; g: number; b: number }): { h: number | null; s: number; l: number } {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-6) return { h: null, s: 0, l };
  const sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === c.r) h = ((c.g - c.b) / d + (c.g < c.b ? 6 : 0)) * 60;
  else if (max === c.g) h = ((c.b - c.r) / d + 2) * 60;
  else h = ((c.r - c.g) / d + 4) * 60;
  return { h: sat < 0.05 ? null : h, s: sat, l };
}

function toHex(c: { r: number; g: number; b: number }): string {
  const q = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
  return `#${q(c.r)}${q(c.g)}${q(c.b)}`;
}

function describeColour(c: { r: number; g: number; b: number }): { hue: number | null; saturation: number; warmth: number; hex: string } {
  const hsl = rgbToHsl(c);
  return { hue: hsl.h === null ? null : Math.round(hsl.h), saturation: +hsl.s.toFixed(3), warmth: +(c.r - c.b).toFixed(3), hex: toHex(c) };
}

/**
 * What colour the scene IS — the alpha × area weighted mean of every hex a
 * sprite paints with, beside the background plate. A luminance map cannot
 * carry this: a luma-matched red→cyan swap moves every other channel by
 * ~0.001 (comprehension eval 2026-07-28, P2 F3), and `meanLuminance` reads
 * plausible cool tones as *brighter* than the reds they replace, so "make it
 * cooler" pushed the only number an agent had in the wrong direction. Emoji
 * carry their own palette and are excluded; a scene of only emoji reports the
 * background.
 */
export function sceneColour(spec: SaverSpec, opts: PerceiveOptions = {}): SceneColour {
  const t = opts.t ?? 5000;
  // A timeline can animate colour: read the scene as it is at t.
  spec = resolveTimelineAt(spec, t);
  const scene = buildScene(spec, opts);
  let wr = 0;
  let wg = 0;
  let wb = 0;
  let wsum = 0;
  for (const { layer, entities } of scene.layers) {
    // Paint opacity (layer × group) weighs like alpha: a hidden prop adds no colour.
    const lifeA = lifeAlphaAt(layer.life, t) * (layer.opacity === undefined && layer.group === undefined ? 1 : paintOpacity(spec, layer));
    const k = layer.transform !== undefined || layer.group !== undefined ? paintSize(spec, layer) : 1;
    const add = (hex: string, weight: number): void => {
      if (weight <= 0) return;
      const c = hexRgb(hex);
      wr += c.r * weight;
      wg += c.g * weight;
      wb += c.b * weight;
      wsum += weight;
    };
    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei]!;
      const sz = sizeAt(e, t);
      const s = layer.sprite;
      // A paint transform scales the ink by k² (as dominance weighs it).
      const a = alphaAt(e, t) * lifeA * lifeStaggerAt(layer.life, t, ei) * onScreenFraction(scene, s, e, sz, k, t, paintRotation(spec, layer)) * k * k;
      if (a <= 0) continue;
      // A path drawing is the colours its parts paint, by the ink each lays
      // down: a part at opacity 0 adds nothing (X609).
      if (s.kind === 'polygon' && isPathPolygon(s)) {
        const fr = pathFrame(s, sz / 2, scene.w, scene.h);
        const base = entityColor(s, e.colorIndex);
        for (const part of pathParts(s)) {
          const ink = partInkArea(part, fr.sx, fr.sy, sz / 2);
          if (part.gradient) { const gw = gradientStopWeights(part.gradient.stops); part.gradient.stops.forEach((st, i) => add(st.color, a * ink.fill * (st.opacity ?? 1) * gw[i]!)); }
          else add(part.color ?? base, a * ink.fill * (s.soft && !s.parts ? softPolygonFactor(s) : 1));
          if (part.stroke) add(part.stroke.color, a * ink.stroke);
        }
        continue;
      }
      const hex = spriteHex(layer, e);
      if (hex === null) continue;
      // By the ink it lays down, as dominance counts it (without the line
      // boost): a thin rule or ring is a sliver of colour, a long label more
      // than one glyph, a triangle less than its circumradius square.
      add(hex, a * entityInkArea(spec, s, e, sz, t, scene.w, scene.h, scene.scale));
    }
  }
  const bg = backgroundRgb(spec);
  const sprites = wsum > 0 ? { r: wr / wsum, g: wg / wsum, b: wb / wsum } : bg;
  return { ...describeColour(sprites), background: describeColour(bg) };
}

/** Signed shortest hue difference b − a in degrees (−180..180), null when either is unsaturated. */
function hueShift(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  let d = b - a;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return Math.round(d);
}

// ---------------------------------------------------------------------------
// Scene diff — relative sight
// ---------------------------------------------------------------------------

const REGION_NAMES = [
  'top-left', 'top-center', 'top-right',
  'mid-left', 'center', 'mid-right',
  'bottom-left', 'bottom-center', 'bottom-right',
] as const;

function regionMeans(grid: LuminanceGrid): number[] {
  const out = new Array<number>(9).fill(0);
  const cnt = new Array<number>(9).fill(0);
  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.cols; c++) {
      const idx = r * grid.cols + c;
      const region = Math.min(2, Math.floor((r / grid.rows) * 3)) * 3 + Math.min(2, Math.floor((c / grid.cols) * 3));
      // A field's own contours are ground, not content (see `backgroundCells`
      // on `LuminanceGrid`): deviate against the per-cell background where
      // one exists, the same rule `finishGrid` applies to coverage/centroid.
      out[region]! += Math.abs(grid.cells[idx]! - (grid.backgroundCells ? grid.backgroundCells[idx]! : grid.background[r]!));
      cnt[region]!++;
    }
  }
  return out.map((v, i) => (cnt[i]! ? v / cnt[i]! : 0));
}

export interface SceneDiff {
  t: number;
  coverage: { a: number; b: number; delta: number };
  meanLuminance: { a: number; b: number; delta: number };
  /** Shift of the visual-mass centroid from A to B, in viewport fractions. */
  balanceShift: { dx: number; dy: number } | null;
  /** Mean deviation-from-background per third-by-third region, with deltas. */
  regions: Array<{ region: (typeof REGION_NAMES)[number]; a: number; b: number; delta: number }>;
  /** Dominance changes, matched by layer key (falls back to index). Sorted by |share delta|. */
  dominance: Array<{ key: string; rankA: number | null; rankB: number | null; shareA: number; shareB: number }>;
  /**
   * The hue channel. `hueShift` is the signed shortest rotation A→B in
   * degrees; `warmthDelta` is the cooler/warmer axis (negative = B is cooler)
   * — read THIS for "cooler", not `meanLuminance`, which weights cool tones
   * brighter than the reds they replace.
   */
  colour: {
    a: SceneColour;
    b: SceneColour;
    hueShift: number | null;
    saturationDelta: number;
    warmthDelta: number;
    background: { hueShift: number | null; warmthDelta: number };
  };
  /**
   * The motion channel, in viewport units per second. `overall` is the
   * entity-weighted mean across layers; `layers` lists every layer whose speed
   * changed, largest change first. Halving every speed used to leave the diff
   * bit-identical (comprehension eval 2026-07-28, P2 F4).
   */
  motion: {
    overall: { a: number; b: number; delta: number };
    layers: Array<{ key: string; a: number; b: number; delta: number; headingA: number | null; headingB: number | null }>;
  };
  advisories: { added: string[]; removed: string[] };
}

/**
 * Compare two specs at the same time/viewport — relative perception. A text
 * model is far better at "is B better than A" than "is A good"; this returns
 * the deltas that question needs: coverage, balance, per-region visual mass,
 * dominance-rank movement, and advisory changes.
 */
export function diffScenes(a: SaverSpec, b: SaverSpec, opts: LuminanceGridOptions = {}): SceneDiff {
  const t = opts.t ?? 5000;
  const gridA = luminanceGrid(a, opts);
  const gridB = luminanceGrid(b, opts);
  const regsA = regionMeans(gridA);
  const regsB = regionMeans(gridB);
  const domA = dominanceRanking(a, opts);
  const domB = dominanceRanking(b, opts);

  const nameOf = (d: DominanceEntry): string => d.key ?? `layer-${d.layerIndex}`;
  const names = new Set<string>([...domA.map(nameOf), ...domB.map(nameOf)]);
  const dominance = [...names].map((key) => {
    const inA = domA.find((d) => nameOf(d) === key);
    const inB = domB.find((d) => nameOf(d) === key);
    return {
      key,
      rankA: inA?.rank ?? null,
      rankB: inB?.rank ?? null,
      shareA: inA?.share ?? 0,
      shareB: inB?.share ?? 0,
    };
  }).sort((x, y) => Math.abs(y.shareB - y.shareA) - Math.abs(x.shareB - x.shareA));

  // Advise at the diff's OWN viewport. This used to run at the 1920×1080
  // default while the caller previewed at 960×540, so the two tools disagreed
  // about the same spec's advisories (comprehension eval 2026-07-28, P3 F6).
  const vp = opts.viewport ?? { width: 1920, height: 1080 };
  const codesA = new Set(adviseSpec(a, vp).map((w) => w.code));
  const codesB = new Set(adviseSpec(b, vp).map((w) => w.code));

  const colA = sceneColour(a, opts);
  const colB = sceneColour(b, opts);
  const motA = motionStats(a, opts);
  const motB = motionStats(b, opts);
  const weighted = (stats: LayerMotionStats[], dom: DominanceEntry[]): number => {
    let acc = 0;
    let n = 0;
    for (const m of stats) {
      const c = dom.find((d) => d.layerIndex === m.layerIndex)?.entityCount ?? 1;
      acc += m.meanSpeedVp * c;
      n += c;
    }
    return n ? acc / n : 0;
  };
  const motNameOf = (m: LayerMotionStats): string => m.key ?? `layer-${m.layerIndex}`;
  const motionLayers = [...new Set([...motA.map(motNameOf), ...motB.map(motNameOf)])]
    .map((key) => {
      const ma = motA.find((m) => motNameOf(m) === key);
      const mb = motB.find((m) => motNameOf(m) === key);
      const va = ma?.meanSpeedVp ?? 0;
      const vb = mb?.meanSpeedVp ?? 0;
      return { key, a: va, b: vb, delta: vb - va, headingA: ma?.heading ?? null, headingB: mb?.heading ?? null };
    })
    .filter((m) => Math.abs(m.delta) > 1e-9 || m.headingA !== m.headingB)
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
  const overallA = weighted(motA, domA);
  const overallB = weighted(motB, domB);

  return {
    t,
    coverage: { a: gridA.coverage, b: gridB.coverage, delta: gridB.coverage - gridA.coverage },
    meanLuminance: { a: gridA.meanLuminance, b: gridB.meanLuminance, delta: gridB.meanLuminance - gridA.meanLuminance },
    balanceShift: gridA.centroid && gridB.centroid
      ? { dx: gridB.centroid.x - gridA.centroid.x, dy: gridB.centroid.y - gridA.centroid.y }
      : null,
    regions: REGION_NAMES.map((region, i) => ({ region, a: regsA[i]!, b: regsB[i]!, delta: regsB[i]! - regsA[i]! })),
    dominance,
    colour: {
      a: colA,
      b: colB,
      hueShift: hueShift(colA.hue, colB.hue),
      saturationDelta: +(colB.saturation - colA.saturation).toFixed(3),
      warmthDelta: +(colB.warmth - colA.warmth).toFixed(3),
      background: {
        hueShift: hueShift(colA.background.hue, colB.background.hue),
        warmthDelta: +(colB.background.warmth - colA.background.warmth).toFixed(3),
      },
    },
    motion: {
      overall: { a: overallA, b: overallB, delta: overallB - overallA },
      layers: motionLayers,
    },
    advisories: {
      added: [...codesB].filter((c) => !codesA.has(c)),
      removed: [...codesA].filter((c) => !codesB.has(c)),
    },
  };
}

// ---------------------------------------------------------------------------
// One-call perception bundle
// ---------------------------------------------------------------------------

export interface ScenePerception {
  t: number;
  /** The picture: a braille luminance map (each char = 2×4 pixels), compact. */
  braille: string;
  /**
   * A one-char-per-cell ASCII density map at the grid resolution — higher
   * fidelity than braille for structure (rings, grids, text blocks). Pair with
   * a larger `cols`/`rows` for a sharper read.
   */
  density: string;
  coverage: number;
  meanLuminance: number;
  centroid: { x: number; y: number } | null;
  rowProfile: number[];
  colProfile: number[];
  dominance: DominanceEntry[];
  motion: LayerMotionStats[];
  /** Per layer: merged silhouette, seamed overlap, or separate marks. */
  form: LayerCohesion[];
  /** What colour the scene is — hue/saturation/warmth of the sprite mass and the plate. */
  colour: SceneColour;
  /** Literal strings + sizes of any text layers (glyphs don't show in the maps). */
  text: TextSpriteInfo[];
  advisories: ReturnType<typeof adviseSpec>;
}

/**
 * Everything a non-vision agent needs to "see" a spec in one deterministic
 * call: the braille picture, a higher-res density map, composition transects,
 * dominance ranking, motion stats, the literal text on screen, and advisories.
 * Intended as the payload behind an MCP previewScene.
 */
export function perceiveScene(spec: SaverSpec, opts: LuminanceGridOptions = {}): ScenePerception {
  // motionStats gets the spec WITH its timeline: it resolves t and t + dt
  // itself, and a pre-resolved spec has no timeline left to differ between
  // them — every layer moved only by timeline keys read 0 px/s (X437).
  const timed = spec;
  spec = resolveTimelineAt(spec, opts.t ?? 5000);
  const grid = luminanceGrid(spec, opts);
  return {
    t: opts.t ?? 5000,
    braille: renderBrailleMap(grid),
    density: renderDensityMap(grid),
    coverage: grid.coverage,
    meanLuminance: grid.meanLuminance,
    centroid: grid.centroid,
    rowProfile: grid.rowProfile,
    colProfile: grid.colProfile,
    dominance: dominanceRanking(spec, opts),
    motion: motionStats(timed, opts),
    form: layerCohesion(spec, opts),
    colour: sceneColour(spec, opts),
    text: textSprites(spec, opts),
    // The timed spec, as publish passes it: the timeline-aware advisories
    // (life-runs-once, flash-near-limit, loop-seam, path-runs-once) read the
    // keys, which the resolved spec no longer has.
    advisories: adviseSpec(timed, opts.viewport ?? { width: 1920, height: 1080 }, { t: opts.t, seed: opts.seed }),
  };
}

// ---------------------------------------------------------------------------
// Sequence frames — bed + segment
// ---------------------------------------------------------------------------

export interface SequenceFramePerception extends ScenePerception {
  /** Which segment the global time `T` resolved to, and where in it. */
  segment: { index: number; key: string; localT: number; held?: true };
  /** True when a bed was composed under the segment. */
  bed: boolean;
}

export interface PerceiveSequenceOptions extends Omit<LuminanceGridOptions, 't'> {
  /** Holds released by the clicker so far — see `ResolveOptions.releasedBelow`. */
  releasedBelow?: number;
}

/** Prefix bed layers so they read apart from the segment's in a merged list. */
const bedKey = (key: string | undefined, layerIndex: number): string => `bed:${key ?? layerIndex}`;

/**
 * Perceive one frame of a sequence at global time `T`: resolve the segment,
 * then — when the sequence has a `bed` — compose the bed at `T` (its clock
 * never resets) under the segment's ink at `localT`, the segment's own
 * background dropped, exactly as the renderer stacks them. The luminance maps
 * add the two grids (clamped), so coverage, centroid and the profiles are of
 * the composite; dominance ranks bed and segment layers together by their raw
 * weights, bed layers keyed `bed:<key|index>`; text, motion and form list bed
 * layers first with the same prefix. Bed and segment are assumed to share
 * `units`/`referenceViewport`, as the renderer's shared canvas assumes. The
 * bed and segment seeds come from `segmentRenderSeed`/`bedRenderSeed`
 * (`./sequence`) — the same derivation `SequenceInstance` uses, chain roots
 * and zero-seed normalization included — so the composed frame matches what
 * the renderer actually draws at `T`, not just what the raw specs would show.
 * Without a bed this is `perceiveScene(segment, localT)` plus the `segment`
 * field. Intended as the payload behind a sequence-aware previewScene.
 *
 * Two known approximations, both accepted for a coarse, cheap, renderer-free
 * tool rather than fixed here:
 * - **The transition WINDOW isn't composed.** During a live `fade` or `morph`
 *   (i.e. `localT < transition.dur`) the renderer also paints the outgoing
 *   (or interpolating) segment, but this only ever perceives the segment
 *   `resolveSegment` resolves to — call it at a `T` outside the transition's
 *   `dur` for an accurate read. (Outside that window, a morph-chained
 *   segment's entities and seed ARE correct — `segmentRenderSeed` already
 *   resolves the chain root.) Composing the live window properly needs the
 *   same capability-tier gate `SequenceInstance` uses to decide whether
 *   `fade` even plays; this analytical path has no such context.
 * - **Ink composites onto the bed by addition, not by blend mode.** This
 *   matches a plain `source-over`, opaque-ink segment (the common case), but
 *   a segment layer with `blend: 'multiply'`/`'screen'`/etc. or partial alpha
 *   composites directionally differently on the real canvas than adding
 *   luminance values ever can (`multiply` darkens; addition only brightens).
 *   The per-cell grids don't retain per-layer blend/alpha to composite
 *   correctly at this resolution.
 */
export function perceiveSequenceFrame(seq: IdleSequence, T: number, opts: PerceiveSequenceOptions = {}): SequenceFramePerception {
  const { releasedBelow, ...gridOpts } = opts;
  const r = resolveSegment(seq, T, { releasedBelow });
  const seg = seq.segments[r.index]!;
  const segment: SequenceFramePerception['segment'] = { index: r.index, key: seg.key, localT: r.localT, ...(r.held ? { held: true } : {}) };
  const segOpts: LuminanceGridOptions = { ...gridOpts, t: r.localT, seed: gridOpts.seed ?? segmentRenderSeed(seq, r.index) };
  if (!seq.bed) return { ...perceiveScene(seg.scene, segOpts), segment, bed: false };

  const bedOpts: LuminanceGridOptions = { ...gridOpts, t: T, seed: gridOpts.seed ?? bedRenderSeed(seq) };
  const viewport = gridOpts.viewport ?? { width: 1920, height: 1080 };
  // The segment's ink alone: a black ground contributes nothing to the sum,
  // and no ghosting — a transparent child ignores it, as the renderer does.
  const ink: SaverSpec = { ...seg.scene, background: { type: 'solid', color: '#000000' } };
  delete ink.ghosting;
  // For contrast, ink is judged against what is actually behind it: the bed.
  const inkOverBed: SaverSpec = { ...ink, background: seq.bed.background ?? { type: 'solid', color: '#05050a' } };

  const bedGrid = luminanceGrid(seq.bed, bedOpts);
  const inkGrid = luminanceGrid(ink, segOpts);
  const cells = bedGrid.cells.map((v, i) => Math.min(1, v + inkGrid.cells[i]!));
  const grid = finishGrid(bedGrid.cols, bedGrid.rows, cells, bedGrid.background, bedGrid.backgroundCells);

  const bedLayers = seq.bed.layers.length;
  const dominance = rankDominance([
    ...rawDominance(seq.bed, bedOpts).map((d) => ({ ...d, key: bedKey(d.key, d.layerIndex) })),
    ...rawDominance(inkOverBed, segOpts).map((d) => ({ ...d, layerIndex: d.layerIndex + bedLayers })),
  ]);
  const shift = <X extends { layerIndex: number }>(x: X): X => ({ ...x, layerIndex: x.layerIndex + bedLayers });
  const prefix = <X extends { layerIndex: number; key: string | undefined }>(x: X): X => ({ ...x, key: bedKey(x.key, x.layerIndex) });

  return {
    t: r.localT,
    braille: renderBrailleMap(grid),
    density: renderDensityMap(grid),
    coverage: grid.coverage,
    meanLuminance: grid.meanLuminance,
    centroid: grid.centroid,
    rowProfile: grid.rowProfile,
    colProfile: grid.colProfile,
    dominance,
    motion: [...motionStats(seq.bed, bedOpts).map(prefix), ...motionStats(ink, segOpts).map(shift)],
    form: [...layerCohesion(seq.bed, bedOpts).map(prefix), ...layerCohesion(ink, segOpts).map(shift)],
    text: [...textSprites(seq.bed, bedOpts).map(prefix), ...textSprites(ink, segOpts).map(shift)],
    // The segment's sprite mass over the bed's plate — what the screen shows
    // in front of the bed. The bed's own sprites are a slow constant beneath.
    colour: sceneColour(inkOverBed, segOpts),
    advisories: [
      ...adviseSpec(seq.bed, viewport, { t: T, seed: bedOpts.seed }).map((w) => ({ ...w, path: `bed.${w.path}` })),
      // inkOverBed's layers are the segment's (seed: segOpts.seed) but its
      // background is the bed's (seq.bed.background) — a field there must be
      // sampled with the bed's own seed, or a `role: 'read'` legibility
      // advisory checks terrain that isn't what's actually behind the ink.
      // `?? 42`: inkOverBed.seed is the SEGMENT's raw seed field (it's `ink`
      // spread first), so adviseSpec's own `backgroundSeed ?? seed` fallback
      // would substitute the segment's seed, not the bed's, if bedOpts.seed
      // were left undefined — 42 is the same default `luminanceGrid` (and
      // every other field seed fallback) converges on.
      ...adviseSpec(inkOverBed, viewport, { t: r.localT, seed: segOpts.seed, backgroundSeed: bedOpts.seed ?? 42 }),
    ],
    segment,
    bed: true,
  };
}
