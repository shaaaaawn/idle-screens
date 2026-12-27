import { describe, it, expect } from 'vitest';
import { flattenPath } from './shapes';
import { validateSpec } from './validate';

describe('path flatten cache (X1517)', () => {
  it('keeps more distinct paths than one heavy scene holds', () => {
    const d = (i: number): string => `M -1 0 L ${i / 1000} 0.5 L 1 0 Z`;
    const first = Array.from({ length: 600 }, (_, i) => flattenPath(d(i)));
    expect(first.every((flat, i) => flattenPath(d(i)) === flat)).toBe(true);
  });
});

describe('refusals name the fix (X1520)', () => {
  const messages = (sprite: object): string => validateSpec({
    schemaVersion: 1, id: 'p', label: 'p', layers: [{ count: 1, sprite, motion: { type: 'static' } }],
  }).errors.map((e) => e.message).join('\n');

  it('says how far a path reaches', () => {
    expect(messages({ kind: 'polygon', radius: [0.1, 0.1], color: '#ffffff', path: 'M -1.2 0 L 1 0 L 0 1 Z' }))
      .toContain('reaches 1.2: divide the path by 1.2 and multiply radius by 1.2');
  });

  it('points a long outline at path', () => {
    const points = Array.from({ length: 48 }, (_, i) => [Math.cos(i / 8), Math.sin(i / 8)]);
    expect(messages({ kind: 'polygon', radius: [0.1, 0.1], color: '#ffffff', points })).toContain('got 48');
  });
});
