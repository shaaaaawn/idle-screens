import { test, expect, type Page } from '@playwright/test';

declare global {
  interface Window {
    __idleScreens?: { sleep: () => void; wake: () => void };
  }
}

/** The shape `shoal.ts`'s `stats()` reports at `inspect().shoal`. */
type ShoalStats = { count: number; inView: number | null; out: number; nearest: number; polarisation: number };

/** `inspect().shoal`, or null before the first frame reports one. */
async function shoalStats(page: Page): Promise<ShoalStats | null> {
  return page.evaluate(() => {
    const el = document.querySelector('idle-screen') as unknown as { inspect(): Record<string, unknown> | null };
    return (el.inspect()?.['shoal'] as ShoalStats | null) ?? null;
  });
}

/** The saver host inside <idle-screen>'s shadow root. */
async function surfaceDataset(page: Page): Promise<{ fish: number; env: string; backend: string; draco: boolean }> {
  return page.evaluate(() => {
    const surface = document
      .querySelector('idle-screen')
      ?.shadowRoot?.querySelector<HTMLElement>('.surface');
    return {
      fish: Number(surface?.dataset.mqFish ?? 0),
      env: surface?.dataset.mqEnv ?? '',
      backend: surface?.dataset.mqBackend ?? '',
      draco: surface?.dataset.mqDraco === '1',
    };
  });
}

/**
 * Default metaquarium: mounts a WebGL2 tank, spawns the fish pool, and
 * survives wake/dispose cleanly.
 */
test('MQ1: default tank mounts and populates on WebGL2', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());

  await expect
    .poll(async () => (await surfaceDataset(page)).backend, { timeout: 15_000 })
    .toBe('webgl2');

  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(1);

  const isWebgl2Canvas = await page.evaluate(() => {
    const canvas = document
      .querySelector('idle-screen')
      ?.shadowRoot?.querySelector<HTMLCanvasElement>('.surface canvas');
    return !!canvas && !!canvas.getContext('webgl2');
  });
  expect(isWebgl2Canvas).toBe(true);

  await page.evaluate(() => window.__idleScreens!.wake());
  await expect
    .poll(() =>
      page.evaluate(
        () => !!document.querySelector('idle-screen')?.shadowRoot?.querySelector('.surface canvas'),
      ),
    )
    .toBe(false);
  expect(pageErrors).toEqual([]);
});

/**
 * School variant: fishCount=6, verifies all six are visible in the pool.
 */
test('MQ2: school variant spawns at least 6 fish', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium-school');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());

  await expect
    .poll(async () => (await surfaceDataset(page)).backend, { timeout: 15_000 })
    .toBe('webgl2');

  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 15_000 })
    .toBeGreaterThanOrEqual(6);

  expect(pageErrors).toEqual([]);
});

/**
 * Workbench-churn stability: browsers cap live WebGL contexts (~16) and kill
 * the oldest past the cap, so a mount that leaves one alive breaks the page
 * after enough mounts. Rather than mount past the cap, record every context the
 * page makes and check that a mount's own are lost once it is disposed. Two
 * mounts, to cover a remount.
 */
test('MQ3: a disposed tank leaves no live GL context behind', async ({ page }) => {
  // Three tanks on a CPU renderer: ~10 s on CI, and the polls alone may take longer.
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    const made = new Set<WebGLRenderingContext>();
    (window as unknown as { __gl: typeof made }).__gl = made;
    for (const C of [HTMLCanvasElement, OffscreenCanvas]) {
      const proto = C.prototype as unknown as { getContext(...a: unknown[]): unknown };
      const getContext = proto.getContext;
      proto.getContext = function (this: unknown, ...a: unknown[]) {
        const ctx = getContext.apply(this, a);
        if (ctx && String(a[0]).startsWith('webgl')) made.add(ctx as WebGLRenderingContext);
        return ctx;
      };
    }
  });
  const liveContexts = () =>
    page.evaluate(() => {
      const made = [...(window as unknown as { __gl: Set<WebGLRenderingContext> }).__gl];
      return made.filter((gl) => !gl.isContextLost()).length;
    });
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium');
  await page.waitForFunction(() => !!window.__idleScreens);
  // The playground's own inline stage shows the selected saver, so one tank is
  // up the whole time. Everything beyond it must be gone after each wake.
  await expect.poll(liveContexts, { timeout: 15_000 }).toBe(1);
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.__idleScreens!.sleep());
    await expect
      .poll(async () => (await surfaceDataset(page)).fish, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);
    // The recorder saw this mount's context, so "only one" below means something.
    expect(await liveContexts()).toBe(2);
    await page.evaluate(() => window.__idleScreens!.wake());
    await expect.poll(liveContexts).toBe(1);
  }
  expect(pageErrors).toEqual([]);
});

/**
 * Mix variant: "257:2,100:1" against the local-asset catalog — three fish
 * from two distinct GLB templates, no network. Steering-independence of the
 * population is covered by unit tests; this proves the wired path end-to-end.
 */
test('MQ4: fishMix spawns the expanded population from mixed templates', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium-mix');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());

  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 20_000 })
    .toBe(3);

  const mix = await page.evaluate(() => {
    const surface = document
      .querySelector('idle-screen')
      ?.shadowRoot?.querySelector<HTMLElement>('.surface');
    return surface?.dataset.mqMix ?? '';
  });
  expect(mix).toBe('257:2,100:1');
  expect(pageErrors).toEqual([]);
});

/**
 * Minted fish build from their breed's bundled model and their own paint
 * (src/minted.ts): an angelfish pair, a seahorse and a turtle — all named by
 * their IPFS URLs in the catalog — populate the tank without one request to
 * any gateway. (The bundled path's only fallback IS the gateway ladder, so a
 * full tank with no /ipfs/ request is the bundled path working.)
 */
test('MQ15: minted fish come from the bundle, not IPFS', async ({ page }) => {
  const pageErrors: string[] = [];
  const ipfs: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('request', (r) => { if (r.url().includes('/ipfs/')) ipfs.push(r.url()); });

  await page.goto('/?saver=metaquarium&mq.fishMix=258:1,259:1,457:1,497:1');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());

  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 20_000 })
    .toBe(4);
  expect(ipfs).toEqual([]);
  expect(pageErrors).toEqual([]);
});

/**
 * Atmosphere variant: motes active (dataset-verified), fog depth + floor
 * steered — the Phase 2 params live at non-defaults.
 */
test('MQ5: atmosphere variant activates motes and mounts clean', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium-atmosphere');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());

  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(3);

  const motes = await page.evaluate(() => {
    const surface = document
      .querySelector('idle-screen')
      ?.shadowRoot?.querySelector<HTMLElement>('.surface');
    return Number(surface?.dataset.mqMotes ?? 0);
  });
  expect(motes).toBeGreaterThan(100); // 0.85 × tier cap
  expect(pageErrors).toEqual([]);
});

/**
 * Draco: bundled shark3.glb is KHR_draco_mesh_compression-REQUIRED (62KB vs
 * the 2MB plain shark). Before the decoder shipped, this rendered fallback
 * blobs with no error anywhere — so the assertion that matters is a decoded
 * mesh (`data-mq-draco`), not a network sniff of the worker-fetched wasm.
 */
test('MQ6: a Draco-compressed model decodes and mounts', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium-draco');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());

  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 25_000 })
    .toBeGreaterThanOrEqual(1);

  await expect
    .poll(async () => (await surfaceDataset(page)).draco, { timeout: 45_000 })
    .toBe(true);
  expect(pageErrors).toEqual([]);
});

/**
 * Environments: `void` must render exactly the pre-environment scene (no room
 * objects at all), and a named environment must actually build one. The
 * dataset hook is the honest signal — a ceiling that silently failed to build
 * would still leave fish on screen and look fine in a screenshot.
 */
test('MQ7: void is a no-op and a named environment builds a room', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());
  await expect
    .poll(async () => (await surfaceDataset(page)).env, { timeout: 20_000 })
    .toBe('void');

  await page.goto('/?saver=metaquarium-env-reef');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());
  await expect
    .poll(async () => (await surfaceDataset(page)).env, { timeout: 20_000 })
    .toBe('reef');
  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(1);

  expect(pageErrors).toEqual([]);
});

test('MQ8: the formation branch mounts and populates without errors', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  // MQ2 covers the six-fish population variant, which predates swimStyle and
  // never reaches the carrier code. This is the only test that RUNS the
  // carrier path at all — it proves the branch mounts and spawns, not that
  // the formation holds. The geometry (no two fish inside a body length,
  // extent bounds every slot) is asserted in swim.test.ts, where the maths is
  // reachable without a GPU.
  await page.goto('/?saver=metaquarium-swim-school');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());
  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(6);

  expect(pageErrors).toEqual([]);
});

test('MQ9: the whole unminted NPC cast mounts — all seven breeds, no errors', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  // The whole bundled cast in one scene: the test that catches a decoder or
  // extension regression across the NPC pipeline.
  await page.goto('/?saver=metaquarium-npc');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());
  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 30_000 })
    .toBe(7);

  expect(pageErrors).toEqual([]);
});

test('MQ10: ?lofi=1 mounts the Apple TV 2D tank — icons, no three.js, capturable', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  // Hermetic: every transparent icon is the same 8x8 PNG served from here, so
  // the test proves the backend, not a gateway's mood. Solid opaque magenta —
  // a colour the tank's own palette/gradients never produce — so a fish's
  // presence in the pixels is verifiable, not just its icon being decoded.
  const icon = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAE0lEQVR4nGP4z/D/Pz7MMDIUAACD5r9BB2dd7wAAAABJRU5ErkJggg==',
    'base64',
  );
  await page.route('**/*_transparent_icon.png', (route) =>
    route.fulfill({ body: icon, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } }),
  );
  const chunks: string[] = [];
  page.on('request', (r) => chunks.push(r.url()));

  await page.goto('/?saver=metaquarium&lofi=1');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());

  await expect
    .poll(async () => (await surfaceDataset(page)).backend, { timeout: 15_000 })
    .toBe('lofi');
  // Exact parity count, like MQ9's WebGL check — but lofiRich() ties fish
  // count to the runner's capability tier (8 lean, 13 on 'high'), so accept
  // either rather than assuming this Chromium always resolves 'standard'.
  await expect
    .poll(async () => [8, 13].includes((await surfaceDataset(page)).fish), { timeout: 15_000 })
    .toBe(true);

  // A 2d canvas, one a thumbnail can read (blob-decoded icons never taint),
  // and — the actual point of "icons" — at least one drawn magenta pixel.
  const surface = await page.evaluate(() => {
    const canvas = document
      .querySelector('idle-screen')
      ?.shadowRoot?.querySelector<HTMLCanvasElement>('.surface canvas');
    if (!canvas) return { twoD: false, readable: false, fishVisible: false };
    let readable = false;
    try {
      readable = canvas.toDataURL('image/jpeg').startsWith('data:image/jpeg');
    } catch {
      readable = false;
    }
    let fishVisible = false;
    const g2d = canvas.getContext('2d');
    if (g2d) {
      // Fish draw at globalAlpha 0.55-1 over a dark tank, so a near fish
      // reads as pure magenta and a far one as magenta blended into the
      // background — check the blend, not an exact (255,0,255) match.
      const { data } = g2d.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i]! > 150 && data[i + 1]! < 100 && data[i + 2]! > 150) {
          fishVisible = true;
          break;
        }
      }
    }
    return { twoD: !!g2d, readable, fishVisible };
  });
  expect(surface).toEqual({ twoD: true, readable: true, fishVisible: true });

  // The WebGL tank's chunk (and with it three.js) never loads on this path.
  expect(chunks.filter((u) => /saver-metaquarium\/src\/tank\.ts|\/tank-[\w-]+\.js|node_modules\/.*three/.test(u))).toEqual([]);

  await page.evaluate(() => window.__idleScreens!.wake());
  await expect
    .poll(() =>
      page.evaluate(
        () => !!document.querySelector('idle-screen')?.shadowRoot?.querySelector('.surface canvas'),
      ),
    )
    .toBe(false);
  expect(pageErrors).toEqual([]);
});

/**
 * Ambient shoal + canopy (canopy.ts, tank.ts's shoalCarrier/buildShoal): the
 * school mounts over a dense flora bed without erroring, and inspect().shoal
 * — including its camera-frustum inView metric — comes back well-formed
 * rather than NaN/undefined from a broken canopy lookup or lift-table
 * sample. Neither this path nor the `shoal` param is otherwise exercised
 * anywhere in e2e.
 */
test('MQ11: shoal mounts over a dense canopy and reports a sane inspect().shoal', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium&mq.shoal=1&mq.floraDensity=1&mq.shoalSpeed=1.5');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());

  await expect
    .poll(async () => (await surfaceDataset(page)).backend, { timeout: 15_000 })
    .toBe('webgl2');
  await expect.poll(() => shoalStats(page), { timeout: 15_000 }).not.toBeNull();

  const shoal = await shoalStats(page);
  expect(shoal!.count).toBeGreaterThan(0);
  expect(shoal!.inView).not.toBeNull();
  expect(shoal!.inView).toBeGreaterThanOrEqual(0);
  expect(shoal!.inView).toBeLessThanOrEqual(1);
  expect(shoal!.nearest).toBeGreaterThanOrEqual(0);
  expect(Number.isFinite(shoal!.polarisation)).toBe(true);

  expect(pageErrors).toEqual([]);
});

/**
 * The starfish (a bundled breed drawn in-house, rigged in Blender): it mounts
 * from its own lazy chunk, and its driver (starfish.ts) has it on the floor
 * doing a starfish's business. The NPC cast above is capped at the low
 * tier's eight fish, so it gets its own scene.
 */
test('MQ12: the starfish mounts, rigged, and crawls the floor', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium&mq.fishMix=starfish:2&mq.environment=reef');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());
  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 30_000 })
    .toBe(2);
  const doings = await page.evaluate(() => {
    const report = (document.querySelector('idle-screen') as unknown as { inspect?: () => { fish?: { doing?: string }[] } }).inspect?.();
    return (report?.fish ?? []).map((f) => f.doing);
  });
  expect(doings).toHaveLength(2);
  for (const d of doings) expect(['crawl', 'walk', 'rise', 'sit', 'turn', 'idle', 'look', 'wave', 'stand', 'curl']).toContain(d);

  expect(pageErrors).toEqual([]);
});

/**
 * The starfish dance: an aerobics class mounts, every dancer upright on the
 * same move of the routine (starfish.ts danceAt), no errors.
 */
test('MQ13: starfish aerobics — the class dances one move in unison', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium&mq.fishMix=starfish:4&mq.starfishDance=aerobics&mq.environment=lagoon&mq.floorKind=flat');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());
  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 30_000 })
    .toBe(4);
  const doings = await page.evaluate(() => {
    const report = (document.querySelector('idle-screen') as unknown as { inspect?: () => { fish?: { doing?: string }[] } }).inspect?.();
    return (report?.fish ?? []).map((f) => f.doing);
  });
  expect(doings).toHaveLength(4);
  expect(['march', 'jacks', 'reach', 'kick', 'twist', 'circles', 'disco', 'spin']).toContain(doings[0]);
  expect(new Set(doings).size).toBe(1);

  expect(pageErrors).toEqual([]);
});

/**
 * The partner dance: a couple mounts, both on the same move of the routine,
 * no errors.
 */
test('MQ14: starfish duet — a couple dances the same move together', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/?saver=metaquarium&mq.fishMix=starfish:2&mq.starfishDance=duet&mq.environment=lagoon&mq.floorKind=flat');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());
  await expect
    .poll(async () => (await surfaceDataset(page)).fish, { timeout: 30_000 })
    .toBe(2);
  const doings = await page.evaluate(() => {
    const report = (document.querySelector('idle-screen') as unknown as { inspect?: () => { fish?: { doing?: string }[] } }).inspect?.();
    return (report?.fish ?? []).map((f) => f.doing);
  });
  expect(doings).toHaveLength(2);
  expect(['mambo', 'sway', 'twirl', 'dip', 'lift']).toContain(doings[0]);
  expect(doings[1]).toBe(doings[0]);

  expect(pageErrors).toEqual([]);
});

/**
 * Crystals (propMix): generated scenery builds and reports itself, and a tank
 * that asked for none builds none — the "byte-identical when off" contract,
 * checked at the one place a viewer could see it break.
 */
test('MQ40: propMix grows crystals; a propless tank grows none', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  const props = (): Promise<string | null> => page.evaluate(() => document
    .querySelector('idle-screen')
    ?.shadowRoot?.querySelector<HTMLElement>('.surface')?.dataset.mqProps ?? null);

  await page.goto('/?saver=metaquarium-crystal-habits');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());
  // 5 clusters requested, but a software-GL runner resolves the 'minimal'
  // tier (see MQ10's fish-count check for the same class of flakiness),
  // whose props.clusters budget of 4 clamps the layout — accept either.
  await expect
    .poll(async () => [4, 5].includes(Number(await props())), { timeout: 20_000 })
    .toBe(true);

  await page.goto('/?saver=metaquarium-school');
  await page.waitForFunction(() => !!window.__idleScreens);
  await page.evaluate(() => window.__idleScreens!.sleep());
  await expect.poll(async () => (await surfaceDataset(page)).fish, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
  expect(await props()).toBeNull();
  expect(pageErrors).toEqual([]);
});
