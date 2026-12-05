# @idle-screens/saver-metaquarium

A three.js aquarium saver: skinned GLB fish swim seeded Catmull-Rom spline
paths through a dark, fogged tank.

## Core animation loop

```
mount
  ├─ WebGLRenderer (stencil off, high-performance, sRGB, linear tone)
  ├─ Scene: fog (fogNear/fogFar) + terrain floor, and — when `environment`
  │         is not `void` — a terrain silhouette and light shafts (a water
  │         ceiling too, for the rooms that have one: reef, kelp, ice, lagoon)
  ├─ PerspectiveCamera on param-steered spherical orbit
  └─ populate():
       for each fish index:
         1. fetch + parse GLB → FishTemplate (module-level cache)
         2. SkeletonUtils.clone() → per-fish skinned mesh
         3. applyNpcMaterials(): seeded palette body + glow colors (all unlit)
         4. compileSwimPlan(rng.fork(i), BOUNDS) → closed Catmull-Rom loop
            on the chosen pathShape, with arc-length table + speed-wobble
            harmonics; swimStyle assigns depth band, formation slot or bond
         5. add to scene

frame loop (rAF or renderFrame(t)):
  1. governor: median frame time > 21ms → render scale ×0.8 (floor 0.56);
     back under 14ms → step it up again
  2. setState(t):
     - sample control track → live params
     - camera orbit from cameraAzimuth + autoRotate * t
     - fog color from fogColor param
     - for each fish:
         distance = distanceAt(plan, tSec, speed)   // closed-form integral
         pose = swimPoseAtDistance(plan, distance)   // arc-length → spline param
         group.position ← pose.xyz
         group.lookAt ← pose.forward
         group.rotateZ ← pose.roll (bank into turns)
         + maneuver displacement (seeded per-fish event schedule)
         mixer.setTime ← beat * 0.045, wrapped to clip length (tail beat)
  3. renderer.render(scene, camera)
```

## Architecture

- **Deterministic**: seeded RNG only, closed-form swim. `renderFrame(t, seed)`
  is frame-addressable — same inputs, same frame.
- **Steerable**: camera, cast, room, swim style, maneuvers and palette — every
  param below rides the control track.
- **Additive by default**: each param's default reproduces the behaviour that
  existed before it was added, so a bump never changes a scene already running.
- **Device-tiered**: `@idle-screens/capabilities` scales pixel ratio, AA, and
  fish cap per device.
- **Adaptive governor**: steps render resolution down when frames exceed budget.
- **Zero-dep manifest subpath**: servers validate params without pulling three.js.
- **Lofi backend**: `createMetaquarium({ backend: 'lofi' })` swaps three.js for
  the Apple TV's 2D aquarium — each fish's `_transparent_icon.png` swimming a
  Canvas2D After Dark tank (kelp, bubbles, light shafts). Same seed, same
  layout as the TV. It reads **only** `environment` and `fishMix`, and always
  swims 8 fish (13 on high-tier devices) like the TV — so a default scene is
  one hero fish in WebGL and a full tank in lofi, by design. Other params
  (`swimSpeed`, camera, fog, …) are no-ops there. A host choice for QA and
  nostalgia, not a scene param; the playground exposes it as `?lofi=1`.

## Params

The paramSpace in `src/manifest.ts` is the source of truth — it carries the
bounds, eases and the reasoning behind each default. Every param defaults to
the behaviour that existed before it was added, so a scene already on a wall
never changes because a dependency was bumped.

### Camera

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| cameraAzimuth | number | 35 | Orbit angle (degrees), 0–360 |
| cameraElevation | number | 15 | Height angle above the waterline, −5–60 |
| cameraDistance | number | 110 | Distance from tank center, 80–400 |
| autoRotate | number | 0 | Continuous orbit speed (deg/s), 0–12 |

### Cast

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| fishCount | number | 1 | Visible fish, 1–24 (step). Default 1 = hero mode; the pool grows on demand and never shrinks |
| fishUrl | string | `ipfs://…/fish_257_….glb` | GLB model URL, single-breed mode: `ipfs://`, `https://assets.idlescreens.com/`, or a URL on the page's own origin (the playground overrides to a local asset). Any other host is refused, logged once, and the default fish swims instead |
| fishMix | string | `""` | Mixed population DSL: `id[:count][@style][*size]` comma-separated (`*size` 0.25–4 scales that token over its breed's length), catalog ids or breed aliases (`"257:2,100:1"`, `"457:3@hover,257:6@school"`), plus the bundled creatures (`shark crab dori glowfish babyfish hackerfish blowfish starfish octopus`, ids 601–606 and 608–610: species, so a count is copies; bundled in the package, see `breeds/README.md`; a crab walks the seabed and climbs rocks on its own legs, `src/crab.ts`; a starfish crawls it and stands up to wave, `src/starfish.ts`; an octopus crawls it, jets off and parachutes down, and watches you with level pupils, `src/octopus.ts`). A minted id is an INDIVIDUAL — no id twice in a scene. Non-empty overrides fishUrl + fishCount; counts absolute, tier-capped |
| dracoPath | string | `""` | Where the Draco decoder lives (most Metaquarium models are Draco-compressed). Empty = the copy shipped beside this package. It runs as script, so only a path on the page's own origin (or under the shipped copy) is used; anything else falls back to the shipped copy and is logged once |

### Motion

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| swimSpeed | number | 1 | Swim time-scale multiplier, 0.2–3 |
| swimStyle | enum | `loop` | `loop` (pre-style), `school`, `drift`, `hover`, `patrol`, `bottom`, `surface`; relationship styles `follow` / `pair` / `chase` bond a fish to the nearest preceding unbonded fish; `auto` gives each untagged token its breed's default |
| pathShape | enum | `wander` | The shape a loop is drawn on: `wander`, `orbit`, `eight`, `helix`, `canyon`, `crossing` (camera-relative parade lane) |
| formationShape | enum | `phalanx` | How a `school` holds together: `phalanx`, `line`, `ring`, `wedge`, `ball`, `wheel`. Ignored by non-formation styles |
| swimVariance | number | 0 | Per-fish spread in how they swim, 0–1: 0 a uniform shoal, 1 every fish its own animal (±40% speed, own phase). Size has its own dial |
| fishSize | number | 1 | Every fish bigger or smaller (0.3–3, smooth), over each breed's nominal length (`BREED_SIZE`: shark 2.2, seaturtle 1.35, seahorse 0.8, babyfish 0.45 …) |
| sizeVariance | number | 0.5 | How much fish of one breed differ in size, 0–1 (smooth, seeded per fish): 0 all alike, 0.5 ≈ ×0.76–×1.32, 1 ≈ ×0.57–×1.74. Formations, bonds, the follow camera and spot shadows all space in the actual fish's length |
| bodyWiggle | number | 0 | Procedural body yaw for models with no animation clip, 0–1. Clipped models ignore it; 0.3–0.4 recommended for a clip-less cast |
| maneuver | enum | `none` | Named event layered over the swim style: `dart`, `startle`, `graze`, `curious`, `zoomies`. Each fish runs its own seeded schedule |
| maneuverRate | number | 0.5 | How often events fire, 0–3: 0 never, 1 the maneuver's own tempo (~14–20 s per fish), 3 nearly back to back |
| maneuverIntensity | number | 0.7 | How hard — scales the surge, the kick and the tail flurry together, 0–1 |
| lightSeek | number | 0 | Free fish drawn toward the room's light shafts, each to its own pool, 0–1 (needs rays) |
| formationBreathe | number | 0 | The school relaxes outward and back on a ~15 s cycle, 0–1; only ever expands |
| *look* | | | *The next three are the renderer's defaults, not something a scene sets: every tank is lit, glowing and reflective with no params. They exist to opt out.* |
| fishGlow | number | 0.6 | The fish's own `GLOW-*` parts as light sources: bloom card, white-hot breathing core, colour on the floor under low swimmers. 0 is the flat colour + thin halo |
| fishLighting | enum | lit | `lit`: fish take light — key + fill so voxel faces shade, a generated studio environment for metal to reflect, point lights riding the glow parts nearest the camera (4 / 3 / 0 by tier). `flat` is the original unlit look |
| fishMetal | enum | on | Metallic plates wear a generated chrome matcap (reflection with no env map, no lights); `off` is the flat unlit atlas |
| fishLook | enum | natural | `neon`: the bundled creatures in blacklight — near-black coats, the dark of the eyes (a crab's mouth too) a seeded glowing neon, small glow (a lure) kept and big glow (a crab's claws) dark; any model's untextured coats and eyes follow (textured minted bodies are left as drawn). Read when a fish spawns |
| starfishDance | enum | off | `aerobics`: every starfish in the cast stands up in a class at the tank's centre, rows facing the camera behind an instructor, and dances a routine in unison (march, jacks, reach, kick, twist, circles, disco, spin, a bar each); `freestyle`: each its own move every eight counts; `duet`: the partner dance (Dirty Dancing) — couples face to face, cheated out to the room, dancing the basic, a sway, a twirl, the dip and the lift (pair with `spotRig` on slots 0 and 1). `src/starfish.ts` |
| danceTempo | number | 128 | The dance's beats per minute, 60–180; integrated when steered, so a glide stays on the beat |
| eyeLife | number | 0 | Eyes blink, look and emote — each token's own pixel-grid eye redrawn in a fragment function, black and white only. 0 is the stock eye program, byte for byte; a scene opts in with 1 |

### Scenery

Crystals and the props built from them. Everything here is generated from the
seed (nothing fetched); the world layers that stand on it are under
[Mineral worlds](#mineral-worlds).

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| propMix | string | `''` | Scenery, `kind[#id][:count][@habit][/palette][*size]` (`*6` = a tower-sized crystal, planted past the swim space). Kind `crystal` (generated, never fetched); habits `lotus · spire · druse · scatter · coral`; palettes `env · rainbow · glass ·` a named colour. Empty builds nothing |
| envProps | enum | off | `on` lets a named environment bring its own crystals when `propMix` is empty |
| crystalScale | number | 1 | Scale of the whole scenery, signs and paths included, 0.4–2.5 (rebuilds the layout) |
| crystalWild | number | 0.7 | How individual each cluster is: 0 is the regular measured rosette; toward 1 clusters lean, go bald on one side, grow lopsided and branch like coral |
| crystalGlow | number | 0.8 | Halo, glow card and the floor pools, 0–1 |
| crystalPulse | number | 0.3 | Slow breathing of the glow (0.12 Hz, ≤15 %) |
| crystalTint | number | 0 | Opt-in: fish near a cluster pick up its colour. 0 never touches a fish material |

### The room

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| environment | enum | `void` | The ROOM: `void` (exactly the pre-environment scene), `abyss`, `reef`, `kelp`, `ice`, `vent`, `lagoon`, `universe`. Adds terrain and light shafts, plus a water ceiling for the rooms that have one (reef, kelp, ice, lagoon); never overrides your palette params |
| floorKind | enum | `auto` | Override the environment's terrain: `auto`, `flat`, `dunes`, `ridges`, `basin`, `shelf` (town on a plateau), `trench` (a channel across the front), `terraces` (tiers behind the town) |
| waterY | number | −1 | Water-ceiling height, −1–220. −1 follows the environment (step, not smooth — the sentinel can't be interpolated through) |
| rayStrength | number | −1 | Light-shaft strength, −1–1. −1 follows the environment, 0 = off (step, same sentinel reason). Shafts cost device budget: 5 on the high tier, 2 on standard, none on the lowest tier in a room with a water surface (abyss, vent and universe keep 2); `room.rayStrength` reads 0 where they were dropped |

### Palette

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| fogColor | color | `#030009` | Water / atmosphere (background + fog) |
| fogNear | number | 60 | Fog start distance, 20–200 |
| fogFar | number | 500 | Fog full-opacity distance, 120–1100; the tank enforces far > near + 20 |
| floorColor | color | `#0a1d33` | Floor disc color |
| moteDensity | number | 0 | Plankton motes, 0–1 of the tier budget. 0 = off |
| moteColor | color | `#7fd6ff` | Mote tint |

## File map

`ls src/` is the truth if this drifts; the roles below are what each module owns.

| File | Role |
|------|------|
| tank.ts | Renderer, scene, fish spawn, environments, setState, governor, dispose |
| lofi.ts | Lofi backend, pure half: the Apple TV's 2D aquarium layout, poses, palettes |
| lofi-tank.ts | Lofi backend, canvas half: Canvas2D draw + transparent-icon loading |
| plan.ts | Catmull-Rom swim: compile, arc-length, pose-at-distance, path shapes |
| swim.ts | Swim styles, formations, depth bands, relationship bonds |
| maneuver.ts | Named seeded events (dart, startle, graze, curious, zoomies) |
| environments.ts | The named rooms: water ceiling, terrain, light shafts, cost budget |
| materials.ts | Seeded palette coat (unlit MeshBasicMaterial) |
| ipfs.ts | `ipfs://` resolution, gateway ladder, fishMix parsing, fish catalog |
| minted.ts | Minted tokens without IPFS: a breed's one bundled model in a token's paint (`src/minted/`, generated by `breeds/minted.mjs`) |
| farm.ts | Metaquarium farm lookup (breed aliases, minted token ids) |
| asset-cids.ts | Pinned CIDs for the default catalog |
| tank-draco.ts | Draco decoder wiring, scoped to a decode |
| runtime.ts | three.js runtime resolution seam |
| manifest.ts | Param space, palettes, manifest metadata (zero-dep subpath) |
| quality.ts | Device-tier quality caps |
| metaquarium.ts | Plugin factory + demo track |

## Mineral worlds

The WebGL tank has a set of independent, opt-in world parameters. They work with
`createMetaquarium({ params })`, the normal control track, and the playground's
**World** controls. They do not change the 2D SaverSpec format or the lofi renderer.
Every one of them defaults to off — 0, `none`, −1 for `followSpot`, empty for
`vignette` — except `rockVeins`, which defaults to 0.7 but only applies once
`rockDensity` is above zero. So existing scenes retain their composition.

| Parameter | Range | Effect |
| --- | --- | --- |
| `rockDensity` | 0–1 | Crystal-root boulders, sparse satellite rocks, a distant ridge and an open arch. Any positive value provides foundations; density adds satellites. |
| `rockVeins` | 0–1 (0.7) | How hard the crystals broke out of the stone. Each rock's crown is heaved into a pit with chips of stone on the rim and a few short dark fractures, and a colony of real crystals (druse or spire, the same shards, material, pulse and halo as `propMix`) grows out of it, rooted inside the rock. A rock under a `propMix` cluster is broken open under that cluster instead. More veins, more rocks split, and bigger colonies. The colonies add no floor light. 0 is plain stone. |
| `geodeHomes` | 0–3 | Geode homes: a broken boulder with an agate rind and a throat of crystal teeth, and a voxel house recessed inside — round door, lit window, lamp, steps, a chimney that vents bubbles. Habits cycle cottage / hall / tower; each home lights the floor at its door. Weak devices retain at most two: geodeHomes is capped at 2 on basic and minimal tiers (3 on standard and high); a house that is dropped takes its `homeN`/`homeNin` marks with it, and indoors (`interior: geode`) there are no `homeN` marks. |
| `interior` | `none` · `geode` | Sets the scene INSIDE a geode home: crystal-lined dome with agate strata, plank floor and rug, voxel furniture, a chandelier / lamp / stove / window that light the floor and the fish. Use with the `void` environment; the default orbit camera stays indoors (keep `cameraDistance` ≲ 130). |
| `followSpot` | -1…23 | A follow-spot on one fish (its cast slot; -1 off): a beam from the rig, a pool of moving caustics on the floor beneath it, a light that rides with the fish, and the house lights down — a performer on a stage. `spotStrength` 0–1, `spotColor`. Closed-form: it follows the fish's own deterministic path. |
| `vignette` | string | A small scene for the first 2–3 fish: a preset (`tea`, `bedtime`, `seek`) or a script of beats — `a =table, b =door \| b >table @a \| a @b talk, b @a nod \| a b circle rug`. `=mark` places an actor with no travel (in a later beat it snaps at the start of the beat), `>mark` swims there, `@x` face a mark or actor, `circle x` (each named actor from wherever it stands onto a ring round the mark and back to its own spot by the end of the beat; actors not named stay put), `follow x`, gestures `talk nod shake hop spin wiggle bow peek rest`, and `ink` (an octopus's own: it squirts a cloud of ink on its mark; other breeds ignore it, with a warning), leading `6s:` sets a beat's length. Marks indoors: rug table bed shelf stove lamp armchair door window chest chandelier (bearings and distances in `GRAMMAR`; they scale with the room, by `max(crystalScale, 0.85)`); outdoors: centre left right front back high low. A floor creature cast as an actor keeps its feet on the floor at its marks, and maneuvers leave actors alone. Closed-form, looping; other fish swim as usual. |
| `floraDensity` | 0–1 | Voxel plants — seventeen species (grass, tube worms, lantern bulbs, fans, kelp, anemone, staghorn, brain coral, sea whip, barrel sponge, glow caps, sea pen, bubble algae, fiddlehead curls, orb pods, and two specimens: the giant clam and the elder blossom tree). They grow in colonies that share a colour, ramp from base to tip, and one colony in thirty is a rare nacreous morph; they lean toward the nearest crystal and, on mid/high tiers, are lit by it and by follow-spots. Stony coral stands still, kelp and whips sway, tentacles writhe; a gust travels across the field, tips breathe. With `floraMix` empty the room picks the garden (coral on a reef, kelp and whips in the kelp forest, glow caps in the abyss). Plants answer passing fish: anemone crowns fold, worms duck, sea pens pull down, pods swell, lamps flare. The density sets one tank-wide plant budget (density × 36 / 72 / 108 by tier), shared round-robin among the crystals and geodes (or six bare spots when there are none): more crystals means sparser gardens, not more plants. |
| `floraPalette` | string | One colour scheme for the garden: `world` (seeded) or up to six comma-separated `#rrggbb` values. Empty = each species' own colours. |
| `geodes` | 0–1 | Wild geodes, few and made properly: split geodes (one in three a thunder egg), amethyst cathedrals, crystal clusters and one mega cavern geode. Agate banding drawn per pixel, crystals in real quartz habit and colour-zoned root to tip, twinkling druse, self-lit so they read in a flat tank; one in twenty is an iridescent aura morph, and their crystals wake when a fish comes close. |
| `geodeMix` | string | Which kinds: `kind[:weight]`, comma-separated — `geode, cathedral, cluster, cavern`. |
| `geodeMineral` | string | `amethyst agate celestine citrine carnelian rose emerald quartz smoky`; empty = the mineral closest in colour to each geode's nearest crystal, `world` = two from the seed. |
| `geodeLayout` | `field` \| `gallery` | Scattered, or one of each kind in rows. |
| `fountain` | `none` \| `vent` \| `geode` | The town square's fountain: a hot-vent chimney or a geode basin, with a bubble column, a pebble plaza and its own light; adds a `fountain` vignette mark. |
| `streetLamps` | 0–1 | Crystal streetlamps round the plaza and along the paths (needs `paths`). |
| `townProps` | string | The village's small things, `kind[:count][/style], …`: `fence` (driftwood coral stone crystal) round every home's yard, `mailbox` (post, clam, bottle) by every gate, `bench[:n]` (shell stone) round the square, `sock[:n]` current socks. Fences and mailboxes need `geodeHomes`. |
| `floorCover` | string | What the village lays on its floor, `kind[/style], …`: `lawn` (stripes checks) mown in every yard, `mosaic` (stone shell glass) a compass rose tiled round the fountain, `mat` (kelp stripe) a doormat at every door, `steps` (slate sand moss) stepping stones down the paths, `ripples` (fine broad) sand combed by the current. Lawns and mats need `geodeHomes`, steps need `paths`. |
| `pyramids` | 0–1 | Pyramids built of cubes, as the fish are: on the floor in complexes (a great pyramid and its queens), small ones near, great ones at the back, only on flat ground (`floorKind: flat`). Standing, half sunk, one missing its capstone. |
| `pyramidMix` | string | Their shapes and stones, `shape\|stone[:weight], …`: giza step bent djoser mayan frame · sandstone limestone obsidian jade gold lapis coral crystal nacre basalt, and the lit `led` and `neon`, every cube a lamp running a light show. |
| `pyramidLayout` | `field` \| `stage` | `stage`: one monumental pyramid in the middle of the orbit (lit, or stone with lit trim), a small one at each side, the field behind. |
| `pyramidShow` | string | The lit pyramids' light show: `auto` (the field as one, through every routine), `solo`, a routine (rings beam edges equalizer rainbow twinkle faces rain spiral breathe ripple), or a cue sheet `8s:rings, 8s:beam`. Live, no rebuild. |
| `pyramidBpm` | 0–140 | The show's tempo (0 = free): the motion steps on the beat, each beat lifts the lamps under a flash. |
| `floraLayout` | `garden` \| `gallery` | Grow round the crystals, or one plot per species to see them all. |
| `floraMix` | string | Which plants grow: `species[:weight]`, comma-separated, e.g. `kelp:3, whip, seapen`. Bad entries are dropped with one console warning. Empty = the room's own garden. |
| `bubbleVents` | 0–1 | Bubbles in puffs from geode chimneys, fissure crowns and crystal bases; they quicken, swell and wander as they rise. |
| `marineSnow` | 0–1 | Slowly sinking particles sampling the crystals' coloured light field. Separate from the original single-colour `moteDensity`. |

Minerals are faceted; living flora and the inhabitants' furnishings are voxel.
`crystalScale` also scales the world geometry. The layers work without crystals,
using a seeded set of fallback anchors. With crystals, their layout supplies the
anchors and palette. Rock foundations lift crystal roots; floor-hugging fish use
scenery clearance in addition to terrain and crystal clearance. Normal depth
buffering lets fish pass behind the scenery; this is not a general solid-body
collision simulation.

```ts
createMetaquarium({ params: {
  propMix: 'crystal:2@druse/hotpink,crystal:2@spire/orange',
  rockDensity: 0.55, geodeHomes: 3, floraDensity: 0.35,
  bubbleVents: 0.85, marineSnow: 0.6,
  cameraDistance: 220, cameraElevation: 11, cameraAzimuth: 8,
  fogColor: '#080718', floorColor: '#10182b',
} });
```

In the playground, **Metaquarium → Worlds** offers **mineral garden**, **geode
harbor**, and **moonlit grove**. Direct link suffixes are
`?saver=metaquarium-world-mineral-garden#dev`,
`?saver=metaquarium-world-geode-harbor#dev`, and
`?saver=metaquarium-world-moonlit-grove#dev`.

All animation is analytic in the scene clock (pause/seek/replay safe), with
independent seeded forks per layer. Geometry is built only when structural
parameters change. The complete world adds at most eight batched draws, no
textures, downloads, shadow maps or additional lights. Flora, shards, snow and
bubbles scale with the existing device prop budget. `inspect().props.scenery`
reports actual populations; prop draw-call/triangle totals include the world.

## Signs

`signs` puts underwater signage in the world, one entry a sign: `kind[@place][>target][/#color][*size][:text]`, comma-separated, up to eight.

| kind | what stands there |
| --- | --- |
| `plank` | weathered boards nailed to a post, the lettering painted on (≤ 24 characters) |
| `arrow` | a board cut to a point, aimed at `>target` (≤ 16) |
| `ring` | a striped life-ring hung on a post, a name plaque under it (≤ 10) |
| `porthole` | a brass porthole set in a stone, its glass lit; a word (≤ 4) or, with none, a fish |
| `neon` | glowing tube lettering on a dark board, a halo and light on the floor (≤ 14) |
| `led` | a dot-matrix board in the hackerfish's pixels; a line longer than the board scrolls (≤ 64) |

A sign stands beside its place — `gate`, `plaza`, `courtyard`, `hub`, `fountain`, `home1`–`home3`, or the open tank's `centre`, `left`, `right`, `front`, `back` — never on it, and faces the front. With no place it finds a clear spot across the front of the tank. Lettering is a 5×7 pixel font (capitals, digits, common punctuation, `° ♥ ★`); `/#color` colours the lettering, tubes, LEDs, glass or stripes. Signs stay outdoors (not in `interior: geode`), and fish swim round them. Lit signs (neon, LED) run on old wiring: `signFlicker` (0–1, default 0.4) sets how unstable it is — a slow hum, two-dip stutters, a dead row or tube, a row slipping sideways, now and then a reboot that wakes row by row. Each sign has its own supply (most steady, a few bad); events are one per four-second slot at most, so it stays under WCAG's three flashes a second at any setting.

```ts
signs: 'plank@gate:"Welcome to the reef", arrow@hub>gate:Castle, neon@home1/#ff4fa0:OPEN, led@plaza:TIDE 4.2M - WATER 24°'
```

## Reading a scene back

A SaverSpec explains itself; a metaquarium scene is `{id: "metaquarium"}` plus a control track. `describeMetaquarium` reads that back as parts, using the tank's own parsers and room presets, for a viewer's scene card, a channel's state, or an agent with no eyes:

```ts
import { describeMetaquarium, metaquariumParamsFromTrack } from '@idle-screens/saver-metaquarium/manifest';

const { params, timed } = metaquariumParamsFromTrack(scene.track.deltas); // in force at mount, plus later choreography
const a = describeMetaquarium(params, timed);
a.summary;  // '3 octopuses, a starfish, a crab and 4 baby fish in the reef; slow orbit.'
a.cast;     // [{ slots: [0, 2], count: 3, breed: 'octopus', label: 'octopuses', motion: 'floor', … }, …]
a.sections; // [{ name: 'Room', items: ['Reef', 'dunes floor', 'water overhead'] }, { name: 'Camera', … }, …]
a.palette;  // the author's colours, else the room's own
a.problems; // params set but doing nothing, and `clamped:` out-of-range numbers (params and keyed values)
```

It reports only what the params say, and only what the author set (plus the room and camera, which every scene has).

## For agents (MCP)

Everything an agent needs to author a scene is data, importable without three.js:

```ts
import { RECIPES, recipeTrack, PARAM_DOCS, GRAMMAR, validateMetaquariumParams } from '@idle-screens/saver-metaquarium/manifest';

const scene = RECIPES.find((r) => r.id === 'stage-duet')!;
publishScene({ spec: { id: 'metaquarium' }, track: recipeTrack(scene.params) });
validateMetaquariumParams({ vignette: 'a >home1', geodeHomes: 0 }); // → [{ path: 'vignette', message: 'beat 1: no mark "home1" …' }]
validateMetaquariumParams({ fishMix: 'dori:3,blowfish:2', fishCount: 14 }); // → [{ path: 'fishCount', also: ['fishMix'], message: 'ignored: a non-empty fishMix sets the cast (5 fish) …' }]
```

`PARAM_DOCS` has one line per param (a test keeps it complete), `GRAMMAR` documents the five small DSLs and the marks a vignette can name, and the playground mounts every recipe unchanged on its "recipes" shelf. `validateMetaquariumParams` also names the params that would do nothing: one another param overrides (`fishCount` beside a `fishMix`), a slot past the end of the cast, or a dial on something switched off (`shoalKind` with no shoal); a problem that involves other params lists them in `also`.
