import { describe, expect, it } from 'vitest';
import { MAX_PATH_POINTS, MAX_SCENE_PATH_POINTS, flattenPath, gradientSpace, pathFrame, pathPaintSig, pathParts, pathPointCount, pathStrokeQuads, polygonArea, polygonPoints } from './shapes';
import { spriteLuma } from './luma';
import { luminanceGrid } from './perceive';
import { lerpPathD, lerpSpec, steerablePaths } from './steer';
import { validateSpecPaths } from './validate';
import type { SaverSpec } from './types';
import { Ajv } from 'ajv';
import jsonSchema from '../saver-spec.schema.json';
import { validateSpec } from './validate';

const spec = (path: string) => ({
  schemaVersion: 1, id: 'p', label: 'p', background: { type: 'solid', color: '#000000' },
  layers: [{ count: 1, sprite: { kind: 'polygon', radius: [0.3, 0.3], color: '#ffffff', path } as Record<string, unknown>, motion: { type: 'static' } }],
});
/** Nonzero winding of the flattened ring at (x, y): what the canvas fills. */
const winding = (d: string, x: number, y: number, rule: 'auto' | 'nonzero' | 'evenodd' = 'auto') => {
  const r = flattenPath(d, rule).points;
  let w = 0;
  for (let i = 0; i < r.length; i++) {
    const [ax, ay] = r[i]!, [bx, by] = r[(i + 1) % r.length]!;
    if (ay <= y && by > y && (bx - ax) * (y - ay) - (x - ax) * (by - ay) > 0) w++;
    else if (ay > y && by <= y && (bx - ax) * (y - ay) - (x - ax) * (by - ay) < 0) w--;
  }
  return w;
};
const area = (d: string) => polygonArea(flattenPath(d).points.map(([x, y]) => ({ x, y })));

describe('polygon.path', () => {
  it('flattens an arc circle to a true disc area', () => {
    expect(flattenPath('M -1 0 A 1 1 0 1 1 1 0 A 1 1 0 1 1 -1 0 Z').error).toBeUndefined();
    const a = area('M -1 0 A 1 1 0 1 1 1 0 A 1 1 0 1 1 -1 0 Z');
    expect(a).toBeGreaterThan(Math.PI * 0.995);
    expect(a).toBeLessThan(Math.PI);
  });
  it('winds an inner subpath as a hole, whichever way it was drawn', () => {
    expect(area('M -1 -1 H 1 V 1 H -1 Z M -0.5 -0.5 H 0.5 V 0.5 H -0.5 Z')).toBeCloseTo(3, 6);
    expect(area('M -1 -1 H 1 V 1 H -1 Z M -0.5 -0.5 V 0.5 H 0.5 V -0.5 Z')).toBeCloseTo(3, 6);
  });
  it('fills an island inside a hole (even nesting depth)', () => {
    const eye = 'M -1 -1 H 1 V 1 H -1 Z M -0.5 -0.5 H 0.5 V 0.5 H -0.5 Z M -0.2 -0.2 H 0.2 V 0.2 H -0.2 Z';
    expect(area(eye)).toBeCloseTo(4 - 1 + 0.16, 6);
  });
  it('merges partly overlapping pieces instead of cutting them (a vein across a vein)', () => {
    // The second square starts INSIDE the first; it must still be solid.
    const d = 'M -1 -1 L 0.4 -1 L 0.4 0.4 L -1 0.4 Z M 0 0 L 1 0 L 1 1 L 0 1 Z';
    for (const [x, y] of [[-0.5, -0.5], [0.2, 0.2], [0.7, 0.7]] as const) expect(winding(d, x, y)).not.toBe(0);
    expect(winding(d, 0.7, -0.5)).toBe(0);
  });
  it('opens a window cut through two overlapping walls (winding −2)', () => {
    const d = 'M -1 -1 L 0.5 -1 L 0.5 1 L -1 1 Z M -0.5 -0.8 L 1 -0.8 L 1 0.8 L -0.5 0.8 Z M -0.1 -0.1 L 0.1 -0.1 L 0.1 0.1 L -0.1 0.1 Z';
    expect(winding(d, 0, 0)).toBe(0);
    expect(winding(d, 0.3, 0.5)).not.toBe(0);
    expect(winding(d, -0.8, 0.9)).not.toBe(0);
  });
  it('opens a window straddling the seam where two walls overlap', () => {
    // Base 0..1 tall, top block overlaps its upper band; the window sits inside the
    // TOP only, but its lower half is also covered by the base.
    const base = 'M -1 0 L 1 0 L 1 1 L -1 1 Z';
    const top = 'M -0.5 -1 L 0.5 -1 L 0.5 0.3 L -0.5 0.3 Z';
    const win = 'M -0.1 -0.1 L 0.1 -0.1 L 0.1 0.2 L -0.1 0.2 Z';
    const d = `${base} ${top} ${win}`;
    expect(winding(d, 0, -0.05)).toBe(0); // top-only part of the window
    expect(winding(d, 0, 0.1)).toBe(0); // overlap part of the window
    expect(winding(d, 0.3, 0.1)).not.toBe(0); // wall beside it
  });
  it('cuts a stroke crossing nested holes exactly once (rings within rings)', () => {
    // Outer disc, hole, island ring, inner hole; a bar crosses all of them.
    // The bar runs past the disc on both ends, so it CROSSES everything (not nested in it).
    const c = (r: number) => `M ${-r} 0 A ${r} ${r} 0 1 1 ${r} 0 A ${r} ${r} 0 1 1 ${-r} 0 Z`;
    const d = `${c(0.85)} ${c(0.7)} ${c(0.45)} ${c(0.35)} M -0.05 -1 L 0.05 -1 L 0.05 1 L -0.05 1 Z`;
    expect(winding(d, 0, 0)).toBe(0); // bar inside the inner hole: cut
    expect(winding(d, 0, -0.6)).toBe(0); // bar inside the outer hole: cut
    expect(winding(d, 0, -0.4)).not.toBe(0); // island ring
    expect(winding(d, 0, -0.78)).not.toBe(0); // outer band
    expect(winding(d, 0, -0.95)).not.toBe(0); // bar outside the disc
  });
  it("fillRule 'nonzero' honours the winding as drawn: a same-way inner shape stays filled", () => {
    const d = 'M -1 -1 L 1 -1 L 1 1 L -1 1 Z M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.5 L -0.5 0.5 Z';
    expect(winding(d, 0, 0, 'auto')).toBe(0);
    expect(winding(d, 0, 0, 'nonzero')).not.toBe(0);
  });
  it("fillRule 'evenodd' is SVG's: overlaps and nested shapes alternate", () => {
    const d = 'M -1 -1 L 1 -1 L 1 1 L -1 1 Z M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.5 L -0.5 0.5 Z';
    expect(Math.abs(winding(d, 0, 0, 'evenodd')) % 2).toBe(0);
    expect(Math.abs(winding(d, 0.8, 0.8, 'evenodd')) % 2).toBe(1);
    const sp = spec(d);
    (sp.layers[0]!.sprite as Record<string, unknown>).fillRule = 'evenodd';
    expect(validateSpec(sp).valid).toBe(true);
    (sp.layers[0]!.sprite as Record<string, unknown>).fillRule = 'odd';
    expect(validateSpec(sp).valid).toBe(false);
  });
  it('finds holes whatever order the subpaths come in', () => {
    const holeFirst = 'M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.5 L -0.5 0.5 Z M -1 -1 L 1 -1 L 1 1 L -1 1 Z';
    expect(winding(holeFirst, 0, 0)).toBe(0);
    expect(winding(holeFirst, 0.8, 0.8)).not.toBe(0);
  });
  it('keeps a separate subpath as its own piece', () => {
    expect(area('M -1 -1 H -0.5 V -0.5 H -1 Z M 0.5 0.5 H 1 V 1 H 0.5 Z')).toBeCloseTo(0.5, 6);
  });
  it('reads numbers in exponent form (a computed 0 is often 3.67e-17)', () => {
    const f = flattenPath('M -0.6 3.6739403974420595e-17 A 0.3 0.3 0 1 1 0 3.6739403974420595e-17 A 0.3 0.3 0 1 1 -0.6 3.6739403974420595e-17 Z');
    expect(f.error).toBeUndefined();
    expect(f.points.length).toBeGreaterThan(20);
    expect(lerpPathD('M 0 1e-17 L 1 1', 'M 0 2e-17 L 2 2', 0.5)).toBe('M 0 0 L 1.5 1.5');
  });
  it('handles relative, smooth and implicit commands', () => {
    const f = flattenPath('m0-.8c.4 0 .8.4.8.8s-.4.8-.8.8-.8-.4-.8-.8.4-.8.8-.8z');
    expect(f.error).toBeUndefined();
    expect(f.points.length).toBeGreaterThan(16);
  });
  it('scales through polygonPoints like points do', () => {
    const pts = polygonPoints({ kind: 'polygon', radius: [1, 1], color: '#fff', path: 'M0 -1 L1 1 L-1 1 Z' }, 10);
    expect(pts).toEqual([{ x: 0, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }]);
  });
  it('validates: accepts a curve, rejects garbage, out-of-box curves and path + points', () => {
    expect(validateSpec(spec('M -0.5 0 C -0.5 -0.9 0.5 -0.9 0.5 0 Z')).valid).toBe(true);
    expect(validateSpec(spec('hello')).valid).toBe(false);
    expect(validateSpec(spec('M -0.9 0 C -0.9 -1.6 0.9 -1.6 0.9 0 Z')).valid).toBe(false);
    const both = spec('M0 -1 L1 1 L-1 1 Z');
    both.layers[0]!.sprite.points = [[0, 0], [1, 0], [0, 1]];
    expect(validateSpec(both).valid).toBe(false);
  });
  it('budgets path points per path and across the scene (points × count)', () => {
    expect(MAX_PATH_POINTS).toBeGreaterThanOrEqual(2048);
    const ring = (n: number) => `M 0.9 0 ${Array.from({ length: n - 1 }, (_, k) => { const a = ((k + 1) / n) * Math.PI * 2 * 7; return `L ${(0.9 * Math.cos(a / 7) * (k % 2 ? 0.5 : 1)).toFixed(4)} ${(0.9 * Math.sin(a / 7) * (k % 2 ? 0.5 : 1)).toFixed(4)}`; }).join(' ')} Z`;
    const star = ring(400); // a 400-point zigzag star: no point is redundant
    expect(flattenPath(star).points.length).toBe(400);
    const many = spec(star);
    many.layers[0]!.count = Math.ceil(MAX_SCENE_PATH_POINTS / 400) + 1;
    (many.layers[0] as Record<string, unknown>).motion = { type: 'drift', speed: [0.01, 0.02] };
    const res = validateSpec(many);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => /scene budget/.test(e.message))).toBe(true);
    many.layers[0]!.count = 10;
    expect(validateSpec(many).valid).toBe(true);
  });
  it('says the scene path total is a lower bound when counting stopped early (X1192)', () => {
    const ring = (n: number) => `M 0.9 0 ${Array.from({ length: n - 1 }, (_, k) => { const a = ((k + 1) / n) * Math.PI * 2; return `L ${(0.9 * Math.cos(a) * (k % 2 ? 0.5 : 1)).toFixed(4)} ${(0.9 * Math.sin(a) * (k % 2 ? 0.5 : 1)).toFixed(4)}`; }).join(' ')} Z`;
    const over = spec(ring(400));
    over.layers[0]!.count = Math.ceil(MAX_SCENE_PATH_POINTS / 400) + 1;
    const quad = spec('M -0.5 -0.5 L 0.5 -0.5 L 0.6 0.4 L -0.4 0.5 Z').layers[0]!;
    const msg = (s: { layers: unknown[] }) => validateSpec(s).errors.find((e) => /scene budget/.test(e.message))?.message ?? '';
    // Over-budget layer last: everything was counted, so the total is exact.
    const last = { ...over, layers: [quad, over.layers[0]!] };
    expect(validateSpec(last).valid).toBe(false);
    expect(msg(last)).toMatch(/path outlines total \d+ points/);
    // Over-budget layer first: the quad after it was never counted, so say so. Accept/refuse is unchanged.
    const first = { ...over, layers: [over.layers[0]!, quad] };
    expect(validateSpec(first).valid).toBe(false);
    expect(msg(first)).toMatch(/total at least \d+ points \(counting stopped at layers\[0\]/);
    // Only non-path layers after it: nothing countable was skipped, so the total is exact again.
    const circle = { count: 3, sprite: { kind: 'circle', radius: [0.01, 0.02], color: '#fff' }, motion: { type: 'drift', speed: [0.01, 0.02] } };
    const thenCircle = { ...over, layers: [over.layers[0]!, circle] };
    expect(validateSpec(thenCircle).valid).toBe(false);
    expect(msg(thenCircle)).toMatch(/path outlines total \d+ points/);
    // A stroked points polygon after it is countable, so the total is a lower bound — judged without walking its points.
    const pointsPoly = { count: 1, sprite: { kind: 'polygon', radius: [0.1, 0.1], color: '#fff', points: [[0, -1], [1, 1], [-1, 1]], stroke: { color: '#fff', width: 0.02 } }, motion: { type: 'drift', speed: [0.01, 0.02] } };
    const thenPoints = { ...over, layers: [over.layers[0]!, pointsPoly] };
    expect(msg(thenPoints)).toMatch(/total at least \d+ points \(counting stopped at layers\[0\]/);
  });

  it('keeps every subpath as a line for strokes: open unless closed with Z', () => {
    const f = flattenPath('M -0.5 0 L 0.5 0 M -0.5 0.5 L 0 0.8 L 0.5 0.5 Z');
    expect(f.lines.map((l) => [l.points.length, l.closed])).toEqual([[2, false], [3, true]]);
  });
  // F179: Douglas-Peucker measured a point against the chord's infinite line, so a point past the chord's end
  // that comes back along the same line counted as on it, and the stroke was drawn cut short.
  it('keeps the tip of a stroke that doubles back on itself (F179)', () => {
    const line = (d: string) => flattenPath(d).lines[0]!.points;
    expect(line('M -1 0 L 1 0 L 0 0')).toEqual([[-1, 0], [1, 0], [0, 0]]);
    // Behind the start as well as past the end, and more than one turn on the same line.
    expect(line('M 0 0 L -1 0 L 0.5 0')).toEqual([[0, 0], [-1, 0], [0.5, 0]]);
    expect(line('M 0 0 L 0.8 0 L -0.8 0 L 0.6 0 L 0.2 0')).toEqual([[0, 0], [0.8, 0], [-0.8, 0], [0.6, 0], [0.2, 0]]);
    // Only the turns are kept: the points sampled along each leg still go.
    expect(line('M -1 0 L -0.5 0 L 0 0 L 0.5 0 L 1 0 L 0.7 0 L 0.4 0 L 0 0')).toEqual([[-1, 0], [1, 0], [0, 0]]);
  });
  it('keeps the tip on a closed stroke, and leaves the fill outline as it was (F179)', () => {
    const f = flattenPath('M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.5 L -0.5 0.5 L -0.5 -0.9 Z');
    expect(f.lines).toEqual([{ closed: true, points: [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5], [-0.5, -0.9]] }]);
    expect(f.points).toEqual([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]); // a spur has no area to fill
    // A `points` polygon with a stroke is the same closed path.
    const s = { kind: 'polygon' as const, radius: [1, 1] as [number, number], points: [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5], [-0.5, -0.9]] as Array<[number, number]>, fill: false, stroke: { color: '#fff', width: 0.02 } };
    expect(pathParts(s)[0]!.flat.lines[0]!.points).toHaveLength(5);
  });
  it('simplifies a stroke that ends where it began (a zero-length chord)', () => {
    const line = (d: string) => flattenPath(d).lines[0]!.points;
    expect(line('M 0 0 L 0.5 0 L 1 0 L 0.5 0 L 0 0')).toEqual([[0, 0], [1, 0], [0, 0]]);
    expect(line('M 0.2 0.2 L 0.2 0.2 L 0.2 0.2')).toEqual([[0.2, 0.2], [0.2, 0.2]]);
  });
  it('still drops near-collinear stroke points, and a wobble within the tolerance', () => {
    const wavy = (n: number, amp: number) => `M -1 0 ${Array.from({ length: n }, (_, k) => `L ${(-1 + (2 * (k + 1)) / n).toFixed(5)} ${(k + 1 < n ? amp * (k % 2 ? 1 : -1) : 0).toFixed(5)}`).join(' ')}`;
    expect(flattenPath(wavy(40, 0.0004)).lines[0]!.points).toEqual([[-1, 0], [1, 0]]);
    expect(flattenPath(wavy(40, 0.01)).lines[0]!.points.length).toBeGreaterThan(20);
    expect(flattenPath('M -1 0 L 0.5003 0 L 0.5 0').lines[0]!.points).toEqual([[-1, 0], [0.5, 0]]); // an overshoot inside the tolerance
    expect(flattenPath('M -0.5 -0.5 L 0 -0.5 L 0.5 -0.5 L 0.5 0 L 0.5 0.5 L -0.5 0.5 Z').lines[0]!.points).toHaveLength(4);
  });
  it('validates gradient, stroke and fill: false', () => {
    const sp = (extra: Record<string, unknown>, d = 'M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.5 L -0.5 0.5 Z') => {
      const x = spec(d);
      Object.assign(x.layers[0]!.sprite, extra);
      return validateSpec(x);
    };
    const stops = [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff', opacity: 0.5 }];
    expect(sp({ gradient: { type: 'linear', from: [0, -1], to: [0, 1], stops } }).valid).toBe(true);
    expect(sp({ gradient: { type: 'radial', center: [0, 0], radius: 1, focus: [0.2, -0.2], stops } }).valid).toBe(true);
    expect(sp({ gradient: { type: 'conic', stops } }).valid).toBe(false);
    expect(sp({ gradient: { type: 'linear', from: [0, -1], to: [0, 1], stops: [stops[1], stops[0]] } }).valid).toBe(false); // decreasing at
    expect(sp({ stroke: { color: '#ffffff', width: 0.02, join: 'round' } }).valid).toBe(true);
    expect(sp({ stroke: { color: '#ffffff', width: 0 } }).valid).toBe(false);
    expect(sp({ fill: false }).valid).toBe(false); // nothing to draw
    // Line art: an OPEN two-point path is fine without a fill.
    expect(sp({ fill: false, stroke: { color: '#ffffff', width: 0.01 } }, 'M -0.8 0 L 0.8 0').valid).toBe(true);
    expect(sp({}, 'M -0.8 0 L 0.8 0').valid).toBe(false); // filled needs an area
    const noPath = spec('M0 -1 L1 1 L-1 1 Z');
    const s0 = noPath.layers[0]!.sprite as Record<string, unknown>;
    delete s0.path; s0.sides = 5; s0.stroke = { color: '#fff', width: 0.02 };
    expect(validateSpec(noPath).valid).toBe(false);
  });
  it('strokes: one quad per segment, counted in the point budget', () => {
    const s = { kind: 'polygon' as const, radius: [1, 1] as [number, number], color: '#fff', path: 'M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.5 Z', stroke: { color: '#000', width: 0.1 } };
    expect(pathStrokeQuads(s, 10)).toHaveLength(3);
    expect(pathPointCount(s)).toBe(6);
    expect(pathPointCount({ ...s, fill: false })).toBe(3);
  });
  it('perception reads a gradient as its mean stop, a stroke-only path as its stroke', () => {
    const layer = (sprite: Record<string, unknown>) => ({ count: 1, sprite: { kind: 'polygon', radius: [0.3, 0.3], color: '#000000', path: 'M0 -1 L1 1 L-1 1 Z', ...sprite }, motion: { type: 'static' } });
    const e = { colorIndex: 0 } as never;
    const black2white = layer({ gradient: { type: 'linear', from: [0, -1], to: [0, 1], stops: [{ at: 0, color: '#000000' }, { at: 1, color: '#ffffff' }] } });
    expect(spriteLuma(black2white as never, e)).toBeCloseTo(0.5, 2);
    expect(spriteLuma(layer({ fill: false, stroke: { color: '#ffffff', width: 0.05 } }) as never, e)).toBeCloseTo(1, 2);
  });

  describe('parts (multi-colour drawings)', () => {
    const sq = (x: number, y: number, h: number) => `M ${x - h} ${y - h} L ${x + h} ${y - h} L ${x + h} ${y + h} L ${x - h} ${y + h} Z`;
    const withParts = (parts: unknown[], extra: Record<string, unknown> = {}) => {
      const x = spec('M0 -1 L1 1 L-1 1 Z');
      const sp = x.layers[0]!.sprite as Record<string, unknown>;
      delete sp.path;
      Object.assign(sp, { parts }, extra);
      return x;
    };
    it('resolves parts in order, each with its own colour (null = the entity colour) and box', () => {
      const parts = pathParts({ kind: 'polygon', radius: [1, 1], color: '#fff', parts: [{ path: sq(-0.5, 0, 0.2) }, { path: sq(0.5, 0.5, 0.1), color: '#ff0000', opacity: 0.5 }] });
      expect(parts.map((p) => p.color)).toEqual([null, '#ff0000']);
      expect(parts[1]!.opacity).toBe(0.5);
      expect(parts[1]!.box).toEqual({ cx: 0.5, cy: 0.5, hw: expect.closeTo(0.1, 6), hh: expect.closeTo(0.1, 6) });
    });
    it("maps a units: 'part' gradient into the part's own box", () => {
      const [p] = pathParts({ kind: 'polygon', radius: [1, 1], color: '#fff', parts: [{ path: sq(0.5, 0.5, 0.1), gradient: { type: 'radial', center: [0, 0], radius: 1, units: 'part', stops: [{ at: 0, color: '#fff' }, { at: 1, color: '#000' }] } }] });
      expect(gradientSpace(p!, 0.5, 0.5)).toEqual([0, 0]);
      expect(gradientSpace(p!, 0.6, 0.4)[0]).toBeCloseTo(1, 6);
    });
    it('validates parts and keeps paint off the sprite', () => {
      const stops = [{ at: 0, color: '#ffffff' }, { at: 1, color: '#000000' }];
      expect(validateSpec(withParts([{ path: sq(0, 0, 0.5), color: '#ff0000' }, { path: 'M -0.5 0 L 0.5 0', fill: false, stroke: { color: '#000000', width: 0.01 } }])).valid).toBe(true);
      expect(validateSpec(withParts([{ path: sq(0, 0, 0.5), gradient: { type: 'linear', from: [-1, 0], to: [1, 0], units: 'part', stops } }])).valid).toBe(true);
      expect(validateSpec(withParts([{ path: sq(0, 0, 0.5), gradient: { type: 'linear', from: [-1, 0], to: [1, 0], units: 'piece', stops } }])).valid).toBe(false);
      expect(validateSpec(withParts([])).valid).toBe(false);
      expect(validateSpec(withParts([{ color: '#ff0000' }])).valid).toBe(false); // no path
      expect(validateSpec(withParts([{ path: sq(0, 0, 0.5) }], { path: sq(0, 0, 0.5) })).valid).toBe(false); // path on sprite too
      expect(validateSpec(withParts([{ path: sq(0, 0, 0.5) }], { stroke: { color: '#000000', width: 0.01 } })).valid).toBe(false); // paint belongs on parts
      expect(validateSpec(withParts([{ path: sq(0, 0, 0.5), opacity: 2 }])).valid).toBe(false);
    });
    it('budgets every part', () => {
      const s = { kind: 'polygon' as const, radius: [1, 1] as [number, number], color: '#fff', parts: [{ path: sq(0, 0, 0.5) }, { path: sq(0, 0, 0.2), stroke: { color: '#000', width: 0.01 } }] };
      expect(pathPointCount(s)).toBe(4 + 4 + 4);
      expect(pathStrokeQuads(s, 1)).toHaveLength(4);
    });
    it('perception weighs part colours by area', () => {
      const layer = { count: 1, sprite: { kind: 'polygon', radius: [0.3, 0.3], color: '#000000', parts: [{ path: sq(-0.5, 0, 0.4), color: '#ffffff' }, { path: sq(0.5, 0, 0.2) }] }, motion: { type: 'static' } };
      // white area 0.64 vs black 0.16 -> 0.8
      expect(spriteLuma(layer as never, { colorIndex: 0 } as never)).toBeCloseTo(0.8, 2);
    });
  });

  describe('span and origin (screen-edge anchoring)', () => {
    const rectPath = 'M -1 -1 L 1 -1 L 1 1 L -1 1 Z';
    const band = (sprite: Record<string, unknown>, position: { x: number; y: number }) => ({
      schemaVersion: 1, id: 'a', label: 'a', background: { type: 'solid', color: '#000000' },
      layers: [{ count: 1, position, sprite: { kind: 'polygon', radius: [0.2, 0.2], color: '#ffffff', path: rectPath, ...sprite }, motion: { type: 'static' } }],
    });
    it('frames: box is uniform r; width/height/screen span the viewport; origin is the anchored point', () => {
      const s = { kind: 'polygon' as const, radius: [1, 1] as [number, number], color: '#fff', path: rectPath };
      expect(pathFrame(s, 50, 1920, 1080)).toEqual({ sx: 50, sy: 50, ox: 0, oy: 0, uniform: true });
      expect(pathFrame({ ...s, span: 'width', origin: [0, 1] }, 50, 1920, 1080)).toEqual({ sx: 960, sy: 50, ox: 0, oy: 1, uniform: false });
      expect(pathFrame({ ...s, span: 'screen' }, 50, 1920, 1080)).toMatchObject({ sx: 960, sy: 540 });
    });
    it('validates span and origin', () => {
      expect(validateSpec(band({ span: 'width', origin: [0, 1] }, { x: 0.5, y: 1 })).valid).toBe(true);
      expect(validateSpec(band({ span: 'wide' }, { x: 0.5, y: 0.5 })).valid).toBe(false);
      expect(validateSpec(band({ origin: [0, 2] }, { x: 0.5, y: 0.5 })).valid).toBe(false);
    });
    it("span 'screen' covers the whole frame on any aspect; 'width' + origin [0,1] sits on the bottom edge", () => {
      for (const [width, height] of [[1920, 1080], [1080, 1920]]) {
        const full = luminanceGrid(band({ span: 'screen' }, { x: 0.5, y: 0.5 }) as never, { viewport: { width, height } });
        expect(full.coverage).toBeGreaterThan(0.97);
        const g = luminanceGrid(band({ span: 'width', origin: [0, 1] }, { x: 0.5, y: 1 }) as never, { viewport: { width, height } });
        const row = (r: number) => g.cells.slice(r * g.cols, (r + 1) * g.cols);
        const last = row(g.rows - 1), top = row(0);
        expect(Math.min(...last)).toBeGreaterThan(0.9); // the bottom row is lit edge to edge
        expect(Math.max(...top)).toBeLessThan(0.05); // nothing at the top
      }
    });
  });

  describe('steering and morphs', () => {
    const drawing = () => ({
      schemaVersion: 1, id: 'p', label: 'p', background: { type: 'solid', color: '#000000' },
      layers: [{ count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'polygon', radius: [0.3, 0.3], color: '#ffffff', parts: [
        { path: 'M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.5 Z', color: '#ff0000', gradient: { type: 'linear', from: [0, -1], to: [0, 1], stops: [{ at: 0, color: '#000000' }, { at: 1, color: '#ffffff' }] } },
        { path: 'M 0 0 L 0.5 0 L 0 0.5 Z', stroke: { color: '#00ff00', width: 0.02 } },
      ] }, motion: { type: 'static' } }],
    }) as never;
    it('advertises and accepts per-part paint paths', () => {
      const paths = steerablePaths(drawing());
      for (const p of ['layers.0.sprite.parts.0.color', 'layers.0.sprite.parts.0.gradient.stops.1.color', 'layers.0.sprite.parts.1.stroke.width', 'layers.0.sprite.parts.0.path']) {
        expect(paths).toContain(p);
        expect(validateSpecPaths(drawing(), [p])).toBe(true);
      }
    });
    it('morphs two same-structure paths number by number, colours by channel', () => {
      const a = drawing() as unknown as { layers: Array<{ sprite: { parts: Array<{ path: string; color: string }> } }> };
      const b = JSON.parse(JSON.stringify(a));
      b.layers[0].sprite.parts[0].path = 'M -0.3 -0.7 L 0.7 -0.3 L 0.3 0.7 Z';
      b.layers[0].sprite.parts[0].color = '#0000ff';
      const mid = lerpSpec(a as never, b, 0.5) as unknown as typeof a;
      expect(mid.layers[0]!.sprite.parts[0]!.path).toBe('M -0.4 -0.6 L 0.6 -0.4 L 0.4 0.6 Z');
      expect(mid.layers[0]!.sprite.parts[0]!.color).toBe('#800080');
    });
    it('lerpPathD keeps arc flags valid and refuses different structures', () => {
      expect(lerpPathD('M -1 0 A 1 1 0 1 1 1 0 Z', 'M -0.5 0 A 0.5 0.5 0 0 1 0.5 0 Z', 0.4)).toBe('M -0.8 0 A 0.8 0.8 0 1 1 0.8 0 Z');
      expect(lerpPathD('M 0 0 L 1 1', 'M 0 0 Q 1 1 2 2', 0.5)).toBeNull();
    });
    it('gives two sprite objects that draw the same thing one cache signature', () => {
      const a = (drawing() as unknown as { layers: Array<{ sprite: never }> }).layers[0]!.sprite;
      const b = JSON.parse(JSON.stringify(a));
      expect(pathPaintSig(a)).toBe(pathPaintSig(b));
      const c = JSON.parse(JSON.stringify(a));
      c.parts[0].color = '#00ff00';
      expect(pathPaintSig(a)).not.toBe(pathPaintSig(c));
    });
  });

  it('the published JSON Schema accepts path drawings and rejects what the validator rejects', () => {
    const check = new Ajv({ allErrors: true, strict: false }).compile(jsonSchema);
    const good = {
      schemaVersion: 1, id: 'j', label: 'j', background: { type: 'solid', color: '#000000' },
      layers: [
        { count: 1, position: { x: 0.5, y: 1 }, sprite: { kind: 'polygon', radius: [0.3, 0.3], color: '#335533', span: 'width', origin: [0, 1], parts: [
          { path: 'M -1 1 L -1 0 L 1 0 L 1 1 Z', gradient: { type: 'linear', from: [0, 0], to: [0, 1], units: 'part', stops: [{ at: 0, color: '#88aa66' }, { at: 1, color: '#224422', opacity: 0.8 }] } },
          { path: 'M -0.5 0.2 L 0.5 0.2', fill: false, stroke: { color: '#112211', width: 0.01, cap: 'round' } },
        ] }, motion: { type: 'static' } },
        { count: 1, sprite: { kind: 'polygon', radius: [0.1, 0.1], color: '#ffffff', path: 'M -1 0 A 1 1 0 1 1 1 0 A 1 1 0 1 1 -1 0 Z', fillRule: 'evenodd', gradient: { type: 'radial', center: [0, 0], radius: 1, focus: [-0.3, -0.3], stops: [{ at: 0, color: '#ffffff' }, { at: 1, color: '#888888' }] } }, motion: { type: 'static' } },
      ],
    };
    expect(validateSpec(good).valid).toBe(true);
    expect(check(good)).toBe(true);
    const bad = JSON.parse(JSON.stringify(good));
    bad.layers[1].sprite.points = [[0, 0], [1, 0], [0, 1]]; // path and points together
    expect(validateSpec(bad).valid).toBe(false);
    expect(check(bad)).toBe(false);
  });
});

// A number after Z re-ran Z forever (Z takes no arguments and consumes no
// tokens), so flattenPath, validateSpec and compileSaver never returned.
describe('a number after Z', () => {
  it('is a parse error, not a hang', () => {
    // A regression hangs this test synchronously (no timer can fire), so the
    // assertion is that it returns at all; CI's job timeout is the backstop.
    expect(flattenPath('M0 0 L1 0 L1 1 Z 5 5').error).toMatch(/after Z/);
    expect(flattenPath('m0 0 l1 0 l0 1 z 0.1 0.1').error).toMatch(/after Z/);
    expect(flattenPath('M0 0 L1 0 L1 1 Z M2 2 L3 2 L3 3 Z').error).toBeUndefined();
  });
});

// Audit 2026-11-18 #6: a non-finite or enormous number in a path made shapes.ts
// clamp or silently drop a curve, so the path passed, while the iPhone and
// Apple TV flatteners converted the same segment count to an Int and crashed
// on every screen that loaded the scene. The validator refuses the numbers,
// which protects the builds already installed.
describe('path numbers', () => {
  const crashers = [
    'M0 0 A1e13 1e13 0 0 1 0.5 0 L0.5 0.5 Z', // radius past ~9e12: acos(1) = 0, count +Infinity
    'M0 0 A1e400 1 0 0 1 0.5 0 L0.5 0.5 L0 0.5 Z', // Infinity: count NaN, the arc vanishes
    'M0 0 A1 1 1e400 0 1 0.5 0 L0.5 0.5 L0 0.5 Z', // rotation
    'M0 0 A1 1 0 0 1 1e400 0 L0.5 0.5 L0 0.5 Z', // endpoint
    'M0 0 C1e400 0 0 0 1e400 0 L0.5 0.5 L0 0.5 Z', // a curve's count, not only an arc's
    'M0 0 Q1e400 0 1e400 0 L0.5 0.5 L0 0.5 Z',
    'M0 0 a1 1 0 011e400 0 L0.5 0.5 L0 0.5 Z', // flags written without separators
  ];

  it('refuses a number past ±1e6 or not finite, where it once passed', () => {
    for (const d of crashers) {
      const r = validateSpec(spec(d));
      expect(r.valid, d).toBe(false);
      expect(r.errors.map((e) => e.message).join(' '), d).toMatch(/every number in a path must be finite and within ±1000000/);
    }
  });

  it('refuses one in a part, and in a path a timeline key sets', () => {
    const parts = spec('M0 0 L0.5 0 L0.5 0.5 Z');
    const sprite = parts.layers[0]!.sprite as Record<string, unknown>;
    delete sprite.path;
    sprite.parts = [{ path: 'M0 0 L0.5 0 L0.5 0.5 Z', color: '#ffffff' }, { path: crashers[0], color: '#ffffff' }];
    expect(validateSpec(parts).errors.map((e) => `${e.path} ${e.message}`).join(' ')).toMatch(/parts\[1\]\.path has the number 1e13/);
    // Same commands, so the key glides number by number into the radius.
    const flat = 'M0 0 A1 1 0 0 1 0.5 0 L0.5 0.5 L0 0.5 Z';
    const keyed = spec(flat) as ReturnType<typeof spec> & { timeline?: unknown };
    (keyed.layers[0] as Record<string, unknown>).key = 'mark';
    keyed.timeline = { keys: [{ t: 2000, path: 'mark.sprite.path', value: flat.replace('A1 1', 'A1e13 1e13'), dur: 500 }] };
    const r = validateSpec(keyed);
    expect(r.valid).toBe(false);
    expect(r.errors.map((e) => e.message).join(' ')).toMatch(/every number in a path must be finite/);
    keyed.timeline = { keys: [{ t: 2000, path: 'mark.sprite.path', value: flat.replace('A1 1', 'A2 2'), dur: 500 }] };
    expect(validateSpec(keyed).errors).toEqual([]);
  });

  it('refuses one a steer sets, keyed or not (the check idle-server re-runs on setParam / setTrack)', () => {
    const flat = 'M0 0 A1 1 0 0 1 0.5 0 L0.5 0.5 L0 0.5 Z';
    const steered = (d: string) => spec(d) as unknown as SaverSpec;
    for (const keyed of [false, true]) {
      expect(validateSpecPaths(steered(flat), ['layers.0.sprite.path'], keyed)).toBe(true);
      for (const d of crashers) expect(validateSpecPaths(steered(d), ['layers.0.sprite.path'], keyed), d).toBe(false);
    }
  });

  it('keeps every path that draws: big flat arcs, tiny exponents, control points off the box', () => {
    for (const d of [
      'M0 0 A1e6 1e6 0 0 1 0.5 0 L0.5 0.5 Z',
      'M -0.6 3.6739403974420595e-17 L 0 1e-17 L 0 0.5 Z',
      'M -0.5 0 C -0.5 -0.9 0.5 -0.9 0.5 0 Z',
      'M -0.9 0 C -0.9 -1.3 0.9 -1.3 0.9 0 Z', // control points past the box, curve inside
      'M -1 0 A 1 1 0 1 1 1 0 A 1 1 0 1 1 -1 0 Z',
    ]) {
      expect(validateSpec(spec(d)).errors, d).toEqual([]);
    }
  });
});
