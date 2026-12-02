// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRng, type SaverContext, type SaverInstance } from '@idle-screens/core';
import { compileSaver, manifestFor } from './compile';
import type { SaverSpec } from './types';
import {
  SNOWFALL_SPEC,
  AQUARIUM_SPEC,
  RAIN_SPEC,
  EXAMPLE_SPECS,
} from './examples';

// ---------------------------------------------------------------------------
// Canvas 2d mock — happy-dom does not provide a real canvas context.
// ---------------------------------------------------------------------------

function stubGradient() {
  return { addColorStop: vi.fn() };
}

function stub2dContext(): CanvasRenderingContext2D {
  return {
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((s: string) => ({ width: s.length * 8 })),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    setTransform: vi.fn(),
    createLinearGradient: vi.fn(() => stubGradient()),
    createRadialGradient: vi.fn(() => stubGradient()),
    // A `field` background rasters into ImageData and draws it scaled.
    createImageData: vi.fn((w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })),
    putImageData: vi.fn(),
    drawImage: vi.fn(),
    createPattern: vi.fn(() => ({})), // a `finish` screens repeat-pattern tiles
    imageSmoothingEnabled: true,
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  } as unknown as CanvasRenderingContext2D;
}

let mockCtx: CanvasRenderingContext2D;
let origGetContext: HTMLCanvasElement['getContext'];

beforeEach(() => {
  mockCtx = stub2dContext();
  origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = (() => mockCtx) as any;
});

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = origGetContext;
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function saverCtx(overrides: Partial<SaverContext> = {}): SaverContext {
  return {
    host: document.createElement('div'),
    dpr: 1,
    width: 640,
    height: 400,
    rng: createRng(42),
    seed: 42,
    reducedMotion: false,
    ...overrides,
  };
}

/** Build a minimal valid spec with a given total entity count. */
function specWithCount(count: number): SaverSpec {
  return {
    schemaVersion: 1,
    id: 'test',
    label: 'Test',
    units: 'px',
    layers: [
      {
        count,
        sprite: { kind: 'circle', radius: [3, 6], color: '#ffffff' },
        motion: { type: 'static' },
      },
    ],
  };
}

/** Synchronously mount a plugin (SpecInstance.mount is always sync). */
function mountSync(plugin: ReturnType<typeof compileSaver>, ctx?: SaverContext): SaverInstance {
  const result = plugin.mount(ctx ?? saverCtx());
  // compileSaver's mount is synchronous, but the interface allows Promise.
  if (result instanceof Promise) throw new Error('Expected synchronous mount');
  return result;
}

// ---------------------------------------------------------------------------
// compileSaver — valid specs
// ---------------------------------------------------------------------------

describe('compileSaver', () => {
  it('compiles SNOWFALL_SPEC and returns a SaverPlugin with correct manifest fields', () => {
    const plugin = compileSaver(SNOWFALL_SPEC);
    expect(plugin.manifest.id).toBe('snowfall');
    expect(plugin.manifest.label).toBe('Snowfall');
    expect(plugin.manifest.workerReady).toBe(true);
    expect(plugin.manifest.minBackend).toBe('canvas2d');
    expect(plugin.manifest.passthrough).toBe(false);
    expect(plugin.manifest.a11y?.flashSafe).toBe(true);
    expect(typeof plugin.mount).toBe('function');
    expect(plugin.spec).toBe(SNOWFALL_SPEC);
  });

  it('the compiled plugin mounts and returns a SaverInstance with the expected methods', () => {
    const plugin = compileSaver(SNOWFALL_SPEC);
    const inst = mountSync(plugin);
    expect(typeof inst.setPaused).toBe('function');
    expect(typeof inst.resize).toBe('function');
    expect(typeof inst.dispose).toBe('function');
    expect(typeof inst.renderFrame).toBe('function');
    inst.dispose();
  });

  it('mount -> renderFrame -> dispose lifecycle works without error', () => {
    const plugin = compileSaver(SNOWFALL_SPEC);
    const inst = mountSync(plugin);
    expect(() => inst.renderFrame!(0, 42)).not.toThrow();
    expect(() => inst.renderFrame!(1000, 42)).not.toThrow();
    expect(() => inst.renderFrame!(5000, 42)).not.toThrow();
    expect(() => inst.dispose()).not.toThrow();
  });

  it('mount -> setPaused(true) -> setPaused(false) -> dispose works', () => {
    const plugin = compileSaver(SNOWFALL_SPEC);
    const inst = mountSync(plugin);
    expect(() => inst.setPaused(true)).not.toThrow();
    expect(() => inst.setPaused(false)).not.toThrow();
    expect(() => inst.dispose()).not.toThrow();
  });

  it('mount with reducedMotion renders a single frame and starts paused', () => {
    const plugin = compileSaver(SNOWFALL_SPEC);
    const ctx = saverCtx({ reducedMotion: true });
    const inst = mountSync(plugin, ctx);
    // Constructor renders one frame when reducedMotion is true.
    expect(mockCtx.fillRect).toHaveBeenCalled();
    inst.dispose();
  });

  it('resize rebuilds and re-renders without error', () => {
    const plugin = compileSaver(SNOWFALL_SPEC);
    const inst = mountSync(plugin);
    expect(() => inst.resize(1920, 1080, 2)).not.toThrow();
    expect(() => inst.renderFrame!(0, 42)).not.toThrow();
    inst.dispose();
  });

  it('a paused resize repaints the frame it was showing, not t = 0', () => {
    const plugin = compileSaver(SNOWFALL_SPEC);
    const inst = mountSync(plugin, saverCtx({ reducedMotion: true }));
    inst.renderFrame!(3000, 42); // a paused scene seeked to 3 s
    const spy = vi.spyOn(inst, 'renderFrame');
    inst.resize(1280, 720, 1);
    expect(spy).toHaveBeenCalledWith(3000, expect.any(Number));
    inst.dispose();
  });

  it('applyTrack is exposed and callable', () => {
    const plugin = compileSaver(SNOWFALL_SPEC);
    const inst = mountSync(plugin);
    expect(typeof inst.applyTrack).toBe('function');
    // An empty track should not throw.
    expect(() => inst.applyTrack!({ program: 'test', seed: 42, deltas: [] })).not.toThrow();
    inst.dispose();
  });

  it('renders an omitted link width as one pixel at the reference viewport', () => {
    const spec: SaverSpec = {
      schemaVersion: 1,
      id: 'default-link-width',
      label: 'Default link width',
      layers: [{
        count: 2,
        sprite: { kind: 'circle', radius: [0.01, 0.01], color: '#fff' },
        motion: { type: 'static' },
        links: { k: 1, maxDist: 1, mode: 'chain' },
      }],
    };
    // stub2dContext() already initializes lineWidth to 1 — reset it to a
    // sentinel so the assertion below actually exercises drawLinks' default,
    // rather than passing whether or not it ever assigns lineWidth.
    mockCtx.lineWidth = -1;
    const inst = mountSync(compileSaver(spec), saverCtx({ width: 1080, height: 1080, reducedMotion: true }));
    expect(mockCtx.stroke).toHaveBeenCalled();
    expect(mockCtx.lineWidth).toBe(1);
    inst.dispose();
  });

  it('draws a chain that omits k and maxDist with finite alpha (X541)', () => {
    const spec: SaverSpec = {
      schemaVersion: 1,
      id: 'bare-chain',
      label: 'Bare chain',
      layers: [{
        count: 4,
        sprite: { kind: 'circle', radius: [0.01, 0.01], color: '#fff' },
        motion: { type: 'static' },
        links: { mode: 'chain', closed: true, alpha: 0.8 },
      }],
    };
    const alphas: number[] = [];
    mockCtx.stroke = vi.fn(() => { alphas.push(mockCtx.globalAlpha); });
    const inst = mountSync(compileSaver(spec), saverCtx({ width: 1080, height: 1080, reducedMotion: true }));
    expect(alphas.length).toBeGreaterThanOrEqual(4);
    expect(alphas.every((a) => Number.isFinite(a) && a > 0)).toBe(true);
    inst.dispose();
  });
});

// ---------------------------------------------------------------------------
// manifestFor — derivation
// ---------------------------------------------------------------------------

describe('manifestFor', () => {
  it('returns correct id and label from spec', () => {
    const m = manifestFor(SNOWFALL_SPEC);
    expect(m.id).toBe('snowfall');
    expect(m.label).toBe('Snowfall');
  });

  it('sets workerReady to true', () => {
    expect(manifestFor(SNOWFALL_SPEC).workerReady).toBe(true);
  });

  it('sets minBackend to canvas2d', () => {
    expect(manifestFor(SNOWFALL_SPEC).minBackend).toBe('canvas2d');
  });

  it('sets passthrough to false', () => {
    expect(manifestFor(SNOWFALL_SPEC).passthrough).toBe(false);
  });

  it('flashSafe is true (schema savers are flash-safe by construction)', () => {
    expect(manifestFor(SNOWFALL_SPEC).a11y?.flashSafe).toBe(true);
  });

  it('derives motionIntensity from spec (calm)', () => {
    expect(manifestFor(SNOWFALL_SPEC).motionIntensity).toBe('calm');
  });

  it('defaults motionIntensity to moderate when spec omits it', () => {
    const spec: SaverSpec = { ...specWithCount(10), motionIntensity: undefined };
    expect(manifestFor(spec).motionIntensity).toBe('moderate');
  });

  it('passes through energetic motionIntensity', () => {
    const spec: SaverSpec = { ...specWithCount(10), motionIntensity: 'energetic' };
    expect(manifestFor(spec).motionIntensity).toBe('energetic');
  });

  // costTier boundaries: <30 idle, <150 low, <400 medium, >=400 high
  it('derives costTier idle for count < 30', () => {
    expect(manifestFor(specWithCount(1)).costTier).toBe('idle');
    expect(manifestFor(specWithCount(29)).costTier).toBe('idle');
  });

  it('derives costTier low for count 30..149', () => {
    expect(manifestFor(specWithCount(30)).costTier).toBe('low');
    expect(manifestFor(specWithCount(149)).costTier).toBe('low');
  });

  it('derives costTier medium for count 150..399', () => {
    expect(manifestFor(specWithCount(150)).costTier).toBe('medium');
    expect(manifestFor(specWithCount(399)).costTier).toBe('medium');
  });

  it('derives costTier high for count >= 400', () => {
    // manifestFor does not validate, so count > maxPerLayer is fine here.
    const spec: SaverSpec = {
      schemaVersion: 1,
      id: 'big',
      label: 'Big',
      units: 'px',
      layers: [
        { count: 200, sprite: { kind: 'circle', radius: [1, 2], color: '#fff' }, motion: { type: 'static' } },
        { count: 200, sprite: { kind: 'circle', radius: [1, 2], color: '#fff' }, motion: { type: 'static' } },
      ],
    };
    expect(manifestFor(spec).costTier).toBe('high');
  });

  it('sums counts across multiple layers for costTier', () => {
    // 2 layers of 20 = 40 total -> low (not idle)
    const spec: SaverSpec = {
      schemaVersion: 1,
      id: 'multi',
      label: 'Multi',
      units: 'px',
      layers: [
        { count: 20, sprite: { kind: 'emoji', glyphs: ['*'] }, size: [10, 20], motion: { type: 'static' } },
        { count: 20, sprite: { kind: 'emoji', glyphs: ['*'] }, size: [10, 20], motion: { type: 'static' } },
      ],
    };
    expect(manifestFor(spec).costTier).toBe('low');
  });

  it('derives manifest correctly for real examples', () => {
    // AQUARIUM: 14 + 22 = 36 -> low
    expect(manifestFor(AQUARIUM_SPEC).costTier).toBe('low');
    expect(manifestFor(AQUARIUM_SPEC).motionIntensity).toBe('calm');

    // RAIN: 140 -> low
    expect(manifestFor(RAIN_SPEC).costTier).toBe('low');
  });
});

// ---------------------------------------------------------------------------
// Error cases
// ---------------------------------------------------------------------------

describe('compileSaver error cases', () => {
  it('throws on null', () => {
    expect(() => compileSaver(null)).toThrow(/invalid saver spec/);
  });

  it('throws on non-object', () => {
    expect(() => compileSaver('hello')).toThrow(/invalid saver spec/);
    expect(() => compileSaver(42)).toThrow(/invalid saver spec/);
  });

  it('throws on spec with missing layers', () => {
    expect(() => compileSaver({
      schemaVersion: 1,
      id: 'bad',
      label: 'Bad',
    })).toThrow(/invalid saver spec/);
  });

  it('throws on spec with empty layers array', () => {
    expect(() => compileSaver({
      schemaVersion: 1,
      id: 'bad',
      label: 'Bad',
      layers: [],
    })).toThrow(/invalid saver spec/);
  });

  it('throws on spec with count > 400 (maxPerLayer)', () => {
    expect(() => compileSaver({
      schemaVersion: 1,
      id: 'bad',
      label: 'Bad',
      units: 'px',
      layers: [
        { count: 401, sprite: { kind: 'circle', radius: [1, 2], color: '#fff' }, motion: { type: 'static' } },
      ],
    })).toThrow(/invalid saver spec/);
  });

  it('throws descriptive error mentioning the invalid path', () => {
    try {
      compileSaver({
        schemaVersion: 1,
        id: 'bad',
        label: 'Bad',
        layers: [],
      });
      expect.fail('should have thrown');
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toContain('invalid saver spec');
      expect(msg).toContain('layers');
    }
  });

  it('throws on wrong schemaVersion', () => {
    expect(() => compileSaver({
      schemaVersion: 2,
      id: 'bad',
      label: 'Bad',
      layers: [{ count: 1, sprite: { kind: 'emoji', glyphs: ['x'] }, size: [10, 10], motion: { type: 'static' } }],
    })).toThrow(/invalid saver spec/);
  });
});

// ---------------------------------------------------------------------------
// All examples compile
// ---------------------------------------------------------------------------

describe('all example specs compile', () => {
  for (const spec of EXAMPLE_SPECS) {
    it(`${spec.id} compiles without error`, () => {
      const plugin = compileSaver(spec);
      expect(plugin.manifest.id).toBe(spec.id);
      expect(plugin.manifest.label).toBe(spec.label);
      expect(typeof plugin.mount).toBe('function');
    });
  }

  it('all examples mount and dispose without error', () => {
    for (const spec of EXAMPLE_SPECS) {
      const plugin = compileSaver(spec);
      const inst = mountSync(plugin);
      inst.dispose();
    }
  });
});

// ---------------------------------------------------------------------------

describe('font size parsing is not a denial of service', () => {
  // `sprite.font` is authored input — on idlescreens.com any agent that can
  // publish a scene controls it. The size regex used to be `(\d*\.?\d+)px`,
  // where two quantifiers can split one digit run many ways, so a long run
  // that never reaches "px" made the engine retry every split at every start
  // position: 1 000 digits took 600ms, 5 000 took 62 seconds. Bounding the
  // runs makes the work per position constant.
  it('a long hostile digit run compiles in linear time', () => {
    // 2 000, not 50 000, on purpose. Measured against the old regex: 1 000
    // digits = 600ms, 2 000 ≈ 5s, 5 000 = 62s, 50 000 did not finish in ten
    // minutes. A test that HANGS when the bug returns is worse than one that
    // fails — this size is decisively over budget while still terminating.
    const hostile = '9'.repeat(2_000); // no "px" — the worst case for backtracking
    const spec = {
      schemaVersion: 1 as const,
      id: 'redos-probe',
      label: 'ReDoS probe',
      units: 'px' as const,
      layers: [
        {
          key: 'text',
          count: 1,
          sprite: { kind: 'text' as const, strings: ['x'], font: hostile },
          motion: { type: 'static' as const },
        },
      ],
    };

    const started = performance.now();
    const inst = mountSync(compileSaver(spec));
    inst.renderFrame?.(0, 1);
    inst.dispose();
    const elapsed = performance.now() - started;

    // Generous: the old regex needed minutes for this input, the new one is
    // single-digit milliseconds. Anything under a second proves it is not
    // backtracking, without making the test flaky on a loaded CI box.
    expect(elapsed).toBeLessThan(1000);
  });

  it('still reads every CSS size shape it used to', () => {
    // Guards the bounded quantifiers against over-tightening: each of these
    // must still be recognised as carrying an explicit px size.
    for (const font of ['16px', '16.5px', '.5px', '0.5px', 'bold 26px monospace', '12px/1.4 system-ui']) {
      const spec = {
        schemaVersion: 1 as const,
        id: 'font-shape',
        label: 'Font shape',
        units: 'viewport' as const,
        layers: [
          {
            key: 'text',
            count: 1,
            sprite: { kind: 'text' as const, strings: ['x'], font },
            motion: { type: 'static' as const },
          },
        ],
      };
      const inst = mountSync(compileSaver(spec));
      expect(() => inst.renderFrame?.(0, 1), `font "${font}" should compile`).not.toThrow();
      inst.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// textBlock glyphFade drawing (G6)
// ---------------------------------------------------------------------------

describe('textBlock glyphFade drawing', () => {
  function glyphFadeSpec(progress: number, reveal: Record<string, unknown> = {}): SaverSpec {
    return {
      schemaVersion: 1,
      id: 'gf',
      label: 'Glyph fade',
      layers: [
        {
          count: 1,
          sprite: {
            kind: 'textBlock',
            text: 'Hi there',
            maxWidth: 0.9,
            fontSize: 0.05,
            reveal: { mode: 'glyphFade', progress, ...reveal },
          },
          motion: { type: 'static' },
          position: { x: 0.05, y: 0.05 },
        },
      ],
    } as SaverSpec;
  }

  /** Render one frame and record every fillText with the alpha it drew at. */
  function renderAndCollect(spec: SaverSpec): Array<{ text: string; x: number; alpha: number }> {
    const calls: Array<{ text: string; x: number; alpha: number }> = [];
    (mockCtx as { fillText: unknown }).fillText = vi.fn((text: string, x: number) => {
      calls.push({ text, x, alpha: (mockCtx as { globalAlpha: number }).globalAlpha });
    });
    const inst = mountSync(compileSaver(spec));
    inst.renderFrame!(0, 42);
    inst.dispose();
    return calls;
  }

  it('draws nothing at progress 0 and every glyph opaque at progress 1', () => {
    expect(renderAndCollect(glyphFadeSpec(0)).length).toBe(0);
    const full = renderAndCollect(glyphFadeSpec(1));
    expect(full.map((c) => c.text).join('')).toBe('Hi there');
    expect(full.every((c) => c.alpha === 1)).toBe(true);
    // Fully revealed, the whole line is ONE draw call — identical to the
    // no-reveal path, so ligatures and kerning match it exactly (#97).
    expect(full.length).toBe(1);
  });

  it('batches the opaque prefix into one fillText and fades only the tail', () => {
    // fade 0.5 at progress 0.9: glyphs 0–6 have saturated (alpha 1), glyph 7
    // is still fading — so exactly two draws: the batched run, then the tail
    // glyph positioned at the run's advance (mock measureText: 8px/char).
    const calls = renderAndCollect(glyphFadeSpec(0.9, { fade: 0.5 }));
    expect(calls.length).toBe(2);
    expect(calls[0]).toMatchObject({ text: 'Hi ther', alpha: 1 });
    expect(calls[1]!.text).toBe('e');
    expect(calls[1]!.alpha).toBeLessThan(1);
    expect(calls[1]!.x - calls[0]!.x).toBe('Hi ther'.length * 8);
  });

  it('draws a partial reveal glyph-by-glyph with falling alpha', () => {
    const calls = renderAndCollect(glyphFadeSpec(0.3, { fade: 0.5 }));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.length).toBeLessThan(8); // 'Hi there' = 8 graphemes
    expect('Hi there'.startsWith(calls.map((c) => c.text).join(''))).toBe(true);
    for (let i = 1; i < calls.length; i++) {
      expect(calls[i]!.alpha).toBeLessThanOrEqual(calls[i - 1]!.alpha);
    }
  });

  it('glyph positions come from prefix advances and never shift as alpha ramps', () => {
    // Index-wise call comparison is only valid while no glyph has saturated —
    // once one hits alpha 1 it joins the batched prefix draw (#97). fade 0.5:
    // at 0.25 and 0.45 every drawn glyph is still mid-fade, so both renders
    // are pure per-glyph and positions must be bit-identical.
    const some = renderAndCollect(glyphFadeSpec(0.25, { fade: 0.5 }));
    const more = renderAndCollect(glyphFadeSpec(0.45, { fade: 0.5 }));
    expect(some.length).toBeGreaterThan(0);
    for (let i = 0; i < some.length; i++) {
      expect(more[i]!.text).toBe(some[i]!.text);
      expect(more[i]!.x).toBe(some[i]!.x);
    }
  });
});

describe('shape glyphs draw (#46)', () => {
  const scene = (sprite: SaverSpec['layers'][number]['sprite'], blend?: 'lighter'): SaverSpec => ({
    schemaVersion: 1,
    id: 'shapes',
    label: 'Shapes',
    units: 'px',
    layers: [{ count: 2, sprite, motion: { type: 'drift', speed: [10, 20] }, spin: 30, ...(blend ? { blend } : {}) }],
  });
  const calls = (fn: unknown): number => (fn as { mock: { calls: unknown[] } }).mock.calls.length;
  // A reduced-motion mount paints one frame; renderFrame paints a second — so
  // every per-frame count below is doubled.
  const FRAMES = 2;
  const render = (spec: SaverSpec): void => {
    const inst = compileSaver(spec).mount(saverCtx({ reducedMotion: true })) as SaverInstance;
    inst.renderFrame!(1234, 42);
    inst.dispose();
  };

  it('polygon: one closed path per entity, a radial gradient only when soft', () => {
    render(scene({ kind: 'polygon', radius: [10, 20], color: '#fff', sides: 5 }));
    expect(calls(mockCtx.closePath)).toBeGreaterThanOrEqual(2);
    expect(calls(mockCtx.fill)).toBeGreaterThanOrEqual(2);
    expect(calls(mockCtx.createRadialGradient)).toBe(0);
    render(scene({ kind: 'polygon', radius: [10, 20], color: '#fff', points: [[-1, 1], [0, -1], [1, 1]], soft: true }));
    expect(calls(mockCtx.createRadialGradient)).toBeGreaterThanOrEqual(2);
  });

  it('stroke: a single stroked path; tapered, one filled outline — never a stroke per segment (X386)', () => {
    render(scene({ kind: 'stroke', length: [40, 60], points: [[-1, 0], [0, -1], [1, 0]], color: '#fff', width: 3 }));
    const plain = calls(mockCtx.stroke);
    expect(plain).toBe(FRAMES * 2);
    const fills = calls(mockCtx.fill);
    render(scene({ kind: 'stroke', length: [40, 60], points: [[-1, 0], [0, -1], [1, 0]], color: '#fff', width: 3, taper: true, orient: true }));
    expect(calls(mockCtx.stroke) - plain).toBe(0);
    expect(calls(mockCtx.fill) - fills).toBe(FRAMES * 2);
  });

  it('feathered rect is one smooth mask draw stretched to the rect, not stepped nested fills (X383)', () => {
    const fills: number[] = [];
    (mockCtx as unknown as { fillRect: (x: number, y: number, w: number) => void }).fillRect = (_x, _y, w) => { fills.push(w); };
    const draws: unknown[][] = [];
    (mockCtx as unknown as { drawImage: (...a: unknown[]) => void }).drawImage = (...a) => { draws.push(a); };
    let mask: Uint8ClampedArray | null = null;
    (mockCtx as unknown as { putImageData: (img: { data: Uint8ClampedArray }) => void }).putImageData = (img) => { mask = img.data; };
    const spec: SaverSpec = {
      schemaVersion: 1, id: 'f', label: 'F', units: 'px',
      layers: [{ count: 1, sprite: { kind: 'rect', width: [60, 60], aspect: [0.5, 0.5], color: '#ffffff', feather: 0.5 }, motion: { type: 'static' }, position: { x: 0.5, y: 0.5 } }],
    };
    const inst = compileSaver(spec).mount(saverCtx({ reducedMotion: true })) as SaverInstance;
    // The mock context is shared by every canvas, so the one-off tint of the
    // white mask (a 128² fill + a 3-arg drawImage) shows up here too.
    expect(fills.filter((w) => w !== 128)).toHaveLength(1); // the background only — no nested fills
    const rectDraws = draws.filter((d) => d.length === 5);
    expect(rectDraws).toHaveLength(1);
    expect(rectDraws[0]!.slice(1)).toEqual([-30, -15, 60, 30]);
    // The mask's alpha along its middle row is a smooth ramp: 0 → 255 with no jump over 255 / 32 + 1.
    const N = 128;
    const row = Array.from({ length: N }, (_, x) => mask![(64 * N + x) * 4 + 3]!);
    expect(row[0]).toBeLessThan(8);
    expect(row[64]).toBe(255);
    let maxJump = 0;
    for (let x = 1; x < N; x++) maxJump = Math.max(maxJump, Math.abs(row[x]! - row[x - 1]!));
    expect(maxJump).toBeLessThanOrEqual(9);
    inst.dispose();
  });

  it('feathered rect: one draw per entity where a hard rect makes one fill, under any blend', () => {
    render(scene({ kind: 'rect', width: [20, 30], color: '#fff' }));
    const hard = calls(mockCtx.fillRect);
    expect(hard).toBe(FRAMES * (1 + 2)); // background + two entities per frame
    const before = calls(mockCtx.drawImage);
    render(scene({ kind: 'rect', width: [20, 30], color: '#fff', feather: 0.5 }, 'lighter'));
    // Per frame: the background fill and one mask draw per entity. Once per
    // mount: the colour's tint of the white mask (one fill, one draw).
    expect(calls(mockCtx.fillRect) - hard).toBe(FRAMES * 1 + 1);
    expect(calls(mockCtx.drawImage) - before).toBe(FRAMES * 2 + 1);
  });

  it('trail on a polygon echoes the polygon, not discs (X387)', () => {
    const spec: SaverSpec = {
      schemaVersion: 1, id: 'tp', label: 'TP', units: 'px',
      layers: [{ count: 1, sprite: { kind: 'polygon', radius: [40, 40], color: '#ffb02e', sides: 5 }, trail: { length: 1200, fade: 0.8 }, motion: { type: 'drift', speed: [60, 60] } }],
    };
    const inst = compileSaver(spec).mount(saverCtx({ reducedMotion: true })) as SaverInstance;
    const arcs = calls(mockCtx.arc);
    const closes = calls(mockCtx.closePath);
    inst.renderFrame!(3000, 42);
    expect(calls(mockCtx.arc) - arcs).toBe(0); // no disc echoes
    expect(calls(mockCtx.closePath) - closes).toBe(1 + 24); // the head + 24 polygon echoes
    inst.dispose();
  });
});

describe('trail and feather costs stay bounded (#278 perf review)', () => {
  const calls = (fn: unknown): number => (fn as { mock: { calls: unknown[] } }).mock.calls.length;
  it('a fast hard-circle trail is one ribbon of at most 24 fills, not hundreds of discs (X469)', () => {
    const spec: SaverSpec = {
      schemaVersion: 1, id: 'rb', label: 'RB', units: 'px',
      layers: [{ count: 1, sprite: { kind: 'circle', radius: [6, 6], color: '#e7ff7a' }, blend: 'lighter', trail: { length: 5000, fade: 0.15 }, motion: { type: 'drift', speed: [600, 600] }, wrap: false }],
    };
    const inst = compileSaver(spec).mount(saverCtx({ reducedMotion: true })) as SaverInstance;
    const arcs = calls(mockCtx.arc);
    const closes = calls(mockCtx.closePath);
    inst.renderFrame!(6000, 42);
    expect(calls(mockCtx.arc) - arcs).toBe(1); // the head only
    // Spans of near-equal alpha merge into one fill: fade 0.15 over 24 echoes
    // is ~4 fills, never more than one per echo.
    const fills = calls(mockCtx.closePath) - closes;
    expect(fills).toBeGreaterThan(1);
    expect(fills).toBeLessThanOrEqual(24);
    inst.dispose();
  });

  it('a layer whose ribbons would cover over a tenth of the screen falls back to dots, with hysteresis', () => {
    const spec: SaverSpec = {
      schemaVersion: 1, id: 'rbb', label: 'RBB', units: 'px',
      // 640×480 (saverCtx): 60 trails of ~1800 px × ~10 px ≈ 10× the 31k px² budget.
      layers: [{ count: 60, sprite: { kind: 'circle', radius: [5, 5], color: '#e7ff7a' }, blend: 'lighter', trail: { length: 3000, fade: 0.5 }, motion: { type: 'drift', speed: [600, 600] }, wrap: false }],
    };
    const inst = compileSaver(spec).mount(saverCtx({ reducedMotion: true })) as SaverInstance;
    inst.renderFrame!(5000, 42); // measures
    const arcs = calls(mockCtx.arc);
    inst.renderFrame!(5016, 42);
    expect(calls(mockCtx.arc) - arcs).toBeGreaterThan(60 * 10); // dots: the heads + their time-sample echoes
    inst.dispose();
  });

  it('a still feathered rect is baked once, then copied 1:1 at whole pixels every frame', () => {
    const draws: unknown[][] = [];
    (mockCtx as unknown as { drawImage: (...a: unknown[]) => void }).drawImage = (...a) => { draws.push(a); };
    (mockCtx as unknown as { getTransform: () => DOMMatrix }).getTransform = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) as DOMMatrix;
    const spec: SaverSpec = {
      schemaVersion: 1, id: 'fb', label: 'FB', units: 'px',
      layers: [{ count: 1, sprite: { kind: 'rect', width: [300, 300], aspect: [0.5, 0.5], color: '#3a4d68', feather: 0.5 }, rotate: 10, motion: { type: 'drift', speed: [7, 7] } }],
    };
    const inst = compileSaver(spec).mount(saverCtx({ reducedMotion: true })) as SaverInstance;
    for (let i = 0; i < 5; i++) inst.renderFrame!(1000 + i * 333, 42);
    expect(draws.filter((d) => d.length === 5)).toHaveLength(1); // the one-off rotated bake
    const blits = draws.filter((d) => d.length === 3 && !(d[1] === 0 && d[2] === 0));
    expect(blits.length).toBe(6); // the mount frame + five renders
    for (const d of blits) { expect(Number.isInteger(d[1])).toBe(true); expect(Number.isInteger(d[2])).toBe(true); }
    inst.dispose();
  });

  it('a feathered colour glide re-tints the one white mask; it never rebuilds pixels per colour', () => {
    const spec: SaverSpec = {
      schemaVersion: 1, id: 'fg', label: 'FG', units: 'px',
      layers: [{ key: 'r', count: 30, sprite: { kind: 'rect', width: [40, 80], color: '#3a4d68', feather: 0.5 }, motion: { type: 'static' } }],
      timeline: { keys: [{ t: 0, path: 'r.sprite.color', value: '#ff2040', dur: 9000, ease: 'linear' }] },
    };
    const inst = compileSaver(spec).mount(saverCtx({ reducedMotion: true })) as SaverInstance;
    for (let i = 0; i < 40; i++) inst.renderFrame!(100 + i * 200, 42);
    expect(calls(mockCtx.createImageData)).toBe(1); // one white ramp for feather 0.5
    inst.dispose();
  });
});

describe('bar sprites draw (#49)', () => {
  it('one fillRect per bar with a non-zero value, sized by value / max', () => {
    const spec: SaverSpec = {
      schemaVersion: 1, id: 'bars', label: 'Bars', units: 'px',
      layers: [{ count: 3, sprite: { kind: 'bar', values: [50, 100, 0], max: 100, length: 200, thickness: 10, color: '#fff' }, motion: { type: 'static' }, position: { x: 0.1, y: 0.1 }, layout: { type: 'list', gap: 30 } }],
    };
    const inst = compileSaver(spec).mount(saverCtx({ reducedMotion: true })) as SaverInstance; // paints one frame
    const rects = (mockCtx.fillRect as unknown as { mock: { calls: number[][] } }).mock.calls.slice(1); // drop the background
    expect(rects).toHaveLength(2); // the zero-value bar draws nothing
    expect(rects[0]![2]).toBeCloseTo(100, 6); // 200 × 50 / 100
    expect(rects[1]![2]).toBeCloseTo(200, 6);
    inst.dispose();
  });
});

describe('streak sprite orientation (#169 review)', () => {
  it('a static streak (no motion, headingAt null) orients along `rotate` instead of always defaulting to heading 0', () => {
    const spec: SaverSpec = {
      schemaVersion: 1, id: 'streak-rotate', label: 'Streak', units: 'px',
      layers: [{
        count: 1,
        sprite: { kind: 'streak', length: [50, 50], color: '#ffffff', width: 2 },
        motion: { type: 'static' },
        position: { x: 0.5, y: 0.5 },
        rotate: 90,
      }],
    };
    const inst = compileSaver(spec).mount(saverCtx({ reducedMotion: true })) as SaverInstance;
    const moveCalls = (mockCtx.moveTo as unknown as { mock: { calls: number[][] } }).mock.calls;
    const lineCalls = (mockCtx.lineTo as unknown as { mock: { calls: number[][] } }).mock.calls;
    const [tailX, tailY] = moveCalls.at(-1)!;
    const [headX, headY] = lineCalls.at(-1)!;
    // heading = rotate (90° = π/2): the tail sits directly above the head
    // (same x, smaller y) — the pre-fix heading of 0 would instead put the
    // tail to the left of the head at the same y.
    expect(tailX).toBeCloseTo(headX, 5);
    expect(tailY).toBeLessThan(headY - 1);
    inst.dispose();
  });
});

// ---------------------------------------------------------------------------
// textBlock anchor / font / opacity (ambient presentations 1a)
// ---------------------------------------------------------------------------

import { breakTextBlock } from './simulate';

describe('textBlock anchor / font / opacity draw (1a)', () => {
  const TEXT = 'Centred on every aspect ratio';

  function anchoredSpec(overrides: Record<string, unknown> = {}): SaverSpec {
    return {
      schemaVersion: 1,
      id: 'anchored',
      label: 'Anchored',
      background: { type: 'solid', color: '#05050a' },
      layers: [
        {
          key: 'h',
          count: 1,
          sprite: { kind: 'textBlock', text: TEXT, maxWidth: 0.9, fontSize: 0.05, ...overrides },
          motion: { type: 'static' },
          position: { x: 0.5, y: 0.5 },
        },
      ],
    } as SaverSpec;
  }

  /** Render one frame; return the summed translate (the block origin) and every fillText. */
  function renderBlock(spec: SaverSpec, width: number, height: number, t = 0, inst?: SaverInstance) {
    const translates: Array<[number, number]> = [];
    const fills: Array<{ text: string; x: number; y: number; alpha: number; font: string }> = [];
    (mockCtx as { translate: unknown }).translate = vi.fn((x: number, y: number) => translates.push([x, y]));
    (mockCtx as { fillText: unknown }).fillText = vi.fn((text: string, x: number, y: number) => {
      const c = mockCtx as { globalAlpha: number; font: string };
      fills.push({ text, x, y, alpha: c.globalAlpha, font: c.font });
    });
    const own = inst ?? mountSync(compileSaver(spec), saverCtx({ width, height }));
    own.renderFrame!(t, 42);
    if (!inst) own.dispose();
    const origin = translates.reduce<[number, number]>((acc, [x, y]) => [acc[0] + x, acc[1] + y], [0, 0]);
    return { origin, fills };
  }

  for (const [w, h] of [[1920, 1080], [1080, 1080]] as const) {
    it(`anchor: 'center' centres the rendered block at position on ${w}×${h}`, () => {
      const { origin, fills } = renderBlock(anchoredSpec({ anchor: 'center' }), w, h);
      const unit = Math.min(w, h);
      const fsPx = 0.05 * unit;
      const lines = breakTextBlock(TEXT, (0.9 * unit) / fsPx);
      const maxLineW = lines.reduce((m, l) => Math.max(m, l.widthEm), 0) * fsPx;
      const totalH = lines.length * 1.4 * fsPx;
      // Left-aligned: the first fillText sits at the origin's x, so the ink
      // spans [origin.x, origin.x + maxLineW] — its centre must be the frame's.
      expect(fills.length).toBe(lines.length);
      expect(fills[0]!.x).toBe(0);
      expect(origin[0] + maxLineW / 2).toBeCloseTo(w / 2, 6);
      expect(origin[1] + totalH / 2).toBeCloseTo(h / 2, 6);
    });
  }

  it('absent anchor keeps position as the layout top-left (one translate, as before)', () => {
    const { origin } = renderBlock(anchoredSpec(), 1920, 1080);
    expect(origin).toEqual([960, 540]);
    expect((mockCtx.translate as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });

  it("anchor: 'bottom-right' puts the ink's bottom-right corner on position", () => {
    const { origin } = renderBlock(anchoredSpec({ anchor: 'bottom-right' }), 1920, 1080);
    const fsPx = 0.05 * 1080;
    const lines = breakTextBlock(TEXT, (0.9 * 1080) / fsPx);
    const maxLineW = lines.reduce((m, l) => Math.max(m, l.widthEm), 0) * fsPx;
    expect(origin[0] + maxLineW).toBeCloseTo(960, 6);
    expect(origin[1] + lines.length * 1.4 * fsPx).toBeCloseTo(540, 6);
  });

  it("anchor: 'center' with align: 'right' still centres the ink (align only shapes the ragged edge)", () => {
    const { origin, fills } = renderBlock(anchoredSpec({ anchor: 'center', align: 'right' }), 1920, 1080);
    // Right-aligned lines draw at xOff = maxWPx with textAlign right, so the
    // ink's right edge is origin.x + maxWPx — and it must sit maxLineW/2 past centre.
    const fsPx = 0.05 * 1080;
    const maxWPx = 0.9 * 1080;
    const lines = breakTextBlock(TEXT, maxWPx / fsPx);
    const maxLineW = lines.reduce((m, l) => Math.max(m, l.widthEm), 0) * fsPx;
    expect(fills[0]!.x).toBe(maxWPx);
    expect(origin[0] + maxWPx).toBeCloseTo(960 + maxLineW / 2, 6);
  });

  it('font composes family/weight with the scaled size; absent keeps system-ui', () => {
    const { fills } = renderBlock(anchoredSpec({ font: 'bold monospace' }), 640, 400);
    expect(fills[0]!.font).toBe('bold 20px monospace');
    const plain = renderBlock(anchoredSpec(), 640, 400);
    expect(plain.fills[0]!.font).toBe('20px system-ui, sans-serif');
  });

  it('opacity multiplies the block alpha and glides via applyTrack without a rebuild', () => {
    const inst = mountSync(compileSaver(anchoredSpec({ opacity: 1 })), saverCtx({ width: 640, height: 400 }));
    expect(renderBlock(anchoredSpec(), 640, 400, 0, inst).fills[0]!.alpha).toBe(1);
    inst.applyTrack!({ deltas: [{ t: 0, path: 'h.sprite.opacity', value: 0, dur: 1000 }] } as never);
    // Mid-glide: a paint lerp, so the block is partly transparent — a rebuild
    // would have snapped it to the target.
    const mid = renderBlock(anchoredSpec(), 640, 400, 500, inst).fills[0]!.alpha;
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(0.8);
    expect(renderBlock(anchoredSpec(), 640, 400, 2000, inst).fills[0]!.alpha).toBe(0);
    inst.dispose();
  });
});

describe('textBlock font selects the line-breaker metrics class (1a)', () => {
  function spec(font?: string): SaverSpec {
    return {
      schemaVersion: 1,
      id: 'mono',
      label: 'Mono',
      layers: [{
        count: 1,
        // 4 narrow words: 6.5 em proportional (one line at 8 em), 11.4 em mono (wraps).
        sprite: { kind: 'textBlock', text: 'iiii iiii iiii iiii', maxWidth: 0.4, fontSize: 0.05, ...(font ? { font } : {}) },
        motion: { type: 'static' },
        position: { x: 0.1, y: 0.1 },
      }],
    } as SaverSpec;
  }
  function lineCount(s: SaverSpec): number {
    const fills: string[] = [];
    (mockCtx as { fillText: unknown }).fillText = vi.fn((text: string) => fills.push(text));
    const inst = mountSync(compileSaver(s), saverCtx({ width: 640, height: 400 }));
    inst.renderFrame!(0, 42);
    inst.dispose();
    return fills.length;
  }
  it('wraps a monospace block by the uniform advance and a default block by the proportional table', () => {
    expect(lineCount(spec())).toBe(1);
    expect(lineCount(spec('bold sans-serif'))).toBe(1);
    expect(lineCount(spec('monospace'))).toBeGreaterThan(1);
  });
});
