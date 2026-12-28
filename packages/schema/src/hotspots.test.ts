// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createRng, type SaverInstance } from '@idle-screens/core';
import { compileSaver, hasHotspots } from './compile';
import { structuralSignature } from './steer';
import type { SaverSpec } from './types';
import { validateSpec } from './validate';

const dot = (over: Record<string, unknown> = {}) => ({
  count: 1,
  sprite: { kind: 'circle', radius: [0.05, 0.05], color: '#ffffff' },
  motion: { type: 'static' },
  position: { x: 0.5, y: 0.5 },
  ...over,
});
const scene = (...layers: unknown[]) => ({ schemaVersion: 1, id: 'hud', label: 'HUD', layers }) as SaverSpec;

function mount(spec: SaverSpec) {
  // happy-dom has no 2d context; a stub that accepts every call is enough to place entities.
  const gradient = { addColorStop: () => {} };
  const ctx = new Proxy({}, { get: (_t, k) => (String(k).startsWith('create') ? () => gradient : () => ({ width: 0 })), set: () => true });
  const surface = document.createElement('canvas');
  surface.getContext = (() => ctx) as never;
  const inst = compileSaver(spec).mount({ host: document.body, surface, width: 1000, height: 500, dpr: 1, seed: 1, rng: createRng(1), reducedMotion: true }) as SaverInstance;
  if (!hasHotspots(inst)) throw new Error('no hotspots');
  return inst;
}

describe('layer info', () => {
  it('finds the mark under a point, and nothing beside it', () => {
    const inst = mount(scene(dot({ key: 'tribune', info: { title: 'Tribune', href: '/status' } })));
    expect(inst.hitTest(500, 250)).toMatchObject({ key: 'tribune', entity: 0, info: { title: 'Tribune' }, x: 500, y: 250 });
    expect(inst.hitTest(600, 250)).toBeNull();
  });

  it('gives each entity its own entry in order, and none past the end', () => {
    const inst = mount(scene({ ...dot({ count: 3, info: [{ title: 'one' }, { title: 'two' }] }), layout: { type: 'list', gap: 0.2 } }));
    expect(inst.hotspots().map((h) => h.info.title)).toEqual(['one', 'two']);
  });

  it('prefers the layer painted on top, and skips hidden ones', () => {
    const inst = mount(scene(dot({ info: { title: 'under' } }), dot({ info: { title: 'over' } }), dot({ info: { title: 'gone' }, opacity: 0 })));
    expect(inst.hitTest(500, 250)?.info.title).toBe('over');
  });

  it('follows the layer transform', () => {
    const inst = mount(scene(dot({ info: { title: 'moved' }, transform: { x: 0.2 } })));
    expect(inst.hitTest(600, 250)?.info.title).toBe('moved');
  });

  it('is not structural, so new data does not re-seed the layer', () => {
    expect(structuralSignature(scene(dot({ info: { title: 'a' } })))).toBe(structuralSignature(scene(dot({ info: { title: 'b' } }))));
  });

  it('refuses a link that could run script or leave the site by stealth', () => {
    for (const href of ['javascript:alert(1)', '//evil.test', '/\\evil.test', 'http://x.test', 'data:text/html,x']) {
      expect(validateSpec(scene(dot({ info: { title: 't', href } }))).valid, href).toBe(false);
    }
    for (const href of ['/status/prs?view=tribune', 'https://github.com/a/b/pull/1']) {
      expect(validateSpec(scene(dot({ info: { title: 't', href } }))).valid, href).toBe(true);
    }
  });
});
