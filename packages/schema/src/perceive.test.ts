import { describe, it, expect } from 'vitest';
import { diffScenes, dominanceRanking, gradientPosition, luminanceGrid, motionStats, perceiveScene, perceiveSequenceFrame, renderBrailleMap, renderDensityMap, textSprites } from './perceive';
import type { IdleSequence } from './types';
import { adviseSpec } from './advise';
import { EXAMPLE_SPECS, POLYGONS_SPEC, WARP_TUNNEL_SPEC } from './examples/index';
import { LIMITS, type SaverSpec } from './types';

const BLANK_BRAILLE = String.fromCharCode(0x2800);

function spec(layers: SaverSpec['layers'], overrides: Partial<SaverSpec> = {}): SaverSpec {
  return {
    schemaVersion: 1,
    id: 'p',
    label: 'P',
    units: 'px',
    seed: 7,
    background: { type: 'solid', color: '#000000' },
    layers,
    ...overrides,
  };
}

describe('luminanceGrid', () => {
  it('is deterministic', () => {
    const a = perceiveScene(EXAMPLE_SPECS[0]!);
    const b = perceiveScene(EXAMPLE_SPECS[0]!);
    expect(a).toEqual(b);
  });

  it('locates a single bright element in profiles and centroid', () => {
    const s = spec([
      {
        count: 1,
        position: { x: 0.25, y: 0.5 },
        sprite: { kind: 'circle', radius: [60, 60], color: '#ffffff' },
        motion: { type: 'static' },
      },
    ]);
    const grid = luminanceGrid(s, { viewport: { width: 1600, height: 900 } });
    expect(grid.centroid!.x).toBeCloseTo(0.25, 1);
    expect(grid.centroid!.y).toBeCloseTo(0.5, 1);
    const peakCol = grid.colProfile.indexOf(Math.max(...grid.colProfile));
    expect(Math.abs(peakCol / grid.cols - 0.25)).toBeLessThan(0.06);
    expect(grid.coverage).toBeGreaterThan(0);
    expect(grid.coverage).toBeLessThan(0.2);
  });

  it('black-on-black deviates nowhere (deviation, not raw luminance)', () => {
    const s = spec([
      { count: 5, sprite: { kind: 'circle', radius: [40, 60], color: '#000000' }, motion: { type: 'static' } },
    ]);
    const grid = luminanceGrid(s);
    expect(grid.coverage).toBe(0);
    expect(grid.centroid).toBeNull();
  });

  it('counts chain link lines as visual mass (Mystify-style scenes)', () => {
    const grid = luminanceGrid(POLYGONS_SPEC);
    expect(grid.coverage).toBeGreaterThan(0.005);
  });

  it('a static streak (headingAt null) orients along `rotate`, matching the renderer, instead of painting the same heading regardless', () => {
    const streak = (rotate: number): SaverSpec => spec([
      { count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'streak', length: [300, 300], color: '#ffffff', width: 20 }, motion: { type: 'static' }, rotate },
    ]);
    const viewport = { width: 1600, height: 900 };
    const horizontal = luminanceGrid(streak(0), { viewport });
    const vertical = luminanceGrid(streak(90), { viewport });
    expect(horizontal.cells).not.toEqual(vertical.cells);
    // A horizontal streak (rotate: 0) spreads its mass across columns at
    // roughly one row; rotated 90° it spreads down roughly one column — so
    // the row/col spread should swap.
    const spread = (profile: number[]): number => profile.filter((v) => v > 0).length;
    expect(spread(vertical.rowProfile)).toBeGreaterThan(spread(horizontal.rowProfile));
    expect(spread(horizontal.colProfile)).toBeGreaterThan(spread(vertical.colProfile));
  });
});

describe('rect and bar splat by area (fillRect coverage)', () => {
  const mean = (g: { cells: ArrayLike<number> }): number => Array.from(g.cells).reduce((s, v) => s + v, 0) / g.cells.length;

  it('270 thin scan lines over grey read as a light texture, not a black veil', () => {
    // 270 rows × 0.002 × 1080 px = 54 % of the frame, 35 % black. Chromium
    // paints this at mean 0.406; the whole-cell splat read 0.035.
    const s: SaverSpec = {
      schemaVersion: 1,
      id: 'scan',
      label: 'Scan',
      background: { type: 'solid', color: '#808080' },
      layers: [{
        count: 270,
        region: { x: [0.5, 0.5], y: [0, 1] },
        layout: { type: 'grid', columns: 1 },
        sprite: { kind: 'rect', width: [2, 2], aspect: [0.001, 0.001], color: '#000000' },
        alpha: [0.35, 0.35],
        motion: { type: 'static' },
      }],
    };
    const g = luminanceGrid(s, { viewport: { width: 1920, height: 1080 }, cols: 80, rows: 48 });
    expect(mean(g)).toBeCloseTo((128 / 255) * (1 - 0.35 * 0.54), 1);
    expect(Math.abs(mean(g) - 0.406)).toBeLessThan(0.02);
  });

  it('a sub-cell line straddling a row boundary splits its ink and conserves it', () => {
    // 20 × 20 px cells; a 4 px line centred on the y = 400 boundary.
    const s = spec([{ count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'rect', width: [1200, 1200], aspect: [4 / 1200, 4 / 1200], color: '#ffffff' }, motion: { type: 'static' } }]);
    const g = luminanceGrid(s, { viewport: { width: 1600, height: 800 }, cols: 80, rows: 40 });
    const ink = Array.from(g.cells).reduce((acc, v) => acc + v, 0) * 20 * 20;
    expect(ink).toBeCloseTo(1200 * 4, -1);
    expect(g.cells[19 * 80 + 40]).toBeCloseTo(0.1, 5);
    expect(g.cells[20 * 80 + 40]).toBeCloseTo(0.1, 5);
  });

  it('a large rect still fills its interior cells at full weight', () => {
    const s = spec([{ count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'rect', width: [810, 810], aspect: [410 / 810, 410 / 810], color: '#ffffff' }, motion: { type: 'static' } }]);
    const g = luminanceGrid(s, { viewport: { width: 1600, height: 800 }, cols: 80, rows: 40 });
    expect(g.cells[20 * 80 + 40]).toBe(1);
    // 810 × 410 px over 20 px cells: the edge columns and rows are a quarter covered.
    expect(g.cells[20 * 80 + 19]).toBeCloseTo(0.25, 5);
    expect(g.cells[9 * 80 + 40]).toBeCloseTo(0.25, 5);
  });

  it('a thin bar row is weighted by its thickness too', () => {
    const s = spec([{ count: 1, position: { x: 0.1, y: 0.5 }, sprite: { kind: 'bar', length: 800, thickness: 2, values: [1], color: '#ffffff' }, motion: { type: 'static' } }]);
    const g = luminanceGrid(s, { viewport: { width: 1600, height: 800 }, cols: 80, rows: 40 });
    // 800 × 2 px of white, not 800 × 20 px: the whole-cell splat lit ten times the ink.
    const ink = Array.from(g.cells).reduce((acc, v) => acc + v, 0) * 20 * 20;
    expect(ink).toBeCloseTo(800 * 2, -1);
  });
});

describe('polygon outline rasterization', () => {
  // The flat-band repro: a 1.2-wide, 0.12-tall rectangle authored as `points`.
  // Its circumradius is 0.6, so the old disc splat lit a full circle.
  const BAND: Array<[number, number]> = [[-1, -0.1], [1, -0.1], [1, 0.1], [-1, 0.1]];
  const GRID = { viewport: { width: 1920, height: 1080 }, cols: 24, rows: 10, t: 0 };
  const one = (sprite: SaverSpec['layers'][number]['sprite'], extra: Partial<SaverSpec['layers'][number]> = {}, bg = '#808080'): SaverSpec => ({
    schemaVersion: 1,
    id: 'poly',
    label: 'Poly',
    background: { type: 'solid', color: bg },
    layers: [{ count: 1, sprite, motion: { type: 'static' }, position: { x: 0.5, y: 0.5 }, ...extra }],
  });

  it('a flat `points` band rasterizes as a bar, like the equivalent rect — not as its circumscribed disc', () => {
    const band = luminanceGrid(one({ kind: 'polygon', radius: [0.6, 0.6], color: '#ffffff', points: BAND }), GRID);
    const rect = luminanceGrid(one({ kind: 'rect', width: [1.2, 1.2], aspect: [0.1, 0.1], color: '#ffffff' }), GRID);
    // The band is 129.6 px tall, centred on y = 540: rows 4 and 5 of 108 px each.
    for (let r = 0; r < GRID.rows; r++) {
      if (r === 4 || r === 5) expect(band.rowProfile[r]).toBeGreaterThan(0.1);
      else expect(band.rowProfile[r]).toBe(0);
    }
    // Both paint by area now; coverage thresholds the end cells, so allow
    // the four of them to land either side of it.
    expect(Math.abs(band.coverage - rect.coverage)).toBeLessThanOrEqual(4 / (GRID.cols * GRID.rows) + 1e-9);
    expect(band.coverage).toBeLessThan(0.2); // the disc model reported 0.63
    expect(band.centroid!.x).toBeCloseTo(0.5, 5);
    expect(band.centroid!.y).toBeCloseTo(0.5, 5);
  });

  it('honours rotate: the same band turned 90° is a vertical bar', () => {
    const g = luminanceGrid(one({ kind: 'polygon', radius: [0.4, 0.4], color: '#ffffff', points: BAND }, { rotate: 90 }), GRID);
    // 86.4 px wide about x = 960: columns 11 and 12 of 80 px each.
    for (let c = 0; c < GRID.cols; c++) {
      if (c === 11 || c === 12) expect(g.colProfile[c]).toBeGreaterThan(0.1);
      else expect(g.colProfile[c]).toBe(0);
    }
    expect(g.rowProfile[0]).toBe(0); // 864 px tall: rows 1..8 only
    expect(g.rowProfile[5]).toBeGreaterThan(0);
  });

  it('honours spin at the sampled time', () => {
    // 90°/s from a seeded phase: a quarter turn changes the picture, a half
    // turn maps the symmetric band back onto itself.
    const spun = one({ kind: 'polygon', radius: [0.4, 0.4], color: '#ffffff', points: BAND }, { spin: 90 });
    const at = (t: number): number[] => luminanceGrid(spun, { ...GRID, t }).cells;
    const t0 = at(0);
    const quarter = at(1000);
    const half = at(2000);
    expect(quarter.some((v, i) => Math.abs(v - t0[i]!) > 0.05)).toBe(true);
    for (let i = 0; i < t0.length; i++) expect(half[i]).toBeCloseTo(t0[i]!, 6);
  });

  it('a full-width ridge silhouette at the bottom edge covers what it paints, not a dome', () => {
    const ridge: Array<[number, number]> = [
      [-1, 1], [-1, -0.25], [-0.7, -0.35], [-0.45, -0.2], [-0.2, -0.4], [0.05, -0.25],
      [0.3, -0.33], [0.6, -0.18], [0.85, -0.28], [1, -0.22], [1, 1],
    ];
    const vp = { width: 1920, height: 1080 };
    const g = luminanceGrid(one({ kind: 'polygon', radius: [1, 1], color: '#ffffff', points: ridge }, { position: { x: 0.5, y: 1 } }), { viewport: vp, cols: 48, rows: 20, t: 0 });
    // Ground truth: fraction of the viewport inside the outline, finely sampled.
    const r = Math.min(vp.width, vp.height);
    const abs = ridge.map(([x, y]) => ({ x: vp.width / 2 + x * r, y: vp.height + y * r }));
    const inside = (x: number, y: number): boolean => {
      let hit = false;
      for (let i = 0, j = abs.length - 1; i < abs.length; j = i++) {
        const a = abs[i]!;
        const b = abs[j]!;
        if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
      }
      return hit;
    };
    let lit = 0;
    const N = 400;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (inside(((i + 0.5) / N) * vp.width, ((j + 0.5) / N) * vp.height)) lit++;
    const truth = lit / (N * N);
    expect(truth).toBeGreaterThan(0.2);
    expect(truth).toBeLessThan(0.35);
    // Coverage counts every cell with visible ink, so the ridge line's cells
    // add up to one row's worth on top of the painted area.
    expect(g.coverage).toBeGreaterThanOrEqual(truth - 0.02);
    expect(g.coverage).toBeLessThanOrEqual(truth + 1 / 20 + 0.02); // the disc model reported ~0.87
    expect(g.centroid!.y).toBeGreaterThan(0.8);
    for (let row = 0; row < 10; row++) expect(g.rowProfile[row]).toBe(0);
  });

  it('a soft polygon keeps its outline and fades from its centre, as the clipped radial gradient does', () => {
    const g = luminanceGrid(one({ kind: 'polygon', radius: [0.6, 0.6], color: '#ffffff', points: BAND, soft: true }), GRID);
    for (const r of [0, 1, 2, 3, 6, 7, 8, 9]) expect(g.rowProfile[r]).toBe(0);
    const at = (c: number): number => g.cells[4 * GRID.cols + c]! - g.background[4]!;
    expect(at(11)).toBeGreaterThan(at(6));
    expect(at(6)).toBeGreaterThan(at(3));
  });

  it('a soft additive polygon lights nothing past its outline (the canvas gradient is clipped to it)', () => {
    // Pixel truth: a soft `lighter` polygon blooms nowhere past its outline on
    // the canvas; the old GLOW_SPREAD halo read 0.72 F on large soft additive
    // polygons, the gradient-only model 0.996 (perception-lab S1-07).
    const glow = luminanceGrid(one({ kind: 'polygon', radius: [0.6, 0.6], color: '#ffffff', points: BAND, soft: true }, { blend: 'lighter' }, '#101010'), GRID);
    const hard = luminanceGrid(one({ kind: 'polygon', radius: [0.6, 0.6], color: '#ffffff', points: BAND }, {}, '#101010'), GRID);
    expect(glow.coverage).toBeGreaterThan(0);
    expect(glow.coverage).toBeLessThanOrEqual(hard.coverage);
    expect(glow.rowProfile[0]).toBe(0);
    expect(glow.rowProfile[9]).toBe(0);
  });

  it('fills with the canvas nonzero rule: a pentagram lights its centre', () => {
    const star: Array<[number, number]> = [0, 2, 4, 1, 3].map((k) => {
      const a = -Math.PI / 2 + (2 * Math.PI * k) / 5;
      return [Math.cos(a), Math.sin(a)];
    });
    const g = luminanceGrid(one({ kind: 'polygon', radius: [0.4, 0.4], color: '#ffffff', points: star }, {}, '#000000'), { ...GRID, cols: 48, rows: 20 });
    const centre = g.cells[10 * 48 + 24]!;
    expect(centre).toBeGreaterThan(0.9);
  });

  it('a polygon under the size threshold keeps the cheap disc splat, weighted by its fill', () => {
    const vp = { viewport: { width: 1920, height: 1080 } };
    const hex = luminanceGrid(spec([{ count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'polygon', radius: [20, 20], sides: 6, color: '#ffffff' }, motion: { type: 'static' } }]), vp);
    const disc = luminanceGrid(spec([{ count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'circle', radius: [20, 20], color: '#ffffff' }, motion: { type: 'static' } }]), vp);
    const fill = (3 * Math.sqrt(3)) / (2 * Math.PI); // regular hexagon / circumscribed disc
    expect(disc.coverage).toBeGreaterThan(0);
    for (let i = 0; i < disc.cells.length; i++) expect(hex.cells[i]).toBeCloseTo(disc.cells[i]! * fill, 9);
  });
});

describe('radial gradient focus', () => {
  const at: Array<[number, number]> = [[0.505, 0.005], [-0.605, 0.305], [-0.305, -0.405], [0.805, 0.655]];
  // Read off Chrome's canvas: createRadialGradient(focus, 0, center, radius), black to white. null: left unpainted.
  it.each([
    ['inside the circle', 1, [-0.3, -0.4], [0.631, 0.671, 0.016, 1]],
    ['on the circle', 0.5, [0.5, 0], [null, 1, 1, null]],
    ['outside it', 0.5, [0.9, 0.2], [0.988, 1, 1, null]],
  ] as Array<[string, number, [number, number], Array<number | null>]>)('a focus %s puts each point where the canvas does', (_, radius, focus, canvas) => {
    at.forEach(([u, v], i) => {
      const t = gradientPosition({ type: 'radial', center: [0, 0], radius, focus, stops: [] }, u, v);
      if (canvas[i] === null) expect(t).toBe(-Infinity);
      else expect(Math.abs(Math.min(1, t) - canvas[i]!)).toBeLessThan(0.005);
    });
  });

  it('is perceived where it lights the drawing, and paints nothing past its cone', () => {
    const lit = (radius: number, focus: [number, number]): SaverSpec => ({
      schemaVersion: 1, id: 'f', label: 'F', background: { type: 'solid', color: '#000000' },
      layers: [{ count: 1, position: { x: 0.5, y: 0.5 }, motion: { type: 'static' }, sprite: { kind: 'polygon', radius: [0.5, 0.5], color: '#ffffff', path: 'M -1 -1 L 1 -1 L 1 1 L -1 1 Z',
        gradient: { type: 'radial', center: [0, 0], radius, focus, stops: [{ at: 0, color: '#ffffff' }, { at: 1, color: '#808080' }] } } }],
    }) as unknown as SaverSpec;
    const cell = (s: SaverSpec, x: number): number => luminanceGrid(s, { t: 0, cols: 16, rows: 9 }).cells[4 * 16 + x]!; // the square spans columns 4 to 11
    expect(cell(lit(1, [-0.6, 0]), 5)).toBeGreaterThan(cell(lit(1, [-0.6, 0]), 8) + 0.1);
    expect(cell(lit(0.4, [0.6, 0]), 11)).toBe(0); // behind the focus
    expect(cell(lit(0.4, [0.6, 0]), 7)).toBeGreaterThan(0.4);
  });
});

describe('additive-glow calibration (G1)', () => {
  it('a soft additive circle lights no more than the same hard circle: the gradient ends at the radius', () => {
    // The G1 halo (GLOW_SPREAD) was removed when pixel truth showed the canvas
    // draws none (perception-lab S1-03b: E1 train F 0.772 → 0.836).
    const hard = luminanceGrid(spec([
      { count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'circle', radius: [30, 30], color: '#66ccff' }, motion: { type: 'static' } },
    ]));
    const glow = luminanceGrid(spec([
      { count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'circle', radius: [30, 30], color: '#66ccff', soft: true }, blend: 'lighter', motion: { type: 'static' } },
    ]));
    expect(glow.coverage).toBeGreaterThan(0);
    expect(glow.coverage).toBeLessThanOrEqual(hard.coverage);
  });

  it('leaves hard non-additive circles unchanged (no runaway coverage)', () => {
    // The single-white-circle case the suite already bounds must stay < 0.2.
    const grid = luminanceGrid(
      spec([{ count: 1, position: { x: 0.25, y: 0.5 }, sprite: { kind: 'circle', radius: [60, 60], color: '#ffffff' }, motion: { type: 'static' } }]),
      { viewport: { width: 1600, height: 900 } },
    );
    expect(grid.coverage).toBeLessThan(0.2);
  });
});

describe('geometry-aware dominance (G2)', () => {
  it('a thin bright ring registers meaningful weight beside a dim large disc', () => {
    const s = spec([
      { key: 'disc', count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'circle', radius: [120, 120], color: '#222233' }, alpha: [0.3, 0.3], motion: { type: 'static' } },
      { key: 'ring', count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'ring', radius: [100, 100], width: 3, color: '#ffffff' }, motion: { type: 'static' } },
    ]);
    const ranks = dominanceRanking(s);
    const ring = ranks.find((r) => r.key === 'ring')!;
    expect(ring.share).toBeGreaterThan(0.1);
  });
});

describe('renderDensityMap (G4)', () => {
  it('is grid-sized and pairs with a higher-res grid for a sharper picture', () => {
    const s = spec([
      { count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'circle', radius: [40, 40], color: '#ffffff' }, motion: { type: 'static' } },
    ]);
    const grid = luminanceGrid(s, { cols: 120, rows: 48 });
    const density = renderDensityMap(grid);
    const lines = density.split('\n');
    expect(lines).toHaveLength(48);
    expect(lines[0]!.length).toBe(120);
    expect([...density].some((ch) => ch !== ' ' && ch !== '\n')).toBe(true);
  });

  it('perceiveScene lists literal text strings and sizes invisible in the maps', () => {
    const s = spec([
      { key: 'label', count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'text', strings: ['HELLO', 'WORLD'], color: '#ffffff', font: '48px sans-serif' }, motion: { type: 'static' } },
    ]);
    const p = perceiveScene(s);
    const t = p.text.find((x) => x.key === 'label')!;
    expect(t.strings).toEqual(['HELLO', 'WORLD']);
    expect(t.sizePx).toBe(48);
    expect(typeof p.density).toBe('string');
  });
});

describe('persistence-aware perception (ghosting + trail)', () => {
  const movers = (overrides: Partial<SaverSpec> = {}): SaverSpec => spec([
    { count: 24, sprite: { kind: 'circle', radius: [5, 10], color: '#7fd0ff', soft: true }, alpha: [0.5, 0.9], motion: { type: 'drift', speed: [80, 150] } },
  ], overrides);

  it('ghosting is visible: a ghosted scene smears more than the same scene without', () => {
    const off = luminanceGrid(movers());
    const on = luminanceGrid(movers({ ghosting: 0.9 }));
    expect(on.coverage).toBeGreaterThan(off.coverage);
    expect(on.meanLuminance).toBeGreaterThan(off.meanLuminance);
  });

  it('more persistence means more smear (monotonic in g)', () => {
    const low = luminanceGrid(movers({ ghosting: 0.5 }));
    const high = luminanceGrid(movers({ ghosting: 0.95 }));
    expect(high.coverage).toBeGreaterThan(low.coverage);
  });

  it('trail is visible: afterglow adds coverage behind moving entities', () => {
    const bare = movers();
    const trailed = movers();
    trailed.layers[0]!.trail = { length: 1200, fade: 1 };
    const off = luminanceGrid(bare);
    const on = luminanceGrid(trailed);
    expect(on.coverage).toBeGreaterThan(off.coverage);
  });

  it('stays deterministic with persistence in play', () => {
    const s = movers({ ghosting: 0.9 });
    s.layers[0]!.trail = { length: 800 };
    expect(luminanceGrid(s)).toEqual(luminanceGrid(s));
  });

  it('a static ghosted scene keeps its composition (smear needs motion)', () => {
    const still = spec([
      { count: 8, sprite: { kind: 'circle', radius: [20, 30], color: '#ffffff' }, motion: { type: 'static' } },
    ]);
    const off = luminanceGrid(still);
    const on = luminanceGrid({ ...still, ghosting: 0.9 });
    // Same footprint: ghost taps land on the same cells for static entities.
    // Cells are lit by covered area (perception-lab S1-01), so brightening
    // saturates the discs' interiors while partly-covered rim cells keep
    // brightening: coverage and the deviation-weighted centroid move by a few
    // thousandths (the canvas saturates the same way). What must hold is that
    // nothing SMEARS — the footprint stays where it was, to 2 decimals.
    expect(on.coverage).toBeCloseTo(off.coverage, 2);
    expect(on.centroid!.x).toBeCloseTo(off.centroid!.x, 2);
    expect(on.centroid!.y).toBeCloseTo(off.centroid!.y, 2);
  });

  it('diffScenes can now measure a ghosting change (the §10 misdiagnosis trap)', () => {
    const diff = diffScenes(movers(), movers({ ghosting: 0.9 }));
    expect(diff.coverage.delta).toBeGreaterThan(0);
  });

  it('dominance counts trail ribbons — a comet layer is ranked by its comet', () => {
    const twoLayers = (withTrail: boolean): SaverSpec => spec([
      { key: 'anchor', count: 1, position: { x: 0.2, y: 0.2 }, sprite: { kind: 'circle', radius: [30, 30], color: '#ffffff' }, motion: { type: 'static' } },
      { key: 'comet', count: 1, sprite: { kind: 'circle', radius: [10, 10], color: '#88ccff' }, motion: { type: 'drift', speed: [200, 200] }, ...(withTrail ? { trail: { length: 1500, fade: 1 } } : {}) },
    ]);
    const bare = dominanceRanking(twoLayers(false)).find((r) => r.key === 'comet')!;
    const trailed = dominanceRanking(twoLayers(true)).find((r) => r.key === 'comet')!;
    expect(trailed.share).toBeGreaterThan(bare.share);
  });

  it('dominance counts ghosting smear for moving layers', () => {
    const s = (ghosting?: number): SaverSpec => spec([
      { key: 'still', count: 4, sprite: { kind: 'circle', radius: [25, 25], color: '#ffffff' }, motion: { type: 'static' } },
      { key: 'runner', count: 4, sprite: { kind: 'circle', radius: [10, 10], color: '#88ccff' }, motion: { type: 'drift', speed: [200, 200] } },
    ], ghosting !== undefined ? { ghosting } : {});
    const clear = dominanceRanking(s()).find((r) => r.key === 'runner')!;
    const smeared = dominanceRanking(s(0.9)).find((r) => r.key === 'runner')!;
    expect(smeared.share).toBeGreaterThan(clear.share);
  });
});

describe('renderBrailleMap', () => {
  it('produces the documented dimensions and visible dots', () => {
    const grid = luminanceGrid(WARP_TUNNEL_SPEC);
    const braille = renderBrailleMap(grid);
    const lines = braille.split('\n');
    expect(lines).toHaveLength(12); // 48 rows / 4
    expect(lines[0]!.length).toBe(40); // 80 cols / 2
    expect([...braille].some((ch) => ch !== BLANK_BRAILLE && ch !== '\n')).toBe(true);
  });
});

describe('dominanceRanking', () => {
  it('ranks a large bright layer above a tiny dim one, shares sum to 1', () => {
    const s = spec([
      { key: 'whisper', count: 3, sprite: { kind: 'circle', radius: [2, 3], color: '#222233' }, alpha: [0.2, 0.3], motion: { type: 'static' } },
      { key: 'shout', count: 10, sprite: { kind: 'circle', radius: [50, 70], color: '#ffffff' }, motion: { type: 'static' } },
    ]);
    const ranks = dominanceRanking(s);
    expect(ranks[0]!.key).toBe('shout');
    expect(ranks[0]!.share).toBeGreaterThan(0.9);
    expect(ranks.reduce((acc, r) => acc + r.share, 0)).toBeCloseTo(1, 6);
  });

  it('life-gated layers carry no weight before they enter', () => {
    const s = spec([
      { key: 'now', count: 5, sprite: { kind: 'circle', radius: [30, 30], color: '#ffffff' }, motion: { type: 'static' } },
      { key: 'later', count: 5, sprite: { kind: 'circle', radius: [30, 30], color: '#ffffff' }, motion: { type: 'static' }, life: { enter: 60000 } },
    ]);
    const ranks = dominanceRanking(s, { t: 1000 });
    const later = ranks.find((r) => r.key === 'later')!;
    expect(later.share).toBe(0);
  });

  it('a faded textBlock is not ranked as if it were fully opaque', () => {
    const s = spec([
      { key: 'disc', count: 1, position: { x: 0.2, y: 0.2 }, sprite: { kind: 'circle', radius: [40, 40], color: '#ffffff' }, motion: { type: 'static' } },
      { key: 'faint', count: 1, position: { x: 0.7, y: 0.7 }, sprite: { kind: 'textBlock', text: 'hush', maxWidth: 0.5, fontSize: 0.08, opacity: 0.05 }, motion: { type: 'static' } },
    ], { units: undefined });
    const opaque = spec([
      { key: 'disc', count: 1, position: { x: 0.2, y: 0.2 }, sprite: { kind: 'circle', radius: [40, 40], color: '#ffffff' }, motion: { type: 'static' } },
      { key: 'faint', count: 1, position: { x: 0.7, y: 0.7 }, sprite: { kind: 'textBlock', text: 'hush', maxWidth: 0.5, fontSize: 0.08 }, motion: { type: 'static' } },
    ], { units: undefined });
    const faded = dominanceRanking(s).find((r) => r.key === 'faint')!;
    const full = dominanceRanking(opaque).find((r) => r.key === 'faint')!;
    expect(faded.share).toBeLessThan(full.share);
  });
});

describe('motionStats', () => {
  it('reports exact drift speed and zero for static', () => {
    const s = spec([
      { key: 'still', count: 5, sprite: { kind: 'circle', radius: [5, 5], color: '#ffffff' }, motion: { type: 'static' } },
      { key: 'runner', count: 5, sprite: { kind: 'circle', radius: [5, 5], color: '#ffffff' }, motion: { type: 'drift', speed: [100, 100] } },
    ]);
    const stats = motionStats(s);
    expect(stats.find((m) => m.key === 'still')!.meanSpeed).toBe(0);
    // 100 px/s on the default 1920×1080 viewport = 100/1080 viewport units/s.
    expect(stats.find((m) => m.key === 'runner')!.meanSpeedVp).toBeCloseTo(100 / 1080, 4);
  });

  it('reports speed in viewport units, so the number does not change with the preview size', () => {
    const s = spec([
      { key: 'runner', count: 5, sprite: { kind: 'circle', radius: [5, 5], color: '#ffffff' }, motion: { type: 'drift', speed: [100, 100] } },
    ]);
    // A px-unit spec authored at 100 px/s is a different fraction of a
    // different viewport — but a VIEWPORT-unit spec reads identically anywhere.
    const vu: SaverSpec = { ...s, units: 'viewport', layers: [{ ...s.layers[0]!, sprite: { kind: 'circle', radius: [0.005, 0.005], color: '#ffffff' }, motion: { type: 'drift', speed: [0.1, 0.1] } }] };
    const small = motionStats(vu, { viewport: { width: 960, height: 540 } })[0]!;
    const large = motionStats(vu, { viewport: { width: 3840, height: 2160 } })[0]!;
    expect(small.meanSpeedVp).toBeCloseTo(0.1, 3);
    expect(large.meanSpeedVp).toBeCloseTo(0.1, 3);
    expect(small.moving).toBe(true);
    expect(large.moving).toBe(true);
  });

  it('reports heading and spread — a conveyor vs a scatter', () => {
    const conveyor = spec([
      { key: 'belt', count: 30, sprite: { kind: 'circle', radius: [5, 5], color: '#ffffff' }, motion: { type: 'drift', speed: [50, 50], angle: 0 } },
    ]);
    const belt = motionStats(conveyor)[0]!;
    expect(belt.heading).not.toBeNull();
    expect(Math.min(Math.abs(belt.heading!), 360 - Math.abs(belt.heading!))).toBeLessThan(5);
    expect(belt.headingSpread!).toBeLessThan(0.05);
    const still = motionStats(spec([{ key: 's', count: 5, sprite: { kind: 'circle', radius: [5, 5], color: '#fff' }, motion: { type: 'static' } }]))[0]!;
    expect(still.heading).toBeNull();
  });
});

describe('diffScenes', () => {
  it('detects an alpha raise as a dominance and region gain', () => {
    const dim: SaverSpec = spec([
      { key: 'stars', count: 40, sprite: { kind: 'circle', radius: [2, 4], color: '#ffffff' }, alpha: [0.2, 0.3], motion: { type: 'static' } },
      { key: 'hero', count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'circle', radius: [80, 80], color: '#ffcc44' }, alpha: [0.1, 0.1], motion: { type: 'static' } },
    ]);
    const bright = JSON.parse(JSON.stringify(dim)) as SaverSpec;
    (bright.layers[1]!.alpha as [number, number]) = [0.9, 0.9];

    const diff = diffScenes(dim, bright);
    const hero = diff.dominance.find((d) => d.key === 'hero')!;
    expect(hero.shareB).toBeGreaterThan(hero.shareA);
    const center = diff.regions.find((r) => r.region === 'center')!;
    expect(center.delta).toBeGreaterThan(0);
    expect(diff.meanLuminance.delta).toBeGreaterThan(0);
  });

  it('reports advisory changes between versions', () => {
    const sparse: SaverSpec = spec([
      { count: 1, sprite: { kind: 'circle', radius: [0.5, 0.6], color: '#111122' }, alpha: [0.05, 0.05], motion: { type: 'static' } },
    ]);
    const healthy: SaverSpec = spec([
      { count: 60, sprite: { kind: 'circle', radius: [20, 40], color: '#ffffff' }, alpha: [0.5, 0.9], motion: { type: 'drift', speed: [20, 80] } },
    ]);
    const diff = diffScenes(sparse, healthy);
    expect(diff.advisories.removed).toContain('sparse-scene');
  });

  it('has a hue channel: a colour-only swap moves colour, not the luminance channels (P2 F3)', () => {
    const red: SaverSpec = spec([
      { key: 'field', count: 60, sprite: { kind: 'circle', radius: [20, 40], color: '#d04040' }, alpha: [0.8, 0.9], motion: { type: 'static' } },
    ]);
    const cyan: SaverSpec = { ...red, layers: [{ ...red.layers[0]!, sprite: { kind: 'circle', radius: [20, 40], color: '#40b0d0' } }] };
    const diff = diffScenes(red, cyan);
    expect(diff.colour.a.hue).not.toBeNull();
    expect(Math.abs(diff.colour.hueShift!)).toBeGreaterThan(90);
    expect(diff.colour.warmthDelta).toBeLessThan(-0.5);
    expect(diff.colour.b.hex).toBe('#40b0d0');
    // Geometry is untouched, so the geometric channels barely move.
    expect(Math.abs(diff.coverage.delta)).toBeLessThan(0.01);
    expect(diff.dominance[0]!.shareA).toBeCloseTo(diff.dominance[0]!.shareB, 3);
  });

  it('has a motion channel: halving every speed shows up (P2 F4)', () => {
    const fast: SaverSpec = spec([
      { key: 'a', count: 20, sprite: { kind: 'circle', radius: [5, 5], color: '#ffffff' }, motion: { type: 'drift', speed: [100, 100] } },
      { key: 'b', count: 20, sprite: { kind: 'circle', radius: [5, 5], color: '#ffffff' }, motion: { type: 'drift', speed: [40, 40] } },
    ]);
    const slow: SaverSpec = { ...fast, layers: fast.layers.map((l) => ({ ...l, motion: { type: 'drift', speed: [(l.motion as { speed: [number, number] }).speed[0] / 2, (l.motion as { speed: [number, number] }).speed[1] / 2] } })) as SaverSpec['layers'] };
    const diff = diffScenes(fast, slow);
    expect(diff.motion.overall.delta).toBeLessThan(0);
    expect(diff.motion.overall.b).toBeCloseTo(diff.motion.overall.a / 2, 4);
    expect(diff.motion.layers[0]!.key).toBe('a');
    expect(diff.motion.layers[0]!.delta).toBeLessThan(diff.motion.layers[1]!.delta);
  });

  it('advises at the diff viewport, so previewScene and previewDiff agree (P3 F6)', () => {
    const s: SaverSpec = spec([
      { count: 300, sprite: { kind: 'circle', radius: [0.01, 0.02], color: '#ffffff' }, motion: { type: 'drift', speed: [0.01, 0.02] } },
      { count: 300, sprite: { kind: 'circle', radius: [0.01, 0.02], color: '#8fd0ff' }, motion: { type: 'static' } },
    ]);
    const vu: SaverSpec = { ...s, units: 'viewport' };
    // 600 declared entities: dense-scene reads the declared count, so it fires
    // at 540p as at 1080p (F146, X771) — the build is density-scaled, the
    // declaration is not.
    const vp = { width: 960, height: 540 };
    const own = new Set(adviseSpec(vu, vp).map((w) => w.code));
    const diff = diffScenes(vu, vu, { viewport: vp });
    expect(diff.advisories.added).toEqual([]);
    expect(diff.advisories.removed).toEqual([]);
    const big = diffScenes(vu, { ...vu, layers: [vu.layers[0]!] }, { viewport: { width: 1920, height: 1080 } });
    expect(big.advisories.removed).toContain('dense-scene');
    expect(own.has('dense-scene')).toBe(true);
    // A box that fits a landscape frame runs off a portrait one: the diff
    // judges it at the viewport it is given, as previewScene does.
    const caption: SaverSpec = spec([
      { count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'text', strings: ['A caption about twelve hundred px wide'], color: '#ffffff' }, size: [0.06, 0.06], motion: { type: 'static' } },
    ], { units: 'viewport' });
    const bare: SaverSpec = { ...caption, layers: [{ ...caption.layers[0]!, sprite: { kind: 'text', strings: ['short'], color: '#ffffff' } }] };
    const portrait = { width: 1080, height: 1920 };
    expect(new Set(adviseSpec(caption, portrait).map((w) => w.code)).has('text-off-screen')).toBe(true);
    expect(new Set(adviseSpec(caption).map((w) => w.code)).has('text-off-screen')).toBe(false);
    expect(diffScenes(caption, bare, { viewport: portrait }).advisories.removed).toContain('text-off-screen');
    expect(diffScenes(caption, bare).advisories.removed).not.toContain('text-off-screen');
  });
});

describe('perceiveScene across all shipped examples', () => {
  it('every example is perceivable: dots on the map, non-zero coverage, sane bundle', () => {
    for (const s of EXAMPLE_SPECS) {
      const p = perceiveScene(s);
      // sparse-night's stars are sub-cell points, and rendered pixels put NO
      // 80×48 cell over the coverage step (max deviation 0.026). Its coverage
      // is therefore 0 on canvas, and since discs lay their true ink
      // (perception-lab S1-09) the readout agrees. The old floors (> 0.001,
      // then > 0) held only because the grid over-lit sub-cell dots. Every
      // other example must still show coverage, and every one shows dots.
      if (s.id === 'sparse-night') expect(p.coverage, `${s.id} coverage`).toBeGreaterThanOrEqual(0);
      else expect(p.coverage, `${s.id} coverage`).toBeGreaterThan(0);
      expect([...p.braille].some((ch) => ch !== BLANK_BRAILLE && ch !== '\n'), `${s.id} braille has dots`).toBe(true);
      expect(p.dominance.length).toBe(s.layers.length);
      expect(p.motion.length).toBe(s.layers.length);
    }
  });
});

describe('perceiveSequenceFrame (1d — bed + segment)', () => {
  const dark: SaverSpec = {
    schemaVersion: 1, id: 'dark', label: 'Dark',
    background: { type: 'solid', color: '#101010' },
    layers: [{ key: 'dot', count: 1, sprite: { kind: 'circle', radius: [0.02, 0.02], color: '#ffffff' }, motion: { type: 'static' }, position: { x: 0.8, y: 0.8 } }],
  };
  const bed: SaverSpec = {
    schemaVersion: 1, id: 'bed', label: 'Bed',
    background: { type: 'solid', color: '#202030' },
    layers: [{ key: 'orb', count: 1, sprite: { kind: 'circle', radius: [0.15, 0.15], color: '#ffffff' }, motion: { type: 'drift', speed: [0.05, 0.05], angle: 0 }, position: { x: 0.2, y: 0.3 } }],
  };
  const seqOf = (withBed: boolean): IdleSequence => ({
    format: 'idle-sequence', schemaVersion: 1, id: 'p', label: 'P', loop: false, seed: 7,
    ...(withBed ? { bed } : {}),
    segments: [
      { key: 'a', scene: dark, duration: 5000 },
      { key: 'b', scene: { ...dark, id: 'b', layers: [{ ...dark.layers[0]!, key: 'text', sprite: { kind: 'textBlock', text: 'Act II', fontSize: 0.05, maxWidth: 0.5 } }] }, duration: 5000 },
    ],
  });

  it('without a bed it is perceiveScene of the resolved segment at localT, plus the segment field', () => {
    const p = perceiveSequenceFrame(seqOf(false), 6000);
    expect(p.bed).toBe(false);
    expect(p.segment).toEqual({ index: 1, key: 'b', localT: 1000 });
    const plain = perceiveScene(seqOf(false).segments[1]!.scene, { t: 1000, seed: 8 }); // seq.seed 7 + index 1, mirroring the renderer
    expect(p.braille).toBe(plain.braille);
    expect(p.coverage).toBe(plain.coverage);
    expect(p.dominance).toEqual(plain.dominance);
    expect(p.text).toEqual(plain.text);
    expect(p.t).toBe(1000);
  });

  it('with a bed the maps are the composite: more coverage than either alone, bed layers keyed bed:', () => {
    const p = perceiveSequenceFrame(seqOf(true), 2000);
    expect(p.bed).toBe(true);
    expect(p.segment.index).toBe(0);
    const bedAlone = perceiveScene(bed, { t: 2000, seed: 7 });
    const segAlone = perceiveScene(dark, { t: 2000 });
    expect(p.coverage).toBeGreaterThanOrEqual(bedAlone.coverage);
    expect(p.coverage).toBeGreaterThanOrEqual(segAlone.coverage);
    expect(p.coverage).toBeGreaterThan(bedAlone.coverage - 1e-9 + segAlone.coverage * 0.5);
    expect(p.dominance.map((d) => d.key).sort()).toEqual(['bed:orb', 'dot']);
    expect(p.dominance[0]!.key).toBe('bed:orb'); // the big bright orb outranks the dot
    expect(p.dominance.reduce((s, d) => s + d.share, 0)).toBeCloseTo(1, 9);
    expect(p.motion.map((m) => m.key)).toEqual(['bed:orb', 'dot']);
    expect(p.motion[0]!.moving).toBe(true);
    expect(p.motion[1]!.layerIndex).toBe(1); // segment indices shift past the bed's layers
  });

  it("the bed runs on the global clock: its centroid is continuous across the boundary while the segment's clock resets", () => {
    const before = perceiveSequenceFrame(seqOf(true), 4990);
    const after = perceiveSequenceFrame(seqOf(true), 5010);
    expect(before.segment.index).toBe(0);
    expect(after.segment).toEqual({ index: 1, key: 'b', localT: 10 });
    // Assert on the bed's own centroid, not the merged grid: the ink swaps
    // from a dot to a text block across this boundary, so a merged-centroid
    // comparison would depend on that unrelated content change rather than
    // on whether the bed's clock is actually continuous.
    const bx = (T: number) => luminanceGrid(bed, { t: T, seed: 7 }).centroid!.x;
    expect(Math.abs(bx(5010) - bx(4990))).toBeLessThan(0.01);
    expect(after.text.map((t) => t.key)).toEqual(['text']); // segment b's caption, listed after the bed's (none)
    expect(after.text[0]!.layerIndex).toBe(1);
  });

  it('bed advisories are prefixed bed.; the segment background never fires against the bed', () => {
    const p = perceiveSequenceFrame(seqOf(true), 2000);
    for (const a of p.advisories) expect(a.path.startsWith('bed.') || a.path.startsWith('layers')).toBe(true);
  });

  it('renders the bed and segment at the seeds SequenceInstance actually uses (own seed, else seq.seed offset), not raw seq.seed', () => {
    // A single fixed-position entity (the `bed`/`dark` fixtures above) doesn't
    // move when the seed changes, so it can't distinguish a correct seed from
    // a wrong one. This fixture scatters several entities over a position
    // range, so its centroid does depend on which seed rendered it.
    const scatter = (id: string): SaverSpec => ({
      schemaVersion: 1, id, label: id,
      background: { type: 'solid', color: '#000000' },
      layers: [{ count: 12, sprite: { kind: 'circle', radius: [0.02, 0.02], color: '#ffffff' }, motion: { type: 'static' } }],
    });
    const scatterBed = scatter('scatter-bed');
    const scatterSeg = scatter('scatter-seg');
    const seq: IdleSequence = { format: 'idle-sequence', schemaVersion: 1, id: 's', label: 'S', loop: false, seed: 7, bed: scatterBed, segments: [{ key: 'a', scene: scatterSeg, duration: 5000 }] };

    // compile.ts: bed seed = seq.seed + LIMITS.maxSegments; segment 0 seed = seq.seed + 0.
    const bedGrid = luminanceGrid(scatterBed, { t: 1000, seed: 7 + LIMITS.maxSegments });
    const segGrid = luminanceGrid(scatterSeg, { t: 1000, seed: 7 });
    const cells = bedGrid.cells.map((v, i) => Math.min(1, v + segGrid.cells[i]!));
    let cx = 0, dev = 0;
    for (let r = 0; r < bedGrid.rows; r++) {
      for (let c = 0; c < bedGrid.cols; c++) {
        const i = r * bedGrid.cols + c;
        const d = Math.abs(cells[i]! - bedGrid.background[r]!);
        cx += d * (c + 0.5);
        dev += d;
      }
    }
    const expectedCentroidX = cx / dev / bedGrid.cols;

    const p = perceiveSequenceFrame(seq, 1000);
    expect(p.centroid!.x).toBeCloseTo(expectedCentroidX, 9);
    // Sanity: the raw, unoffset seq.seed would have produced a visibly
    // different composite for this fixture — otherwise this test proves
    // nothing about which seed was actually used.
    const bedAtRawSeed = luminanceGrid(scatterBed, { t: 1000, seed: 7 });
    expect(bedAtRawSeed.centroid!.x).not.toBeCloseTo(bedGrid.centroid!.x, 2);
  });

  it('normalizes a valid seq.seed: 0 exactly like SpecInstance does (0 is falsy, so it lands on 1)', () => {
    const scatter: SaverSpec = {
      schemaVersion: 1, id: 'scatter', label: 'Scatter',
      background: { type: 'solid', color: '#000000' },
      layers: [{ count: 12, sprite: { kind: 'circle', radius: [0.02, 0.02], color: '#ffffff' }, motion: { type: 'static' } }],
    };
    // seq.seed: 0 + segment index 0 = a raw candidate seed of 0. SpecInstance's
    // `(seed >>> 0) || 1` would render this with seed 1, not 0.
    const seq: IdleSequence = { format: 'idle-sequence', schemaVersion: 1, id: 's', label: 'S', loop: false, seed: 0, segments: [{ key: 'a', scene: scatter, duration: 5000 }] };
    const atNormalizedSeed = luminanceGrid(scatter, { t: 1000, seed: 1 });
    const atRawZeroSeed = luminanceGrid(scatter, { t: 1000, seed: 0 });
    // buildScene normalizes its own `opts.seed ?? spec.seed` exactly like
    // SpecInstance, so a bare `luminanceGrid(..., { seed: 0 })` call already
    // matches the seed-1 renderer output — not just perceiveSequenceFrame's
    // (already-normalized) segmentRenderSeed path.
    expect(atRawZeroSeed.centroid!.x).toBeCloseTo(atNormalizedSeed.centroid!.x, 9);
    // Sanity: this fixture is seed-sensitive at all (an unrelated seed differs).
    const atOtherSeed = luminanceGrid(scatter, { t: 1000, seed: 2 });
    expect(atOtherSeed.centroid!.x).not.toBeCloseTo(atNormalizedSeed.centroid!.x, 2);
    const p = perceiveSequenceFrame(seq, 1000);
    expect(p.centroid!.x).toBeCloseTo(atNormalizedSeed.centroid!.x, 9);
  });

  it('a settled morph-chained segment renders at its chain root\'s seed, not seq.seed + its own index', () => {
    const shapeA: SaverSpec = {
      schemaVersion: 1, id: 'a', label: 'A',
      background: { type: 'solid', color: '#000000' },
      layers: [{ count: 12, sprite: { kind: 'circle', radius: [0.02, 0.02], color: '#ffffff' }, motion: { type: 'static' } }],
    };
    // Same structural signature as shapeA (same layer count/sprite kind/motion,
    // just a different color) — the morph-eligibility check in `canMorph`
    // only compares structure, so this pair is a legal morph chain.
    const shapeB: SaverSpec = { ...shapeA, id: 'b', layers: [{ ...shapeA.layers[0]!, sprite: { kind: 'circle', radius: [0.02, 0.02], color: '#ff0000' } }] };
    const seq: IdleSequence = {
      format: 'idle-sequence', schemaVersion: 1, id: 's', label: 'S', loop: false, seed: 7,
      segments: [
        { key: 'a', scene: shapeA, duration: 3000, transition: { type: 'morph', dur: 500 } },
        { key: 'b', scene: shapeB, duration: 3000 },
      ],
    };
    // T = 3600: segment 1, localT = 600 — past the 500ms morph window, so the
    // morph has settled and SequenceInstance keeps rendering with the chain
    // root's (segment 0's) seed forever after, never re-seeding at the
    // boundary. seq.seed + index (7 + 1 = 8) would be a different stream.
    const p = perceiveSequenceFrame(seq, 3600);
    expect(p.segment).toEqual({ index: 1, key: 'b', localT: 600 });
    const atChainRootSeed = luminanceGrid(shapeB, { t: 600, seed: 7 });
    const atOwnIndexSeed = luminanceGrid(shapeB, { t: 600, seed: 8 });
    // Sanity: the two candidate seeds actually render differently here.
    expect(atOwnIndexSeed.centroid!.x).not.toBeCloseTo(atChainRootSeed.centroid!.x, 2);
    expect(p.centroid!.x).toBeCloseTo(atChainRootSeed.centroid!.x, 9);
  });
});

describe('chain links without k/maxDist (X541)', () => {
  // A chain ignores both, so dropping them from the shipped Mystify example
  // must not move a single perception number — and none may go NaN.
  const bare: SaverSpec = {
    ...POLYGONS_SPEC,
    layers: POLYGONS_SPEC.layers.map((l) => {
      if (!l.links) return l;
      const { k: _k, maxDist: _maxDist, ...rest } = l.links;
      return { ...l, links: rest };
    }),
  };

  it('perceives the same scene as the spec that sets them', () => {
    expect(POLYGONS_SPEC.layers.some((l) => l.links?.mode === 'chain' && !l.links.falloff)).toBe(true);
    expect(bare.layers.every((l) => !l.links || (l.links.k === undefined && l.links.maxDist === undefined))).toBe(true);
    const a = perceiveScene(POLYGONS_SPEC, { t: 2000 });
    const b = perceiveScene(bare, { t: 2000 });
    expect(b.braille).toBe(a.braille);
    expect(b.coverage).toBe(a.coverage);
    expect(b.dominance).toEqual(a.dominance);
    expect(Number.isFinite(b.coverage)).toBe(true);
    expect(b.dominance.every((d) => Number.isFinite(d.share) && Number.isFinite(d.factors.area))).toBe(true);
  });

  it('advises the same as the spec that sets them', () => {
    expect(adviseSpec(bare)).toEqual(adviseSpec(POLYGONS_SPEC));
  });
});

describe('text under a paint transform (X834)', () => {
  const block = (key: string, x: number, transform?: SaverSpec['layers'][number]['transform']): SaverSpec['layers'][number] => ({
    key, count: 1, position: { x, y: 0.5 }, alpha: [1, 1], motion: { type: 'static' },
    ...(transform ? { transform } : {}),
    sprite: { kind: 'textBlock', text: 'BIG', fontSize: 0.05, maxWidth: 1, lineHeight: 1.1, align: 'center', anchor: 'center', color: '#ffffff', font: '900 Arial', opacity: 1 },
  });
  const unscaled: SaverSpec = { schemaVersion: 1, id: 'tb', label: 'tb', background: { type: 'solid', color: '#000000' }, layers: [block('a', 0.3)] };
  const scaled: SaverSpec = { ...unscaled, layers: [block('a', 0.3, { scale: 2.5, origin: 'anchor' })] };
  const opts = { viewport: { width: 480, height: 270 } };

  it('scales the glyph box in the luminance grid', () => {
    const lit = (s: SaverSpec): number => perceiveScene(s, opts).coverage;
    expect(lit(scaled)).toBeGreaterThan(lit(unscaled) * 3);
  });

  it('reports the scaled glyph size', () => {
    // sizePx is rounded, so allow a pixel either way.
    expect(Math.abs(textSprites(scaled, opts)[0]!.sizePx - textSprites(unscaled, opts)[0]!.sizePx * 2.5)).toBeLessThanOrEqual(1.5);
  });
});

// perceiveScene handed adviseSpec the timeline-resolved spec, so every
// timeline-aware advisory was missing from previewScene while publish (which
// calls adviseSpec with the full spec) reported it.
describe('perceiveScene advisories', () => {
  it('match adviseSpec on a scene with a timeline', () => {
    const spec = {
      schemaVersion: 1, id: 'adv', label: 'Adv', background: { type: 'solid', color: '#000000' },
      layers: [{ key: 'dot', count: 1, position: { x: 0.5, y: 0.5 }, sprite: { kind: 'circle', radius: [0.2, 0.2], color: '#ffffff' }, motion: { type: 'static' }, opacity: 1, life: { enter: 1000 } }],
      timeline: { loop: true, duration: 4000, keys: [{ t: 0, path: 'layers.0.opacity', value: 1, dur: 500 }, { t: 2000, path: 'layers.0.opacity', value: 0.2, dur: 500 }] },
    } as unknown as SaverSpec;
    const viewport = { width: 1920, height: 1080 };
    const direct = adviseSpec(spec, viewport, { t: 5000 }).map((a) => a.code).sort();
    expect(direct.length).toBeGreaterThan(0);
    expect(perceiveScene(spec, { viewport, t: 5000 }).advisories.map((a) => a.code).sort()).toEqual(direct);
  });
});
