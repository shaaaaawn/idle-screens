/**
 * Flash safety for a timeline's COMBINED effect on the frame.
 *
 * The validator's timeline rule is per path: distinct key times on one path
 * sit at least `minTimelineKeyInterval` (200 ms) apart. That holds one field
 * to 2.5 flashes a second only while each key time is one change. A jump that
 * lands on another key of the same path is two: a step (`dur: 0`) keyed with a
 * glide at the same `t`, every 200 ms, is a full-frame sawtooth at 5 a second
 * that the floor allows — so the counts below weigh those times twice (see
 * `lumaTracks`). Several paths keyed out of step can also combine into a
 * faster flicker. Example: a top layer's opacity choosing
 * between its own colour and the colour of the layer beneath, each of the three
 * keyed at the floor, 67 ms apart, flickers the whole frame 5 times a second.
 * Each path is legal on its own (X589).
 *
 * This resolves the frame where that is possible and runs the WCAG 2.3.1
 * analyzer from `@idle-screens/validator` over it. It is a publish-time check,
 * not part of `validateSpec`, which runs on every viewer mount. It only looks
 * where some one-second window holds enough key boundaries on
 * luminance-bearing paths to reach more than 3 flashes, so almost every scene
 * costs nothing, and it is capped at {@link MAX_TOTAL_SAMPLES} frames.
 *
 * Before sampling a dense window it asks the same question per grid cell:
 * the analyzer fails only when a quarter of its cells flash, and a cell can
 * only flash when the paths that paint IT reach the boundary count. A
 * staggered wave of small static dots is dense across the frame but sparse
 * in every cell, so it passes without a frame resolved (F125 regression).
 *
 * One glide is one change only while a cell's brightness runs one way through
 * it. A glide that moves a gradient (its stops' `at`, `from` / `to`, `center`,
 * `radius`) carries every band between its stops past the cell, so those
 * passes are counted as changes too, and the glide is sampled inside (see
 * `gradientSweeps`).
 *
 * `flashSamplingForecast` takes the same walk and resolves nothing, for a
 * caller that needs to know whether the check would run out of budget (and so
 * refuse) without paying for the frames.
 */
import { analyzeFlashes } from '@idle-screens/validator';
import { gradientPosition, layerCellFootprints, luminanceGrid } from './perceive';
import { TRANSFORM_FIELDS, transformRangeOf, type TransformField, type TransformRange } from './paint';
import { readSpecPath } from './steer';
import { DEFAULT_KEY_DUR, evalTrack, withoutTimeline, writtenOutTracks } from './timeline';
import type { LayerTransform, PathGradient, SaverSpec, TimelineKey } from './types';

export interface TimelineFlashReport {
  /** More than 3 flashes in some one-second window over at least a quarter of the frame (WCAG 2.3.1). */
  fails: boolean;
  /** Worst flashes per second any part of the frame reaches (0 when nothing was dense enough to check). */
  flashesPerSecond: number;
  /** Fraction of the frame flashing more than 3 times a second. */
  flashingArea: number;
  /** Start (scene ms, within the lap) of the worst window checked, or null when none was checked. */
  at: number | null;
  /**
   * Set (with `fails`) when dense sections remained beyond the
   * {@link MAX_TOTAL_SAMPLES} budget: unchecked is never reported as safe.
   * `flashesPerSecond` and `flashingArea` then describe only what was checked
   * (often nothing), so a message must say the timeline was too dense to
   * verify, not quote them as a strobe.
   */
  incomplete?: true;
  /** With `incomplete`: the paint-key boundaries in the busiest second of the window left unchecked. */
  boundariesPerSecond?: number;
}

/**
 * Paths whose value changes what a pixel's luminance is (paint), as opposed to where things are.
 * A whole-object key (`layers.<n>`, `groups.<id>`, `sprite.parts.<n>`) can carry paint (`{ opacity: 0 }`) inside it,
 * so it counts too, deliberately conservative: a transform-only one is a candidate here and the
 * rendered WCAG analysis that follows decides whether it actually flashes (such a key can
 * only fail a scene closed by pushing a dense one past the sample budget). A key on all of
 * `groups` or `layers` is written out per group or layer first (`writtenOutTracks`).
 *
 * A layer's `blend`, and the blocks that set how visible it is (`life`, `links`, `pulse`, `emit`,
 * `trail`, and the `clock` they run on), are paint too.
 *
 * Geometry keys (`transform.*`, `sprite.radius`, `size`, a part's `path`) are not sampled, though
 * a full-frame shape popped in and out by them strobes too. Sampling them was measured (2026-12)
 * over ~4,000 shipped presets and eval takes: every geometry key refused 49 legitimate scenes as
 * too dense to verify and ran the check 9× longer; only abrupt ones (dur < 200 ms or `step`) still
 * pushed eight presets from ~0 to 1.3–3.5 s a check, past the Worker's CPU budget on production.
 * Closing that gap needs a cheaper detector than rendering, not a wider list.
 */
const LUMA_PATH = /(^|\.)(opacity|alpha|color|colors|stops|bands|gradient|stroke|fill|background|draw)(\.|$)|(^|\.)(sprite|parts?|parts\.\d+)$|^layers\.\d+(\.(blend|clock|emit|life|links|pulse|trail)(\..+)?)?$|^groups\.[^.]+$/;
/** More than 3 flashes is at least 8 reversals; allow one that starts just before the window. */
const MIN_BOUNDARIES = 7;
/** Frames analysed together (one run of the WCAG analyzer). */
export const MAX_SAMPLES = 64;
/** The same where a gradient sweeps: its frames sit closer together, and chunks still overlap by a full second. */
const MAX_SWEEP_SAMPLES = 4 * MAX_SAMPLES;
/** Frames resolved per scene, at most. Past it the report fails closed rather than pass what it did not look at. */
export const MAX_TOTAL_SAMPLES = 512;
const WINDOW = 1000;
/** The grid the analyzer runs over, and the share of its cells that must flash to fail (WCAG 2.3.1's quarter of the frame). */
const COLS = 16;
const ROWS = 9;
const AREA_THRESHOLD = 0.25;

interface Track { path: string; times: number[]; jumps: number[] }

/** `ts` repeated over the laps {@link lumaTracks} walks (themselves without `loop`). */
function overLaps(ts: number[], lap: number): number[] {
  if (!lap) return ts;
  const out: number[] = [];
  for (let k = 0; k < Math.min(20, Math.ceil(WINDOW / lap) + 1); k++) for (const b of ts) out.push(b + k * lap);
  return out;
}

/**
 * Each luminance-bearing path's key boundaries: a step changes at `t`, a
 * glide runs from `t` to `t + dur`. Under `loop`, enough laps to fill a
 * one-second window (a short loop repeats inside it) plus one, so a window
 * can straddle the wrap; at most 20. `lap` is 0 without `loop`.
 *
 * `jumps` are the times where the path changes twice at once: a jump (a
 * `dur: 0` key, or a `step`-eased key landing at `t + dur`) that falls on
 * another key's boundary on the same path. The value snaps there and glides
 * on from it, so a count of distinct times sees one change where the frame
 * shows two.
 */
function lumaTracks(spec: SaverSpec): { tracks: Track[]; lap: number } {
  const tl = spec.timeline;
  if (!tl) return { tracks: [], lap: 0 };
  const lap = tl.loop && tl.duration ? tl.duration : 0;
  const tracks: Track[] = [];
  const laps = (ts: number[]): number[] => overLaps(ts, lap);
  for (const [path, keys] of writtenOutTracks(spec)) {
    if (!LUMA_PATH.test(path)) continue;
    const bounds: number[] = [];
    const owners = new Map<number, Set<number>>();
    const jumpAt: Array<[number, number]> = [];
    keys.forEach((k, i) => {
      const dur = k.dur ?? DEFAULT_KEY_DUR;
      const own = (t: number): void => { bounds.push(t); owners.set(t, (owners.get(t) ?? new Set()).add(i)); };
      own(k.t);
      if (dur > 0) own(k.t + dur);
      if (dur <= 0) jumpAt.push([k.t, i]);
      else if (k.ease === 'step') jumpAt.push([k.t + dur, i]);
    });
    // Under `loop` the wrap is a boundary too: a key at 0 meets the lap's last glide ending at `lap`.
    const shared = (t: number, i: number): boolean => [...(owners.get(t) ?? []), ...(lap && t === 0 ? owners.get(lap) ?? [] : [])].some((j) => j !== i);
    const jumps = [...new Set(jumpAt.filter(([t, i]) => shared(t, i)).map(([t]) => t))];
    tracks.push({ path, times: laps(bounds), jumps: laps(jumps) });
  }
  return { tracks, lap };
}

/** Distinct boundary times, each weighted by the changes it carries (1, plus 1 where some path jumps on a boundary). */
function weighted(tracks: ReadonlyArray<Pick<Track, 'times' | 'jumps'>>): { times: number[]; weight: (t: number) => number } {
  const extra = new Set(tracks.flatMap((tr) => tr.jumps));
  return { times: [...new Set(tracks.flatMap((tr) => tr.times))].sort((a, b) => a - b), weight: (t) => (extra.has(t) ? 2 : 1) };
}

/** Key boundaries on luminance-bearing paths, sorted and distinct (see `lumaTracks`). */
export function lumaKeyTimes(spec: SaverSpec): { times: number[]; lap: number } {
  const { tracks, lap } = lumaTracks(spec);
  return { times: weighted(tracks).times, lap };
}

/** A keyed gradient's geometry: everything but its colours. A background gradient runs down the frame. */
type Bands = Pick<PathGradient, 'type'> & { stops: Array<{ at: number }> } & Record<string, unknown>;

/**
 * Points of the unit box a moving gradient is followed at, spread (an R2
 * sequence) so any direction across the box meets them at distinct places.
 */
const PROBES: ReadonlyArray<readonly [number, number]> = Array.from({ length: 48 }, (_, i) => [((i + 1) * 0.7548776662) % 1 * 2 - 1, ((i + 1) * 0.569840291) % 1 * 2 - 1]);
/** A gradient with more stops than this is followed at some of them, see `keptStops`. A path gradient has at most 8; a background's are not capped, and this many is far past the limit already. */
const MAX_BANDS = 32;

/**
 * The stop indices to follow in a gradient of `n` stops, or null for all of them:
 * up to MAX_BANDS spread evenly, the last, every one keyed by index (`rests`:
 * `.stops.4.at`, …), and the MAX_BANDS that travel farthest under keys that set
 * the whole list (`lists`: those keys' values, each track in key order).
 */
function keptStops(n: number, rests: string[], lists: unknown[][]): number[] | null {
  if (n <= MAX_BANDS) return null;
  const keyed = rests.map((r) => /^\.stops\.(\d+)/.exec(r)?.[1]).filter((x) => x !== undefined).map(Number);
  const all = Array.from({ length: n }, (_, i) => i);
  const travel = new Float64Array(n);
  for (const values of lists) {
    for (let k = 1; k < values.length; k++) {
      const [a, b] = [values[k - 1], values[k]] as Array<Bands['stops'] | undefined>;
      for (const i of all) travel[i]! += Math.abs((b?.[i]?.at ?? 0) - (a?.[i]?.at ?? 0)) || 0;
    }
  }
  const movers = all.filter((i) => travel[i]! > 0).sort((x, y) => travel[y]! - travel[x]!).slice(0, MAX_BANDS);
  const spread = all.filter((i) => i % Math.ceil(n / MAX_BANDS) === 0);
  return [...new Set([...spread, n - 1, ...keyed, ...movers])].sort((x, y) => x - y);
}

/** A frame of a 60 Hz screen: how finely a sweep is resolved (every other frame steps over narrow bands' peaks). */
const FRAME = 1000 / 60;

/** Stops closer than this (in stop units) are one hard edge, not the two sides of a band. */
const MIN_BAND = 0.01;

/** A moving gradient at one time. Per probe: its place along the gradient, less each inner stop's and less the stops' mean; and its narrowest band. Null when it has no stops to follow. */
type Seen = { inner: number[][]; mean: number[]; band: number } | null;

/** Whether some probe moves more than half the narrowest band between two times. */
const far = (a: Seen, b: Seen): boolean => !!a && !!b && a.mean.some((x, q) => Math.abs(b.mean[q]! - x) > Math.min(a.band, b.band) / 2);

/** One moving gradient: what each probe point sees pass, and the glides that carry something past any of them. */
interface Sweep { path: string; passes: number[][]; spans: Array<{ from: number; to: number }> }

/** The index-form paths of the gradients a key on `path` can move (its own, or those inside a whole-object key's value). */
function gradientsOn(base: SaverSpec, path: string): string[] {
  if (path === 'background' || path.startsWith('background.stops')) return base.background?.type === 'gradient' ? ['background'] : [];
  const own = /^layers\..+?\.gradient(?=\.|$)/.exec(path);
  if (own) return [own[0]];
  const layer = /^layers\.\d+/.exec(path)?.[0];
  if (!layer) return [];
  const parts = readSpecPath(base, `${layer}.sprite.parts`);
  return [`${layer}.sprite`, ...(Array.isArray(parts) ? parts.map((_, i) => `${layer}.sprite.parts.${i}`) : [])]
    .map((p) => `${p}.gradient`)
    .filter((p) => p.startsWith(`${path}.`) && readSpecPath(base, p) !== undefined);
}

/**
 * The brightness changes inside glides that move a gradient. Sliding it
 * carries each band between its stops past a point: three white bars crossing
 * the frame in 300 ms are three flashes in one glide, with no key boundary
 * between them. For each {@link PROBES} point, the times a stop other than the
 * outermost two passes it (outside those the colour is flat), and the times
 * the gradient turns back under it (a radial centre going by).
 *
 * Counts only: the frames resolved afterwards decide whether it flashes.
 */
function gradientSweeps(spec: SaverSpec, lap: number): Sweep[] {
  const base = withoutTimeline(spec);
  const byGradient = new Map<string, Array<{ path: string; keys: TimelineKey[] }>>();
  for (const [path, keys] of writtenOutTracks(spec)) {
    if (!LUMA_PATH.test(path) || /\.(color|opacity|units)$/.test(path)) continue;
    for (const g of gradientsOn(base, path)) byGradient.set(g, [...(byGradient.get(g) ?? []), { path, keys }]);
  }
  const out: Sweep[] = [];
  // Parts keyed through one whole-object value often move alike: follow each distinct motion once.
  const known = new Map<string, Omit<Sweep, 'path'> | null>();
  for (const [gradient, tracks] of byGradient) {
    // A background's stops are not capped: follow some of them.
    const own = (readSpecPath(base, gradient) as Partial<Bands> | undefined)?.stops;
    const lists = tracks.filter(({ path }) => path === gradient || path === `${gradient}.stops`)
      .map(({ path, keys }) => [own, ...keys.map((k) => (path === gradient ? (k.value as Partial<Bands> | undefined)?.stops : k.value))]);
    const kept = keptStops(own?.length ?? 0, tracks.map((x) => x.path.slice(gradient.length)), lists);
    const thin = (stops: unknown): unknown => (kept && Array.isArray(stops) ? kept.flatMap((i) => (stops as unknown[])[i] ?? []) : stops);
    const bandsOf = (v: unknown): unknown => {
      const g = v as Partial<Bands> | undefined;
      if (!g || !Array.isArray(g.stops)) return v;
      const { from, to, center, radius, focus } = g;
      const stops = (thin(g.stops) as Bands['stops']).map((st) => ({ at: st?.at }));
      return gradient === 'background' ? { type: 'linear', from: [0, -1], to: [0, 1], stops } : { type: g.type, from, to, center, radius, focus, stops };
    };
    const start = bandsOf(readSpecPath(base, gradient));
    // Each track as an edit of the gradient: at `rest` inside it, or (a whole-object key) the gradient taken out of the value.
    const edits = tracks.flatMap(({ path, keys }) => {
      const inside = path !== gradient && path.startsWith(`${gradient}.`);
      const rest = (inside ? path.slice(gradient.length + 1) : gradient.slice(path.length + 1)).split('.').filter(Boolean);
      if (kept && rest[0] === 'stops' && rest[1] !== undefined) {
        const at = kept.indexOf(Number(rest[1]));
        if (at < 0) return [];
        rest[1] = String(at);
      }
      const take = (v: unknown): unknown => (inside ? (rest.length === 1 && rest[0] === 'stops' ? thin(v) : v) : bandsOf(rest.reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], v)));
      const ks = keys.map((k) => ({ ...k, value: take(k.value) }));
      return { rest: inside ? rest : [], leaf: path.slice(path.lastIndexOf('.') + 1), keys: ks, from: lap ? ks[ks.length - 1]!.value : take(readSpecPath(base, path)) };
    });
    if (edits.every((e) => e.keys.every((k) => JSON.stringify(k.value) === JSON.stringify(e.from)))) continue; // colours only
    const motion = JSON.stringify([start, edits]);
    const same = known.get(motion);
    if (same) out.push({ path: tracks[0]!.path, ...same });
    if (same !== undefined) continue;
    known.set(motion, null);
    const put = (o: unknown, rest: string[], v: unknown): unknown => {
      if (rest.length === 0) return v;
      const [head, ...tail] = rest as [string, ...string[]];
      if (Array.isArray(o)) return o.map((x, i) => (i === Number(head) ? put(x, tail, v) : x));
      return { ...(o as object), [head]: put((o as Record<string, unknown> | undefined)?.[head], tail, v) };
    };
    const see = (t: number): Seen => {
      const g = edits.reduce<unknown>((o, e) => put(o, e.rest, evalTrack(e.keys, e.from, t, e.leaf)), start) as Bands | undefined;
      if (!g || !Array.isArray(g.stops)) return null;
      const ats = g.stops.map((st) => st.at).sort((a, b) => a - b);
      const inner = ats.slice(1, -1);
      const mid = ats.reduce((a, b) => a + b, 0) / ats.length;
      const at = PROBES.map(([u, v]) => gradientPosition(g as unknown as PathGradient, u, v));
      const gaps = ats.slice(1).map((a, i) => a - ats[i]!).filter((d) => d > MIN_BAND);
      return { inner: at.map((x) => inner.map((a) => x - a)), mean: at.map((x) => x - mid), band: Math.min(1, ...gaps) };
    };
    const glides = edits.flatMap((e) => e.keys.map((k): [number, number] => [k.t, k.t + (k.ease === 'step' ? 0 : k.dur ?? DEFAULT_KEY_DUR)]));
    const ends = [...new Set([...glides.flat().filter((t) => !lap || t < lap), ...(lap ? [lap] : [])])].sort((a, b) => a - b);
    const passes: number[][] = PROBES.map(() => []);
    const spans: Sweep['spans'] = [];
    for (let i = 0; i + 1 < ends.length; i++) {
      const from = ends[i]!;
      const to = ends[i + 1]! - 1e-3; // just short of the boundary: a jump there is a key's own change
      if (!glides.some(([a, b]) => a < to && b > from)) continue;
      const heading = new Float64Array(PROBES.length);
      const before = passes.reduce((n, ts) => n + ts.length, 0);
      const note = (t0: number, prev: Seen, t1: number, cur: Seen): void => {
        if (!prev || !cur || prev.inner[0]!.length !== cur.inner[0]!.length) return;
        for (let q = 0; q < PROBES.length; q++) {
          const p = prev.inner[q]!, c = cur.inner[q]!;
          for (let b = 0; b < p.length; b++) if (p[b]! > 0 !== c[b]! > 0) passes[q]!.push(Number.isFinite(p[b]! - c[b]!) ? t0 + ((t1 - t0) * p[b]!) / (p[b]! - c[b]!) : t0);
          const d = cur.mean[q]! - prev.mean[q]!;
          if (!(Math.abs(d) >= 1e-9)) continue; // still, or unpainted both times
          if (heading[q]! * d < 0) passes[q]!.push(t0);
          heading[q] = d;
        }
      };
      // Halved while a probe moves more than half the narrowest band, down to a frame: a centre
      // racing by carries bands past and back between two far samples. Slow glides stop at once.
      const walk = (t0: number, a: Seen, t1: number, b: Seen): void => {
        if (t1 - t0 <= FRAME) return note(t0, a, t1, b);
        const tm = (t0 + t1) / 2;
        const m = see(tm);
        const fine = !far(a, m) && !far(m, b);
        for (const [x, p, y, c] of [[t0, a, tm, m], [tm, m, t1, b]] as const) (fine ? note : walk)(x, p, y, c);
      };
      const steps = Math.max(2, Math.min(24, Math.ceil((to - from) / FRAME)));
      let prev = see(from);
      for (let j = 1; j <= steps; j++) {
        const cur = see(from + ((to - from) * j) / steps);
        walk(from + ((to - from) * (j - 1)) / steps, prev, from + ((to - from) * j) / steps, cur);
        prev = cur;
      }
      if (passes.reduce((n, ts) => n + ts.length, 0) > before) spans.push({ from, to });
    }
    if (spans.length === 0) continue;
    const offsets = overLaps([0], lap);
    const sweep = { passes: passes.map((ts) => overLaps(ts, lap)), spans: offsets.flatMap((o) => spans.map((s) => ({ from: s.from + o, to: s.to + o }))) };
    known.set(motion, sweep);
    out.push({ path: tracks[0]!.path, ...sweep });
  }
  return out;
}

/**
 * Leaves that change how a layer's ink looks without moving, resizing or
 * reshaping it, or changing how many seeded draws it takes: opacity, colour,
 * a gradient, a part's fill. `colors` is not one — its length is a draw.
 */
const PAINT_LEAF = /(^|\.)(opacity|alpha|color|fill)(\.\d+)?$|(^|\.)gradient(\.|$)|(^|\.)draw\.(start|end)$/;

/** Eases whose glide stays between its two ends (no overshoot): a keyed transform sweeps no further than its values. */
const MONOTONE_EASES: ReadonlySet<string | undefined> = new Set([undefined, 'step', 'linear', 'smooth', 'in', 'out', 'spring']);

/**
 * Widen `r` to hold every value the keys on `field` (`null`: whole-object
 * keys on the transform itself) glide through, from `base`. False when some
 * key cannot be bounded: an ease that may overshoot, a value that is not a
 * finite number, a field that is not a numeric transform field, or an
 * `origin` change (it moves the pivot).
 */
function widenTransform(r: TransformRange, base: LayerTransform | undefined, field: string | null, keys: TimelineKey[]): boolean {
  const take = (f: TransformField, v: unknown): boolean => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    r[f] = [Math.min(r[f][0], v), Math.max(r[f][1], v)];
    return true;
  };
  for (const k of keys) {
    if (!MONOTONE_EASES.has(k.ease)) return false;
    if (field !== null) {
      if (!(field in TRANSFORM_FIELDS) || !take(field as TransformField, k.value)) return false;
      continue;
    }
    const v = k.value;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const o = v as Record<string, unknown>;
    for (const name of Object.keys(o)) if (name !== 'origin' && !(name in TRANSFORM_FIELDS)) return false;
    if (o.origin !== base?.origin) return false;
    // A glide between two transforms fills a field either side omits with its identity (steer's alignTransform).
    for (const f of Object.keys(TRANSFORM_FIELDS) as TransformField[]) if (!take(f, o[f] ?? TRANSFORM_FIELDS[f])) return false;
  }
  return true;
}

/**
 * Which grid cells each luminance-bearing path can change, or null when some
 * key cannot be pinned to cells. A layer path reaches its layer's footprint; a
 * group path its members'; a background path every cell. A key that moves or
 * resizes a layer makes that layer's footprint the whole grid, and (unless it
 * is a paint `transform`, which takes no draws) every later layer's too: the
 * seeded stream is shared, so a count or a range there re-deals them.
 *
 * Keys on a layer's own `transform`, or its group's, are bounded instead
 * (X681): the footprint becomes everywhere the drawing can be carried while
 * each keyed field ranges over its base and keyed values — a tile turning
 * about its anchor stays in its own cells, an x glide reaches the cells it
 * sweeps. A key it cannot bound keeps the whole grid.
 *
 * Exported for tests only (not from the package index).
 */
export function pathCells(spec: SaverSpec): Map<string, number[] | null> | null {
  const layers = spec.layers ?? [];
  const volatile = new Set<number>();
  const members = (g: string): number[] => layers.flatMap((l, i) => (l.group === g ? [i] : []));
  const reach = new Map<string, number[] | 'all'>();
  // Per keyed transform: the range its fields sweep, or null once some key on it cannot be bounded.
  const layerRanges = new Map<number, TransformRange | null>();
  const groupRanges = new Map<string, TransformRange | null>();
  /** Widen the range for a keyed transform (seeded with its base values); false, and null from then on, when a key cannot be bounded. */
  const bound = <K>(ranges: Map<K, TransformRange | null>, id: K, base: LayerTransform | undefined, rest: string[], keys: TimelineKey[]): boolean => {
    if (rest.length > 2) return false;
    if (!ranges.has(id)) ranges.set(id, transformRangeOf(base));
    const r = ranges.get(id);
    if (!r || !widenTransform(r, base, rest[1] ?? null, keys)) {
      ranges.set(id, null);
      return false;
    }
    return true;
  };
  for (const [path, keys] of writtenOutTracks(spec)) {
    const [root, id, ...rest] = path.split('.');
    const leaf = rest.join('.');
    let to: number[] | 'all';
    if (root === 'layers' && /^\d+$/.test(id ?? '')) {
      const n = Number(id);
      to = [n];
      if (!PAINT_LEAF.test(leaf)) {
        if (rest[0] === 'transform') {
          if (!bound(layerRanges, n, layers[n]?.transform, rest, keys)) volatile.add(n);
        } else for (let i = n; i < layers.length; i++) volatile.add(i);
      }
    } else if (root === 'groups' && id !== undefined) {
      to = members(id);
      if (leaf !== 'opacity' && !(rest[0] === 'transform' && bound(groupRanges, id, spec.groups?.[id]?.transform, rest, keys))) for (const i of to) volatile.add(i);
    } else if (root === 'background') to = 'all';
    else return null; // a scene-wide field: no cell is safe from it
    if (LUMA_PATH.test(path)) reach.set(path, to);
  }
  if (reach.size === 0) return new Map();
  // A range that went unbounded after an earlier key bounded it: its layers reach every cell.
  for (const [n, r] of layerRanges) if (!r) volatile.add(n);
  for (const [g, r] of groupRanges) if (!r) for (const i of members(g)) volatile.add(i);
  const sweep = new Map<number, { layer?: TransformRange; group?: TransformRange }>();
  layers.forEach((l, i) => {
    const own = layerRanges.get(i) ?? undefined;
    const grp = l.group !== undefined && spec.groups?.[l.group] ? groupRanges.get(l.group) ?? undefined : undefined;
    if (own || grp) sweep.set(i, { layer: own, group: grp });
  });
  const footprints = layerCellFootprints(withoutTimeline(spec), { cols: COLS, rows: ROWS }, sweep);
  const out = new Map<string, number[] | null>();
  for (const [path, to] of reach) {
    if (to === 'all' || to.some((i) => volatile.has(i) || !footprints[i])) out.set(path, null);
    else out.set(path, [...new Set(to.flatMap((i) => footprints[i]!))]);
  }
  return out;
}

/**
 * Grid cells that could flash more than 3 times a second inside `[from, to]`:
 * a cell's luminance changes only at the boundaries of the paths that paint it
 * and runs one way between them (the premise the sampling already rests on;
 * `gradientSweeps` adds the changes inside a glide that moves a gradient),
 * so it needs {@link MIN_BOUNDARIES} of them within a second (2 ms of slack
 * for the ±1 ms samples). Paths with no cells reach every cell.
 */
function cellsThatCanFlash(tracks: readonly Track[], cellsOf: Map<string, number[] | null>, from: number, to: number): number {
  const perCell: Array<Array<Pick<Track, 'times' | 'jumps'>>> = Array.from({ length: COLS * ROWS }, () => []);
  for (const tr of tracks) {
    const ts = tr.times.filter((t) => t >= from && t <= to);
    if (ts.length === 0) continue;
    const part = { times: ts, jumps: tr.jumps };
    const cells = cellsOf.get(tr.path);
    if (cells === null || cells === undefined) for (const list of perCell) list.push(part);
    else for (const c of cells) perCell[c]!.push(part);
  }
  let n = 0;
  for (const parts of perCell) {
    if (parts.length === 0) continue;
    const { times: ts, weight } = weighted(parts);
    if (denseRun(ts, weight, WINDOW + 2) !== null) n++;
  }
  return n;
}

/**
 * The first run of times inside `span` whose weights reach
 * {@link MIN_BOUNDARIES}, as [first index, end index), or null.
 */
function denseRun(ts: number[], weight: (t: number) => number, span: number): [number, number] | null {
  let sum = 0;
  for (let i = 0, e = 0; i < ts.length; i++) {
    while (e < ts.length && ts[e]! - ts[i]! <= span) sum += weight(ts[e++]!);
    if (sum >= MIN_BOUNDARIES) return [i, e];
    sum -= weight(ts[i]!);
  }
  return null;
}

/**
 * Just before and just after every boundary (a step key changes at its exact
 * time), plus the middle of each gap (a glide's midpoint): enough to see each
 * reversal, never every frame.
 */
export function flashSampleTimes(boundaries: number[]): number[] {
  const ts = new Set<number>();
  boundaries.forEach((t, i) => {
    ts.add(t - 1);
    ts.add(t + 1);
    const next = boundaries[i + 1];
    if (next !== undefined && next - t > 4) ts.add((t + next) / 2);
  });
  return [...ts].sort((a, b) => a - b);
}

/** Every screen frame of the glides that carry bands past a point, between `from` and `to`. */
function sweepSampleTimes(sweeps: readonly Sweep[], from: number, to: number): number[] {
  const ts = new Set<number>();
  for (const s of sweeps.flatMap((x) => x.spans)) {
    for (let k = Math.ceil(Math.max(from, s.from) / FRAME); k * FRAME <= Math.min(to, s.to); k++) ts.add(k * FRAME);
  }
  return [...ts];
}

/** One chunk of frames the flash check resolves together, from the walk both {@link timelineFlashReport} and {@link flashSamplingForecast} take. */
interface SampleChunk {
  /** Scene times to resolve (2 to {@link MAX_SAMPLES} of them, or {@link MAX_SWEEP_SAMPLES} where a gradient sweeps). */
  times: number[];
  /** The dense window's start, within the lap. */
  at: number;
  /** Paint-key changes (and bands a moving gradient carries past one point) in the window's busiest second. */
  n: number;
  /** Past the {@link MAX_TOTAL_SAMPLES} budget: this chunk, and every one after it, would not be resolved. */
  over: boolean;
}

/**
 * The flash check's walk, without drawing: the dense windows (by changes,
 * densest first), each kept only where enough cells can flash for a quarter
 * of the frame to, cut into chunks of sample times that overlap by a full
 * {@link WINDOW}. The only place the sample budget is kept. Draws nothing:
 * the report resolves the frames of each chunk it is handed.
 */
function* flashSampleChunks(spec: SaverSpec): Generator<SampleChunk> {
  if (!spec.timeline) return;
  const { tracks, lap } = lumaTracks(spec);
  const sweeps = gradientSweeps(spec, lap);
  // What one point of the frame sees: the keys' own boundaries, plus the bands
  // moving gradients carry past it. One view, of the keys alone, without any.
  const views: Track[][] = sweeps.length === 0 ? [tracks] : PROBES.map((_, q) => [...tracks, ...sweeps.map((s) => ({ path: s.path, times: s.passes[q]!, jumps: [] }))]);

  // Dense windows (by changes, not distinct times), densest first, merged where they overlap.
  const found: Array<{ from: number; to: number; n: number }> = [];
  for (const view of views) {
    const { times, weight } = weighted(view);
    for (let i = 0, e = 0, sum = 0; i < times.length; i++) {
      while (e < times.length && times[e]! < times[i]! + WINDOW) sum += weight(times[e++]!);
      if (sum >= MIN_BOUNDARIES) {
        const [from, to] = [times[i]!, times[e - 1]!];
        // A sweep reaches the frame's other points a little before and after this one: take in the whole second around it.
        const pad = sweeps.length === 0 ? 0 : Math.max(0, WINDOW - (to - from)) / 2;
        found.push({ from: Math.max(Math.min(from, 0), from - pad), to: to + pad, n: sum });
      }
      sum -= weight(times[i]!);
    }
  }
  if (found.length === 0) return;
  found.sort((a, b) => a.from - b.from);
  const dense: Array<{ from: number; to: number; n: number }> = [];
  for (const w of found) {
    const last = dense[dense.length - 1];
    if (last && w.from <= last.to) {
      last.to = Math.max(last.to, w.to);
      last.n = Math.max(last.n, w.n);
    } else dense.push(w);
  }
  dense.sort((a, b) => b.n - a.n);

  let budget = MAX_TOTAL_SAMPLES;
  let over = false;
  const { times } = weighted(tracks);
  const cellsOf = pathCells(spec);
  for (const w of dense) {
    // Too few cells can flash here for a quarter of the frame to: nothing to resolve.
    if (cellsOf && !views.some((v) => cellsThatCanFlash(v, cellsOf, w.from, w.to) >= Math.ceil(AREA_THRESHOLD * COLS * ROWS))) continue;
    const at = lap ? w.from % lap : w.from;
    const inside = sweepSampleTimes(sweeps, w.from, w.to);
    const sampleTimes = [...new Set([...flashSampleTimes(times.filter((t) => t >= w.from && t <= w.to)), ...inside])].sort((a, b) => a - b);
    const size = inside.length > 0 ? MAX_SWEEP_SAMPLES : MAX_SAMPLES;
    // Consecutive chunks share a full WINDOW of time, not a fixed sample count,
    // so a burst straddling a chunk edge is analysed whole however dense the keys.
    for (let from = 0; from < sampleTimes.length - 1; ) {
      const chunk = sampleTimes.slice(from, from + size);
      if (chunk.length < 2) break;
      if (chunk.length > budget) over = true;
      if (!over) budget -= chunk.length;
      yield { times: chunk, at, n: w.n, over };
      if (from + size >= sampleTimes.length) break;
      const resume = chunk[chunk.length - 1]! - WINDOW;
      let next = from + 1;
      while (sampleTimes[next]! < resume) next++;
      from = next;
    }
  }
}

const PASS: Readonly<TimelineFlashReport> = { fails: false, flashesPerSecond: 0, flashingArea: 0, at: null };

/** The fail-closed report for a walk that ran past the budget at `c`, after `worst` was checked. */
const failClosed = (worst: TimelineFlashReport, c: SampleChunk): TimelineFlashReport =>
  ({ ...worst, fails: true, at: c.at, incomplete: true, boundariesPerSecond: c.n });

export function timelineFlashReport(spec: SaverSpec): TimelineFlashReport {
  let worst: TimelineFlashReport = { ...PASS };
  for (const c of flashSampleChunks(spec)) {
    if (c.over) return failClosed(worst, c);
    // WCAG flashes are measured in true linear relative luminance per colour channel
    // (avoiding the convex srgbToLinear(Y') underestimate on saturated red/magenta).
    const samples = c.times.map((t) => ({ t, lum: luminanceGrid(spec, { t, cols: COLS, rows: ROWS }, 200, true).cells }));
    const r = analyzeFlashes(samples);
    if (r.general.worstTileFlashesPerSecond > worst.flashesPerSecond || (!worst.fails && r.general.fails)) {
      worst = {
        fails: r.general.fails,
        flashesPerSecond: r.general.worstTileFlashesPerSecond,
        flashingArea: r.general.flashingAreaFraction,
        at: c.at,
      };
    }
    if (worst.fails) return worst;
  }
  return worst;
}

export interface FlashSamplingForecast {
  /**
   * The check would run out of frames to resolve. {@link timelineFlashReport}
   * is then certain to fail: with `incomplete` at this `at` and
   * `boundariesPerSecond`, unless it finds a flash in the frames it does
   * resolve first. False means it is never `incomplete`, and its verdict
   * turns on the pixels.
   */
  exhausted: boolean;
  /** With `exhausted`: start (scene ms, within the lap) of the window the budget runs out in; otherwise null. */
  at: number | null;
  /** With `exhausted`: paint-key changes in that window's busiest second. */
  boundariesPerSecond?: number;
  /** Frames the check resolves if it finds no flash: at most `budget`. */
  samples: number;
  /** Frames the whole walk would take with no budget (more than `budget` exactly when `exhausted`). */
  needed: number;
  /** The check's frame budget ({@link MAX_TOTAL_SAMPLES}). */
  budget: number;
  /**
   * The report {@link timelineFlashReport} returns if it finds no flash: the
   * pass, or the fail-closed `incomplete` one (its `flashesPerSecond` and
   * `flashingArea` are 0 here; the real report carries whatever it checked).
   */
  report: TimelineFlashReport;
}

/**
 * {@link timelineFlashReport}'s sampling plan, with no frame resolved: the
 * same dense windows, per-cell pre-check and budgeted walk, so whether the
 * check will run out of budget is known for the cost of the arithmetic. A
 * caller that cannot afford the full check (it resolves up to
 * {@link MAX_TOTAL_SAMPLES} luminance grids) can refuse `exhausted` scenes
 * outright: publishing refuses them too.
 */
export function flashSamplingForecast(spec: SaverSpec): FlashSamplingForecast {
  let samples = 0;
  let needed = 0;
  let first: SampleChunk | undefined;
  for (const c of flashSampleChunks(spec)) {
    needed += c.times.length;
    if (!c.over) samples += c.times.length;
    else first ??= c;
  }
  const base = { samples, needed, budget: MAX_TOTAL_SAMPLES };
  if (!first) return { exhausted: false, at: null, ...base, report: { ...PASS } };
  return { exhausted: true, at: first.at, boundariesPerSecond: first.n, ...base, report: failClosed({ ...PASS }, first) };
}
