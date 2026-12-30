import { describe, it, expect } from 'vitest';
import { MAX_SCENE_PATH_POINTS, flattenPath } from './shapes';
import { fixed5, lerpPathD } from './steer';
import { validateSpec } from './validate';

describe('path flatten cache (X1517)', () => {
  /** Whether a second pass over the paths finds every one of the first pass's results. */
  const keepsAll = (paths: string[]): boolean => {
    const first = paths.map((d) => flattenPath(d));
    return paths.every((d, i) => flattenPath(d) === first[i]);
  };

  it('keeps the most paths one scene can draw: two points each', () => {
    expect(keepsAll(Array.from({ length: MAX_SCENE_PATH_POINTS / 2 }, (_, i) => `M -1 0 L 1 ${i / 10000}`))).toBe(true);
  });

  it('keeps 1,500 detailed outlines, more than the old 2 MB held', () => {
    const outline = (i: number): string => {
      const at = (k: number): string => {
        const r = 0.5 + 0.3 * Math.sin(k * 1.7 + i * 0.37);
        return `${(r * Math.cos(k / 2)).toFixed(4)} ${(r * Math.sin(k / 2)).toFixed(4)}`;
      };
      return `M${at(0)}${Array.from({ length: 24 }, (_, k) => `L${at(k + 1)}`).join('')}Z`;
    };
    expect(keepsAll(Array.from({ length: 1500 }, (_, i) => outline(i)))).toBe(true);
  });
});

describe('a path that is measured but not drawn', () => {
  const square = (r: number, x = 0): string => `M ${x - r} ${-r} L ${x + r} ${-r} L ${x + r} ${r} L ${x - r} ${r} Z`;

  it('counts its outline and its lines without building them', () => {
    const paths = [square(0.5), `${square(0.8)} ${square(0.4)} ${square(0.2)}`, `${square(0.3, -0.5)} ${square(0.3, 0.5)}`, `${square(0.5)} ${square(0.3, 0.5)} ${square(0.2, 0.5)}`, 'M -0.5 0 L 0.5 0', 'M 0 0', 'not a path'];
    for (const d of paths) {
      for (const rule of ['auto', 'nonzero', 'evenodd'] as const) {
        const f = flattenPath(d, rule);
        expect([f.pointCount, f.lineCount]).toEqual([f.points.length, f.lines.length]);
      }
    }
  });

  it('tells a drawing inside the box from one that pokes out by a hair', () => {
    expect(flattenPath(square(1)).within(1.0001)).toBe(true);
    expect(flattenPath(square(1.00009)).within(1.0001)).toBe(true);
    expect(flattenPath(square(1.00011)).within(1.0001)).toBe(false);
    expect(flattenPath('M 0 0 L 1.2 0').within(1.0001)).toBe(false);
  });

  it('gives a stroke the fill ring only when no turn-back was dropped from it', () => {
    const plain = flattenPath('M -0.5 -0.5 L 0 -0.5 L 0.5 -0.5 L 0.5 0.5 L -0.5 0.5 Z');
    expect(plain.lines[0]!.points).toEqual(plain.points);
    // A spur out to x = 0.9 and back, along the top edge's own line.
    const spur = flattenPath('M -0.5 -0.5 L 0.9 -0.5 L 0.5 -0.5 L 0.5 0.5 L -0.5 0.5 Z');
    expect(Math.max(...spur.lines[0]!.points.map(([x]) => x))).toBe(0.9);
  });

  it('keeps the poses a glide returns to while its in-between paths fill the cache', () => {
    const pose = square(0.5);
    const first = flattenPath(pose);
    // About 11 MB of new paths over the run; one table holds 6.
    const long = (i: number): string => `M 0 ${i / 1e6} ${Array.from({ length: 2000 }, (_, k) => `L ${(k % 100) / 100} ${(k % 7) / 10}`).join(' ')} Z`;
    for (let i = 0; i < 90; i++) {
      flattenPath(long(i));
      if (i % 15 === 14) expect(flattenPath(pose)).toBe(first);
    }
  });
});

describe('in-between paths', () => {
  it('rounds every number exactly as toFixed(5) does', () => {
    const awkward = [0, -0, 0.000005, -0.000005, 0.000015, 1.000005, 0.123455, 0.5, -1e-9, 1e-6, 9999.999995, 12345.678915, 1e12, 1e21, NaN, Infinity];
    for (const v of awkward) expect(fixed5(v)).toBe(String(+v.toFixed(5)));
    let seed = 7;
    for (let i = 0; i < 50_000; i++) {
      seed = (seed * 16807) % 2147483647;
      const v = (seed / 2147483647 - 0.5) * 10 ** (i % 6);
      if (fixed5(v) !== String(+v.toFixed(5))) expect(fixed5(v), String(v)).toBe(String(+v.toFixed(5)));
    }
  });

  it('steps when the commands differ, and keeps arc flags whole', () => {
    expect(lerpPathD('M 0 0 L 1 0', 'M 0 0 Q 1 0', 0.5)).toBeNull();
    expect(lerpPathD('M 0 0 L 1 0', 'M 0 0 l 1 0', 0.5)).toBeNull();
    expect(lerpPathD('M 0 0 L 1 0', 'M 0 0 L 1 0 1', 0.5)).toBeNull();
    expect(lerpPathD('M0 0A1 1 0 0 1 1 0', 'M0 0A.5 .5 0 1 1 0 1', 0.5)).toBe('M 0 0 A 0.75 0.75 0 1 1 0.5 0.5');
  });
});

describe('refusals name the fix (X1520)', () => {
  const messages = (sprite: object): string => validateSpec({
    schemaVersion: 1, id: 'p', label: 'p', layers: [{ count: 1, sprite, motion: { type: 'static' } }],
  }).errors.map((e) => e.message).join('\n');
  const drawing = (path: string): object => ({ kind: 'polygon', radius: [0.1, 0.1], color: '#ffffff', path });

  it('says how far a path reaches, and following it fits the same outline', () => {
    // A tilted ellipse: its rotation (30) and flags (1 0) are not lengths, so they stay.
    const arc = (by: number): string => `M ${1.2 / by} 0 A ${1.2 / by} ${0.6 / by} 30 1 0 ${-0.6 / by} ${0.3 / by} Z`;
    const refused = messages(drawing(arc(1)));
    const by = Number(/reaches ([\d.]+): divide its coordinates and arc radii by \1, but not an arc's rotation or flags/.exec(refused)?.[1]);
    expect(by).toBeGreaterThanOrEqual(1.2);
    expect(refused).toContain(`multiply radius by ${by}`);
    expect(messages(drawing(arc(by)))).toBe('');
    const reach = (d: string): number => Math.max(...flattenPath(d).points.flat().map(Math.abs));
    expect(reach(arc(by)) * by).toBeCloseTo(reach(arc(1)), 2);
  });

  it('points a long outline at path', () => {
    const points = Array.from({ length: 48 }, (_, i) => [Math.cos(i / 8), Math.sin(i / 8)]);
    expect(messages({ kind: 'polygon', radius: [0.1, 0.1], color: '#ffffff', points })).toContain('got 48; for more points write the outline as `path`');
  });
});
