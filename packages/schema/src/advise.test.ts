import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { adviseSpec, adviseSequence } from './advise';
import { describeScene } from './describe';
import { EXAMPLE_SPECS, LOBBY_TALK_SPEC } from './examples/index';
import type { IdleSequence, SaverSpec, TimelineKey } from './types';

const base: SaverSpec = {
  schemaVersion: 1,
  id: 'test',
  label: 'Test',
  units: 'px',
  layers: [
    { count: 20, sprite: { kind: 'circle', radius: [5, 10], color: '#fff' }, motion: { type: 'drift', speed: [10, 30] } },
  ],
};

describe('adviseSpec', () => {
  it('returns zero warnings for all shipped examples', () => {
    for (const spec of EXAMPLE_SPECS) {
      // dev-dashboard is a deliberately dense wall of small labels near the edges:
      // its undeclared captions draw the caption flavour of text-safe-area.
      const isCaption = (w: { code: string; message: string }) => spec.id === 'dev-dashboard' && w.code === 'text-safe-area' && w.message.includes("without role: 'read'");
      const all = adviseSpec(spec);
      if (spec.id === 'dev-dashboard') expect(all.some(isCaption), 'dev-dashboard keeps its expected caption advisory').toBe(true);
      const warnings = all.filter((w) => !isCaption(w));
      expect(warnings, `${spec.id} should produce zero warnings`).toEqual([]);
    }
  });

  describe('giant-entity (F24)', () => {
    const emoji = (size: [number, number], extra: Partial<SaverSpec> = {}): SaverSpec => ({
      schemaVersion: 1, id: 'giant', label: 'Giant', ...extra,
      layers: [{ count: 4, key: 'fish', size, sprite: { kind: 'emoji', glyphs: ['🐟'] }, motion: { type: 'drift', speed: [0.02, 0.05] } }],
    });
    const giant = (spec: SaverSpec, vp?: { width: number; height: number }) => adviseSpec(spec, vp).filter((w) => w.code === 'giant-entity');

    it('flags px-scale emoji sizes in a viewport-unit spec', () => {
      const g = giant(emoji([20, 40]));
      expect(g).toHaveLength(1);
      expect(g[0]!.path).toBe('layers[0]');
      expect(g[0]!.message).toContain("'fish'");
      expect(g[0]!.message).toMatch(/up to \d{5}px/);
      expect(g[0]!.message).toContain('1080px viewport');
    });

    it('stays quiet for normal viewport and px sizes, and for big shaped sprites', () => {
      expect(giant(emoji([0.03, 0.06]))).toEqual([]);
      expect(giant(emoji([30, 60], { units: 'px' }))).toEqual([]);
      const glow: SaverSpec = {
        schemaVersion: 1, id: 'glow', label: 'Glow',
        layers: [{ count: 1, sprite: { kind: 'circle', radius: [0.8, 0.8], color: '#334455', soft: true }, alpha: [0.3, 0.3], position: { x: 0.5, y: 0.5 }, motion: { type: 'static' } }],
      };
      expect(giant(glow)).toEqual([]);
    });

    it('flags a px glyph larger than the viewport under units: px', () => {
      expect(giant(emoji([1200, 1400], { units: 'px' }))).toHaveLength(1);
    });

    it('reads an explicit px font on a text sprite, rescaled like the renderer', () => {
      const text = (font: string): SaverSpec => ({
        schemaVersion: 1, id: 't', label: 'T',
        layers: [{ count: 1, sprite: { kind: 'text', strings: ['HI'], color: '#ffffff', font }, position: { x: 0.5, y: 0.5 }, motion: { type: 'static' } }],
      });
      expect(giant(text('bold 1400px monospace'))).toHaveLength(1);
      expect(giant(text('bold 48px monospace'))).toEqual([]);
    });
  });

  it('warns when a layer is painted its own background colour', () => {
    // The failure `invisible-layer` cannot catch: full radius, full alpha, and
    // still unseeable because the colour matches the plate behind it.
    const camouflaged: SaverSpec = {
      ...base,
      background: { type: 'gradient', stops: [{ at: 0, color: '#2b0a06' }, { at: 1, color: '#2b0a06' }] },
      layers: [{
        count: 30,
        sprite: { kind: 'circle', radius: [20, 40], color: '#2b0a06' },
        alpha: [1, 1],
        motion: { type: 'drift', speed: [10, 30] },
      }],
    };
    const warnings = adviseSpec(camouflaged);
    expect(warnings.map((w) => w.code)).toContain('low-contrast-layer');
    expect(warnings.find((w) => w.code === 'low-contrast-layer')!.path).toBe('layers[0].sprite');
    // Not a size/alpha problem — the other invisibility check stays quiet.
    expect(warnings.map((w) => w.code)).not.toContain('invisible-layer');
  });

  it('judges additive layers by the light they add, not their difference', () => {
    // Under `lighter` a background-matched colour still brightens the plate, so
    // the question is whether the layer has any light to contribute at all.
    const bg = { type: 'gradient' as const, stops: [{ at: 0, color: '#101010' }, { at: 1, color: '#101010' }] };
    const dim: SaverSpec = {
      ...base,
      background: bg,
      layers: [{
        count: 30,
        sprite: { kind: 'circle', radius: [20, 40], color: '#050505' },
        blend: 'lighter',
        motion: { type: 'drift', speed: [10, 30] },
      }],
    };
    expect(adviseSpec(dim).map((w) => w.code)).toContain('low-contrast-layer');

    // A bright additive layer is fine even though it sits on a similar-luma
    // plate — difference would have mis-flagged it.
    const bright: SaverSpec = {
      ...dim,
      layers: [{ ...dim.layers[0]!, sprite: { kind: 'circle', radius: [20, 40], color: '#ff4a1c' } }],
    };
    expect(adviseSpec(bright).map((w) => w.code)).not.toContain('low-contrast-layer');
  });

  it('does not flag equal-luminance, contrasting-hue fields', () => {
    // Pointillism: golden dots over a pale grey-blue plate. Only 0.013 apart in
    // luma — a luminance-based check flags this, and it is perfectly visible.
    // This test exists to stop anyone "simplifying" colourSeparation back to a
    // luma difference.
    const pointillist: SaverSpec = {
      ...base,
      background: {
        type: 'gradient',
        stops: [{ at: 0, color: '#d8e0e8' }, { at: 0.6, color: '#c8d0c0' }, { at: 1, color: '#9aa888' }],
      },
      layers: [{
        count: 60,
        sprite: { kind: 'circle', radius: [2, 12], color: '#e8c060' },
        alpha: [0.7, 1],
        motion: { type: 'drift', speed: [5, 15] },
      }],
    };
    expect(adviseSpec(pointillist).map((w) => w.code)).not.toContain('low-contrast-layer');
  });

  it('does not flag faint-but-coloured atmosphere', () => {
    // The schema actively recommends this pattern ("tiny soft circles at low
    // alpha"); low opacity is `invisible-layer`'s axis, not this one.
    const atmosphere: SaverSpec = {
      ...base,
      background: { type: 'gradient', stops: [{ at: 0, color: '#05050a' }, { at: 1, color: '#05050a' }] },
      layers: [{
        count: 80,
        sprite: { kind: 'circle', radius: [12, 24], color: '#8fb4d8', soft: true },
        alpha: [0.15, 0.25],
        blend: 'lighter',
        motion: { type: 'drift', speed: [5, 15] },
      }],
    };
    expect(adviseSpec(atmosphere).map((w) => w.code)).not.toContain('low-contrast-layer');
  });

  it('warns on dense scenes (> 500 entities)', () => {
    const dense: SaverSpec = {
      ...base,
      layers: [{ count: 300, sprite: { kind: 'circle', radius: [1, 2], color: '#fff' }, motion: { type: 'static' } },
        { count: 250, sprite: { kind: 'circle', radius: [1, 2], color: '#fff' }, motion: { type: 'static' } }],
    };
    const w = adviseSpec(dense);
    expect(w.some((x) => x.code === 'dense-scene')).toBe(true);
  });

  it('warns on invisible layers', () => {
    const inv: SaverSpec = {
      ...base,
      layers: [{ count: 10, sprite: { kind: 'circle', radius: [0.01, 0.02], color: '#fff' }, alpha: [0.01, 0.02], motion: { type: 'static' } }],
    };
    const w = adviseSpec(inv);
    expect(w.some((x) => x.code === 'invisible-layer')).toBe(true);
  });

  it('warns on sparse scenes (coverage < 0.05%)', () => {
    const sparse: SaverSpec = {
      ...base,
      layers: [{ count: 3, sprite: { kind: 'circle', radius: [0.5, 1], color: '#fff' }, alpha: [0.1, 0.2], motion: { type: 'static' } }],
    };
    const w = adviseSpec(sparse);
    expect(w.some((x) => x.code === 'sparse-scene')).toBe(true);
  });

  it('a near-invisible textBlock does not count as coverage (sparse-scene still fires)', () => {
    // A big block would normally cover plenty of the frame (well above the
    // 0.05% sparse threshold) — but opacity 0.001 means almost nothing is
    // actually painted, so it should still read as sparse. Before the fix,
    // coverage ignored textBlock opacity and this scene registered ~4%
    // covered, well clear of sparse.
    const faded: SaverSpec = {
      ...base,
      units: undefined,
      layers: [
        { count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'textBlock', text: 'barely there', maxWidth: 0.9, fontSize: 0.1, opacity: 0.001 }, motion: { type: 'static' } },
      ],
    };
    const w = adviseSpec(faded);
    expect(w.some((x) => x.code === 'sparse-scene')).toBe(true);
  });

  it('withholds sparse-scene when the spec declares density: sparse — the emptiness is the point', () => {
    const sparse: SaverSpec = {
      ...base,
      density: 'sparse',
      layers: [{ count: 3, sprite: { kind: 'circle', radius: [0.5, 1], color: '#fff' }, alpha: [0.1, 0.2], motion: { type: 'static' } }],
    };
    const codes = adviseSpec(sparse).map((x) => x.code);
    expect(codes).not.toContain('sparse-scene');
    expect(codes).not.toContain('density-mismatch');
  });

  it('flags density-mismatch when a declared-sparse scene is actually a field', () => {
    const field: SaverSpec = {
      ...base,
      density: 'sparse',
      layers: [{ count: 200, sprite: { kind: 'circle', radius: [40, 60], color: '#fff' }, motion: { type: 'static' } }],
    };
    const w = adviseSpec(field);
    expect(w.some((x) => x.code === 'density-mismatch' && x.path === 'density')).toBe(true);
  });

  it('counts a polygon by its outline area, not its bounding square', () => {
    // A thin band's bounding square is ~20% of the frame; the band itself is ~1%.
    const band: SaverSpec = {
      ...base,
      units: 'viewport',
      density: 'sparse',
      layers: [{ count: 1, sprite: { kind: 'polygon', radius: [0.3, 0.3], color: '#fff', points: [[-1, -0.05], [1, -0.05], [1, 0.05], [-1, 0.05]] }, motion: { type: 'static' } }],
    };
    expect(adviseSpec(band, { width: 1920, height: 1080 }).map((x) => x.code)).not.toContain('density-mismatch');
  });

  it('withholds dense-scene under density: dense, and flags a dense declaration on an empty scene', () => {
    const crowd: SaverSpec = {
      ...base,
      density: 'dense',
      layers: [
        { count: 300, sprite: { kind: 'circle', radius: [2, 4], color: '#fff' }, motion: { type: 'drift', speed: [10, 30] } },
        { count: 300, sprite: { kind: 'circle', radius: [2, 4], color: '#fff' }, motion: { type: 'drift', speed: [10, 30] } },
      ],
    };
    expect(adviseSpec(crowd).map((x) => x.code)).not.toContain('dense-scene');
    const empty: SaverSpec = {
      ...base,
      density: 'dense',
      layers: [{ count: 3, sprite: { kind: 'circle', radius: [0.5, 1], color: '#fff' }, alpha: [0.1, 0.2], motion: { type: 'static' } }],
    };
    expect(adviseSpec(empty).map((x) => x.code)).toContain('density-mismatch');
  });

  it('an undeclared spec advises exactly as before', () => {
    const codes = (spec: SaverSpec): string[] => adviseSpec(spec).map((x) => x.code);
    expect(codes({ ...base, density: 'normal' })).toEqual(codes(base));
  });

  it('warns on text-heavy static specs', () => {
    const heavy: SaverSpec = {
      ...base,
      layers: [
        { count: 1, sprite: { kind: 'text', strings: ['A'] }, size: [20, 20], motion: { type: 'static' } },
        { count: 1, sprite: { kind: 'text', strings: ['B'] }, size: [20, 20], motion: { type: 'static' } },
        { count: 1, sprite: { kind: 'text', strings: ['C'] }, size: [20, 20], motion: { type: 'static' } },
        { count: 1, sprite: { kind: 'text', strings: ['D'] }, size: [20, 20], motion: { type: 'static' } },
        { count: 1, sprite: { kind: 'text', strings: ['E'] }, size: [20, 20], motion: { type: 'static' } },
      ],
    };
    const w = adviseSpec(heavy);
    expect(w.some((x) => x.code === 'text-heavy')).toBe(true);
  });

  it('warns on link starvation', () => {
    const starved: SaverSpec = {
      ...base,
      layers: [{
        count: 10,
        sprite: { kind: 'circle', radius: [5, 10], color: '#fff' },
        motion: { type: 'drift', speed: [10, 30] },
        links: { k: 4, maxDist: 1 },
      }],
    };
    const w = adviseSpec(starved);
    expect(w.some((x) => x.code === 'link-starvation')).toBe(true);
  });

  it('does not flag a bottom-anchored skyline as off-center (F20)', () => {
    // Towers along the bottom, sky deliberately empty — the vertical offset IS
    // the composition. Every composed entity comes from an edge-anchored band.
    const skyline: SaverSpec = {
      ...base,
      units: 'viewport',
      layers: [
        { key: 'towers', count: 24, region: { x: [0, 1], y: [0.62, 1] }, sprite: { kind: 'rect', width: [0.02, 0.05], aspect: [2, 5], color: '#080d16' }, motion: { type: 'static' } },
        { key: 'rain', count: 40, region: { x: [0, 1], y: [0.6, 1] }, sprite: { kind: 'streak', length: [0.01, 0.02], color: '#8fa3c8', width: 0.002 }, motion: { type: 'rise', speed: [0.1, 0.2] } },
      ],
    };
    expect(adviseSpec(skyline).map((w) => w.code)).not.toContain('off-center');
    // The same offset from a layer that merely SPAWNED low with no anchor
    // still reads as an accident.
    const accidental: SaverSpec = {
      ...skyline,
      layers: [{ key: 'blob', count: 30, region: { x: [0.3, 0.7], y: [0.75, 0.95] }, sprite: { kind: 'circle', radius: [0.01, 0.02], color: '#fff' }, motion: { type: 'drift', speed: [0.01, 0.02] } }],
    };
    expect(adviseSpec(accidental).map((w) => w.code)).toContain('off-center');
  });

  it('judges contrast against the plate under the layer, not the gradient mean (F19)', () => {
    // Near-black silhouettes in a warm bottom band: invisible against the
    // gradient's average, clearly readable against the ground they sit on.
    const silhouettes: SaverSpec = {
      ...base,
      units: 'viewport',
      background: { type: 'gradient', stops: [{ at: 0, color: '#05070d' }, { at: 0.55, color: '#0b0f1a' }, { at: 1, color: '#371a07' }] },
      layers: [
        { key: 'towers', count: 20, region: { x: [0, 1], y: [0.6, 1] }, sprite: { kind: 'rect', width: [0.02, 0.05], aspect: [2, 5], color: '#080d16' }, motion: { type: 'static' } },
      ],
    };
    expect(adviseSpec(silhouettes).map((w) => w.code)).not.toContain('low-contrast-layer');
    // Pinned in the sky instead, the same colour really does vanish.
    const lost: SaverSpec = { ...silhouettes, layers: [{ ...silhouettes.layers[0]!, region: { x: [0, 1], y: [0, 0.3] } }] };
    expect(adviseSpec(lost).map((w) => w.code)).toContain('low-contrast-layer');
  });

  it('exempts a spinning streak from streak-on-static (F34.5)', () => {
    const rotor: SaverSpec = {
      ...base,
      layers: [{ count: 1, position: { x: 0.5, y: 0.5 }, spin: 20, sprite: { kind: 'streak', length: [60, 60], color: '#fff', width: 2 }, motion: { type: 'static' } }],
    };
    expect(adviseSpec(rotor).map((w) => w.code)).not.toContain('streak-on-static');
    const plain: SaverSpec = { ...rotor, layers: [{ ...rotor.layers[0]!, spin: undefined }] };
    expect(adviseSpec(plain).map((w) => w.code)).toContain('streak-on-static');
  });

  it('counts every part of a blended drawing as its own layer of light (F173)', () => {
    // The parts of one drawing composite one at a time under the layer's blend, so four full-frame washes are four frames of light.
    const wash = (n: number, blend: 'screen' | undefined): SaverSpec => ({
      ...base,
      units: 'viewport',
      layers: [{ count: 1, blend, alpha: [0.4, 0.4], position: { x: 0.5, y: 0.5 }, sprite: { kind: 'polygon', radius: [0.5, 0.5], span: 'screen', parts: Array.from({ length: n }, () => ({ path: 'M -1 -1 L 1 -1 L 1 1 L -1 1 Z', color: '#8060ff' })) }, motion: { type: 'static' } }],
    });
    const saturates = (s: SaverSpec): boolean => adviseSpec(s).some((w) => w.code === 'additive-saturation');
    expect(saturates(wash(4, 'screen'))).toBe(true);
    expect(saturates(wash(2, 'screen'))).toBe(false); // 0.8 of a frame
    expect(saturates(wash(4, undefined))).toBe(false); // painted over, not added
  });

  it('counts a heavy drawing once only while the canvas draws it from its bitmap (F173)', () => {
    const edge = (n: number): string => `M -1 -1 ${Array.from({ length: n }, (_, i) => `L ${(-1 + (2 * (i + 1)) / n).toFixed(4)} ${i % 2 ? -1 : -0.98}`).join(' ')} L 1 1 L -1 1 Z`; // ragged: points along a straight line are dropped
    const washes = (points: number, keys?: TimelineKey[]): SaverSpec => ({
      ...base,
      units: 'viewport',
      layers: [{ key: 'wash', count: 1, blend: 'screen', alpha: [0.4, 0.4], position: { x: 0.5, y: 0.5 }, sprite: { kind: 'polygon', radius: [0.5, 0.5], span: 'screen', parts: Array.from({ length: 4 }, () => ({ path: edge(points), color: '#8060ff' })) }, motion: { type: 'static' } }],
      ...(keys ? { timeline: { loop: true, duration: 20000, keys } } : {}),
    });
    const saturates = (s: SaverSpec, viewport?: { width: number; height: number }): boolean => adviseSpec(s, viewport).some((w) => w.code === 'additive-saturation');
    expect(saturates(washes(900))).toBe(false); // about 3,600 points over a 1080p frame: one picture
    expect(saturates(washes(100))).toBe(true); // about 400: too sparse for a bitmap that size
    expect(saturates(washes(100), { width: 480, height: 270 })).toBe(true); // the wall's answer, at any preview size
    // Mostly below the frame, it lights only what shows.
    const low = washes(100);
    low.layers[0]!.position = { x: 0.5, y: 1.4 };
    expect(saturates(low)).toBe(false);
    // Wide lines whose centre is just below the frame still light its foot with half their width.
    const lines = washes(100);
    lines.layers[0] = { ...lines.layers[0]!, alpha: [1, 1], position: { x: 0.5, y: 1.05 }, sprite: { kind: 'polygon', radius: [0.5, 0.5], parts: Array.from({ length: 12 }, () => ({ path: 'M -1 0 L 1 0', fill: false, stroke: { color: '#8060ff', width: 1 } })) } };
    expect(saturates(lines)).toBe(true);
    // Gliding, it is painted part by part however heavy it is.
    expect(saturates(washes(900, [{ t: 0, path: 'wash.sprite.parts.0.color', value: '#6040ff', dur: 10000 }, { t: 10000, path: 'wash.sprite.parts.0.color', value: '#8060ff', dur: 10000 }]))).toBe(true);
  });

  it('warns when additive layers stack past the saturation ceiling (F35)', () => {
    // The stack the analytic model rated healthy: 250 large bright "lighter"
    // discs that clip to white on a real canvas.
    const blown: SaverSpec = {
      ...base,
      units: 'viewport',
      layers: [
        { count: 150, blend: 'lighter', alpha: [0.6, 0.9], sprite: { kind: 'circle', radius: [0.05, 0.1], color: '#ffffff', soft: true }, motion: { type: 'drift', speed: [0.01, 0.02] } },
        { count: 100, blend: 'lighter', alpha: [0.6, 0.9], sprite: { kind: 'circle', radius: [0.05, 0.1], color: '#fff5dd', soft: true }, motion: { type: 'drift', speed: [0.01, 0.02] } },
      ],
    };
    expect(adviseSpec(blown).map((w) => w.code)).toContain('additive-saturation');
    // The recommended atmosphere ("80 tiny soft circles at alpha 0.2") is fine.
    const atmosphere: SaverSpec = {
      ...blown,
      layers: [{ count: 80, blend: 'lighter', alpha: [0.15, 0.25], sprite: { kind: 'circle', radius: [0.01, 0.02], color: '#ffffff', soft: true }, motion: { type: 'drift', speed: [0.01, 0.02] } }],
    };
    expect(adviseSpec(atmosphere).map((w) => w.code)).not.toContain('additive-saturation');
  });

  it('warns on uniform motion', () => {
    const uniform: SaverSpec = {
      ...base,
      layers: [{
        count: 20,
        sprite: { kind: 'circle', radius: [5, 10], color: '#fff' },
        motion: { type: 'drift', speed: [100, 100] },
      }],
    };
    const w = adviseSpec(uniform);
    expect(w.some((x) => x.code === 'uniform-motion')).toBe(true);
  });
});

describe('adviseSpec — spatial text (#44)', () => {
  const vp: SaverSpec = { ...base, units: 'viewport', layers: [] };
  const block = (text: string, x: number, y: number, extra: Partial<Extract<SaverSpec['layers'][number]['sprite'], { kind: 'textBlock' }>> = {}, key?: string) => ({
    key,
    count: 1,
    sprite: { kind: 'textBlock' as const, text, maxWidth: 0.4, fontSize: 0.05, ...extra },
    motion: { type: 'static' as const },
    position: { x, y },
  });

  it('warns when a textBlock runs off the right edge', () => {
    const w = adviseSpec({ ...vp, layers: [block('A caption that is far too wide for where it sits', 0.85, 0.5)] });
    const off = w.find((x) => x.code === 'text-off-screen');
    expect(off).toBeDefined();
    expect(off!.path).toBe('layers[0]');
    expect(off!.message).toMatch(/right edge/);
  });

  it('warns when a textBlock runs off the bottom edge', () => {
    const w = adviseSpec({ ...vp, layers: [block('one\ntwo\nthree\nfour\nfive', 0.1, 0.9)] });
    expect(w.find((x) => x.code === 'text-off-screen')!.message).toMatch(/bottom edge/);
  });

  it('does not flag a block that fits', () => {
    // position.x is a fraction of width (0.5·1920 = 960 px); maxWidth is a
    // fraction of min(w,h) (0.4·1080 = 432 px) — the box ends at 1392 of 1920.
    expect(adviseSpec({ ...vp, layers: [block('Fits comfortably here', 0.5, 0.5)] }).filter((x) => x.code === 'text-off-screen')).toEqual([]);
  });

  it('warns when two static text layers paint over each other, once per pair', () => {
    const w = adviseSpec({
      ...vp,
      layers: [block('Title of the talk', 0.1, 0.3, {}, 'title'), block('Body copy under it', 0.1, 0.3, {}, 'body')],
    });
    const overlaps = w.filter((x) => x.code === 'text-overlap');
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]!.path).toBe('layers[0]');
    expect(overlaps[0]!.message).toMatch(/`title` and `body`/);
  });

  it('does not flag stacked blocks that clear each other', () => {
    const w = adviseSpec({
      ...vp,
      layers: [block('Title of the talk', 0.1, 0.2, {}, 'title'), block('Body copy under it', 0.1, 0.4, {}, 'body')],
    });
    expect(w.filter((x) => x.code === 'text-overlap')).toEqual([]);
  });

  it('judges plain text sprites too — align/baseline move the anchor, maxWidth caps the box', () => {
    const rightAligned: SaverSpec = {
      ...vp,
      layers: [
        // Left-aligned at x 0.98: the whole string hangs off the right edge.
        { count: 1, sprite: { kind: 'text', strings: ['TELEMETRY NOMINAL'], font: 'bold 40px monospace', align: 'left' }, motion: { type: 'static' }, position: { x: 0.98, y: 0.5 } },
        // Right-aligned at the same spot: fits.
        { count: 1, sprite: { kind: 'text', strings: ['TELEMETRY NOMINAL'], font: 'bold 40px monospace', align: 'right' }, motion: { type: 'static' }, position: { x: 0.98, y: 0.7 } },
        // Left-aligned but squeezed by maxWidth: fits.
        { count: 1, sprite: { kind: 'text', strings: ['TELEMETRY NOMINAL'], font: 'bold 40px monospace', align: 'left', maxWidth: 0.02 }, motion: { type: 'static' }, position: { x: 0.98, y: 0.9 } },
      ],
    };
    const off = adviseSpec(rightAligned).filter((x) => x.code === 'text-off-screen');
    expect(off.map((x) => x.path)).toEqual(['layers[0]']);
  });

  it('ignores moving text — it has no fixed box to judge', () => {
    const w = adviseSpec({
      ...vp,
      layers: [
        { count: 1, sprite: { kind: 'textBlock', text: 'A caption that is far too wide for where it sits', maxWidth: 0.4, fontSize: 0.05 }, motion: { type: 'drift', speed: [0.01, 0.02] }, region: { x: [0.9, 0.95] } },
      ],
    });
    expect(w.filter((x) => x.code === 'text-off-screen' || x.code === 'text-overlap')).toEqual([]);
  });
});

describe("adviseSpec — legibility, opt-in by role: 'read' (#59, plan 1e)", () => {
  const vp: SaverSpec = { ...base, units: 'viewport', layers: [] };
  type TextBlockSprite = Extract<SaverSpec['layers'][number]['sprite'], { kind: 'textBlock' }>;
  const block = (text: string, x: number, y: number, extra: Partial<TextBlockSprite> = {}, key?: string): SaverSpec['layers'][number] => ({
    key,
    count: 1,
    sprite: { kind: 'textBlock', text, maxWidth: 0.4, fontSize: 0.05, ...extra },
    motion: { type: 'static' },
    position: { x, y },
  });
  const LEGIBILITY_CODES = new Set(['text-legibility', 'text-safe-area']);
  const legibility = (spec: SaverSpec, viewport?: { width: number; height: number }) =>
    adviseSpec(spec, viewport).filter((w) => LEGIBILITY_CODES.has(w.code));

  /** Every text layer given `role`, or stripped of it. */
  const withRole = (spec: SaverSpec, role: 'read' | 'atmosphere' | undefined): SaverSpec => ({
    ...spec,
    layers: spec.layers.map((l) => {
      if (l.sprite.kind !== 'text' && l.sprite.kind !== 'textBlock') return l;
      const sprite = { ...l.sprite } as Record<string, unknown>;
      if (role === undefined) delete sprite.role;
      else sprite.role = role;
      return { ...l, sprite: sprite as SaverSpec['layers'][number]['sprite'] };
    }),
  });

  const loadFixture = (name: string): IdleSequence =>
    JSON.parse(readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}.sequence.json`, import.meta.url)), 'utf8')) as IdleSequence;

  it('role absent (or atmosphere) ⇒ adviseSpec output is identical for every fixture, and the legibility codes never fire', () => {
    // The shipped examples plus every segment of the two stored sequences:
    // the widest set of real text layouts in the repo. `dev-dashboard` puts
    // labels at x 0.035 and paints them at ~2.6:1 on purpose; both advisories
    // would fire on it if they were not gated behind the declaration.
    const fixtures: SaverSpec[] = [
      ...EXAMPLE_SPECS,
      ...loadFixture('deck').segments.map((s) => s.scene),
      ...loadFixture('snow-white').segments.map((s) => s.scene),
    ];
    expect(fixtures.length).toBeGreaterThan(20);
    for (const spec of fixtures) {
      const today = adviseSpec(withRole(spec, undefined));
      expect(adviseSpec(spec), spec.id).toEqual(today);
      expect(adviseSpec(withRole(spec, 'atmosphere')), spec.id).toEqual(today);
      // The caption flavour of text-safe-area judges undeclared long text; only the declared one is opt-in.
      expect(today.filter((w) => LEGIBILITY_CODES.has(w.code) && !w.message.includes("without role: 'read'")), spec.id).toEqual([]);
    }
  });

  it('the shipped lobby-talk example declares role: read on every text layer and has zero advisories, landscape and portrait', () => {
    const roles = LOBBY_TALK_SPEC.layers
      .filter((l) => l.sprite.kind === 'text' || l.sprite.kind === 'textBlock')
      .map((l) => (l.sprite as { role?: string }).role);
    expect(roles.length).toBeGreaterThanOrEqual(3);
    expect(roles.every((r) => r === 'read')).toBe(true);
    expect(adviseSpec(LOBBY_TALK_SPEC)).toEqual([]);
    expect(adviseSpec(LOBBY_TALK_SPEC, { width: 1080, height: 1920 })).toEqual([]);
  });

  it("role: 'read' on dim text fires text-legibility with the measured ratio; the same text undeclared is silent", () => {
    const dim: SaverSpec = {
      ...vp,
      background: { type: 'solid', color: '#0a0d18' },
      layers: [block('Quarterly adoption', 0.3, 0.4, { color: '#3a4a5c' }, 'label')],
    };
    expect(legibility(dim)).toEqual([]);
    const read = withRole(dim, 'read');
    const w = legibility(read);
    expect(w.map((x) => x.code)).toEqual(['text-legibility']);
    expect(w[0]!.path).toBe('layers[0].sprite');
    // #3a4a5c on #0a0d18 is ~2.1:1 — the message carries the number.
    expect(w[0]!.message).toMatch(/`label`.*reads at 2\.1:1 against the background at the box centre/);
    expect(w[0]!.message).toMatch(/below 4\.5:1/);
    expect(w[0]!.message).not.toMatch(/contrast/i);
    expect(w[0]!.code).not.toMatch(/contrast/i);
    // Bright text on the same ground clears the floor.
    expect(legibility({ ...read, layers: [block('Quarterly adoption', 0.3, 0.4, { color: '#f2f4f8', role: 'read' })] })).toEqual([]);
  });

  it('samples the background at the box centre — a gradient can pass at the top and fail at the bottom', () => {
    const graded: SaverSpec = {
      ...vp,
      background: { type: 'gradient', stops: [{ at: 0, color: '#05050a' }, { at: 1, color: '#c8d0dc' }] },
      layers: [
        block('Top line', 0.3, 0.05, { color: '#d8e0ea', role: 'read' }, 'top'),
        block('Bottom line', 0.3, 0.85, { color: '#d8e0ea', role: 'read' }, 'bottom'),
      ],
    };
    const codes = adviseSpec(graded).filter((w) => w.code === 'text-legibility').map((w) => w.message);
    expect(codes).toHaveLength(1);
    expect(codes[0]).toMatch(/`bottom`/);
  });

  it("a field background samples opts.backgroundSeed, not opts.seed — the seed a sequence's inkOverBed advisory needs", () => {
    // scale 8 / octaves 1 at (0.5, 0.5): seed 2 reads near-white, seed 6 near-black
    // (picked empirically — any pair with a legible/illegible split would do).
    const fieldSpec: SaverSpec = {
      ...vp,
      background: { type: 'field', scale: 8, octaves: 1, bands: ['#000000', '#ffffff'] },
      layers: [block('Caption', 0.5, 0.5, { color: '#808080', role: 'read', anchor: 'center' })],
    };
    const asIfBackgroundSeeded = (seed: number, backgroundSeed: number) =>
      adviseSpec(fieldSpec, { width: 1920, height: 1080 }, { seed, backgroundSeed }).filter((w) => LEGIBILITY_CODES.has(w.code));
    // seed varies, backgroundSeed fixed ⇒ same ground (only the background changed methods).
    expect(asIfBackgroundSeeded(1, 2)).toEqual(asIfBackgroundSeeded(99, 2));
    // backgroundSeed varies ⇒ different ground (2 reads white, 6 reads black at this point).
    expect(asIfBackgroundSeeded(1, 2)).not.toEqual(asIfBackgroundSeeded(1, 6));
    // Omitting backgroundSeed falls back to seed, unchanged for every caller
    // with one scene and one seed (every caller but a sequence's inkOverBed).
    // Passes `seed` explicitly (backgroundSeed omitted) so the fallback
    // itself is exercised, not just `spec.seed ?? 42` coincidentally landing
    // on the same value as an all-defaults call would.
    expect(adviseSpec(fieldSpec, { width: 1920, height: 1080 }, { seed: 42 }).filter((w) => LEGIBILITY_CODES.has(w.code)))
      .toEqual(asIfBackgroundSeeded(42, 42));
  });

  it('judges against the brightest additive layer that can sit under a line, at its peak pulse', () => {
    // Bright text on a dark plate: fine on its own. A big static `lighter`
    // glow parked under it, pulsing up to alpha 0.95, lifts the plate until
    // the text no longer reads — the ratio in the message is the lit one.
    const text = block('Signal locked', 0.5, 0.5, { color: '#e6e8ef', role: 'read', anchor: 'center' }, 'caption');
    const glow = (extra: Partial<SaverSpec['layers'][number]> = {}): SaverSpec['layers'][number] => ({
      key: 'glow',
      count: 1,
      sprite: { kind: 'circle', radius: [0.3, 0.3], color: '#ffffff', soft: true },
      alpha: [0.8, 0.8],
      pulse: { amp: 0.15, period: 4000 },
      blend: 'lighter',
      motion: { type: 'static' },
      position: { x: 0.5, y: 0.5 },
      ...extra,
    });
    const clear: SaverSpec = { ...vp, background: { type: 'solid', color: '#05050a' }, layers: [text] };
    expect(legibility(clear)).toEqual([]);

    const lit: SaverSpec = { ...clear, layers: [glow(), text] };
    const w = legibility(lit);
    expect(w.map((x) => x.code)).toEqual(['text-legibility']);
    expect(w[0]!.message).toMatch(/under `glow` at its brightest/);
    // The ground ratio is reported alongside and is still fine.
    expect(w[0]!.message).toMatch(/reads at 1[5-9]\.\d:1 against the background/);

    // The same glow parked far from the text does not reach it.
    expect(legibility({ ...clear, layers: [glow({ position: { x: 0.05, y: 0.05 }, sprite: { kind: 'circle', radius: [0.04, 0.04], color: '#ffffff', soft: true } }), text] })).toEqual([]);
    // A travelling glow can be anywhere — it counts.
    expect(legibility({ ...clear, layers: [glow({ position: undefined, motion: { type: 'wander', speed: [0.01, 0.02] } }), text] }).map((x) => x.code)).toEqual(['text-legibility']);
    // Dust smaller than a glyph cannot wash out a line, however bright.
    expect(legibility({ ...clear, layers: [glow({ position: undefined, count: 60, sprite: { kind: 'circle', radius: [0.001, 0.002], color: '#ffffff', soft: true }, motion: { type: 'wander', speed: [0.01, 0.02] } }), text] })).toEqual([]);
    // Source-over paint is not additive — it is the ground's job to be judged, not a layer's.
    expect(legibility({ ...clear, layers: [glow({ blend: undefined }), text] })).toEqual([]);
  });

  it("emit's on/off envelope does not zero the text's own alpha — a bright emitting label still clears the floor", () => {
    // A `role: 'read'` layer that also declares `emit` is closed at t = 0;
    // sampling `alphaAt(e, 0)` there would collapse the ink to the ground and
    // always fire, regardless of colour. The measured alpha must come from
    // the layer's base/pulse, not the emit window.
    const emitting: SaverSpec = {
      ...vp,
      background: { type: 'solid', color: '#05050a' },
      layers: [{ ...block('Standby', 0.3, 0.4, { color: '#f2f4f8', role: 'read' }), emit: { every: 4000, life: 400 } }],
    };
    expect(legibility(emitting)).toEqual([]);
  });

  it("measures a role: 'read' layer at what it actually paints — a textBlock's own low opacity, or a low-alpha layer, cannot hide behind an unmeasured alpha", () => {
    const lowOpacity: SaverSpec = {
      ...vp,
      background: { type: 'solid', color: '#05050a' },
      layers: [block('Standby', 0.3, 0.4, { color: '#f2f4f8', role: 'read', opacity: 0.05 })],
    };
    expect(legibility(lowOpacity).map((x) => x.code)).toEqual(['text-legibility']);

    const lowLayerAlpha: SaverSpec = {
      ...vp,
      background: { type: 'solid', color: '#05050a' },
      layers: [{ ...block('Standby', 0.3, 0.4, { color: '#f2f4f8', role: 'read' }), alpha: [0.05, 0.05] }],
    };
    expect(legibility(lowLayerAlpha).map((x) => x.code)).toEqual(['text-legibility']);

    // Full opacity/alpha still clears the floor against the same ground.
    expect(legibility({ ...lowOpacity, layers: [block('Standby', 0.3, 0.4, { color: '#f2f4f8', role: 'read' })] })).toEqual([]);
  });

  it('composites the text at its own layer blend, not always source-over', () => {
    // Same ground, ink and alpha: additive lifts clear of the floor while
    // source-over does not — a regression to always-source-over would flip
    // the additive case to fire too, so this fails loudly if that branch
    // stops being exercised.
    const additive: SaverSpec = {
      ...vp,
      background: { type: 'solid', color: '#505050' },
      layers: [{ ...block('Standby', 0.3, 0.4, { color: '#ffffff', role: 'read' }), blend: 'lighter', alpha: [0.5, 0.5] }],
    };
    expect(legibility(additive)).toEqual([]);

    const sourceOver: SaverSpec = {
      ...vp,
      background: { type: 'solid', color: '#505050' },
      layers: [{ ...block('Standby', 0.3, 0.4, { color: '#ffffff', role: 'read' }), alpha: [0.5, 0.5] }],
    };
    expect(legibility(sourceOver).map((x) => x.code)).toEqual(['text-legibility']);

    // Same story for `multiply`: mid-tone ink darkens the ground more than a
    // plain source-over blend would, crossing the floor in the other direction.
    const multiply: SaverSpec = {
      ...vp,
      background: { type: 'solid', color: '#b4b4b4' },
      layers: [{ ...block('Standby', 0.3, 0.4, { color: '#464646', role: 'read' }), blend: 'multiply', alpha: [0.9, 0.9] }],
    };
    expect(legibility(multiply)).toEqual([]);

    const multiplyAsSourceOver: SaverSpec = {
      ...vp,
      background: { type: 'solid', color: '#b4b4b4' },
      layers: [{ ...block('Standby', 0.3, 0.4, { color: '#464646', role: 'read' }), alpha: [0.9, 0.9] }],
    };
    expect(legibility(multiplyAsSourceOver).map((x) => x.code)).toEqual(['text-legibility']);
  });

  it("text at x: 0.02 fires text-safe-area (with its box) only under role: 'read'", () => {
    const edge: SaverSpec = { ...vp, layers: [block('Fine print', 0.02, 0.5, { color: '#ffffff' }, 'fine')] };
    expect(legibility(edge)).toEqual([]);
    const w = legibility(withRole(edge, 'read'));
    expect(w.map((x) => x.code)).toEqual(['text-safe-area']);
    expect(w[0]!.path).toBe('layers[0]');
    expect(w[0]!.message).toMatch(/within 5% of the left edge at 1920×1080/);
    expect(w[0]!.boxes).toHaveLength(1);
    const b = w[0]!.boxes![0]!;
    expect(b.x).toBeCloseTo(0.02, 3);
    expect(b.w).toBeGreaterThan(0);
    expect(b.y).toBeCloseTo(0.5, 3);
    // Two edges name both; a list's whole extent is judged.
    const corner = legibility({ ...vp, layers: [block('Corner', 0.01, 0.97, { color: '#ffffff', role: 'read' })] });
    expect(corner.find((x) => x.code === 'text-safe-area')!.message).toMatch(/left and bottom edges/);
  });

  it('text-overlap carries both boxes in viewport fractions for every fire, role or not; the message is unchanged', () => {
    const w = adviseSpec({
      ...vp,
      layers: [block('Title of the talk', 0.1, 0.3, {}, 'title'), block('Body copy under it', 0.1, 0.3, {}, 'body')],
    });
    const overlaps = w.filter((x) => x.code === 'text-overlap');
    expect(overlaps).toHaveLength(1);
    const o = overlaps[0]!;
    expect(o.message).toMatch(/`title` and `body` text boxes overlap \(~\d+% of the smaller one\) — they will paint over each other; move one or shrink it/);
    expect(o.boxes).toHaveLength(2);
    for (const b of o.boxes!) {
      expect(b.x).toBeCloseTo(0.1, 3);
      expect(b.y).toBeCloseTo(0.3, 3);
      expect(b.w).toBeGreaterThan(0);
      expect(b.w).toBeLessThan(1);
      expect(b.h).toBeGreaterThan(0);
      expect(b.h).toBeLessThan(1);
    }
    // Same fire, same boxes when both layers declare they must be read.
    const declared = adviseSpec({
      ...vp,
      layers: [block('Title of the talk', 0.1, 0.3, { role: 'read' }, 'title'), block('Body copy under it', 0.1, 0.3, { role: 'read' }, 'body')],
    }).filter((x) => x.code === 'text-overlap');
    expect(declared[0]!.boxes).toEqual(o.boxes);
    // Text declared as texture is never judged for overlap (F146, X807).
    const texture = adviseSpec({
      ...vp,
      layers: [block('Title of the talk', 0.1, 0.3, { role: 'read' }, 'title'), block('Body copy under it', 0.1, 0.3, { role: 'atmosphere' }, 'body')],
    }).filter((x) => x.code === 'text-overlap');
    expect(texture).toEqual([]);
  });

  it('a list of text sprites is judged per row, worst row wins, one advisory per layer', () => {
    const rows: SaverSpec = {
      ...vp,
      background: { type: 'gradient', stops: [{ at: 0, color: '#05050a' }, { at: 1, color: '#b0b8c4' }] },
      layers: [{
        key: 'labels',
        count: 4,
        sprite: { kind: 'text', strings: ['One', 'Two', 'Three', 'Four'], color: '#c8d0dc', align: 'left', role: 'read' },
        size: [0.03, 0.03],
        motion: { type: 'static' },
        position: { x: 0.2, y: 0.2 },
        layout: { type: 'list', gap: 0.2 },
      }],
    };
    const w = legibility(rows);
    expect(w.map((x) => x.code)).toEqual(['text-legibility']);
    expect(w[0]!.message).toMatch(/`labels`/);
  });
});

describe('describeScene', () => {
  it('returns snapshots at requested time values', () => {
    const desc = describeScene(base, { times: [0, 3000] });
    expect(desc.snapshots).toHaveLength(2);
    expect(desc.snapshots[0]!.t).toBe(0);
    expect(desc.snapshots[1]!.t).toBe(3000);
  });

  it('reports layer count matching spec', () => {
    const desc = describeScene(base, { times: [0] });
    expect(desc.snapshots[0]!.layers[0]!.count).toBe(20);
  });

  it('scales count with viewport for viewport-unit specs', () => {
    const vpSpec: SaverSpec = {
      ...base,
      units: 'viewport',
      layers: [{ count: 100, sprite: { kind: 'circle', radius: [0.01, 0.02], color: '#fff' }, motion: { type: 'drift', speed: [0.05, 0.1] } }],
    };
    const small = describeScene(vpSpec, { viewport: { width: 540, height: 540 }, times: [0] });
    const large = describeScene(vpSpec, { viewport: { width: 2160, height: 2160 }, times: [0] });
    expect(small.snapshots[0]!.layers[0]!.count).toBe(50);
    expect(large.snapshots[0]!.layers[0]!.count).toBe(200);
  });

  it('counts a chain that omits k and maxDist as the chain itself (X541)', () => {
    const chain: SaverSpec = {
      ...base,
      units: 'viewport',
      layers: [{
        count: 12,
        sprite: { kind: 'circle', radius: [0.01, 0.02], color: '#fff' },
        motion: { type: 'drift', speed: [0.01, 0.02] },
        links: { mode: 'chain', closed: true },
      }],
    };
    const layer = describeScene(chain, { times: [0] }).snapshots[0]!.layers[0]!;
    expect(layer.linksDrawn).toBe(12);
    expect(layer.linksExpected).toBe(12);
    expect(layer.connectedComponents).toBe(1);
    expect(layer.isolatedNodes).toBe(0);
    expect(adviseSpec(chain).some((w) => w.code === 'link-starvation')).toBe(false);
  });

  it('reports link connectivity for link layers', () => {
    const linked: SaverSpec = {
      ...base,
      units: 'viewport',
      layers: [{
        count: 30,
        sprite: { kind: 'circle', radius: [0.01, 0.02], color: '#fff' },
        motion: { type: 'drift', speed: [0.01, 0.02] },
        links: { k: 3, maxDist: 0.3 },
      }],
    };
    const desc = describeScene(linked, { times: [0] });
    const layer = desc.snapshots[0]!.layers[0]!;
    expect(layer.linksDrawn).toBeGreaterThan(0);
    expect(layer.linksExpected).toBeGreaterThan(0);
    expect(layer.connectedComponents).toBeGreaterThan(0);
    expect(layer.isolatedNodes).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// adviseSequence
// ---------------------------------------------------------------------------

describe('adviseSequence', () => {
  const scene: SaverSpec = {
    schemaVersion: 1,
    id: 'seq-adv',
    label: 'Seq Advise',
    background: { type: 'solid', color: '#111111' },
    layers: [{ count: 3, sprite: { kind: 'circle', radius: [5, 10], color: '#ffffff' }, motion: { type: 'static' } }],
  };

  function mkSeq(overrides: Partial<IdleSequence> = {}): IdleSequence {
    return {
      format: 'idle-sequence',
      schemaVersion: 1,
      id: 'adv-test',
      label: 'Advise Test',
      seed: 1,
      loop: false,
      segments: [
        { key: 'a', scene, duration: 5000 },
        { key: 'b', scene, duration: 5000 },
      ],
      ...overrides,
    };
  }

  it('returns no warnings for structurally identical segments', () => {
    const warnings = adviseSequence(mkSeq());
    expect(warnings.filter((w) => w.code === 'boundary-luminance-jump')).toHaveLength(0);
  });

  it('fade-degrades-on-low-tier: once per sequence when any fade is declared, never for cut/morph (1c)', () => {
    const fades = adviseSequence(mkSeq({
      segments: [
        { key: 'a', scene, duration: 5000, transition: { type: 'fade', dur: 800 } },
        { key: 'b', scene, duration: 5000, transition: { type: 'fade', dur: 800 } },
        { key: 'c', scene, duration: 5000 },
      ],
    })).filter((w) => w.code === 'fade-degrades-on-low-tier');
    expect(fades).toHaveLength(1);
    expect(fades[0]!.path).toBe('segments[0].transition');
    expect(fades[0]!.message).toMatch(/^informational: 2 fade transitions/);
    for (const transition of [{ type: 'cut' } as const, { type: 'morph', dur: 800 } as const, undefined]) {
      const w = adviseSequence(mkSeq({ segments: [{ key: 'a', scene, duration: 5000, transition }, { key: 'b', scene, duration: 5000 }] }));
      expect(w.filter((x) => x.code === 'fade-degrades-on-low-tier')).toHaveLength(0);
    }
  });

  it('fade-degrades-on-low-tier: not raised for a fade on the last segment without loop (it never runs)', () => {
    const w = adviseSequence(mkSeq({
      loop: false,
      segments: [
        { key: 'a', scene, duration: 5000 },
        { key: 'b', scene, duration: 5000, transition: { type: 'fade', dur: 800 } },
      ],
    })).filter((x) => x.code === 'fade-degrades-on-low-tier');
    expect(w).toHaveLength(0);
  });

  it("fade-degrades-on-low-tier: raised for the last segment's fade under loop (it's the wrap's transition)", () => {
    const w = adviseSequence(mkSeq({
      loop: true,
      segments: [
        { key: 'a', scene, duration: 5000 },
        { key: 'b', scene, duration: 5000, transition: { type: 'fade', dur: 800 } },
      ],
    })).filter((x) => x.code === 'fade-degrades-on-low-tier');
    expect(w).toHaveLength(1);
    expect(w[0]!.path).toBe('segments[1].transition');
  });

  it('warns on large luminance jump at boundary', () => {
    const dark: SaverSpec = { ...scene, background: { type: 'solid', color: '#000000' } };
    const bright: SaverSpec = { ...scene, background: { type: 'solid', color: '#ffffff' } };
    const warnings = adviseSequence(mkSeq({
      segments: [
        { key: 'a', scene: dark, duration: 5000 },
        { key: 'b', scene: bright, duration: 5000 },
      ],
    }));
    expect(warnings.some((w) => w.code === 'boundary-luminance-jump')).toBe(true);
  });

  it('does not warn on a luminance jump the outgoing segment declares a fade across (the documented remedy)', () => {
    const dark: SaverSpec = { ...scene, background: { type: 'solid', color: '#000000' } };
    const bright: SaverSpec = { ...scene, background: { type: 'solid', color: '#ffffff' } };
    const jumps = (transition?: IdleSequence['segments'][number]['transition']): number => adviseSequence(mkSeq({
      segments: [
        { key: 'a', scene: dark, duration: 5000, transition },
        { key: 'b', scene: bright, duration: 5000 },
      ],
    })).filter((w) => w.code === 'boundary-luminance-jump').length;
    expect(jumps({ type: 'fade', dur: 800 })).toBe(0);
    expect(jumps({ type: 'cut' })).toBe(1);
    // The fade belongs to the outgoing segment: one declared on the incoming
    // side governs the next boundary, not this one.
    const w = adviseSequence(mkSeq({
      segments: [
        { key: 'a', scene: dark, duration: 5000 },
        { key: 'b', scene: bright, duration: 5000, transition: { type: 'fade', dur: 800 } },
        { key: 'c', scene: dark, duration: 5000 },
      ],
    })).filter((x) => x.code === 'boundary-luminance-jump');
    expect(w.map((x) => x.path)).toEqual(['segments[0]']);
    expect(w[0]!.message).toMatch(/type: 'fade'/);
  });

  it('warns on morph structural mismatch', () => {
    const diffScene: SaverSpec = {
      ...scene,
      layers: [{ count: 10, sprite: { kind: 'emoji', glyphs: ['🔴'] }, motion: { type: 'static' } }],
    };
    const warnings = adviseSequence(mkSeq({
      segments: [
        { key: 'a', scene, duration: 5000, transition: { type: 'morph', dur: 1000 } },
        { key: 'b', scene: diffScene, duration: 5000 },
      ],
    }));
    expect(warnings.some((w) => w.code === 'morph-structural-mismatch')).toBe(true);
  });

  it('warns morph-nothing-morphable for text-only twins, and only then', () => {
    const caption = (text: string, color: string): SaverSpec => ({
      ...scene,
      units: undefined,
      layers: [{
        count: 1,
        sprite: { kind: 'textBlock', text, maxWidth: 0.6, fontSize: 0.04, color },
        motion: { type: 'static' },
        position: { x: 0.2, y: 0.2 },
      }],
    });
    const morph = (a: SaverSpec, b: SaverSpec, type: 'morph' | 'cut' = 'morph') => adviseSequence(mkSeq({
      segments: [
        { key: 'a', scene: a, duration: 5000, transition: type === 'morph' ? { type, dur: 1000 } : { type } },
        { key: 'b', scene: b, duration: 5000 },
      ],
    })).filter((w) => w.code === 'morph-nothing-morphable');

    expect(morph(caption('Act I', '#e6e8ef'), caption('Act II', '#e6e8ef'))).toHaveLength(1);
    expect(morph(caption('Act I', '#e6e8ef'), caption('Act II', '#808080'))).toHaveLength(0);
    expect(morph(caption('Act I', '#e6e8ef'), caption('Act II', '#e6e8ef'), 'cut')).toHaveLength(0);
  });

  it('propagates per-segment advisories', () => {
    const camoScene: SaverSpec = {
      ...scene,
      background: { type: 'solid', color: '#ffffff' },
      layers: [{ count: 5, sprite: { kind: 'circle', radius: [5, 10], color: '#ffffff' }, motion: { type: 'static' } }],
    };
    const warnings = adviseSequence(mkSeq({
      segments: [{ key: 'a', scene: camoScene, duration: 5000 }],
    }));
    expect(warnings.some((w) => w.path.startsWith('segments[0].scene.'))).toBe(true);
  });
});

describe('layout-text-overlap: list / table cells narrower than their labels (X214)', () => {
  const table = (gap: number | { x?: number; y?: number }, type: 'table' | 'list' = 'table'): SaverSpec => ({
    schemaVersion: 1,
    id: 'tbl',
    label: 'Table',
    background: { type: 'solid', color: '#101018' },
    layers: [{
      key: 'labels',
      count: 3,
      sprite: { kind: 'text', strings: ['Temperature', 'Humidity', 'Pressure'], color: '#e6e8ef' },
      size: [0.03, 0.03],
      motion: { type: 'static' },
      position: { x: 0.5, y: 0.5 },
      layout: type === 'table' ? { type: 'table', columns: 3, gap } : { type: 'list', gap: gap as number },
    }],
  });
  const vp = { width: 1600, height: 900 };

  it('warns when the column pitch (`gap`) is narrower than the labels, and says what gap clears them', () => {
    const w = adviseSpec(table(0.1), vp).filter((x) => x.code === 'layout-text-overlap');
    expect(w).toHaveLength(1);
    expect(w[0]!.path).toBe('layers[0].layout.gap');
    expect(w[0]!.message).toMatch(/`labels`/);
    expect(w[0]!.message).toMatch(/pitch/);
    // The suggested gap really clears the labels.
    const suggested = Number(/gap(?:\.x)? to ≥ ([0-9.]+)/.exec(w[0]!.message)![1]);
    expect(suggested).toBeGreaterThan(0.1);
    expect(adviseSpec(table({ x: suggested, y: 0.06 }), vp).filter((x) => x.code === 'layout-text-overlap')).toEqual([]);
  });

  it('is silent when the cells clear each other, and for a list whose rows clear', () => {
    expect(adviseSpec(table(0.3), vp).filter((x) => x.code === 'layout-text-overlap')).toEqual([]);
    expect(adviseSpec(table(0.06, 'list'), vp).filter((x) => x.code === 'layout-text-overlap')).toEqual([]);
  });

  it('a list whose row pitch is under the text height warns too', () => {
    expect(adviseSpec(table(0.01, 'list'), vp).filter((x) => x.code === 'layout-text-overlap')).toHaveLength(1);
  });

  it('no shipped example fires it', () => {
    for (const s of EXAMPLE_SPECS) {
      for (const v of [{ width: 1920, height: 1080 }, { width: 960, height: 540 }, { width: 600, height: 1000 }]) {
        expect(adviseSpec(s, v).filter((x) => x.code === 'layout-text-overlap'), `${s.id}@${v.width}x${v.height}`).toEqual([]);
      }
    }
  });
});

describe('F160 (X969): with no `t`, keyed visibility is judged at its peak, not at 5 s', () => {
  // The repro: a caption that fades in at 1 s and out at 4 s (gone by 4.6 s),
  // so the default instant (COHESION_T = 5 s) sees nothing.
  const caption = (over: { keys?: unknown[]; opacity?: number; loop?: boolean; color?: string } = {}): SaverSpec => ({
    schemaVersion: 1, id: 'x969', label: 'X969',
    background: { type: 'solid', color: '#0a0f1e' },
    layers: [{
      key: 'caption', count: 1, position: { x: 0.5, y: 0.5 },
      sprite: { kind: 'textBlock', text: 'The tide is coming in', maxWidth: 0.6, fontSize: 0.05, color: over.color ?? '#f4f1e8', role: 'read', opacity: over.opacity ?? 0 },
      motion: { type: 'static' },
    }],
    ...(over.keys ? { timeline: { ...(over.loop ? { loop: true, duration: 8000 } : {}), keys: over.keys } } : {}),
  } as unknown as SaverSpec);
  const fadeInOut = [
    { t: 1000, path: 'caption.sprite.opacity', value: 1, dur: 600 },
    { t: 4000, path: 'caption.sprite.opacity', value: 0, dur: 600 },
  ];
  const codes = (spec: SaverSpec, opts?: { t?: number }): string[] => adviseSpec(spec, { width: 1920, height: 1080 }, opts).map((w) => w.code);

  it('a faded-in caption raises neither text-legibility nor sparse-scene without a t', () => {
    const c = codes(caption({ keys: fadeInOut }));
    expect(c).not.toContain('text-legibility');
    expect(c).not.toContain('sparse-scene');
  });

  it('an explicit t is still judged at exactly that t', () => {
    expect(codes(caption({ keys: fadeInOut }), { t: 5000 })).toEqual(expect.arrayContaining(['text-legibility', 'sparse-scene']));
    expect(codes(caption({ keys: fadeInOut }), { t: 2000 })).not.toContain('text-legibility');
  });

  it('a looping timeline lifts the same way', () => {
    const c = codes(caption({ keys: fadeInOut, loop: true }));
    expect(c).not.toContain('text-legibility');
    expect(c).not.toContain('sparse-scene');
  });

  it('control: truly invisible text still warns (no keys)', () => {
    expect(codes(caption())).toEqual(expect.arrayContaining(['text-legibility', 'sparse-scene']));
  });

  it('control: a key that does not touch visibility lifts nothing', () => {
    const c = codes(caption({ keys: [{ t: 1000, path: 'caption.transform.x', value: 0.1, dur: 1000 }] }));
    expect(c).toEqual(expect.arrayContaining(['text-legibility', 'sparse-scene']));
  });

  it('control: keyed but never visible (0 → 0) still warns', () => {
    const c = codes(caption({ keys: [{ t: 1000, path: 'caption.sprite.opacity', value: 0, dur: 600 }] }));
    expect(c).toEqual(expect.arrayContaining(['text-legibility', 'sparse-scene']));
  });

  it('a layer opacity key lifts the same way as sprite.opacity', () => {
    const spec = caption({ opacity: 1, keys: [
      { t: 1000, path: 'caption.opacity', value: 1, dur: 600 },
      { t: 4000, path: 'caption.opacity', value: 0, dur: 600 },
    ] });
    (spec.layers[0] as { opacity?: number }).opacity = 0;
    const c = codes(spec);
    expect(c).not.toContain('text-legibility');
    expect(c).not.toContain('sparse-scene');
    expect(codes(spec, { t: 5000 })).toContain('text-legibility');
  });

  it('a group opacity key lifts its members', () => {
    const spec = caption({ opacity: 1, keys: [
      { t: 1000, path: 'groups.title.opacity', value: 1, dur: 600 },
      { t: 4000, path: 'groups.title.opacity', value: 0, dur: 600 },
    ] });
    spec.groups = { title: { opacity: 0 } };
    (spec.layers[0] as { group?: string }).group = 'title';
    const c = codes(spec);
    expect(c).not.toContain('text-legibility');
    expect(c).not.toContain('sparse-scene');
  });

  it('a keyed colour is judged at its most legible key: ink that matches the ground at 5 s but not at 2 s', () => {
    const spec = caption({ opacity: 1, color: '#f4f1e8', keys: [
      { t: 3000, path: 'caption.sprite.color', value: '#0a0f1e', dur: 1000 },
    ] });
    expect(codes(spec, { t: 5000 })).toContain('text-legibility');
    expect(codes(spec)).not.toContain('text-legibility');
    // Every key colour unreadable: still raised.
    const dim = caption({ opacity: 1, color: '#0b101f', keys: [{ t: 3000, path: 'caption.sprite.color', value: '#0a0f1e', dur: 1000 }] });
    expect(codes(dim)).toContain('text-legibility');
  });

  it('a whole-object key on an ancestor leaves the layer at the instant (it still warns)', () => {
    const spec = caption({ keys: [
      ...fadeInOut,
      { t: 6000, path: 'caption.sprite', value: { kind: 'textBlock', text: 'x', maxWidth: 0.6, fontSize: 0.05, color: '#f4f1e8', role: 'read', opacity: 0 }, dur: 0 },
    ] });
    expect(codes(spec)).toContain('text-legibility');
  });

  it('a shaped layer with keyed opacity is lifted for sparse-scene too', () => {
    const glow = (keys: unknown[] | undefined): SaverSpec => ({
      schemaVersion: 1, id: 'glow', label: 'Glow', background: { type: 'solid', color: '#000000' },
      layers: [{ key: 'orb', count: 3, opacity: 0, sprite: { kind: 'circle', radius: [0.05, 0.05], color: '#ffd9a0' }, motion: { type: 'drift', speed: [0.01, 0.02] } }],
      ...(keys ? { timeline: { keys } } : {}),
    } as unknown as SaverSpec);
    expect(codes(glow([{ t: 0, path: 'orb.opacity', value: 0, dur: 0 }]))).toContain('sparse-scene');
    expect(codes(glow([{ t: 1000, path: 'orb.opacity', value: 1, dur: 600 }, { t: 4000, path: 'orb.opacity', value: 0, dur: 600 }]))).not.toContain('sparse-scene');
    expect(codes(glow([{ t: 1000, path: 'orb.opacity', value: 1, dur: 600 }, { t: 4000, path: 'orb.opacity', value: 0, dur: 600 }]), { t: 5000 })).toContain('sparse-scene');
  });

  it('a short-hex keyed colour counts as a candidate ink', () => {
    const spec = caption({ opacity: 1, color: '#0a0f1e', keys: [{ t: 1000, path: 'caption.sprite.color', value: '#fff', dur: 600 }, { t: 3000, path: 'caption.sprite.color', value: '#0a0f1e', dur: 600 }] });
    expect(codes(spec, { t: 5000 })).toContain('text-legibility');
    expect(codes(spec)).not.toContain('text-legibility');
  });

  it('crossfading captions in one spot are not judged visible together (no text-overlap)', () => {
    const spec = caption({ keys: [
      ...fadeInOut,
      { t: 5000, path: 'second.sprite.opacity', value: 1, dur: 600 },
      { t: 7000, path: 'second.sprite.opacity', value: 0, dur: 600 },
    ] });
    spec.layers.push({ ...structuredClone(spec.layers[0]!), key: 'second' });
    expect(codes(spec)).not.toContain('text-overlap');
  });

  it('a glide cut short by `until` lifts only as far as it gets (cubic)', () => {
    // 0 → 1 over 3 s from 1 s, then out again before the 5 s instant. A
    // segment that ends at 1.3 s only ever sees the first tenth of the fade-in.
    const spec = caption({ keys: [
      { t: 1000, path: 'caption.sprite.opacity', value: 1, dur: 3000 },
      { t: 4500, path: 'caption.sprite.opacity', value: 0, dur: 100 },
    ] });
    const until = (u?: number): string[] => adviseSpec(spec, { width: 1920, height: 1080 }, u === undefined ? {} : { until: u }).map((w) => w.code);
    expect(until()).not.toContain('text-legibility');
    expect(until(4200)).not.toContain('text-legibility');
    expect(until(1300)).toEqual(expect.arrayContaining(['text-legibility']));
  });

  // The per-path peak puts the caption at full opacity beside every other
  // layer at ITS peak — including a glow that only arrives after the caption
  // has gone. The settle instants of the caption's own keys are real moments.
  describe('a caption is judged against what is on screen with it', () => {
    const withGlow = (glowOpacity: number, glowKeys: unknown[]): SaverSpec => ({
      schemaVersion: 1, id: 'x969-glow', label: 'X969 glow',
      background: { type: 'solid', color: '#000000' },
      layers: [
        { key: 'glow', count: 1, position: { x: 0.5, y: 0.5 }, blend: 'lighter', opacity: glowOpacity, sprite: { kind: 'circle', radius: [0.4, 0.4], color: '#ffffff' }, motion: { type: 'static' } },
        { key: 'caption', count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'textBlock', text: 'The tide is coming in', maxWidth: 0.6, fontSize: 0.05, color: '#ffffff', role: 'read', opacity: 0 }, motion: { type: 'static' } },
      ],
      timeline: { keys: [
        { t: 1000, path: 'caption.sprite.opacity', value: 1, dur: 300 },
        { t: 3000, path: 'caption.sprite.opacity', value: 0, dur: 300 },
        ...glowKeys,
      ] },
    } as unknown as SaverSpec);

    it('a glow that fades in after the caption has gone does not make it unreadable', () => {
      const spec = withGlow(0, [{ t: 4000, path: 'glow.opacity', value: 1, dur: 300 }]);
      expect(codes(spec)).not.toContain('text-legibility');
      expect(codes(spec, { t: 2000 })).not.toContain('text-legibility');
      expect(codes(spec, { t: 5000 })).toContain('text-legibility');
    });

    it('control: a glow that is up while the caption shows still warns, though it is gone by 5 s', () => {
      const spec = withGlow(1, [{ t: 3500, path: 'glow.opacity', value: 0, dur: 300 }]);
      expect(codes(spec, { t: 2000 })).toContain('text-legibility');
      expect(codes(spec)).toContain('text-legibility');
    });

    it('control: an unkeyed glow under the caption still warns', () => {
      expect(codes(withGlow(1, []))).toContain('text-legibility');
    });
  });
});

describe('F160 residue: low-contrast-layer is judged at the layer\'s most visible colour without a `t`', () => {
  // 40 light dots on navy whose colour is keyed to the navy itself at 3 s:
  // at the default 5 s instant they read as background, but they are plainly
  // visible for the first three seconds.
  const dots = (keys: unknown[] = [{ t: 3000, path: 'dots.sprite.color', value: '#0b101f', dur: 1000 }], loop = false): SaverSpec => ({
    schemaVersion: 1, id: 'f160-dots', label: 'F160 dots',
    background: { type: 'solid', color: '#0a0f1e' },
    layers: [{ key: 'dots', count: 40, sprite: { kind: 'circle', radius: [0.004, 0.01], color: '#f4f1e8' }, motion: { type: 'drift', speed: [0.01, 0.02] } }],
    ...(keys.length ? { timeline: { ...(loop ? { loop: true, duration: 8000 } : {}), keys } } : {}),
  } as unknown as SaverSpec);
  const codes = (spec: SaverSpec, opts?: { t?: number }): string[] => adviseSpec(spec, { width: 1920, height: 1080 }, opts).map((w) => w.code);

  it('does not warn with no t', () => {
    expect(codes(dots())).not.toContain('low-contrast-layer');
  });

  it('an explicit t is still judged at exactly that instant', () => {
    expect(codes(dots(), { t: 5000 })).toContain('low-contrast-layer');
    expect(codes(dots(), { t: 1000 })).not.toContain('low-contrast-layer');
  });

  it('a looping timeline lifts the same way (the keyed colours are judged)', () => {
    const keys = [{ t: 1000, path: 'dots.sprite.color', value: '#f4f1e8', dur: 500 }, { t: 3000, path: 'dots.sprite.color', value: '#0b101f', dur: 1000 }];
    expect(codes(dots(keys, true))).not.toContain('low-contrast-layer');
  });

  it('control: a colour that matches the background at every key still warns', () => {
    const spec = dots([{ t: 3000, path: 'dots.sprite.color', value: '#0c111f', dur: 1000 }]);
    (spec.layers[0]!.sprite as { color: string }).color = '#0b101f';
    expect(codes(spec)).toContain('low-contrast-layer');
  });

  it('a keyed circle colour leaves sparse-scene and text-legibility as they were', () => {
    // peakVisibility now records a keyed colour on any sprite; the other peak
    // consumers must not read that as a lift of their own layers.
    const withCaption = (keyed: boolean): SaverSpec => ({
      schemaVersion: 1, id: 'f160-mix', label: 'F160 mix',
      background: { type: 'solid', color: '#0a0f1e' },
      layers: [
        { key: 'dots', count: 2, sprite: { kind: 'circle', radius: [0.0005, 0.0005], color: '#f4f1e8' }, motion: { type: 'static' } },
        { key: 'cap', count: 1, position: { x: 0.3, y: 0.5 }, motion: { type: 'static' },
          sprite: { kind: 'textBlock', text: 'Dim words', maxWidth: 0.5, fontSize: 0.04, color: '#141a2c', role: 'read' } },
      ],
      ...(keyed ? { timeline: { keys: [{ t: 3000, path: 'dots.sprite.color', value: '#0b101f', dur: 1000 }] } } : {}),
    } as unknown as SaverSpec);
    const pick = (spec: SaverSpec): string[] => codes(spec).filter((c) => c === 'sparse-scene' || c === 'text-legibility').sort();
    expect(pick(withCaption(false))).toContain('text-legibility');
    expect(pick(withCaption(true))).toEqual(pick(withCaption(false)));
    // sparse-scene on its own: two specks and nothing else are sparse, keyed or not
    // (the caption above covers enough of the frame to keep that scene out of it).
    const specks = (keyed: boolean): SaverSpec => ({ ...withCaption(keyed), layers: [withCaption(keyed).layers[0]!] });
    expect(codes(specks(false))).toContain('sparse-scene');
    expect(codes(specks(true))).toContain('sparse-scene');
  });

  it('control: unkeyed background-coloured dots still warn', () => {
    const spec = dots([]);
    (spec.layers[0]!.sprite as { color: string }).color = '#0b101f';
    expect(codes(spec)).toContain('low-contrast-layer');
  });
});

describe('adviseSpec — text-safe-area on long undeclared text', () => {
  const line = (str: string, y: number, role?: 'atmosphere' | 'read'): SaverSpec => ({
    ...base,
    units: 'viewport',
    layers: [{ count: 1, position: { x: 0.5, y }, motion: { type: 'static' }, sprite: { kind: 'text', strings: [str], font: '19px Georgia', ...(role ? { role } : {}) } }],
  });
  const safe = (spec: SaverSpec) => adviseSpec(spec, { width: 1920, height: 1080 }).filter((w) => w.code === 'text-safe-area');
  const long = 'a square wheel rolls smoothly on a road of arcs';

  it('flags a long atmosphere or role-less line in the outer 5 %', () => {
    expect(safe(line(long, 0.98, 'atmosphere'))).toHaveLength(1);
    expect(safe(line(long, 0.02))).toHaveLength(1);
  });
  it('stays silent for a short label, a line inside the safe area, and say-so', () => {
    expect(safe(line('Now playing', 0.98, 'atmosphere'))).toEqual([]);
    expect(safe(line(long, 0.5, 'atmosphere'))).toEqual([]);
  });
  it('judges a textBlock by its rendered lines, not its source word count', () => {
    const block = (text: string, maxWidth: number): SaverSpec => ({
      ...base,
      units: 'viewport',
      layers: [{ count: 1, position: { x: 0.05, y: 0.98 }, motion: { type: 'static' }, sprite: { kind: 'textBlock', text, font: 'Georgia', fontSize: 0.02, maxWidth } } as SaverSpec['layers'][number]],
    });
    expect(safe(block('one two\nthree four\nfive six', 0.5))).toEqual([]);
    expect(safe(block(long, 0.9))).toHaveLength(1);
  });
  it("a role: 'read' line is judged once, by its own message", () => {
    const w = safe(line(long, 0.98, 'read'));
    expect(w).toHaveLength(1);
    expect(w[0]!.message).toContain("declared role: 'read'");
  });
});

describe('a pulsing layer is judged at its peak (F172)', () => {
  const codes = (alpha: [number, number], amp?: number, opacity?: number, timeline?: SaverSpec['timeline']) => adviseSpec({
    schemaVersion: 1, id: 'fireflies', label: 'fireflies', ...(timeline ? { timeline } : {}),
    layers: [{
      ...(opacity === undefined ? {} : { opacity }),
      count: 16, sprite: { kind: 'circle', radius: [0.008, 0.01], color: '#ffd9a0', soft: true },
      alpha, blend: 'lighter', motion: { type: 'drift', speed: [0.01, 0.02] },
      ...(amp ? { pulse: { amp, period: 2300 } } : {}),
    }],
  }, { width: 960, height: 540 }).map((w) => w.code);

  it('raises neither advisory when the pulse lights it', () => {
    expect(codes([0, 0], 0.45)).not.toContain('invisible-layer');
    expect(codes([0, 0], 0.45)).not.toContain('sparse-scene');
  });

  it('still raises invisible-layer when nothing lights it', () => {
    expect(codes([0, 0])).toContain('invisible-layer');
  });

  it("a pulse the layer's own opacity hides lights nothing, until a key raises it", () => {
    expect(codes([0, 0], 0.45, 0.005)).toContain('invisible-layer');
    expect(codes([0, 0], 0.45, 0, { keys: [{ t: 9000, path: 'layers.0.opacity', value: 1, dur: 1000 }] })).not.toContain('invisible-layer');
  });
});
