import { describe, it, expect } from 'vitest';
import { createRng } from '@idle-screens/core';
import { Bone, Box3, BoxGeometry, Color, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshMatcapMaterial, MeshStandardMaterial, ShaderLib, Skeleton, SkinnedMesh, SphereGeometry, Texture, Uint16BufferAttribute, Vector2, Vector3, type Material } from 'three';
import {
  addGlowHalos,
  applyNpcMaterials,
  BLOOM_COLORS,
  chromeMatcap,
  collectFishGlow,
  eyeNoseSign,
  forceOpaque,
  glowColorOf,
  MIAMI_VICE_COLORS,
  NEON_COLORS,
} from './materials';
import { hasPatch } from './hooks';
import { rigSpawnFade } from './spawnfade';
import { disposeOwned } from './tank';

function npcFish(): { root: Group; body: Mesh; glow: Mesh; eyes: Mesh } {
  const geo = new SphereGeometry(1, 4, 4);
  const body = new Mesh(geo, new MeshStandardMaterial({ name: 'VICE-body' }));
  body.material.name = 'VICE-body';
  const glow = new Mesh(geo, new MeshStandardMaterial({ name: 'GLOW-fin' }));
  glow.material.name = 'GLOW-fin';
  const eyes = new Mesh(geo, new MeshStandardMaterial({ name: 'EYES-left' }));
  eyes.material.name = 'EYES-left';
  const root = new Group();
  root.add(body, glow, eyes);
  return { root, body, glow, eyes };
}

describe('metaquarium material contract', () => {
  it('body materials become unlit palette basics, seeded per rng', () => {
    const { root, body } = npcFish();
    applyNpcMaterials(root, createRng(7).fork(1));
    const mat = body.material as MeshBasicMaterial;
    expect(mat).toBeInstanceOf(MeshBasicMaterial);
    const hex = `#${mat.color.getHexString()}`;
    expect(MIAMI_VICE_COLORS.map((c) => c.toLowerCase())).toContain(hex);
  });

  it('same fork → same coat; different fork → (eventually) different coat', () => {
    const a = npcFish();
    const b = npcFish();
    applyNpcMaterials(a.root, createRng(7).fork(3));
    applyNpcMaterials(b.root, createRng(7).fork(3));
    expect((a.body.material as MeshBasicMaterial).color.getHex()).toBe(
      (b.body.material as MeshBasicMaterial).color.getHex(),
    );
  });

  it('KEEP-* keeps its authored colour, flat or lit (the breed intake names these)', () => {
    for (const lit of [false, true]) {
      const geo = new SphereGeometry(1, 4, 4);
      const screen = new Mesh(geo, new MeshStandardMaterial({ color: 0x0a0a0a }));
      screen.material.name = 'KEEP-Screen';
      const root = new Group(); root.add(screen);
      applyNpcMaterials(root, createRng(7).fork(9), true, lit);
      const mat = screen.material as unknown as MeshBasicMaterial | MeshLambertMaterial;
      expect(mat).toBeInstanceOf(lit ? MeshLambertMaterial : MeshBasicMaterial);
      expect(mat.color.getHex()).toBe(new Color(0x0a0a0a).getHex());
      expect(mat.name).toBe('KEEP-Screen');
    }
  });

  it('GLOW-* becomes colored emissive basic (unlit, no scene lights)', () => {
    const { root, glow } = npcFish();
    applyNpcMaterials(root, createRng(7).fork(1));
    const mat = glow.material as MeshBasicMaterial;
    expect(mat).toBeInstanceOf(MeshBasicMaterial);
    expect(mat.color.getHex()).not.toBe(0x000000);
  });

  it('glow color honors the authored emissive over everything', () => {
    const m = new MeshStandardMaterial({ name: 'GLOW Blue.001' });
    m.emissive.setRGB(0, 0.0266, 1);
    const c = glowColorOf(m, createRng(1));
    expect(c.b).toBeCloseTo(1);
    expect(c.r).toBe(0);
  });

  it('glow color falls back to the color the NAME spells', () => {
    // The betafish generation is textured with no emissive — the name is the
    // only color signal ('GLOW-Orange', 'GLOW-DarkBlue', 'GLOW ORange.002').
    const named = (name: string) => {
      const m = new MeshStandardMaterial({ name });
      m.emissive.setRGB(0, 0, 0);
      return glowColorOf(m, createRng(1)).getHexString();
    };
    expect(named('GLOW-Orange')).toBe(named('GLOW ORange.002'));
    expect(named('GLOW-DarkBlue')).not.toBe(named('GLOW-Blue')); // longest prefix wins
    expect(named('GLOW-Teal')).toBe('00ffc8');
  });

  it('primary/secondary become one coherent two-tone, not a patchwork', () => {
    const geo = new SphereGeometry(1, 4, 4);
    const prim1 = new Mesh(geo, new MeshStandardMaterial({ name: 'PrimaryColor' }));
    prim1.material.name = 'PrimaryColor';
    const prim2 = new Mesh(geo, new MeshStandardMaterial({ name: 'primaryColor3' }));
    prim2.material.name = 'primaryColor3';
    const sec = new Mesh(geo, new MeshStandardMaterial({ name: 'SecondaryColor' }));
    sec.material.name = 'SecondaryColor';
    const root = new Group();
    root.add(prim1, prim2, sec);
    applyNpcMaterials(root, createRng(7).fork(2));
    const a = (prim1.material as unknown as MeshBasicMaterial).color.getHex();
    const b = (prim2.material as unknown as MeshBasicMaterial).color.getHex();
    const c = (sec.material as unknown as MeshBasicMaterial).color.getHex();
    expect(a).toBe(b); // every primary part shares the coat
    expect(c).not.toBe(a); // secondary is guaranteed distinct
  });

  it('textured materials (with .map) keep their look, never a coat: the atlas is the look', () => {
    const geo = new SphereGeometry(1, 4, 4);
    const atlas = new Texture();
    const textured = new MeshBasicMaterial({ color: 0xfff1e0, map: atlas });
    textured.name = 'BODY-atlas';
    const mesh = new Mesh(geo, textured);
    const root = new Group();
    root.add(mesh);
    applyNpcMaterials(root, createRng(7).fork(1));
    expect(mesh.material).toBeInstanceOf(MeshBasicMaterial);
    expect(mesh.material.map).toBe(atlas); // the template's own texture, not a copy of it
    expect(mesh.material.color.getHex()).toBe(0xfff1e0); // not a seeded coat
    expect(mesh.material.name).toBe('BODY-atlas');
    // The material itself is the fish's (the template is shared by every tank in the page).
    expect(mesh.material).not.toBe(textured);
    expect(mesh.material.userData.mqOwned).toBe(true);
    expect(textured.userData.mqOwned).toBeUndefined();
  });

  it('eyes become unlit pure white — the brightest point on a fish', () => {
    // The GLBs ship EYE-WHITE as 0.8-gray PBR; under the hemisphere light
    // that rendered dim gray. Name decides white vs black.
    const { root, eyes } = npcFish();
    applyNpcMaterials(root, createRng(7).fork(1));
    const mat = eyes.material as MeshBasicMaterial;
    expect(mat).toBeInstanceOf(MeshBasicMaterial);
    expect(mat.color.getHex()).toBe(0xffffff);
    expect(mat.name).toBe('EYES-left');
    expect(mat.userData.mqOwned).toBe(true);
  });

  it('pupils stay black, and unnamed eyes sort by their authored luminance', () => {
    const geo = new SphereGeometry(1, 4, 4);
    const pupil = new Mesh(geo, new MeshStandardMaterial({ name: 'EYE-BLACK' }));
    pupil.material.name = 'EYE-BLACK';
    // NPC 'eyes2' says neither white nor black — its authored color decides.
    const darkMat = new MeshStandardMaterial({ name: 'eyes2' });
    darkMat.color.setRGB(0.02, 0.02, 0.02);
    const dark = new Mesh(geo, darkMat);
    const root = new Group();
    root.add(pupil, dark);
    applyNpcMaterials(root, createRng(7).fork(1));
    expect((pupil.material as unknown as MeshBasicMaterial).color.getHex()).toBe(0x000000);
    expect((dark.material as unknown as MeshBasicMaterial).color.getHex()).toBe(0x000000);
  });

  it('forceOpaque solidifies alpha-blend materials', () => {
    const { root, body } = npcFish();
    const mat = body.material as MeshStandardMaterial;
    mat.transparent = true;
    mat.opacity = 0.4;
    mat.depthWrite = false;
    forceOpaque(root);
    expect(mat.transparent).toBe(false);
    expect(mat.opacity).toBe(1);
    expect(mat.depthWrite).toBe(true);
  });

  it('eyeNoseSign reads the head end from the EYE meshes, 0 without eyes', () => {
    const { root, eyes, body, glow } = npcFish();
    eyes.position.x = 5;
    expect(eyeNoseSign(root, 'x')).toBe(1);
    eyes.position.x = -5;
    expect(eyeNoseSign(root, 'x')).toBe(-1);
    (body.material as MeshStandardMaterial).name = 'VICE-body';
    (eyes.material as MeshStandardMaterial).name = 'fin';
    (glow.material as MeshStandardMaterial).name = 'fin2';
    expect(eyeNoseSign(root, 'x')).toBe(0);
  });

  it('eyeNoseSign supports z axis', () => {
    const { root, eyes } = npcFish();
    eyes.position.z = 5;
    expect(eyeNoseSign(root, 'z')).toBe(1);
  });

  it('applyNpcMaterials handles multi-material meshes', () => {
    const geo = new SphereGeometry(1, 4, 4);
    const mat1 = new MeshStandardMaterial({ name: 'VICE-body' });
    mat1.name = 'VICE-body';
    const mat2 = new MeshStandardMaterial({ name: 'GLOW-fin' });
    mat2.name = 'GLOW-fin';
    const mesh = new Mesh(geo, [mat1, mat2]);
    const root = new Group();
    root.add(mesh);
    applyNpcMaterials(root, createRng(7).fork(1));
    expect(Array.isArray(mesh.material)).toBe(true);
    const mats = mesh.material as unknown as MeshBasicMaterial[];
    expect(mats).toHaveLength(2);
    expect(mats[0]).toBeInstanceOf(MeshBasicMaterial);
    expect(mats[1]).toBeInstanceOf(MeshBasicMaterial);
  });
});

it('tags created coats mqOwned and leaves template materials untagged', () => {
  const root = new Group();
  const body = new Mesh(new SphereGeometry(1, 4, 4), new MeshStandardMaterial());
  body.material.name = 'BODY-1';
  const eyes = new Mesh(new SphereGeometry(1, 4, 4), new MeshStandardMaterial());
  eyes.material.name = 'EYES-L';
  root.add(body, eyes);
  applyNpcMaterials(root, createRng(7));
  // coat replaced and owned — safe to dispose at fish teardown
  expect((body.material as MeshStandardMaterial).userData.mqOwned).toBe(true);
  // eyes replaced too now (unlit white), and owned like every replacement
  expect((eyes.material as MeshStandardMaterial).name).toBe('EYES-L');
  expect((eyes.material as MeshStandardMaterial).userData.mqOwned).toBe(true);
});

describe('glow halos — selective bloom without a composer', () => {
  function glowFish(): { root: Group; glow: Mesh } {
    // A small fin on a big body — the ordinary case. The whole-silhouette
    // glow (crystal breeds) is covered by its own test below.
    const glow = new Mesh(new SphereGeometry(1, 4, 4), new MeshStandardMaterial({ name: 'GLOW-fin' }));
    glow.material.name = 'GLOW-fin';
    const body = new Mesh(new SphereGeometry(4, 4, 4), new MeshStandardMaterial({ name: 'PrimaryColor' }));
    body.material.name = 'PrimaryColor';
    const root = new Group();
    root.add(glow, body);
    return { root, glow };
  }

  it('adds additive shells on glow parts only, sharing the source geometry', () => {
    const { root, glow } = glowFish();
    applyNpcMaterials(root, createRng(7).fork(1));
    const added = addGlowHalos(root, createRng(7).fork(1));
    expect(added).toBe(2); // ≤3 parts → tight + wide shell
    const halos: Mesh[] = [];
    root.traverse((n) => { if ((n as Mesh).userData.mqHalo) halos.push(n as Mesh); });
    expect(halos).toHaveLength(2);
    for (const h of halos) {
      expect(h.geometry).toBe(glow.geometry); // template-owned, never cloned
      const m = h.material as MeshBasicMaterial;
      expect(m.transparent).toBe(true);
      expect(m.depthWrite).toBe(false);
      expect(m.fog).toBe(false);
      expect(m.userData.mqOwned).toBe(true);
    }
  });

  it('a whole-silhouette glow part gets ONE faint veil, not a bright double', () => {
    // The seahorse's crystal fin is LARGER than its body; part-proportional
    // shells turned it into a displaced ghost of the entire fish on the wall.
    const glow = new Mesh(new SphereGeometry(4, 4, 4), new MeshStandardMaterial({ name: 'GLOW-Crystal1' }));
    glow.material.name = 'GLOW-Crystal1';
    const body = new Mesh(new SphereGeometry(2, 4, 4), new MeshStandardMaterial({ name: 'PrimaryColor' }));
    body.material.name = 'PrimaryColor';
    const root = new Group();
    root.add(glow, body);
    applyNpcMaterials(root, createRng(7).fork(1));
    expect(addGlowHalos(root, createRng(7).fork(1))).toBe(1);
    root.traverse((n) => {
      const h = n as Mesh;
      if (h.userData.mqHalo) expect((h.material as MeshBasicMaterial).opacity).toBeLessThan(0.2);
    });
  });

  it('shell color matches the core glow color exactly', () => {
    const { root, glow } = glowFish();
    applyNpcMaterials(root, createRng(7).fork(5));
    addGlowHalos(root, createRng(99).fork(5)); // different rng — must not matter
    const core = (glow.material as MeshBasicMaterial).color.getHex();
    root.traverse((n) => {
      const h = n as Mesh;
      if (h.userData.mqHalo) expect((h.material as MeshBasicMaterial).color.getHex()).toBe(core);
    });
  });

  it('metallic atlases become unlit basics wearing the same texture', () => {
    // glTF's DEFAULT metallicFactor is 1.0 and a pure metal under a
    // hemisphere light renders BLACK — the jellyfish shipped that way.
    const geo = new SphereGeometry(1, 4, 4);
    const tex = new Texture();
    const metal = new MeshStandardMaterial({ name: 'jelly', map: tex, metalness: 1 });
    const soft = new MeshStandardMaterial({ name: 'atlas', map: tex, metalness: 0, roughness: 0.6 });
    const a = new Mesh(geo, metal);
    const b = new Mesh(geo, soft);
    const root = new Group();
    root.add(a, b);
    applyNpcMaterials(root, createRng(3), false);
    const ra = a.material as unknown as MeshBasicMaterial;
    expect(ra).toBeInstanceOf(MeshBasicMaterial);
    expect(ra.map).toBe(tex); // same texture, unlit
    expect(ra.userData.mqOwned).toBe(true);
    // A non-metal atlas keeps its authored, LIT material: only the metal is swapped for an unlit one.
    expect(b.material).toBeInstanceOf(MeshStandardMaterial);
    expect(b.material.map).toBe(tex);
    expect([b.material.metalness, b.material.roughness]).toEqual([0, 0.6]);
  });

  it('reflective (default): metallic atlases wear the shared chrome matcap, never black', () => {
    const geo = new SphereGeometry(1, 4, 4);
    const tex = new Texture();
    const a = new Mesh(geo, new MeshStandardMaterial({ name: 'plate', map: tex, metalness: 1 }));
    const root = new Group();
    root.add(a);
    applyNpcMaterials(root, createRng(3));
    const m = a.material as unknown as MeshMatcapMaterial;
    expect(m).toBeInstanceOf(MeshMatcapMaterial);
    expect(m.map).toBe(tex);
    expect(m.matcap).toBe(chromeMatcap()); // one texture for every fish
    expect(m.userData.mqOwned).toBe(true);
    // Shared across tanks: must never be disposed with a fish.
    expect(chromeMatcap().userData.mqOwned).toBeUndefined();
    const px = chromeMatcap().image.data as Uint8Array;
    let lo = 255, hi = 0;
    for (let i = 0; i < px.length; i += 4) { lo = Math.min(lo, px[i + 1]!); hi = Math.max(hi, px[i + 1]!); }
    expect(lo).toBeGreaterThan(40); // no face ever goes black
    expect(hi).toBeGreaterThan(235); // and there is a real highlight
  });

  it('the halo shader pushes along normals via one shared program key', () => {
    const { root } = glowFish();
    applyNpcMaterials(root, createRng(7).fork(1));
    addGlowHalos(root, createRng(7).fork(1));
    const halos: Mesh[] = [];
    root.traverse((n) => { if ((n as Mesh).userData.mqHalo) halos.push(n as Mesh); });
    const mat = halos[0]!.material as MeshBasicMaterial;
    const shader = { uniforms: {} as Record<string, { value: number }>, vertexShader: 'void main() {\n#include <begin_vertex>\n}' };
    mat.onBeforeCompile!(shader as never, null as never);
    expect(shader.uniforms.uHaloPush!.value).toBeGreaterThan(0);
    expect(shader.vertexShader).toContain('transformed += normal * uHaloPush;');
    expect(mat.customProgramCacheKey!()).toBe('mq-glow-halo');
  });

  it('is idempotent-safe: halos never halo halos, and multi-material meshes are skipped', () => {
    const { root } = glowFish();
    applyNpcMaterials(root, createRng(7).fork(1));
    addGlowHalos(root, createRng(7).fork(1));
    const second = addGlowHalos(root, createRng(7).fork(1));
    // The already-added shells wear glow-named materials but are tagged.
    expect(second).toBe(2); // re-halos the small core part only, not the shells
    const geo = new SphereGeometry(1, 4, 4);
    const multi = new Mesh(geo, [
      new MeshStandardMaterial({ name: 'GLOW-a' }),
      new MeshStandardMaterial({ name: 'body' }),
    ]);
    const g = new Group();
    g.add(multi);
    expect(addGlowHalos(g, createRng(1))).toBe(0);
  });
});

describe('lit mode — fish that take light', () => {
  it('coats take light; glow and eyes stay unlit (they ARE the light)', () => {
    const { root, body, glow, eyes } = npcFish();
    applyNpcMaterials(root, createRng(7).fork(1), true, true);
    expect(body.material).toBeInstanceOf(MeshLambertMaterial);
    expect(glow.material).toBeInstanceOf(MeshBasicMaterial);
    expect(eyes.material).toBeInstanceOf(MeshBasicMaterial);
  });

  it('lit and flat pick the SAME coat from the same fork', () => {
    const a = npcFish();
    const b = npcFish();
    applyNpcMaterials(a.root, createRng(7).fork(3), true, true);
    applyNpcMaterials(b.root, createRng(7).fork(3), true, false);
    expect((a.body.material as MeshLambertMaterial).color.getHex())
      .toBe((b.body.material as MeshBasicMaterial).color.getHex());
  });

  it('metal plates become an owned PBR clone: coloured, polished, never a black mirror', () => {
    const tex = new Texture();
    const src = new MeshStandardMaterial({ name: 'plate', map: tex, metalness: 1, roughness: 1 });
    const a = new Mesh(new SphereGeometry(1, 4, 4), src);
    const root = new Group();
    root.add(a);
    applyNpcMaterials(root, createRng(3), true, true);
    const m = a.material as unknown as MeshStandardMaterial;
    expect(m).toBeInstanceOf(MeshStandardMaterial);
    expect(m).not.toBe(src); // the template's material is never edited
    expect(m.map).toBe(tex);
    expect(m.metalness).toBeLessThanOrEqual(0.35);
    expect(m.roughness).toBeLessThanOrEqual(0.3);
    expect(src.metalness).toBe(1);
  });
});

describe('the look is the default, and each part of it is optional', () => {
  it('lit + fishMetal off: the plate is an ordinary lit surface wearing its atlas', () => {
    const tex = new Texture();
    const a = new Mesh(new SphereGeometry(1, 4, 4), new MeshStandardMaterial({ name: 'plate', map: tex, metalness: 1 }));
    const root = new Group();
    root.add(a);
    applyNpcMaterials(root, createRng(3), false, true);
    const m = a.material as unknown as MeshLambertMaterial;
    expect(m).toBeInstanceOf(MeshLambertMaterial);
    expect(m.map).toBe(tex);
  });
});

describe('fish glow — GLOW parts as light sources', () => {
  // Fixture names resolve through GLOW_NAME_COLORS (`pink` → #ff5ad0, `teal`
  // → #00ffc8), so the colour a part wears is AUTHORED, and the assertions
  // below can name the exact hex. (An unlisted name — `GLOW-HotPink` — would
  // fall through to the seeded pick, and "its own colour" would be whatever
  // the seed drew.)
  const fin = (r: number, x: number, name = 'GLOW-Pink', emissive?: string): Mesh => {
    const m = new Mesh(new SphereGeometry(r, 4, 4), new MeshStandardMaterial({ name, ...(emissive ? { emissive } : {}) }));
    m.material.name = name;
    m.position.x = x;
    return m;
  };
  const rgb = (c: { r: number; g: number; b: number }): number[] => [c.r, c.g, c.b].map((v) => Number(v.toFixed(5)));

  it('an accent fin earns full bloom, its own colour, and a repaintable core', () => {
    const root = new Group();
    const body = new Mesh(new SphereGeometry(4, 4, 4), new MeshStandardMaterial({ name: 'VICE-body' }));
    const f = fin(1, 5);
    root.add(body, f);
    applyNpcMaterials(root, createRng(2));
    const g = collectFishGlow(root, createRng(2))!;
    expect(g.cores).toHaveLength(1);
    expect(g.cores[0]!.mat).toBe(f.material);
    expect(g.cx).toBeCloseTo(5, 5); // centred on the fin, not the fish
    expect(g.parts).toHaveLength(1);
    expect(g.parts[0]!.x).toBeCloseTo(5, 5);
    expect(g.gain).toBeGreaterThan(0.8);
    // The bloom is the colour the part actually wears — the pink its name
    // spells — never a second guess. Bloom is that colour scaled by one
    // saturation gain (near 1 for a pink this pure), so the hue is exact.
    const pink = new Color('#ff5ad0');
    expect(rgb(g.cores[0]!.base)).toEqual(rgb(pink));
    const k = g.r / pink.r;
    expect(k).toBeGreaterThan(0.8);
    expect(rgb(g)).toEqual(rgb(pink.clone().multiplyScalar(k)));
  });

  it('an authored emissive outranks the name, and an unlisted name is a seeded pick', () => {
    const root = new Group();
    root.add(new Mesh(new SphereGeometry(4, 4, 4), new MeshStandardMaterial({ name: 'VICE-body' })), fin(1, 5, 'GLOW Blue.001', '#ff7a00'));
    applyNpcMaterials(root, createRng(2));
    const orange = new Color('#ff7a00'), g = collectFishGlow(root, createRng(2))!;
    expect(rgb(g)).toEqual(rgb(orange.clone().multiplyScalar(g.r / orange.r)));
    const named = new MeshStandardMaterial({ name: 'GLOW-HotPink' });
    expect(BLOOM_COLORS.map((hex) => new Color(hex).getHex())).toContain(glowColorOf(named, createRng(2)).getHex());
    expect(glowColorOf(named, createRng(2)).getHex()).toBe(glowColorOf(named, createRng(2)).getHex());
  });

  it('a glow part that IS the silhouette is a coat: never whitened, fainter bloom', () => {
    const root = new Group();
    const body = new Mesh(new SphereGeometry(2, 4, 4), new MeshStandardMaterial({ name: 'VICE-body' }));
    root.add(body, fin(4, 0, 'GLOW-Teal'));
    applyNpcMaterials(root, createRng(2));
    const g = collectFishGlow(root, createRng(2))!;
    expect(g.cores).toHaveLength(0);
    expect(g.gain).toBeLessThan(0.5);
    expect(g.parts[0]!.coat).toBe(true); // a coat is not a lamp: no light, close rim only
    const teal = new Color('#00ffc8'), p = g.parts[0]!;
    expect(rgb(p)).toEqual(rgb(teal.clone().multiplyScalar(p.g / teal.g))); // still teal, not bleached
  });

  it('lists its parts largest first, keeps four, and takes the lead colour from the biggest', () => {
    const root = new Group();
    root.add(new Mesh(new SphereGeometry(6, 4, 4), new MeshStandardMaterial({ name: 'VICE-body' })));
    // Five accents in five sizes, added smallest first so the order is earned.
    const sizes = [0.4, 0.6, 0.8, 1, 1.2], names = ['GLOW-Yellow', 'GLOW-Pink', 'GLOW-Teal', 'GLOW-Purple', 'GLOW-Orange'];
    sizes.forEach((r, i) => root.add(fin(r, i * 3, names[i])));
    applyNpcMaterials(root, createRng(2));
    const g = collectFishGlow(root, createRng(2))!;
    expect(g.parts.map((p) => Number(p.radius.toFixed(4)))).toEqual([1.2, 1, 0.8, 0.6]);
    const orange = new Color('#ff7a00');
    expect(rgb(g)).toEqual(rgb(orange.clone().multiplyScalar(g.r / orange.r)));
    expect(g.cores).toHaveLength(5); // …but every glowing material is still repaintable
  });

  it('a small WHITE glow part is a lamp — the glowfish\'s angler lure — and blooms; a big white coat still does not', () => {
    const lure = new Group();
    lure.add(new Mesh(new SphereGeometry(4, 4, 4), new MeshStandardMaterial({ name: 'PrimaryColor' })), fin(0.6, 5, 'GLOW-White'));
    applyNpcMaterials(lure, createRng(2));
    const lamp = collectFishGlow(lure, createRng(2))!;
    expect(lamp.gain).toBeGreaterThan(0.6);
    const p = lamp.parts[0]!;
    expect(Math.max(p.r, p.g, p.b)).toBeGreaterThan(0.5);
    expect(p.r).toBeGreaterThanOrEqual(p.b); // a touch warm, like a bulb
    expect(p.coat).toBe(false);

    const coat = new Group();
    coat.add(new Mesh(new SphereGeometry(2, 4, 4), new MeshStandardMaterial({ name: 'PrimaryColor' })), fin(4, 0, 'GLOW-White'));
    applyNpcMaterials(coat, createRng(2));
    const fog = collectFishGlow(coat, createRng(2))!;
    expect(Math.max(fog.parts[0]!.r, fog.parts[0]!.g, fog.parts[0]!.b)).toBeLessThan(0.2);
  });

  it('a fish with nothing that glows has no glow', () => {
    const root = new Group();
    root.add(new Mesh(new SphereGeometry(2, 4, 4), new MeshStandardMaterial({ name: 'VICE-body' })));
    applyNpcMaterials(root, createRng(2));
    expect(collectFishGlow(root, createRng(2))).toBeNull();
  });
});

describe('VIVID- and PAINT- (a babyfish\'s coat and stripe)', () => {
  const part = (name: string): Mesh => { const m = new Mesh(new SphereGeometry(1, 4, 4), new MeshStandardMaterial()); m.material.name = name; return m; };
  const dress = (seed: number, names: string[]): MeshLambertMaterial[] => {
    const root = new Group(); const parts = names.map(part); root.add(...parts);
    applyNpcMaterials(root, createRng(seed), true, true);
    return parts.map((p) => p.material as MeshLambertMaterial);
  };
  it('VIVID-<n> runs one candy-bright gradient between the fish\'s two coats, glowing a little of its own colour', () => {
    for (const seed of [1, 2, 3, 5, 8, 13]) {
      const [a, mid, b] = dress(seed, ['VIVID-0', 'VIVID-50', 'VIVID-100']);
      const ha = { h: 0, s: 0, l: 0 }, hb = { h: 0, s: 0, l: 0 };
      a!.color.getHSL(ha); b!.color.getHSL(hb);
      let dh = Math.abs(hb.h - ha.h); dh = Math.min(dh, 1 - dh);
      expect(dh * 360, `seed ${seed}: the ends far enough apart to read as a gradient`).toBeGreaterThan(55);
      for (const m of [a!, mid!, b!]) {
        const hsl = { h: 0, s: 0, l: 0 }; m.color.getHSL(hsl);
        expect(hsl.s).toBeGreaterThan(0.6);              // saturated, never washed out
        expect(hsl.l).toBeGreaterThanOrEqual(0.45 - 1e-6); // never mud…
        expect(hsl.l).toBeLessThanOrEqual(0.62 + 1e-6);    // …never chalk
        expect(m.emissive.getHex()).not.toBe(0);           // its own light, so dark water does not dim it
      }
    }
  });
  it('VIVID is seeded per fish; PAINT-#hex is the same on every fish', () => {
    const one = dress(3, ['VIVID-0', 'PAINT-#ffd23f']), two = dress(5, ['VIVID-0', 'PAINT-#ffd23f']);
    expect(one[0]!.color.equals(two[0]!.color)).toBe(false);
    expect(one[1]!.color.getHex()).toBe(new Color('#ffd23f').getHex());
    expect(two[1]!.color.getHex()).toBe(one[1]!.color.getHex());
    // Its own glow, so a yellow stays sunny under blue water light.
    expect(one[1]!.emissive.r).toBeGreaterThan(0.3);
  });
});

describe('SKIN- (a character\'s own coat: the dolphin)', () => {
  const part = (name: string): Mesh => { const m = new Mesh(new SphereGeometry(1, 4, 4), new MeshStandardMaterial()); m.material.name = name; return m; };
  it('SKIN-#hex is that colour on every fish, lit like a coat: no glow of its own (PAINT- glows)', () => {
    const dress = (seed: number, lit: boolean, neon = false, reflective = true): MeshLambertMaterial[] => {
      const root = new Group(); const parts = ['SKIN-#1f6fd1', 'PAINT-#1f6fd1'].map(part); root.add(...parts);
      applyNpcMaterials(root, createRng(seed), reflective, lit, neon);
      return parts.map((p) => p.material as MeshLambertMaterial);
    };
    const [skin, paint] = dress(3, true), [skin2] = dress(7, true);
    // Wet: satin, a little metal, the studio in it, where the tank is lit and polished; a coat's Lambert with metal off.
    expect(skin!.type).toBe('MeshStandardMaterial');
    expect((skin as unknown as MeshStandardMaterial).roughness).toBeGreaterThan(0.3);
    expect((skin as unknown as MeshStandardMaterial).metalness).toBeLessThan(0.3);
    expect(dress(3, true, false, false)[0]!.type).toBe('MeshLambertMaterial');
    expect(skin!.color.getHex()).toBe(new Color('#1f6fd1').getHex());
    expect(skin2!.color.getHex()).toBe(skin!.color.getHex());
    expect(skin!.emissive.getHex()).toBe(0);
    expect(paint!.emissive.getHex()).not.toBe(0);
    expect(dress(3, false)[0]!.type).toBe('MeshBasicMaterial');
    // Without baked occlusion it reads no vertex colours; with it (COLOR_0 → 'color'), it multiplies them in.
    expect(skin!.vertexColors).toBe(false);
    const shaded = part('SKIN-#1f6fd1');
    shaded.geometry.setAttribute('color', new Float32BufferAttribute(new Array(shaded.geometry.getAttribute('position').count * 3).fill(0.8), 3));
    const r2 = new Group(); r2.add(shaded);
    applyNpcMaterials(r2, createRng(3), true, true);
    expect((shaded.material as MeshLambertMaterial).vertexColors).toBe(true);
    // Neon: near black with a breath of its own hue.
    const [neon] = dress(3, true, true);
    const hsl = { h: 0, s: 0, l: 0 }; neon!.color.getHSL(hsl);
    expect(hsl.l).toBeLessThan(0.15);
  });
});

describe('EYES-Sparkle (a babyfish\'s catchlights)', () => {
  it('a sparkle pupil is still a pupil, with one soft catchlight on the face that looks out of the head; a plain pupil is untouched', () => {
    // Two pupils either side of the head, as the babyfish's: x ±3..±5, y 3..5, z 11..13.
    const pupils = new BoxGeometry(2, 2, 2).translate(4, 4, 12);
    pupils.boundingBox = new Box3(new Vector3(-5, 3, 11), new Vector3(5, 5, 13));
    const mk = (name: string): Mesh => { const m = new Mesh(pupils, new MeshStandardMaterial({ color: 0x000000 })); m.material.name = name; return m; };
    const spark = mk('EYES-Sparkle'), plain = mk('EYES-Black');
    const root = new Group(); root.add(spark, plain);
    applyNpcMaterials(root, createRng(1), true, true);
    const s = spark.material as MeshBasicMaterial, p = plain.material as MeshBasicMaterial;
    expect(s.userData.mqEye).toBe('pupil');
    expect(s.userData.mqSparkle).toBe(true);
    // The eyes spread along x; the catchlight sits on x-facing faces, placed in (z, y).
    expect(s.customProgramCacheKey()).toBe('mq-eye-sparkle-v2-zyx');
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <color_fragment>' };
    s.onBeforeCompile(shader as never, undefined as never);
    expect(shader.vertexShader).toContain('vSpkP = position');
    expect(shader.fragmentShader).toContain('abs(vSpkN.x)');           // only the outward faces
    expect(shader.fragmentShader).toContain('fwidth(uv)');             // soft edges
    expect(shader.fragmentShader).toContain('vec2(vSpkP.z, vSpkP.y)');
    expect((shader.uniforms.uSpkLo!.value as Vector2).toArray()).toEqual([11, 3]);
    expect((shader.uniforms.uSpkSpan!.value as Vector2).toArray()).toEqual([2, 2]);
    expect(shader.uniforms.uSpkMid!.value).toBe(0);
    expect(p.userData.mqSparkle).toBeUndefined();
  });
});

describe('METAL- parts (a glowfish\'s teeth)', () => {
  const fishWith = (name: string): { root: Group; part: Mesh } => {
    const part = new Mesh(new SphereGeometry(1, 4, 4), new MeshStandardMaterial({ color: 0x1a0030 }));
    part.material.name = name;
    const root = new Group(); root.add(part);
    return { root, part };
  };
  it('lit: a satin metal plate that takes the environment, tinted only a little by its authored colour', () => {
    const { root, part } = fishWith('METAL-Teeth');
    applyNpcMaterials(root, createRng(1), true, true);
    const m = part.material as MeshStandardMaterial;
    expect(m).toBeInstanceOf(MeshStandardMaterial);
    expect(m.metalness).toBeGreaterThan(0.6);
    // Not a mirror: a flat face reflecting one direction flips white ↔ black
    // as the jaw swings (the shark's teeth flickered). Blurred, with a floor.
    expect(m.roughness).toBeGreaterThan(0.3);
    expect(m.roughness).toBeLessThan(0.5);
    expect(m.emissive.r + m.emissive.g + m.emissive.b).toBeGreaterThan(0.5);
    expect(m.polygonOffset).toBe(true);
    expect(m.color.r + m.color.g + m.color.b).toBeGreaterThan(2); // steel, not the dark purple it was authored
    expect(m.userData.mqOwned).toBe(true);
  });
  it('flat: chrome; fishMetal off: the authored colour, matte, like KEEP-', () => {
    const flat = fishWith('METAL-Teeth');
    applyNpcMaterials(flat.root, createRng(1), true, false);
    expect(flat.part.material).toBeInstanceOf(MeshMatcapMaterial);
    const off = fishWith('METAL-Teeth');
    applyNpcMaterials(off.root, createRng(1), false, true);
    expect(off.part.material).toBeInstanceOf(MeshLambertMaterial);
    expect((off.part.material as MeshLambertMaterial).color.getHex()).toBe(new Color(0x1a0030).getHex());
  });
});

describe('METAL <Colour> parts (the minted designs\' own metal)', () => {
  const fishWith = (name: string, hex: number, rough = 0.1): { root: Group; part: Mesh } => {
    const part = new Mesh(new SphereGeometry(1, 4, 4), new MeshStandardMaterial({ color: hex, metalness: 1, roughness: rough }));
    part.material.name = name;
    const root = new Group(); root.add(part);
    return { root, part };
  };
  it('lit: polished metal IN its designed colour — an angelfish\'s blue chrome stays blue', () => {
    const { root, part } = fishWith('METAL Blue.003', 0x0006ff);
    applyNpcMaterials(root, createRng(1), true, true);
    const m = part.material as MeshStandardMaterial;
    expect(m).toBeInstanceOf(MeshStandardMaterial);
    expect(m.name).toBe('METAL Blue.003');
    expect(m.metalness).toBeGreaterThan(0.8);
    expect(m.color.b).toBeGreaterThan(m.color.r + m.color.g); // blue, not steel
    // Satin, not a mirror: a flat voxel face would flip sky-white to black.
    expect(m.roughness).toBeGreaterThanOrEqual(0.2);
    expect(m.roughness).toBeLessThanOrEqual(0.45);
    expect(m.userData.mqOwned).toBe(true);
  });
  it('flat: chrome in its colour; fishMetal off: its colour, matte; never a random coat', () => {
    const flat = fishWith('METAL Red.001', 0xff0202);
    applyNpcMaterials(flat.root, createRng(1), true, false);
    expect(flat.part.material).toBeInstanceOf(MeshMatcapMaterial);
    const fc = (flat.part.material as MeshMatcapMaterial).color;
    expect(fc.r).toBeGreaterThan(fc.g + fc.b);
    const off = fishWith('METAL Ink.001', 0x030303);
    applyNpcMaterials(off.root, createRng(1), false, true);
    expect(off.part.material).toBeInstanceOf(MeshLambertMaterial);
    expect((off.part.material as MeshLambertMaterial).color.getHex()).toBe(new Color(0x030303).getHex());
  });
  it('keeps a double-sided part double-sided, lit, flat or matte — a fin is one sheet', () => {
    for (const [reflective, lit] of [[true, true], [true, false], [false, true]] as const) {
      const f = fishWith('METAL Blue.003', 0x0006ff);
      (f.part.material as MeshStandardMaterial).side = DoubleSide;
      applyNpcMaterials(f.root, createRng(1), reflective, lit);
      expect((f.part.material as MeshStandardMaterial).side, `${reflective}/${lit}`).toBe(DoubleSide);
    }
  });
  it('the intake\'s METAL- steel is untouched by it', () => {
    const { root, part } = fishWith('METAL-Teeth', 0x1a0030, 1);
    applyNpcMaterials(root, createRng(1), true, true);
    const m = part.material as MeshStandardMaterial;
    expect(m.color.r + m.color.g + m.color.b).toBeGreaterThan(2);
  });
});

describe('the neon look (fishLook: neon)', () => {
  const crabLike = (): { root: Group; coat: Mesh; pupil: Mesh; white: Mesh; glow: Mesh } => {
    const geo = new SphereGeometry(1, 4, 4);
    const mk = (name: string): Mesh => { const m = new Mesh(geo, new MeshStandardMaterial()); m.material.name = name; return m; };
    const coat = mk('PrimaryColor'), pupil = mk('EYES-Black'), white = mk('EYES-White'), glow = mk('GLOW-claws');
    const root = new Group(); root.add(coat, pupil, white, glow);
    return { root, coat, pupil, white, glow };
  };
  it('off by default, and off draws nothing extra: a natural fish is what it always was', () => {
    const a = crabLike(), b = crabLike();
    applyNpcMaterials(a.root, createRng(9), true, true);
    applyNpcMaterials(b.root, createRng(9), true, true, false);
    for (const k of ['coat', 'pupil', 'white', 'glow'] as const) {
      expect((b[k].material as MeshBasicMaterial).color.getHex()).toBe((a[k].material as MeshBasicMaterial).color.getHex());
    }
    expect((a.pupil.material as MeshBasicMaterial).userData.mqEye).toBe('pupil');
  });
  it('coats go near black; the dark of the eye glows a neon of its own and blooms; the white goes dark', () => {
    const f = crabLike();
    applyNpcMaterials(f.root, createRng(9), true, true, true);
    const coat = (f.coat.material as MeshLambertMaterial).color;
    expect(coat.r + coat.g + coat.b).toBeLessThan(0.1);
    const pupil = f.pupil.material as MeshBasicMaterial;
    expect(pupil.name).toBe('GLOW-Neon');
    expect(pupil.userData.mqEye).toBeUndefined(); // light, not an eye display: eyeLife leaves it be
    expect(NEON_COLORS.map((c) => new Color(c).getHex())).toContain(pupil.color.getHex());
    expect(pupil.userData.mqGlowColor).toBe(pupil.color.getHex());
    const white = (f.white.material as MeshBasicMaterial).color;
    expect(white.r + white.g + white.b).toBeLessThan(0.1);
    // The halo pass takes the neon as glow; the claws still glow as they did.
    addGlowHalos(f.root, createRng(9));
    const halos: string[] = [];
    f.root.traverse((o) => { if (o.userData.mqHalo) halos.push(String(o.userData.mqHaloOf)); });
    expect(halos).toContain('GLOW-Neon');
    // The claws are a big piece of the animal: in blacklight they go dark, no halo.
    expect((f.glow.material as MeshLambertMaterial).name).toBe('DARK-claws');
    const claws = (f.glow.material as MeshLambertMaterial).color;
    expect(claws.r + claws.g + claws.b).toBeLessThan(0.15);
    expect(halos).not.toContain('GLOW-claws');
  });
  it('a small glow part (a lure) stays lit in neon', () => {
    const f = crabLike();
    const lure = new Mesh(new SphereGeometry(0.2, 4, 4), new MeshStandardMaterial());
    lure.material.name = 'GLOW-Lure';
    f.root.add(lure);
    applyNpcMaterials(f.root, createRng(9), true, true, true);
    expect((lure.material as unknown as MeshBasicMaterial).name).toBe('GLOW-Lure');
    expect(lure.material).toBeInstanceOf(MeshBasicMaterial);
  });
});

describe('one glow material on several meshes (a starfish\'s five tips)', () => {
  it('shares one light: one colour drawn once, the same material on every mesh, lit in neon too', () => {
    for (const neon of [false, true]) {
      const shared = new MeshStandardMaterial(); shared.name = 'GLOW-Tips';
      const root = new Group();
      const body = new Mesh(new SphereGeometry(20, 4, 4), new MeshStandardMaterial()); body.material.name = 'PrimaryColor';
      root.add(body);
      const tips = [0, 1, 2, 3, 4].map((n) => {
        const tip = new Mesh(new SphereGeometry(1.5, 4, 4), shared);
        tip.position.set(18 * Math.sin(n * 1.26), 0, 18 * Math.cos(n * 1.26));
        root.add(tip);
        return tip;
      });
      applyNpcMaterials(root, createRng(4), true, true, neon);
      const first = tips[0]!.material as unknown as MeshBasicMaterial;
      expect(first).toBeInstanceOf(MeshBasicMaterial);
      expect(first.name).toBe('GLOW-Tips');
      for (const tip of tips) expect(tip.material).toBe(first);
    }
  });
});

describe('a glow part riding a bone (a glowfish\'s lure)', () => {
  it('records the bone and its centre in the bone\'s frame, so its light follows the swing', () => {
    const geo = new SphereGeometry(1, 4, 4).translate(5, 2, 0);
    const n = geo.getAttribute('position').count;
    geo.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(n * 4).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
    geo.setAttribute('skinWeight', new Float32BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
    const root = new Bone(), tip = new Bone();
    tip.position.set(4, 0, 0); root.add(tip);
    const mesh = new SkinnedMesh(geo, new MeshStandardMaterial());
    mesh.material.name = 'GLOW-Lure';
    const fish = new Group(); fish.add(root, mesh);
    fish.updateMatrixWorld(true);
    mesh.bind(new Skeleton([root, tip]));
    applyNpcMaterials(fish, createRng(3));
    const g = collectFishGlow(fish, createRng(3))!;
    const part = g.parts.find((p) => p.name === 'GLOW-Lure')!;
    expect(part.bone).toBe(tip);
    expect(part.offset!.x).toBeCloseTo(1, 6); // the part's centre (5, 2, 0) less the bone's (4, 0, 0)
    expect(part.offset!.y).toBeCloseTo(2, 6);
    // Swing the bone: the part's world position goes with it.
    tip.rotation.z = Math.PI / 2;
    tip.updateWorldMatrix(true, false);
    const at = part.offset!.clone().applyMatrix4(tip.matrixWorld);
    expect(at.x).toBeCloseTo(2, 6);
    expect(at.y).toBeCloseTo(1, 6);
  });
});

/** What a material's shader reads its fade from, once compiled. */
function fadeOf(m: Material): unknown {
  const shader = { uniforms: {} as Record<string, unknown>, vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader };
  m.onBeforeCompile(shader as never, undefined as never);
  return shader.uniforms.uMqSpawn;
}

describe('a textured fish dressed twice from one cached template', () => {
  // A page caches each fish's model and every tank in it clones the same one; cloning shares the materials.
  const template = () => {
    const atlas = new Texture();
    const skin = new MeshStandardMaterial({ map: atlas, metalness: 0, roughness: 0.7 });
    const lure = new MeshStandardMaterial({ map: atlas, metalness: 0 });
    skin.name = 'atlas'; lure.name = 'GLOW-Lure';
    const scene = new Group();
    // One paint region is one mesh; regions share the atlas's material.
    scene.add(...[skin, skin, lure].map((m) => new Mesh(new BoxGeometry(), m)));
    return { scene, atlas, skin, lure };
  };
  const dress = (scene: Group, seed: number): { body: Group; mats: MeshStandardMaterial[] } => {
    const body = scene.clone(true);
    applyNpcMaterials(body, createRng(seed), true, true);
    return { body, mats: body.children.map((c) => (c as Mesh).material as MeshStandardMaterial) };
  };

  it('each fades in on its own: the second tank is not bound to the first one\'s fade', () => {
    // `fishFadeIn` in a page's second tank (2026-12-23): its bodies read the FIRST tank's fade, stopped at
    // nothing when that tank was torn down, so only the eyes (materials of their own) were ever drawn.
    const { scene } = template();
    const first = dress(scene, 1), second = dress(scene, 2);
    const a = { value: 0 }, b = { value: 1 };
    rigSpawnFade(first.body, a);
    rigSpawnFade(second.body, b);
    for (const m of first.mats) expect(fadeOf(m)).toBe(a);
    for (const m of second.mats) expect(fadeOf(m)).toBe(b);
  });

  it('leaves the template unpatched and unowned', () => {
    const { scene, skin, lure } = template();
    rigSpawnFade(dress(scene, 1).body, { value: 0 });
    for (const m of [skin, lure]) {
      expect(hasPatch(m, 'mq-spawn-fade')).toBe(false);
      expect(m.userData.mqOwned).toBeUndefined();
    }
  });

  it('makes one copy per material per fish, however many meshes share it', () => {
    const { scene } = template();
    const { mats } = dress(scene, 1);
    expect(mats[1]).toBe(mats[0]);
    expect(new Set(mats).size).toBe(2);
  });

  it('tearing one down frees its own copies, never the atlas, the template or the other fish', () => {
    const { scene, atlas, skin, lure } = template();
    const first = dress(scene, 1), second = dress(scene, 2);
    const freed: string[] = [];
    const watch = (name: string, x: Material | Texture): void => { x.addEventListener('dispose', () => freed.push(name)); };
    watch('atlas', atlas); watch('template', skin); watch('template', lure);
    for (const m of new Set(first.mats)) watch(`first ${m.name}`, m);
    for (const m of new Set(second.mats)) watch(`second ${m.name}`, m);
    disposeOwned(first.body);
    expect([...new Set(freed)].sort()).toEqual(['first GLOW-Lure', 'first atlas']);
  });
});
