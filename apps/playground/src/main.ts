import './workbench';
import {
  createRng,
  defineIdleScreen,
  IdleScreensEngine,
  type IdleScreenElement,
  type IdleScreensConfig,
  type SaverContext,
  type SaverInstance,
  type SaverPlugin,
} from '@idle-screens/core';
import { blackHole, demoTrack } from '@idle-screens/saver-black-hole';
import { tide } from '@idle-screens/saver-tide';
import { limelight } from '@idle-screens/saver-limelight';
import { slipstream } from '@idle-screens/saver-slipstream';
import { catwalk } from '@idle-screens/saver-catwalk';
import { mountOverrideBadge, mqOverrides } from './url-overrides';
import { createMetaquarium as createMetaquariumBase, FISH_CATALOG, NPC_CATALOG, RECIPES, VIGNETTE_CUES } from '@idle-screens/saver-metaquarium';

/**
 * `?mq.<param>=<value>` layers onto EVERY metaquarium scene in the playground
 * (`?saver=metaquarium-world-geode-harbor&mq.water=1`): the way to see one
 * param across the shelves, and to shoot before/after pairs from a script.
 * Numbers parse as numbers; anything else stays a string. While any are set
 * the top bar says so and offers to clear them (url-overrides.ts).
 */
const MQ_URL_PARAMS: Record<string, string | number> = mqOverrides(location.search);
const createMetaquarium: typeof createMetaquariumBase = (opts = {}) =>
  createMetaquariumBase(Object.keys(MQ_URL_PARAMS).length
    ? { ...opts, params: { ...(opts.params ?? {}), ...MQ_URL_PARAMS } as NonNullable<typeof opts.params> }
    : opts);
import { CLASSIC_SAVERS } from '@idle-screens/savers-classic';
import { AURORA_SPEC, COMETS_SPEC, compileSaver, CONSTELLATION_SPEC, DASHBOARD_SPEC, FACETS_SPEC, HAIKU_SPEC, LANTERNS_SPEC, MATRIX_RAIN_SPEC, NOSTALGHIA_CANDLE_SPEC, PINGS_SPEC, POLYGONS_SPEC, ORRERY_SPEC, PROCESSION_SPEC, RELAY_BOARD_SPEC, SAKURA_SPEC, SNOWFALL_SPEC, WARP_TUNNEL_SPEC, WIRING_SPEC } from '@idle-screens/schema';
import type { FlashReport } from '@idle-screens/validator';
import { sampleSaver, sampleStrobe, type ValidateResult } from './validate';
import { buildDevDocs } from './dev-docs';
import { escapeHtml, safeHttpUrl } from './html';
import { wireCapabilitiesHarness, wireSchemaHarness } from './dev-harness';
import { buildBottomDock } from './bottom-dock';
import { buildRightDock } from './right-dock';
import { buildParamsPanel } from './params-panel';
import { buildViewportNav } from './viewport-nav';
import { formatBackendLabel } from './preview-backend';
import { buildEvalsPanel } from './evals/evals-panel';
import { buildSettingsPanel } from './settings-panel';
import { buildGallery, type GalleryGroup } from './gallery';
import { createPreviewOverlay, type PreviewEntry } from './preview-overlay';
import { STAGES, mountStage, mirrorPage, type MountedStage } from './stages';
import { wirePerceptionHarness } from './frame-perception';
// The Draco proof's model: the shark AS DELIVERED (Draco-required), which now
// lives with the breed intake's sources rather than in public/.
import dracoShark from '../../../packages/saver-metaquarium/breeds/source/shark.glb?url';

const SCHEMA_IDS = new Set(['aquarium', 'rain', 'snowfall', 'lanterns', 'sakura', 'dev-dashboard', 'orrery', 'constellation', 'comets', 'aurora', 'warp-tunnel', 'polygons', 'matrix-rain', 'procession', 'nostalghia-candle', 'haiku', 'pings', 'facets', 'relay-board', 'wiring']);

interface SaverGroup {
  id: string;
  label: string;
  savers: SaverPlugin[];
}

/**
 * A public-dir asset URL that respects Vite's `base`.
 *
 * The Pages deploy serves this app under `/idle-screens/` (see `base` below),
 * so a hardcoded `/assets/...` 404s in CI while working perfectly in local
 * dev where base is `/`. That 404 is not confined to the tank either: the
 * gallery mounts the grouped saver on EVERY page, so one missing asset failed
 * every unrelated "no console errors" assertion in the suite — 20 tests,
 * including all 17 worker ones.
 */
const asset = (p: string): string => `${import.meta.env.BASE_URL}${p.replace(/^\//, '')}`;

/** Playground tanks never hit IPFS — gallery live-mounts the grouped default
 *  on every page, and a CORS/504 on dweb.link was failing unrelated e2e. */
const LOCAL_FISH_URL = asset('/assets/metaquarium/fish-257-angelfish.glb');
// Minted samples plus the whole NPC set — every localGlb rebased through
// asset() so the CI base path ('/idle-screens/') keeps working.
const LOCAL_CATALOG = [...FISH_CATALOG, ...NPC_CATALOG].map((f) =>
  f.localGlb ? { ...f, ipfs3d: asset(f.localGlb) } : f,
);
/** `?lofi=1` swaps the tank for the Apple TV's 2D aquarium — transparent-icon
 *  fish on a Canvas2D, no three.js — for QA against the TV and for nostalgia.
 *  Icons come from IPFS, so it stays opt-in here (the gallery mounts this).
 *  Scoped to this one grouped tile only: METAQUARIUM_VARIANTS below (reached
 *  via `?saver=metaquarium-school` etc.) and the rest of the gallery's
 *  metaquarium entries always build the webgl tank regardless of `?lofi=1`
 *  — each is 3D-choreography-specific (formationShape, swimStyle,
 *  cameraDistance/Elevation, maneuver…) with no lofi analogue. */
const LOFI = ['1', 'true', 'on', ''].includes(new URLSearchParams(location.search).get('lofi') ?? 'off');
const playgroundMetaquarium = createMetaquarium({
  params: { fishUrl: LOCAL_FISH_URL },
  // lofi resolves fish icons by id from the live IPFS asset set and can't
  // honor an offline local-GLB catalog (createMetaquarium rejects the
  // combination) — drop the catalog override when lofi is on instead.
  ...(LOFI ? { backend: 'lofi' as const } : { catalog: LOCAL_CATALOG }),
});

const SAVER_GROUPS: SaverGroup[] = [
  { id: 'saver-black-hole', label: '@idle-screens/saver-black-hole', savers: [blackHole] },
  { id: 'saver-tide', label: '@idle-screens/saver-tide', savers: [tide] },
  { id: 'saver-limelight', label: '@idle-screens/saver-limelight', savers: [limelight] },
  { id: 'saver-slipstream', label: '@idle-screens/saver-slipstream', savers: [slipstream] },
  { id: 'saver-catwalk', label: '@idle-screens/saver-catwalk', savers: [catwalk] },
  { id: 'saver-metaquarium', label: '@idle-screens/saver-metaquarium', savers: [playgroundMetaquarium] },
  { id: 'savers-classic', label: '@idle-screens/savers-classic', savers: [...CLASSIC_SAVERS] },
  {
    id: 'schema',
    label: '@idle-screens/schema',
    savers: [
      compileSaver(SNOWFALL_SPEC),
      compileSaver(LANTERNS_SPEC),
      compileSaver(SAKURA_SPEC),
      compileSaver(DASHBOARD_SPEC),
      compileSaver(ORRERY_SPEC),
      compileSaver(CONSTELLATION_SPEC),
      compileSaver(COMETS_SPEC),
      compileSaver(AURORA_SPEC),
      compileSaver(WARP_TUNNEL_SPEC),
      compileSaver(POLYGONS_SPEC),
      compileSaver(MATRIX_RAIN_SPEC),
      compileSaver(PROCESSION_SPEC),
      compileSaver(NOSTALGHIA_CANDLE_SPEC),
      compileSaver(HAIKU_SPEC),
      compileSaver(PINGS_SPEC),
      compileSaver(FACETS_SPEC),
      compileSaver(RELAY_BOARD_SPEC),
      compileSaver(WIRING_SPEC),
    ],
  },
];

/**
 * Engine/harness-only metaquarium variant, deliberately OUTSIDE the groups:
 * the gallery live-mounts every grouped saver, and an extra WebGL tank per
 * page load is exactly the cost tiles must not pay. `?saver=metaquarium-school`
 * and the e2e harness still reach it.
 */
const METAQUARIUM_VARIANTS: SaverPlugin[] = [
  createMetaquarium({
    id: 'metaquarium-school',
    // "Population", not "School": this variant predates swimStyle and only
    // means six fish. `metaquarium-swim-school` is the formation one, and two
    // entries a case-change apart was a trap for whoever read the list next.
    label: 'Metaquarium (6 fish)',
    params: { fishCount: 6, fishUrl: LOCAL_FISH_URL },
    catalog: LOCAL_CATALOG,
  }),
  // Maneuver QA: grazers nose-down over dunes — the posture pass 3 proved
  // impossible before the pitch term. ?saver=metaquarium-graze.
  createMetaquarium({
    id: 'metaquarium-graze',
    label: 'Metaquarium (grazers)',
    params: {
      fishMix: '100:6', swimStyle: 'bottom', maneuver: 'graze',
      maneuverRate: 1.6, maneuverIntensity: 1,
      swimVariance: 0.5, bodyWiggle: 0.4, environment: 'reef',
      cameraDistance: 140, cameraElevation: 18, swimSpeed: 0.7,
    },
    catalog: LOCAL_CATALOG,
  }),
  // Glow QA: the crystal-finned breeds whose whole-silhouette GLOW parts
  // ghosted on the wall (2026-08-25). Close camera on purpose — this is the
  // zoom the report came from. Network-fetch (farm ids), studio-only.
  createMetaquarium({
    id: 'metaquarium-glow',
    label: 'Metaquarium (glow check)',
    params: {
      fishMix: '457:3,497:2,258:1', swimStyle: 'hover', swimVariance: 0.5, bodyWiggle: 0.3,
      environment: 'lagoon', cameraDistance: 110, cameraElevation: 10,
    },
    catalog: LOCAL_CATALOG,
  }),
  // Fish glow QA: GLOW parts as light sources, in the dark where it shows —
  // bloom card, breathing core, colour on the floor under low swimmers, and
  // chrome plates. ?saver=metaquarium-glow-dark (local NPC models).
  createMetaquarium({
    id: 'metaquarium-glow-dark',
    label: 'Metaquarium (glow in the dark)',
    params: {
      fishMix: 'glowfish:2,hackerfish:1,blowfish:1,crab:1,dori:1',
      dracoPath: asset('/draco/'), swimStyle: 'bottom', swimVariance: 0.6, bodyWiggle: 0.35,
      fishGlow: 1, propMix: 'crystal:3@coral', moteDensity: 0.5,
      fogColor: '#020108', floorColor: '#070a12', cameraDistance: 130, cameraElevation: 10,
    },
    catalog: LOCAL_CATALOG,
  }),
  // THE STAGE: one performer, a follow-spot, the house lights down. The beam
  // and its pool of caustics track slot 0 as it crosses; the rest of the cast
  // waits in the dark. ?saver=metaquarium-stage-followspot
  createMetaquarium({
    id: 'metaquarium-stage-followspot', label: 'Metaquarium (stage — follow-spot)',
    params: {
      followSpot: 0, spotStrength: 0.9, fishMix: '257:1@patrol,100:4@drift', swimSpeed: 0.6, swimVariance: 0.4, bodyWiggle: 0.3,
      pathShape: 'crossing', fishGlow: 0.5,
      fogColor: '#01030a', floorColor: '#0a1322', fogNear: 120, fogFar: 650, marineSnow: 0.5,
      cameraDistance: 190, cameraElevation: 14, cameraAzimuth: 0, autoRotate: 0,
    }, catalog: LOCAL_CATALOG,
  }),
  // A DUET under two spots: a's solo, b's solo, then they meet and the pink
  // and the cyan pools cross into white. Cues are the script's beats, 1:1.
  createMetaquarium({
    id: 'metaquarium-stage-duet', label: 'Metaquarium (stage — duet, two spots)',
    params: {
      vignette: 'duet', spotRig: '0/#ff8ad0*26, 1/#7fdcff*26', spotCues: VIGNETTE_CUES.duet!, spotStrength: 0.95,
      fishMix: '100:1,257:1', fishCount: 2, fishGlow: 0.5, bodyWiggle: 0.3,
      fogColor: '#01030a', floorColor: '#0a1322', fogNear: 120, fogFar: 650, marineSnow: 0.5, bubbleVents: 0.3,
      cameraDistance: 170, cameraElevation: 12, cameraAzimuth: 0, autoRotate: 0,
    }, catalog: LOCAL_CATALOG,
  }),
  // A TRIO: three solos, two pairings, the full company, and c's last word
  // alone before the blackout.
  createMetaquarium({
    id: 'metaquarium-stage-trio', label: 'Metaquarium (stage — trio, three spots)',
    params: {
      vignette: 'trio', spotRig: '0/#ffd27a*24, 1/#ff8ad0*24, 2/#7fdcff*24', spotCues: VIGNETTE_CUES.trio!, spotStrength: 0.95,
      fishMix: '100:2,257:1', fishCount: 3, fishGlow: 0.5, bodyWiggle: 0.3,
      fogColor: '#01030a', floorColor: '#0a1322', fogNear: 120, fogFar: 650, marineSnow: 0.5,
      cameraDistance: 185, cameraElevation: 13, cameraAzimuth: 0, autoRotate: 0,
    }, catalog: LOCAL_CATALOG,
  }),
  // The castle as a theatre: two fish meet on the plaza under their own spots
  // and go in through the gate together.
  createMetaquarium({
    id: 'metaquarium-stage-castle-gate', label: 'Metaquarium (stage — two spots at the castle gate)',
    params: {
      landmark: 'castle', horizon: 0.8, skyLanterns: 0.4, crystalScale: 1,
      vignette: '4s: a =plaza, b =left | 7s: a @gate spin | 7s: b >plaza @a hop | 6s: a @b bow, b @a bow | 8s: a b circle plaza | 8s: a >gate, b follow a | 6s: a >courtyard, b >gate | 6s: a >plaza, b >left',
      spotRig: '0/#ffd27a*26, 1/#7fdcff*26', spotCues: '4s:-, 7s:a, 7s:b, 6s:a+b, 8s:a+b, 8s:a+b, 6s:b, 6s:a+b', spotStrength: 0.85,
      fishMix: '100:1,257:1', fishCount: 2, fishGlow: 0.5,
      fogColor: '#060818', floorColor: '#101830', fogNear: 160, fogFar: 900,
      cameraDistance: 200, cameraElevation: 12, cameraAzimuth: 0, autoRotate: 0,
    }, catalog: LOCAL_CATALOG,
  }),
  // The same spot on a village: the performer swims the street at night.
  createMetaquarium({
    id: 'metaquarium-stage-spot-harbor', label: 'Metaquarium (stage — spot over the harbor)',
    params: {
      followSpot: 0, spotStrength: 0.8, spotColor: '#dff3ff', fishMix: 'glowfish:1@patrol,100:2,257:2', dracoPath: asset('/draco/'),
      geodeHomes: 3, rockDensity: 0.35, floraDensity: 0.5, bubbleVents: 0.7, marineSnow: 0.5,
      propMix: 'crystal:2@druse/hotpink,crystal:2@spire/orange', crystalGlow: 0.6, swimSpeed: 0.55,
      fogColor: '#04040f', floorColor: '#0c1222', fogNear: 110, fogFar: 650,
      cameraDistance: 200, cameraElevation: 12, cameraAzimuth: 8, autoRotate: 0.3,
    }, catalog: LOCAL_CATALOG,
  }),
  // THE BIG WORLD: crystals at castle scale. A keep and its towers stand out
  // past the swim space as a skyline; the village, rocks and gardens sit in
  // its shadow, and the fish are small in front of it. Tests the large end of
  // everything: fog depth, far plane, glow-card caps, prop budgets.
  createMetaquarium({
    id: 'metaquarium-world-crystal-citadel', label: 'Metaquarium (crystal citadel)',
    params: {
      propMix: 'crystal#keep:1@spire/cyan*6.5,crystal:3@spire/purple*3.6,crystal:2@lotus/blue*2.4,crystal:3@druse/cyan,crystal:2@coral/hotpink',
      crystalWild: 0.8, crystalGlow: 0.9, rockDensity: 0.7, rockVeins: 0.9, geodeHomes: 3, floraDensity: 0.7,
      bubbleVents: 0.6, marineSnow: 0.7, skyLanterns: 0.7, horizon: 1,
      fishMix: '100:4@school,257:3,glowfish:1', dracoPath: asset('/draco/'), swimStyle: 'auto', swimSpeed: 0.5, swimVariance: 0.5, crystalTint: 0.5,
      fogColor: '#03071a', floorColor: '#0a1226', fogNear: 220, fogFar: 1100,
      cameraDistance: 330, cameraElevation: 7, cameraAzimuth: 12, autoRotate: 0.35, moteDensity: 0,
    }, catalog: LOCAL_CATALOG,
  }),
  // The same keep from among the houses: the low, close angle that shows scale.
  createMetaquarium({
    id: 'metaquarium-world-citadel-street', label: 'Metaquarium (citadel, street level)',
    params: {
      propMix: 'crystal#keep:1@spire/seafoam*7,crystal:2@spire/cyan*4,crystal:3@druse/seafoam,crystal:2@coral/yellow',
      crystalWild: 0.8, crystalGlow: 0.85, rockDensity: 0.5, rockVeins: 0.8, geodeHomes: 3, floraDensity: 0.9, bubbleVents: 0.8, marineSnow: 0.8, skyLanterns: 0.7, horizon: 1,
      fishMix: '100:3,257:2', swimStyle: 'drift', swimSpeed: 0.45, swimVariance: 0.5, crystalTint: 0.5,
      fogColor: '#021210', floorColor: '#07201c', fogNear: 180, fogFar: 1000,
      cameraDistance: 165, cameraElevation: 2, cameraAzimuth: 24, autoRotate: 0.3, moteDensity: 0,
    }, catalog: LOCAL_CATALOG,
  }),
  // THE ROCK WORLD: fractured stone is the subject — a field of boulders, the
  // arch and the ridge all split by light, one home tucked among them.
  createMetaquarium({
    id: 'metaquarium-world-mineral-garden', label: 'Metaquarium (mineral garden)',
    params: {
      rockDensity: 1, rockVeins: 1, geodeHomes: 1, floraDensity: 0.3, bubbleVents: 0.55, marineSnow: 0.5, skyLanterns: 0.6, horizon: 1,
      propMix: 'crystal:3@druse/cyan,crystal:2@spire/purple,crystal:1@lotus/blue',
      fishMix: '100:3,257:3', swimStyle: 'patrol', swimSpeed: 0.5, swimVariance: 0.5, crystalTint: 0.5,
      fogColor: '#040916', floorColor: '#0b1525', fogNear: 120, fogFar: 700,
      cameraDistance: 215, cameraElevation: 13, cameraAzimuth: 14, autoRotate: 0.5, moteDensity: 0,
    }, catalog: LOCAL_CATALOG,
  }),
  // COMMUTE: three neighbours come out of their own front doors, meet in the
  // middle of the village, and go home again. The world's marks (home1..3,
  // home1in..3in) are what make them citizens instead of swimmers.
  createMetaquarium({
    id: 'metaquarium-vignette-commute', label: 'Metaquarium (vignette commute — going home)',
    params: {
      geodeHomes: 3, rockDensity: 0.3, rockVeins: 0.6, floraDensity: 0.12, bubbleVents: 0.7, marineSnow: 0.4, skyLanterns: 0.6, horizon: 0.8,
      propMix: 'crystal:3@druse/rainbow', crystalScale: 1, crystalTint: 0.6,
      vignette: '4s: a =home1in, b =home2in, c =home3in | 6s: a >home1 peek | 7s: a >centre, b >home2 | 7s: b >centre @a, a @b | 6s: a @b talk, b @a nod | 7s: c >home3 hop, a @c, b @c | 8s: c >centre | 9s: a b c circle centre | 6s: a @b bow, b @c bow, c @a bow | 7s: a >home1, b >home2, c >home3 | 6s: a >home1in, b >home2in, c >home3in | 5s: a rest, b rest, c rest',
      fishMix: '100:2,257:1', fishCount: 3, fishGlow: 0.5,
      fogColor: '#0a0a1a', floorColor: '#2a1a2a', fogNear: 120, fogFar: 700,
      cameraDistance: 135, cameraElevation: 9, cameraAzimuth: 4, autoRotate: 0,
    }, catalog: LOCAL_CATALOG,
  }),
  // RECIPES: the package's own named scenes, exactly as an agent would publish
  // them over MCP (default catalog, minted ids from IPFS) — so what is on this
  // shelf is what a channel can show. ?saver=metaquarium-recipe-<id>
  ...RECIPES.map((r) => createMetaquarium({
    id: `metaquarium-recipe-${r.id}`, label: `Metaquarium (recipe — ${r.label})`,
    params: { ...r.params, dracoPath: asset('/draco/') },
  })),
  // STUDY: paths. A village and its castle, joined up — every door walks to
  // the hub, the hub has a road to the plaza, trails run out to the crystals.
  createMetaquarium({
    id: 'metaquarium-study-paths', label: 'Metaquarium (study paths)',
    params: {
      paths: 1, geodeHomes: 3, landmark: 'castle', horizon: 0.6, floraDensity: 0.2, bubbleVents: 0.4,
      propMix: 'crystal:2@druse/cyan,crystal:2@spire/orange,crystal:1@lotus/hotpink', crystalScale: 1, crystalTint: 0.6,
      fishMix: '100:2,257:2', swimStyle: 'drift', swimSpeed: 0.5,
      fogColor: '#0a1020', floorColor: '#3a3324', fogNear: 200, fogFar: 1000,
      cameraDistance: 260, cameraElevation: 42, cameraAzimuth: 0, autoRotate: 0.8,
    }, catalog: LOCAL_CATALOG,
  }),
  // STUDY: ride along. The camera follows fish 0 through a busy village —
  // homes, rocks, flora, lanterns overhead — a few lengths behind it, on the
  // path it swam. `-eye` is the same ride from the fish's own eye.
  ...([['follow', 45], ['follow-eye', 0]] as const).map(([name, back]) => createMetaquarium({
    id: `metaquarium-study-${name}`, label: `Metaquarium (study ${name === 'follow' ? 'follow camera' : 'fish-eye view'})`,
    params: {
      cameraFollow: 0, followDistance: back,
      geodeHomes: 3, rockDensity: 0.35, rockVeins: 0.6, floraDensity: 0.4, bubbleVents: 0.6, marineSnow: 0.5, skyLanterns: 0.6, horizon: 0.8, paths: 0.6,
      propMix: 'crystal:2@spire/cyan,crystal:2@druse/hotpink,crystal:1@lotus/yellow', crystalTint: 0.5,
      fishMix: '257:1@patrol,100:3@drift', swimSpeed: 0.7, pathShape: 'wander', fishGlow: 0.5,
      fogColor: '#081428', floorColor: '#1c2238', fogNear: 110, fogFar: 700,
    }, catalog: LOCAL_CATALOG,
  })),
  // STUDY: the jellyfish lanterns, brought down to eye level — three species
  // (lantern, moon, comb), the squeeze rolling down the bell, the lines streaming.
  createMetaquarium({
    id: 'metaquarium-study-jellyfish', label: 'Metaquarium (study jellyfish)',
    params: {
      skyLanterns: 1, skyHeight: 0.3, propMix: 'crystal:1@lotus/hotpink,crystal:1@druse/cyan,crystal:1@spire/yellow,crystal:1@druse/purple', crystalScale: 0.7,
      fishMix: '100:1,257:1', swimStyle: 'drift', swimSpeed: 0.4, marineSnow: 0.4,
      fogColor: '#04081a', floorColor: '#0c1428', fogNear: 160, fogFar: 800,
      cameraDistance: 120, cameraElevation: 6, cameraAzimuth: 0, autoRotate: 1,
    }, catalog: LOCAL_CATALOG,
  }),
  // STUDY: eyes across the breeds. Every minted eye is a pixel grid — 3×3 on a
  // betafish or seahorse, 3×2 on an angelfish, 2×2 on a turtle — and each
  // token's pattern is its own. Hovering close, so blinks and looks can be read.
  createMetaquarium({
    id: 'metaquarium-study-eyes-breeds', label: 'Metaquarium (study eyes — every breed)',
    params: {
      fishMix: '30:1@hover,60:1@hover,180:1@hover,420:1@hover,456:1@hover,480:1@hover,500:1@hover', dracoPath: asset('/draco/'),
      swimSpeed: 0.35, bodyWiggle: 0.2, fishGlow: 0.3, eyeLife: 1,
      fogColor: '#04101c', floorColor: '#0c2030', fogNear: 140, fogFar: 700,
      cameraDistance: 80, cameraElevation: 10, cameraAzimuth: 0, autoRotate: 0.6,
    },
  }),
  // STUDY: eyes. Two fish, close, talking — blinks, saccades, a look at each
  // other, a glance at the lens, wide for the hop, shut for the rest.
  createMetaquarium({
    id: 'metaquarium-study-eyes', label: 'Metaquarium (study eyes)',
    params: {
      vignette: '3s: a =left, b =right | 6s: a >centre @b, b >centre @a | 6s: a @b talk, b @a nod | 5s: b @a hop | 5s: a @b wiggle, b @a | 6s: a @front peek, b @a | 6s: a @b bow, b @a bow | 7s: a rest, b @a | 6s: a >left, b >right',
      fishMix: '100:1,257:1', fishCount: 2, fishGlow: 0.4, eyeLife: 1,
      fogColor: '#04101c', floorColor: '#0c2030', fogNear: 120, fogFar: 600, marineSnow: 0.3,
      cameraDistance: 84, cameraElevation: 16, cameraAzimuth: 0, autoRotate: 0,
    }, catalog: LOCAL_CATALOG,
  }),
  // Study scenes: one subject each, close, slowly orbiting — where a layer is
  // tuned before it goes back into a world. ?saver=metaquarium-study-<name>.
  // Indoors: the room behind the round door — and the small scenes played in
  // it. Two or three fish, a script of beats; ?saver=metaquarium-vignette-<name>.
  ...([
    ['tea', '100:1,257:1', 'a friend calls round for tea', 118, 300],
    ['bedtime', '257:1,100:1', 'lamps, a last word, bed', 112, 235],
    ['seek', '100:1,257:1,glowfish:1', 'hide and seek, three fish', 124, 20],
  ] as const).map(([name, cast, what, dist, az]) =>
    createMetaquarium({
      id: `metaquarium-vignette-${name}`, label: `Metaquarium (vignette ${name} — ${what})`,
      params: {
        interior: 'geode', vignette: name, fishMix: cast, dracoPath: asset('/draco/'),
        bubbleVents: 0.5, crystalTint: 0.7, bodyWiggle: 0.25,
        fogColor: '#0a0616', floorColor: '#1a1020', fogNear: 160, fogFar: 1000,
        cameraDistance: dist, cameraElevation: 14, cameraAzimuth: az, autoRotate: 0.6,
      }, catalog: LOCAL_CATALOG,
    }),
  ),
  createMetaquarium({
    id: 'metaquarium-study-geode-interior', label: 'Metaquarium (study geode interior)',
    params: {
      interior: 'geode', vignette: 'tea', bubbleVents: 0.5, crystalTint: 0.7,
      fishMix: '100:1,257:1', bodyWiggle: 0.25,
      fogColor: '#0a0616', floorColor: '#1a1020', fogNear: 160, fogFar: 1000,
      cameraDistance: 100, cameraElevation: 12, cameraAzimuth: 300, autoRotate: 1.4,
    }, catalog: LOCAL_CATALOG,
  }),
  createMetaquarium({
    id: 'metaquarium-study-flora', label: 'Metaquarium (study flora)',
    params: {
      floraDensity: 1, rockDensity: 0.3, rockVeins: 0.6, marineSnow: 0.5, propMix: 'crystal:2@spire/seafoam,crystal:2@druse/cyan,crystal:1@lotus/yellow',
      fishMix: '100:3,257:2', swimStyle: 'drift', swimSpeed: 0.45, crystalTint: 0.5,
      fogColor: '#031012', floorColor: '#08191a', fogNear: 110, fogFar: 650,
      cameraDistance: 150, cameraElevation: 10, cameraAzimuth: 348, autoRotate: 1.2,
    }, catalog: LOCAL_CATALOG,
  }),
  createMetaquarium({
    id: 'metaquarium-study-rocks', label: 'Metaquarium (study rocks)',
    params: {
      rockDensity: 1, rockVeins: 1, bubbleVents: 0.5, propMix: 'crystal:2@spire/cyan,crystal:2@druse/purple,crystal:1@lotus/hotpink',
      fishMix: '100:2,257:2', swimStyle: 'patrol', swimSpeed: 0.5,
      fogColor: '#04070f', floorColor: '#0a101c', fogNear: 120, fogFar: 700,
      cameraDistance: 170, cameraElevation: 14, cameraAzimuth: 20, autoRotate: 1.2,
    }, catalog: LOCAL_CATALOG,
  }),
  // STUDY: the castle. The landmark on its own — walls, towers, spires, gate
  // and road — orbited slowly so every side gets looked at.
  createMetaquarium({
    id: 'metaquarium-study-castle', label: 'Metaquarium (study castle)',
    params: {
      landmark: 'castle', propMix: 'crystal:2@spire/cyan,crystal:2@druse/purple,crystal:1@lotus/hotpink', crystalScale: 1,
      bubbleVents: 0.4, skyLanterns: 0.5, horizon: 0.8, floraDensity: 0.3,
      fishMix: '100:3,257:2', swimStyle: 'drift', swimSpeed: 0.5, crystalTint: 0.6,
      fogColor: '#060818', floorColor: '#101830', fogNear: 160, fogFar: 900,
      cameraDistance: 300, cameraElevation: 14, cameraAzimuth: 12, autoRotate: 1.5,
    }, catalog: LOCAL_CATALOG,
  }),
  // STUDY: the citadel — the castle's two-storey version, with an upper ward.
  createMetaquarium({
    id: 'metaquarium-study-citadel', label: 'Metaquarium (study citadel, two-storey)',
    params: {
      landmark: 'citadel', propMix: 'crystal:2@spire/cyan,crystal:2@druse/purple,crystal:1@lotus/hotpink', crystalScale: 1,
      bubbleVents: 0.4, skyLanterns: 0.5, horizon: 0.8, floraDensity: 0.3,
      fishMix: '100:3,257:2', swimStyle: 'drift', swimSpeed: 0.5, crystalTint: 0.6,
      fogColor: '#060818', floorColor: '#101830', fogNear: 180, fogFar: 1000,
      cameraDistance: 340, cameraElevation: 20, cameraAzimuth: 14, autoRotate: 1.5,
    }, catalog: LOCAL_CATALOG,
  }),
  createMetaquarium({
    id: 'metaquarium-study-geode', label: 'Metaquarium (study geode)',
    params: {
      geodeHomes: 3, bubbleVents: 0.6, propMix: 'crystal:3@druse/rainbow', crystalScale: 1,
      fishMix: '100:2,257:2', swimStyle: 'drift', swimSpeed: 0.5, crystalTint: 0.6,
      fogColor: '#05060f', floorColor: '#0c1220', fogNear: 120, fogFar: 700,
      cameraDistance: 150, cameraElevation: 9, cameraAzimuth: 6, autoRotate: 1.2,
    }, catalog: LOCAL_CATALOG,
  }),
  // THE HOME WORLD: the village is the subject — three geode homes in a
  // crescent, chimneys going, a few rocks and a little flora around them.
  createMetaquarium({
    id: 'metaquarium-world-geode-harbor', label: 'Metaquarium (geode harbor)',
    params: {
      geodeHomes: 3, rockDensity: 0.35, rockVeins: 0.6, floraDensity: 0.25, bubbleVents: 0.9, marineSnow: 0.45, skyLanterns: 0.8, horizon: 1,
      propMix: 'crystal:2@druse/hotpink,crystal:2@spire/orange,crystal:1@druse/purple',
      fishMix: '100:2,257:1,glowfish:2,crab:1', dracoPath: asset('/draco/'),
      swimStyle: 'auto', swimVariance: 0.5, swimSpeed: 0.55, bodyWiggle: 0.25,
      crystalTint: 0.65, crystalGlow: 0.65, fogColor: '#080718', floorColor: '#10182b',
      cameraDistance: 185, cameraElevation: 10, cameraAzimuth: 6, autoRotate: 0.5,
      fogNear: 110, fogFar: 650,
    }, catalog: LOCAL_CATALOG,
  }),
  // THE FLORA WORLD: the grove is the subject — kelp, reeds and lantern bulbs
  // crowding the crystals they feed on, snow falling through the glow.
  createMetaquarium({
    id: 'metaquarium-world-moonlit-grove', label: 'Metaquarium (moonlit grove)',
    params: {
      floraDensity: 1, rockDensity: 0.3, rockVeins: 0.5, geodeHomes: 1, bubbleVents: 0.3, marineSnow: 0.85, skyLanterns: 1, horizon: 1,
      propMix: 'crystal:3@spire/seafoam,crystal:2@druse/cyan,crystal:1@lotus/yellow',
      fishMix: '100:3,257:2', swimStyle: 'drift', swimSpeed: 0.45, swimVariance: 0.5, crystalTint: 0.5,
      fogColor: '#031012', floorColor: '#08191a', fogNear: 110, fogFar: 650,
      cameraDistance: 200, cameraElevation: 12, cameraAzimuth: 346, autoRotate: 0.5,
    }, catalog: LOCAL_CATALOG,
  }),
  // Crystals (propMix) QA: ?saver=metaquarium-crystal-<name>. Local fish only,
  // so the props are judged without waiting on a gateway.
  createMetaquarium({
    id: 'metaquarium-crystal-lotus',
    label: 'Metaquarium (crystal lotus)',
    params: {
      propMix: 'crystal#hero:1@lotus/hotpink,crystal:1@lotus/orange,crystal:1@lotus/glass',
      fishCount: 3, fishUrl: LOCAL_FISH_URL, swimStyle: 'hover', moteDensity: 0.5,
      fogColor: '#020108', floorColor: '#070a12', cameraDistance: 95, cameraElevation: 20,
    },
    catalog: LOCAL_CATALOG,
  }),
  createMetaquarium({
    id: 'metaquarium-crystal-habits',
    label: 'Metaquarium (crystal habits)',
    params: {
      propMix: 'crystal:1@lotus/hotpink,crystal:1@spire/cyan,crystal:1@druse/yellow,crystal:1@scatter/blue,crystal:1@spire/glass',
      fishCount: 2, fishUrl: LOCAL_FISH_URL, fogColor: '#020108', floorColor: '#070a12',
      cameraDistance: 260, cameraElevation: 22, autoRotate: 3,
    },
    catalog: LOCAL_CATALOG,
  }),
  createMetaquarium({
    id: 'metaquarium-crystal-coral',
    label: 'Metaquarium (crystal coral)',
    params: {
      propMix: 'crystal#hero:1@coral/hotpink,crystal:2@coral/seafoam,crystal:2@coral/orange,crystal:2@druse/purple',
      crystalWild: 1, fishCount: 4, fishUrl: LOCAL_FISH_URL, swimStyle: 'drift', moteDensity: 0.5,
      fogColor: '#020108', floorColor: '#070a12', cameraDistance: 150, cameraElevation: 16, autoRotate: 2,
    },
    catalog: LOCAL_CATALOG,
  }),
  // The same lotus garden twice — `crystalWild` 0 (the measured, regular
  // rosette) against 1 — so the dial can be judged side by side.
  ...([0, 1] as const).map((wild) =>
    createMetaquarium({
      id: `metaquarium-crystal-wild-${wild}`,
      label: `Metaquarium (crystal wild ${wild})`,
      params: {
        propMix: 'crystal:6@lotus/rainbow', crystalWild: wild, fishCount: 2, fishUrl: LOCAL_FISH_URL,
        fogColor: '#020108', floorColor: '#070a12', cameraDistance: 200, cameraElevation: 24,
      },
      catalog: LOCAL_CATALOG,
    }),
  ),
  createMetaquarium({
    id: 'metaquarium-crystal-tint',
    label: 'Metaquarium (crystal tint, opt-in)',
    params: {
      propMix: 'crystal:6@druse/rainbow,crystal:2@lotus/rainbow', crystalTint: 1,
      fishCount: 6, fishUrl: LOCAL_FISH_URL, swimStyle: 'bottom', swimVariance: 0.6,
      fogColor: '#020108', floorColor: '#070a12', cameraDistance: 150, cameraElevation: 10,
    },
    catalog: LOCAL_CATALOG,
  }),
  ...(['abyss', 'reef', 'ice', 'vent', 'universe'] as const).map((env) =>
    createMetaquarium({
      id: `metaquarium-crystal-env-${env}`,
      label: `Metaquarium (crystals in ${env})`,
      params: { environment: env, envProps: 'on', fishCount: 4, fishUrl: LOCAL_FISH_URL, moteDensity: 0.4, cameraDistance: 190, cameraElevation: 16 },
      catalog: LOCAL_CATALOG,
    }),
  ),
  // Choreography showcases: pathShape x formationShape x maneuver.
  // ?saver=metaquarium-choreo-<name>.
  createMetaquarium({
    id: 'metaquarium-choreo-ball',
    label: 'Metaquarium (bait-ball)',
    params: {
      fishMix: '257:12', swimStyle: 'school', formationShape: 'ball', pathShape: 'orbit',
      maneuver: 'dart', maneuverRate: 0.6, maneuverIntensity: 0.8,
      swimVariance: 0.5, bodyWiggle: 0.35, fishUrl: LOCAL_FISH_URL,
      environment: 'abyss', cameraDistance: 260, cameraElevation: 10,
    },
    catalog: LOCAL_CATALOG,
  }),
  createMetaquarium({
    id: 'metaquarium-choreo-line',
    label: 'Metaquarium (single file)',
    params: {
      fishMix: '100:8', swimStyle: 'school', formationShape: 'line', pathShape: 'eight',
      swimVariance: 0.6, bodyWiggle: 0.35,
      environment: 'kelp', cameraDistance: 280, cameraElevation: 22,
    },
    catalog: LOCAL_CATALOG,
  }),
  createMetaquarium({
    id: 'metaquarium-choreo-wedge',
    label: 'Metaquarium (wedge helix)',
    params: {
      // Bundled betafish, not turtles: the studio catalog is network-free
      // and 497 has no local GLB — offline it would fall back to blobs.
      fishMix: '100:7', swimStyle: 'school', formationShape: 'wedge', pathShape: 'helix',
      swimVariance: 0.4, bodyWiggle: 0.3,
      environment: 'ice', cameraDistance: 300, cameraElevation: 18,
    },
    catalog: LOCAL_CATALOG,
  }),
  // The unminted NPC set, whole cast: clip-less models on bodyWiggle, seeded
  // two-tone coats, glow halos on fins/claws. ?saver=metaquarium-npc.
  createMetaquarium({
    id: 'metaquarium-npc',
    label: 'Metaquarium (NPC breeds)',
    params: {
      fishMix: 'blowfish:1,hackerfish:1,glowfish:1,babyfish:1,shark:1,crab:1,dori:1',
      dracoPath: asset('/draco/'),
      swimVariance: 0.6, bodyWiggle: 0.35,
      environment: 'lagoon', cameraDistance: 150, cameraElevation: 12,
    },
    catalog: LOCAL_CATALOG,
  }),
  // Mixed breeds against bundled GLBs: ids resolve through a local-asset
  // catalog so the mix path is network-free (and e2e-deterministic).
  createMetaquarium({
    id: 'metaquarium-mix',
    label: 'Metaquarium (Mix)',
    params: { fishMix: '257:2,100:1' },
    catalog: LOCAL_CATALOG,
  }),
  // Draco proof: the source shark is KHR_draco_mesh_compression-required
  // (62KB vs the 2MB plain shark). Without a decoder this silently renders
  // fallback blobs. The bundled breeds are decoded at intake and never need
  // it, but any host URL may be Draco — so MQ6 keeps proving the decoder,
  // on the untouched source file + /draco/, hermetic.
  createMetaquarium({
    id: 'metaquarium-draco',
    label: 'Metaquarium (Draco)',
    params: {
      fishUrl: dracoShark,
      fishCount: 3,
      cameraDistance: 200,
      // Dev serves the workspace package from src/, where the decoder is not;
      // the playground keeps its own copy in public/ so this is hermetic.
      dracoPath: asset('/draco/'),
    },
  }),
  // Atmosphere pack on full: motes, near murk, teal floor — the Phase 2
  // params at non-default values so the pack is visible on mount.
  // The environment spec's rooms, one variant each so every place is one URL
  // away in the studio: ?saver=metaquarium-env-<name>.
  ...(['abyss', 'reef', 'kelp', 'ice', 'vent', 'lagoon', 'universe'] as const).map((env) =>
    createMetaquarium({
      id: `metaquarium-env-${env}`,
      label: `Metaquarium (${env})`,
      params: { environment: env, fishCount: 4, fishUrl: LOCAL_FISH_URL, moteDensity: 0.4, cameraElevation: 18 },
      catalog: LOCAL_CATALOG,
    }),
  ),
  // Swim styles, one variant each: ?saver=metaquarium-swim-<style>.
  // Variance is turned up so the uniqueness dial is visible at a glance.
  ...(['school', 'drift', 'hover', 'patrol', 'bottom', 'surface'] as const).map((sw) =>
    createMetaquarium({
      id: `metaquarium-swim-${sw}`,
      label: `Metaquarium (${sw})`,
      params: {
        swimStyle: sw, swimVariance: 0.6, fishCount: 8, fishUrl: LOCAL_FISH_URL,
        // The breed models carry no clip, so without this they glide rigid.
        // It is opt-in by default; the studio is where you see it on.
        bodyWiggle: 0.35,
        environment: 'reef',
        // The formation is ~70 units across once spacing is a body length;
        // at 170 you are inside it and see three fish, not a shoal.
        cameraDistance: sw === 'school' ? 250 : 170,
        cameraElevation: 16,
      },
      catalog: LOCAL_CATALOG,
    }),
  ),
  createMetaquarium({
    id: 'metaquarium-atmosphere',
    label: 'Metaquarium (Atmosphere)',
    params: {
      fishCount: 3,
      moteDensity: 0.85,
      moteColor: '#8fe3ff',
      fogNear: 34,
      fogFar: 300,
      fogColor: '#02131f',
      floorColor: '#0d3a33',
    },
    catalog: LOCAL_CATALOG,
  }),
];
// The full metaquarium example suite, one URL each (all e2e-covered):
//   ?saver=metaquarium               hero default (1 fish, pool grows on demand)
//   ?saver=metaquarium-school        fishCount=6 population
//   ?saver=metaquarium-mix           fishMix breeds, local-asset catalog
//   ?saver=metaquarium-atmosphere    motes + fog depth + floor tint
//   ?saver=metaquarium + timeline "metaquarium" profile → 40s all-feature tour
//   (swimSpeed glide, growth, atmosphere — the package demoTrack)

/**
 * Dev-only chaos saver: mounts a canvas, then throws from its own rAF loop —
 * the runtime-fault repro that exercises core's crash ladder (crashSaverId →
 * built-in fault screen). Engine/harness addressable, never in the gallery.
 */
const chaosSaver: SaverPlugin = {
  manifest: {
    id: 'chaos',
    label: 'Chaos (dev)',
    description: 'Throws from its render loop shortly after mount. For crash-path testing.',
    motionIntensity: 'calm',
    timeModel: 'closed-form',
    a11y: { flashSafe: true },
  },
  mount(ctx: SaverContext): SaverInstance {
    const canvas = document.createElement('canvas');
    canvas.width = ctx.width;
    canvas.height = ctx.height;
    canvas.style.cssText = 'display:block;width:100%;height:100%';
    ctx.host.appendChild(canvas);
    const g = canvas.getContext('2d');
    if (g) {
      g.fillStyle = '#123';
      g.fillRect(0, 0, canvas.width, canvas.height);
    }
    const timer = setTimeout(() => {
      throw new Error('chaos: simulated saver runtime fault');
    }, 400);
    return {
      setPaused: () => {},
      resize: () => {},
      dispose: () => {
        clearTimeout(timer);
        canvas.remove();
      },
    };
  },
};

/** Gallery/preview/perception spine: the curated groups only. */
const GROUPED_SAVERS = SAVER_GROUPS.flatMap((g) => g.savers);
/** Engine + harness registry: everything addressable, variants included. */
const ALL_SAVERS = [...GROUPED_SAVERS, ...METAQUARIUM_VARIANTS, chaosSaver];

const GROUP_SHORT_LABEL: Record<string, string> = {
  'saver-black-hole': 'black-hole',
  'saver-tide': 'tide',
  'saver-limelight': 'limelight',
  'saver-slipstream': 'slipstream',
  'saver-catwalk': 'catwalk',
  'saver-metaquarium': 'metaquarium',
  'savers-classic': 'classic',
  schema: 'schema',
};

const GALLERY_GROUPS: GalleryGroup[] = SAVER_GROUPS.map((g) => ({
  id: g.id,
  label: g.label,
  short: GROUP_SHORT_LABEL[g.id] ?? g.id,
  savers: g.savers,
}));

// Variants belong in the on-demand viewer, but not the gallery's live tiles —
// they're reachable through PALETTE_SHELVES in Dev Tools instead. Including
// them here diverged PREVIEW_ENTRIES's length from the gallery's actual
// `.gallery-card` count, which is what the preview's `N / total` position
// counts against.
const PREVIEW_ENTRIES: PreviewEntry[] = SAVER_GROUPS.flatMap((g) =>
  g.savers.map((saver) => ({ saver, pkg: g.label })),
);

/**
 * Dev Tools only: the metaquarium QA scenes, filed under the metaquarium group
 * in the palette. They stay out of SAVER_GROUPS (the gallery live-mounts every
 * grouped saver), which used to mean the only way to reach one was to already
 * know its `?saver=` id.
 */
const VARIANT_SHELVES: ReadonlyArray<readonly [prefix: string, label: string]> = [
  ['metaquarium-recipe-', 'recipes (what MCP can publish)'],
  ['metaquarium-world-', 'worlds'],
  ['metaquarium-study-', 'studies'],
  ['metaquarium-vignette-', 'vignettes'],
  ['metaquarium-stage-', 'stage'],
  ['metaquarium-crystal-', 'crystals'],
  ['metaquarium-env-', 'environments'],
  ['metaquarium-swim-', 'swim styles'],
  ['metaquarium-choreo-', 'choreography'],
  ['metaquarium-', 'scenes'],
];
const PALETTE_SHELVES: Record<string, Array<{ label: string; savers: SaverPlugin[] }>> = {
  'saver-metaquarium': VARIANT_SHELVES.map(([prefix, label], i) => ({
    label,
    savers: METAQUARIUM_VARIANTS.filter((v) =>
      v.manifest.id.startsWith(prefix)
      && !VARIANT_SHELVES.slice(0, i).some(([earlier]) => v.manifest.id.startsWith(earlier))),
  })).filter((shelf) => shelf.savers.length > 0),
};

function buildSaverPalette(mount: HTMLElement, onSelect: (id: string) => void, activeId?: string): void {
  // Same filter affordance as the gallery's — 36 savers is too many to scan.
  const filter = document.createElement('div');
  filter.className = 'palette-filter';
  const search = document.createElement('input');
  search.type = 'search';
  search.id = 'palette-search';
  search.placeholder = 'Filter…';
  search.setAttribute('aria-label', 'Filter savers by name');
  filter.append(search);

  const tree = document.createElement('div');
  tree.className = 'palette-tree';

  for (const group of SAVER_GROUPS) {
    const details = document.createElement('details');
    details.className = 'palette-group';
    details.open = true;

    const summary = document.createElement('summary');
    summary.className = 'palette-group-head';
    summary.textContent = GROUP_SHORT_LABEL[group.id] ?? group.id;
    summary.title = group.label;

    const items = document.createElement('div');
    items.className = 'palette-group-items';

    const addItem = (s: SaverPlugin, into: HTMLElement, open: () => void): void => {
      const item = document.createElement('button');
      item.className = 'palette-item';
      item.dataset.id = s.manifest.id;
      if (s.manifest.id === activeId) item.classList.add('active');

      const label = document.createElement('span');
      label.className = 'palette-label';
      label.textContent = s.manifest.label;

      if (s.manifest.workerReady) {
        const wb = document.createElement('span');
        wb.className = 'palette-worker';
        wb.textContent = 'W';
        wb.title = 'Worker-ready';
        item.append(wb, label);
      } else {
        item.append(label);
      }

      item.addEventListener('click', () => {
        open();
        onSelect(s.manifest.id);
      });
      into.append(item);
    };
    for (const s of group.savers) addItem(s, items, () => { details.open = true; });

    // Shelves of variants: closed until wanted, open when one is the selection.
    const shelves = PALETTE_SHELVES[group.id] ?? [];
    const shelfRail = document.createElement('div');
    shelfRail.className = 'palette-shelves';
    if (shelves.length) items.append(shelfRail);
    for (const shelf of shelves) {
      const sub = document.createElement('details');
      sub.className = 'palette-group palette-shelf';
      sub.open = shelf.savers.some((s) => s.manifest.id === activeId);
      const head = document.createElement('summary');
      head.className = 'palette-group-head';
      const name = document.createElement('span');
      name.className = 'palette-shelf-name';
      name.textContent = shelf.label;
      const count = document.createElement('span');
      count.className = 'palette-shelf-count';
      count.textContent = String(shelf.savers.length);
      head.append(name, count);
      const list = document.createElement('div');
      list.className = 'palette-group-items';
      for (const s of shelf.savers) {
        addItem(s, list, () => { details.open = true; sub.open = true; });
        const lbl = list.lastElementChild?.querySelector('.palette-label');
        // "Metaquarium (crystal lotus)" → "crystal lotus": the shelf says the rest.
        // …and inside "crystals", "crystal lotus" → "lotus": say it once.
        if (lbl) {
          const inner = /\((.+)\)\s*$/.exec(s.manifest.label)?.[1] ?? s.manifest.label;
          const single = shelf.label.replace(/s$/, '');
          lbl.textContent = inner.startsWith(`${single} `) ? inner.slice(single.length + 1) : inner;
        }
      }
      sub.append(head, list);
      shelfRail.append(sub);
    }

    details.append(summary, items);
    tree.append(details);
  }

  // Arrow keys walk the visible rows (the mount is debounced, so holding a key
  // scrubs the list without mounting every saver it passes).
  const walk = (from: Element | null, step: 1 | -1): void => {
    const rows = [...tree.querySelectorAll<HTMLElement>('.palette-item')].filter((r) => r.offsetParent !== null);
    if (!rows.length) return;
    const at = from ? rows.indexOf(from as HTMLElement) : -1;
    const next = rows[Math.min(rows.length - 1, Math.max(0, at < 0 ? 0 : at + step))]!;
    next.focus();
    next.click();
    next.scrollIntoView({ block: 'nearest' });
  };
  tree.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    walk(document.activeElement?.closest('.palette-item') ?? tree.querySelector('.palette-item.active'), e.key === 'ArrowDown' ? 1 : -1);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); walk(null, 1); }
  });

  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    for (const details of tree.querySelectorAll<HTMLDetailsElement>('.palette-group')) {
      let shown = 0;
      for (const item of details.querySelectorAll<HTMLElement>('.palette-item')) {
        const hit = q === '' || (item.textContent ?? '').toLowerCase().includes(q) || (item.dataset.id ?? '').includes(q);
        item.hidden = !hit;
        if (hit) shown += 1;
      }
      details.hidden = shown === 0;
      if (q !== '') details.open = true;
      else if (details.classList.contains('palette-shelf')) {
        details.open = details.querySelector('.palette-item.active') !== null;
      }
    }
  });

  mount.append(filter, tree);
}

/** Derived from the group a saver was registered in, so a new package can't
 *  silently show up attributed to savers-classic. */
const PACKAGE_BY_ID = new Map<string, string>([
  ...SAVER_GROUPS.flatMap((g) => g.savers.map((s) => [s.manifest.id, g.label] as [string, string])),
  // Variants live outside the groups but are still their package's savers.
  ...METAQUARIUM_VARIANTS.map((s) => [s.manifest.id, '@idle-screens/saver-metaquarium'] as [string, string]),
]);

function packageFor(saver: SaverPlugin): string {
  const id = saver.manifest.id;
  const registered = PACKAGE_BY_ID.get(id);
  if (registered) return registered;
  // Compiled specs mounted outside SAVER_GROUPS (aquarium, rain) still resolve.
  return SCHEMA_IDS.has(id) ? '@idle-screens/schema' : '@idle-screens/savers-classic';
}

const params = new URLSearchParams(location.search);
const stage = document.getElementById('stage') as HTMLDivElement;

interface HarnessResult {
  id: string;
  passthrough: boolean;
  mounted: boolean;
  survivedOps: boolean;
  victimMutatedDuring: boolean;
  victimRestored: boolean;
  errors: string[];
}

declare global {
  interface Window {
    __frameReady?: boolean;
    __idleScreens?: {
      sleep: () => void;
      wake: () => void;
      setPlugin: (id: string) => void;
      openMenu: () => void;
      closeMenu: () => void;
      toggleMenu: () => void;
      state: () => string;
      menuOpen: () => boolean;
      active: () => string | null;
      plugins: Array<{ id: string; label: string }>;
    };
    __harness?: { run(id: string): Promise<HarnessResult> };
    __validate?: {
      saver(id: string, opts?: Record<string, number>): Promise<ValidateResult>;
      strobe(hz: number, opts?: Record<string, number>): FlashReport;
    };
  }
}

const twoFrames = (): Promise<void> =>
  new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

const SAVER_VARIANTS: Record<string, string> = {
  messages: 'Out to Lunch / Macintosh',
};

if (params.has('frame')) {
  frameMode();
} else if (params.has('harness')) {
  harnessMode();
} else if (params.has('validate')) {
  validateMode();
} else {
  liveMode();
}

// ---------------------------------------------------------------------------
// Validator harness
// ---------------------------------------------------------------------------
function validateMode(): void {
  window.__validate = {
    saver: (id: string, opts?: Record<string, number>) => {
      const saver = ALL_SAVERS.find((s) => s.manifest.id === id)!;
      return sampleSaver(saver, opts ?? {});
    },
    strobe: (hz: number, opts?: Record<string, number>) => sampleStrobe(hz, opts ?? {}),
  };
}

// ---------------------------------------------------------------------------
// Deterministic single-frame render
// ---------------------------------------------------------------------------
function frameMode(): void {
  document.body.classList.add('frame-mode');
  stage.hidden = false;
  const seed = Number(params.get('seed') ?? 42);
  const frame = Number(params.get('frame') ?? 1500);
  const ctx: SaverContext = {
    host: stage,
    dpr: 1,
    width: window.innerWidth,
    height: window.innerHeight,
    rng: createRng(seed),
    seed,
    reducedMotion: true,
  };
  // `?spec=<url-encoded SaverSpec JSON>` renders an arbitrary declarative spec
  // instead of the black hole: frame-addressable, real-browser-canvas pixel
  // verification for schema features (textBlock reveal, sequences, …) without
  // a live channel. Invalid JSON/spec throws — the frame never becomes ready.
  const specJson = params.get('spec');
  const mountTarget: Promise<SaverInstance> = specJson
    ? Promise.resolve(compileSaver(JSON.parse(specJson)).mount(ctx))
    : Promise.resolve(blackHole.mount(ctx));

  void mountTarget.then((inst: SaverInstance) => {
    if (params.get('track') === 'demo') inst.applyTrack?.(demoTrack);
    inst.renderFrame?.(frame, seed);
    window.__frameReady = true;
  });
}

// ---------------------------------------------------------------------------
// SaverInstance lifecycle harness
// ---------------------------------------------------------------------------
function harnessMode(): void {
  window.__harness = {
    async run(id: string): Promise<HarnessResult> {
      const errors: string[] = [];
      const onErr = (ev: ErrorEvent): void => void errors.push(ev.message);
      window.addEventListener('error', onErr);
      const saver = ALL_SAVERS.find((s) => s.manifest.id === id)!;
      stage.hidden = false;
      stage.replaceChildren();

      const pageCtx = {
        palette: (): string[] => [],
        victims: (sel: string): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>(sel)),
      };
      const victim = document.querySelector<HTMLElement>('#topbar .tb-title');
      const before = { transform: victim?.style.transform ?? '', willChange: victim?.style.willChange ?? '' };

      const inst = await Promise.resolve(
        saver.mount({
          host: stage,
          dpr: devicePixelRatio ?? 1,
          width: window.innerWidth,
          height: window.innerHeight,
          rng: createRng(1),
          seed: 1,
          reducedMotion: false,
          page: saver.manifest.passthrough ? pageCtx : undefined,
        }),
      );
      const mounted = stage.childElementCount > 0;
      await twoFrames();
      const victimMutatedDuring = !!victim && victim.style.willChange !== before.willChange;
      inst.resize(800, 600);
      inst.resize(640, 480, 2);
      inst.setPaused(true);
      inst.setPaused(false);
      const survivedOps = stage.childElementCount > 0 && errors.length === 0;
      inst.dispose();
      const victimRestored =
        !victim || (victim.style.willChange === before.willChange && victim.style.transform === before.transform);

      window.removeEventListener('error', onErr);
      stage.replaceChildren();
      stage.hidden = true;
      return { id, passthrough: !!saver.manifest.passthrough, mounted, survivedOps, victimMutatedDuring, victimRestored, errors };
    },
  };
}

// ---------------------------------------------------------------------------
// Live mode — gallery + dev views with hash routing
// ---------------------------------------------------------------------------
interface LiveConfig {
  saver: string;
  selection: 'fixed' | 'random' | 'rotate';
  timeoutMs: number;
  sleepOnBlur: boolean;
  showClock: boolean;
  seed: number;
  configMenu: boolean;
  reducedMotion: boolean;
  external: boolean;
}

function liveMode(): void {
  defineIdleScreen();
  mountOverrideBadge(document.getElementById('tb-overrides'), location);

  const wanted = params.get('saver');
  const cfg: LiveConfig = {
    saver: wanted && ALL_SAVERS.some((s) => s.manifest.id === wanted) ? wanted : 'black-hole',
    selection: (['fixed', 'random', 'rotate'] as const).includes(params.get('selection') as never)
      ? (params.get('selection') as LiveConfig['selection'])
      : 'fixed',
    timeoutMs: Number(params.get('timeout') ?? 60_000),
    sleepOnBlur: params.get('blur') === '1',
    showClock: params.get('clock') === '1',
    seed: Number(params.get('seed') ?? 42),
    configMenu: params.get('menu') !== 'off',
    reducedMotion: false,
    external: params.get('engine') === 'external',
  };

  const workerUrl = new URL(
    '../../../packages/savers-classic/src/idle-worker.ts',
    import.meta.url,
  ).href;

  // Watching a fullscreen preview counts as "using the app": without this the
  // idle timer fires after `timeoutMs` and the real screensaver opens on top
  // of the thing you were deliberately looking at.
  let previewIsOpen = false;

  const toEngineConfig = (c: LiveConfig): Partial<IdleScreensConfig> => ({
    timeoutMs: c.timeoutMs,
    sleepOnBlur: c.sleepOnBlur,
    // Dev Tools is a workbench: you sit still reading a panel for a minute and
    // the idle screensaver used to take the whole window. The inline viewport
    // IS the saver there. The Idle demo button force-sleeps, so it still works.
    suppress: () => previewIsOpen || currentView === 'dev',
    disableOnLocalhost: false,
    defaultPluginId: c.saver,
    selection: c.selection,
    showClock: c.showClock,
    seed: c.seed,
    configMenu: c.configMenu,
    workerUrl,
    // Runtime saver faults degrade to the BSOD — the crash screen we already
    // own. If it can't mount, core's built-in fault screen is the floor.
    // `?crashSaver=` overrides for e2e (e.g. targeting the faulting saver
    // itself to exercise the built-in floor).
    crashSaverId: params.get('crashSaver') ?? 'bsod',
  });

  const origMatchMedia = window.matchMedia.bind(window);
  const applyReducedMotion = (on: boolean): void => {
    (window as unknown as { matchMedia: typeof window.matchMedia }).matchMedia = on
      ? ((q: string) =>
          /reduced-motion/.test(q)
            ? ({ matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => true } as unknown as MediaQueryList)
            : origMatchMedia(q)) as typeof window.matchMedia
      : origMatchMedia;
  };

  let el: IdleScreenElement | null = null;
  let ownedExternal: IdleScreensEngine | null = null;

  const rebuild = (c: LiveConfig): void => {
    applyReducedMotion(c.reducedMotion);
    if (ownedExternal) {
      ownedExternal.destroy();
      ownedExternal = null;
    }
    if (el) el.remove();
    el = document.createElement('idle-screen') as IdleScreenElement;
    if (params.get('forcePolyfill') === '1') el.forceRafPolyfill = true;
    document.body.appendChild(el);
    if (c.external) {
      const engine = new IdleScreensEngine(toEngineConfig(c), ALL_SAVERS);
      engine.init();
      el.engine = engine;
      ownedExternal = engine;
    } else {
      el.plugins = ALL_SAVERS;
      el.config = toEngineConfig(c);
    }
    window.__idleScreens?.setPlugin(c.saver);
  };
  rebuild(cfg);

  // Dev Tools changes saver on every palette row; the idle engine only needs
  // to know by the time Preview / Idle demo is pressed. Rebuilding the whole
  // <idle-screen> element inline was part of what made a switch hitch.
  let engineTimer = 0;
  const flushEngineRebuild = (): void => {
    if (!engineTimer) return;
    window.clearTimeout(engineTimer);
    engineTimer = 0;
    rebuild(cfg);
  };
  document.addEventListener('idle:flush-engine', flushEngineRebuild);
  const scheduleEngineRebuild = (): void => {
    window.clearTimeout(engineTimer);
    engineTimer = window.setTimeout(() => { engineTimer = 0; rebuild(cfg); }, 900);
  };

  /*
   * The top-right control does two different jobs, so it says which one it is
   * doing. In Dev Tools it is a transport for the SELECTED saver's inline
   * preview (paired with the saver's name); everywhere else it triggers the
   * real idle screensaver. Labelling one button "Idle demo" while it played a
   * preview would be the same ambiguity the Gallery preview / Idle demo split
   * was introduced to remove.
   */
  const tbSaver = document.getElementById('tb-saver') as HTMLElement | null;
  const tbBtn = document.getElementById('tb-sleep') as HTMLButtonElement | null;
  /** Set by initDev once the timeline exists; null until then. */
  let devTransport: (() => void) | null = null;

  const setTopbarSaver = (saver: SaverPlugin | null): void => {
    if (!tbSaver) return;
    if (!saver) {
      tbSaver.hidden = true;
      return;
    }
    tbSaver.hidden = false;
    tbSaver.replaceChildren();
    const name = document.createElement('b');
    name.textContent = saver.manifest.label;
    const pkg = document.createElement('span');
    pkg.className = 'tb-saver-pkg';
    pkg.textContent = (packageFor(saver).split('/')[1] ?? '').replace(/^savers?-/, '');
    tbSaver.append(name, pkg);
    tbSaver.title = `${saver.manifest.label} — ${packageFor(saver)}`;
  };

  const setTopbarPlaying = (playing: boolean): void => {
    if (!tbBtn) return;
    tbBtn.dataset.playing = String(playing);
    tbBtn.textContent = playing ? '⏸ Pause' : '▶ Play';
    tbBtn.title = playing
      ? 'Pause the selected saver’s inline preview'
      : 'Play the selected saver’s inline preview';
  };

  /**
   * Which view can actually play the selected saver.
   *
   * The saver's NAME is meaningful everywhere — it is what the engine would
   * show and what "Idle demo" would run. A transport only means something
   * where that saver is on screen: the workbench viewport, or its gallery
   * card. Docs and Settings have no such preview, and the Evals grid shows
   * eval screens rather than catalogue savers, so there the button keeps its
   * original job rather than pretending to drive something.
   */
  const hasTransport = (view: View): boolean => view === 'dev' || view === 'gallery';

  const currentPlaying = (view: View): boolean =>
    view === 'dev' ? devPlaying : view === 'gallery' ? gallery.isPlaying() : false;

  const syncTopbarMode = (view: View): void => {
    if (!tbBtn) return;
    // The selected saver is shown on every view, not just the workbench.
    setTopbarSaver(ALL_SAVERS.find((s) => s.manifest.id === cfg.saver) ?? null);
    const transport = hasTransport(view);
    tbBtn.classList.toggle('is-transport', transport);
    if (transport) {
      setTopbarPlaying(currentPlaying(view));
    } else {
      delete tbBtn.dataset.playing;
      tbBtn.textContent = 'Idle demo';
      tbBtn.title = 'Sleep the engine — the real screensaver, wakes on any input';
    }
  };

  let devPlaying = false;

  tbBtn?.addEventListener('click', () => {
    if (currentView === 'dev' && devTransport) {
      devTransport();
      return;
    }
    if (currentView === 'gallery') {
      setTopbarPlaying(gallery.toggleUserPaused());
      return;
    }
    preview.close();
    flushEngineRebuild();
    window.__idleScreens?.sleep();
  });

  void wireCapabilitiesHarness(ALL_SAVERS);
  wirePerceptionHarness(GROUPED_SAVERS);
  wireSchemaHarness();

  type View = 'gallery' | 'dev' | 'docs' | 'evals' | 'settings';
  let currentView: View = 'gallery';

  // ========== FULLSCREEN PREVIEW (shared by Gallery + Dev Tools) ==========
  // A viewer, not a screensaver demo: it exits on Escape or a click, never on
  // a stray mouse move. The top-bar "Idle demo" button is the other half of
  // that pair — it sleeps the real <idle-screen>, which does wake on any input.
  let devSelectRef: ((id: string) => void) | null = null;

  const goToDev = (id: string): void => {
    cfg.saver = id;
    if (location.hash.replace(/^#/, '') === 'dev') devSelectRef?.(id);
    else location.hash = 'dev';
  };

  // ========== GALLERY VIEW (grid of thumbnail cards) ==========
  const gallery = buildGallery(document.getElementById('gallery-root')!, GALLERY_GROUPS, {
    activeId: cfg.saver,
    onOpen: (id) => openPreview(id),
    onOpenInDev: goToDev,
  });

  const preview = createPreviewOverlay(PREVIEW_ENTRIES, {
    seed: () => cfg.seed,
    onShow: (id) => {
      cfg.saver = id;
      gallery.setActive(id);
      window.__idleScreens?.setPlugin(id);
    },
    onExit: () => {
      previewIsOpen = false;
      gallery.setPlaying(currentView === 'gallery');
    },
    onOpenInDev: goToDev,
    // Variants stay out of the gallery's arrow-cycle set, but Dev Tools'
    // Preview button still needs to be able to open one by id.
    extraEntries: METAQUARIUM_VARIANTS.map((saver) => ({ saver, pkg: '@idle-screens/saver-metaquarium' })),
  });

  function openPreview(id: string): void {
    flushEngineRebuild();
    cfg.saver = id;
    setTopbarSaver(ALL_SAVERS.find((s) => s.manifest.id === id) ?? null);
    rebuild(cfg);
    previewIsOpen = true;
    gallery.setActive(id);
    gallery.setPlaying(false); // don't burn 30 canvases behind a fullscreen preview
    preview.open(id);
  }

  // ========== DEV VIEW (lazy-init on first navigate) ==========
  let devInitialized = false;
  let docsInitialized = false;
  let evalsInitialized = false;
  let settingsInitialized = false;

  const initSettings = (): void => {
    if (settingsInitialized) return;
    settingsInitialized = true;
    const mount = document.getElementById('settings-root');
    if (mount) buildSettingsPanel(mount);
  };

  const initDocs = (): void => {
    if (docsInitialized) return;
    docsInitialized = true;
    const mount = document.getElementById('docs-main');
    if (mount) buildDevDocs(mount);
  };

  const initEvals = (): void => {
    if (evalsInitialized) return;
    evalsInitialized = true;
    const mount = document.getElementById('evals-root');
    // The chamber is fullscreen too, so it needs the same idle suppression as
    // the gallery preview — otherwise the screensaver drops over the artwork.
    if (mount) buildEvalsPanel(mount, { onFullscreenChange: (open) => { previewIsOpen = open; } });
  };

  const initDev = (): void => {
    if (devInitialized) return;
    devInitialized = true;

    const right = buildRightDock(document.getElementById('dock-right')!);
    const bottom = buildBottomDock(document.getElementById('dock-bottom')!);
    const left = document.getElementById('dock-left')!;

    const devProps = buildPropertiesPanel(right.props);
    devProps.select(ALL_SAVERS.find((s) => s.manifest.id === cfg.saver) ?? ALL_SAVERS[0]!);
    buildConfigPanel(cfg, rebuild, right.engine, () => openPreview(cfg.saver));

    const { debug, perception, layers } = right;
    const { timeline } = bottom;

    const devParams = buildParamsPanel(right.params, timeline);
    devParams.select(ALL_SAVERS.find((s) => s.manifest.id === cfg.saver) ?? ALL_SAVERS[0]!);

    const viewportHost = document.getElementById('viewport-host') as HTMLDivElement | null;
    const viewportLabel = document.getElementById('viewport-label');
    // Orbit / dolly / numpad views for any saver that declares the camera rig.
    // Its chrome sits beside the host, not in it: selecting a saver clears
    // every child of the host except the label.
    const viewportNav = viewportHost?.parentElement
      ? buildViewportNav(viewportHost, viewportHost.parentElement, timeline, () => devParams.refresh())
      : null;

    timeline.onTrackChange = () => { devParams.refresh(); viewportNav?.refresh(); };

    let percThrottleId = 0;
    let pendingT = 0;
    timeline.onTimeChange = (t) => {
      // The gizmo follows the scene camera frame by frame (an autoRotate
      // turntable is a camera that never sits still); it is cheap and skips
      // itself when the view has not moved. Perception is the expensive one.
      viewportNav?.refresh();
      pendingT = t;
      if (percThrottleId) return;
      percThrottleId = window.setTimeout(() => { percThrottleId = 0; perception.setTime(pendingT); devParams.refresh(); }, 250);
    };

    let devPreviewInst: SaverInstance | null = null;
    let devStage: MountedStage | null = null;
    const layerInsts = new Map<HTMLElement, SaverInstance>();
    let mountTimer = 0;
    /** The first selection (page load, deep link) has nothing to debounce. */
    let instantMount = true;
    const loadingChip = document.createElement('span');
    loadingChip.id = 'viewport-loading';
    loadingChip.hidden = true;
    viewportHost?.append(loadingChip);
    let devMountToken = 0;

    // Stage picker: passthrough savers perform ON a page, so the workbench
    // offers swappable mock documents. (stage, seed) => identical performance.
    const stageSaved = localStorage.getItem('idleScreens.dev.stage');
    let stageId = STAGES.some((s) => s.id === stageSaved) ? stageSaved! : 'article';
    const stagePick = document.createElement('select');
    stagePick.id = 'stage-pick';
    stagePick.title = 'Mock page the passthrough saver performs on';
    stagePick.setAttribute('aria-label', 'Stage document');
    stagePick.style.cssText =
      'position:absolute;right:10px;top:10px;z-index:3;font:10px ui-monospace,monospace;' +
      'background:#14161c;color:#c6cbd4;border:1px solid #2a2e38;border-radius:4px;padding:3px 6px;display:none';
    for (const st of STAGES) {
      const o = document.createElement('option');
      o.value = st.id;
      o.textContent = st.label;
      stagePick.append(o);
    }
    stagePick.value = stageId;
    // Lives NEXT TO the viewport, not inside it — devSelect clears the
    // viewport's children on every mount.
    viewportHost?.parentElement?.appendChild(stagePick);
    stagePick.addEventListener('change', () => {
      stageId = stagePick.value;
      localStorage.setItem('idleScreens.dev.stage', stageId);
      devSelect(cfg.saver);
    });

    const devSelect = (id: string): void => {
      const saver = ALL_SAVERS.find((s) => s.manifest.id === id);
      if (!saver) return;
      cfg.saver = id;
      // Deep link: the address bar always names the selected saver, so the
      // state you are looking at is shareable as-is. replaceState (not push)
      // — browsing the palette is one workbench state, not a history trail.
      const url = new URL(location.href);
      url.searchParams.set('saver', id);
      url.hash = 'dev';
      history.replaceState(null, '', url);
      scheduleEngineRebuild();
      devProps.select(saver);
      devParams.select(saver);
      setTopbarSaver(saver);
      document
        .querySelectorAll('#dock-left .palette-item')
        .forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.id === id));
      if (!viewportHost) return;
      viewportHost.classList.add('active');
      viewportHost.classList.toggle('passthrough', !!saver.manifest.passthrough);
      if (viewportLabel) viewportLabel.textContent = `${saver.manifest.label} -- inline preview`;
      // The timeline lets go of the outgoing instance now, which leaves its
      // last frame standing in the viewport — that still frame is what the
      // incoming scene fades in over.
      timeline.setSaver(saver, null, cfg.seed);
      // After setSaver: the nav paints the gizmo from the timeline's track,
      // and until then the track is still the outgoing saver's camera.
      viewportNav?.select(saver);
      layers.setSaver(id);
      stagePick.style.display = saver.manifest.passthrough ? 'block' : 'none';
      loadingChip.textContent = `loading ${saver.manifest.label}…`;
      loadingChip.hidden = false;
      // Browsing the palette (clicks, arrow keys) should not mount a WebGL
      // tank per row passed: only the row you stop on mounts.
      const token = ++devMountToken;
      window.clearTimeout(mountTimer);
      mountTimer = window.setTimeout(() => { if (token === devMountToken) mountSelected(saver, token); }, instantMount ? 0 : 110);
      instantMount = false;
    };

    /**
     * Swap the viewport to `saver` without the old cut-to-black.
     *
     * It used to dispose the running instance and clear the viewport FIRST,
     * then mount: a blank frame, a main-thread stall while a new GL context
     * compiled its programs and built its scenery, an empty tank popping in —
     * and, in the same tick, the Perception panel mounting a second hidden tank
     * and the idle engine being rebuilt. Now the incoming scene mounts into its
     * own layer UNDER the outgoing one's last frame, renders, and fades in over
     * it; only then is the old instance disposed. Everything that is not the
     * picture (perception's sampler, the idle engine) waits until it is up.
     */
    const mountSelected = (saver: SaverPlugin, token: number): void => {
      if (!viewportHost) return;
      const id = saver.manifest.id;
      const rect = viewportHost.getBoundingClientRect();
      const w = Math.round(rect.width) || 640, h = Math.round(rect.height) || 400;
      const previewCtx = { saver, previewActive: true, previewSize: { w, h } };
      debug.setContext(previewCtx);
      const useStage = !!saver.manifest.passthrough && stageId !== 'none';

      // A stage is an iframe that owns the viewport: no layer, no crossfade —
      // going onto one OR coming off one. Leaving the outgoing stage for the
      // 340 ms retire would only drop its iframe from the DOM; the instance
      // performing inside it would keep running with nothing to dispose it.
      if (useStage || devStage) retireLayers(null);
      const layer = document.createElement('div');
      layer.className = 'vp-layer';
      if (!useStage) viewportHost.append(layer);

      const mounted: Promise<SaverInstance> = useStage
        ? mountStage(viewportHost, STAGES.find((st) => st.id === stageId)!).then((st) => {
            if (token !== devMountToken) { st.destroy(); throw new Error('stale stage mount'); }
            devStage = st;
            return Promise.resolve(
              saver.mount({
                host: st.overlay,
                dpr: devicePixelRatio ?? 1,
                width: st.width || w,
                height: st.height || h,
                rng: createRng((cfg.seed >>> 0) || 1),
                seed: cfg.seed,
                reducedMotion: false,
                page: st.page,
              }),
            );
          })
        : Promise.resolve(
            saver.mount({
              host: layer,
              dpr: devicePixelRatio ?? 1,
              width: w,
              height: h,
              rng: createRng((cfg.seed >>> 0) || 1),
              seed: cfg.seed,
              reducedMotion: false,
            }),
          );
      mounted.then((inst) => {
        if (token !== devMountToken) { inst.dispose(); layer.remove(); return; }
        devPreviewInst = inst;
        if (!useStage) layerInsts.set(layer, inst);
        inst.setPaused(true);
        timeline.setSaver(saver, inst, cfg.seed);
        layers.setRuntime(inst, devStage?.doc.body ?? null);
        // Two frames: the first paints the scene, the second guarantees it has
        // been presented before the fade starts showing it.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (token !== devMountToken) return;
          layer.classList.add('live');
          loadingChip.hidden = true;
          // A stage mount never appended `layer` (line ~1317) and already
          // retired every prior layer up front (retireLayers(null) at entry) —
          // scheduling another retireLayers(layer) here would remove the
          // stage's own iframe too, since `layer` (detached, never `keep`)
          // never matches it.
          if (!useStage) window.setTimeout(() => { if (token === devMountToken) retireLayers(layer); }, 340);
          devProps.refresh();
          devParams.refresh();
          debug.setContext(previewCtx);
        }));
        // Off the critical path: the sampler mounts its own hidden instance,
        // and the idle engine only matters when Preview / Idle demo is pressed.
        window.setTimeout(() => {
          if (token !== devMountToken) return;
          // An imperative saver is perceived from its pixels on a coarse grid:
          // a second full-size GL tank is a second full-size stall. A third of
          // the viewport, same aspect, reads the same. Spec savers are analysed
          // from the spec and keep the real size (text legibility depends on it).
          const k = saver.spec || devStage ? 1 : Math.min(1, 360 / w);
          perception.setSaver(id, {
            width: Math.round((devStage?.width || w) * k),
            height: Math.round((devStage?.height || h) * k),
            seed: cfg.seed,
            saver,
            ...(devStage ? { page: mirrorPage(devStage) } : {}),
          });
        }, 900);
      }).catch((err: unknown) => {
        layer.remove();
        // Superseded by a newer selection: that one owns the chip and the
        // stage now. Otherwise the mount itself failed (no WebGL, a bad
        // asset): say so and take the loading state and any stage down with
        // it, or the viewport reads "loading…" for a scene that never comes.
        if (token !== devMountToken) return;
        console.warn(`[dev] ${saver.manifest.label} failed to mount:`, err);
        loadingChip.hidden = true;
        if (devStage) { devStage.destroy(); devStage = null; }
      });
    };

    /** Dispose every layer except `keep` (and any layer-less direct mount). */
    const retireLayers = (keep: HTMLElement | null): void => {
      if (!viewportHost) return;
      for (const [el, inst] of [...layerInsts]) {
        if (el === keep) continue;
        try { inst.dispose(); } catch { /* a saver that throws on dispose must not wedge the viewport */ }
        if (devPreviewInst === inst) devPreviewInst = null;
        layerInsts.delete(el);
      }
      if (keep === null) {
        devStage?.destroy();
        devStage = null;
        if (devPreviewInst) { devPreviewInst.dispose(); devPreviewInst = null; }
      }
      viewportHost.querySelectorAll(':scope > :not(#viewport-label):not(#viewport-loading)').forEach((n) => { if (n !== keep) n.remove(); });
    };

    layers.onSpecChange = (editedSpec) => {
      if (!viewportHost) return;
      try {
        const newSaver = compileSaver(editedSpec);
        ++devMountToken; // a pending palette mount must not land on top of this
        retireLayers(null);
        const rect = viewportHost.getBoundingClientRect();
        timeline.setSaver(newSaver, null, cfg.seed);
        void Promise.resolve(
          newSaver.mount({
            host: viewportHost,
            dpr: devicePixelRatio ?? 1,
            width: Math.round(rect.width) || 640,
            height: Math.round(rect.height) || 400,
            rng: createRng((cfg.seed >>> 0) || 1),
            seed: cfg.seed,
            reducedMotion: false,
          }),
        ).then((inst) => {
          devPreviewInst = inst;
          inst.setPaused(true);
          timeline.setSaver(newSaver, inst, cfg.seed);
          layers.setRuntime(inst, null);
        });
        perception.updateSpec(editedSpec);
      } catch (err) {
        console.warn('[layers] spec recompile failed:', err);
      }
    };

    devSelectRef = devSelect;
    devTransport = () => timeline.togglePlay();
    timeline.onPlayingChange = (p) => {
      devPlaying = p;
      if (currentView === 'dev') setTopbarPlaying(p);
    };
    buildSaverPalette(left, devSelect, cfg.saver);
    devSelect(cfg.saver);
  };

  // ========== ROUTER ==========
  const galleryView = document.getElementById('view-gallery')!;
  const devView = document.getElementById('view-dev')!;
  const docsView = document.getElementById('view-docs')!;
  const evalsView = document.getElementById('view-evals')!;
  const settingsView = document.getElementById('view-settings')!;

  const scrollDocsAnchor = (anchor: string | null): void => {
    if (!anchor) return;
    requestAnimationFrame(() => {
      document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const parseHash = (): { view: View; docsAnchor: string | null } => {
    const raw = location.hash.replace(/^#/, '');
    if (raw === 'dev') return { view: 'dev', docsAnchor: null };
    if (raw === 'evals') return { view: 'evals', docsAnchor: null };
    if (raw === 'settings') return { view: 'settings', docsAnchor: null };
    if (raw === 'docs') return { view: 'docs', docsAnchor: null };
    if (raw.startsWith('docs/')) return { view: 'docs', docsAnchor: raw.slice(5) };
    if (raw.startsWith('api-')) return { view: 'docs', docsAnchor: raw };
    return { view: 'gallery', docsAnchor: null };
  };

  const showView = (view: View, docsAnchor: string | null = null): void => {
    currentView = view;
    syncTopbarMode(view);
    preview.close(); // navigating away always leaves the fullscreen viewer
    // Gallery canvases only run while the gallery is the visible tab.
    gallery.setPlaying(view === 'gallery');
    galleryView.hidden = view !== 'gallery';
    devView.hidden = view !== 'dev';
    docsView.hidden = view !== 'docs';
    evalsView.hidden = view !== 'evals';
    settingsView.hidden = view !== 'settings';
    document.querySelectorAll('#topbar nav a').forEach((a) => {
      const on = (a as HTMLElement).dataset.view === view;
      a.classList.toggle('active', on);
      a.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (view === 'dev') initDev();
    if (view === 'evals') initEvals();
    if (view === 'settings') initSettings();
    if (view === 'docs') {
      initDocs();
      scrollDocsAnchor(docsAnchor);
    }
  };

  document.querySelectorAll('#topbar nav a').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const href = (a as HTMLAnchorElement).getAttribute('href') ?? '#';
      location.hash = href === '#' ? '' : href.replace('#', '');
    }),
  );
  window.addEventListener('hashchange', () => {
    const { view, docsAnchor } = parseHash();
    showView(view, docsAnchor);
  });
  const initial = parseHash();
  showView(initial.view, initial.docsAnchor);
}

interface PropertiesHandle {
  select(saver: SaverPlugin): void;
  refresh(): void;
}

type Attribution = NonNullable<SaverPlugin['manifest']['attribution']>;

/**
 * Render the licence cell — as a link only when the manifest's URL is a real
 * web address.
 *
 * Escaping alone would not make this safe: `href="javascript:…"` contains no
 * character `escapeHtml` touches. A saver's manifest is in-repo today, but a
 * third-party or generated saver is exactly the case attribution exists for,
 * so the link fails closed to plain text rather than trusting the string.
 */
function attributionLicense(a: Attribution): string {
  const href = a.url ? safeHttpUrl(a.url) : null;
  const label = escapeHtml(a.license);
  return href ? `<a href="${href}" target="_blank" rel="noreferrer">${label}</a>` : label;
}

function buildPropertiesPanel(mount: HTMLElement): PropertiesHandle {
  const panel = document.createElement('div');
  panel.className = 'wb-panel-content';
  panel.id = 'props-panel';
  mount.append(panel);

  const viewport = (): ParentNode | null => document.getElementById('viewport-host');
  let current: SaverPlugin | null = null;

  const row = (label: string, value: string): string =>
    `<div class="wb-prop"><dt>${label}</dt><dd>${value}</dd></div>`;

  const render = (s: SaverPlugin): void => {
    current = s;
    const m = s.manifest;
    const minBackend = m.minBackend ?? 'css';
    const flashSafe = m.a11y?.flashSafe;
    const workerEligible = m.workerReady
      && typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function';
    const variant = SAVER_VARIANTS[m.id];
    panel.innerHTML = `
      <div class="wb-object">
        <span class="wb-object-name">${escapeHtml(m.label)}</span>
        ${workerEligible ? '<span class="wb-badge" title="OffscreenCanvas + Web Worker">Worker</span>' : ''}
      </div>
      <dl class="wb-props">
        ${row('ID', `<code>${escapeHtml(m.id)}</code>`)}
        ${variant ? row('Variant', variant) : ''}
        ${row('Package', `<code>${packageFor(s)}</code>`)}
        ${row('Backend', formatBackendLabel(m.id, minBackend, viewport()))}
        ${row('Cost', m.costTier ?? 'idle')}
        ${row('Time model', m.timeModel ? `<span title="${m.timeModel === 'closed-form' ? 'Every frame is a pure function of (t, seed, params) — scrubbable and seek-back deterministic where renderFrame exists.' : 'State evolves by real integration — frames depend on history, so sampling is the only honest observation.'}">${m.timeModel}</span>` : '—')}
        ${row('Motion', m.motionIntensity ?? 'calm')}
        ${row('Passthrough', m.passthrough ? 'yes' : 'no')}
        ${row('Reduced motion', m.reducedMotionFallback ?? 'none')}
        ${row('Flash safe', flashSafe === undefined ? '—' : flashSafe ? 'yes' : 'no')}
        ${row('Worker ready', m.workerReady ? 'yes' : 'no')}
        ${m.paramSpace ? row('Params', String(Object.keys(m.paramSpace).length)) : ''}
        ${m.attribution ? row('Source', `<span title="${escapeHtml(m.attribution.source)}">${escapeHtml(m.attribution.source)}</span>`) : ''}
        ${m.attribution ? row('License', attributionLicense(m.attribution)) : ''}
      </dl>
      ${m.a11y?.notes ? `<p class="wb-note">${escapeHtml(m.a11y.notes)}</p>` : ''}`;
  };

  return {
    select: render,
    refresh: () => {
      if (current) render(current);
    },
  };
}

function buildConfigPanel(
  cfg: LiveConfig,
  rebuild: (c: LiveConfig) => void,
  mount: HTMLElement,
  onPreview: () => void,
): void {
  const panel = document.createElement('div');
  panel.className = 'wb-panel-content';

  const propRow = (labelText: string, control: HTMLElement): HTMLElement => {
    const row = document.createElement('div');
    row.className = 'wb-prop';
    const dt = document.createElement('dt');
    dt.textContent = labelText;
    const dd = document.createElement('dd');
    dd.append(control);
    row.append(dt, dd);
    return row;
  };
  const commit = (): void => rebuild(cfg);

  const selSel = document.createElement('select');
  selSel.id = 'cfg-selection';
  selSel.className = 'wb-input wb-select';
  for (const v of ['fixed', 'random', 'rotate'] as const) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v;
    selSel.append(o);
  }
  selSel.value = cfg.selection;
  selSel.addEventListener('change', () => {
    cfg.selection = selSel.value as LiveConfig['selection'];
    commit();
  });

  const numberInput = (id: string, value: number, on: (n: number) => void): HTMLInputElement => {
    const i = document.createElement('input');
    i.type = 'number';
    i.id = id;
    i.className = 'wb-input';
    i.value = String(value);
    i.addEventListener('change', () => on(Number(i.value)));
    return i;
  };
  const timeout = numberInput('cfg-timeout', cfg.timeoutMs, (n) => {
    cfg.timeoutMs = n;
    commit();
  });
  const seed = numberInput('cfg-seed', cfg.seed, (n) => {
    cfg.seed = n;
    commit();
  });

  const checkRow = (id: string, labelText: string, checked: boolean, on: (b: boolean) => void): HTMLElement => {
    const row = document.createElement('label');
    row.className = 'wb-prop wb-prop-check';
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.id = id;
    c.checked = checked;
    c.addEventListener('change', () => on(c.checked));
    const span = document.createElement('span');
    span.textContent = labelText;
    row.append(c, span);
    return row;
  };

  const props = document.createElement('dl');
  props.className = 'wb-props wb-props-form';
  props.append(
    propRow('Selection', selSel),
    propRow('Idle timeout', timeout),
    propRow('Seed', seed),
  );

  const toggles = document.createElement('div');
  toggles.className = 'wb-toggles';
  toggles.append(
    checkRow('cfg-blur', 'Sleep on blur', cfg.sleepOnBlur, (b) => {
      cfg.sleepOnBlur = b;
      commit();
    }),
    checkRow('cfg-clock', 'Show clock', cfg.showClock, (b) => {
      cfg.showClock = b;
      commit();
    }),
    checkRow('cfg-menu', 'Cmd+K menu', cfg.configMenu, (b) => {
      cfg.configMenu = b;
      commit();
    }),
    checkRow('cfg-reduced', 'Reduced motion', cfg.reducedMotion, (b) => {
      cfg.reducedMotion = b;
      commit();
    }),
  );

  const actions = document.createElement('div');
  actions.className = 'wb-actions';
  // Two different fullscreen modes, deliberately labelled apart: "Preview"
  // is the viewer (Esc/click to exit); "Idle demo" is the real screensaver
  // (wakes on any input, including mouse movement).
  const previewBtn = document.createElement('button');
  previewBtn.type = 'button';
  previewBtn.className = 'wb-btn wb-btn-primary';
  previewBtn.textContent = 'Preview';
  previewBtn.title = 'Fullscreen preview — Esc or click to exit';
  previewBtn.addEventListener('click', onPreview);
  const sleepBtn = document.createElement('button');
  sleepBtn.type = 'button';
  sleepBtn.className = 'wb-btn';
  sleepBtn.textContent = 'Idle demo';
  sleepBtn.title = 'Sleep the engine — wakes on any input, like a real screensaver';
  sleepBtn.addEventListener('click', () => {
    // The engine follows the palette on a delay; make it current first.
    document.dispatchEvent(new Event('idle:flush-engine'));
    window.__idleScreens?.sleep();
  });
  const wakeBtn = document.createElement('button');
  wakeBtn.type = 'button';
  wakeBtn.className = 'wb-btn';
  wakeBtn.textContent = 'Wake';
  wakeBtn.addEventListener('click', () => window.__idleScreens?.wake());
  actions.append(previewBtn, sleepBtn, wakeBtn);

  panel.append(props, toggles, actions);
  mount.append(panel);
}
