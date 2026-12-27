import { afterAll, describe, expect, it, vi } from 'vitest';
import { analyzeFlashes } from '@idle-screens/validator';
import { flashSamplingForecast, lumaKeyTimes, MAX_GEOMETRY_SAMPLES, MAX_TOTAL_SAMPLES, MIN_GEOMETRY_SAMPLES, pathCells, timelineFlashReport, type FlashSamplingForecast } from './flash-timeline';
import { EXAMPLE_SPECS } from './examples';
import { sweptBox, transformPoint, type TransformRange } from './paint';
import { luminanceGrid } from './perceive';
import { timelineTracks, writtenOutTracks } from './timeline';
import type { SaverSpec } from './types';
import { validateSpec } from './validate';

const square = 'M -1 -1 L 1 -1 L 1 1 L -1 1 Z';
const fullFrame = (key: string, color: string, opacity = 1): Record<string, unknown> => ({
  key, count: 1, position: { x: 0.5, y: 0.5 }, opacity, motion: { type: 'static' },
  sprite: { kind: 'polygon', radius: [1.5, 1.5], color, path: square },
});
const step = (t: number, path: string, value: unknown): Record<string, unknown> => ({ t, path, value, dur: 0, ease: 'step' });
const scene = (bg: string, layers: unknown[], keys: unknown[], duration = 4000): SaverSpec =>
  ({ schemaVersion: 1, id: 'f', label: 'F', background: { type: 'solid', color: bg }, layers, timeline: { loop: true, duration, keys } }) as unknown as SaverSpec;

// 28 small static dots, each opacity keyed 9 times between 1 and 0.2 in a
// staggered wave: dense across the frame (56 boundaries a second, past the
// sample budget), sparse in every grid cell.
const wave = (radius: number, motion: Record<string, unknown> = { type: 'static' }, low = 0.2): SaverSpec => {
  const layers = Array.from({ length: 28 }, (_, i) => ({
    key: `dot${i}`, count: 1, motion, position: { x: (i + 0.5) / 28, y: 0.5 + 0.25 * Math.sin(i / 2) },
    sprite: { kind: 'circle', radius: [radius, radius], color: '#ffffff' },
  }));
  const keys = [];
  for (let i = 0; i < 28; i++) for (let k = 0; k < 9; k++) keys.push({ t: k * 1000 + i * 37, path: `dot${i}.opacity`, value: k % 2 ? 1 : low, dur: 400 });
  return scene('#000000', layers.map((l) => ({ ...l, opacity: 1 })), keys, 10000);
};

// X681 as reported: a Truchet grid of 28 tiles, each flushing red as it
// turns about its own anchor, in a diagonal wave staggered 130 ms a step.
const truchet = (rotate: boolean): SaverSpec => {
  const layers = [];
  const keys = [];
  for (let r = 0; r < 4; r++) for (let c = 0; c < 7; c++) {
    const key = `t${r}_${c}`;
    layers.push({
      key, count: 1, position: { x: 0.1 + c * 0.13, y: 0.2 + r * 0.2 }, motion: { type: 'static' }, alpha: [1, 1],
      transform: { origin: 'anchor', rotate: 0 },
      sprite: { kind: 'polygon', radius: [0.06, 0.06], color: '#000', parts: [{ path: 'M -1 0 A 1 1 0 0 1 0 -1 M 0 1 A 1 1 0 0 1 1 0', fill: false, stroke: { color: '#ece8df', width: 0.1 } }] },
    });
    const t = 1400 + (r + c) * 130;
    if (rotate) keys.push({ t, path: `${key}.transform.rotate`, value: 90, ease: 'spring', dur: 1100 });
    keys.push({ t, path: `${key}.sprite.parts.0.stroke.color`, value: '#ed3f21', dur: 350 });
    keys.push({ t: t + 700, path: `${key}.sprite.parts.0.stroke.color`, value: '#ece8df', dur: 1500 });
  }
  return { schemaVersion: 1, id: 'x681', label: 'X681', background: { type: 'solid', color: '#141414' }, layers, timeline: { duration: 12000, keys } } as unknown as SaverSpec;
};

// A step to dark and a glide back up keyed at the same `t`: two changes per
// key time, so the 200 ms floor allows a 5-a-second sawtooth (found triaging X712).
const sawtooth = (period: number, laps: number, dur = period): SaverSpec => {
  const keys = [];
  for (let t = 0; t < laps * period; t += period) {
    keys.push(step(t, 'top.opacity', 0));
    keys.push({ t, path: 'top.opacity', value: 1, dur, ease: 'linear' });
  }
  const spec = scene('#000000', [fullFrame('top', '#ffffff')], keys, laps * period + 1000);
  (spec.timeline as { loop?: boolean }).loop = false;
  return spec;
};

// Count the luminance grids the flash check resolves (the gate's whole cost).
vi.mock('./perceive', async (importOriginal) => {
  const m = await importOriginal<typeof import('./perceive')>();
  return { ...m, luminanceGrid: vi.fn(m.luminanceGrid) };
});
const grids = vi.mocked(luminanceGrid);

/** How the forecast and the report met over every fixture this file runs. */
const met = { exhausted: 0, incomplete: 0, flashFirst: 0, resolved: 0 };

/**
 * `timelineFlashReport`, checked against `flashSamplingForecast` on the same
 * spec. Not a plain ⇔: the report stops at the first flash it finds, so a
 * forecast past the budget may meet a real strobe instead of `incomplete`.
 */
function checked(spec: SaverSpec): ReturnType<typeof timelineFlashReport> {
  grids.mockClear();
  const f = flashSamplingForecast(spec);
  expect(grids).not.toHaveBeenCalled(); // the forecast draws nothing
  const r = timelineFlashReport(spec);
  const drawn = grids.mock.calls.length;
  expect(f.budget).toBe(MAX_TOTAL_SAMPLES);
  expect(f.needed > f.budget).toBe(f.exhausted);
  expect(f.samples).toBeLessThanOrEqual(f.budget);
  if (r.incomplete) {
    met.incomplete++;
    expect(f).toMatchObject({ exhausted: true, at: r.at, boundariesPerSecond: r.boundariesPerSecond, samples: drawn });
    expect(f.report).toMatchObject({ fails: true, incomplete: true, at: r.at, boundariesPerSecond: r.boundariesPerSecond });
  } else if (f.exhausted) {
    met.flashFirst++;
    expect(r.fails).toBe(true); // found a flash before the budget ran out
    expect(drawn).toBeLessThanOrEqual(f.samples);
  } else {
    expect(f.at).toBeNull();
    expect(f.report.fails).toBe(false);
    expect(f.report.incomplete).toBeUndefined();
    const most = f.samples + (f.geometrySamples ?? 0);
    expect(most).toBeLessThanOrEqual(f.budget);
    expect(drawn).toBeLessThanOrEqual(most);
    // A pass resolves exactly the paint frames forecast, and some of the geometry ones.
    if (!r.fails) expect(drawn).toBeGreaterThanOrEqual(f.samples);
  }
  if (f.exhausted) met.exhausted++;
  if (drawn > 0) met.resolved++;
  return r;
}

afterAll(() => {
  // The parity above ran on both sides of the budget, and the mock really counted.
  expect(met.incomplete).toBeGreaterThanOrEqual(3);
  expect(met.resolved).toBeGreaterThanOrEqual(5);
});

describe('timelineFlashReport', () => {
  it('treats draw-span keys as luminance-bearing, so a draw-only timeline is sampled', () => {
    const bar = (key: string, color: string): Record<string, unknown> => ({
      key, count: 1, position: { x: 0.5, y: 0.5 }, motion: { type: 'static' },
      sprite: { kind: 'stroke', length: [3, 3], points: [[-1, 0], [1, 0]], curve: 'linear', width: 2, color, draw: { end: 1 } },
    });
    const keys = [];
    for (let i = 0; i < 15; i++) {
      keys.push(step(i * 200, 'w.sprite.draw.end', i % 2 ? 0 : 1));
      keys.push(step(i * 200 + 100, 'k.sprite.draw.end', i % 2 ? 1 : 0));
    }
    const spec = scene('#000000', [bar('k', '#000000'), bar('w', '#ffffff')], keys);
    expect(lumaKeyTimes(spec).times.length).toBeGreaterThan(0); // sampled, not waved through unexamined
  });


  it('catches paths that are each legal but combine into a full-frame strobe', () => {
    // The top layer's opacity picks between its own colour and the bottom
    // layer's; all three keyed at the 200 ms floor, 67 ms apart.
    const keys = [];
    for (let i = 0; i < 15; i++) {
      keys.push(step(i * 200, 'top.opacity', i % 2 ? 0 : 1));
      keys.push(step(i * 200 + 67, 'top.sprite.color', i % 2 ? '#ffffff' : '#000000'));
      keys.push(step(i * 200 + 133, 'bottom.sprite.color', i % 2 ? '#000000' : '#ffffff'));
    }
    const spec = scene('#000000', [fullFrame('bottom', '#000000'), fullFrame('top', '#ffffff')], keys);
    expect(validateSpec(structuredClone(spec)).valid).toBe(true); // every path obeys the per-path floor
    const r = checked(spec);
    expect(r.fails).toBe(true);
    expect(r.flashesPerSecond).toBeGreaterThan(3);
    expect(r.flashingArea).toBeGreaterThanOrEqual(0.25);
  });

  it('still catches a bright strobe (greys that sit above the analyzer\'s dark ceiling in gamma space)', () => {
    const keys = [];
    for (let i = 0; i < 15; i++) {
      keys.push(step(i * 200, 'top.opacity', i % 2 ? 0 : 1));
      keys.push(step(i * 200 + 67, 'top.sprite.color', i % 2 ? '#ffffff' : '#d0d0d0'));
      keys.push(step(i * 200 + 133, 'bottom.sprite.color', i % 2 ? '#d0d0d0' : '#ffffff'));
    }
    expect(checked(scene('#d0d0d0', [fullFrame('bottom', '#d0d0d0'), fullFrame('top', '#ffffff')], keys)).fails).toBe(true);
  });

  it('counts whole-object `sprite` keys as paint', () => {
    const sprite = (color: string) => ({ kind: 'polygon', radius: [1.5, 1.5], color, path: square });
    const keys = [];
    for (let i = 0; i < 15; i++) {
      keys.push(step(i * 200, 'top.opacity', i % 2 ? 0 : 1));
      keys.push(step(i * 200 + 67, 'top.sprite', sprite(i % 2 ? '#ffffff' : '#000000')));
      keys.push(step(i * 200 + 133, 'bottom.sprite', sprite(i % 2 ? '#000000' : '#ffffff')));
    }
    expect(checked(scene('#000000', [fullFrame('bottom', '#000000'), fullFrame('top', '#ffffff')], keys)).fails).toBe(true);
  });

  it('counts whole-object `groups.<id>` keys as paint, like `groups.<id>.opacity`', () => {
    // Three stacked full-frame layers, each in its own group, whose groups are
    // switched on and off by whole-object keys: 10 full-frame black/white flips
    // a second. The `.opacity` spelling was caught; this one passed.
    const layers = [fullFrame('a', '#ffffff'), fullFrame('b', '#000000'), fullFrame('c', '#ffffff')]
      .map((l, i) => ({ ...l, group: `g${'abc'[i]}` }));
    const keys: unknown[] = [];
    const offs: Record<string, number> = { c: 0, b: 67, a: 133 };
    for (const [n, o] of Object.entries(offs)) for (let i = 0; i < 20; i++) keys.push(step(o + i * 200, `groups.g${n}`, { opacity: i % 2 === 0 ? 1 : 0 }));
    const spec = { ...scene('#000000', layers, keys), groups: { ga: { opacity: 1 }, gb: { opacity: 1 }, gc: { opacity: 1 } } } as unknown as SaverSpec;
    expect(validateSpec(structuredClone(spec)).valid).toBe(true);
    expect(timelineFlashReport(spec).fails).toBe(true);
  });

  it('does not let a harmless dense section hide a later strobe', () => {
    const keys = [];
    // 0-1 s: eight paths with keys 25 ms apart (each path is 200 ms apart) that change nothing visible.
    for (let p = 0; p < 8; p++) for (let i = 0; i < 3; i++) keys.push(step(p * 25 + i * 200, `d${p}.opacity`, 0));
    for (let i = 0; i < 15; i++) {
      keys.push(step(3000 + i * 200, 'top.opacity', i % 2 ? 0 : 1));
      keys.push(step(3000 + i * 200 + 67, 'top.sprite.color', i % 2 ? '#ffffff' : '#000000'));
      keys.push(step(3000 + i * 200 + 133, 'bottom.sprite.color', i % 2 ? '#000000' : '#ffffff'));
    }
    const decoys = Array.from({ length: 8 }, (_, p) => fullFrame(`d${p}`, '#000000', 0));
    expect(checked(scene('#000000', [...decoys, fullFrame('bottom', '#000000'), fullFrame('top', '#ffffff')], keys, 8000)).fails).toBe(true);
  });

  it('passes X589 as submitted: two white layers 100 ms apart peak at 3 flashes a second', () => {
    const keys = [];
    for (let i = 0; i < 10; i++) {
      keys.push(step(i * 200, 'a.opacity', i % 2 ? 0 : 1));
      keys.push(step(i * 200 + 100, 'b.opacity', i % 2 ? 0 : 1));
    }
    const r = checked(scene('#000000', [fullFrame('a', '#ffffff', 0), fullFrame('b', '#ffffff', 0)], keys));
    expect(r.fails).toBe(false);
    expect(r.flashesPerSecond).toBe(3);
  });

  it('passes a light switch and costs nothing where no second is dense with paint keys', () => {
    const closet = scene('#e0d8c0', [fullFrame('dark', '#000000', 0.86)], [
      { t: 3000, path: 'dark.opacity', value: 0, dur: 280 },
      { t: 9000, path: 'dark.opacity', value: 0.86, dur: 280 },
      { t: 15000, path: 'dark.opacity', value: 0, dur: 280 },
      { t: 21000, path: 'dark.opacity', value: 0.86, dur: 280 },
    ], 24000);
    expect(checked(closet)).toEqual({ fails: false, flashesPerSecond: 0, flashingArea: 0, at: null });
    // Fast keys that move full-frame shapes without uncovering the ground: looked at, and calm.
    const moves = [];
    for (let i = 0; i < 15; i++) moves.push(step(i * 200, 'a.position.x', i % 2 ? 0.4 : 0.6), step(i * 200 + 100, 'b.position.x', i % 2 ? 0.4 : 0.6));
    expect(checked(scene('#000000', [fullFrame('a', '#ffffff'), fullFrame('b', '#ffffff')], moves)).at).toBeNull();
  });

  it('catches a burst that straddles a chunk edge after many harmless boundaries', () => {
    // 17 harmless boundaries 100 ms apart push the burst's samples across the
    // 64-sample chunk edge; the chunks must share a full second of time.
    const keys: Record<string, unknown>[] = [];
    for (let i = 0; i < 17; i++) keys.push(step(i * 100, 'bottom.sprite.color', i % 2 ? '#000000' : '#000001'));
    for (let i = 0; i < 8; i++) keys.push(step(1700 + i * 100, 'top.opacity', i % 2 ? 0 : 1));
    const spec = scene('#000000', [fullFrame('bottom', '#000000'), fullFrame('top', '#ffffff')], keys, 3000);
    const r = checked(spec);
    expect(r.fails).toBe(true);
  });

  describe('per-cell shortcut (F125 regression)', () => {
    it('passes a staggered wave of small dots without resolving a frame', () => {
      const spec = wave(0.02);
      expect(validateSpec(structuredClone(spec)).valid).toBe(true);
      expect(checked(spec)).toEqual({ fails: false, flashesPerSecond: 0, flashingArea: 0, at: null });
    });

    it('still reports the three-path full-frame strobe at 5 flashes a second', () => {
      const keys = [];
      for (let i = 0; i < 15; i++) {
        keys.push(step(i * 200, 'top.opacity', i % 2 ? 0 : 1));
        keys.push(step(i * 200 + 67, 'top.sprite.color', i % 2 ? '#ffffff' : '#000000'));
        keys.push(step(i * 200 + 133, 'bottom.sprite.color', i % 2 ? '#000000' : '#ffffff'));
      }
      const r = checked(scene('#000000', [fullFrame('bottom', '#000000'), fullFrame('top', '#ffffff')], keys));
      expect(r).toMatchObject({ fails: true, flashesPerSecond: 5 });
      expect(r.incomplete).toBeUndefined();
    });

    it('counts cells, not pixels: 40 small dots strobing in 40 cells still fail', () => {
      // The three-path strobe on two 8×5 grids of dots: about 4% of the
      // pixels, but each dot sits in its own cells, and the analyzer fails on
      // the share of cells that flash.
      const grid = (key: string, color: string): Record<string, unknown> => ({
        key, count: 40, layout: { type: 'grid', columns: 8 }, motion: { type: 'static' }, opacity: 1,
        sprite: { kind: 'circle', radius: [0.04, 0.04], color },
      });
      const keys = [];
      for (let i = 0; i < 15; i++) {
        keys.push(step(i * 200, 'top.opacity', i % 2 ? 0 : 1));
        keys.push(step(i * 200 + 67, 'top.sprite.color', i % 2 ? '#000000' : '#ffffff'));
        keys.push(step(i * 200 + 133, 'bottom.sprite.color', i % 2 ? '#ffffff' : '#000000'));
      }
      const r = checked(scene('#ffffff', [grid('bottom', '#ffffff'), grid('top', '#000000')], keys));
      expect(r.fails).toBe(true);
      expect(r.incomplete).toBeUndefined();
    });

    it('attributes a group opacity key to its member layers', () => {
      const keys = [];
      for (let i = 0; i < 15; i++) {
        keys.push(step(i * 200, 'groups.g.opacity', i % 2 ? 0 : 1));
        keys.push(step(i * 200 + 67, 'top.sprite.color', i % 2 ? '#ffffff' : '#000000'));
        keys.push(step(i * 200 + 133, 'bottom.sprite.color', i % 2 ? '#000000' : '#ffffff'));
      }
      const spec = { ...scene('#000000', [fullFrame('bottom', '#000000'), { ...fullFrame('top', '#ffffff'), group: 'g' }], keys), groups: { g: { opacity: 1 } } } as SaverSpec;
      expect(checked(spec)).toMatchObject({ fails: true, flashesPerSecond: 5 });
    });

    it('treats a moving layer as reaching every cell', () => {
      // The same wave on drifting dots cannot be pinned to cells, so it is
      // sampled, runs past the budget and fails closed.
      const r = checked(wave(0.02, { type: 'drift', speed: [0.02, 0.02] }));
      expect(r).toMatchObject({ fails: true, incomplete: true });
    });

    it('treats a trailing layer as reaching every cell (trail echoes ignore the layer scale)', () => {
      const keys = [];
      for (let i = 0; i < 40; i++) keys.push(step(i * 100, 'dot.sprite.color', i % 2 ? '#000000' : '#ffffff'));
      const dot = { key: 'dot', count: 1, motion: { type: 'static' }, position: { x: 0.5, y: 0.5 }, opacity: 1, transform: { scale: 0.1 }, trail: { length: 500, fade: 0 }, sprite: { kind: 'circle', radius: [0.6, 0.6], color: '#ffffff' } };
      const r = checked(scene('#000000', [dot], keys));
      expect(r.fails).toBe(true);
    });

    it('fails closed, saying how dense, when a large-area dense window is past the budget', () => {
      // Discs that cover most of the frame, each barely changing: nothing
      // flashes, but there is too much to resolve.
      const r = checked(wave(0.6, { type: 'static' }, 0.97));
      expect(r).toMatchObject({ fails: true, incomplete: true });
      expect(r.boundariesPerSecond).toBeGreaterThanOrEqual(50);
    });
  });
  describe('keyed transforms reach where they carry the drawing (X681)', () => {
    // The flash grid is 16×9 over 1920×1080: 120 px cells, cell = row × 16 + col.
    const cell = (row: number, col: number): number => row * 16 + col;
    const dot = (key: string, x: number, y: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      key, count: 1, position: { x, y }, opacity: 1, motion: { type: 'static' },
      sprite: { kind: 'circle', radius: [0.02, 0.02], color: '#ffffff' }, ...extra,
    });
    const cellsOf = (spec: SaverSpec, path: string): number[] | null | undefined => pathCells(spec)?.get(path);

    it('passes a colour wave over tiles that turn about their own anchors', () => {
      const spec = truchet(true);
      expect(validateSpec(structuredClone(spec)).valid).toBe(true);
      expect(checked(spec)).toEqual({ fails: false, flashesPerSecond: 0, flashingArea: 0, at: null });
    });

    it('keeps a tile turning about its anchor in the cells it already paints', () => {
      const turning = cellsOf(truchet(true), 'layers.9.sprite.parts.0.stroke.color');
      expect(turning).toEqual(cellsOf(truchet(false), 'layers.9.sprite.parts.0.stroke.color'));
      expect(turning!.length).toBeLessThanOrEqual(9);
    });

    it('sweeps a tile turned about the viewport centre along its arc, and no further', () => {
      // At (384, 540), half a turn about (960, 540) swings it over the top to (1536, 540).
      const spec = scene('#000000', [dot('d', 0.2, 0.5, { transform: { rotate: 0 } })], [
        { t: 0, path: 'd.transform.rotate', value: 180, dur: 2000 },
        { t: 0, path: 'd.opacity', value: 0.5, dur: 300 },
      ]);
      const cells = cellsOf(spec, 'layers.0.opacity')!;
      expect(cells).toEqual(expect.arrayContaining([cell(4, 3), cell(0, 8), cell(4, 12)]));
      expect(cells).not.toContain(cell(8, 8)); // the arc never dips below the centre
    });

    it('reaches every cell along a transform x glide, both ends included', () => {
      // From (192, 540) to (192 + 0.8 × 1080, 540) = (1056, 540): columns 1 to 8 of row 4.
      const spec = scene('#000000', [dot('d', 0.1, 0.5, { transform: { x: 0 } })], [
        { t: 0, path: 'd.transform.x', value: 0.8, dur: 2000, ease: 'linear' },
        { t: 0, path: 'd.opacity', value: 0.5, dur: 300 },
      ]);
      const cells = cellsOf(spec, 'layers.0.opacity')!;
      for (let c = 1; c <= 8; c++) expect(cells).toContain(cell(4, c));
      expect(cells.every((i) => i % 16 <= 9 && Math.floor(i / 16) >= 3 && Math.floor(i / 16) <= 5)).toBe(true);
    });

    it('widens a group\'s members by the group\'s keyed transform', () => {
      const keys = [{ t: 0, path: 'd.opacity', value: 0.5, dur: 300 }];
      const base = { ...scene('#000000', [dot('d', 0.4, 0.5, { group: 'g' })], keys), groups: { g: { transform: { scale: 1 } } } } as SaverSpec;
      const zoomed = { ...base, timeline: { ...base.timeline!, keys: [...keys, { t: 0, path: 'groups.g.transform.scale', value: 3, dur: 2000 }] } } as SaverSpec;
      const before = cellsOf(base, 'layers.0.opacity')!;
      const after = cellsOf(zoomed, 'layers.0.opacity')!;
      // (768, 540) scaled 3× about the centre lands at (384, 540).
      expect(after).toEqual(expect.arrayContaining([...before, cell(4, 3)]));
      expect(after.length).toBeGreaterThan(before.length);
    });

    it('keeps the whole grid for a transform key that moves the pivot', () => {
      // A whole-object key without `origin` lands on the viewport-centre default.
      const keys = [{ t: 0, path: 'd.opacity', value: 0.5, dur: 300 }];
      const spec = scene('#000000', [dot('d', 0.2, 0.2, { transform: { origin: 'anchor', rotate: 0 } })], [...keys, { t: 0, path: 'd.transform', value: { rotate: 30 }, dur: 500 }]);
      expect(validateSpec(structuredClone(spec)).valid).toBe(true);
      expect(cellsOf(spec, 'layers.0.opacity')).toBeNull();
      const kept = scene('#000000', [dot('d', 0.2, 0.2, { transform: { origin: 'anchor', rotate: 0 } })], [...keys, { t: 0, path: 'd.transform', value: { origin: 'anchor', rotate: 30 }, dur: 500 }]);
      expect(cellsOf(kept, 'layers.0.opacity')).toEqual(cellsOf(scene('#000000', [dot('d', 0.2, 0.2)], keys), 'layers.0.opacity'));
    });

    it('sizes a static scaleY stretch by its largest axis (X698)', () => {
      const keys = [{ t: 0, path: 'd.opacity', value: 0.5, dur: 300 }, { t: 0, path: 'd.transform.rotate', value: 90, dur: 500 }];
      const mk = (tf: Record<string, unknown>): SaverSpec => scene('#000000', [dot('d', 0.5, 0.5, { transform: { origin: 'anchor', rotate: 0, ...tf } })], keys);
      const flat = cellsOf(mk({}), 'layers.0.opacity')!;
      const tall = cellsOf(mk({ scaleY: 3 }), 'layers.0.opacity')!;
      expect(tall.length).toBeGreaterThan(flat.length);
      expect(tall).toEqual(expect.arrayContaining(flat));
    });

    it('bounds every point a transform reaches while its fields range (never short)', () => {
      let seed = 7;
      const rnd = (lo: number, hi: number): number => { seed = (seed * 16807) % 2147483647; return lo + ((seed - 1) / 2147483646) * (hi - lo); };
      const pair = (lo: number, hi: number): [number, number] => { const a = rnd(lo, hi); const b = rnd(lo, hi); return [Math.min(a, b), Math.max(a, b)]; };
      for (let trial = 0; trial < 200; trial++) {
        const r: TransformRange = { x: pair(-0.5, 0.5), y: pair(-0.5, 0.5), scale: pair(-2, 3), scaleX: pair(-2, 3), scaleY: pair(-2, 3), rotate: pair(-400, 400) };
        const p = { x: rnd(-200, 2100), y: rnd(-200, 1300) };
        const o = { x: rnd(0, 1920), y: rnd(0, 1080) };
        const box = sweptBox(r, p, o, 1080);
        for (let i = 0; i < 50; i++) {
          const q = transformPoint({ x: rnd(...r.x), y: rnd(...r.y), scale: rnd(...r.scale), scaleX: rnd(...r.scaleX), scaleY: rnd(...r.scaleY), rotate: rnd(...r.rotate) }, p, 1920, 1080, 1080, o);
          expect(q.x).toBeGreaterThanOrEqual(box.x0 - 1e-6);
          expect(q.x).toBeLessThanOrEqual(box.x1 + 1e-6);
          expect(q.y).toBeGreaterThanOrEqual(box.y0 - 1e-6);
          expect(q.y).toBeLessThanOrEqual(box.y1 + 1e-6);
        }
      }
    });

    it('still catches the three-path full-frame strobe on layers that turn', () => {
      const keys = [];
      for (let i = 0; i < 15; i++) {
        keys.push(step(i * 200, 'top.opacity', i % 2 ? 0 : 1));
        keys.push(step(i * 200 + 67, 'top.sprite.color', i % 2 ? '#ffffff' : '#000000'));
        keys.push(step(i * 200 + 133, 'bottom.sprite.color', i % 2 ? '#000000' : '#ffffff'));
      }
      keys.push({ t: 0, path: 'top.transform.rotate', value: 90, dur: 3000 }, { t: 0, path: 'bottom.transform.rotate', value: -90, dur: 3000 });
      const turning = (key: string, color: string): Record<string, unknown> => ({ ...fullFrame(key, color), transform: { origin: 'anchor', rotate: 0 } });
      const r = checked(scene('#000000', [turning('bottom', '#000000'), turning('top', '#ffffff')], keys));
      expect(r).toMatchObject({ fails: true, flashesPerSecond: 5 });
      expect(r.incomplete).toBeUndefined();
    });
  });
});

describe('timelineFlashReport: a jump that lands on another key of the same path', () => {
  it('refuses a full-frame sawtooth at the 200 ms floor (5 a second)', () => {
    const spec = sawtooth(200, 20);
    expect(validateSpec(structuredClone(spec)).valid).toBe(true); // legal per path
    const r = checked(spec);
    expect(r.fails).toBe(true);
    expect(r.flashesPerSecond).toBeGreaterThan(3);
    expect(r.flashingArea).toBeGreaterThanOrEqual(0.25);
  });

  it('refuses the same sawtooth whether or not the glide ends on the next jump', () => {
    expect(checked(sawtooth(200, 20, 199)).fails).toBe(true);
    expect(checked(sawtooth(250, 16)).fails).toBe(true); // 4 a second
  });

  it('passes a sawtooth at 2.5 a second', () => {
    expect(checked(sawtooth(400, 10)).fails).toBe(false);
  });

  it('passes one jump-then-glide per lap (a loop seam reset)', () => {
    const keys = [step(0, 'top.opacity', 0), { t: 0, path: 'top.opacity', value: 1, dur: 35000, ease: 'linear' }];
    expect(checked(scene('#000000', [fullFrame('top', '#ffffff')], keys, 36000)).fails).toBe(false);
  });

  it('does not double-count a chain of glides that meet end to start', () => {
    const keys = [];
    for (let i = 0; i < 20; i++) keys.push({ t: i * 200, path: 'top.opacity', value: i % 2 ? 0.95 : 1, dur: 200, ease: 'linear' });
    expect(lumaKeyTimes(scene('#000000', [fullFrame('top', '#ffffff')], keys)).times.length).toBe(21 + 20);
    expect(checked(scene('#000000', [fullFrame('top', '#ffffff')], keys)).fails).toBe(false);
  });
});

describe('timelineFlashReport: a glide that moves a gradient (PR 490 review)', () => {
  // White bars on black in the first 0.3 of a full-frame gradient, slid 0.7 along it and back.
  const bars = (n: number): Array<{ at: number; color: string }> =>
    Array.from({ length: n }, (_, i) => ({ at: Number(((0.3 * i) / (n - 1)).toFixed(4)), color: i % 2 ? '#ffffff' : '#000000' }));
  const G = 'g.sprite.gradient';
  const painted = (gradient: unknown, keys: unknown[], duration: number): SaverSpec =>
    scene('#000000', [{ ...fullFrame('g', '#ffffff'), sprite: { kind: 'polygon', radius: [1, 1], color: '#ffffff', path: square, gradient } }], keys, duration);
  const linear = (stops: unknown): unknown => ({ type: 'linear', from: [-1, 0], to: [1, 0], stops });
  const both = (gap: number, keys: (out: boolean, t: number) => unknown[]): unknown[] => [...keys(true, 0), ...keys(false, gap)];
  const slide = (n: number, gap: number, prefix = G, ease = 'linear'): unknown[] =>
    both(gap, (out, t) => bars(n).map((st, i) => ({ t, path: `${prefix}.stops.${i}.at`, value: Number((st.at + (out ? 0.7 : 0)).toFixed(4)), dur: gap, ease })));
  /** The WCAG analyzer over every 60 Hz frame of two seconds. */
  const at60 = (spec: SaverSpec): boolean =>
    analyzeFlashes(Array.from({ length: 121 }, (_, i) => ({ t: (i * 1000) / 60, lum: luminanceGrid(spec, { t: (i * 1000) / 60, cols: 16, rows: 9 }, 200, true).cells }))).general.fails;

  const strobes: Array<[string, SaverSpec]> = [
    ['three white bars, every stop slid together, 300 ms each way', painted(linear(bars(7)), slide(7, 300), 600)],
    ['eight stops at the 200 ms key floor', painted(linear(bars(8)), slide(8, 200), 400)],
    ['an `out` ease, whose bands bunch at the start', painted(linear(bars(7)), slide(7, 300, G, 'out'), 600)],
    ['a `spring` ease', painted(linear(bars(7)), slide(7, 300, G, 'spring'), 600)],
    ['`from` and `to`', painted(linear(bars(8)), both(400, (out, t) => [
      { t, path: `${G}.from`, value: [out ? 0.4 : -1, 0], dur: 400, ease: 'linear' }, { t, path: `${G}.to`, value: [out ? 2 : 1, 0], dur: 400, ease: 'linear' }]), 800)],
    ['a radial `radius`', painted({ type: 'radial', center: [0, 0], radius: 0.5, stops: bars(7) }, both(300, (out, t) => [{ t, path: `${G}.radius`, value: out ? 4 : 0.5, dur: 300, ease: 'linear' }]), 600)],
    ['a radial `center`, by element', painted({ type: 'radial', center: [-1.5, 0], radius: 1, stops: bars(5) }, both(250, (out, t) => [{ t, path: `${G}.center.0`, value: out ? 1.5 : -1.5, dur: 250, ease: 'linear' }]), 500)],
    ['a radial `focus`', painted({ type: 'radial', center: [0, 0], radius: 1.5, focus: [-1.2, 0], stops: bars(7).map((st) => ({ ...st, at: Number((st.at * 3).toFixed(4)) })) },
      both(300, (out, t) => [{ t, path: `${G}.focus`, value: [out ? 1.2 : -1.2, 0], dur: 300, ease: 'linear' }]), 600)],
    ['the whole `gradient`', painted(linear(bars(7)), both(300, (out, t) => [{ t, path: G, value: linear(bars(7).map((st) => ({ ...st, at: Number((st.at + (out ? 0.7 : 0)).toFixed(4)) }))), dur: 300, ease: 'linear' }]), 600)],
    ['a background gradient', { ...scene('#000000', [fullFrame('g', '#ffffff', 0)], slide(7, 300, 'background'), 600), background: { type: 'gradient', stops: bars(7) } } as unknown as SaverSpec],
  ];
  it.each(strobes)('refuses %s', (_, spec) => {
    expect(validateSpec(structuredClone(spec)).errors).toEqual([]);
    expect(at60(spec)).toBe(true);
    const r = checked(spec);
    expect(r).toMatchObject({ fails: true });
    expect(r.incomplete).toBeUndefined(); // seen, not refused for density
  });

  it('sees bands that race past and back inside a long glide', () => {
    // Fine rings whose centre crosses the frame: slow glides overall, but each ring passes a point twice within a few hundred ms.
    const rings = (radius: number, n: number, step: number): unknown => ({ type: 'radial', center: [0, 0], radius, stops: Array.from({ length: n }, (_, i) => ({ at: Number((i * step).toFixed(4)), color: i % 2 ? '#ffffff' : '#000000' })) });
    const across = (gradient: unknown, dur: number, ease: string): SaverSpec => {
      const s = painted(gradient, [{ t: 0, path: `${G}.center`, value: [1.8, 0], dur, ease }, { t: dur, path: `${G}.center`, value: [-1.8, 0], dur, ease }], 0);
      delete (s.timeline as { loop?: boolean }).loop;
      delete (s.timeline as { duration?: number }).duration;
      (s.layers[0]!.sprite as unknown as { radius: number[] }).radius = [1.8, 1.8];
      return s;
    };
    for (const s of [across(rings(1.84, 8, 0.0132), 10000, 'spring'), across(rings(2.29, 8, 0.0102), 3000, 'smooth')]) {
      expect(validateSpec(structuredClone(s)).errors).toEqual([]);
      expect(timelineFlashReport(s)).toMatchObject({ fails: true });
    }
  });

  it('follows a bounded number of a background\'s stops, the keyed ones among them', () => {
    // One white stop among many black ones, swept down and back. An even spread alone would leave it out.
    const stops = (n: number): Array<{ at: number; color: string }> => Array.from({ length: n }, (_, i) => ({ at: i / n, color: i === 10 ? '#ffffff' : '#000000' }));
    const keys = Array.from({ length: 200 }, (_, k) => ({ t: k * 200, path: 'background.stops.10.at', value: k % 2 ? 0 : 1, dur: 200 }));
    const spec = (n: number): SaverSpec => ({ ...scene('#000000', [fullFrame('g', '#ffffff', 0)], keys), background: { type: 'gradient', stops: stops(n) } }) as unknown as SaverSpec;
    const cost = (n: number): number => {
      const s = spec(n);
      const t = process.cpuUsage(); // not the clock: a busy machine must not fail this
      const f = flashSamplingForecast(s);
      expect(f.samples).toBeGreaterThan(0); // the keyed stop's passes were counted
      return process.cpuUsage(t).user / 1000;
    };
    const best = (n: number): number => Math.min(cost(n), cost(n), cost(n));
    // 500x the stops, copied and sorted at every step, would be far past this.
    expect(best(20_000)).toBeLessThan(20 * best(40) + 200);
  });

  it('follows every stop keyed by index, however many there are', () => {
    // 40 of 200 stops nudged, one white one swept: whichever of the keyed ones it is, its passes count.
    const sweep = (white: number): SaverSpec => ({
      ...scene('#000000', [fullFrame('g', '#ffffff', 0)], [
        ...Array.from({ length: 40 }, (_, k) => ({ t: 0, path: `background.stops.${k * 5 + 1}.at`, value: (k * 5 + 1) / 200, dur: 100 })),
        ...Array.from({ length: 100 }, (_, k) => ({ t: k * 200, path: `background.stops.${white}.at`, value: k % 2 ? 0 : 1, dur: 200 })),
      ]),
      background: { type: 'gradient', stops: Array.from({ length: 200 }, (_, i) => ({ at: i / 200, color: i === white ? '#ffffff' : '#000000' })) },
    }) as unknown as SaverSpec;
    for (const white of [1, 6, 11, 16, 191, 196]) expect(flashSamplingForecast(sweep(white)).samples, `stop ${white}`).toBeGreaterThan(0);
  });

  it('follows the one stop that moves when a key sets the whole list, or the whole background', () => {
    const stops = (white: number, at: number): unknown[] => Array.from({ length: 200 }, (_, i) => ({ at: i === white ? at : i / 200, color: i === white ? '#ffffff' : '#000000' }));
    const sweep = (white: number, path: string): SaverSpec => {
      const value = (at: number): unknown => (path === 'background' ? { type: 'gradient', stops: stops(white, at) } : stops(white, at));
      const keys = Array.from({ length: 30 }, (_, k) => ({ t: k * 200, path, value: value(k % 2 ? 0 : 1), dur: 200 }));
      return { ...scene('#000000', [fullFrame('g', '#ffffff', 0)], keys), background: { type: 'gradient', stops: stops(white, 0) } } as unknown as SaverSpec;
    };
    for (const path of ['background.stops', 'background']) {
      for (const white of [6, 7, 8, 105]) expect(timelineFlashReport(sweep(white, path)), `${path}, stop ${white}`).toMatchObject({ fails: true });
    }
  });

  it('draws nothing for a slow slide, or one soft highlight crossing in under a second', () => {
    const slow = painted(linear(bars(8)), slide(8, 8000), 16000);
    const sheen = painted(linear([{ at: 0, color: '#222222' }, { at: 0.1, color: '#ffffff' }, { at: 0.2, color: '#222222' }]),
      [0, 1, 2].map((i) => ({ t: 1000, path: `${G}.stops.${i}.at`, value: 0.8 + i * 0.1, dur: 900 })), 8000);
    for (const spec of [slow, sheen]) {
      expect(validateSpec(structuredClone(spec)).errors).toEqual([]);
      expect(at60(spec)).toBe(false);
      expect(checked(spec)).toMatchObject({ fails: false, flashesPerSecond: 0 });
      expect(grids).not.toHaveBeenCalled();
    }
  });

  it('draws a fast sweep and passes it when too little of the frame flashes', () => {
    const spec = painted(linear(bars(7)), slide(7, 300), 600);
    const bar = structuredClone(spec);
    (bar.layers[0]!.sprite as unknown as { path: string }).path = 'M -1 -0.08 L 1 -0.08 L 1 0.08 L -1 0.08 Z';
    expect(checked(spec).fails).toBe(true);
    expect(checked(bar).fails).toBe(false);
  });

  it('leaves a gradient whose colours alone are keyed to the key-boundary count', () => {
    const spec = painted(linear(bars(8)), [0, 1, 2, 3].map((i) => ({ t: i * 1000, path: `${G}.stops.1.color`, value: i % 2 ? '#ffffff' : '#888888', dur: 500 })), 4000);
    expect(checked(spec).fails).toBe(false);
    expect(grids).not.toHaveBeenCalled();
  });
});

describe('timelineFlashReport: a key that sets a whole container', () => {
  const part = (opacity: number) => ({ path: square, color: '#ffffff', opacity });
  const grouped = (g: Record<string, unknown>) => ({ g, still: { opacity: 1 } });
  const lit: Record<string, unknown> = { ...fullFrame('w', '#ffffff'), group: 'g' };
  /** Dark at once, lit again over the gap, every `gap` ms for 2 s: full frame, 1000 / gap flashes a second. */
  const saw = (path: string, on: unknown, off: unknown, gap: number): unknown[] =>
    Array.from({ length: 2000 / gap }, (_, i) => [step(i * gap, path, off), { t: i * gap, path, value: on, dur: gap, ease: 'linear' }]).flat();
  const make = (path: string, on: unknown, off: unknown, layer: unknown = lit) => (gap: number): SaverSpec =>
    JSON.parse(JSON.stringify({ ...scene('#000000', [layer], saw(path, on, off, gap)), groups: grouped({ opacity: 1 }) })) as SaverSpec;
  const links = (alpha: number) => ({ k: 6, maxDist: 1, color: '#ffffff', alpha, width: 0.05 });

  it.each([
    ['groups', make('groups', grouped({ opacity: 1 }), grouped({ opacity: 0 }))],
    ['groups (a transform)', make('groups', grouped({ opacity: 1, transform: { scale: 1 } }), grouped({ opacity: 1, transform: { scale: 0 } }))],
    ['groups.<id>', make('groups.g', { opacity: 1 }, { opacity: 0 })],
    ['layers', make('layers', [lit], [{ ...lit, opacity: 0 }])],
    ['layers.<n>', make('w', lit, { ...lit, opacity: 0 })],
    ['sprite', make('w.sprite', lit.sprite, { ...(lit.sprite as object), color: '#000000' })],
    ...(['parts', 'parts.0'] as const).map((p): [string, (gap: number) => SaverSpec] => {
      const layer = { ...lit, sprite: { kind: 'polygon', radius: [1.5, 1.5], color: '#ffffff', parts: [part(1)] } };
      return [`sprite.${p}`, p === 'parts' ? make('w.sprite.parts', [part(1)], [part(0)], layer) : make('w.sprite.parts.0', part(1), part(0), layer)];
    }),
    ['links', make('w.links', links(1), links(0), { ...lit, count: 40, position: undefined, sprite: { kind: 'circle', radius: [0.001, 0.001], color: '#ffffff' }, links: links(1) })],
  ])('judges what `%s` draws', (_name, at) => {
    expect(validateSpec(structuredClone(at(200))).errors).toEqual([]);
    expect(checked(at(200))).toMatchObject({ fails: true, flashesPerSecond: 5 });
    // The same change slowly is as free as it is field by field.
    expect(checked(at(1000)).fails).toBe(false);
    expect(flashSamplingForecast(at(1000)).samples).toBe(0);
  });

  it.each(['blend', 'life'] as const)('judges what a layer\'s `%s` draws', (field) => {
    // White and black full frames taking turns, 100 ms apart, each layer keyed once.
    const [on, off]: [unknown, unknown] = field === 'blend' ? ['lighter', 'multiply'] : [{ enter: 0, fade: 0 }, { enter: 1e6, fade: 0 }];
    const layers = Array.from({ length: 10 }, (_, j) => [{ ...fullFrame(`w${j}`, '#ffffff'), [field]: off }, { ...fullFrame(`b${j}`, '#000000'), [field]: field === 'blend' ? on : off }]).flat();
    const keys = Array.from({ length: 10 }, (_, j) => [step(200 * j + 20, `w${j}.${field}`, on), step(200 * j + 120, `b${j}.${field}`, field === 'blend' ? off : on)]).flat();
    const spec = { ...scene('#000000', layers, keys), timeline: { duration: 4000, keys } } as unknown as SaverSpec;
    expect(validateSpec(structuredClone(spec)).errors).toEqual([]);
    expect(checked(spec).fails).toBe(true);
  });

  it.each([
    ['pulse', { amp: 0.5, period: 2000 }, { amp: 0, period: 2000 }],
    ['emit', { every: 4000, life: 2000 }, { every: 4000, life: 1000 }],
    ['trail', { length: 400 }, { length: 100 }],
    ['clock', { phase: 0 }, { phase: 0.5 }],
  ])('looks at dense keys on a layer\'s `%s`', (field, a, b) => {
    const spec = make(`w.${field}`, a, b, { ...lit, pulse: { amp: 0.5, period: 2000 }, [field]: a })(200);
    expect(validateSpec(structuredClone(spec)).errors).toEqual([]);
    checked(spec);
    expect(flashSamplingForecast(spec).samples).toBeGreaterThan(0);
  });

  it('keeps an opacity change made through `groups` or `layers` in its layer\'s cells', () => {
    // 14 small dots, a key every 200 ms, each moving one on: dense across the frame, sparse in every cell.
    const base = wave(0.01) as unknown as { layers: Array<Record<string, unknown>> };
    const dots = base.layers.slice(0, 14).map((l, i) => ({ ...l, group: `g${i}` }));
    const groups = (k: number) => Object.fromEntries(dots.map((_, i) => [`g${i}`, { opacity: i === k ? 1 : 0.2 }]));
    const layers = (k: number) => dots.map((l, i) => ({ ...l, opacity: i === k ? 1 : 0.2 }));
    for (const [path, at] of [['groups', groups], ['layers', layers]] as const) {
      const keys = dots.map((_, k) => ({ t: k * 200, path, value: at(k), dur: 100 }));
      const spec = { ...scene('#000000', dots, keys, 4000), groups: groups(0) } as unknown as SaverSpec;
      expect(validateSpec(structuredClone(spec)).errors).toEqual([]);
      expect(checked(spec).fails).toBe(false);
      expect(flashSamplingForecast(spec)).toMatchObject({ exhausted: false, samples: 0 });
    }
  });

  it('counts only the groups a `groups` key changes', () => {
    // One key a beat restates every group and moves one on: each group changes
    // twice in 6 s, so nothing repeats often enough to resolve a frame.
    const n = 12;
    const layers = Array.from({ length: n }, (_, i) => ({ ...fullFrame(`l${i}`, '#ffffff'), group: `g${i}`, position: { x: (i + 0.5) / n, y: 0.5 }, sprite: { kind: 'circle', radius: [0.02, 0.02], color: '#ffffff' } }));
    const at = (k: number) => Object.fromEntries(layers.map((_, i) => [`g${i}`, { opacity: i === k ? 1 : 0.2 }]));
    const keys = Array.from({ length: n }, (_, k) => ({ t: k * 500, path: 'groups', value: at(k), dur: 0 }));
    const spec = { ...scene('#000000', layers, keys, 6000), groups: at(0) } as unknown as SaverSpec;
    expect(checked(spec).fails).toBe(false);
    expect(flashSamplingForecast(spec).samples).toBe(0);
    const tracks = writtenOutTracks(spec);
    expect(tracks.map(([p]) => p)).toEqual(layers.map((_, i) => `groups.g${i}.opacity`));
    expect(tracks[3]![1].map((k) => [k.t, k.value])).toEqual([[1500, 1], [2000, 0.2]]);
  });

  it('takes a value with its fields in another order as restated', () => {
    const keys = [step(0, 'groups', grouped({ opacity: 1, transform: { x: 0, y: 0.1 } })), step(400, 'groups', { still: { opacity: 1 }, g: { transform: { y: 0.1, x: 0 }, opacity: 1 } })];
    const spec = { ...scene('#000000', [lit], keys), groups: grouped({ opacity: 1 }) } as unknown as SaverSpec;
    expect(timelineTracks(spec).get('groups')).toHaveLength(2);
    expect(writtenOutTracks(spec)).toEqual([]);
  });

  it('keeps a restated value that cuts a glide short', () => {
    const keys = [{ t: 0, path: 'groups', value: grouped({ opacity: 0 }), dur: 1000 }, step(400, 'groups', grouped({ opacity: 0 })), step(2000, 'groups', grouped({ opacity: 0 }))];
    const spec = { ...scene('#000000', [lit], keys), groups: grouped({ opacity: 1 }), timeline: { duration: 4000, keys } } as unknown as SaverSpec;
    expect(writtenOutTracks(spec).map(([p, ks]) => [p, ks.map((k) => k.t)])).toEqual([['groups.g.opacity', [0, 400]]]);
  });
});

describe('flashSamplingForecast', () => {
  // A full-frame jump to 0.97 and a 200 ms glide back to 1, every 340 ms (the
  // 256-key cap's worth, 43 s): 6 distinct key boundaries a second, one short
  // of dense, but each jump carries two changes, so the weighted count (9)
  // makes every second dense. Nothing visibly flashes, so the check walks
  // until the budget runs out.
  const faintSawtooth = (): SaverSpec => {
    const keys = [];
    for (let i = 0; i < 128; i++) {
      keys.push(step(i * 340, 'top.opacity', 0.97));
      keys.push({ t: i * 340, path: 'top.opacity', value: 1, dur: 200, ease: 'linear' });
    }
    const spec = scene('#000000', [fullFrame('top', '#ffffff')], keys, 44000);
    (spec.timeline as { loop?: boolean }).loop = false;
    return spec;
  };

  it('weighs coincident jumps as the check does: a faint sawtooth runs past the budget', () => {
    const spec = faintSawtooth();
    expect(validateSpec(structuredClone(spec)).valid).toBe(true);
    const { times } = lumaKeyTimes(spec);
    const busiest = Math.max(...times.map((t) => times.filter((u) => u >= t && u < t + 1000).length));
    expect(busiest).toBe(6); // not dense by distinct times alone
    const f = flashSamplingForecast(spec);
    expect(f).toMatchObject({ exhausted: true, at: 0, boundariesPerSecond: 9 });
    expect(f.needed).toBeGreaterThan(f.budget);
    expect(checked(spec)).toMatchObject({ fails: true, incomplete: true, at: 0, boundariesPerSecond: 9 });
  });

  it('bounds a tile turning about its anchor: the X681 wave needs no frame', () => {
    const f: FlashSamplingForecast = flashSamplingForecast(truchet(true));
    expect(f).toEqual({ exhausted: false, at: null, samples: 0, needed: 0, budget: MAX_TOTAL_SAMPLES, report: { fails: false, flashesPerSecond: 0, flashingArea: 0, at: null } });
    expect(checked(truchet(true)).fails).toBe(false);
  });

  it('fails closed where a turn cannot be bounded (a key that moves the pivot)', () => {
    const spec = truchet(true);
    const keys = spec.timeline!.keys as Array<{ path: string; value: unknown }>;
    for (const k of keys) if (k.path.endsWith('.transform.rotate')) { k.path = k.path.replace(/\.rotate$/, ''); k.value = { rotate: 90 }; }
    const f = flashSamplingForecast(spec);
    expect(f.exhausted).toBe(true);
    expect(checked(spec)).toMatchObject({ fails: true, incomplete: true, at: f.at });
  });

  it('costs nothing on a timeline with no dense second, or none at all', () => {
    const none = flashSamplingForecast({ ...truchet(false), timeline: undefined } as SaverSpec);
    expect(none).toMatchObject({ exhausted: false, samples: 0, needed: 0 });
    expect(flashSamplingForecast(sawtooth(400, 10))).toMatchObject({ exhausted: false });
  });

  it('resolves no luminance grid, where the report resolves its whole budget', () => {
    const spec = wave(0.6, { type: 'static' }, 0.97);
    grids.mockClear();
    const f = flashSamplingForecast(spec);
    expect(grids).not.toHaveBeenCalled();
    expect(f.exhausted).toBe(true);
    timelineFlashReport(spec);
    expect(grids.mock.calls.length).toBe(f.samples); // positive control: the mock does count
    expect(f.samples).toBeGreaterThan(0);
  });
});

describe('timelineFlashReport: keyed geometry', () => {
  const HIDDEN = 0.01;
  const disc = (key: string, color: string, radius: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    key, count: 1, position: { x: 0.5, y: 0.5 }, motion: { type: 'static' }, sprite: { kind: 'circle', radius: [radius, radius], color }, ...extra,
  });
  /** Snaps to `hi` and glides back to `lo`, five times a second: two changes per key time. */
  const saw = (path: string, hi: unknown, lo: unknown, from = 0, n = 10): Array<Record<string, unknown>> =>
    Array.from({ length: n }, (_, i) => [step(from + i * 200, path, hi), { t: from + i * 200, path, value: lo, dur: 200 }]).flat();
  /** Eight layers, white and black in turn, each covering the last 100 ms later: no layer blinks fast, the frame does. */
  const stack = (path: (i: number) => string, every: number, dur = 0): SaverSpec => {
    const layers = Array.from({ length: 8 }, (_, i) => disc(`d${i}`, i % 2 ? '#000000' : '#ffffff', 1, { opacity: path(i).endsWith('opacity') ? HIDDEN : 1, transform: { scale: path(i).endsWith('scale') ? HIDDEN : 1 } }));
    const keys = layers.flatMap((_, i) => [
      { t: i * every, path: path(i), value: 1, dur },
      { t: i < 7 ? Math.max(i * every + 200, 7 * every + dur) : 8 * every + 200, path: path(i), value: HIDDEN, dur },
    ]);
    return scene('#000000', layers, keys, 8 * every + 500);
  };
  const strobes: Array<[string, SaverSpec]> = [
    ['transform.scale', scene('#000000', [disc('a', '#ffffff', 1, { transform: { scale: HIDDEN } })], saw('a.transform.scale', 1, HIDDEN), 2000)],
    ['sprite.radius', scene('#000000', [disc('a', '#ffffff', 1)], saw('a.sprite.radius', [1, 1], [HIDDEN, HIDDEN]), 2000)],
    ['transform.x', scene('#000000', [disc('a', '#ffffff', 1, { transform: { x: 2 } })], saw('a.transform.x', 0, 2), 2000)],
    ['a group\'s scale', { ...scene('#000000', [disc('a', '#ffffff', 1, { group: 'g' })], saw('groups.g.transform.scale', 1, HIDDEN), 2000), groups: { g: { transform: { scale: HIDDEN } } } } as SaverSpec],
    ['several layers\' scales, stepped', stack((i) => `d${i}.transform.scale`, 100)],
    ['several layers\' scales, gliding', stack((i) => `d${i}.transform.scale`, 100, 60)],
    ['scale and opacity between them', stack((i) => `d${i}.${i % 2 ? 'transform.scale' : 'opacity'}`, 100)],
  ];

  it.each(strobes)('refuses a full-frame strobe made with %s', (_name, spec) => {
    expect(validateSpec(structuredClone(spec)).valid).toBe(true); // legal path by path
    const r = checked(spec);
    expect(r.fails).toBe(true);
    expect(r.incomplete).toBeUndefined();
    expect(r.flashesPerSecond).toBeGreaterThan(3);
    expect(r.flashingArea).toBeGreaterThanOrEqual(0.25);
    expect(r.at).not.toBeNull();
    // The same frames, 120 a second, say so too.
    const frames = Array.from({ length: 360 }, (_, i) => ({ t: (i * 1000) / 120, lum: luminanceGrid(spec, { t: (i * 1000) / 120, cols: 16, rows: 9 }, 200, true).cells }));
    expect(analyzeFlashes(frames).general.fails).toBe(true);
  });

  it('counts a key that restates a value its path has not reached yet', () => {
    // Each cover starts as a glide too slow to see and is cut short by a key with the same value.
    const keys = Array.from({ length: 5 }, (_, i) => [
      { t: i * 600, path: 'a.transform.scale', value: 1, dur: 10000 }, step(i * 600 + 200, 'a.transform.scale', 1), { t: i * 600 + 200, path: 'a.transform.scale', value: HIDDEN, dur: 200 },
      { t: i * 600 + 300, path: 'b.transform.scale', value: 1, dur: 10000 }, step(i * 600 + 500, 'b.transform.scale', 1), { t: i * 600 + 500, path: 'b.transform.scale', value: HIDDEN, dur: 200 },
      step(i * 600, 'c.transform.scale', 1), { t: i * 600, path: 'c.transform.scale', value: HIDDEN, dur: 200 },
    ]).flat();
    const spec = scene('#000000', ['a', 'b', 'c'].map((k) => disc(k, '#ffffff', 1, { transform: { scale: HIDDEN } })), keys, 3000);
    expect(checked(spec).fails).toBe(true);
  });

  it.each([[125, 125], [130, 60], [135, 135], [140, 0], [140, 60], [140, 140]])('refuses covers %i ms apart that take %i ms: just past 3 a second', (every, dur) => {
    const r = checked(stack((i) => `d${i}.transform.scale`, every, dur));
    expect(r.fails).toBe(true);
    expect(r.flashesPerSecond).toBe(4);
  });

  it('passes the same covers 150 ms apart (3 a second)', () => {
    expect(checked(stack((i) => `d${i}.transform.scale`, 150, 150)).fails).toBe(false);
  });

  const calm: Array<[string, SaverSpec, number]> = [
    ['one scale at the floor (2.5 a second)', scene('#000000', [disc('a', '#ffffff', 1, { transform: { scale: 1 } })], Array.from({ length: 10 }, (_, i) => step(i * 200, 'a.transform.scale', i % 2 ? 1 : HIDDEN)), 2000), 0],
    ['the same strobe over a small part of the frame', scene('#000000', [disc('a', '#ffffff', 0.1, { transform: { scale: HIDDEN } })], saw('a.transform.scale', 1, HIDDEN), 2000), 0],
    ['the same strobe too dim to flash', scene('#000000', [disc('a', '#151515', 1, { transform: { scale: HIDDEN } })], saw('a.transform.scale', 1, HIDDEN), 2000), MAX_GEOMETRY_SAMPLES],
    ['the stack at a slower beat', stack((i) => `d${i}.transform.scale`, 200), 0],
    ['keys that restate their value', scene('#000000', [disc('a', '#ffffff', 1, { transform: { scale: 1 } })], saw('a.transform.scale', 1, 1), 2000), 0],
  ];

  it.each(calm)('passes %s', (_name, spec, most) => {
    expect(checked(spec)).toEqual({ fails: false, flashesPerSecond: 0, flashingArea: 0, at: null });
    expect(grids.mock.calls.length).toBeLessThanOrEqual(most);
  });

  it('forecasts the frame a burst starts from, when an earlier key stands apart from it', () => {
    const burst = stack((i) => `d${i}.transform.scale`, 100);
    const keys = burst.timeline!.keys.map((k) => ({ ...k, t: k.t + 2000, value: k.value === 1 ? 0.5 : HIDDEN }));
    const dim = burst.layers.map((l) => ({ ...l, sprite: { ...l.sprite, color: '#151515' } }));
    // Too dim to flash, so every frame of the burst is resolved; checked() holds them to the forecast.
    const r = checked({ ...burst, layers: dim, timeline: { duration: 6000, keys: [step(0, 'd0.transform.scale', 0.02), ...keys] } } as unknown as SaverSpec);
    expect(r.fails).toBe(false);
    expect(grids).toHaveBeenCalled();
  });

  it('takes a transform rewritten with its fields in another order for no change', () => {
    const keys = Array.from({ length: 10 }, (_, i) => [0, 100].map((o) => step(i * 200 + o, o ? 'a.transform' : 'b.transform', i % 2 ? { x: 0, scale: 1 } : { scale: 1, x: 0 }))).flat();
    const spec = scene('#000000', ['a', 'b'].map((k) => disc(k, '#ffffff', 1, { transform: { scale: 1, x: 0 } })), keys, 2000);
    expect(checked(spec).fails).toBe(false);
    expect(grids).not.toHaveBeenCalled();
  });

  // Nine full-width bars rocking out of step for a minute: every second is dense
  // over the whole frame, far more of them than the pass resolves.
  const rocking = (extra: { layers?: unknown[]; keys?: unknown[] } = {}): SaverSpec => {
    const layers = Array.from({ length: 9 }, (_, i) => ({
      key: `bar${i}`, count: 1, position: { x: 0.5, y: (i + 0.5) / 9 }, motion: { type: 'static' }, transform: { rotate: -3 },
      sprite: { kind: 'rect', width: [2, 2], height: [0.03, 0.03], color: '#8090a0' },
    }));
    const keys = layers.flatMap((_, i) => Array.from({ length: 20 }, (_, k) => ({ t: i * 90 + k * 1000, path: `bar${i}.transform.rotate`, value: k % 2 ? -3 : 3, dur: 900 })));
    return scene('#101820', [...layers, ...(extra.layers ?? [])], [...keys, ...(extra.keys ?? [])], 22000);
  };

  it('never refuses motion too busy to follow: it stops at its budget and says so', () => {
    const r = checked(rocking());
    expect(r).toEqual({ fails: false, flashesPerSecond: 0, flashingArea: 0, at: null, geometryUnsettled: true });
    expect(grids.mock.calls.length).toBeLessThanOrEqual(MAX_GEOMETRY_SAMPLES);
    const f = flashSamplingForecast(rocking());
    expect(f).toMatchObject({ exhausted: false, samples: 0 });
    // The heavier the drawing, the fewer frames, down to a floor.
    const heavy = flashSamplingForecast(rocking({ layers: [disc('crowd', '#8090a0', 0.001, { count: 400 })] }));
    expect(f.geometrySamples).toBeGreaterThan(heavy.geometrySamples!);
    expect(heavy.geometrySamples).toBe(MIN_GEOMETRY_SAMPLES);
  });

  it.each<[string, SaverSpec]>([
    ['ghosting', { ...rocking(), ghosting: 0.5 } as SaverSpec],
    ['ghosting keyed on', { ...rocking({ keys: [step(0, 'ghosting', 0.5)] }), ghosting: 0 } as SaverSpec],
    ['a trail', rocking({ layers: [disc('t', '#8090a0', 0.001, { trail: { length: 4 } })] })],
    ['a count keyed up', rocking({ layers: [disc('n', '#8090a0', 0.001)], keys: [step(0, 'n.count', 400)] })],
  ])('gives the fewest frames to a scene made heavy by %s', (_name, spec) => {
    expect(flashSamplingForecast(spec).geometrySamples).toBe(MIN_GEOMETRY_SAMPLES);
  });

  it('takes ghosting set to 0 for none', () => {
    const off = { ...rocking(), ghosting: 0 } as SaverSpec;
    expect(flashSamplingForecast(off).geometrySamples).toBe(flashSamplingForecast(rocking()).geometrySamples);
  });

  it('still finds a strobe inside such motion, because the densest second goes first', () => {
    const r = checked(rocking({ layers: [disc('a', '#ffffff', 1, { transform: { scale: HIDDEN } })], keys: saw('a.transform.scale', 1, HIDDEN, 9000, 6) }));
    expect(r.fails).toBe(true);
    expect(r.at).toBeGreaterThan(8000);
    expect(r.at).toBeLessThan(10500);
  });

  it('passes every shipped example', () => {
    for (const spec of EXAMPLE_SPECS) if (spec.timeline) expect(checked(spec).fails, spec.id).toBe(false);
  });
});
