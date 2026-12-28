// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createRng, type SaverInstance } from '@idle-screens/core';
import { compileSaver, hasHotspots } from './compile';
import { lerpSpec, morphNothingMorphable, structuralSignature } from './steer';
import { resolveTimelineAt } from './timeline';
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
    expect(inst.hotspots().map((h) => [h.entity, h.info.title])).toEqual([[0, 'one'], [1, 'two']]);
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

  it('leaves out what is not on screen', () => {
    const between = dot({ info: { title: 'between pings' }, emit: { every: 10000, life: 500, jitter: 0 }, count: 2 });
    delete (between as Record<string, unknown>).position;
    expect(mount(scene(between)).hotspots().length).toBeLessThan(2);
    expect(mount(scene(dot({ info: { title: 'clear' }, alpha: [0, 0] }))).hotspots()).toEqual([]);
  });

  it('turns the box with the layer', () => {
    const bar = dot({ info: { title: 'wide' }, sprite: { kind: 'rect', width: [0.2, 0.2], aspect: [0.25, 0.25], color: '#ffffff' }, transform: { rotate: 90, origin: 'anchor' } });
    const [h] = mount(scene(bar)).hotspots();
    expect(h!.halfHeight).toBeGreaterThan(h!.halfWidth * 3);
  });

  it('sizes text by the px in its font and the string showing', () => {
    const text = dot({ info: { title: 't' }, sprite: { kind: 'text', strings: ['abcd'], font: '108px monospace' } });
    const [h] = mount(scene(text)).hotspots();
    // 108px at 1080 is 50px on a 500px-tall screen.
    expect(h!.halfHeight).toBeCloseTo(25);
    expect(h!.halfWidth).toBeCloseTo(55);
  });

  it('covers a streak behind its head, and a drawing as wide as it spans', () => {
    const streak = dot({ info: { title: 's' }, sprite: { kind: 'streak', length: [0.2, 0.2], color: '#ffffff' } });
    expect(mount(scene(streak)).hitTest(420, 250, 0)?.info.title).toBe('s');
    const wide = dot({ info: { title: 'w' }, sprite: { kind: 'polygon', radius: [0.05, 0.05], color: '#ffffff', path: 'M -1 -1 L 1 -1 L 1 1 L -1 1 Z', span: 'width' } });
    expect(mount(scene(wide)).hotspots()[0]!.halfWidth).toBeCloseTo(500);
  });

  it('takes in the pen, and the turn of a stretched drawing', () => {
    const streak = dot({ info: { title: 's' }, sprite: { kind: 'streak', length: [0.2, 0.2], width: 0.04, color: '#ffffff' } });
    expect(mount(scene(streak)).hotspots()[0]!.halfHeight).toBeCloseTo(10);
    const line = { kind: 'polygon', radius: [0.05, 0.05], color: '#ffffff', path: 'M -1 0 L 1 0', fill: false, span: 'width', stroke: { color: '#ffffff', width: 0.4 } };
    const [flat] = mount(scene(dot({ info: { title: 'w' }, sprite: line }))).hotspots();
    expect(flat!.halfWidth).toBeCloseTo(505);
    const [turned] = mount(scene(dot({ info: { title: 'w' }, sprite: line, rotate: 90 }))).hotspots();
    expect(turned!.halfHeight).toBeGreaterThan(400);
  });

  it('boxes a short text block by its words, not its wrap width', () => {
    const block = dot({ info: { title: 'b' }, sprite: { kind: 'textBlock', text: 'ok', maxWidth: 1.5, fontSize: 0.1, anchor: 'center' }, units: undefined });
    const [h] = mount(scene(block)).hotspots();
    expect(h!.halfWidth).toBeLessThan(80);
    expect(h!.x).toBeCloseTo(500);
  });

  it('refuses a hole in the list, a blank title and a link with no host; counts an emoji as one', () => {
    const holey: unknown[] = [{ title: 'a' }];
    holey[2] = { title: 'c' };
    for (const info of [holey, { title: '   ' }, { title: 't', href: 'https://?' }, { title: 't', href: 'https://:443' }]) {
      expect(validateSpec(scene(dot({ info }))).valid, JSON.stringify(info)).toBe(false);
    }
    expect(validateSpec(scene(dot({ info: { title: '🟢'.repeat(120) } }))).valid).toBe(true);
  });

  it('keeps info out of colour glides and morph visibility', () => {
    const a = scene(dot({ info: { title: '#517' } }));
    const b = scene(dot({ info: { title: '#517' }, opacity: 0.5 }));
    expect(lerpSpec(a, b, 0.5).layers[0]!.info).toEqual({ title: '#517' });
    expect(morphNothingMorphable(a, scene(dot({ info: { title: 'other' } })))).toBe(morphNothingMorphable(a, a));
  });

  it('steps a timeline key aimed at info itself', () => {
    for (const [path, value] of [['layers.0.info', { title: '#aabbcc' }], ['layers.0.info.title', '#aabbcc']] as const) {
      const spec = { ...scene(dot({ info: { title: '#517' } })), timeline: { keys: [{ t: 0, path, value, dur: 10000 }] } } as SaverSpec;
      const at = resolveTimelineAt(spec, 5000);
      expect((at.layers[0]!.info as { title: string }).title, path).toBe('#aabbcc');
    }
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
