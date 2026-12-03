// @vitest-environment happy-dom
/**
 * A polygon's `color` is optional when nothing paints it. These tests hold the
 * three things that makes safe: the validator's rule, that every renderer and
 * perception path reads a colourless sprite exactly as it reads the same
 * sprite with a colour nothing paints, and that no keyed or morphed state can
 * reach a draw with an undefined style.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRng, type SaverContext, type SaverInstance } from '@idle-screens/core';
import { Ajv } from 'ajv';
import jsonSchema from '../saver-spec.schema.json';
import { adviseSpec } from './advise';
import { compileSaver } from './compile';
import { spriteHex, spriteInks, spriteLuma, spriteRgb } from './luma';
import { dominanceRanking, luminanceGrid, perceiveScene } from './perceive';
import { UNPAINTED_COLOR, entityColor, pathParts, polygonColorUse } from './shapes';
import { buildEntities, type Entity } from './simulate';
import { lerpSpec } from './steer';
import type { LayerSpec, SaverSpec } from './types';
import { validateSpec } from './validate';

const leaf = 'M 0 -1 C 0.8 -0.6 0.8 0.6 0 1 C -0.8 0.6 -0.8 -0.6 0 -1 Z';
const box = 'M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z';
const dot = 'M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z';
const vein = 'M 0 -0.9 L 0 0.9';
const linear = { type: 'linear', from: [0, -1], to: [0, 1], stops: [{ at: 0, color: '#2c6a3a' }, { at: 1, color: '#7ab070' }] };
const sheer = { type: 'radial', center: [0, 0], radius: 1, stops: [{ at: 0, color: '#ffd9a0', opacity: 0.9 }, { at: 1, color: '#c8501e', opacity: 0.3 }] };
const stroke = { color: '#1f2a1c', width: 0.05 };

type Sprite = Record<string, unknown>;
const poly = (extra: Sprite): Sprite => ({ kind: 'polygon', radius: [0.2, 0.2], ...extra });
const spec = (sprite: Sprite, layer: Record<string, unknown> = {}, top: Record<string, unknown> = {}): SaverSpec => ({
  schemaVersion: 1, id: 'c', label: 'c', background: { type: 'solid', color: '#101820' },
  layers: [{ count: 3, sprite, motion: { type: 'static' }, ...layer }],
  ...top,
} as unknown as SaverSpec);
const colourError = (s: SaverSpec): string | undefined =>
  validateSpec(structuredClone(s)).errors.find((e) => e.path === 'layers[0].sprite.color')?.message;
const errorsOf = (s: SaverSpec): string[] => validateSpec(structuredClone(s)).errors.map((e) => `${e.path}: ${e.message}`);

/** Every colourless polygon the rule accepts: nothing in it paints the entity colour. */
const PAINTED: Record<string, Sprite> = {
  'a gradient-filled path': poly({ path: leaf, gradient: linear }),
  'a gradient-filled path with a stroke': poly({ path: leaf, gradient: linear, stroke }),
  'a gradient with translucent stops': poly({ path: leaf, gradient: sheer }),
  'stroke-only line art (fill: false)': poly({ path: vein, fill: false, stroke }),
  'a points polygon with a gradient': poly({ points: [[-1, 1], [0, -1], [1, 1]], gradient: linear }),
  'a points polygon drawn as line art': poly({ points: [[-1, 1], [0, -1], [1, 1]], fill: false, stroke }),
  'parts that each carry a colour': poly({ parts: [{ path: box, color: '#c8501e' }, { path: dot, color: '#f4e8c8', stroke }] }),
  'parts painted by colour, gradient and stroke-only': poly({ parts: [{ path: box, gradient: linear }, { path: dot, color: '#f4e8c8', opacity: 0.8 }, { path: vein, fill: false, stroke }] }),
  'a soft path under a gradient': poly({ path: leaf, gradient: linear, soft: true }),
  'a part gradient in part units': poly({ parts: [{ path: box, gradient: { ...sheer, units: 'part' } }, { path: dot, color: '#203040' }] }),
};

describe('validator: a polygon needs no colour when nothing paints it', () => {
  for (const [name, sprite] of Object.entries(PAINTED)) {
    it(`accepts ${name}`, () => {
      expect(errorsOf(spec(sprite))).toEqual([]);
      expect(polygonColorUse(sprite)).toBeNull();
    });
  }

  it('stores the spec as written: no colour is invented', () => {
    for (const sprite of Object.values(PAINTED)) {
      const s = spec(sprite);
      const before = JSON.stringify(s);
      expect(validateSpec(s).valid).toBe(true);
      expect(JSON.stringify(s)).toBe(before);
      expect('color' in (s.layers[0]!.sprite as object)).toBe(false);
    }
  });

  it('still requires it of a plain polygon, which fills with it', () => {
    expect(colourError(spec(poly({ sides: 5 })))).toBe('`color` is required (or a `colors` palette): the polygon fills with it');
    expect(colourError(spec(poly({ points: [[-1, 1], [0, -1], [1, 1]] })))).toBe('`color` is required (or a `colors` palette): the polygon fills with it');
  });

  it('still requires it of a flat-filled path, stroked or not', () => {
    const want = '`color` is required (or a `colors` palette): the fill paints it (a `gradient`, or `fill: false` with a stroke, would not)';
    expect(colourError(spec(poly({ path: leaf })))).toBe(want);
    // A stroke outlines the fill; it does not replace it.
    expect(colourError(spec(poly({ path: leaf, stroke })))).toBe(want);
    expect(colourError(spec(poly({ points: [[-1, 1], [0, -1], [1, 1]], stroke })))).toBe(want);
    expect(colourError(spec(poly({ path: leaf, soft: true })))).toBe(want);
  });

  it('names the part that would inherit it', () => {
    const one = poly({ parts: [{ path: box, color: '#c8501e' }, { path: dot }, { path: vein, fill: false, stroke }] });
    expect(colourError(spec(one))).toBe("`color` is required (or a `colors` palette): parts[1] has no `color` or `gradient` of its own, so it inherits the sprite's");
    const several = poly({ parts: [{ path: box }, { path: dot, gradient: linear }, { path: dot, stroke }, { path: leaf }] });
    expect(colourError(spec(several))).toBe("`color` is required (or a `colors` palette): parts[0] (and 2 more) has no `color` or `gradient` of its own, so it inherits the sprite's");
  });

  it('still requires it when the layer links borrow it', () => {
    const links = { k: 2, maxDist: 0.5 };
    expect(colourError(spec(PAINTED['a gradient-filled path']!, { links }))).toBe("`color` is required (or a `colors` palette): this layer's `links` have no `color`, so the lines take the sprite's");
    expect(errorsOf(spec(PAINTED['a gradient-filled path']!, { links: { ...links, color: '#88aacc' } }))).toEqual([]);
  });

  it('a declared colour or palette is checked as before', () => {
    expect(errorsOf(spec(poly({ path: leaf, color: '#ffffff' })))).toEqual([]);
    expect(errorsOf(spec(poly({ path: leaf, colors: ['#ff0000', '#00ff00'] })))).toEqual([]);
    expect(colourError(spec(poly({ path: leaf, gradient: linear, color: 'red' })))).toBe('must be a hex colour like #0a3a52');
    expect(errorsOf(spec(poly({ parts: [{ path: box, color: 'red' }] })))).toEqual(['layers[0].sprite.parts[0].color: must be a hex colour like #0a3a52']);
  });

  it('no other kind has the case: their colour is always what they paint', () => {
    const kinds: Sprite[] = [
      { kind: 'circle', radius: [0.01, 0.02] },
      { kind: 'ring', radius: [0.01, 0.02] },
      { kind: 'streak', length: [0.01, 0.02] },
      { kind: 'rect', width: [0.01, 0.02] },
      { kind: 'bar', values: [1, 2], length: 0.2, thickness: 0.02 },
      { kind: 'stroke', length: [0.1, 0.1], points: [[-1, 0], [1, 0]] },
    ];
    for (const sprite of kinds) expect(colourError(spec(sprite)), String(sprite.kind)).toBe('`color` is required (or a `colors` palette)');
  });

  it('survives malformed input', () => {
    expect(polygonColorUse(null)).toBeNull();
    expect(polygonColorUse({ parts: 'nope' })).toBe('the polygon fills with it');
    expect(polygonColorUse({ parts: [null, 3, { path: box }] })).toMatch(/^parts\[2\] has no/);
    expect(validateSpec(spec(poly({ parts: [null] }))).valid).toBe(false);
  });

  it('the JSON Schema agrees on the accepted shapes and the plain polygon', () => {
    const check = new Ajv({ allErrors: true, strict: false }).compile(jsonSchema);
    for (const [name, sprite] of Object.entries(PAINTED)) expect(check(spec(sprite)), name).toBe(true);
    expect(check(spec(poly({ sides: 5 })))).toBe(false);
    expect(check(spec(poly({ sides: 5, color: '#ffffff' })))).toBe(true);
    expect(check(spec(poly({ sides: 5, colors: ['#ffffff', '#000000'] })))).toBe(true);
    // A gradient or stroke on a plain polygon paints nothing, so it does not excuse the colour.
    expect(check(spec(poly({ sides: 5, gradient: linear })))).toBe(false);
    expect(check(spec(poly({ sides: 5, stroke })))).toBe(false);
    expect(validateSpec(spec(poly({ sides: 5, gradient: linear }))).valid).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The canvas: record every style a frame assigns and every paint call it makes.
// ---------------------------------------------------------------------------

interface Recorded { styles: Array<[string, unknown]>; ops: string[] }

function recordingContext(log: Recorded): CanvasRenderingContext2D {
  const state: Record<string, unknown> = { globalAlpha: 1, globalCompositeOperation: 'source-over', lineWidth: 1, font: '', imageSmoothingEnabled: true };
  const gradient = (kind: string) => () => {
    // Plain data plus a hidden method, so two recordings compare by what was drawn.
    const g = { kind, stops: [] as string[] };
    Object.defineProperty(g, 'addColorStop', { enumerable: false, value: (at: number, c: unknown) => { g.stops.push(`${at}:${String(c)}`); log.styles.push([`${kind}.stop`, c]); } });
    Object.defineProperty(g, 'toString', { enumerable: false, value: () => `${kind}(${g.stops.join(',')})` });
    return g;
  };
  return new Proxy(state, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (prop === 'createLinearGradient') return gradient('linear');
      if (prop === 'createRadialGradient') return gradient('radial');
      if (prop === 'createImageData') return (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
      if (prop === 'createPattern') return () => ({});
      if (prop === 'measureText') return (s: string) => ({ width: s.length * 8 });
      if (prop === 'canvas') return { width: 640, height: 400 };
      if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
      return (...args: unknown[]) => { if (prop === 'fill' || prop === 'stroke' || prop === 'fillRect' || prop === 'drawImage') log.ops.push(`${prop}:${String(target.fillStyle)}|${String(target.strokeStyle)}|${Number(target.globalAlpha).toFixed(4)}|${args.filter((a) => typeof a !== 'object').join(',')}`); };
    },
    set(target, prop: string, value) {
      if (prop === 'fillStyle' || prop === 'strokeStyle') log.styles.push([prop, value]);
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

let log: Recorded;
let origGetContext: HTMLCanvasElement['getContext'];
beforeEach(() => {
  origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = (() => recordingContext(log)) as never;
});
afterEach(() => {
  HTMLCanvasElement.prototype.getContext = origGetContext;
  vi.unstubAllGlobals();
});

const saverCtx = (): SaverContext => ({ host: document.createElement('div'), dpr: 1, width: 640, height: 400, rng: createRng(42), seed: 42, reducedMotion: true });

/** Paint three frames (so a steady drawing reaches its cached path) and return what the canvas was told. */
function paint(s: SaverSpec): Recorded {
  log = { styles: [], ops: [] };
  const inst = compileSaver(structuredClone(s)).mount(saverCtx()) as SaverInstance;
  for (const t of [0, 400, 800]) inst.renderFrame!(t, 42);
  inst.dispose();
  return log;
}

const entityOf = (s: SaverSpec): { layer: LayerSpec; e: Entity } => {
  const layer = s.layers[0]!;
  return { layer, e: buildEntities(layer, createRng(42), 640, 400)[0]! };
};

/** The same sprite with a colour nothing paints. */
const UNUSED = '#12ab34';
const withUnused = (sprite: Sprite): Sprite => ({ ...sprite, color: UNUSED });
const mentions = (rec: Recorded, hex: string): boolean => JSON.stringify(rec).toLowerCase().includes(hex.toLowerCase());

describe('canvas: a colourless polygon paints exactly as one with an unused colour', () => {
  for (const [name, sprite] of Object.entries(PAINTED)) {
    it(name, () => {
      const bare = paint(spec(sprite));
      const dressed = paint(spec(withUnused(sprite)));
      expect(bare.ops.length).toBeGreaterThan(0);
      expect(bare).toEqual(dressed);
      // No style is ever undefined (a canvas ignores that and keeps the last one)…
      for (const [prop, value] of bare.styles) expect(value, prop).toBeDefined();
      // …and neither the default ink nor the unused colour reaches a pixel.
      expect(mentions(bare, UNPAINTED_COLOR)).toBe(false);
      expect(mentions(dressed, UNUSED)).toBe(false);
    });
  }

  it('holds through the cached-drawing path too (a drawing heavy enough to blit)', () => {
    // 40 lobes × 4 curve segments: well past the blit threshold.
    const lobes = Array.from({ length: 40 }, (_, i) => {
      const a = (i / 40) * Math.PI * 2, x = Math.cos(a) * 0.7, y = Math.sin(a) * 0.7, r = 0.08;
      return `M ${x - r} ${y} A ${r} ${r} 0 1 1 ${x + r} ${y} A ${r} ${r} 0 1 1 ${x - r} ${y} Z`;
    }).join(' ');
    const heavy = poly({ parts: [{ path: lobes, gradient: linear }, { path: lobes, fill: false, stroke }, { path: dot, color: '#f4e8c8' }] });
    expect(errorsOf(spec(heavy))).toEqual([]);
    const bare = paint(spec(heavy));
    expect(bare).toEqual(paint(spec(withUnused(heavy))));
    for (const [prop, value] of bare.styles) expect(value, prop).toBeDefined();
    expect(mentions(bare, UNPAINTED_COLOR)).toBe(false);
  });

  it('a state the validator never accepts draws the default ink, never a leaked style', () => {
    // Refused by the validator; reachable only by building a renderer around it.
    const inheriting = poly({ parts: [{ path: box, color: '#c8501e' }, { path: dot }] });
    expect(validateSpec(spec(inheriting)).valid).toBe(false);
    expect(entityColor(inheriting as never, 0)).toBe(UNPAINTED_COLOR);
    const x = entityOf(spec(inheriting));
    expect(spriteHex(x.layer, x.e)).toBe(UNPAINTED_COLOR);
    expect(spriteInks(x.layer, x.e)).toEqual(['#c8501e', UNPAINTED_COLOR]);
    expect(Number.isFinite(spriteLuma(x.layer, x.e))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Perception.
// ---------------------------------------------------------------------------

const VIEW = { width: 640, height: 400, seed: 42 };



describe('perception: a colourless polygon reads exactly as one with an unused colour', () => {
  const opaque = Object.entries(PAINTED).filter(([, sprite]) => !JSON.stringify(sprite).includes('"opacity":0.'));
  const translucent = Object.entries(PAINTED).filter(([, sprite]) => JSON.stringify(sprite).includes('"opacity":0.'));

  it('has both kinds of case', () => {
    expect(opaque.length).toBeGreaterThan(5);
    expect(translucent.length).toBeGreaterThan(1);
  });

  for (const [name, sprite] of Object.entries(PAINTED)) {
    it(`grid, density and coverage${JSON.stringify(sprite).includes('"opacity":0.') ? '' : ', dominance'}: ${name}`, () => {
      const seeThrough = JSON.stringify(sprite).includes('"opacity":0.');
      const bare = spec(sprite), dressed = spec(withUnused(sprite));
      for (const t of [0, 1.5]) {
        const opts = { ...VIEW, t, linear: true };
        const a = luminanceGrid(bare, opts), b = luminanceGrid(dressed, opts);
        expect(a).toEqual(b);
        expect(Array.from(a.cells).every(Number.isFinite)).toBe(true);
        // Dominance weighs by `spriteRgb`, whose see-through estimate is the one
        // read a declared colour reaches (next test but one).
        if (!seeThrough) expect(dominanceRanking(bare, opts)).toEqual(dominanceRanking(dressed, opts));
        else for (const d of dominanceRanking(bare, opts)) expect(Number.isFinite(d.meanLuma) && Number.isFinite(d.factors.contrast)).toBe(true);
        const pa = perceiveScene(bare, opts), pb = perceiveScene(dressed, opts);
        expect(pa.density).toBe(pb.density);
        expect(pa.coverage).toBe(pb.coverage);
        expect(pa.meanLuminance).toBe(pb.meanLuminance);
      }
    });
  }

  it('every perception read is identical when every stop and part is opaque', () => {
    for (const [name, sprite] of opaque) {
      const bare = spec(sprite), dressed = spec(withUnused(sprite));
      expect(perceiveScene(bare, VIEW), name).toEqual(perceiveScene(dressed, VIEW));
      const x = entityOf(bare), y = entityOf(dressed);
      expect(spriteRgb(x.layer, x.e), name).toEqual(spriteRgb(y.layer, y.e));
      expect(spriteLuma(x.layer, x.e), name).toBe(spriteLuma(y.layer, y.e));
      expect(spriteInks(x.layer, x.e), name).toEqual(spriteInks(y.layer, y.e));
      expect(adviseSpec(bare, VIEW), name).toEqual(adviseSpec(dressed, VIEW));
    }
  });

  it('a translucent gradient stop: the mean-colour estimate weighs toward the colour when there is one, the stop itself when there is not', () => {
    // The one read where a declared colour is not unused: `spriteRgb` estimates
    // a see-through stop as part stop, part flat colour. With no colour there is
    // nothing to weigh toward, so the stop stands for itself.
    const sprite = PAINTED['a gradient with translucent stops']!;
    const x = entityOf(spec(sprite));
    const rgb = spriteRgb(x.layer, x.e);
    // (#ffd9a0 + #c8501e) / 2
    expect(rgb.r).toBeCloseTo((0xff + 0xc8) / 2 / 255, 6);
    expect(rgb.g).toBeCloseTo((0xd9 + 0x50) / 2 / 255, 6);
    expect(rgb.b).toBeCloseTo((0xa0 + 0x1e) / 2 / 255, 6);
    // With a declared colour, each stop is mixed toward it by (1 − opacity):
    // black under stops at 0.9 and 0.3 keeps 0.9 and 0.3 of each.
    const y = entityOf(spec({ ...sprite, color: '#000000' }));
    const dark = spriteRgb(y.layer, y.e);
    expect(dark.r).toBeCloseTo((0xff * 0.9 + 0xc8 * 0.3) / 2 / 255, 6);
    expect(dark.g).toBeCloseTo((0xd9 * 0.9 + 0x50 * 0.3) / 2 / 255, 6);
    expect(dark.b).toBeCloseTo((0xa0 * 0.9 + 0x1e * 0.3) / 2 / 255, 6);
    // A white one lifts each stop by the same share of the way to white.
    const z = entityOf(spec({ ...sprite, color: '#ffffff' }));
    expect(spriteRgb(z.layer, z.e).r).toBeCloseTo((0xff * 0.9 + 255 * 0.1 + 0xc8 * 0.3 + 255 * 0.7) / 2 / 255, 6);
    expect(spriteLuma(y.layer, y.e)).toBeLessThan(spriteLuma(x.layer, x.e));
    for (const [name, s] of translucent) {
      const w = entityOf(spec(s));
      expect(Number.isFinite(spriteLuma(w.layer, w.e)), name).toBe(true);
      expect(() => adviseSpec(spec(s), VIEW), name).not.toThrow();
      expect(() => perceiveScene(spec(s), VIEW), name).not.toThrow();
    }
  });

  it('pathParts leaves a part without a colour as null, as before', () => {
    expect(pathParts(PAINTED['a gradient-filled path'] as never)[0]!.color).toBeNull();
  });
});

describe('text contrast over an additive drawing reads the paint it lays down', () => {
  const text = { key: 'caption', count: 1, position: { x: 0.5, y: 0.5 }, motion: { type: 'static' }, sprite: { kind: 'textBlock', text: 'Signal locked', maxWidth: 0.4, fontSize: 0.05, color: '#e6e8ef', role: 'read', anchor: 'center' } };
  const glow = (sprite: Sprite) => ({ key: 'glow', count: 1, position: { x: 0.5, y: 0.5 }, alpha: [0.9, 0.9], blend: 'lighter', motion: { type: 'static' }, sprite });
  const scene = (sprite: Sprite): SaverSpec => ({ schemaVersion: 1, id: 'a', label: 'a', units: 'viewport', background: { type: 'solid', color: '#05050a' }, layers: [glow(sprite), text] } as unknown as SaverSpec);
  const legibility = (s: SaverSpec) => adviseSpec(s, { width: 1600, height: 900 }).filter((w) => w.code === 'text-legibility');
  const dim = { type: 'linear', from: [0, -1], to: [0, 1], stops: [{ at: 0, color: '#101418' }, { at: 1, color: '#181c24' }] };
  const bright = { type: 'linear', from: [0, -1], to: [0, 1], stops: [{ at: 0, color: '#ffffff' }, { at: 1, color: '#f0f0ff' }] };

  it('a dim gradient drawing leaves the text readable, with or without an unused colour', () => {
    const drawing = poly({ radius: [0.4, 0.4], path: box, gradient: dim });
    expect(legibility(scene(drawing))).toEqual([]);
    // A bright colour nothing paints must not light the plate either.
    expect(legibility(scene({ ...drawing, color: '#ffffff' }))).toEqual([]);
  });

  it('a bright gradient drawing washes it out, with or without a colour', () => {
    const drawing = poly({ radius: [0.4, 0.4], path: box, gradient: bright });
    expect(legibility(scene(drawing)).length).toBe(1);
    expect(legibility(scene({ ...drawing, color: '#000000' })).length).toBe(1);
  });

  it('a drawing is judged by its brightest ink: a dim fill with a bright part still counts', () => {
    const parts = poly({ radius: [0.4, 0.4], parts: [{ path: box, gradient: dim }, { path: dot, color: '#ffffff' }] });
    expect(legibility(scene(parts)).length).toBe(1);
  });

  describe('additive links are paint of their own', () => {
    // Two specks far smaller than a glyph, one above the caption and one below,
    // chained by a line that runs straight through it. The specks alone are
    // dust; only the line can light the plate.
    const wired = (o: { x?: number; gap?: number; dotColor?: string; links?: Record<string, unknown> }): SaverSpec => ({
      schemaVersion: 1, id: 'a', label: 'a', units: 'viewport', background: { type: 'solid', color: '#05050a' },
      layers: [
        { key: 'net', count: 2, position: { x: o.x ?? 0.5, y: 0.3 }, layout: { type: 'list', gap: o.gap ?? 0.4 }, alpha: [0.9, 0.9], blend: 'lighter', motion: { type: 'static' },
          sprite: { kind: 'circle', radius: [0.002, 0.002], color: o.dotColor ?? '#101418' },
          links: { mode: 'chain', width: 0.06, ...o.links } },
        text,
      ],
    } as unknown as SaverSpec);

    it('a bright line through the caption washes it out', () => {
      const warns = legibility(wired({ links: { color: '#ffffff' } }));
      expect(warns.length).toBe(1);
      expect(warns[0]!.message).toMatch(/`net` links/);
    });

    it('a line with no colour of its own lights it in its entity colour', () => {
      expect(legibility(wired({ dotColor: '#ffffff' })).length).toBe(1);
      expect(legibility(wired({ dotColor: '#101418' }))).toEqual([]);
    });

    it('a line thinner than a glyph, or one that misses the caption, does not', () => {
      expect(legibility(wired({ links: { color: '#ffffff', width: 0.001 } }))).toEqual([]);
      expect(legibility(wired({ x: 0.1, links: { color: '#ffffff' } }))).toEqual([]);
    });

    it('a line is its butt-capped stroke: one that stops short of the caption does not reach it', () => {
      // 1600×900: the line runs down from y = 270 px, 54 px wide. Ending at
      // ~400 px it stops above the caption's top edge, though within half its
      // width of it; ending at ~436 px it runs into the caption.
      expect(legibility(wired({ gap: 0.145, links: { color: '#ffffff' } }))).toEqual([]);
      expect(legibility(wired({ gap: 0.185, links: { color: '#ffffff' } })).length).toBe(1);
    });

    it('a static line keeps its falloff fade', () => {
      // 360 px long against a 369 px maxDist: the canvas draws it at ~2 % alpha.
      expect(legibility(wired({ links: { color: '#ffffff', falloff: true, maxDist: 0.41 } }))).toEqual([]);
      expect(legibility(wired({ links: { color: '#ffffff', falloff: true, maxDist: 4 } })).length).toBe(1);
    });
  });
});

// ---------------------------------------------------------------------------
// Keys and morphs.
// ---------------------------------------------------------------------------

describe('timeline keys on a colourless polygon', () => {
  const keyed = (sprite: Sprite, key: Record<string, unknown>): SaverSpec =>
    spec(sprite, { key: 'leaf' }, { timeline: { keys: [{ t: 1000, dur: 2000, ...key }] } });

  it('refuses a key on the colour that is not there', () => {
    const errs = errorsOf(keyed(PAINTED['a gradient-filled path']!, { path: 'leaf.sprite.color', value: '#ff0000' }));
    expect(errs.length).toBe(1);
    expect(errs[0]).toMatch(/^timeline\.keys\[0\]\.path: /);
  });

  it('refuses a key that would make the colour painted', () => {
    const errs = errorsOf(keyed(PAINTED['stroke-only line art (fill: false)']!, { path: 'leaf.sprite.fill', value: true }));
    expect(errs.join('\n')).toMatch(/^timeline\.keys\[0\]\.value: applied at 'leaf\.sprite\.fill' → layers\[0\]\.sprite\.color: `color` is required \(or a `colors` palette\): the fill paints it/);
  });

  it('accepts keys on the paint the sprite does carry, and paints them without a stray style', () => {
    const parts = keyed(PAINTED['parts that each carry a colour']!, { path: 'leaf.sprite.parts.0.color', value: '#3060c0' });
    const stops = keyed(PAINTED['a gradient-filled path']!, { path: 'leaf.sprite.gradient.stops.1.color', value: '#f0f0a0' });
    const line = keyed(PAINTED['stroke-only line art (fill: false)']!, { path: 'leaf.sprite.stroke.color', value: '#f0f0a0' });
    for (const s of [parts, stops, line]) {
      expect(errorsOf(s)).toEqual([]);
      log = { styles: [], ops: [] };
      const inst = compileSaver(structuredClone(s)).mount(saverCtx()) as SaverInstance;
      for (const t of [0, 1500, 2000, 2500, 3500]) inst.renderFrame!(t, 42);
      inst.dispose();
      expect(log.ops.length).toBeGreaterThan(0);
      for (const [prop, value] of log.styles) expect(value, prop).toBeDefined();
      expect(mentions(log, UNPAINTED_COLOR)).toBe(false);
      for (const t of [0, 1.5, 2, 2.5, 3.5]) expect(Array.from(luminanceGrid(s, { ...VIEW, t }).cells).every(Number.isFinite)).toBe(true);
    }
  });
});

describe('morphs between a coloured and a colourless polygon', () => {
  // The coloured end has a part that inherits; the colourless end paints every part itself.
  const coloured = spec(poly({ color: '#40a060', parts: [{ path: box, color: '#c8501e' }, { path: dot }] }));
  const colourless = spec(poly({ parts: [{ path: box, color: '#203040' }, { path: dot, color: '#f4e8c8' }] }));
  const KS = [0, 0.001, 0.5, 0.999, 1];

  it('both ends validate', () => {
    expect(errorsOf(coloured)).toEqual([]);
    expect(errorsOf(colourless)).toEqual([]);
  });

  for (const [name, from, to] of [['coloured → colourless', coloured, colourless], ['colourless → coloured', colourless, coloured]] as const) {
    it(`${name}: every step validates, paints its own ink and reads finite`, () => {
      for (const k of KS) {
        const mid = lerpSpec(from, to, k);
        expect(errorsOf(mid), `k=${k}`).toEqual([]);
        const rec = paint(mid);
        for (const [prop, value] of rec.styles) expect(value, `k=${k} ${prop}`).toBeDefined();
        expect(mentions(rec, UNPAINTED_COLOR), `k=${k}`).toBe(false);
        expect(Array.from(luminanceGrid(mid, VIEW).cells).every(Number.isFinite), `k=${k}`).toBe(true);
        expect(() => perceiveScene(mid, VIEW)).not.toThrow();
      }
    });
  }

  it('starts on the outgoing look and lands exactly on the target', () => {
    expect(paint(lerpSpec(coloured, colourless, 0))).toEqual(paint(coloured));
    expect(lerpSpec(coloured, colourless, 1)).toEqual(colourless);
    expect(paint(lerpSpec(colourless, coloured, 0))).toEqual(paint(colourless));
    expect(lerpSpec(colourless, coloured, 1)).toEqual(coloured);
    // The outgoing colour is kept at k = 0 only; nothing is added to the target.
    expect('color' in (lerpSpec(coloured, colourless, 0.001).layers[0]!.sprite as object)).toBe(false);
  });
});
