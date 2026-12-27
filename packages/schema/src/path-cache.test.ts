import { describe, it, expect } from 'vitest';
import { MAX_SCENE_PATH_POINTS, flattenPath } from './shapes';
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
