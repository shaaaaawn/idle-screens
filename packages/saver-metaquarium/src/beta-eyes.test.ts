import { createRng } from '@idle-screens/core';
import { Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Texture, type AnimationClip, type Material, type Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { BETA_LOOK_STYLE, betaPersonality } from './beta';
import { BETA_EYE_BLOCKS, betaEyeCells, rigBetaEyes, type BetaEyeRig } from './beta-eyes';
import { BUNDLED_BREEDS } from './breeds';
import { mintedLook } from './eyes';
import { applyNpcMaterials } from './materials';
import { patchNearFade } from './nearfade';

const load = async (): Promise<{ scene: Object3D; animations: AnimationClip[] }> => {
  const b = Buffer.from((await BUNDLED_BREEDS.betafish!()).default, 'base64');
  return new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), '');
};
/** Every region mesh's geometry: a token is one mesh per paint region, and each eye cell is a region of its own. */
const geometries = (o: Object3D): Mesh['geometry'][] => {
  const out: Mesh['geometry'][] = [];
  o.traverse((n) => { const m = n as Mesh; if (m.isMesh && !out.includes(m.geometry)) out.push(m.geometry); });
  return out;
};

describe('betafish: the painted eyes', () => {
  it('finds both 3×3 eye blocks on the real model, each cell mapped onto its own square of the atlas', async () => {
    const cells = betaEyeCells(geometries((await load()).scene))!;
    expect(cells).not.toBeNull();
    expect(cells.map((e) => e.filter(Boolean).length)).toEqual([9, 9]);
    for (const eye of cells) for (const c of eye) {
      // A cell is a small square of the 512² atlas (~12 texels), inside it — all four corners.
      const at = (a: number, b: number): [number, number] => [c!.o[0] + c!.dz[0] * a + c!.dy[0] * b, c!.o[1] + c!.dz[1] * a + c!.dy[1] * b];
      for (const [u, v] of [at(0, 0), at(1, 0), at(0, 1), at(1, 1)]) {
        expect(u).toBeGreaterThanOrEqual(-1e-6); expect(u).toBeLessThanOrEqual(1 + 1e-6);
        expect(v).toBeGreaterThanOrEqual(-1e-6); expect(v).toBeLessThanOrEqual(1 + 1e-6);
      }
      const side = Math.hypot(...c!.dz) + Math.hypot(...c!.dy);
      expect(side * 512).toBeGreaterThan(10);
      expect(side * 512).toBeLessThan(40);
    }
    // No two cells' squares overlap anywhere in the atlas (a shared texel would bleed one into the other).
    const boxes = cells.flat().map((c) => {
      const us = [0, 1].flatMap((a) => [0, 1].map((b) => c!.o[0] + c!.dz[0] * a + c!.dy[0] * b));
      const vs = [0, 1].flatMap((a) => [0, 1].map((b) => c!.o[1] + c!.dz[1] * a + c!.dy[1] * b));
      return [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)] as const;
    });
    const eps = 0.5 / 512;
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [a0, a1, a2, a3] = boxes[i]!, [b0, b1, b2, b3] = boxes[j]!;
      expect(a1 - eps <= b0 || b1 - eps <= a0 || a3 - eps <= b2 || b3 - eps <= a2, `cells ${i} and ${j}`).toBe(true);
    }
  });

  it('reads every mesh of a token: eye cells split across its regions\' meshes are all found', async () => {
    const all = geometries((await load()).scene);
    // The visible cells, one voxel proud of the flank: no single mesh holds them all.
    for (const g of all) { const one = betaEyeCells(g); expect(one === null || one.flat().some((c) => !c)).toBe(true); }
    expect(betaEyeCells(all)!.map((e) => e.filter(Boolean).length)).toEqual([9, 9]);
  });

  it('reads the eye on the faces you SEE, not the flank wall hidden behind it', async () => {
    // The wall behind the block (x -7.38 / 6.62) is the model's interior region;
    // a shader there animated faces nobody could see.
    expect(BETA_EYE_BLOCKS.map((b) => b.plane)).toEqual([-9.38, 8.62]);
    const all = geometries((await load()).scene);
    let outer = 0;
    for (const g of all) {
      const pos = g.getAttribute('position'), idx = g.index;
      const n = idx ? idx.count : pos.count;
      for (let t = 0; t + 2 < n; t += 3) {
        const xs = [0, 1, 2].map((k) => pos.getX(idx ? idx.getX(t + k) : t + k));
        const zs = [0, 1, 2].map((k) => pos.getZ(idx ? idx.getX(t + k) : t + k));
        if (xs.every((x) => Math.abs(x + 9.38) < 0.02) && Math.min(...zs) > 0 && Math.max(...zs) < 6.5) outer++;
      }
    }
    expect(outer).toBe(18); // nine cells, two triangles each
  });

  it('a model without the blocks is left alone', () => {
    const g = new Group(); g.add(new Mesh(undefined, new MeshBasicMaterial()));
    expect(rigBetaEyes(g)).toBeNull();
    expect(BETA_EYE_BLOCKS).toHaveLength(2);
  });

  it('patches every atlas material once, on its own program key, and takes each eye\'s gaze clamped', async () => {
    const { scene } = await load();
    const mats: MeshBasicMaterial[] = [];
    scene.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh) { const mat = new MeshBasicMaterial({ map: new Texture() }); m.material = mat; mats.push(mat); }
    });
    const rig = rigBetaEyes(scene)!;
    expect(rig.cells).toEqual([9, 9]);
    for (const m of mats) expect(m.customProgramCacheKey()).toContain('mq-beta-eyes-v5');
    const shader = { vertexShader: '#include <begin_vertex>', fragmentShader: '#include <map_pars_fragment>\n#include <map_fragment>', uniforms: {} as Record<string, { value: unknown }> };
    mats[0]!.onBeforeCompile(shader as never, undefined as never);
    expect(shader.vertexShader).toContain('vBetaP = position');
    expect(shader.fragmentShader).toContain('mqBetaEyeUv( vMapUv )');
    rig.set([{ fwd: 3, up: -3 }, { fwd: 0.25, up: 0.5 }]);
    const gaze = shader.uniforms.uBetaGaze!.value as Array<{ x: number; y: number }>;
    expect([gaze[0]!.x, gaze[0]!.y, gaze[1]!.x, gaze[1]!.y]).toEqual([1, -1, 0.25, 0.5]);
  });
});

describe('betafish: the eye rig stacks with the other patches', () => {
  it('a betta rigged after nearFade keeps ONE near fade: the rig is tagged, so the next frame\'s patch is a no-op', async () => {
    // Prod, kelp-cathedral (2026-10-31): nearFade patched, the betta's model arrived and was rigged, and the
    // next frame's nearFade wrapped again over the rig's untagged hook: vMqNearDepth twice, no program.
    const { scene } = await load();
    const mats: MeshBasicMaterial[] = [];
    scene.traverse((o) => { const m = o as Mesh; if (m.isMesh) { const mat = new MeshBasicMaterial({ map: new Texture() }); m.material = mat; mats.push(mat); } });
    for (const m of mats) patchNearFade(m);
    expect(rigBetaEyes(scene)).not.toBeNull();
    for (const m of mats) expect(patchNearFade(m)).toBe(false);
    const shader = { vertexShader: '#include <project_vertex>\n#include <begin_vertex>', fragmentShader: '#include <clipping_planes_fragment>\n#include <map_pars_fragment>\n#include <map_fragment>', uniforms: {} as Record<string, { value: unknown }> };
    mats[0]!.onBeforeCompile(shader as never, undefined as never);
    expect(shader.vertexShader.match(/varying float vMqNearDepth;/g)).toHaveLength(1);
    expect(shader.vertexShader).toContain('vBetaP = position');
  });
});

describe('betafish: one cached model, two tanks', () => {
  const PROBE = { vertexShader: '#include <begin_vertex>', fragmentShader: '#include <map_pars_fragment>\n#include <map_fragment>' };
  const compile = (m: Material) => {
    const s = { ...PROBE, uniforms: {} as Record<string, { value: unknown }> };
    m.onBeforeCompile(s as never, undefined as never);
    return s;
  };
  const skins = (body: Object3D): Material[] => {
    const out: Material[] = [];
    body.traverse((o) => { const m = o as Mesh; if (m.isMesh) out.push(m.material as Material); });
    return out;
  };
  /** The real model in one textured skin, as a token's template wears it. */
  const template = async (): Promise<Object3D> => {
    const { scene } = await load();
    const skin = new MeshStandardMaterial({ map: new Texture(), metalness: 0 });
    skin.name = 'atlas';
    scene.traverse((o) => { const m = o as Mesh; if (m.isMesh) m.material = skin; });
    return scene;
  };

  it('rigged twice on the SAME materials, the eye is declared once (feedback F156: a second tank drew only eyes)', async () => {
    // 0.19.1 wrapped the rig's own shader again for each tank: "'vBetaP' : redefinition", and no body at all.
    const scene = await template();
    expect(rigBetaEyes(scene.clone(true))).not.toBeNull();
    expect(rigBetaEyes(scene.clone(true))).not.toBeNull();
    for (const m of skins(scene)) {
      const s = compile(m);
      expect(s.vertexShader.match(/varying vec3 vBetaP;/g)).toHaveLength(1);
      expect(s.fragmentShader.match(/varying vec3 vBetaP;/g)).toHaveLength(1);
    }
  });

  it('dressed and rigged in each tank, each betta looks with its own eyes', async () => {
    const scene = await template();
    const [first, second] = [1, 2].map((seed) => {
      const body = scene.clone(true);
      applyNpcMaterials(body, createRng(seed), true, true);
      return { body, rig: rigBetaEyes(body)! };
    }) as [{ body: Object3D; rig: BetaEyeRig }, { body: Object3D; rig: BetaEyeRig }];
    first.rig.set([{ fwd: 0, up: 0 }, { fwd: 0, up: 0 }]);
    second.rig.set([{ fwd: 0.5, up: -0.25 }, { fwd: 0.5, up: -0.25 }]);
    const gaze = (body: Object3D): number[] => {
      const v = (compile(skins(body)[0]!).uniforms.uBetaGaze!.value as Array<{ x: number; y: number }>)[0]!;
      return [v.x, v.y];
    };
    expect(gaze(first.body)).toEqual([0, 0]);
    expect(gaze(second.body)).toEqual([0.5, -0.25]);
  });
});

describe('betafish: each temperament looks its own way', () => {
  const cue = { camera: { fwd: 0.8, up: 0.2 }, turn: 0, cruise: 0 };
  const darts = (slot: number, style: Parameters<typeof mintedLook>[4]): number => {
    // How often the gaze jumps: frames where it moves more than a sliver.
    let prev = 0, n = 0;
    for (let t = 0; t < 120; t += 1 / 30) {
      const out = [{ fwd: 0, up: 0 }, { fwd: 0, up: 0 }];
      mintedLook(slot, t, cue, out, style);
      if (Math.abs(out[0]!.fwd - prev) > 0.02) n++;
      prev = out[0]!.fwd;
    }
    return n;
  };
  const of = (temper: string): number => [...Array(80).keys()].find((i) => betaPersonality(i).temper === temper)!;

  it('a fighter\'s eyes dart often; a dreamer\'s drift — they move far less', () => {
    expect(darts(of('fighter'), BETA_LOOK_STYLE.fighter)).toBeGreaterThan(darts(of('dreamer'), BETA_LOOK_STYLE.dreamer));
  });

  it('a showoff seeks the camera more often than a dreamer', () => {
    const atViewer = (slot: number, style: Parameters<typeof mintedLook>[4]): number => {
      let n = 0;
      for (let t = 0; t < 300; t += 0.25) if (mintedLook(slot, t, cue, [{ fwd: 0, up: 0 }, { fwd: 0, up: 0 }], style) === 'viewer') n++;
      return n;
    };
    expect(atViewer(of('showoff'), BETA_LOOK_STYLE.showoff)).toBeGreaterThan(atViewer(of('dreamer'), BETA_LOOK_STYLE.dreamer));
  });

  it('locked on, both eyes hold the viewer whatever else they would do', () => {
    for (let t = 0; t < 30; t += 0.37) {
      const out = [{ fwd: 0, up: 0 }, { fwd: 0, up: 0 }];
      mintedLook(of('fighter'), t, cue, out, { ...BETA_LOOK_STYLE.fighter, lock: 1 });
      for (const e of out) { expect(e.fwd).toBeCloseTo(0.8, 9); expect(e.up).toBeCloseTo(0.2, 9); }
    }
  });

  it('the default look is every other minted breed\'s, unchanged', () => {
    for (let t = 0; t < 30; t += 0.41) {
      const a = [{ fwd: 0, up: 0 }, { fwd: 0, up: 0 }], b = [{ fwd: 0, up: 0 }, { fwd: 0, up: 0 }];
      mintedLook(5, t, cue, a); mintedLook(5, t, cue, b, { hold: [0.7, 2.6], dart: 0.12, amp: 1, viewerEvery: 1, lock: 0 });
      expect(a).toEqual(b);
    }
  });
});
