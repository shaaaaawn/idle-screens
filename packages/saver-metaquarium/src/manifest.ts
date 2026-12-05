import type { ParamSpace, ParamValue, SaverManifest } from '@idle-screens/core';
import { ENVIRONMENT_NAMES } from './environments';
import { FORMATION_SHAPES, SWIM_STYLE_NAMES } from './swim';
import { PATH_SHAPES } from './plan';
import { MANEUVERS } from './maneuver';

/**
 * Zero-dependency manifest module (type-only imports). The channel server
 * imports `@idle-screens/saver-metaquarium/manifest` to validate published
 * params against this paramSpace without pulling three.js into the Worker.
 */
export const METAQUARIUM_PARAMS = {
  /** Camera orbit angle, degrees. */
  cameraAzimuth: { type: 'number', default: 35, min: 0, max: 360, ease: 'smooth' },
  /** Camera height angle, degrees above the waterline plane. */
  cameraElevation: { type: 'number', default: 15, min: -5, max: 60, ease: 'smooth' },
  /** Camera distance from tank center, world units. */
  cameraDistance: { type: 'number', default: 110, min: 80, max: 400, ease: 'smooth' },
  /** A named framing: `orbit` (the classic camera), hero, front, low, top,
   *  surface (looking up at the water's underside), macro (close on the
   *  landmark nearest the front) or cast (the leads — the mix's first three — wherever they swim,
   *  as close as their spread allows). Azimuth and autoRotate still turn it;
   *  distance scales it. A change is a cut. */
  shot: { type: 'enum', default: 'orbit', options: ['orbit', 'hero', 'front', 'low', 'top', 'surface', 'macro', 'cast'], ease: 'step' },
  /** Seconds a change of `shot` takes: 0 (default) cuts; above it the camera
   *  moves from the old framing to the new one, eased. */
  shotBlend: { type: 'number', default: 0, min: 0, max: 12, ease: 'step' },
  /** Ride with one fish (a cast slot, 0 = first); -1 (default) is the orbit
   *  camera. The orbit params are ignored while following. */
  cameraFollow: { type: 'number', default: -1, min: -1, max: 23, ease: 'step' },
  /** How far behind the followed fish the camera rides, along the path it
   *  swam. Under about one body length (18) it is the fish's own eye, and the
   *  fish itself is hidden. */
  followDistance: { type: 'number', default: 45, min: 0, max: 160, ease: 'smooth' },
  /** Where round the followed fish the chase camera stands, degrees: 0 behind
   *  it (the default), 90 at its side, 180 in front looking back at its face
   *  — a hackerfish's screen, a crab's smile. A choreographed dancer is framed
   *  from its stage's front instead, so a spin turns the dancer, not the shot. */
  followAngle: { type: 'number', default: 0, min: -180, max: 180, ease: 'smooth' },
  /** Keep the followed fish in view (sightline.ts): when a home, a wall, a lamp
   *  or a kelp stand comes between it and the chase camera, the camera rises a
   *  little to look over low clutter and otherwise pulls in toward the fish, as
   *  a game camera's spring arm does — eased, never a snap. 0 (default) is the
   *  plain chase camera; 1 the full arm. Not the fish's-eye view (it has none). */
  followAvoid: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** The chase camera's height over the followed fish's feet, in its body
   *  lengths. -1 (default) rides a little above it, looking at its middle;
   *  set, the camera stands at that height aimed at its feet — 0.1–0.3 on a
   *  long lens is a shot of a walker's feet, the floor behind them. */
  followHeight: { type: 'number', default: -1, min: -1, max: 3, ease: 'step' },
  /** The chase camera's lens: degrees of view, top to bottom. 0 (default) is
   *  the orbit camera's 55; 20–30 is a long lens — flatter and tighter, from
   *  further back. */
  followLens: { type: 'number', default: 0, min: 0, max: 90, ease: 'step' },
  /** Continuous orbit speed, degrees/second. Zero by default: the tank is
   *  still, letting the fish movement carry the scene. Steer up for an orbit. */
  autoRotate: { type: 'number', default: 0, min: 0, max: 12, ease: 'smooth' },
  /** Visible fish. Default 1 = hero mode: one fish center-stage in its own
   *  tank; the pool grows on demand when steered up (never shrinks). */
  fishCount: { type: 'number', default: 1, min: 1, max: 24, ease: 'step' },
  /** Swim time-scale multiplier. */
  swimSpeed: { type: 'number', default: 1, min: 0.2, max: 3, ease: 'smooth' },
  /** Water/atmosphere color (background + fog). */
  fogColor: { type: 'color', default: '#030009', ease: 'smooth' },
  /** GLB model URL for the fish (supports ipfs:// scheme). Package default
   *  is the IPFS hero fish so npm / channel hosts work without playground
   *  static assets; the playground overrides this to a local GLB. */
  fishUrl: { type: 'string', default: 'ipfs://QmaHbEQAP6k2zopJHJBzyaK62zNX5yH8yASDjkaG4DY9Dp/fish_257_of_the_metaquarium_3d.glb' },
  /** Mixed population DSL: comma-separated `id[:count]` of a minted token id
   *  (1-512, default catalog) or breed name — e.g. "257:3,100:2,seaturtle:1".
   *  A minted fish is an INDIVIDUAL: no id appears twice in a scene, and a
   *  count casts that many DISTINCT fish of the breed ("300:12" is twelve
   *  different angelfish). A custom catalog is a closed world (no farm/IPFS
   *  fallback, no uniqueness — NPC entries are species). Counts are
   *  absolute; the expanded total clamps to the device tier's fish cap.
   *  A token may carry its own swim style — `id[:count]@style`, e.g.
   *  "457:3@hover,257:6@school,497:1@surface" — so one tank holds several
   *  behaviours; untagged tokens follow `swimStyle`. Non-empty mix
   *  OVERRIDES fishUrl and fishCount; empty string = single-
   *  breed mode. Unknown ids/bad counts degrade (good tokens still parse);
   *  raw URLs are not accepted here — use fishUrl for a custom single-breed GLB. */
  fishMix: { type: 'string', default: '', ease: 'step' },
  /** Fog start distance, world units. Default matches the tank's original
   *  hardcoded Fog(60, 500) — steering below pulls the murk close. */
  fogNear: { type: 'number', default: 60, min: 20, max: 200, ease: 'smooth' },
  /** Fog full-opacity distance. Kept under the camera far plane (1400);
   *  the tank enforces far > near + 20. */
  fogFar: { type: 'number', default: 500, min: 120, max: 1100, ease: 'smooth' },
  /** Water instead of fog: red is lost with distance first, green next, blue
   *  last (blue keeps today's fog curve, so everything still meets the
   *  background at `fogFar`). 0 (default) is today's fog exactly. */
  water: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** How clear the water is, when `water` is on: 0 murky (colour lost fast,
   *  a short reach), 0.5 the water as it has been, 1 clear (colour kept, the
   *  far fade pushed back half again). */
  waterClarity: { type: 'number', default: 0.5, min: 0, max: 1, ease: 'smooth' },
  /** The sunlit water, '#rrggbb' (empty = off): what distant things fade into
   *  looking up toward the light, half of it on the level, none looking down
   *  into the deep — and the background with it. With \`water\` on, a room's
   *  own tint applies when this is empty. */
  waterTint: { type: 'string', default: '', ease: 'step' },
  /** Output dither (±½ of an 8-bit step) on every material: the cure for
   *  banding in dark fogged gradients on TV panels. Costs nothing per frame;
   *  off by default only because turning it on recompiles every material. */
  dither: { type: 'enum', default: 'off', options: ['on', 'off'], ease: 'step' },
  /** Plankton mote density, 0-1 of the device tier's mote budget. Default 0
   *  = off, so the baseline look is untouched until steered. */
  moteDensity: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Mote tint. */
  moteColor: { type: 'color', default: '#7fd6ff', ease: 'smooth' },
  /** Floor disc color. Default is the original hardcoded navy. */
  floorColor: { type: 'color', default: '#0a1d33', ease: 'smooth' },
  /** Where the Draco decoder lives, for the many Metaquarium models that are
   *  Draco-compressed. Empty = the copy shipped beside this package (no CDN,
   *  no network beyond your own host). Override when a host serves the
   *  decoder from its own static path. */
  dracoPath: { type: 'string', default: '', ease: 'step' },
  /** The ROOM: a named place rather than thirty numbers. `void` is exactly
   *  the pre-environment scene, so the default changes nothing. Each other
   *  value adds a water ceiling, a terrain silhouette and light shafts,
   *  tier-budgeted. Palette params (fog, floor colour, motes) stay yours —
   *  an environment never overrides them. */
  environment: { type: 'enum', default: 'void', options: [...ENVIRONMENT_NAMES], ease: 'step' },
  /** Override the environment's terrain. `auto` follows the environment. `shelf` raises the town on a plateau with a terraced
   *  lip; `trench` cuts a meandering channel across the front; `terraces`
   *  steps the floor up in tiers behind the town. */
  floorKind: { type: 'enum', default: 'auto', options: ['auto', 'flat', 'dunes', 'ridges', 'basin', 'shelf', 'trench', 'terraces'], ease: 'step' },
  /** Water-ceiling height. -1 = follow the environment; fish swim to y=72.
   *  STEP, not smooth: -1 is a sentinel, so a ramp from -1 to a real height
   *  passes through negatives that read as "auto" — the ceiling would jump
   *  rather than glide. A value you cannot interpolate through must not
   *  advertise that it can. */
  waterY: { type: 'number', default: -1, min: -1, max: 220, ease: 'step' },
  /** Light-shaft strength. -1 = follow the environment, 0 = off. Step for the
   *  same sentinel reason: ramping -1 → 0 would read as FULL strength until it
   *  snapped off. */
  rayStrength: { type: 'number', default: -1, min: -1, max: 1, ease: 'step' },
  /** Light shafts as light in the water rather than sheets of it: their sides
   *  melt, faint filaments run down them, their feet fade into the floor.
   *  0 is the classic flat cone. */
  raySoftness: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** The seabed's detail: sand the current has combed into ripples, broad
   *  patches of silt and grit, a fine grain — and the floor's far edge faded
   *  into the fog, so no rim shows against the background. 0 is the plain
   *  floor. */
  floorDetail: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Caustics: the net of light a rippled surface throws on the floor, rocks,
   *  plants and fish — sharp near the surface, broad and dim deep down,
   *  brightest on faces that look up. 0 compiles the stock programs. */
  caustics: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Size of the caustic cells (1 = about two-thirds of a fish). */
  causticScale: { type: 'number', default: 1, min: 0.4, max: 3, ease: 'smooth' },
  /** The water's surface seen from below: a window straight up to the light
   *  (Snell's window), a mirror of the tank everywhere else. The high tier
   *  reflects the real tank when it can be seen (the \`surface\` and \`low\`
   *  shots); mid tier reflects the deep water; low tier: off. Needs an
   *  environment with a surface (reef, kelp, ice, lagoon). */
  surfaceMirror: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** How the fish move. `loop` is exactly the pre-style behaviour, so the
   *  default changes nothing. A small named set on purpose: a silhouette of
   *  movement you can name is one you can choose from. `auto` lets each
   *  untagged fishMix token swim the way its breed does (seahorse hover,
   *  turtle skim the surface, angelfish school, betafish drift); a token's
   *  `@style` still wins. The relationship styles — `follow`, `pair`,
   *  `chase` — bond a fish to the nearest preceding unbonded fish in the mix
   *  (`seaturtle:1, 257:3@follow` is a turtle with an escort). */
  swimStyle: { type: 'enum', default: 'loop', options: [...SWIM_STYLE_NAMES, 'auto'], ease: 'step' },
  /** The shape a fish's loop is drawn on. `wander` is the original roaming
   *  itinerary, so the default changes nothing. `orbit` laps, `eight` crosses
   *  the middle, `helix` tours the water column, `canyon` sweeps low,
   *  `crossing` is a camera-relative parade lane (across the frame in front,
   *  back the other way behind; laid against cameraAzimuth when chosen) —
   *  same spline engine, different itinerary. */
  pathShape: { type: 'enum', default: 'wander', options: [...PATH_SHAPES], ease: 'step' },
  /** How a `school` holds together: the original lattice, single file, a
   *  carousel ring, the migratory V, a bait-ball, or the ring tilted into a
   *  `wheel` that reads from a side camera. Ignored by every
   *  non-formation style; the same no-pair-inside-a-body-length law holds
   *  for all of them. */
  formationShape: { type: 'enum', default: 'phalanx', options: [...FORMATION_SHAPES], ease: 'step' },
  /** Per-fish spread in how they swim: 0 a uniform shoal, 1 every fish
   *  visibly its own animal (±40% speed, own phase). Size has its own dial,
   *  `sizeVariance` — a big fish is not a fast one. */
  swimVariance: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Every fish, bigger or smaller: a multiplier over each breed's own size
   *  (a shark is 2.2 minted fish long, a babyfish 0.45) and each fish's own.
   *  Smooth — a glide grows the whole cast. */
  fishSize: { type: 'number', default: 1, min: 0.3, max: 3, ease: 'smooth' },
  /** How much individual fish of one breed differ in size: 0 all alike, 0.5
   *  (default) about ×0.76–×1.32, 1 about ×0.57–×1.74. Seeded per fish, so a
   *  scene is stable; smooth, so a glide swells or evens out the cast. */
  sizeVariance: { type: 'number', default: 0.5, min: 0, max: 1, ease: 'smooth' },
  /** Named event layered over the swim style — the thing that turns uniform
   *  cruising into behaviour a viewer recognizes. Each fish runs its own
   *  seeded schedule of the chosen event; displacement-based, so frames stay
   *  addressable. `none` (default) changes nothing. */
  maneuver: { type: 'enum', default: 'none', options: [...MANEUVERS], ease: 'step' },
  /** How often events fire: 0 never, 1 the maneuver's own tempo (roughly
   *  every 14-20s per fish, desynchronised), above 1 faster — 3 packs events
   *  nearly back to back. Values <=1 mean exactly what they always did. */
  maneuverRate: { type: 'number', default: 0.5, min: 0, max: 3, ease: 'smooth' },
  /** How hard: scales the surge, the kick, and the tail flurry together. */
  maneuverIntensity: { type: 'number', default: 0.7, min: 0, max: 1, ease: 'smooth' },
  /** Procedural body yaw for models that carry NO animation clip — most of
   *  the breed library. Distance-driven like the tail beat, so it speeds up
   *  with the fish and stays frame-addressable. Clipped models ignore it:
   *  their own clip is the better animation.
   *
   *  Defaults to 0, off, even though a rigidly gliding fish is the worse
   *  look. Every param this saver has added defaults to the previous
   *  behaviour, and a scene already on someone's wall should not start moving
   *  differently because a dependency was bumped. 0.3–0.4 is the recommended
   *  value for a clip-less cast — the studio swim variants all set it. */
  bodyWiggle: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Light-seeking: free-swimming fish are drawn toward the room's light
   *  shafts, each fish to its own pool. 0 (default) leaves every route
   *  where it was; 1 pulls a fish most of the way into its shaft, so the
   *  cast gathers in the light and a `rayStrength` dial becomes a staging
   *  dial too. Needs a room with rays; formations are steered by their
   *  carrier and ignore it. */
  lightSeek: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Formation breathing: the school relaxes outward and draws back in on a
   *  slow (~15 s) cycle. 0 (default) is the rigid lattice; 1 opens it by up
   *  to a fifth. Only ever expands, so the spacing guarantee holds. */
  formationBreathe: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** An ambient school of small voxel fish swimming as one body beside the
   *  cast — relaxed formation, burst-and-coast tails, the odd fish wandering
   *  out and back. The amount sets the count (up to 2.5× the tier's fish cap). */
  shoal: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  shoalKind: { type: 'enum', default: 'neon', options: ['neon', 'rummynose', 'ember'], ease: 'step' },
  /** How fast the school travels its route — its own speed, not the cast's `swimSpeed`,
   *  so a slow, contemplative scene still has a school that goes somewhere. */
  shoalSpeed: { type: 'number', default: 0.8, min: 0.3, max: 2, ease: 'smooth' },
  // ---- The look. These three are the RENDERER, not settings a scene must
  // carry: every tank is lit, glowing and reflective with no params at all,
  // and the room, the cast and the camera never need to know. Each exists only
  // so a scene can opt OUT (or turn the glow up).
  /** How strongly the fish's own `GLOW-*` parts glow: a soft bloom card
   *  around the glowing fins, a white-hot breathing core, and colour thrown on
   *  the floor beneath a low swimmer. 0 is the flat glow colour + thin halo
   *  the tank had before. No composer — one instanced draw for the whole cast. */
  fishGlow: { type: 'number', default: 0.6, min: 0, max: 1, ease: 'smooth' },
  /** `lit` (default): fish take light — a key and fill so every voxel face
   *  shades by where it points, a generated studio environment for their metal
   *  to reflect, and point lights riding the glow parts nearest the camera so
   *  a glowing fin colours the body beside it. `flat` is the original unlit
   *  look. Read at mount. */
  fishLighting: { type: 'enum', default: 'lit', options: ['lit', 'flat'], ease: 'step' },
  /** The water's light on the fish (lit mode): the bright water above on
   *  their backs, the water around on their flanks, the floor under their
   *  bellies — and mirrored in silvered plates. 0 is the studio alone. */
  fishAmbient: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** A thin edge of the water's light round each fish's silhouette (lit
   *  mode), brighter on top: what separates a dark fish from dark water.
   *  0 is none. */
  fishRim: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** The fish's own corners darken — a fin's root, the step at the head, the
   *  gap under a shell — read off the voxels they are built from. Baked once
   *  per breed, the first frame it is on; every tier. 0 is off. */
  fishAO: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** A soft shadow on the ground under every swimmer: small and dark near
   *  the sand, wide and faint high up — what puts a fish at a height instead
   *  of floating in front of the floor. 0 is none (floor walkers always
   *  have theirs). */
  fishShadows: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Seconds a fish takes to dissolve into the water when it first arrives
   *  (its model loads a few seconds into a scene), instead of popping in.
   *  0 (default) pops. */
  fishFadeIn: { type: 'number', default: 0, min: 0, max: 3, ease: 'step' },
  /** A soft shadow pooled under everything that stands on the floor — rocks,
   *  homes, the castle, pyramids, wild geodes, lamps — so it stands on the
   *  sand instead of floating over it. 0 is none. */
  sceneryShadows: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** The plants' cubes darken where they meet each other and the sand — the
   *  corner shading every voxel renderer has — so a coral reads solid instead
   *  of as flat cut-outs. Baked once, the first frame it is on; every tier. 0 is off. */
  voxelAO: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** A creature that comes too close to the camera dissolves (an ordered
   *  dither by depth) instead of being cut by the lens: at 1 it is whole
   *  beyond about a fish and a half and gone inside about half that. 0 is off. */
  nearFade: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** The finish: one full-screen pass — a gentle grade, dither against
   *  banding, and restrained bloom on high-end devices. 0 draws straight to
   *  the screen as before; the low tier never runs it. */
  finish: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Tilt-shift: in focus through a band across the middle of the frame,
   *  softer above and below — a wide shot of a village reads as a model.
   *  Mid and high tiers. 0 is none. */
  tiltShift: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Depth of field: sharp at what the shot is about (the followed fish, or
   *  where the shot aims — `cast`: the leads), softer with distance from it.
   *  High tier only. 0 is none. */
  depthOfField: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Ambient occlusion: the water's light reaches less into crevices —
   *  between voxels, under ledges, where a fish meets the sand — from the
   *  frame's own depth. High tier only. 0 is none. */
  ambientOcclusion: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Bright light rolls off instead of clipping: shafts, glare and glow that
   *  stack past white ease into it with their hue kept, so a fish in a beam
   *  stays a fish. The brightest seventh of the range is compressed a little.
   *  0 draws as before; mid and high tiers on WebGL2. */
  highlights: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Metallic plates read as metal (a generated chrome matcap — reflection
   *  with no environment map and no lights). `off` is non-metallic instead —
   *  still lit under `fishLighting: 'lit'`; pair with `fishLighting: 'flat'`
   *  for the original unlit atlas look. */
  fishMetal: { type: 'enum', default: 'on', options: ['on', 'off'], ease: 'step' },
  /** The bundled creatures' look. `neon` is the blacklight poster: coats near
   *  black, the dark of the eyes (and a crab's mouth) a seeded neon that glows
   *  and blooms, small glow kept, big glow (a crab's claws) dark. The glowing eyes are light, not an eye
   *  display, so `eyeLife` leaves them be. Minted fish keep their atlases.
   *  Best in a dark room with `finish`. Read when a fish spawns. */
  fishLook: { type: 'enum', default: 'natural', options: ['natural', 'neon'], ease: 'step' },
  /** The starfish dance (starfish.ts). `aerobics`: every starfish in the cast
   *  (bar a formation's) stands up in a class at the tank's centre, rows facing
   *  the camera behind an instructor, and dances the routine in unison: march,
   *  jacks, reaches, kicks, twists, arm circles, the disco point, a spin.
   *  `freestyle`: the same floor, each dancer its own move every eight counts.
   *  `duet`: the partner dance (the Dirty Dancing number) — couples side by
   *  side, each pair face to face in a dance frame: the basic, a sway, a
   *  twirl, the dip, and the lift, her arms spread overhead. Pair with
   *  `spotRig` on slots 0 and 1 for the couple's spotlights.
   *  `off` (default): they live their own lives. */
  starfishDance: { type: 'enum', default: 'off', options: ['off', 'aerobics', 'freestyle', 'duet'], ease: 'step' },
  snailShell: { type: 'enum', default: 'mix', options: ['mix', 'banded', 'pearl', 'gold', 'glow'], ease: 'step' },
  /** The dance's tempo, beats per minute. Every move is a bar of four beats.
   *  Integrated when steered, so a glide speeds the class up on the beat. */
  danceTempo: { type: 'number', default: 128, min: 60, max: 180, ease: 'smooth' },
  /** An authored dance on the beat (choreo.ts): a cue sheet per dancer —
   *  `a: 8:lie, 4:rise, 4:reach >right @cam | *: 4:march ~360, 4:jacks ^0.5`.
   *  Set, every starfish dances it (in the class's places, or the couples'
   *  under `starfishDance: duet`), facing `cameraAzimuth`; a dancer it leaves
   *  out keeps `starfishDance`'s routine, or stands and waits. Beats on the
   *  `danceTempo` clock from the start, so a sheet lines up with music. */
  choreography: { type: 'string', default: '', ease: 'step' },
  /** Eye life, 0..1: blinks on a personal clock, idle saccades, pupils that
   *  lead a turn or a climb, eyes on whoever a vignette has it talking to, a
   *  glance at the camera now and then, wide for a hop and shut for a rest.
   *  A fragment function on the eye materials only. Defaults to 0 — the
   *  stock eye program, byte for byte — because every param this saver adds
   *  defaults to the previous look; a scene opts in with 1. */
  eyeLife: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** A body wave from nose to tail, beating with distance swum and curling
   *  into turns. 0 keeps the legacy rigid wiggle and the stock programs. */
  swimWave: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
  /** Elbow room, 0..1: fish see each other coming and make way — the smaller
   *  gives more, over or under before round. Pure in t, like every motion here.
   *  On by default, the one exception to "defaults keep the old look":
   *  fish swimming through fish was a bug, not a look. 0 is the old tank. */
  fishAvoid: { type: 'number', default: 1, min: 0, max: 1, ease: 'smooth' },
  /** Independent mineral-world layers. Zero preserves legacy scenes; counts
   * are reduced by the device's existing prop budget. All motion is analytic. */
  rockDensity: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** How fractured the rocks are: fissure width, forks, and crystals pushing
   *  out of the crack. 0 is plain stone. Only matters with `rockDensity`. */
  rockVeins: { type: 'number', default: 0.7, min: 0, max: 1, ease: 'step' },
  /** The world's stone — rocks, arches, homes, the castle keep: `classic`,
   *  the dark slate it always was, or `weathered` — river-grey, each facet its
   *  own shade, silt settled on the tops — so stone in a lit room reads as
   *  stone and not as a hole. */
  stoneStyle: { type: 'enum', default: 'classic', options: ['classic', 'weathered'], ease: 'step' },
  geodeHomes: { type: 'number', default: 0, min: 0, max: 3, ease: 'step' },
  /** A follow-spot: a beam from the rig and a pool of moving caustics on the
   *  floor that track ONE fish across the scene like a performer on a stage,
   *  while the house lights come down. The value is the fish's slot (0 = first
   *  of the cast); -1 (default) is off. */
  followSpot: { type: 'number', default: -1, min: -1, max: 23, ease: 'step' },
  /** How hard the spot is on, and how far the house lights drop with it. */
  spotStrength: { type: 'number', default: 0.85, min: 0, max: 1, ease: 'smooth' },
  spotColor: { type: 'color', default: '#fff2cf', ease: 'smooth' },
  /** The spotted fish's shadow in its own pool: a fish seen from above, turned
   *  with its heading, larger and softer the higher it swims. 0 = none; 1 = true size. */
  spotShadow: { type: 'number', default: 1, min: 0, max: 2, ease: 'smooth' },
  /** A rig of up to three follow-spots: `slot[/color][*radius]`, comma-separated
   *  (`0/#fff2cf, 1/#ff8ad0, 2/#7fdcff*24`). Overrides `followSpot`/`spotColor`.
   *  The spots are a, b, c in order; their pools add where they cross. */
  spotRig: { type: 'string', default: '', ease: 'step' },
  /** A looping cue sheet for the rig: `8s:a, 8s:b, 12s:a+b, 4s:-` — which spots
   *  are up when (`-` is a blackout). Spots cross-fade at each cue. Empty = all up. */
  spotCues: { type: 'string', default: '', ease: 'step' },
  /** A small scene for the first two or three fish of the cast: a script of
   *  beats in which actors `a b c` go to the space's marks, face each other and
   *  take turns at gestures. A preset name (`tea · bedtime · seek`) or a script:
   *  `a =table, b =door | b >table @a | a @b talk, b @a nod | a b circle rug`.
   *  Words: `=mark` start there · `>mark` go there · `@target` face · `circle X`
   *  · `follow X` · gestures `talk nod shake hop spin wiggle bow peek rest` ·
   *  leading `6s:` sets a beat's length. Marks indoors (`interior: geode`):
   *  rug table bed shelf stove lamp armchair door window chest chandelier;
   *  outdoors: centre left right front back high low. Closed-form and looping;
   *  fish beyond the actors swim as usual. Empty (default) is no vignette. */
  vignette: { type: 'string', default: '', ease: 'step' },
  /** `geode` sets the whole scene INSIDE a geode home: a crystal-lined dome
   *  with agate strata, a plank floor and rug, and the inhabitants' voxel
   *  furniture, lit by a chandelier, a lamp, a stove and a round window. The
   *  fish swim the room. Pairs with the default `void` environment. */
  interior: { type: 'enum', default: 'none', options: ['none', 'geode'], ease: 'step' },
  floraDensity: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** Which plants grow: `species[:weight]`, comma-separated (`kelp:3, anemone, clam`).
   *  Seventeen species: grass tube bulb fan kelp anemone staghorn brain whip barrel
   *  shelf seapen clam bubble elder curl pod. Empty (default) plants the room's own garden: coral on a
   *  reef, kelp and whips in the kelp forest, glow caps in the abyss. */
  floraMix: { type: 'string', default: '', ease: 'step' },
  /** One colour scheme for the whole garden: `world` grows one from the seed
   *  (a hero hue, its neighbour and an accent), or up to six `#rrggbb`. Empty
   *  (default) lets every species keep its own colours. */
  floraPalette: { type: 'string', default: '', ease: 'step' },
  /** `garden` (default) grows the flora round the crystals; `gallery` plants
   *  one of each species (every one, or those `floraMix` names) in its own
   *  plot, low ones in a front row and tall ones behind — to see them all. */
  floraLayout: { type: 'enum', default: 'garden', options: ['garden', 'gallery'], ease: 'step' },
  /** Wild geodes lying about the floor (0 = none): split geodes (and thunder
   *  eggs), amethyst cathedrals, crystal clusters and, at most one, a mega
   *  cavern geode. Agate and druse drawn per pixel; see geodes.ts. */
  geodes: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** Which kinds: `kind[:weight]`, comma-separated (`geode:3, cathedral, cluster`). */
  geodeMix: { type: 'string', default: '', ease: 'step' },
  /** What they are made of: empty = the mineral nearest in colour to each
   *  geode's nearest crystal (every mineral in `gallery` layout, and a seeded
   *  pick where there is no crystal to match); `world` = two chosen from the seed; or a list
   *  (`amethyst, citrine`). */
  geodeMineral: { type: 'string', default: '', ease: 'step' },
  /** `field` (default) scatters them round the tank; `gallery` stands one of each kind in rows. */
  geodeLayout: { type: 'enum', default: 'field', options: ['field', 'gallery'], ease: 'step' },
  /** The town square's fountain, where the paths meet (or in front of the
   *  homes): `vent` a hot-vent chimney crusted with crystal, `geode` a great
   *  geode basin on a plinth. A bubble column, a pebble plaza, a light
   *  of its own, and a vignette mark `fountain`. */
  fountain: { type: 'enum', default: 'none', options: ['none', 'vent', 'geode'], ease: 'step' },
  /** Crystal streetlamps along the paths (0 = none; needs `paths` — with none there is nothing to line): a slate post with a
   *  crystal crown in its nearest crystal's colour, a halo, light on the floor. */
  streetLamps: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** The village's small things, `kind[:count][/style], …`: fence (round every home's yard, a gate where its path leaves;
   *  driftwood coral stone crystal), mailbox (by every gate; post — its flag goes up when the mail comes — clam, bottle;
   *  each a vignette mark mailbox1…), bench[:n] (round the fountain or hub; shell stone), sock[:n] (a current sock).
   *  Fences and mailboxes need geodeHomes. Empty = none. */
  townProps: { type: 'string', default: '', ease: 'step' },
  /** What the village lays on its floor, `kind[/style], …`: lawn (a mown lawn in every yard; stripes checks), mosaic
   *  (the square tiled in a compass rose; stone shell glass), mat (a doormat at every door; kelp stripe), steps (stepping
   *  stones down the paths; slate sand moss), ripples (sand combed by the current; fine broad). Lawns and mats need
   *  geodeHomes, steps need paths. Empty = none. */
  floorCover: { type: 'string', default: '', ease: 'step' },
  /** Pyramids built of cubes, as the fish are (0 = none): on the floor in complexes — a great pyramid and its queens —
   *  small ones near, the great ones at the back — only on flat ground (a flat floor: none on dunes, ridges or a basin);
   *  standing, half sunk, one missing its capstone. */
  pyramids: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** Their shapes and stones, `shape|stone[:weight], …` (empty = the room's stone, every shape). */
  pyramidMix: { type: 'string', default: '', ease: 'step' },
  /** `field` (complexes over the floor) or `stage`: one monumental pyramid in the middle of the camera's orbit — lit if the
   *  mix has a lit stone, else lit-trimmed — with a small one at each side, the field behind. Needs flat ground there. */
  pyramidLayout: { type: 'enum', default: 'field', options: ['field', 'stage'], ease: 'step' },
  /** The lit pyramids' show (led, neon, lit trim): '' or `auto` — the field as one, through every routine in turn, a wave
   *  rolling across it; `solo` — each its own; a routine (rings beam edges equalizer rainbow twinkle faces rain spiral
   *  breathe ripple); or a looping cue sheet `8s:rings, 8s:beam, 16s:equalizer`. Steered live: no rebuild. */
  pyramidShow: { type: 'string', default: '', ease: 'step' },
  /** The show's tempo (0 = free-running): the motion steps on the beat and each beat lifts the lamps, under a flash. */
  pyramidBpm: { type: 'number', default: 0, min: 0, max: 140, ease: 'step' },
  /** Underwater signage: `kind[@place][>target][/#color][*size][:text]`, comma-separated
   *  (plank arrow ring porthole neon led). Each stands beside its place (gate plaza hub
   *  fountain home1…, or centre left right front back), facing the front; an LED board
   *  scrolls a long line. Empty = none. */
  signs: { type: 'string', default: '', ease: 'step' },
  /** The open-mic set (club.ts): `club` is a brick back wall, a mic on a stand at the `mic` mark and a
   *  stool; `mic` the stand alone. The `openmic` vignette is written for it, with an `@audience` out front. */
  stageSet: { type: 'enum', default: 'none', options: ['none', 'club', 'mic'], ease: 'step' },
  /** EXPERIMENTAL. The dolphins' cast — comic personas, in the order the dolphins come in fishMix:
   *  `showman, drifter, bigguy` (dolphin-comics.ts). Each its own look (skin, finish, shirt, prop) and
   *  act (tempo, size of gesture, slouch, lean, lids). Unknown names, and dolphins past the list: classic. */
  dolphinCast: { type: 'string', default: '', ease: 'step' },
  /** How unstable the lit signs' power is (neon and LED boards): 0 steady; higher, more
   *  hum, stutters, a dead row or tube, a slipped row, now and then a reboot. Each sign
   *  has its own supply — most steady, some dodgy. Flash-safe at any setting. */
  signFlicker: { type: 'number', default: 0.4, min: 0, max: 1, ease: 'smooth' },
  bubbleVents: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** `live` puts the vents on a real bubble life: each one grows at the mouth,
   *  lets go, rises, sits at the water surface and pops; a vent coughs and goes
   *  quiet for a minute now and then. `classic` is the looping puffs. */
  bubbleStyle: { type: 'enum', default: 'classic', options: ['classic', 'live'], ease: 'step' },
  /** Oxygen pearls: beads that grow on the flora's leaves over half a minute
   *  or more, sway with the leaf, and let go. Needs `floraDensity`. */
  pearling: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** A fine CO₂ mist of tiny bubbles from the vents, drifting on a current. */
  co2Mist: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  marineSnow: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** The sky motif: voxel jellyfish lanterns drifting in the water overhead,
   *  pulsing as they rise and sink; a few hang far out as fogged silhouettes.
   *  They take the scene's crystal colours and join the light field. */
  skyLanterns: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** How high the flotilla rides: 1 is overhead, ~0.35 brings the lanterns down among the houses. */
  skyHeight: { type: 'number', default: 1, min: 0.25, max: 1.5, ease: 'step' },
  /** The far distance: three hazed rings of silhouettes past the fog line —
   *  rock spires, castle-sized crystals in the scene's colours, and (from 0.4)
   *  one grand geode with its door lit. One draw call, unlit. */
  horizon: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** Paths on the sea floor: a walk from every home's door to the village hub,
   *  a road from the hub to the landmark's plaza, and (above 0.5) trails out
   *  to the big crystals. Painted by the floor's shader — no geometry, any
   *  terrain. Adds the vignette mark `hub`. */
  paths: { type: 'number', default: 0, min: 0, max: 1, ease: 'step' },
  /** What paths are made of. `auto` is mostly fish-tank algae, with the odd
   *  stretch of pebbles or pale sand — and some walks change part-way. */
  pathMaterial: { type: 'enum', default: 'auto', options: ['auto', 'algae', 'pebble', 'sand'], ease: 'step' },
  /** The landmark — one thing bigger than everything else. `castle`: voxel
   *  curtain walls, six towers roofed with glowing crystal spires, a lit
   *  gatehouse, a paved road and plaza, and a grand geode for a keep.
   *  `citadel` is the two-storey version: a wider outer ward, and inside it a
   *  raised terrace with its own ring, four taller towers, a stair, the keep on top. */
  landmark: { type: 'enum', default: 'none', options: ['none', 'castle', 'citadel'], ease: 'step' },
  /** Scenery, same DSL family as `fishMix`: `kind[#id][:count][@habit][/palette][*size]`
   *  (`*6` is a tower-sized crystal, planted out past the swim space as skyline).
   *  One kind so far — `crystal`, generated from the seed (nothing is
   *  fetched), habits `lotus · spire · druse · scatter · coral`, palettes `env`
   *  (the room's colours) · `rainbow` · a named colour · `glass`.
   *  `crystal#hero:1@lotus/hotpink, crystal:5@druse`. Empty (default) builds
   *  nothing and draws no rng, so every published scene is unchanged. */
  propMix: { type: 'string', default: '', ease: 'step' },
  /** `on` lets a named environment bring its own crystals when `propMix` is
   *  empty. Off by default: a room never changes on a wall by itself. */
  envProps: { type: 'enum', default: 'off', options: ['off', 'on'], ease: 'step' },
  /** Scale of the whole scenery: crystals, rocks, homes, flora, and the signs and paths standing among them. Rebuilds the layout, so it steps. */
  crystalScale: { type: 'number', default: 1, min: 0.4, max: 2.5, ease: 'step' },
  /** How individual each cluster is. 0 is the measured rosette, perfectly
   *  regular; toward 1 every cluster leans, goes bald on one side, grows
   *  lopsided, varies shard to shard and BRANCHES, the way no two coral heads
   *  match. Rebuilds the layout, so it steps. */
  crystalWild: { type: 'number', default: 0.7, min: 0, max: 1, ease: 'step' },
  /** How much the crystals glow: halo, glow card and the light pools they
   *  throw on the floor. 0 leaves faceted, unlit-looking stone. */
  crystalGlow: { type: 'number', default: 0.8, min: 0, max: 1, ease: 'smooth' },
  /** Slow breathing of that glow (0.12 Hz, ≤15 % — flash-safe at any value). */
  crystalPulse: { type: 'number', default: 0.3, min: 0, max: 1, ease: 'smooth' },
  /** OPT-IN: fish passing a cluster pick up its colour. 0 (default) never
   *  touches a fish material — minted fish look exactly as minted. */
  crystalTint: { type: 'number', default: 0, min: 0, max: 1, ease: 'smooth' },
} satisfies ParamSpace;

/** The original's Miami-Vice body palette (scss-variables.ts) — seeded fish
 *  coats draw from this. Zero-dep so the server/manifest lane can surface it. */
export const MIAMI_VICE_COLORS = [
  '#ff6ad5', // Hot Pink
  '#c774e8', // Light Purple
  '#ad8cff', // Lavender
  '#8795e8', // Periwinkle Blue
  '#94d0ff', // Light Sky Blue
  '#4fb4f4', // Azure
  '#00a6fb', // Bright Blue
  '#0085a1', // Cerulean
  '#0b3d91', // Yale Blue
  '#1c1c1c', // Off Black
];

/** The original's emissive/glow palette (`GLOW-*` parts, bloom layer). */
export const BLOOM_COLORS = [
  '#FF69B4', // Hot Pink
  '#FFFF00', // Yellow
  '#00FFFF', // Cyan
  '#00FF00', // Lime
  '#FF4500', // OrangeRed
  '#7FFF00', // Chartreuse
];

export const metaquariumManifest: SaverManifest = {
  id: 'metaquarium',
  label: 'Metaquarium',
  description:
    'A voxel fish tank you configure by params: a cast of fish and characters (tangs, blowfish, an octopus, crabs, starfish, minted fish) in rooms, gardens, villages and castles, with stage spotlights and small scripted scenes.',
  minBackend: 'webgl2',
  costTier: 'medium',
  motionIntensity: 'calm',
  reducedMotionFallback: 'static',
  timeModel: 'closed-form',
  palette: ['#030009', '#ff6ad5', '#94d0ff', '#00a6fb', '#00FFFF'],
  paramSpace: METAQUARIUM_PARAMS,
  attribution: {
    source: 'Metaquarium (metaquarium.xyz) — original artwork and fish models by Shawn Partridge',
    license: 'MIT port of first-party artwork',
    url: 'https://metaquarium.xyz',
  },
  a11y: {
    flashSafe: true,
    notes: 'Slow ambient swim in a dark fogged tank; no strobing.',
  },
};

/** Options for {@link createMetaquarium}-style variants: a distinct id/label and
 *  overridden param defaults (e.g. a farm-connected tank). */
export interface MetaquariumOptions {
  /** Override the fish catalog fishMix ids resolve against — the seam the
   *  playground uses to point ids at bundled local GLBs (offline e2e), and
   *  the future farm/pack extension point. **webgl only**: the lofi backend
   *  resolves fish icons by numeric id straight from the live IPFS asset set,
   *  never consulting a `FishEntry[]`, so it can't honor a custom catalog —
   *  `createMetaquarium({ backend: 'lofi', catalog })` throws. */
  catalog?: import('./ipfs').FishEntry[];
  /** Renderer. `webgl` (default) is the three.js tank. `lofi` is the Apple
   *  TV's 2D aquarium — transparent-icon fish, kelp and bubbles on a Canvas2D,
   *  never loading three.js — for QA against the TV and for nostalgia. A host
   *  choice, not a scene param: the same channel publishes either way. */
  backend?: 'webgl' | 'lofi';
  id?: string;
  label?: string;
  params?: Partial<Record<keyof typeof METAQUARIUM_PARAMS, ParamValue>>;
}

/** Clone a paramSpace with default overrides; unknown keys are ignored. */
export function withDefaults(
  space: ParamSpace,
  overrides?: Record<string, ParamValue>,
): ParamSpace {
  if (!overrides) return space;
  const out: ParamSpace = {};
  for (const [k, def] of Object.entries(space)) {
    const o = overrides[k];
    out[k] = o === undefined ? def : { ...def, default: o };
  }
  return out;
}

/** Clone the metaquarium paramSpace with per-variant default overrides. */
export function paramSpaceWith(overrides: MetaquariumOptions['params']): ParamSpace {
  return withDefaults(METAQUARIUM_PARAMS, overrides as Record<string, ParamValue> | undefined);
}

/**
 * Defensive read of a tracked number param. The server validates nothing on
 * the classic steering lane (any path, any value reaches the saver), and MCP
 * harnesses with untyped `value` params stringify numbers — so "22" arrives
 * where 22 was meant. Finite numbers pass; finite numeric strings coerce;
 * anything else falls back to the def's default; the result clamps to the
 * def's min/max. Zero-dep on purpose: hosts can reuse it to sanitize.
 */
export function coerceNum(
  def: { default?: ParamValue; min?: number; max?: number } | undefined,
  v: ParamValue | undefined,
): number {
  let n: number | null = null;
  if (typeof v === 'number' && Number.isFinite(v)) n = v;
  else if (typeof v === 'string' && v.trim() !== '') {
    const parsed = Number(v);
    if (Number.isFinite(parsed)) n = parsed;
  }
  if (n === null) {
    const d = def?.default;
    if (typeof d === 'number' && Number.isFinite(d)) n = d;
    else if (typeof d === 'string' && d.trim() !== '' && Number.isFinite(Number(d))) n = Number(d);
    else n = 0;
  }
  if (def?.min !== undefined && n < def.min) n = def.min;
  if (def?.max !== undefined && n > def.max) n = def.max;
  return n;
}

export * from './farm';
export { parseFishMix, expandFishMix, expandFishMixSlots, type FishMixEntry, type FishMixResult, type FishSlot, type FishEntry, FISH_CATALOG, NPC_CATALOG } from './ipfs';

export * from './environments';
export { parseSpotRig, parseSpotCues, spotLevels, MAX_SPOTS, type SpotSpec, type SpotSheet } from './spots';
export { PARAM_DOCS, RECIPES, GRAMMAR, recipe, recipeTrack, validateMetaquariumParams, metaquariumRangeProblems, type Recipe, type ParamProblem } from './guide';
export { parseSignMix, SIGN_KINDS, SIGN_PLACES, SIGN_TEXT_MAX, MAX_SIGNS, type SignEntry, type SignKind } from './sign-mix';
export { describeMetaquarium, metaquariumParamsFromTrack, type MetaquariumAnatomy, type AnatomyCastRow, type AnatomySection } from './anatomy';
export { parseVignette, resolveVignette, VIGNETTES, VIGNETTE_CUES, INTERIOR_MARKS, OPEN_MARKS, GESTURES, type Vignette, type Marks } from './vignette';
export {
  parsePropMix, CRYSTAL_HABITS, CRYSTAL_PALETTES, ENV_PROP_MIX, MAX_CLUSTERS,
  type PropMixEntry, type PropMixResult, type CrystalHabit,
} from './crystals';
export * from './swim';
