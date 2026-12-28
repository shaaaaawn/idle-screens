// @vitest-environment happy-dom
import { createRng, type SaverInstance } from '@idle-screens/core';
import { describe, expect, it } from 'vitest';
import { compileSaver, hasHotspots } from './compile';
import { luminanceGrid } from './perceive';
import { linkEdges, linkPoint } from './simulate';
import type { SaverSpec } from './types';
import { validateSpec } from './validate';

const wired = (links: object = {}): SaverSpec => ({
  schemaVersion: 1, id: 'wired', label: 'Wired',
  layers: [
    {
      key: 'from', count: 2, sprite: { kind: 'circle', radius: [0.02, 0.02], color: '#ff0000' },
      motion: { type: 'static' }, layout: { type: 'list', gap: 0.2 }, position: { x: 0.2, y: 0.3 },
      info: [{ title: 'a', tags: ['a'] }, { title: 'b', tags: ['b'] }],
      links: { mode: 'pairs', to: 'to', pairs: [[0, 0], [1, 0]], curve: 'x', color: '#ffffff', flow: { speed: 0.1, spacing: 0.1 }, ...links },
    },
    {
      key: 'to', count: 1, sprite: { kind: 'circle', radius: [0.02, 0.02], color: '#00ff00' },
      motion: { type: 'static' }, position: { x: 0.8, y: 0.5 }, layout: { type: 'list' },
      info: { title: 'end', tags: ['a', 'b'] },
    },
  ],
});

/** A context that records each stroke's alpha and dash offset. */
function mount(spec: SaverSpec) {
  const strokes: Array<{ alpha: number; offset: number; dashed: boolean }> = [];
  const fills: number[] = [];
  let dash: number[] = [];
  const ctx: Record<string, unknown> = { globalAlpha: 1, lineDashOffset: 0, canvas: {} };
  const noop = () => {};
  const gradient = () => ({ addColorStop: noop });
  const proxy = new Proxy(ctx, {
    get: (o, k: string) => {
      if (k in o) return o[k];
      if (k === 'stroke') return () => strokes.push({ alpha: o.globalAlpha as number, offset: o.lineDashOffset as number, dashed: dash.length > 0 });
      if (k === 'fill') return () => fills.push(o.globalAlpha as number);
      if (k === 'setLineDash') return (d: number[]) => { dash = d; };
      if (k.startsWith('create')) return gradient;
      return () => ({ width: 0 });
    },
    set: (o, k: string, v) => { o[k] = v; return true; },
  });
  const surface = document.createElement('canvas');
  surface.getContext = (() => proxy) as never;
  const instance = compileSaver(spec).mount({ host: document.body, surface, width: 1000, height: 1000, dpr: 1, seed: 1, rng: createRng(1), reducedMotion: true }) as SaverInstance;
  instance.setPaused(true);
  return { instance, strokes, fills, clear: () => { strokes.length = 0; fills.length = 0; } };
}

describe('links: pairs', () => {
  const a = [{ x: 0, y: 0 }, { x: 0, y: 10 }];
  const b = [{ x: 100, y: 50 }];

  it('draws exactly the listed edges, across to another layer, skipping indices past an end', () => {
    const edges = linkEdges({ mode: 'pairs', to: 'b', pairs: [[1, 0], [0, 5], [7, 0]] }, a, Infinity, true, 1000, 1000, b);
    expect(edges.map(({ i, j }) => [i, j])).toEqual([[1, 0]]);
  });

  it('gives no edges rather than wrong ones when the other layer cannot be placed', () => {
    expect(linkEdges({ mode: 'pairs', to: 'b', pairs: [[0, 0]] }, a, Infinity, false, 1000, 1000)).toEqual([]);
    expect(linkEdges({ mode: 'pairs', pairs: [[0, 1]] }, a, Infinity, false, 1000, 1000)).toHaveLength(1);
  });

  it('bends an S-curve that starts and ends on its marks', () => {
    const p = { x: 0, y: 0 }, q = { x: 100, y: 40 };
    expect(linkPoint('x', p, q, 0)).toEqual(p);
    expect(linkPoint('x', p, q, 1)).toEqual(q);
    expect(linkPoint('x', p, q, 0.5)).toEqual({ x: 50, y: 20 });
    expect(linkPoint('x', p, q, 0.1).y).toBeLessThan(linkPoint('line', p, q, 0.1).y);
  });

  it('validates what a wire needs', () => {
    expect(validateSpec(wired()).errors).toEqual([]);
    const bad = (links: object) => validateSpec(wired(links)).errors.map((e) => e.path);
    expect(bad({ pairs: [[0, -1]] })).toContain('layers[0].links.pairs');
    expect(bad({ to: 'nobody' })).toContain('layers[0].links.to');
    expect(bad({ flow: { speed: 0.5, spacing: 0.1 } })).toContain('layers[0].links.flow.speed');
  });

  it('sends dashes along each wire from scene time alone', () => {
    const { instance, strokes, clear } = mount(wired());
    clear();
    instance.renderFrame!(250, 1);
    const first = strokes.filter((s) => s.dashed);
    expect(first).toHaveLength(2);
    expect(first[0]!.offset).toBeCloseTo(-25);
    clear();
    instance.renderFrame!(1250, 1);
    instance.renderFrame!(250, 1);
    expect(strokes.filter((s) => s.dashed).at(-1)!.offset).toBeCloseTo(-25);
  });

  it('dims everything off the focused tag, and repaints a paused scene', () => {
    const { instance, strokes, fills, clear } = mount(wired({ alpha: 1 }));
    if (!hasHotspots(instance)) throw new Error('no hotspots');
    clear();
    instance.focus('a', { dim: 0.1 });
    expect(strokes.filter((s) => !s.dashed).map((s) => s.alpha)).toEqual([1, 0.1]);
    expect(fills).toEqual([1, 0.1, 1]);
    clear();
    instance.focus(null);
    expect(strokes.filter((s) => !s.dashed).map((s) => s.alpha)).toEqual([1, 1]);
  });

  it('reads `to` only in pairs mode, so other modes never index another layer', () => {
    const spec = wired({ mode: 'chain' });
    const { strokes, instance, clear } = mount(spec);
    clear();
    instance.renderFrame!(100, 1);
    // Two marks in this layer chain to each other; nothing runs to the other one.
    expect(strokes.filter((s) => !s.dashed)).toHaveLength(1);
  });

  it('stops the traffic to a mark that is not showing', () => {
    const spec = wired();
    spec.layers[1]!.opacity = 0;
    const { strokes, instance, clear } = mount(spec);
    clear();
    instance.renderFrame!(100, 1);
    expect(strokes).toHaveLength(4);
    expect(strokes.every((s) => s.alpha === 0)).toBe(true);
  });

  it('counts the dashes as light, where the flash check looks', () => {
    const bright = (flow?: object) => {
      const grid = luminanceGrid(wired({ color: '#101010', width: 0.001, flow }), { t: 100, viewport: { width: 320, height: 320 } });
      return grid.cells.reduce((n, v) => n + v, 0);
    };
    expect(bright({ speed: 0.1, spacing: 0.1, length: 0.1, width: 0.02, color: '#ffffff' })).toBeGreaterThan(bright() * 1.05);
    expect(validateSpec(wired({ flow: { speed: 0, spacing: 0.1, width: 0.5 } })).errors.map((e) => e.path)).toContain('layers[0].links.flow.width');
  });

  it('refuses wires it could not draw honestly', () => {
    const errorsFor = (change: (links: Record<string, unknown>, layer: Record<string, unknown>) => void) => {
      const spec = structuredClone(wired()) as unknown as { layers: Array<Record<string, unknown>> };
      const layer = spec.layers.find((l) => (l.links as { to?: string } | undefined)?.to !== undefined)!;
      change(layer.links as Record<string, unknown>, layer);
      return validateSpec(spec).errors.map((e) => e.path);
    };
    const path = (field: string) => expect.arrayContaining([expect.stringContaining(field)]);
    expect(errorsFor((links, layer) => { links.to = layer.key; })).toEqual(path('links.to'));
    const twice = structuredClone(wired()) as unknown as { layers: Array<Record<string, unknown>> };
    const to = twice.layers.map((l) => (l.links as { to?: string } | undefined)?.to).find(Boolean);
    twice.layers.push(structuredClone(twice.layers.find((l) => l.key === to)!));
    expect(validateSpec(twice).errors.map((e) => e.path)).toEqual(path('links.to'));
    expect(errorsFor((links) => { links.pairs = new Array(2); })).toEqual(path('links.pairs'));
    expect(errorsFor((_, layer) => { layer.transform = { rotate: 10 }; })).toEqual(path('links.to'));
  });
});
