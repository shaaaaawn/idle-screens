import { describe, expect, it } from 'vitest';
import { timelineFlashReport } from './flash-timeline';
import { patternHazardReport } from './pattern-hazard';
import { spriteLuma, spriteRgb } from './luma';
import { luminanceGrid } from './perceive';
import { flattenPath } from './shapes';
import type { Entity } from './simulate';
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

  // Known gap (see LUMA_PATH in flash-timeline.ts): geometry keys are not sampled, because
  // rendering them pushed real presets past the sample and CPU budgets. Needs a cheaper detector.
  it.todo('catches full-frame strobes built from geometry keys (transform.scale, sprite.radius)');

  it('rejects two keys at one time that land under the floor apart, and catches the strobe they make', () => {
    const spec = scene('#000000', [fullFrame('a', '#000000', 0)], [
      { t: 0, path: 'background.color', value: '#ffffff', dur: 0, ease: 'step' },
      { t: 0, path: 'background.color', value: '#000000', dur: 50, ease: 'step' },
    ], 100, true);
    const r = validateSpec(structuredClone(spec));
    expect(r.valid).toBe(false);
    expect(r.errors.map((e) => e.message).join('\n')).toMatch(/land at 0 and 50 ms/);
    expect(timelineFlashReport(spec).fails).toBe(true);
  });

  it('allows a snap and a long glide from the same time (the snap-then-glide idiom)', () => {
    const spec = scene('#000000', [fullFrame('a', '#ffffff')], [
      { t: 0, path: 'a.opacity', value: 0, dur: 0 },
      { t: 0, path: 'a.opacity', value: 1, dur: 24000, ease: 'smooth' },
    ], 30000, true);
    expect(validateSpec(structuredClone(spec)).valid).toBe(true);
  });

  it('bounds luminanceGrid rasterization for extreme stroke, streak, and link dimensions', () => {
    const spec = scene('#000000', [
      { count: 1, position: { x: 0.5, y: 0.5 }, motion: { type: 'static' }, sprite: { kind: 'stroke', length: [1e9, 1e9], points: [[-1, 0], [1, 0]], curve: 'linear', width: 0.01, color: '#ffffff' } },
      { count: 1, position: { x: 0.5, y: 0.5 }, motion: { type: 'static' }, sprite: { kind: 'streak', length: [1e9, 1e9], width: 0.01, color: '#ffffff' } },
    ]);
    // Before the viewport clip this walked ~1e11 steps; returning at all is the check.
    const g = luminanceGrid(spec, { cols: 32, rows: 18, t: 1000 });
    expect(g.cells.length).toBe(32 * 18);
  });

  const triangles = (n: number): string => {
    const side = Math.ceil(Math.sqrt(n));
    const step = 1.8 / side;
    return Array.from({ length: n }, (_, i) => {
      const x = -0.9 + (i % side) * step;
      const y = -0.9 + Math.floor(i / side) * step;
      return `M ${x.toFixed(4)} ${y.toFixed(4)} L ${(x + step / 2).toFixed(4)} ${y.toFixed(4)} L ${(x + step / 2).toFixed(4)} ${(y + step / 2).toFixed(4)} Z`;
    }).join(' ');
  };

  it('aborts a path past the ring cap, and caches the error', () => {
    const flat = flattenPath(triangles(2100));
    expect(flat.error).toMatch(/exceeds 2048 closed rings/);
    expect(flattenPath(triangles(2100))).toBe(flattenPath(triangles(2100)));
  });

  it('keeps the ring-heavy drawings real scenes ship (729 rings, a Sierpinski control)', () => {
    const flat = flattenPath(triangles(729));
    expect(flat.error).toBeUndefined();
    expect(flat.subpaths).toBe(729);
  });

  it('rejects a path past the character limit before flattening it', () => {
    const hugePath = 'M 0 0 ' + 'L 0.1 0.1 '.repeat(10000);
    const r = validateSpec({
      schemaVersion: 1, id: 'huge', label: 'Huge',
      layers: [{ count: 1, motion: { type: 'static' }, sprite: { kind: 'polygon', radius: [0.1, 0.1], color: '#fff', path: hugePath } }],
    });
    expect(r.valid).toBe(false);
    expect(r.errors).toContainEqual(expect.objectContaining({ path: 'layers[0].sprite.path', message: expect.stringMatching(/1\.\.65536 chars/) }));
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
    const make = (): Record<string, unknown> => ({
      schemaVersion: 1, id: 'frozen', label: 'Frozen',
      layers: [{ count: 1, motion: { type: 'static' }, sprite: { kind: 'circle', radius: [0.05, 0.05], colors: ['#ffffff'] } }],
    });
    const deepFreeze = <T>(o: T): T => {
      if (o && typeof o === 'object') { for (const v of Object.values(o)) deepFreeze(v); Object.freeze(o); }
      return o;
    };
    const frozen = deepFreeze(make());
    // A frozen spec validates exactly as its mutable twin (the colours repair runs on a copy).
    const fr = validateSpec(frozen);
    const mr = validateSpec(make());
    expect(fr.valid).toBe(mr.valid);
    expect(fr.errors).toEqual(mr.errors);
    expect(mr.valid).toBe(true);
    // An error message that has to print a value String() cannot convert.
    const odd = make();
    (odd.layers as Array<Record<string, unknown>>)[0]!.count = Object.create(null);
    expect(() => validateSpec(odd)).not.toThrow();
    expect(validateSpec(odd).valid).toBe(false);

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

  it('spriteRgb carries each channel, and spriteLuma is its luma', () => {
    const e = { colorIndex: 0 } as unknown as Entity;
    const circle = { count: 1, motion: { type: 'static' }, sprite: { kind: 'circle', radius: [0.1, 0.1], color: '#ff0000' } } as unknown as SaverSpec['layers'][number];
    expect(spriteRgb(circle, e)).toEqual({ r: 1, g: 0, b: 0 });
    expect(spriteLuma(circle, e)).toBeCloseTo(0.2126, 6);
    // A path drawing weighs its parts by area: a black 2×2 square (area 4) under a
    // white 1×1 square (area 1) reads as 1/5 white per channel.
    const drawing = {
      count: 1, motion: { type: 'static' },
      sprite: { kind: 'polygon', radius: [0.2, 0.2], color: '#000000', parts: [
        { path: square, color: '#000000' },
        { path: 'M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.5 L -0.5 0.5 Z', color: '#ffffff' },
      ] },
    } as unknown as SaverSpec['layers'][number];
    const rgb = spriteRgb(drawing, e);
    expect(rgb.r).toBeCloseTo(0.2, 6);
    expect(rgb.g).toBeCloseTo(0.2, 6);
    expect(rgb.b).toBeCloseTo(0.2, 6);
    expect(spriteLuma(drawing, e)).toBeCloseTo(0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b, 12);
  });
});
