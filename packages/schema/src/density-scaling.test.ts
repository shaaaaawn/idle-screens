import { describe, expect, it } from 'vitest';
import { createRng } from '@idle-screens/core';
import { buildEntities, entityScales, isCountScaled } from './simulate';
import { validateSpec } from './validate';
import { luminanceGrid } from './perceive';
import type { LayerSpec, SaverSpec } from './types';

// F169 (X1189): density scaling multiplies a layer's count by
// min(w, h) / referenceViewport. A positioned `count: 1` layer puts every copy
// on one point, so at 3840×2160 it drew two stacked entities — twice the
// additive glow previewed at 1080p — and shifted the seeded stream of every
// later layer.
const moon: LayerSpec = {
  key: 'moon', count: 1, position: { x: 0.5, y: 0.3 },
  sprite: { kind: 'circle', radius: [0.08, 0.08], color: '#fff4d8', soft: true },
  alpha: [0.6, 0.6], blend: 'lighter', motion: { type: 'static' },
};
const dust: LayerSpec = {
  key: 'dust', count: 30,
  sprite: { kind: 'circle', radius: [0.002, 0.006], color: '#c8d2ff' },
  alpha: [0.2, 0.9], pulse: { amp: 0.2, period: 4000 }, motion: { type: 'drift', speed: [0.01, 0.03] },
};
const scene = (layers: LayerSpec[]): SaverSpec => ({
  schemaVersion: 1, id: 'f169', label: 'F169', background: { type: 'solid', color: '#05060c' }, layers,
});

function build(spec: SaverSpec, w: number, h: number) {
  const { scale, countScale } = entityScales(spec, w, h);
  const rng = createRng(spec.seed ?? 42);
  return { countScale, layers: spec.layers.map((l) => buildEntities(l, rng, w, h, scale, countScale)) };
}

describe('F169: a positioned count-1 layer is never density-scaled', () => {
  it('draws exactly one entity at 3840×2160, where countScale is 2', () => {
    const at4k = build(scene([moon]), 3840, 2160);
    expect(at4k.countScale).toBe(2);
    expect(at4k.layers[0]).toHaveLength(1);
    expect(build(scene([moon]), 1920, 1080).layers[0]).toHaveLength(1);
  });

  it('control: a count-1 layer with no position keeps today\'s scaling', () => {
    const scattered: LayerSpec = { ...moon, position: undefined };
    delete scattered.position;
    expect(isCountScaled(scattered)).toBe(true);
    expect(build(scene([scattered]), 3840, 2160).layers[0]).toHaveLength(2);
    expect(build(scene([scattered]), 1920, 1080).layers[0]).toHaveLength(1);
  });

  it('a following layer\'s seeded stream does not change with the viewport', () => {
    // Positions scale with the viewport, so compare the viewport-free draws.
    // The dust layer itself is density-scaled (30 → 60 at 4K); its first 30
    // entities must be the same draws at both sizes.
    const pick = (es: ReturnType<typeof buildEntities>) => es.slice(0, 30).map((e) => [e.phase, e.alpha, e.pulsePhase, e.spriteIndex]);
    const hd = build(scene([moon, dust]), 1920, 1080).layers[1]!;
    const uhd = build(scene([moon, dust]), 3840, 2160).layers[1]!;
    expect(uhd).toHaveLength(60);
    expect(pick(uhd)).toEqual(pick(hd));
  });

  it('perception sees the same single moon: its peak brightness holds from 1080p to 4K', () => {
    // A stacked second copy doubled the additive glow at its centre.
    const peak = (w: number, h: number): number => Math.max(...luminanceGrid(scene([moon]), { viewport: { width: w, height: h }, cols: 64, rows: 36 }).cells);
    expect(peak(3840, 2160)).toBeCloseTo(peak(1920, 1080), 2);
  });

  it('the layout-with-position warning no longer claims a layout changes the count', () => {
    const spec = scene([{ ...moon, layout: { type: 'grid' } }]);
    const r = validateSpec(spec);
    expect(r.valid).toBe(true);
    const w = r.warnings?.find((x) => x.code === 'layout-with-position');
    expect(w?.message).toContain('draws exactly one entity on every screen without a layout');
  });

  it('count > 1 on a grid with a position gets the position error, never advice to drop the grid', () => {
    const spec = scene([{ ...moon, count: 3, layout: { type: 'grid' } }]);
    const r = validateSpec(spec);
    expect(r.errors.map((e) => e.path)).toContain('layers[0].position');
    expect(r.warnings?.some((x) => x.code === 'layout-with-position')).toBe(false);
  });
});
