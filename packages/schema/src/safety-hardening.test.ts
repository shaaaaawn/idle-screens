import { describe, expect, it } from 'vitest';
import { timelineFlashReport } from './flash-timeline';
import { patternHazardReport } from './pattern-hazard';
import { luminanceGrid } from './perceive';
import { flattenPath } from './shapes';
import type { SaverSpec } from './types';
import { validateSpec, validateSpecPaths } from './validate';

const square = 'M -1 -1 L 1 -1 L 1 1 L -1 1 Z';
const fullFrame = (key: string, color: string, opacity = 1, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  key, count: 1, position: { x: 0.5, y: 0.5 }, opacity, motion: { type: 'static' },
  sprite: { kind: 'polygon', radius: [1.5, 1.5], color, path: square },
  ...extra,
});
const step = (t: number, path: string, value: unknown): Record<string, unknown> => ({ t, path, value, dur: 0, ease: 'step' });
const scene = (bg: string, layers: unknown[], keys?: unknown[], duration = 4000, loop = true): SaverSpec =>
  ({
    schemaVersion: 1, id: 'hardening', label: 'Hardening',
    background: { type: 'solid', color: bg },
    layers,
    ...(keys ? { timeline: { loop, duration, keys } } : {}),
  }) as unknown as SaverSpec;

describe('schema safety & DoS hardening', () => {
  it('catches pure red (#ff0000) and magenta (#ff00ff) full-frame timeline strobes in linear light', () => {
    for (const color of ['#ff0000', '#ff00ff']) {
      const keys = [];
      for (let i = 0; i < 15; i++) {
        keys.push(step(i * 200, 'top.opacity', i % 2 ? 0 : 1));
        keys.push(step(i * 200 + 67, 'top.sprite.color', i % 2 ? color : '#000000'));
        keys.push(step(i * 200 + 133, 'bottom.sprite.color', i % 2 ? '#000000' : color));
      }
      const spec = scene('#000000', [fullFrame('bottom', '#000000'), fullFrame('top', color)], keys);
      const r = timelineFlashReport(spec);
      expect(r.fails, `${color} strobe must fail`).toBe(true);
      expect(r.flashesPerSecond).toBeGreaterThan(3);
    }
  });

  it('catches pure red (#ff0000) stripe gratings in patternHazardReport', () => {
    const unit = 2 * 1080;
    const d = 24 / unit;
    const parts: string[] = [];
    for (let y = -0.95; y <= 0.95 + 1e-9; y += d) parts.push(`M -0.95 ${y.toFixed(5)} L 0.95 ${y.toFixed(5)}`);
    const spec = scene('#000000', [{
      count: 1, position: { x: 0.5, y: 0.5 }, motion: { type: 'static' },
      sprite: { kind: 'polygon', radius: [2, 2], color: '#ff0000', path: parts.join(' '), fill: false, stroke: { color: '#ff0000', width: 8 / unit } },
    }]);
    const r = patternHazardReport(spec);
    expect(r.fails).toBe(true);
  });

  it('catches full-frame strobes built from transform.scale keys', () => {
    const keys = [];
    for (let i = 0; i < 15; i++) {
      keys.push(step(i * 200, 'a.transform.scale', i % 2 ? 0 : 1));
      keys.push(step(i * 200 + 67, 'b.transform.scale', i % 2 ? 1 : 0));
      keys.push(step(i * 200 + 133, 'c.transform.scale', i % 2 ? 0 : 1));
    }
    const spec = scene('#000000', [
      fullFrame('a', '#ffffff', 1, { transform: { scale: 1 } }),
      fullFrame('b', '#000000', 1, { transform: { scale: 0 } }),
      fullFrame('c', '#ffffff', 1, { transform: { scale: 1 } }),
    ], keys);
    expect(validateSpec(structuredClone(spec)).valid).toBe(true);
    const r = timelineFlashReport(spec);
    expect(r.fails).toBe(true);
  });

  it('rejects single-timestamp short looping timelines in validateSpec and catches them in timelineFlashReport', () => {
    const spec = scene('#000000', [fullFrame('a', '#000000', 0)], [
      { t: 0, path: 'background.color', value: '#ffffff', dur: 0, ease: 'step' },
      { t: 0, path: 'background.color', value: '#000000', dur: 50, ease: 'step' },
    ], 100, true);
    expect(validateSpec(structuredClone(spec)).valid).toBe(false);
    expect(timelineFlashReport(spec).fails).toBe(true);
  });

  it('bounds luminanceGrid rasterization for extreme stroke, streak, and link dimensions', () => {
    const spec = scene('#000000', [
      { count: 1, position: { x: 0.5, y: 0.5 }, motion: { type: 'static' }, sprite: { kind: 'stroke', length: [1e9, 1e9], points: [[-1, 0], [1, 0]], curve: 'linear', width: 0.01, color: '#ffffff' } },
      { count: 1, position: { x: 0.5, y: 0.5 }, motion: { type: 'static' }, sprite: { kind: 'streak', length: [1e9, 1e9], width: 0.01, color: '#ffffff' } },
    ]);
    const t0 = performance.now();
    const g = luminanceGrid(spec, { cols: 32, rows: 18, t: 1000 });
    expect(performance.now() - t0).toBeLessThan(500);
    expect(g.cells.length).toBe(32 * 18);
  });

  it('aborts excessive rings and skips pre-limit path flattening in validateSpec', () => {
    const manyRings = Array.from({ length: 400 }, (_, i) => {
      const x = -0.9 + (i % 20) * 0.09;
      const y = -0.9 + Math.floor(i / 20) * 0.09;
      return `M ${x.toFixed(3)} ${y.toFixed(3)} L ${(x + 0.03).toFixed(3)} ${y.toFixed(3)} L ${(x + 0.03).toFixed(3)} ${(y + 0.03).toFixed(3)} Z`;
    }).join(' ');
    const flat = flattenPath(manyRings);
    expect(flat.error).toMatch(/exceeds/);

    const hugePath = 'M 0 0 ' + 'L 0.1 0.1 '.repeat(10000);
    const r = validateSpec({
      schemaVersion: 1, id: 'huge', label: 'Huge',
      layers: [{ count: 1, motion: { type: 'static' }, sprite: { kind: 'polygon', radius: [0.1, 0.1], color: '#fff', path: hugePath } }],
    });
    expect(r.valid).toBe(false);
  });

  it('enforces MAX_SCENE_PATH_POINTS in validateSpecPaths', () => {
    // 200-vertex star (non-simplifiable) × 100 entities = 20,000 > 16,384
    const pts = Array.from({ length: 200 }, (_, i) => {
      const a = (i / 200) * Math.PI * 2;
      const r = i % 2 === 0 ? 1 : 0.45;
      return `${i === 0 ? 'M' : 'L'} ${(r * Math.cos(a)).toFixed(4)} ${(r * Math.sin(a)).toFixed(4)}`;
    }).join(' ') + ' Z';
    const spec = scene('#000000', [{
      count: 100, motion: { type: 'static' },
      sprite: { kind: 'polygon', radius: [0.1, 0.1], color: '#ffffff', path: pts },
    }]);
    expect(validateSpecPaths(spec, ['layers.0.sprite.path'])).toBe(false);
  });

  it('never throws on frozen specs, BigInt, or circular values, and rejects unsafe group names', () => {
    const frozen = Object.freeze({
      schemaVersion: 1, id: 'frozen', label: 'Frozen',
      layers: [Object.freeze({
        count: 1, motion: Object.freeze({ type: 'static' }),
        sprite: Object.freeze({ kind: 'circle', radius: [0.05, 0.05], colors: ['#ffffff'] }),
      })],
    });
    expect(() => validateSpec(frozen)).not.toThrow();

    const circ: Record<string, unknown> = { schemaVersion: 1, id: 'c', label: 'C', layers: [] };
    circ.self = circ;
    expect(() => validateSpec(circ)).not.toThrow();
    expect(() => validateSpec({ schemaVersion: 1, id: 'b', label: 'B', layers: [{ count: 1, size: 1n, motion: { type: 'static' }, sprite: { kind: 'emoji', glyphs: ['x'] } }] })).not.toThrow();

    const badGroup = validateSpec({
      schemaVersion: 1, id: 'g', label: 'G',
      groups: { constructor: { opacity: 0.5 } },
      layers: [fullFrame('a', '#ffffff')],
    });
    expect(badGroup.valid).toBe(false);
  });
});
