/**
 * `timeline` — authored keyframes on a scene's own clock.
 *
 * Everything here is a pure function of `(spec, t)`: resolving a scene at a
 * time never depends on what was rendered before, so a timeline scene is as
 * seekable and frame-addressable as any other (ghosting warm-up replays call
 * `resolveTimelineAt` at each replay frame's own time). A spec without a
 * `timeline` is returned untouched, which is what keeps every existing scene
 * byte-identical.
 *
 * Semantics:
 * - Keys address the same dot-paths as live steering; a path must already
 *   exist on the spec (a key cannot create a field).
 * - A key glides from wherever its path is at `t` to `value` over `dur` ms
 *   (default 1000, the live-steering default; 0 is a cut), eased `smooth`
 *   unless it names another `GlideEase`. Overlapping glides are fine: the later one
 *   starts from the earlier one's in-flight value.
 * - Without `loop`, a path holds the base spec's value before its first key.
 * - With `loop`, time wraps every `duration` ms and a path's value before its
 *   first key is its LAST key's value — the lap is one closed cycle, and lap 1
 *   looks exactly like lap 7 (the value depends only on `t mod duration`).
 */
import type { SaverSpec, Timeline, TimelineKey } from './types';
import { applyDeltasShared, applyDeltasToSpec, canonicalSpecPath, easeGlide, lerpValue, readSpecPath } from './steer';

/** Default glide length for a key without `dur` — the same as a live steer's. */
export const DEFAULT_KEY_DUR = 1000;

type Tracks = Map<string, TimelineKey[]>;
const tracksCache = new WeakMap<Timeline, { spec: SaverSpec; tracks: Tracks }>();

/** The spec without its `timeline` (a shallow copy — the layers are shared, never mutated). */
export function withoutTimeline(spec: SaverSpec): SaverSpec {
  if (!spec.timeline) return spec;
  const rest: Partial<SaverSpec> = { ...spec };
  delete rest.timeline;
  return rest as SaverSpec;
}

/**
 * The spec's keys grouped by the field they animate (index-form path), each
 * group sorted by time (stable, so equal times keep authored order and the
 * later one wins). Keys whose path does not resolve are dropped — the
 * validator rejects them, and the runtime stays lenient like steering.
 */
export function timelineTracks(spec: SaverSpec): Tracks {
  const tl = spec.timeline;
  if (!tl) return new Map();
  const hit = tracksCache.get(tl);
  if (hit && hit.spec === spec) return hit.tracks;
  const base = withoutTimeline(spec);
  const tracks: Tracks = new Map();
  for (const k of tl.keys ?? []) {
    const cp = canonicalSpecPath(base, k.path);
    if (!cp) continue;
    const list = tracks.get(cp) ?? [];
    list.push(k);
    tracks.set(cp, list);
  }
  for (const list of tracks.values()) list.sort((a, b) => a.t - b.t);
  tracksCache.set(tl, { spec, tracks });
  return tracks;
}

type WrittenOut = Array<[path: string, keys: TimelineKey[]]>;
const writtenOutCache = new WeakMap<Timeline, { spec: SaverSpec; tracks: WrittenOut }>();
/** Whether two JSON values are the same, whatever order their fields are written in. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => sameValue(x[k], y[k]));
}
/** A group or layer without its `opacity`; null for anything that is not an object. */
const restOf = (v: unknown): object | null => (v && typeof v === 'object' ? { ...v, opacity: undefined } : null);

/**
 * {@link timelineTracks} with a key on a whole scene-level container written
 * out as keys on what is inside it: `groups` as one track per `groups.<id>`,
 * `layers` as one per `layers.<n>`. For the checks that ask what a key changes
 * on screen: such a key names every group (or layer) at once, but changes
 * only those whose value differs, at the times they differ. A list, not a map:
 * a group can be keyed both ways.
 *
 * A child's key that restates the value already in force, with nothing still
 * gliding there, changes nothing and is left out. A child that changes in
 * `opacity` alone is written as a track on that field.
 */
export function writtenOutTracks(spec: SaverSpec): WrittenOut {
  const tl = spec.timeline;
  if (!tl) return [];
  const hit = writtenOutCache.get(tl);
  if (hit && hit.spec === spec) return hit.tracks;
  const lap = tl.loop ? tl.duration ?? 0 : 0;
  const tracks = [...timelineTracks(spec)].flatMap(([path, keys]): WrittenOut => {
    if (path !== 'groups' && path !== 'layers') return [[path, keys]];
    const child = (whole: unknown, id: string): unknown => (whole as Record<string, unknown> | null | undefined)?.[id];
    const values = [readSpecPath(spec, path), ...keys.map((k) => k.value)];
    const ids = new Set(values.flatMap((v) => (v && typeof v === 'object' ? Object.keys(v) : [])));
    const last = keys[keys.length - 1]!;
    return [...ids].flatMap((id): WrittenOut => {
      let value = child(lap ? last.value : values[0], id);
      if (keys.every((k) => sameValue(child(k.value, id), value))) return [];
      // When the glide in force lands; a lap that cuts its last glide short jumps at the wrap.
      let lands = lap && last.t + (last.dur ?? DEFAULT_KEY_DUR) > lap ? Infinity : -Infinity;
      const own: TimelineKey[] = [];
      for (const k of keys) {
        const next = child(k.value, id);
        if (lands <= k.t && sameValue(next, value)) continue;
        own.push({ ...k, path: `${path}.${id}`, value: next });
        value = next;
        lands = k.t + (k.dur ?? DEFAULT_KEY_DUR);
      }
      // Only `opacity` ever differs: name that field, so a check that asks where it shows keeps to the layer's own place.
      const rest = restOf(child(values[0], id));
      if (rest !== null && own.every((k) => sameValue(restOf(k.value), rest))) {
        return [[`${path}.${id}.opacity`, own.map((k) => ({ ...k, path: `${path}.${id}.opacity`, value: (k.value as { opacity?: unknown }).opacity ?? 1 }))]];
      }
      return [[`${path}.${id}`, own]];
    });
  });
  writtenOutCache.set(tl, { spec, tracks });
  return tracks;
}

/** Scene time folded into the timeline's own clock: `t mod duration` under `loop`, else `t`. */
export function timelineLocalTime(tl: Timeline, t: number): number {
  const d = tl.duration ?? 0;
  if (tl.loop && d > 0) return ((t % d) + d) % d;
  return t;
}

function ease(k: TimelineKey, x: number): number {
  return easeGlide(k.ease, x);
}

/** One path's value at timeline-local time `tt`, starting from `start`. */
export function evalTrack(keys: TimelineKey[], start: unknown, tt: number, leaf?: string): unknown {
  let from = start;
  let key: TimelineKey | null = null;
  const at = (tau: number): unknown => {
    if (!key) return from;
    const dur = key.dur ?? DEFAULT_KEY_DUR;
    if (dur <= 0 || tau >= key.t + dur) return key.value;
    return lerpValue(from, key.value, ease(key, (tau - key.t) / dur), false, leaf);
  };
  for (const k of keys) {
    if (k.t > tt) break;
    from = at(k.t);
    key = k;
  }
  return at(tt);
}

/**
 * The scene at time `t` with every key applied — and without its `timeline`,
 * so the result can be rendered, perceived, lerped or steered like any plain
 * spec. A spec without a timeline comes back as the same object.
 * `shared` (read-only callers): untouched subtrees alias `spec` — never mutate the result.
 */
export function resolveTimelineAt(spec: SaverSpec, t: number, shared = false): SaverSpec {
  const tl = spec.timeline;
  if (!tl) return spec;
  const base = withoutTimeline(spec);
  const tracks = timelineTracks(spec);
  if (tracks.size === 0) return base;
  const tt = timelineLocalTime(tl, t);
  const deltas: Array<{ t: number; path: string; value: unknown }> = [];
  for (const [path, keys] of tracks) {
    const start = tl.loop ? keys[keys.length - 1]!.value : readSpecPath(base, path);
    deltas.push({ t: 0, path, value: evalTrack(keys, start, tt, path.slice(path.lastIndexOf('.') + 1)) });
  }
  return shared ? applyDeltasShared(base, deltas) : applyDeltasToSpec(base, deltas);
}

/**
 * When the timeline next takes a path back: the scene time of that path's
 * next key after `t`, and that key's glide length — or null when no key will
 * ever touch it again (no key on the path, or a non-looping timeline past its
 * last key). A live steer on the path holds until `at`, then glides back to
 * the timeline over `dur`.
 */
export function nextKeyAfter(spec: SaverSpec, path: string, t: number): { at: number; dur: number } | null {
  const tl = spec.timeline;
  if (!tl) return null;
  const cp = canonicalSpecPath(withoutTimeline(spec), path);
  const keys = cp ? timelineTracks(spec).get(cp) : undefined;
  if (!keys || keys.length === 0) return null;
  const tt = timelineLocalTime(tl, t);
  const next = keys.find((k) => k.t > tt);
  if (next) return { at: t + (next.t - tt), dur: next.dur ?? DEFAULT_KEY_DUR };
  if (tl.loop && (tl.duration ?? 0) > 0) {
    const first = keys[0]!;
    return { at: t + (tl.duration! - tt) + first.t, dur: first.dur ?? DEFAULT_KEY_DUR };
  }
  return null;
}

/**
 * Scene times (timeline-local; within one lap under `loop`) where the keys'
 * combined state is worth checking: time 0, and every key's start, end and
 * glide quarter-points. Two keys can each be valid alone and invalid together
 * (a `clock.rate` and a `pulse.period` the flash floor bounds as a ratio), so
 * validation samples the composed scene here. `dense: false` keeps only the
 * starts and ends, for the per-steer check a live viewer runs. Capped (evenly
 * subsampled) so a 256-key timeline stays cheap to check.
 */
export function timelineSampleTimes(spec: SaverSpec, dense = true, cap = 120, only?: (path: string) => boolean): number[] {
  const tl = spec.timeline;
  if (!tl) return [];
  const d = tl.duration ?? 0;
  const fold = (t: number): number => (tl.loop && d > 0 ? ((t % d) + d) % d : t);
  // Every key's start and end is always checked (≤ 2 × 256): a settled state
  // must never be thinned away — the last key's end is the state a scene
  // stays in. Only the in-glide quarter-points share a budget (`cap`).
  // `only` limits the keys to those on matching (index-form) paths.
  const bounds = new Set<number>([0]);
  const extras = new Set<number>();
  const keys: TimelineKey[] = [];
  for (const [path, list] of timelineTracks(spec)) if (!only || only(path)) keys.push(...list);
  for (const k of keys) {
    if (!Number.isFinite(k.t)) continue;
    const dur = k.dur ?? DEFAULT_KEY_DUR;
    bounds.add(fold(k.t));
    bounds.add(fold(k.t + dur));
    if (dense) for (const f of [0.25, 0.5, 0.75]) extras.add(fold(k.t + dur * f));
  }
  let extra = [...extras].filter((t) => !bounds.has(t)).sort((a, b) => a - b);
  if (extra.length > cap) {
    const step = extra.length / cap;
    extra = Array.from({ length: cap }, (_, i) => extra[Math.floor(i * step)]!);
  }
  return [...new Set([...bounds, ...extra])].filter(Number.isFinite).sort((a, b) => a - b);
}

/** The absolute scene times at or after `now` where `timelineSampleTimes` fall — the next lap's occurrences under `loop`. */
export function timelineSampleTimesAfter(spec: SaverSpec, now: number, dense = false, only?: (path: string) => boolean): number[] {
  const tl = spec.timeline;
  if (!tl) return [];
  const local = timelineSampleTimes(spec, dense, 120, only);
  const d = tl.duration ?? 0;
  if (tl.loop && d > 0) {
    const phase = ((now % d) + d) % d;
    return local.map((s) => now + (((s - phase) % d) + d) % d).sort((a, b) => a - b);
  }
  return local.filter((s) => s > now);
}
