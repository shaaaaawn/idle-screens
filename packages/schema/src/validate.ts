import { MAX_FLOW_WIDTH } from './simulate';
import { LIMITS, SCHEMA_VERSION, type IdleSequence, type SaverSpec, type SpecError, type SpecWarning, type SpriteSpec, type TimelineKey, type ValidationResult } from './types';
import { applyDeltasShared, canonicalSpecPath, describeStructuralDifferences, morphNothingMorphable, readSpecPath, steerablePaths, structuralSignature, suggestSpecPath } from './steer';
import { canWrapMorph, morphChainRoot } from './sequence';
import { DEFAULT_KEY_DUR, evalTrack, resolveTimelineAt, timelineSampleTimes, timelineTracks, withoutTimeline } from './timeline';
import { FONT_PX_RE, MAX_PATH_POINTS, MAX_SCENE_PATH_POINTS, PATH_TOKENS, flattenPath, isPointsPath, pointsPathD, polygonColorUse, type PathFillRule } from './shapes';
import { scalarWanted } from './validate-hints';
import { nearest } from './nearest';

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** An array of finite [x, y] pairs (shape is checked elsewhere; this only guards a path built from it). */
const validPointPairs = (v: unknown): boolean => Array.isArray(v) && v.length >= 2 && v.every((p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]));
const isRange = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]) && v[0] <= v[1];

// Known properties at each level — used to detect unknown/misplaced fields
const KNOWN_TOP = new Set(['schemaVersion', 'id', 'label', 'seed', 'motionIntensity', 'density', 'units', 'referenceViewport', 'background', 'layers', 'ghosting', 'finish', 'timeline', 'groups']);
const KNOWN_FINISH = new Set(['grain', 'dither', 'animate']);
const KNOWN_LAYER = new Set([
  'count', 'sprite', 'motion', 'size', 'wrap', 'flip', 'alpha', 'blend',
  'region', 'pulse', 'spin', 'grow', 'key', 'position', 'trail', 'links',
  'layout', 'life', 'emit', 'clock', 'rotate', 'rock', 'opacity', 'transform', 'group', 'info',
]);
const KNOWN_TRANSFORM = new Set(['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotate', 'origin']);
const KNOWN_GROUP = new Set(['transform', 'opacity']);
const GROUP_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const KNOWN_POSITION = new Set(['x', 'y', 'dx', 'dy']);
const KNOWN_TIMELINE = new Set(['loop', 'duration', 'keys']);
const KNOWN_TIMELINE_KEY = new Set(['t', 'path', 'value', 'ease', 'dur']);
const GLIDE_EASES = new Set(['step', 'linear', 'smooth', 'in', 'out', 'spring']);
const KNOWN_CIRCLE = new Set(['kind', 'radius', 'color', 'soft', 'colors', 'colorWeights']);
const KNOWN_RING = new Set(['kind', 'radius', 'color', 'width', 'colors', 'colorWeights']);
const KNOWN_STREAK = new Set(['kind', 'length', 'color', 'width', 'colors', 'colorWeights']);
const KNOWN_RECT = new Set(['kind', 'width', 'aspect', 'color', 'feather', 'colors', 'colorWeights']);
const KNOWN_BAR = new Set(['kind', 'values', 'length', 'thickness', 'color', 'max', 'direction', 'colors', 'colorWeights']);
const KNOWN_PATH_PART = new Set(['path', 'color', 'fillRule', 'fill', 'gradient', 'stroke', 'opacity']);
const KNOWN_POLYGON = new Set(['kind', 'radius', 'color', 'sides', 'points', 'path', 'fillRule', 'fill', 'gradient', 'stroke', 'parts', 'span', 'origin', 'soft', 'colors', 'colorWeights']);
const KNOWN_STROKE = new Set(['kind', 'length', 'points', 'color', 'width', 'curve', 'taper', 'orient', 'draw', 'colors', 'colorWeights']);
const KNOWN_EMOJI = new Set(['kind', 'glyphs', 'cycle']);
const KNOWN_TEXT = new Set(['kind', 'strings', 'color', 'font', 'align', 'baseline', 'maxWidth', 'cycle', 'role']);
const KNOWN_TEXT_BLOCK = new Set(['kind', 'text', 'maxWidth', 'fontSize', 'lineHeight', 'align', 'color', 'reveal', 'anchor', 'font', 'opacity', 'role', 'number']);
const KNOWN_TEXT_NUMBER = new Set(['value', 'decimals', 'prefix', 'suffix', 'grouping', 'minDigits']);
const TEXT_ROLES = new Set(['read', 'atmosphere']);
const TEXT_BLOCK_ANCHORS = new Set(['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right']);
/**
 * A CSS length inside a textBlock `font` — size belongs to `fontSize`. No
 * trailing boundary check: a `\b`-based (or lookahead-based) version misses
 * "50% monospace" (`%` isn't a word character, so there is no boundary after
 * it when the next char is whitespace) and "14pxmonospace" (glued straight
 * onto the family name, so the word boundary between two word characters
 * passes it through). The leading `\d` immediately before the unit is enough
 * to identify an embedded size regardless of what follows it.
 */
const FONT_SIZE_RE = /\d(?:px|pt|pc|em|rem|ex|ch|vw|vh|vmin|vmax|%)/i;
const KNOWN_REVEAL = new Set(['progress', 'mode', 'speed', 'caret', 'fade', 'rise']);
/**
 * What an author who knows another motion tool (CSS/GSAP/After Effects/
 * Remotion) usually means by a field the format does not have, per where it
 * was written. Appended to the unknown-property warning so the warning says
 * what to write instead; the warning's code and path are unchanged.
 */
const FOREIGN_FIELD_HINTS: Record<'top' | 'layer' | 'key' | 'motion', Record<string, string>> = {
  top: {
    duration: "a scene has no length — loop authored change with `timeline: { loop: true, duration }`, or give a sequence segment a `duration`",
    loop: "use `timeline: { loop: true, duration, keys }`",
    fps: 'a scene is a pure function of time — there is no frame rate to set',
    frameRate: 'a scene is a pure function of time — there is no frame rate to set',
    bpm: 'there is no tempo unit — write times in ms (one beat = 60000 / bpm)',
    tempo: 'there is no tempo unit — write times in ms (one beat = 60000 / bpm)',
    camera: 'use a `groups.<name>.transform` (a camera over its member layers) or a layer `transform`',
    keyframes: 'use `timeline: { keys: [{ t, path, value, dur, ease }] }`',
    palette: 'colours live on sprites (`color`, or `colors` for a seeded per-entity pick)',
  },
  layer: {
    delay: 'use `life.enter` (ms before the layer fades in)',
    stagger: 'use `life.stagger` (ms between successive entities\' entrances)',
    duration: 'use `life.exit` to end a layer (ms), or a sequence segment\'s `duration`',
    ease: "eases live on timeline keys and steers (`ease: 'out'`), or on drift/rise/wander motion (`motion.ease`)",
    easing: "eases live on timeline keys and steers (`ease: 'out'`), or on drift/rise/wander motion (`motion.ease`)",
    rotation: 'use `rotate` (static degrees), `spin` (degrees/sec) or `rock` (a swing back and forth)',
    wobble: 'use `rock` (a swing back and forth) or the motion\'s `bob` / `sway`',
    sway: 'use `rock` (a swing back and forth), or `sway` on a rise motion',
    scale: 'use `transform.scale` (paint, glides) or `grow` (breathing)',
    fade: 'use `life.fade` (ms) or the layer\'s paint `opacity`',
    blur: 'there is no blur — soften with `soft: true` (circle/polygon), `rect.feather`, `trail` or `ghosting`',
    glow: "glow is `blend: 'lighter'` over soft circles",
    keyframes: 'use the scene\'s `timeline` (keys on this layer\'s paths)',
    animation: 'use the scene\'s `timeline` (keys on this layer\'s paths)',
  },
  key: {
    duration: 'use `dur` (the glide length, ms)',
    delay: 'use `t` (when the glide starts, ms)',
    time: 'use `t` (when the glide starts, ms)',
    at: 'use `t` (when the glide starts, ms)',
    start: 'use `t` (when the glide starts, ms)',
    easing: "use `ease` ('smooth' | 'linear' | 'step' | 'in' | 'out' | 'spring')",
    to: 'use `value`',
    target: 'use `value`',
    from: 'a key glides from wherever its path is — set the starting value on the base spec',
  },
  motion: {
    delay: 'use the layer\'s `life.enter`',
    easing: "use `ease: { type: 'settle' | 'buoyant', tau }` on drift / rise / wander",
    duration: 'only `path` motion has a `duration` (ms per lap)',
  },
};

/**
 * The unknown-property message, with a hint when the field is another tool's
 * vocabulary — else `fallback` (a `fieldHint`, appended as it is).
 */
function unknownMessage(where: keyof typeof FOREIGN_FIELD_HINTS, k: string, plain: string, fallback = ''): string {
  const hint = Object.prototype.hasOwnProperty.call(FOREIGN_FIELD_HINTS[where], k) ? FOREIGN_FIELD_HINTS[where][k] : undefined;
  return hint ? `${plain} — ${hint}` : plain + fallback;
}

/** A field → the types that own it, from a type → fields table (the `type`/`kind` discriminant itself excluded). */
type Owners = { readonly noun: string; readonly of: ReadonlyMap<string, readonly string[]> };
function ownersOf(noun: string, table: Record<string, Iterable<string>>): Owners {
  const of = new Map<string, string[]>();
  for (const [owner, fields] of Object.entries(table)) {
    for (const f of fields) {
      if (f === 'type' || f === 'kind') continue;
      const list = of.get(f);
      if (list) list.push(owner);
      else of.set(f, [owner]);
    }
  }
  return { noun, of };
}

/** Most owners one hint names; `color` alone has nine sprite kinds. */
const MAX_OWNERS_NAMED = 4;

/**
 * What to append to an unknown field's message when no curated hint applies
 * (#122): where the exact name does belong when a sibling type owns it
 * (` — 'sway' belongs to motion type 'rise'`), else the one known name it is
 * nearest (` — did you mean 'speed'?`), else nothing. A suggestion is only
 * made when one candidate is clearly closest — see `nearest`.
 */
function fieldHint(k: string, known: Iterable<string>, owners?: Owners): string {
  const own = owners?.of.get(k);
  if (owners && own && own.length > 0) {
    const shown = own.slice(0, MAX_OWNERS_NAMED).map((o) => `'${o}'`).join(', ');
    const more = own.length > MAX_OWNERS_NAMED ? ` and ${own.length - MAX_OWNERS_NAMED} more` : '';
    return ` — '${k}' belongs to ${owners.noun}${own.length > 1 ? 's' : ''} ${shown}${more}`;
  }
  const near = nearest(k, known);
  return near ? ` — did you mean '${near}'?` : '';
}

/**
 * `must be 'a' | 'b' | 'c'` — quoted or bare options, each optionally glossed
 * in parentheses, optionally ending `when set`. Two options at least; prose
 * like `must be an object { type: 'settle' | … }` does not match. Every
 * piece is delimited (quotes, parentheses, ` | `), so matching is linear.
 */
const ENUM_MESSAGE = /^must be ((?:'[^']+'|[A-Za-z][\w-]*)(?: \([^)]*\))?(?: \| (?:'[^']+'|[A-Za-z][\w-]*)(?: \([^)]*\))?)+)(?: when set)?$/;

/** The prose form of the same check: `must be 'cut', 'morph', 'fade' or 'wipe'`. */
const ENUM_PROSE_MESSAGE = /^must be ('[^']+'(?:, '[^']+')* or '[^']+')$/;

/**
 * ` — did you mean 'lighter'?` for a string the enum message at `path`
 * refused (#122), read from the message itself like `shapeHint`, so every
 * enum check inherits it. Empty when the value is not a string or no option
 * is clearly closest.
 */
function enumHint(root: unknown, path: string, message: string): string {
  const m = ENUM_MESSAGE.exec(message);
  const prose = m ? null : ENUM_PROSE_MESSAGE.exec(message);
  if (!m && !prose) return '';
  const v = valueAtPath(root, path);
  if (!isStr(v)) return '';
  const options = m
    ? m[1]!.split(' | ').map((o) => {
        // indexOf, not /\ \(.*$/ — that rescans to the end from every ' (' (CodeQL polynomial ReDoS).
        const gloss = o.indexOf(' (');
        const bare = gloss < 0 ? o : o.slice(0, gloss);
        return bare.length > 1 && bare.startsWith("'") && bare.endsWith("'") ? bare.slice(1, -1) : bare;
      })
    : [...prose![1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!);
  const near = nearest(v, options);
  return near ? ` — did you mean '${near}'?` : '';
}
const KNOWN_REVEAL_CARET = new Set(['blink', 'color']);
/**
 * Every motion type's fields besides `type` — the validator's allowlist, and
 * the source FORMAT.md's motion table is checked against (F74), so the table
 * cannot drift from what the validator accepts.
 */
export const MOTION_FIELDS = {
  drift: ['speed', 'angle', 'bidirectional', 'bob', 'ease'],
  rise: ['speed', 'sway', 'ease'],
  bounce: ['speed'],
  static: [],
  orbit: ['speed', 'radius', 'center'],
  wander: ['speed', 'angle', 'meander', 'coherence', 'ease'],
  warp: ['speed', 'center'],
  path: ['points', 'duration', 'curve', 'closed', 'scatter', 'phase', 'loop'],
} as const satisfies Record<string, readonly string[]>;
/**
 * The idle-sequence envelope's fields, a segment's, and each transition
 * type's besides `type` — validateSequence's allowlist for `unknown-property`
 * warnings, pinned to saver-spec.schema.json (json-schema.test.ts) as
 * MOTION_FIELDS is. Unknown keys warn and never error, so a stored sequence
 * with a stray field keeps loading.
 */
export const SEQUENCE_FIELDS = {
  envelope: ['format', 'schemaVersion', 'id', 'label', 'seed', 'loop', 'sync', 'wrapMorph', 'bed', 'finish', 'segments'],
  segment: ['key', 'scene', 'duration', 'advance', 'transition'],
  transition: {
    cut: [],
    morph: ['dur', 'text'],
    fade: ['dur'],
    wipe: ['dur', 'shape', 'origin', 'angle', 'feather'],
  },
} as const satisfies { envelope: readonly string[]; segment: readonly string[]; transition: Record<string, readonly string[]> };
const KNOWN_SEQUENCE = new Set<string>(SEQUENCE_FIELDS.envelope);
const KNOWN_SEGMENT = new Set<string>(SEQUENCE_FIELDS.segment);
const KNOWN_TRANSITION: Record<string, Set<string>> = Object.fromEntries(
  Object.entries(SEQUENCE_FIELDS.transition).map(([t, f]) => [t, new Set<string>(['type', ...f])]),
);
const motionKnown = (t: keyof typeof MOTION_FIELDS): Set<string> => new Set(['type', ...MOTION_FIELDS[t]]);
const KNOWN_DRIFT = motionKnown('drift');
const KNOWN_RISE = motionKnown('rise');
const KNOWN_BOUNCE = motionKnown('bounce');
const KNOWN_STATIC = motionKnown('static');
const KNOWN_ORBIT = motionKnown('orbit');
const KNOWN_WANDER = motionKnown('wander');
const KNOWN_WARP = motionKnown('warp');
const KNOWN_PATH = motionKnown('path');
const KNOWN_BG_SOLID = new Set(['type', 'color']);
const KNOWN_BG_GRADIENT = new Set(['type', 'stops', 'band', 'drift']);
const KNOWN_BG_FIELD = new Set(['type', 'scale', 'octaves', 'warp', 'quantize', 'bands', 'drift', 'seed']);
const KNOWN_FIELD_DRIFT = new Set(['period', 'amount']);
const KNOWN_BG_STOP = new Set(['at', 'color']);
const KNOWN_BAND = new Set(['color', 'height']);
const KNOWN_BG_DRIFT = new Set(['period', 'amount']);
/** Nested paint objects (X761): unknown keys here passed silently while `stroke.draw.zzz` warned. */
const KNOWN_PATH_STROKE = new Set(['color', 'width', 'opacity', 'join', 'cap', 'draw']);
const KNOWN_PATH_GRADIENT = {
  linear: new Set(['type', 'from', 'to', 'stops', 'units']),
  radial: new Set(['type', 'center', 'radius', 'focus', 'stops', 'units']),
} as const;
const KNOWN_PATH_STOP = new Set(['at', 'color', 'opacity']);

// Layer-level properties that models commonly misplace inside sprite
const LAYER_PROPS_ON_SPRITE = new Set(['blend', 'trail', 'alpha', 'pulse', 'spin', 'grow', 'region', 'links', 'flip', 'wrap', 'key', 'emit', 'clock', 'life', 'layout', 'rotate', 'rock']);

/** Each sprite kind's allowlist, in the order the kind error lists them — for naming the kind a stray field belongs to. */
const SPRITE_KIND_FIELDS: Record<string, Set<string>> = {
  emoji: KNOWN_EMOJI, text: KNOWN_TEXT, circle: KNOWN_CIRCLE, ring: KNOWN_RING, streak: KNOWN_STREAK, rect: KNOWN_RECT,
  bar: KNOWN_BAR, polygon: KNOWN_POLYGON, stroke: KNOWN_STROKE, textBlock: KNOWN_TEXT_BLOCK,
};
const SPRITE_OWNERS = ownersOf('sprite kind', SPRITE_KIND_FIELDS);
const MOTION_OWNERS = ownersOf('motion type', MOTION_FIELDS);
const BACKGROUND_OWNERS = ownersOf('background type', { solid: KNOWN_BG_SOLID, gradient: KNOWN_BG_GRADIENT, field: KNOWN_BG_FIELD });
const GRADIENT_OWNERS = ownersOf('gradient type', KNOWN_PATH_GRADIENT);
const TRANSITION_OWNERS = ownersOf('transition type', SEQUENCE_FIELDS.transition);
/**
 * A sprite or motion field written on the layer itself (`color`, `speed`):
 * which of the two it belongs inside. A layer's own fields never reach this.
 */
const LAYER_CHILD_OWNERS: Owners = (() => {
  const of = new Map<string, string[]>();
  const add = (f: string, owner: string): void => {
    if (KNOWN_LAYER.has(f)) return;
    const list = of.get(f) ?? [];
    if (!list.includes(owner)) list.push(owner);
    of.set(f, list);
  };
  for (const fields of Object.values(SPRITE_KIND_FIELDS)) for (const f of fields) add(f, 'sprite');
  add('type', 'motion');
  for (const fields of Object.values(MOTION_FIELDS)) for (const f of fields) add(f, 'motion');
  return { noun: 'layer child', of };
})();

/** ` — 'speed' belongs inside \`motion\`` for a sprite/motion field on the layer, else `fieldHint` over the layer's fields. */
function layerFieldHint(k: string): string {
  const own = LAYER_CHILD_OWNERS.of.get(k);
  if (own && own.length > 0) return ` — '${k}' belongs inside ${own.map((o) => `\`${o}\``).join(' or ')}`;
  return fieldHint(k, KNOWN_LAYER);
}

function unknownKeys(obj: Record<string, unknown>, known: Set<string>): string[] {
  return Object.keys(obj).filter((k) => !known.has(k));
}

/**
 * The unit a spec's dimensional values are written in, for error messages.
 * Mirrors the compiler: anything but an explicit `units: 'px'` is viewport
 * units (fractions of min(width, height)), so a message must not say "px"
 * to an author who never opted into px.
 */
function dimUnit(spec: unknown): string {
  return isObj(spec) && spec.units === 'px' ? 'px' : 'fractions of min(width, height)';
}

/**
 * Bound and unit for a layer offset (`transform.x`/`y`, `position.dx`/`dy`):
 * ±2 in min(w, h) units, or px under `units: 'px'` — where the renderer reads
 * the same numbers as pixels.
 */
function offsetBound(spec: unknown): [number, string] {
  return isObj(spec) && spec.units === 'px'
    ? [LIMITS.maxLayerTransformOffsetPx, 'px']
    : [LIMITS.maxLayerTransformOffset, 'min(w, h) units'];
}

/** "must be a [min,max] range of positive <unit>" — unit-aware (see dimUnit). */
function rangeMsg(spec: unknown, note?: string): string {
  return `must be a [min,max] range of positive ${dimUnit(spec)}${note ? ` (${note})` : ''}`;
}

/**
 * A scalar-only positive number (ring/streak/stroke `width`, bar `length`,
 * links `maxDist`, …). A [min,max] range here is the common slip — most size
 * fields ARE ranges — and reporting "must be > 0" for `[0.003, 0.006]`
 * (whose values are all > 0) sends the author hunting for the wrong bug.
 */
function positiveScalar(v: unknown, path: string, err: (p: string, m: string) => void, msg = 'must be > 0'): void {
  if (Array.isArray(v)) err(path, 'must be a single number > 0, not a [min,max] range');
  else if (!isNum(v) || v <= 0) err(path, msg);
}

/** The value at a validator error path (`layers[0].sprite.parts[2].stroke.width`), or undefined. */
function valueAtPath(root: unknown, path: string): unknown {
  let v: unknown = root;
  for (const seg of path.match(/[^.[\]]+/g) ?? []) {
    if (Array.isArray(v) && /^\d+$/.test(seg)) v = v[Number(seg)];
    else if (isObj(v)) v = v[seg];
    else return undefined;
  }
  return v;
}

/** A received value, short enough for one error line. */
function echo(v: unknown): string {
  if (isNum(v)) return String(v);
  if (Array.isArray(v) && v.length <= 4 && v.every(isNum)) return `[${v.join(', ')}]`;
  let s: string;
  try {
    s = JSON.stringify(v) ?? String(v);
  } catch {
    // BigInt or a cycle: fall back to String, which can itself throw (a null-prototype object).
    try { s = String(v); } catch { s = '[unprintable value]'; }
  }
  return s.length > 48 ? `${s.slice(0, 45)}…` : s;
}

/** A message for a field that takes a [min,max] range ("must be a [min,max] range …"). */
const RANGE_WANTED = /^must be a \[min,max\] range/;
/**
 * The received value and the fix, appended to a shape error (F142): a scalar
 * where a [min,max] range belongs (`got 0.018; write [0.018, 0.018]`), a
 * range where one number belongs (`got [0.0012, 0.002]; a streak's `width`
 * is one number`), and `{min, max}` written for `[min, max]`. One helper for
 * every range and scalar site, so a new field inherits it. It only words the
 * error — nothing is coerced, so which fields are seeded stays explicit.
 */
function shapeHint(spec: unknown, path: string, message: string): string {
  if (message.includes(' — got ')) return '';
  const v = valueAtPath(spec, path);
  // A shape message on an absent field means the field is required: "must be a [min,max] range …" alone read as a
  // wrong value, and S1.1's cold read left out a polygon's `radius` 84 times and a textBlock's `maxWidth` 72 times.
  if (v === undefined) return RANGE_WANTED.test(message) || scalarWanted(message) ? ` — missing: ${fieldNoun(spec, path)} is required` : '';
  if (RANGE_WANTED.test(message)) {
    if (isNum(v)) {
      const fits = message.includes('within 0..1') ? v >= 0 && v <= 1 : message.includes('>= 0') ? v >= 0 : !message.includes('positive') || v > 0;
      return fits ? ` — got ${v}; write [${v}, ${v}]` : ` — got ${v}; a range is two numbers, [min, max]`;
    }
    if (isObj(v) && ('min' in v || 'max' in v)) {
      return ` — got {min, max}; write [${isNum(v.min) ? v.min : 'min'}, ${isNum(v.max) ? v.max : 'max'}]`;
    }
    if (Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]) && v[0] > v[1]) {
      return ` — got ${echo(v)}; the smaller number comes first: write [${v[1]}, ${v[0]}]`;
    }
    return ` — got ${echo(v)}`;
  }
  if (Array.isArray(v) && scalarWanted(message)) return ` — got ${echo(v)}; ${fieldNoun(spec, path)} is one number`;
  return '';
}

/** How a hint names the field at `path`: "a streak's `width`" under a sprite kind, else "`pulse.amp`" or "`radius`". */
function fieldNoun(spec: unknown, path: string): string {
  const segs = path.match(/[^.[\]]+/g) ?? [];
  const key = segs[segs.length - 1] ?? path;
  const parentKey = segs[segs.length - 2];
  const parent = valueAtPath(spec, path.slice(0, path.lastIndexOf('.')));
  const kind = isObj(parent) && isStr(parent.kind) ? parent.kind : undefined;
  return kind ? `${/^[aeiou]/i.test(kind) ? 'an' : 'a'} ${kind}'s \`${key}\`` : parentKey && !/^\d+$/.test(parentKey) && parentKey !== 'sprite' ? `\`${parentKey}.${key}\`` : `\`${key}\``;
}

/**
 * Validate an untrusted (agent- or JSON-authored) spec structurally + semantically.
 * Returns typed errors and warnings; never throws. `compileSaver` refuses to run an invalid spec.
 *
 * Warnings are non-blocking advisories about unknown/misplaced properties and
 * near-zero speeds. They don't prevent compilation but indicate likely authoring mistakes.
 */
/**
 * Normalize: if a sprite has `colors[]` but no `color`, default `color` to
 * `colors[0]`. Author intent is unambiguous (pick from the palette), and
 * requiring both is a known footgun (F3). Mutates the spec in place — the
 * added field is always correct.
 */
function normalizeColors(spec: unknown): void {
  if (!isObj(spec) || !Array.isArray(spec.layers)) return;
  for (const layer of spec.layers) {
    if (!isObj(layer)) continue;
    const sprite = (layer as Record<string, unknown>).sprite;
    if (!isObj(sprite)) continue;
    const sp = sprite as Record<string, unknown>;
    if (Array.isArray(sp.colors) && sp.colors.length > 0 && sp.color === undefined) {
      sp.color = sp.colors[0];
    }
  }
}

/** Sprite kinds whose entity size is the layer's `size` (simulate.ts buildEntities). */
const LAYER_SIZED_SPRITES = new Set(['emoji', 'text']);
/** What sizes every other sprite kind, for the "sprite.size is ignored" warning. */
const SPRITE_SIZE_FIELD: Record<string, string> = {
  circle: 'radius', ring: 'radius', polygon: 'radius', streak: 'length', stroke: 'length',
  rect: 'width', bar: 'length and thickness', textBlock: 'fontSize',
};
const SPRITE_SIZE_MISPLACED = "'size' belongs on the layer, not inside sprite — move it up one level";

/**
 * Repair (F24): `size` misplaced inside an emoji/text sprite. It sits naturally
 * next to `glyphs`, and the renderer only reads `layer.size`, so it used to be
 * silently dropped and every entity fell back to the default size. For
 * emoji/text the intent is unambiguous — same field, same units — so when the
 * layer has no `size` of its own the value is moved up, with a
 * `misplaced-property` warning so the author learns the placement. Mutates the
 * spec in place, like `normalizeColors`; runs before validation so the moved
 * value is range-checked as `layers[i].size`. Every other case (layer.size
 * already set, a kind that doesn't read layer.size) is left alone and warned
 * about by `validateLayer`.
 */
function aliasSpriteSize(spec: unknown): SpecWarning[] {
  const out: SpecWarning[] = [];
  if (!isObj(spec) || !Array.isArray(spec.layers)) return out;
  spec.layers.forEach((layer, i) => {
    if (!isObj(layer) || !isObj(layer.sprite)) return;
    const sp = layer.sprite;
    if (sp.size === undefined || !LAYER_SIZED_SPRITES.has(sp.kind as string) || layer.size !== undefined) return;
    layer.size = sp.size;
    delete sp.size;
    out.push({ path: `layers[${i}].sprite.size`, code: 'misplaced-property', message: `${SPRITE_SIZE_MISPLACED} (applied as layers[${i}].size this time)` });
  });
  return out;
}

/** Options for `validateSpec`. */
export interface ValidateSpecOptions {
  /**
   * Check the timeline's composed scene — every key start and end plus up to
   * 120 in-glide points, where keys that are each valid alone can combine
   * into an invalid scene. Default `true`. `false` keeps every other check,
   * the per-key ones included (each key's path resolves and the spec
   * validates with its value applied), and skips only that sampling loop: the
   * part whose cost grows with a heavy timeline. A spec that passes with
   * `false` may still be refused by the default: keys that combine badly are
   * only caught by the sampling (gradient stops keyed as `…stops.N.at` alone
   * are caught crossing either way).
   */
  timelineSamples?: boolean;
}

/**
 * Validate a SaverSpec. Never throws: an input the checks cannot walk is
 * reported invalid. Normalises colours (and moves a misplaced `sprite.size`)
 * in place when it can, on a copy when the input is frozen.
 */
export function validateSpec(spec: unknown, options: ValidateSpecOptions = {}): ValidationResult {
  let target = spec;
  let repaired: SpecWarning[];
  try {
    normalizeColors(target);
    repaired = aliasSpriteSize(target);
  } catch {
    // A frozen, sealed or read-only input can't be repaired in place (strict-mode
    // writes throw). Repair a copy instead, so it validates exactly as its
    // mutable twin would; the caller's object is left as it was given.
    try {
      target = structuredClone(spec);
    } catch {
      return { valid: false, errors: [{ path: '', message: 'spec must be plain JSON data (it could not be copied for validation)' }], warnings: [] };
    }
    normalizeColors(target);
    repaired = aliasSpriteSize(target);
  }
  let result: ValidationResult;
  try {
    result = validateSpecCore(target, true, options.timelineSamples !== false);
  } catch (e) {
    // validateSpec never throws: an input the checks cannot walk (a cycle, an exotic object) is invalid.
    return { valid: false, errors: [{ path: '', message: `spec could not be validated: ${e instanceof Error ? e.message : 'unreadable input'}` }], warnings: repaired };
  }
  if (repaired.length > 0) result.warnings = [...repaired, ...(result.warnings ?? [])];
  return result;
}

/**
 * Dot-paths (numeric layer indices, as `steerablePaths` spells them) of every
 * property the validator flags as unknown or misplaced — i.e. fields the
 * renderer never reads, so steering them does nothing. Pure: unlike
 * `validateSpec` it never normalises colours into the caller's spec.
 */
export function ignoredPropertyPaths(spec: unknown): string[] {
  if (!isObj(spec)) return [];
  // Unknown/misplaced warnings come from the structure, never from applying a
  // timeline's keys, so skip those checks: they are most of a long timeline's cost.
  return (validateSpecCore(spec, false).warnings ?? [])
    .filter((w) => w.code === 'unknown-property' || w.code === 'misplaced-property')
    .map((w) => w.path.replace(/\[(\d+)\]/g, '.$1'));
}

/**
 * Validity of only the parts of a spec that `paths` (index-form dot-paths,
 * as `canonicalSpecPath` spells them) live in: each touched layer, the
 * background, the finish — plus the cross-layer entity cap. A layer's rules
 * (the `clock`/`pulse`/`grow` flash floors, `emit`, orbit parents) are all
 * judged inside that layer, so a change confined to layer N can only break
 * layer N or the total. Any other top-level path falls back to the full
 * `validateSpec`. For the timeline's composed-state checks, which run at every
 * key boundary and on every live steer: the whole-spec check costs a
 * full validation per sample, this one a layer or two.
 *
 * `keyed`: the spec is a timeline state (a key's value, or mid-glide), where a
 * path that collapses to nothing draws nothing instead of failing (X583).
 */
export function validateSpecPaths(spec: SaverSpec, paths: Iterable<string>, keyed = false): boolean {
  if (!keyed) return specPathsValid(spec, paths);
  keyedPathDepth++;
  try {
    return specPathsValid(spec, paths);
  } finally {
    keyedPathDepth--;
  }
}

/** A polygon layer's path drawings (parts, a path, or points drawn as a path), or [] for anything the budget does not count. */
function pathPieces(l: unknown): unknown[] {
  const sp = isObj(l) ? (l.sprite as Record<string, unknown> | undefined) : undefined;
  if (!sp || sp.kind !== 'polygon') return [];
  if (Array.isArray(sp.parts) && sp.parts.length > MAX_PATH_PARTS) return [];
  return Array.isArray(sp.parts) ? (sp.parts as unknown[]) : typeof sp.path === 'string' ? [sp]
    // A points polygon with path paint draws as a path, so it spends the budget too (X711).
    : isPointsPath(sp as unknown as SpriteSpec) && validPointPairs(sp.points) ? [{ ...sp, path: pointsPathD(sp.points as Array<[number, number]>), fillRule: undefined }] : [];
}

/** A drawing the budget counts: a non-empty path string within its own size limit. */
function countedPiece(pc: unknown): pc is Record<string, unknown> & { path: string } {
  return isObj(pc) && typeof pc.path === 'string' && pc.path.length > 0 && pc.path.length <= MAX_PATH_CHARS;
}

/**
 * Whether a layer still holds a drawing the path budget would count, without building or flattening anything: the
 * lower-bound probe runs after the budget is already exceeded, so it must stay as cheap as the early exit it reports
 * on. Parts are capped at MAX_PATH_PARTS and each test is a field read; a points polygon is judged by isPointsPath
 * and its length (O(1)), never by walking or stringifying its points.
 */
function mayCountPaths(l: unknown): boolean {
  const sp = isObj(l) ? (l.sprite as Record<string, unknown> | undefined) : undefined;
  if (!sp || sp.kind !== 'polygon') return false;
  if (Array.isArray(sp.parts)) return sp.parts.length <= MAX_PATH_PARTS && sp.parts.some(countedPiece);
  if (typeof sp.path === 'string') return countedPiece(sp);
  // Length is the one bound that costs nothing; malformed pairs are not checked, so such a layer can make the
  // message say "at least" when it adds nothing — acceptable for a diagnostic that is still a true lower bound.
  return isPointsPath(sp as unknown as SpriteSpec) && (sp.points as unknown[]).length <= MAX_PATH_POINTS;
}

/**
 * Total flattened path vertices × layer count across layers, skipping oversized inputs that fail their own limit check.
 * Counting stops at the first drawing that takes the sum past MAX_SCENE_PATH_POINTS (it bounds the work on a hostile
 * spec). When countable drawings were left after it, `points` is a lower bound and `stoppedAt` names the layer it
 * stopped in (X1192); when nothing countable was left, `points` is the exact total.
 */
function scenePathPoints(layers: readonly unknown[]): { points: number; stoppedAt?: number } {
  let pathPoints = 0;
  for (const [li, l] of layers.entries()) {
    const pieces = pathPieces(l);
    const n = isObj(l) && typeof l.count === 'number' && l.count > 0 ? l.count : 1;
    for (const [pi, pc] of pieces.entries()) {
      if (!countedPiece(pc)) continue;
      const fl = flattenPath(pc.path, (pc.fillRule as PathFillRule | undefined) ?? 'auto');
      pathPoints += ((pc.fill === false ? 0 : fl.pointCount) + (isObj(pc.stroke) ? fl.lines.reduce((m, x) => m + x.points.length, 0) : 0)) * n;
      if (pathPoints > MAX_SCENE_PATH_POINTS) {
        const uncounted = pieces.slice(pi + 1).some(countedPiece) || layers.slice(li + 1).some(mayCountPaths);
        return uncounted ? { points: pathPoints, stoppedAt: li } : { points: pathPoints };
      }
    }
  }
  return { points: pathPoints };
}

const MAX_PATH_CHARS = 65536;
const UNSAFE_GROUP_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

function specPathsValid(spec: SaverSpec, paths: Iterable<string>): boolean {
  const layers = new Set<number>();
  let background = false;
  let finish = false;
  let groups = false;
  for (const p of paths) {
    // A layer's `key`, `count` or `motion` is what another layer's orbit
    // parent refers to — a change there can break a layer it doesn't live in.
    if (/^layers\.\d+(\.(key|count|motion)(\.|$)|$)/.test(p)) return validateSpec(spec).valid;
    // Replacing `groups` whole can drop a name a member still references.
    if (p === 'groups') return validateSpec(spec).valid;
    const [head, idx] = p.split('.');
    if (head === 'layers' && idx !== undefined && /^\d+$/.test(idx)) layers.add(Number(idx));
    else if (head === 'background') background = true;
    else if (head === 'finish') finish = true;
    else if (head === 'groups') groups = true;
    else return validateSpec(spec).valid;
  }
  let ok = true;
  const err = (): void => { ok = false; };
  const warn: WarnFn = () => undefined;
  if (!Array.isArray(spec.layers)) return false;
  let touchesPolygon = false;
  for (const i of layers) {
    const layer = spec.layers[i];
    if (layer === undefined) return false;
    validateLayer(layer, `layers[${i}]`, err, warn, spec);
    // The one spec-level rule a layer change can break: textBlock sizes are
    // viewport fractions, so `units: 'px'` rejects a textBlock layer (see
    // validateSpecCore).
    if (spec.units === 'px' && isObj(layer) && isObj(layer.sprite) && layer.sprite.kind === 'textBlock') ok = false;
    if (isObj(layer) && isObj(layer.sprite) && layer.sprite.kind === 'polygon') touchesPolygon = true;
  }
  if (background && spec.background !== undefined) validateBackground(spec.background, err, warn);
  if (finish && spec.finish !== undefined) validateFinish(spec.finish, 'finish', err, warn);
  // A group's paint cannot break a member layer's rules — only the group itself.
  if (groups && spec.groups !== undefined) validateGroups(spec.groups, err, warn, spec);
  if (layers.size > 0) {
    const total = spec.layers.reduce((n, l) => n + (isObj(l) && isNum(l.count) ? l.count : 0), 0);
    if (total > LIMITS.maxTotal) ok = false;
    if (ok && touchesPolygon && scenePathPoints(spec.layers).points > MAX_SCENE_PATH_POINTS) ok = false;
  }
  return ok;
}

function validateSpecCore(spec: unknown, checkApplied = true, sampleComposed = true): ValidationResult {
  const errors: SpecError[] = [];
  const warnings: SpecWarning[] = [];
  const err = (path: string, message: string): void => void errors.push({ path, message: message + (shapeHint(spec, path, message) || enumHint(spec, path, message)) });
  const warn = (path: string, code: string, message: string): void => void warnings.push({ path, code, message });

  if (!isObj(spec)) return { valid: false, errors: [{ path: '', message: 'spec must be an object' }], warnings: [] };

  if (spec.schemaVersion !== SCHEMA_VERSION) err('schemaVersion', `must be ${SCHEMA_VERSION}`);
  if (!isStr(spec.id) || spec.id.trim() === '') err('id', 'must be a non-empty string');
  if (!isStr(spec.label) || spec.label.trim() === '') err('label', 'must be a non-empty string');
  if (spec.seed !== undefined && !isNum(spec.seed)) err('seed', 'must be a number');
  if (spec.motionIntensity !== undefined && !['calm', 'moderate', 'energetic'].includes(spec.motionIntensity as string)) {
    err('motionIntensity', 'must be calm | moderate | energetic');
  }
  if (spec.density !== undefined && !['sparse', 'normal', 'dense'].includes(spec.density as string)) {
    err('density', 'must be sparse | normal | dense');
  }
  if (spec.units !== undefined && spec.units !== 'px' && spec.units !== 'viewport') {
    err('units', "must be 'px' | 'viewport'");
  }
  if (spec.units === 'px' && Array.isArray(spec.layers)) {
    for (const l of spec.layers) {
      if (isObj(l) && isObj((l as Record<string, unknown>).sprite) && ((l as Record<string, unknown>).sprite as Record<string, unknown>).kind === 'textBlock') {
        err('units', "textBlock dimensions are viewport fractions — units: 'px' is not supported with textBlock sprites");
        break;
      }
    }
  }
  if (spec.referenceViewport !== undefined) {
    if (!isNum(spec.referenceViewport) || spec.referenceViewport < 100 || spec.referenceViewport > 8640) {
      err('referenceViewport', 'must be a number between 100 and 8640');
    }
  }
  if (spec.ghosting !== undefined && (!isNum(spec.ghosting) || spec.ghosting < 0 || spec.ghosting > LIMITS.maxGhosting)) {
    err('ghosting', `must be a number 0..${LIMITS.maxGhosting}`);
  }

  for (const k of unknownKeys(spec, KNOWN_TOP)) {
    warn(k, 'unknown-property', unknownMessage('top', k, `unknown top-level property '${k}' — will be ignored`, fieldHint(k, KNOWN_TOP)));
  }

  if (spec.background !== undefined) validateBackground(spec.background, err, warn);
  if (spec.finish !== undefined) validateFinish(spec.finish, 'finish', err, warn);
  if (spec.groups !== undefined) validateGroups(spec.groups, err, warn, spec);

  if (!Array.isArray(spec.layers) || spec.layers.length === 0) {
    err('layers', 'must be a non-empty array');
  } else if (spec.layers.length > LIMITS.maxLayers) {
    err('layers', `at most ${LIMITS.maxLayers} layers`);
  } else {
    const { points: pathPoints, stoppedAt } = scenePathPoints(spec.layers);
    if (pathPoints > MAX_SCENE_PATH_POINTS) {
      const counted = stoppedAt === undefined
        ? `total ${pathPoints} points`
        : `total at least ${pathPoints} points (counting stopped at layers[${stoppedAt}], where the sum first passed the budget; later path drawings were not counted)`;
      err('layers', `path outlines ${counted} (flattened points × count); the scene budget is ${MAX_SCENE_PATH_POINTS}`);
    }
    let total = 0;
    spec.layers.forEach((layer, i) => {
      total += isObj(layer) && isNum(layer.count) ? layer.count : 0;
      validateLayer(layer, `layers[${i}]`, err, warn, spec);
    });
    if (total > LIMITS.maxTotal) err('layers', `total entities ${total} exceeds cap ${LIMITS.maxTotal}`);
  }

  // Keys are checked against the base spec, so only once the base is valid.
  if (spec.timeline !== undefined && errors.length === 0) validateTimeline(spec as unknown as SaverSpec, err, warn, checkApplied, sampleComposed);

  return { valid: errors.length === 0, errors, warnings };
}

/** A paint `transform` (a layer's, or a group's — `anchorOk: false` forbids `origin: 'anchor'`). */
function validateTransform(tf: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn, spec: unknown, anchorOk: boolean): void {
  if (!isObj(tf)) return err(path, 'must be an object {x?, y?, scale?, scaleX?, scaleY?, rotate?, origin?}');
  for (const k of unknownKeys(tf, KNOWN_TRANSFORM)) warn(`${path}.${k}`, 'unknown-property', `unknown transform property '${k}' — will be ignored${fieldHint(k, KNOWN_TRANSFORM)}`);
  const [off, unit] = offsetBound(spec);
  const sc = LIMITS.maxLayerTransformScale;
  for (const axis of ['x', 'y'] as const) {
    if (tf[axis] !== undefined && (!isNum(tf[axis]) || Math.abs(tf[axis] as number) > off)) err(`${path}.${axis}`, `must be a number within ±${off} (${unit})`);
  }
  if (tf.scale !== undefined && (!isNum(tf.scale) || tf.scale < 0 || tf.scale > sc)) err(`${path}.scale`, `must be a number 0..${sc}`);
  for (const axis of ['scaleX', 'scaleY'] as const) {
    if (tf[axis] !== undefined && (!isNum(tf[axis]) || Math.abs(tf[axis] as number) > sc)) err(`${path}.${axis}`, `must be a number within ±${sc} (negative mirrors)`);
  }
  if (tf.rotate !== undefined && (!isNum(tf.rotate) || Math.abs(tf.rotate) > LIMITS.maxLayerTransformRotate)) {
    err(`${path}.rotate`, `must be a number of degrees within ±${LIMITS.maxLayerTransformRotate}`);
  }
  if (tf.origin !== undefined) {
    if (tf.origin !== 'viewport' && tf.origin !== 'anchor') err(`${path}.origin`, "must be 'viewport' | 'anchor'");
    else if (tf.origin === 'anchor' && !anchorOk) err(`${path}.origin`, "a group transform always turns about the viewport centre — 'anchor' is for a layer's own transform");
  }
}

/** `groups`: named paint sets — see `LayerGroup`. */
function validateGroups(groups: unknown, err: (p: string, m: string) => void, warn: WarnFn, spec: unknown): void {
  if (!isObj(groups)) return err('groups', 'must be an object of named groups {name: {transform?, opacity?}}');
  const names = Object.keys(groups);
  if (names.length > LIMITS.maxGroups) err('groups', `at most ${LIMITS.maxGroups} groups`);
  for (const name of names) {
    const p = `groups.${name}`;
    if (!GROUP_NAME.test(name) || UNSAFE_GROUP_NAMES.has(name)) err(p, 'group names are 1–32 letters, digits, - or _, starting with a letter (and not reserved JS property names)');
    const g = groups[name];
    if (!isObj(g)) { err(p, 'must be an object {transform?, opacity?}'); continue; }
    for (const k of unknownKeys(g, KNOWN_GROUP)) warn(`${p}.${k}`, 'unknown-property', `unknown group property '${k}' — will be ignored${fieldHint(k, KNOWN_GROUP)}`);
    if (g.opacity !== undefined && (!isNum(g.opacity) || g.opacity < 0 || g.opacity > 1)) err(`${p}.opacity`, 'must be a number 0..1');
    if (g.transform !== undefined) validateTransform(g.transform, `${p}.transform`, err, warn, spec, false);
  }
}

/**
 * `timeline`: each key's path must already exist on the spec (as for
 * `setParam`) and the spec must still validate with the key's value applied.
 * Distinct key times on one path sit at least `minTimelineKeyInterval` apart
 * (across the wrap too, under `loop`) — the flash-safety floor that replaces a
 * sequence's 1 s segment minimum for change inside a scene.
 */
function validateTimeline(spec: SaverSpec, errOuter: (p: string, m: string) => void, warn: WarnFn, checkApplied = true, sampleComposed = true): void {
  keyedPathDepth++;
  try {
    validateTimelineKeys(spec, errOuter, warn, checkApplied, sampleComposed);
  } finally {
    keyedPathDepth--;
  }
}

const STOP_ORDER = 'must be 0..1, not decreasing';
/** The `at` of one stop of a path gradient (index-form path): the gradient's path, then the stop's index. */
const PATH_STOP_AT = /^(layers\..+\.gradient)\.stops\.(\d+)\.at$/;
/** Evaluations `crossedStops` may spend on one timeline (validation runs at every mount). Ordinary timelines use a few dozen. */
const MAX_STOP_ORDER_EVALS = 20_000;

/** An index-form path as errors print it: `layers.0.sprite` → `layers[0].sprite`. */
const bracketed = (p: string): string => p.replace(/\.(\d+)(?=\.|$)/g, '[$1]');
/** Whether a path gradient's stops are also keyed as a whole (one stop, `stops`, the gradient, or the part, sprite or layer around it): they are then not the `…stops.N.at` numbers alone. */
const keyedWhole = (paths: Iterable<string | null>, gradient: string): boolean =>
  [...paths].some((p) => p !== null && (`${gradient}.stops.`.startsWith(`${p}.`) || (p.startsWith(`${gradient}.stops.`) && /\.\d+$/.test(p))));

/**
 * The first moment (timeline-local ms) keyed stops of one path gradient are
 * out of order, with the stop at fault, or null. Judged across the whole
 * glide, not at sample points: a scene that crosses only between samples
 * validates, then fails `validateSpecPaths` while it is crossed, so a live
 * steer on that layer would be dropped (`overridesStayValid`).
 *
 * Between two key boundaries every stop moves one way (the eases are
 * monotone), so a pair whose ranges do not overlap, or that shares one glide,
 * cannot cross there; anything else is halved, down to about a frame, or to a
 * sixteenth of a glide too short for that. Past
 * {@link MAX_STOP_ORDER_EVALS} the rest is `unjudged`, never a pass: nothing
 * else looks between the samples.
 */
function crossedStops(spec: SaverSpec): { t: number; path: string; unjudged?: true } | null {
  const tl = spec.timeline!;
  const lap = tl.loop && tl.duration ? tl.duration : 0;
  const tracks = timelineTracks(spec);
  const byGradient = new Map<string, Map<number, TimelineKey[]>>();
  for (const [path, keys] of tracks) {
    const m = PATH_STOP_AT.exec(path);
    if (m) byGradient.set(m[1]!, (byGradient.get(m[1]!) ?? new Map<number, TimelineKey[]>()).set(Number(m[2]), keys));
  }
  let evals = 0;
  let first: { t: number; path: string } | null = null;
  let unjudged: { t: number; path: string; unjudged: true } | null = null;
  for (const [gradient, keyed] of byGradient) {
    if (keyedWhole(tracks.keys(), gradient)) continue; // each such key was checked alone, and the composed samples judge the rest
    const stops = readSpecPath(spec, `${gradient}.stops`) as Array<{ at: number }>;
    const at = (t: number): number[] => {
      evals++;
      return stops.map((st, i) => {
        const keys = keyed.get(i);
        return keys ? (evalTrack(keys, lap ? keys[keys.length - 1]!.value : st.at, t, 'at') as number) : st.at;
      });
    };
    const crossed = (v: number[]): number => v.findIndex((x, i) => i > 0 && x < v[i - 1]!);
    /** The glide a stop is on at `t`: two stops on the same one keep their order between ordered ends. */
    const glide = (i: number, t: number): string => {
      const k = keyed.get(i)?.filter((x) => x.t <= t).pop();
      return k ? `${k.t}/${k.dur ?? DEFAULT_KEY_DUR}/${k.ease ?? 'smooth'}` : '';
    };
    const search = (t0: number, v0: number[], t1: number, v1: number[], floor: number): { t: number; stop: number } | null => {
      const mid = (t0 + t1) / 2;
      const clear = v0.every((_, i) => i === 0 || Math.max(v0[i - 1]!, v1[i - 1]!) <= Math.min(v0[i]!, v1[i]!) || glide(i, mid) === glide(i - 1, mid));
      if (clear || t1 - t0 < floor) return null;
      if (evals > MAX_STOP_ORDER_EVALS) {
        unjudged ??= { t: t0, path: `${bracketed(gradient)}.stops`, unjudged: true };
        return null;
      }
      const vm = at(mid);
      const stop = crossed(vm);
      return search(t0, v0, mid, vm, floor) ?? (stop > 0 ? { t: mid, stop } : search(mid, vm, t1, v1, floor));
    };
    const bounds = new Set<number>([0]);
    for (const keys of keyed.values()) for (const k of keys) for (const t of [k.t, k.t + (k.dur ?? DEFAULT_KEY_DUR)]) if (!lap || t < lap) bounds.add(t);
    const ts = [...bounds].sort((x, y) => x - y);
    if (lap) ts.push(lap);
    for (let i = 0; i < ts.length && !(first && first.t <= ts[i]!); i++) {
      if (lap && i === ts.length - 1) break; // the lap's end is its start
      const v0 = at(ts[i]!);
      const next = ts[i + 1];
      let hit = crossed(v0) > 0 ? { t: ts[i]!, stop: crossed(v0) } : null;
      if (!hit && next !== undefined) {
        // Just short of the next boundary: a `dur: 0` key jumps exactly on it.
        const v1 = at(next - 1e-3);
        hit = search(ts[i]!, v0, next - 1e-3, v1, Math.min(16, (next - ts[i]!) / 16)) ?? (crossed(v1) > 0 ? { t: next, stop: crossed(v1) } : null);
      }
      if (!hit) continue;
      first = { t: hit.t, path: `${bracketed(gradient)}.stops[${hit.stop}].at` };
      break;
    }
  }
  return first ?? unjudged;
}

function validateTimelineKeys(spec: SaverSpec, errOuter: (p: string, m: string) => void, warn: WarnFn, checkApplied: boolean, sampleComposed = true): void {
  let failed = false;
  const err = (p: string, m: string): void => { failed = true; errOuter(p, m); };
  const tl = spec.timeline as unknown;
  if (!isObj(tl)) return err('timeline', 'must be an object {loop?, duration?, keys}');
  for (const k of unknownKeys(tl, KNOWN_TIMELINE)) warn(`timeline.${k}`, 'unknown-property', `unknown timeline property '${k}' — will be ignored${fieldHint(k, KNOWN_TIMELINE)}`);
  if (tl.loop !== undefined && typeof tl.loop !== 'boolean') err('timeline.loop', 'must be a boolean');
  if (tl.duration !== undefined && (!isNum(tl.duration) || tl.duration <= 0 || tl.duration > LIMITS.maxTimelineDuration)) {
    err('timeline.duration', `must be a number of ms, 0 < duration <= ${LIMITS.maxTimelineDuration}`);
  }
  if (tl.loop === true && tl.duration === undefined) err('timeline.duration', 'loop: true needs a duration (the lap length in ms)');
  if (!Array.isArray(tl.keys) || tl.keys.length === 0) return err('timeline.keys', 'must be a non-empty array');
  if (tl.keys.length > LIMITS.maxTimelineKeys) return err('timeline.keys', `at most ${LIMITS.maxTimelineKeys} keys`);

  const base = withoutTimeline(spec);
  const baseSig = structuralSignature(base);
  // The base's steerable paths, for "did you mean" on keys that do not resolve —
  // computed once, on the first such key: it costs a validation of the base.
  let basePaths: string[] | undefined;
  // Gradients whose stops are keyed only as `…stops.N.at` numbers: `crossedStops` judges their order.
  let keyPaths: Array<string | null> | undefined;
  const stopsAlone = new Map<string, boolean>();
  const orderJudgedLater = (cp: string): boolean => {
    const gradient = PATH_STOP_AT.exec(cp)?.[1];
    if (gradient === undefined) return false;
    keyPaths ??= (tl.keys as unknown[]).map((k) => (isObj(k) && isStr(k.path) ? canonicalSpecPath(base, k.path) : null));
    if (!stopsAlone.has(gradient)) stopsAlone.set(gradient, !keyedWhole(keyPaths, gradient));
    return stopsAlone.get(gradient)!;
  };
  const times = new Map<string, number[]>();
  const sameTimeLandings = new Map<string, Set<number>>();
  let latest = 0;
  tl.keys.forEach((key, i) => {
    const p = `timeline.keys[${i}]`;
    if (!isObj(key)) return err(p, 'must be an object {t, path, value, ease?, dur?}');
    for (const k of unknownKeys(key, KNOWN_TIMELINE_KEY)) warn(`${p}.${k}`, 'unknown-property', unknownMessage('key', k, `unknown key property '${k}' — will be ignored`, fieldHint(k, KNOWN_TIMELINE_KEY)));
    let ok = true;
    if (!isNum(key.t) || key.t < 0) { err(`${p}.t`, 'must be a number of ms >= 0'); ok = false; }
    if (key.ease !== undefined && !GLIDE_EASES.has(key.ease as string)) err(`${p}.ease`, "must be 'step' | 'linear' | 'smooth' | 'in' | 'out' | 'spring'");
    if (key.dur !== undefined && (!isNum(key.dur) || key.dur < 0 || key.dur > LIMITS.maxTimelineKeyDur)) {
      err(`${p}.dur`, `must be a number of ms, 0..${LIMITS.maxTimelineKeyDur}`);
    }
    if (!('value' in key)) { err(`${p}.value`, 'is required'); ok = false; }
    const cp = isStr(key.path) ? canonicalSpecPath(base, key.path) : null;
    if (!isStr(key.path) || key.path.trim() === '') { err(`${p}.path`, 'must be a non-empty dot-path'); ok = false; }
    else if (/\.group$/.test(key.path) || /\.transform\.origin$/.test(key.path)) {
      err(`${p}.path`, `'${key.path}' is an enum that can only step — group membership and a transform's origin are fixed per scene`);
      ok = false;
    }
    else if (!cp) {
      const near = suggestSpecPath(base, key.path, (basePaths ??= steerablePaths(base)));
      err(`${p}.path`, `'${key.path}' does not resolve on the spec — a key can only animate a field the spec already has${near ? ` — did you mean '${near}'?` : ''}`);
      ok = false;
    }
    else if (cp === 'timeline' || cp.startsWith('timeline.') || cp === 'schemaVersion' || cp === 'id' || cp === 'label' || cp === 'seed') {
      err(`${p}.path`, `'${key.path}' is not animatable`);
      ok = false;
    }
    if (!ok || !cp) return;
    const t = key.t as number;
    latest = Math.max(latest, t);
    if (checkApplied) {
      const applied = applyDeltasShared(base, [{ t: 0, path: cp, value: key.value }]);
      // An in-range stop `at` can break nothing but its gradient's stop order,
      // which is judged on the composed scene below (F175: stops keyed together
      // can each be out of order alone). Skipping it here also spares a full
      // validation of the scene per key.
      const stopAt = isNum(key.value) && key.value >= 0 && key.value <= 1 && orderJudgedLater(cp);
      // The base is valid, so only the part the key changes can break; the full
      // validation runs just to name the failure (on a copy: validateSpec
      // normalises colours, and `applied` aliases the caller's spec).
      const r = stopAt || validateSpecPaths(applied, [cp]) ? { valid: true, errors: [] as SpecError[] } : validateSpec(structuredClone(applied));
      if (!r.valid) {
        for (const e of r.errors) err(`${p}.value`, `applied at '${key.path}' → ${e.path || '<root>'}: ${e.message}`);
        return;
      }
      // `origin` is an enum: a whole-`transform` key that changes it switches
      // the pivot on the key's first frame — a jump, not a glide.
      if (isObj(key.value) && cp.endsWith('transform')) {
        const before = readSpecPath(base, cp);
        const o0 = isObj(before) ? before.origin ?? 'viewport' : 'viewport';
        const o1 = (key.value as Record<string, unknown>).origin ?? 'viewport';
        if (o0 !== o1) warn(`${p}.value`, 'timeline-origin-steps', `this key changes the transform's origin (${String(o0)} → ${String(o1)}): the pivot switches on the key's first frame, so the layer jumps — keep one origin per layer`);
      }
      // A gradient paints over the flat colour, so a `color` key on a part
      // (or path sprite) that has one changes nothing on screen (X588).
      if (cp.endsWith('.color')) {
        const owner = readSpecPath(base, cp.slice(0, -'.color'.length));
        if (isObj(owner) && owner.gradient !== undefined) {
          warn(`${p}.path`, 'timeline-key-no-effect', `'${key.path}' is overridden by ${cp.includes('.parts.') ? "that part's" : "the sprite's"} gradient, so this key changes nothing on screen — key its gradient's stops (\`…gradient.stops.N.color\`) instead`);
        }
      }
      // A path's fixed `phase` is structural (it sits in `motion`), but its
      // rebuild re-places only that layer's entities along their own path —
      // the seeded draw is kept, so nothing re-seeds and the key glides.
      const phaseKey = /^layers\.\d+\.motion\.phase$/.test(cp) && (readSpecPath(base, cp.slice(0, -'.phase'.length)) as { type?: unknown } | undefined)?.type === 'path';
      if (!phaseKey && structuralSignature(applied) !== baseSig) {
        warn(`${p}.path`, 'timeline-structural-key', `'${key.path}' is structural (placement, count, motion, size…): the scene rebuilds at this key and entities re-seed — a pop, not a glide. Animate paint (colour, opacity, transform, polygon points) instead`);
      }
    }
    const dur = isNum(key.dur) ? key.dur : DEFAULT_KEY_DUR;
    const list = times.get(cp) ?? [];
    list.push(t);
    times.set(cp, list);
    // Keys on one path at one t land at t + dur: equal durations are one change
    // (the later key wins), different ones are two changes inside one key time.
    const landings = sameTimeLandings.get(`${cp}\u0000${t}`) ?? new Set<number>();
    landings.add(t + dur);
    sameTimeLandings.set(`${cp}\u0000${t}`, landings);
    if (tl.loop === true && isNum(tl.duration) && t + dur > tl.duration) {
      warn(`${p}.dur`, 'timeline-glide-overruns-lap', `this key's glide ends at ${t + dur} ms, after the ${tl.duration} ms lap — the wrap cuts it short`);
    }
  });
  if (tl.loop === true && isNum(tl.duration) && latest >= tl.duration) {
    err('timeline.duration', `must be greater than the latest key's t (${latest} ms) under loop`);
  }
  const minGap = LIMITS.minTimelineKeyInterval;
  for (const [path, list] of times) {
    const distinct = [...new Set(list)].sort((a, b) => a - b);
    for (let i = 1; i < distinct.length; i++) {
      if (distinct[i]! - distinct[i - 1]! < minGap) {
        err('timeline.keys', `keys on '${path}' at ${distinct[i - 1]} and ${distinct[i]} ms are closer than ${minGap} ms (flash safety)`);
      }
    }
    if (tl.loop === true && isNum(tl.duration)) {
      if (distinct.length > 1) {
        const wrapGap = tl.duration - distinct[distinct.length - 1]! + distinct[0]!;
        if (wrapGap < minGap) err('timeline.keys', `keys on '${path}' at ${distinct[distinct.length - 1]} ms and ${distinct[0]} ms (next lap) are closer than ${minGap} ms across the loop wrap (flash safety)`);
      } else if (distinct.length === 1 && tl.duration < minGap) {
        // One key time per lap still changes once a lap: the lap is the spacing.
        err('timeline.duration', `loop duration ${tl.duration} ms for '${path}' is shorter than ${minGap} ms, so its keys repeat faster than that (flash safety)`);
      }
    }
  }
  for (const [k, landings] of sameTimeLandings) {
    if (landings.size < 2) continue;
    const [path, t] = k.split('\u0000');
    const sorted = [...landings].sort((a, b) => a - b);
    // A snap and a long glide from one time ({dur: 0} then {dur: 24000}) is fine;
    // two landings closer than the floor are a change and a change back.
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i]! - sorted[i - 1]! < minGap) {
        err('timeline.keys', `keys on '${path}' at ${t} ms land at ${sorted[i - 1]} and ${sorted[i]} ms (their durations differ), closer than ${minGap} ms (flash safety)`);
        break;
      }
    }
  }
  // Each key was checked applied alone; keys that are each valid can still
  // combine into an invalid scene (a `clock.rate` and a `pulse.period` share
  // one flash-safety floor). Check the composed scene where it can change:
  // every key's start, end and glide quarter-points.
  if (failed || !checkApplied) return;
  const composed = (t: number, e?: SpecError): void =>
    err('timeline', `at t = ${Math.round(t)} ms the keys combine into an invalid scene — ${e ? `${e.path || '<root>'}: ${e.message}` : 'invalid'}`);
  // Stop order is judged first, and with `timelineSamples: false` too: the
  // per-key check above leaves it to this, and it reads numbers, not scenes.
  const cross = crossedStops(spec);
  if (cross?.unjudged) return err('timeline', `${cross.path}: too many close glides to check that the stops stay in order — give stops that move together the same t, dur and ease, or key them less often`);
  if (cross) return composed(cross.t, { path: cross.path, message: STOP_ORDER });
  if (!sampleComposed) return;
  // Every key boundary, plus up to 120 in-glide points: this runs at every
  // mount, so the glide sampling is budgeted — the settled states are not.
  const keyed = [...timelineTracks(spec).keys()];
  const seen = new Set<string>();
  // Each value by a short id: a drawing's path can be tens of KB, and spelling every one out per sample is most of a light sample's cost.
  const ids = new Map<unknown, number>();
  const idOf = (v: unknown): number => {
    const k = v !== null && typeof v === 'object' ? `\u0000${JSON.stringify(v)}` : v;
    let id = ids.get(k);
    if (id === undefined) ids.set(k, (id = ids.size));
    return id;
  };
  for (const t of timelineSampleTimes(spec, true, 120)) {
    const r = resolveTimelineAt(spec, t, true);
    // Only the keyed values change between samples: skip a state already judged.
    const state = keyed.map((p) => idOf(readSpecPath(r, p))).join();
    if (seen.has(state)) continue;
    seen.add(state);
    if (validateSpecPaths(r, keyed)) continue;
    return composed(t, validateSpec(structuredClone(r)).errors[0]);
  }
}

/**
 * A hex colour. A missing one is reported as missing, not as a format error
 * (F141): "must be a hex colour" sent authors who never wrote the field
 * hunting through values they had written correctly. `missing` is the
 * message for an absent value; a present but malformed one keeps the format
 * message.
 */
function color(v: unknown, path: string, err: (p: string, m: string) => void, missing = 'is required (a hex colour like #0a3a52)'): void {
  if (v === undefined) err(path, missing);
  else if (!isStr(v) || !HEX.test(v)) err(path, 'must be a hex colour like #0a3a52');
}

/** A sprite's entity colour: required unless a `colors` palette supplies it (normalizeColors fills it from `colors[0]`). */
const SPRITE_COLOR_MISSING = '`color` is required (or a `colors` palette)';
/**
 * A polygon needs its entity colour only when something paints it (F141,
 * relaxed): `use` is `polygonColorUse`'s clause naming what does.
 */
const polygonColorMissing = (use: string): string => `${SPRITE_COLOR_MISSING}: ${use}`;

type WarnFn = (path: string, code: string, message: string) => void;

/**
 * A `finish` block (spec- or sequence-level). `grain` / `dither` are bounded
 * to 0..1: at 1 they composite at their fixed maximum alphas (35 % / 25 %),
 * which is as strong as a zero-mean screen can be before it reads as the
 * subject; both stay mean-luminance-neutral at every value, so nothing here
 * is a flash bound — the finish cannot flash at any setting.
 */
function validateFinish(f: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (!isObj(f)) return err(path, 'must be an object');
  for (const k of ['grain', 'dither'] as const) {
    if (f[k] !== undefined && (!isNum(f[k]) || (f[k] as number) < 0 || (f[k] as number) > 1)) err(`${path}.${k}`, 'must be a number 0..1');
  }
  if (f.animate !== undefined && typeof f.animate !== 'boolean') err(`${path}.animate`, 'must be a boolean');
  for (const k of unknownKeys(f, KNOWN_FINISH)) {
    warn(`${path}.${k}`, 'unknown-property', `unknown finish property '${k}' — will be ignored${fieldHint(k, KNOWN_FINISH)}`);
  }
}

function validateBackground(bg: unknown, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (!isObj(bg)) return err('background', 'must be an object');
  if (bg.type === 'solid') {
    color(bg.color, 'background.color', err);
    for (const k of unknownKeys(bg, KNOWN_BG_SOLID)) {
      warn(`background.${k}`, 'unknown-property', `unknown background property '${k}' — will be ignored${fieldHint(k, KNOWN_BG_SOLID, BACKGROUND_OWNERS)}`);
    }
  } else if (bg.type === 'gradient') {
    if (!Array.isArray(bg.stops) || bg.stops.length < 2) {
      err('background.stops', 'gradient needs at least 2 stops');
    } else {
      bg.stops.forEach((s, i) => {
        if (!isObj(s) || !isNum(s.at) || s.at < 0 || s.at > 1) err(`background.stops[${i}].at`, 'must be 0..1');
        color(isObj(s) ? s.color : undefined, `background.stops[${i}].color`, err);
        if (isObj(s)) for (const k of unknownKeys(s, KNOWN_BG_STOP)) warn(`background.stops[${i}].${k}`, 'unknown-property', `unknown stop property '${k}' — will be ignored${fieldHint(k, KNOWN_BG_STOP)}`);
      });
    }
    if (bg.drift !== undefined) {
      if (!isObj(bg.drift)) err('background.drift', 'must be an object');
      else {
        if (!isNum(bg.drift.period) || bg.drift.period < LIMITS.minDriftPeriod) {
          err('background.drift.period', `must be >= ${LIMITS.minDriftPeriod} ms`);
        }
        if (bg.drift.amount !== undefined && (!isNum(bg.drift.amount) || bg.drift.amount <= 0 || bg.drift.amount > LIMITS.maxDriftAmount)) {
          err('background.drift.amount', `must be > 0 and <= ${LIMITS.maxDriftAmount}`);
        }
        for (const k of unknownKeys(bg.drift, KNOWN_BG_DRIFT)) warn(`background.drift.${k}`, 'unknown-property', `unknown drift property '${k}' — will be ignored${fieldHint(k, KNOWN_BG_DRIFT)}`);
      }
    }
    if (bg.band !== undefined) {
      if (!isObj(bg.band)) err('background.band', 'must be an object');
      else {
        color(bg.band.color, 'background.band.color', err);
        positiveScalar(bg.band.height, 'background.band.height', err);
        for (const k of unknownKeys(bg.band, KNOWN_BAND)) warn(`background.band.${k}`, 'unknown-property', `unknown band property '${k}' — will be ignored${fieldHint(k, KNOWN_BAND)}`);
      }
    }
    for (const k of unknownKeys(bg, KNOWN_BG_GRADIENT)) {
      warn(`background.${k}`, 'unknown-property', `unknown background property '${k}' — will be ignored${fieldHint(k, KNOWN_BG_GRADIENT, BACKGROUND_OWNERS)}`);
    }
  } else if (bg.type === 'field') {
    validateFieldBackground(bg, err, warn);
  } else {
    err('background.type', 'must be solid | gradient | field');
  }
}

/**
 * A `field` background. Every bound here is a rendering or safety limit:
 * `scale` is capped so a raster cell never spans more than a feature (the
 * upscaled raster would alias), `octaves` so a 96×54 raster stays cheap to
 * recompute ten times a second, and `drift.period` is floored at
 * LIMITS.minDriftPeriod — the same 10 s guard the gradient's drift carries —
 * because the drift is the ONLY way a field changes over time: with the
 * domain travelling a bounded circle once per period, no point of the field
 * can change faster than that, so a field can never strobe.
 */
function validateFieldBackground(bg: Record<string, unknown>, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (!isNum(bg.scale) || bg.scale < LIMITS.minFieldScale || bg.scale > LIMITS.maxFieldScale) {
    err('background.scale', `must be a number ${LIMITS.minFieldScale}..${LIMITS.maxFieldScale} (features across the short side)`);
  }
  if (bg.octaves !== undefined && (!isNum(bg.octaves) || !Number.isInteger(bg.octaves) || bg.octaves < 1 || bg.octaves > LIMITS.maxFieldOctaves)) {
    err('background.octaves', `must be an integer 1..${LIMITS.maxFieldOctaves}`);
  }
  if (bg.warp !== undefined && (!isNum(bg.warp) || bg.warp < 0 || bg.warp > 1)) {
    err('background.warp', 'must be a number 0..1');
  }
  if (bg.quantize !== undefined && (!isNum(bg.quantize) || !Number.isInteger(bg.quantize) || bg.quantize < 0 || bg.quantize === 1 || bg.quantize > LIMITS.maxFieldQuantize)) {
    err('background.quantize', `must be 0 (smooth) or an integer 2..${LIMITS.maxFieldQuantize}`);
  }
  if (!Array.isArray(bg.bands) || bg.bands.length < LIMITS.minFieldBands || bg.bands.length > LIMITS.maxFieldBands) {
    err('background.bands', `must be ${LIMITS.minFieldBands}..${LIMITS.maxFieldBands} hex colours`);
  } else {
    // Indexed, not forEach: forEach skips holes in a sparse array, which
    // would let a hole through validation and crash the renderer later on
    // an undefined colour.
    for (let i = 0; i < bg.bands.length; i++) color(bg.bands[i], `background.bands[${i}]`, err);
  }
  if (bg.drift !== undefined) {
    if (!isObj(bg.drift)) err('background.drift', 'must be an object');
    else {
      if (!isNum(bg.drift.period) || bg.drift.period < LIMITS.minDriftPeriod) {
        err('background.drift.period', `must be >= ${LIMITS.minDriftPeriod} ms`);
      }
      if (bg.drift.amount !== undefined && (!isNum(bg.drift.amount) || bg.drift.amount < 0 || bg.drift.amount > LIMITS.maxFieldDriftAmount)) {
        err('background.drift.amount', `must be a number 0..${LIMITS.maxFieldDriftAmount}`);
      }
      for (const k of unknownKeys(bg.drift, KNOWN_FIELD_DRIFT)) {
        warn(`background.drift.${k}`, 'unknown-property', `unknown drift property '${k}' — will be ignored${fieldHint(k, KNOWN_FIELD_DRIFT)}`);
      }
    }
  }
  if (bg.seed !== undefined && !isNum(bg.seed)) err('background.seed', 'must be a number');
  for (const k of unknownKeys(bg, KNOWN_BG_FIELD)) {
    warn(`background.${k}`, 'unknown-property', `unknown background property '${k}' — will be ignored${fieldHint(k, KNOWN_BG_FIELD, BACKGROUND_OWNERS)}`);
  }
}

const KNOWN_FLOW = new Set(['speed', 'spacing', 'length', 'width', 'color', 'alpha']);
const KNOWN_INFO = new Set(['title', 'detail', 'href', 'tags']);
/** `https://host…` or `/path`: never `javascript:`, `data:`, `//host` or a backslash a browser would read as a slash. */
const INFO_HREF = /^(https:\/\/[^\s\\/?#:][^\s\\]*|\/(?![/\\])[^\s\\]*)$/;

function validateInfo(info: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (Array.isArray(info)) {
    if (info.length > LIMITS.maxPerLayer) return err(path, `at most ${LIMITS.maxPerLayer} entries`);
    // By index, so a hole in the array is refused rather than skipped.
    for (let i = 0; i < info.length; i++) validateOneInfo(info[i], `${path}[${i}]`, err, warn);
    return;
  }
  validateOneInfo(info, path, err, warn);
}

function validateOneInfo(info: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (!isObj(info)) return err(path, 'must be an object with a title');
  for (const k of unknownKeys(info, KNOWN_INFO)) warn(`${path}.${k}`, 'unknown-property', `unknown info property '${k}' — will be ignored${fieldHint(k, KNOWN_INFO)}`);
  // Characters as JSON Schema counts them: an emoji is one, not two.
  const chars = (s: string) => [...s].length;
  if (!isStr(info.title) || info.title.trim().length === 0 || chars(info.title) > 120) err(`${path}.title`, 'must be a string of 1 to 120 characters, not all spaces');
  if (info.detail !== undefined && (!isStr(info.detail) || chars(info.detail) > 400)) err(`${path}.detail`, 'must be a string of up to 400 characters');
  if (info.href !== undefined && (!isStr(info.href) || info.href.length > 2000 || !INFO_HREF.test(info.href))) err(`${path}.href`, "must be an https:// address or a root-relative path like '/status'");
  if (info.tags !== undefined && (!Array.isArray(info.tags) || info.tags.length > 32 || !Array.from(info.tags).every((t) => isStr(t) && t.length > 0 && chars(t) <= 80))) {
    err(`${path}.tags`, 'must be up to 32 strings of 1 to 80 characters');
  }
}

function validateLayer(layer: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn, spec?: unknown): void {
  if (!isObj(layer)) return err(path, 'must be an object');

  for (const k of unknownKeys(layer, KNOWN_LAYER)) {
    if (k === 'id') {
      warn(`${path}.id`, 'misplaced-property', `'id' is not a layer property — did you mean 'key'? Use 'key' to name a layer`);
    } else if (k === 'depth') {
      warn(`${path}.depth`, 'unknown-property', `'depth' is not a layer property — use motion type 'warp' for true perspective depth, or fake parallax with size/speed/alpha across layers`);
    } else {
      warn(`${path}.${k}`, 'unknown-property', unknownMessage('layer', k, `unknown layer property '${k}' — will be ignored`, layerFieldHint(k)));
    }
  }
  if (layer.info !== undefined) validateInfo(layer.info, `${path}.info`, err, warn);
  if (!isNum(layer.count) || !Number.isInteger(layer.count) || layer.count < 1) {
    err(`${path}.count`, 'must be a positive integer');
  } else if (layer.count > LIMITS.maxPerLayer) {
    err(`${path}.count`, `at most ${LIMITS.maxPerLayer} per layer`);
  }
  if (layer.size !== undefined && (!isRange(layer.size) || layer.size[0] <= 0)) {
    err(`${path}.size`, rangeMsg(spec));
  }
  // F24: a `size` still inside the sprite here was not aliased by `validateSpec`
  // (or this is the pure `ignoredPropertyPaths` path). One warning, worded for
  // the case — `validateSprite` skips the key so it never doubles up.
  if (isObj(layer.sprite) && layer.sprite.size !== undefined) {
    const kind = layer.sprite.kind as string;
    if (LAYER_SIZED_SPRITES.has(kind)) {
      warn(`${path}.sprite.size`, 'misplaced-property', layer.size !== undefined
        ? `${SPRITE_SIZE_MISPLACED} — layer.size is also set, so the layer's value wins and sprite.size is ignored`
        : SPRITE_SIZE_MISPLACED);
    } else {
      const field = SPRITE_SIZE_FIELD[kind];
      warn(`${path}.sprite.size`, 'unknown-property', field
        ? `unknown sprite property 'size' — will be ignored; a ${kind} sprite is sized by its ${field}`
        : `unknown sprite property 'size' — will be ignored`);
    }
  }
  // F162 (X939): a px size in a text sprite's `font` sets the glyph size, so
  // a layer `size` beside it draws nothing different. Silent until now; the
  // renderer's rule is the same `FONT_PX_RE` test (shapes.ts). The one thing
  // `size` still does there is set how far a `bounce` / `rise` entity keeps
  // from the edges (simulate.ts `positionAt`), so those say so.
  if (layer.size !== undefined && isObj(layer.sprite) && layer.sprite.kind === 'text' && isStr(layer.sprite.font) && FONT_PX_RE.test(layer.sprite.font)) {
    const font = layer.sprite.font.length > 60 ? `${layer.sprite.font.slice(0, 57)}...` : layer.sprite.font;
    const motion = isObj(layer.motion) ? layer.motion.type : undefined;
    const margin = motion === 'bounce' || motion === 'rise' ? ` (here it only sets the ${motion} edge margin)` : '';
    warn(`${path}.size`, 'no-effect', `layer.size does not set the glyph size${margin} — the px size in font ('${font}') does; use a family-only font (e.g. 'bold monospace') to size the text by size`);
  }
  if (layer.wrap !== undefined && typeof layer.wrap !== 'boolean') err(`${path}.wrap`, 'must be a boolean');
  if (layer.flip !== undefined && typeof layer.flip !== 'boolean') err(`${path}.flip`, 'must be a boolean');

  if (layer.alpha !== undefined && (!isRange(layer.alpha) || layer.alpha[0] < 0 || layer.alpha[1] > 1)) {
    err(`${path}.alpha`, 'must be a [min,max] range within 0..1');
  }
  if (layer.blend !== undefined && !['lighter', 'screen', 'multiply'].includes(layer.blend as string)) {
    err(`${path}.blend`, "must be 'lighter' | 'screen' | 'multiply' when set");
  }
  if (layer.key !== undefined && (!isStr(layer.key) || layer.key.trim() === '')) {
    err(`${path}.key`, 'must be a non-empty string');
  }
  if (layer.opacity !== undefined && (!isNum(layer.opacity) || layer.opacity < 0 || layer.opacity > 1)) {
    err(`${path}.opacity`, 'must be a number 0..1');
  }
  if (layer.transform !== undefined) validateTransform(layer.transform, `${path}.transform`, err, warn, spec, true);
  if (layer.group !== undefined) {
    const groups = isObj(spec) && isObj(spec.groups) ? spec.groups : undefined;
    if (!isStr(layer.group)) err(`${path}.group`, 'must be the name of a `groups` entry');
    else if (!groups || !Object.prototype.hasOwnProperty.call(groups, layer.group) || !isObj(groups[layer.group])) err(`${path}.group`, `'${layer.group}' is not in \`groups\` — declare it there first`);
  }
  if (layer.position !== undefined) {
    if (!isObj(layer.position) || !isNum(layer.position.x) || !isNum(layer.position.y)) {
      err(`${path}.position`, 'must be {x, y} with numbers 0..1');
    } else {
      if (layer.position.x < 0 || layer.position.x > 1) err(`${path}.position.x`, 'must be 0..1');
      if (layer.position.y < 0 || layer.position.y > 1) err(`${path}.position.y`, 'must be 0..1');
      const [off, unit] = offsetBound(spec);
      for (const axis of ['dx', 'dy'] as const) {
        const v = layer.position[axis];
        if (v !== undefined && (!isNum(v) || Math.abs(v) > off)) {
          err(`${path}.position.${axis}`, `must be a number within ±${off} (${unit})`);
        }
      }
      for (const k of unknownKeys(layer.position, KNOWN_POSITION)) warn(`${path}.position.${k}`, 'unknown-property', `unknown position property '${k}' — will be ignored${fieldHint(k, KNOWN_POSITION)}`);
      const dataLayout = isObj(layer.layout) && (layer.layout.type === 'list' || layer.layout.type === 'table');
      if (isNum(layer.count) && layer.count !== 1 && !dataLayout) {
        err(`${path}.position`, "position requires count: 1 — or a layout of type 'list' / 'table', where it anchors the whole block");
      }
    }
  }
  if (layer.region !== undefined) {
    if (!isObj(layer.region)) err(`${path}.region`, 'must be an object');
    else {
      for (const axis of ['x', 'y'] as const) {
        const r = layer.region[axis];
        if (r !== undefined && (!isRange(r) || r[0] < 0 || r[1] > 1)) {
          err(`${path}.region.${axis}`, 'must be a [min,max] range within 0..1');
        }
      }
    }
  }
  if (layer.pulse !== undefined) {
    if (!isObj(layer.pulse)) err(`${path}.pulse`, 'must be an object');
    else {
      // 0 is no pulse: a generator can write one layer shape for its lit and unlit variants (X706).
      if (!isNum(layer.pulse.amp) || layer.pulse.amp < 0 || layer.pulse.amp > LIMITS.maxPulseAmp) {
        err(`${path}.pulse.amp`, `must be a number from 0 (no pulse) to ${LIMITS.maxPulseAmp}`);
      }
      if (!isNum(layer.pulse.period) || layer.pulse.period < LIMITS.minPulsePeriod) {
        err(`${path}.pulse.period`, `must be >= ${LIMITS.minPulsePeriod} ms (flash-safety floor)`);
      }
      if (layer.pulse.wave !== undefined) {
        if (!isObj(layer.pulse.wave)) err(`${path}.pulse.wave`, 'must be an object');
        else {
          if (!isNum(layer.pulse.wave.wavelength) || layer.pulse.wave.wavelength <= 0) {
            err(`${path}.pulse.wave.wavelength`, 'must be > 0 (px or viewport-units)');
          }
          if (layer.pulse.wave.angle !== undefined && !isNum(layer.pulse.wave.angle)) {
            err(`${path}.pulse.wave.angle`, 'must be a number (degrees)');
          }
        }
      }
    }
  }
  if (layer.spin !== undefined) {
    if (isRange(layer.spin)) {
      if (Math.abs(layer.spin[0]) > LIMITS.maxSpin || Math.abs(layer.spin[1]) > LIMITS.maxSpin) {
        err(`${path}.spin`, `each end of the range must be within ±${LIMITS.maxSpin} deg/sec`);
      }
    } else if (!isNum(layer.spin)) {
      err(`${path}.spin`, 'must be a number or a [min,max] range (degrees/sec)');
    } else if (Math.abs(layer.spin) > LIMITS.maxSpin) {
      err(`${path}.spin`, `must be within ±${LIMITS.maxSpin} deg/sec`);
    }
  }
  if (layer.rotate !== undefined) {
    if (isRange(layer.rotate)) {
      if (Math.abs(layer.rotate[0]) > LIMITS.maxRotate || Math.abs(layer.rotate[1]) > LIMITS.maxRotate) {
        err(`${path}.rotate`, `each end of the range must be within ±${LIMITS.maxRotate} degrees`);
      }
    } else if (!isNum(layer.rotate)) {
      err(`${path}.rotate`, 'must be a number or a [min,max] range (degrees)');
    } else if (Math.abs(layer.rotate) > LIMITS.maxRotate) {
      err(`${path}.rotate`, `must be within ±${LIMITS.maxRotate} degrees`);
    }
  }
  if (layer.grow !== undefined) {
    if (!isObj(layer.grow)) err(`${path}.grow`, 'must be an object');
    else {
      if (!isNum(layer.grow.amp) || layer.grow.amp <= 0 || layer.grow.amp > LIMITS.maxGrowAmp) {
        err(`${path}.grow.amp`, `must be within 0..${LIMITS.maxGrowAmp}`);
      }
      if (!isNum(layer.grow.period) || layer.grow.period < LIMITS.minPulsePeriod) {
        err(`${path}.grow.period`, `must be >= ${LIMITS.minPulsePeriod} ms (flash-safety floor)`);
      }
    }
  }

  if (layer.links !== undefined) {
    if (!isObj(layer.links)) err(`${path}.links`, 'must be an object');
    else {
      // A chain wires entities in order, so it reads neither `k` nor `maxDist`
      // — except `maxDist` as the fade distance under `falloff: true`. Both
      // are still checked when present (X541).
      const pairs = layer.links.mode === 'pairs';
      // Neither `chain` nor `pairs` looks for neighbours.
      const chain = layer.links.mode === 'chain' || pairs;
      if (pairs) {
        const list = layer.links.pairs;
        const index = (n: unknown) => isNum(n) && Number.isInteger(n) && n >= 0 && n < LIMITS.maxPerLayer;
        // `Array.from` so a hole is seen (and refused) rather than skipped.
        const pair = (p: unknown) => Array.isArray(p) && p.length === 2 && Array.from(p).every(index);
        if (!Array.isArray(list) || list.length < 1 || list.length > LIMITS.maxTotal || !Array.from(list).every(pair)) {
          err(`${path}.links.pairs`, `must be 1..${LIMITS.maxTotal} [from, to] pairs of entity indices`);
        }
        if (layer.links.to !== undefined) {
          const layers = isObj(spec) && Array.isArray(spec.layers) ? spec.layers : [];
          const target = layers.find((l) => isObj(l) && l.key === (layer.links as Record<string, unknown>).to) as Record<string, unknown> | undefined;
          if (!isStr(layer.links.to) || !target) err(`${path}.links.to`, `no layer with key '${String(layer.links.to)}'`);
          else if (layers.filter((l) => isObj(l) && l.key === (layer.links as Record<string, unknown>).to).length > 1) err(`${path}.links.to`, `more than one layer has the key '${layer.links.to}'`);
          else if (layer.links.to === layer.key) err(`${path}.links.to`, "names its own layer — leave 'to' out for wires within a layer");
          else if (target.transform !== undefined || target.group !== undefined || layer.transform !== undefined || layer.group !== undefined) {
            err(`${path}.links.to`, "a link between layers can't follow a transform or group — place both layers without one");
          }
        }
      } else {
        for (const k of ['pairs', 'to'] as const) {
          if (layer.links[k] !== undefined) warn(`${path}.links.${k}`, 'no-effect', `'${k}' is read only with mode: 'pairs'`);
        }
      }
      if (layer.links.curve !== undefined && !['line', 'x', 'y'].includes(layer.links.curve as string)) {
        err(`${path}.links.curve`, "must be 'line' | 'x' | 'y'");
      }
      const flow = layer.links.flow as unknown;
      if (flow !== undefined) {
        if (!isObj(flow)) err(`${path}.links.flow`, 'must be an object');
        else {
          for (const k of unknownKeys(flow, KNOWN_FLOW)) warn(`${path}.links.flow.${k}`, 'unknown-property', `unknown flow property '${k}' — will be ignored${fieldHint(k, KNOWN_FLOW)}`);
          positiveScalar(flow.spacing, `${path}.links.flow.spacing`, err);
          if (!isNum(flow.speed)) err(`${path}.links.flow.speed`, 'must be a number');
          // Flash safety: at most 2 dashes pass a point each second.
          else if (isNum(flow.spacing) && flow.spacing > 0 && Math.abs(flow.speed) > flow.spacing * 2) {
            err(`${path}.links.flow.speed`, `must be at most 2 × spacing (${flow.spacing * 2}) either way, so dashes pass a point no more than twice a second`);
          }
          if (flow.length !== undefined) positiveScalar(flow.length, `${path}.links.flow.length`, err);
          if (flow.width !== undefined) {
            positiveScalar(flow.width, `${path}.links.flow.width`, err);
            // Dashes are traffic, not a wash: kept too thin to flash an area.
            const max = isObj(spec) && spec.units === 'px' ? MAX_FLOW_WIDTH * LIMITS.referenceViewport : MAX_FLOW_WIDTH;
            if (isNum(flow.width) && flow.width > max) err(`${path}.links.flow.width`, `must be at most ${max}`);
          }
          if (flow.color !== undefined) color(flow.color, `${path}.links.flow.color`, err);
          if (flow.alpha !== undefined && (!isNum(flow.alpha) || flow.alpha < 0 || flow.alpha > 1)) err(`${path}.links.flow.alpha`, 'must be 0..1');
        }
      }
      if (!chain || layer.links.k !== undefined) {
        if (!isNum(layer.links.k) || !Number.isInteger(layer.links.k) || layer.links.k < 1 || layer.links.k > LIMITS.maxLinksK) {
          err(`${path}.links.k`, `must be an integer 1..${LIMITS.maxLinksK}`);
        }
      }
      if (!chain || layer.links.maxDist !== undefined || layer.links.falloff === true) {
        positiveScalar(
          layer.links.maxDist,
          `${path}.links.maxDist`,
          err,
          chain && layer.links.maxDist === undefined ? 'is required (> 0) when a chain sets falloff: true — it is the fade distance' : undefined,
        );
      }
      if (layer.links.color !== undefined) color(layer.links.color, `${path}.links.color`, err);
      if (layer.links.alpha !== undefined && (!isNum(layer.links.alpha) || layer.links.alpha < 0 || layer.links.alpha > 1)) {
        err(`${path}.links.alpha`, 'must be 0..1');
      }
      if (layer.links.width !== undefined) positiveScalar(layer.links.width, `${path}.links.width`, err);
      if (layer.links.mode !== undefined && !['nearest', 'chain', 'random', 'pairs'].includes(layer.links.mode as string)) {
        err(`${path}.links.mode`, "must be 'nearest' | 'chain' | 'random' | 'pairs'");
      }
      if (layer.links.falloff !== undefined && typeof layer.links.falloff !== 'boolean') {
        err(`${path}.links.falloff`, 'must be a boolean');
      }
      if (layer.links.closed !== undefined && typeof layer.links.closed !== 'boolean') {
        err(`${path}.links.closed`, 'must be a boolean');
      }
      if (isNum(layer.count) && layer.count > LIMITS.maxLinkLayerCount) {
        err(`${path}.links`, `layer count must be <= ${LIMITS.maxLinkLayerCount} when links is set`);
      }
    }
  }

  if (layer.layout !== undefined) {
    if (isObj(layer.layout) && (layer.layout.type === 'list' || layer.layout.type === 'table')) {
      const lay = layer.layout;
      if (lay.type === 'table' && (!isNum(lay.columns) || !Number.isInteger(lay.columns) || lay.columns < 1 || lay.columns > LIMITS.maxGridColumns)) {
        err(`${path}.layout.columns`, `must be an integer 1..${LIMITS.maxGridColumns}`);
      }
      const gapOk = (v: unknown): boolean => isNum(v) && v > 0;
      if (lay.gap !== undefined) {
        if (isNum(lay.gap)) {
          if (!gapOk(lay.gap)) err(`${path}.layout.gap`, 'must be > 0 (viewport units of min(w,h), or px)');
        } else if (isObj(lay.gap)) {
          // `{x?, y?}` on both data layouts, as documented (X615). A list is one
          // column, so only `y` (the row pitch) moves anything there.
          if (lay.gap.x !== undefined && !gapOk(lay.gap.x)) err(`${path}.layout.gap.x`, 'must be > 0');
          if (lay.gap.y !== undefined && !gapOk(lay.gap.y)) err(`${path}.layout.gap.y`, 'must be > 0');
          for (const k of unknownKeys(lay.gap, new Set(['x', 'y']))) {
            warn(`${path}.layout.gap.${k}`, 'unknown-property', `unknown gap property '${k}' — will be ignored${fieldHint(k, ['x', 'y'])}`);
          }
          if (lay.type === 'list' && lay.gap.x !== undefined) {
            warn(`${path}.layout.gap.x`, 'no-effect', 'a list is one column, so gap.x has no effect; gap.y is its row pitch (use a table for columns)');
          }
        } else {
          err(`${path}.layout.gap`, 'must be a number > 0 or { x?, y? }');
        }
      }
      const layoutKnown = new Set(lay.type === 'list' ? ['type', 'gap'] : ['type', 'columns', 'gap']);
      for (const k of unknownKeys(lay, layoutKnown)) {
        warn(`${path}.layout.${k}`, 'unknown-property', `unknown layout property '${k}' — will be ignored${fieldHint(k, layoutKnown)}`);
      }
      // A data layout reads variants in order: N labels want N strings.
      const sp = layer.sprite;
      if (isObj(sp) && isNum(layer.count)) {
        const variants = sp.kind === 'text' && Array.isArray(sp.strings) ? sp.strings.length
          : sp.kind === 'emoji' && Array.isArray(sp.glyphs) ? sp.glyphs.length
            : sp.kind === 'bar' && Array.isArray(sp.values) ? sp.values.length : null;
        // `role: 'atmosphere'` text is texture: labels that cycle or run out are the look (X807).
        const atmosphere = sp.kind === 'text' && sp.role === 'atmosphere';
        if (variants !== null && variants !== layer.count && !atmosphere) {
          warn(`${path}.count`, 'list-length-mismatch', `count is ${layer.count} but the sprite carries ${variants} ${sp.kind === 'bar' ? 'values' : 'variants'} — a ${lay.type} layout reads them in order, so they cycle or go unused`);
        }
      }
    } else if (!isObj(layer.layout) || layer.layout.type !== 'grid') {
      err(`${path}.layout`, "must be an object with type: 'grid' | 'list' | 'table'");
    } else {
      if (layer.layout.columns !== undefined && (!isNum(layer.layout.columns) || !Number.isInteger(layer.layout.columns) || layer.layout.columns < 1 || layer.layout.columns > LIMITS.maxGridColumns)) {
        err(`${path}.layout.columns`, `must be an integer 1..${LIMITS.maxGridColumns}`);
      }
      const jit = layer.layout.jitter;
      if (jit !== undefined) {
        const jitterOk = (v: unknown): boolean => isNum(v) && v >= 0 && v <= 1;
        if (isNum(jit)) {
          if (!jitterOk(jit)) err(`${path}.layout.jitter`, 'must be 0..1');
        } else if (isObj(jit)) {
          if (jit.x !== undefined && !jitterOk(jit.x)) err(`${path}.layout.jitter.x`, 'must be 0..1');
          if (jit.y !== undefined && !jitterOk(jit.y)) err(`${path}.layout.jitter.y`, 'must be 0..1');
        } else {
          err(`${path}.layout.jitter`, 'must be a number 0..1 or { x?, y? }');
        }
      }
      // With count > 1 a grid position is already an error above ("position
      // requires count: 1"), and there the grid is what keeps the count fixed,
      // so this advice is only for the singleton.
      if (layer.position !== undefined && layer.count === 1) {
        // Before F169 (X1189) a grid here did do something: it was the only way
        // to stop density scaling stacking copies of a positioned singleton at
        // 4K. A positioned `count: 1` layer is now exempt on its own, so the
        // grid neither places nor counts it — say why, so a scene that used
        // the old trick learns it can drop it.
        warn(`${path}.layout`, 'layout-with-position', 'position places the single entity, and a positioned count: 1 layer draws exactly one entity on every screen without a layout — the grid changes nothing here; remove it');
      }
    }
  }

  if (layer.life !== undefined) {
    if (!isObj(layer.life)) err(`${path}.life`, 'must be an object');
    else {
      if (layer.life.enter !== undefined && (!isNum(layer.life.enter) || layer.life.enter < 0)) {
        err(`${path}.life.enter`, 'must be >= 0 (ms)');
      }
      if (layer.life.exit !== undefined && (!isNum(layer.life.exit) || layer.life.exit < 0)) {
        err(`${path}.life.exit`, 'must be >= 0 (ms)');
      }
      if (isNum(layer.life.enter) && isNum(layer.life.exit) && layer.life.exit <= layer.life.enter) {
        err(`${path}.life.exit`, 'must be greater than life.enter');
      }
      if (layer.life.fade !== undefined && (!isNum(layer.life.fade) || layer.life.fade < 0)) {
        err(`${path}.life.fade`, 'must be >= 0 (ms)');
      }
      if (layer.life.stagger !== undefined && (!isNum(layer.life.stagger) || layer.life.stagger < 0 || layer.life.stagger > LIMITS.maxLifeStagger)) {
        err(`${path}.life.stagger`, `must be 0..${LIMITS.maxLifeStagger} ms (between successive entities' entrances)`);
      }
      const lifeKnown = new Set(['enter', 'exit', 'fade', 'stagger']);
      for (const k of unknownKeys(layer.life, lifeKnown)) {
        warn(`${path}.life.${k}`, 'unknown-property', `unknown life property '${k}' — will be ignored${fieldHint(k, lifeKnown)}`);
      }
    }
  }

  if (layer.rock !== undefined) {
    if (!isObj(layer.rock)) err(`${path}.rock`, 'must be an object { amp, period }');
    else {
      if (!isNum(layer.rock.amp) || layer.rock.amp <= 0 || layer.rock.amp > LIMITS.maxRockAmp) {
        err(`${path}.rock.amp`, `must be > 0 and <= ${LIMITS.maxRockAmp} (degrees either side of rest)`);
      }
      if (!isNum(layer.rock.period) || layer.rock.period < LIMITS.minRockPeriod) {
        err(`${path}.rock.period`, `must be >= ${LIMITS.minRockPeriod} ms (one swing there and back)`);
      }
      const rockKnown = new Set(['amp', 'period']);
      for (const k of unknownKeys(layer.rock, rockKnown)) {
        warn(`${path}.rock.${k}`, 'unknown-property', `unknown rock property '${k}' — will be ignored${fieldHint(k, rockKnown)}`);
      }
    }
  }

  if (layer.trail !== undefined) {
    if (!isObj(layer.trail)) err(`${path}.trail`, 'must be an object');
    else {
      if (!isNum(layer.trail.length) || layer.trail.length <= 0 || layer.trail.length > LIMITS.maxTrailLength) {
        err(`${path}.trail.length`, `must be > 0 and <= ${LIMITS.maxTrailLength} ms`);
      }
      if (layer.trail.fade !== undefined && (!isNum(layer.trail.fade) || layer.trail.fade < 0 || layer.trail.fade > 1)) {
        err(`${path}.trail.fade`, 'must be 0..1');
      }
    }
  }

  if (layer.emit !== undefined) {
    if (!isObj(layer.emit)) err(`${path}.emit`, 'must be an object { every, life, jitter?, grow? }');
    else {
      const em = layer.emit;
      if (!isNum(em.every) || em.every < LIMITS.minEmitEvery || em.every > LIMITS.maxEmitEvery) {
        err(`${path}.emit.every`, `must be ${LIMITS.minEmitEvery}..${LIMITS.maxEmitEvery} ms (at most one event per second per entity)`);
      }
      if (!isNum(em.life) || em.life < LIMITS.minEmitLife) {
        err(`${path}.emit.life`, `must be >= ${LIMITS.minEmitLife} ms (an event is a smooth envelope, never a cut)`);
      } else if (isNum(em.every) && em.life > em.every) {
        err(`${path}.emit.life`, 'must be <= emit.every (the visible window cannot outlast its period)');
      }
      if (em.jitter !== undefined && (!isNum(em.jitter) || em.jitter < 0 || em.jitter > 1)) {
        err(`${path}.emit.jitter`, 'must be 0..1 (0 = evenly staggered, 1 = scattered by a fixed sequence)');
      }
      if (em.grow !== undefined) {
        if (!Array.isArray(em.grow) || em.grow.length !== 2 || !isNum(em.grow[0]) || !isNum(em.grow[1])) {
          err(`${path}.emit.grow`, 'must be [from, to] size multipliers');
        } else if (em.grow[0] < 0 || em.grow[1] < 0 || em.grow[0] > LIMITS.maxEmitGrow || em.grow[1] > LIMITS.maxEmitGrow) {
          err(`${path}.emit.grow`, `each multiplier must be 0..${LIMITS.maxEmitGrow}`);
        }
      }
      // jitter 0 promises one event at a time; that only holds while a window
      // is shorter than the stagger between entities.
      if (em.jitter === 0 && isNum(em.every) && isNum(em.life) && isNum(layer.count) && layer.count > 1 && em.life > em.every / layer.count) {
        warn(`${path}.emit.life`, 'emit-overlap', `jitter 0 staggers ${layer.count} entities ${(em.every / layer.count).toFixed(0)} ms apart but each stays lit ${em.life} ms — windows overlap, so more than one event is visible at a time. Shorten life or lengthen every`);
      }
      const emitKnown = new Set(['every', 'life', 'jitter', 'grow']);
      for (const k of unknownKeys(em, emitKnown)) {
        warn(`${path}.emit.${k}`, 'unknown-property', `unknown emit property '${k}' — will be ignored${fieldHint(k, emitKnown)}`);
      }
    }
  }
  if (layer.clock !== undefined) {
    if (!isObj(layer.clock)) err(`${path}.clock`, 'must be an object { phase?, rate? }');
    else {
      const ck = layer.clock;
      if (ck.phase !== undefined && (!isNum(ck.phase) || ck.phase < 0 || ck.phase > 1)) {
        err(`${path}.clock.phase`, 'must be 0..1 (turns)');
      }
      const rate = ck.rate === undefined ? 1 : ck.rate;
      if (!isNum(rate) || rate < LIMITS.minClockRate || rate > LIMITS.maxClockRate) {
        err(`${path}.clock.rate`, `must be ${LIMITS.minClockRate}..${LIMITS.maxClockRate}`);
      } else {
        // A clocked layer pulses in unison — every entity at once — so the
        // per-entity-phase defence is gone and the period floor doubles.
        const floor = LIMITS.minClockedPeriod * rate;
        if (isObj(layer.pulse) && isNum(layer.pulse.period) && layer.pulse.period < floor) {
          err(`${path}.pulse.period`, `must be >= ${floor} ms when the layer has a clock (period / rate >= ${LIMITS.minClockedPeriod} — the whole layer breathes in unison)`);
        }
        if (isObj(layer.grow) && isNum(layer.grow.period) && layer.grow.period < floor) {
          err(`${path}.grow.period`, `must be >= ${floor} ms when the layer has a clock (period / rate >= ${LIMITS.minClockedPeriod})`);
        }
        if (isObj(layer.rock) && isNum(layer.rock.period) && layer.rock.period < floor) {
          err(`${path}.rock.period`, `must be >= ${floor} ms when the layer has a clock (period / rate >= ${LIMITS.minClockedPeriod})`);
        }
        const sp = layer.sprite;
        if (isObj(sp) && isObj(sp.cycle) && isNum(sp.cycle.period) && sp.cycle.period < floor) {
          err(`${path}.sprite.cycle.period`, `must be >= ${floor} ms when the layer has a clock (period / rate >= ${LIMITS.minClockedPeriod})`);
        }
      }
      const clockKnown = new Set(['phase', 'rate']);
      for (const k of unknownKeys(ck, clockKnown)) {
        warn(`${path}.clock.${k}`, 'unknown-property', `unknown clock property '${k}' — will be ignored${fieldHint(k, clockKnown)}`);
      }
    }
  }
  validateSprite(layer.sprite, `${path}.sprite`, err, warn, spec, layer.links);
  validateMotion(layer.motion, `${path}.motion`, err, warn, spec);
}

function validateSprite(sprite: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn, spec?: unknown, links?: unknown): void {
  if (!isObj(sprite)) return err(path, 'must be an object');

  let knownSet: Set<string>;
  if (sprite.kind === 'emoji') {
    knownSet = KNOWN_EMOJI;
    if (!Array.isArray(sprite.glyphs) || sprite.glyphs.length === 0 || !sprite.glyphs.every(isStr)) {
      err(`${path}.glyphs`, 'must be a non-empty array of strings');
    }
    validateCycle(sprite, path, err);
  } else if (sprite.kind === 'text') {
    knownSet = KNOWN_TEXT;
    if (!Array.isArray(sprite.strings) || sprite.strings.length === 0 || !sprite.strings.every(isStr)) {
      err(`${path}.strings`, 'must be a non-empty array of strings');
    }
    if (sprite.color !== undefined) color(sprite.color, `${path}.color`, err);
    if (sprite.font !== undefined && !isStr(sprite.font)) {
      err(`${path}.font`, 'must be a string');
    }
    if (sprite.align !== undefined && !['left', 'center', 'right'].includes(sprite.align as string)) {
      err(`${path}.align`, 'must be left | center | right');
    }
    if (sprite.baseline !== undefined && !['top', 'middle', 'bottom'].includes(sprite.baseline as string)) {
      err(`${path}.baseline`, 'must be top | middle | bottom');
    }
    if (sprite.maxWidth !== undefined) positiveScalar(sprite.maxWidth, `${path}.maxWidth`, err, 'must be a positive number');
    validateTextRole(sprite, path, err);
    validateCycle(sprite, path, err);
  } else if (sprite.kind === 'circle') {
    knownSet = KNOWN_CIRCLE;
    if (!isRange(sprite.radius) || sprite.radius[0] <= 0) err(`${path}.radius`, rangeMsg(spec));
    color(sprite.color, `${path}.color`, err, SPRITE_COLOR_MISSING);
    if (sprite.soft !== undefined && typeof sprite.soft !== 'boolean') err(`${path}.soft`, 'must be a boolean');
    validatePalette(sprite, path, err);
  } else if (sprite.kind === 'ring') {
    knownSet = KNOWN_RING;
    if (!isRange(sprite.radius) || sprite.radius[0] <= 0) err(`${path}.radius`, rangeMsg(spec));
    color(sprite.color, `${path}.color`, err, SPRITE_COLOR_MISSING);
    if (sprite.width !== undefined) positiveScalar(sprite.width, `${path}.width`, err);
    validatePalette(sprite, path, err);
  } else if (sprite.kind === 'streak') {
    knownSet = KNOWN_STREAK;
    if (!isRange(sprite.length) || sprite.length[0] <= 0) err(`${path}.length`, rangeMsg(spec));
    color(sprite.color, `${path}.color`, err, SPRITE_COLOR_MISSING);
    if (sprite.width !== undefined) positiveScalar(sprite.width, `${path}.width`, err);
    validatePalette(sprite, path, err);
  } else if (sprite.kind === 'rect') {
    knownSet = KNOWN_RECT;
    if (!isRange(sprite.width) || sprite.width[0] <= 0) err(`${path}.width`, rangeMsg(spec));
    if (sprite.aspect !== undefined && (!isRange(sprite.aspect) || sprite.aspect[0] <= 0)) {
      err(`${path}.aspect`, 'must be a [min,max] range of positive height/width ratios');
    }
    if (sprite.feather !== undefined && (!isNum(sprite.feather) || sprite.feather < 0 || sprite.feather > 1)) {
      err(`${path}.feather`, 'must be 0..1 (fraction of the half-size that fades out)');
    }
    color(sprite.color, `${path}.color`, err, SPRITE_COLOR_MISSING);
    validatePalette(sprite, path, err);
  } else if (sprite.kind === 'bar') {
    knownSet = KNOWN_BAR;
    if (!Array.isArray(sprite.values) || sprite.values.length === 0 || sprite.values.length > LIMITS.maxPerLayer || !sprite.values.every((v) => isNum(v) && v >= 0)) {
      err(`${path}.values`, `must be 1..${LIMITS.maxPerLayer} numbers >= 0`);
    }
    positiveScalar(sprite.length, `${path}.length`, err, 'must be > 0 (full-scale bar length)');
    positiveScalar(sprite.thickness, `${path}.thickness`, err);
    if (sprite.max !== undefined) positiveScalar(sprite.max, `${path}.max`, err);
    if (sprite.direction !== undefined && !['right', 'left', 'up', 'down'].includes(sprite.direction as string)) {
      err(`${path}.direction`, "must be 'right' | 'left' | 'up' | 'down'");
    }
    color(sprite.color, `${path}.color`, err, SPRITE_COLOR_MISSING);
    validatePalette(sprite, path, err);
  } else if (sprite.kind === 'polygon') {
    knownSet = KNOWN_POLYGON;
    if (!isRange(sprite.radius) || sprite.radius[0] <= 0) err(`${path}.radius`, rangeMsg(spec, 'circumradius'));
    if (sprite.sides !== undefined && sprite.points !== undefined) {
      err(`${path}.sides`, 'use sides (a regular polygon) or points (a custom one), not both');
    }
    if (sprite.sides !== undefined && (!isNum(sprite.sides) || !Number.isInteger(sprite.sides) || sprite.sides < LIMITS.minPolygonSides || sprite.sides > LIMITS.maxPolygonSides)) {
      err(`${path}.sides`, `must be an integer ${LIMITS.minPolygonSides}..${LIMITS.maxPolygonSides}`);
    }
    if (sprite.points !== undefined) validateShapePoints(sprite.points, `${path}.points`, 3, err);
    if (sprite.parts !== undefined) {
      // A multi-colour drawing: paint lives on each part, never on the sprite.
      for (const k of ['path', 'points', 'sides', 'gradient', 'stroke', 'fill', 'fillRule'] as const) {
        if (sprite[k] !== undefined) err(`${path}.${k}`, `with parts, put ${k} on each part (or drop parts)`);
      }
      if (!Array.isArray(sprite.parts) || sprite.parts.length === 0 || sprite.parts.length > MAX_PATH_PARTS) {
        err(`${path}.parts`, `must be 1..${MAX_PATH_PARTS} parts, each { path, color?, gradient?, stroke?, fill?, fillRule?, opacity? }`);
      } else {
        sprite.parts.forEach((part: unknown, i: number) => {
          const pp = `${path}.parts[${i}]`;
          if (!isObj(part)) return err(pp, 'must be { path, color?, gradient?, stroke?, fill?, fillRule?, opacity? }');
          validatePathPiece(part, pp, err, warn);
          if (part.color !== undefined) color(part.color, `${pp}.color`, err);
          if (part.opacity !== undefined && (!isNum(part.opacity) || part.opacity < 0 || part.opacity > 1)) err(`${pp}.opacity`, 'must be 0..1');
          for (const k of unknownKeys(part, KNOWN_PATH_PART)) warn(`${pp}.${k}`, 'unknown-property', `unknown part property '${k}' — will be ignored${fieldHint(k, KNOWN_PATH_PART)}`);
        });
      }
    } else if (sprite.path !== undefined) {
      if (sprite.points !== undefined || sprite.sides !== undefined) err(`${path}.path`, 'use path, points or sides, not more than one');
      validatePathPiece(sprite, path, err, warn);
    } else if (sprite.points !== undefined) {
      // A points polygon with path paint draws as the closed path through its points (X711).
      validatePiecePaint(sprite, path, err, warn);
      if (sprite.fillRule !== undefined) warn(`${path}.fillRule`, 'unknown-property', 'fillRule applies only to a path — ignored');
    } else {
      for (const k of ['gradient', 'stroke', 'fill'] as const) if (sprite[k] !== undefined) err(`${path}.${k}`, `${k} applies only to a polygon with a path, points or parts`);
      if (sprite.fillRule !== undefined) warn(`${path}.fillRule`, 'unknown-property', 'fillRule applies only to a path — ignored');
    }
    if (sprite.span !== undefined || sprite.origin !== undefined) {
      if (sprite.path === undefined && sprite.parts === undefined) err(`${path}.span`, 'span and origin apply only to a polygon with a path (or parts)');
      if (sprite.span !== undefined && !['box', 'width', 'height', 'screen'].includes(sprite.span as string)) err(`${path}.span`, "must be 'box' | 'width' | 'height' | 'screen'");
      if (sprite.origin !== undefined && !(Array.isArray(sprite.origin) && sprite.origin.length === 2 && sprite.origin.every((v: unknown) => isNum(v) && Math.abs(v) <= 1))) err(`${path}.origin`, 'must be [x, y] in the unit box (-1..1): the point placed at the position');
    }
    if (sprite.soft !== undefined && typeof sprite.soft !== 'boolean') err(`${path}.soft`, 'must be a boolean');
    // The entity colour is optional when nothing paints it: a gradient fill,
    // stroke-only line art, or parts that each carry their own paint.
    if (sprite.color !== undefined || sprite.colors !== undefined) color(sprite.color, `${path}.color`, err, SPRITE_COLOR_MISSING);
    else {
      const colorUse = polygonColorUse(sprite, links);
      if (colorUse !== null) err(`${path}.color`, polygonColorMissing(colorUse));
    }
    validatePalette(sprite, path, err);
  } else if (sprite.kind === 'stroke') {
    knownSet = KNOWN_STROKE;
    if (!isRange(sprite.length) || sprite.length[0] <= 0) err(`${path}.length`, rangeMsg(spec, "the mark's bounding size"));
    validateShapePoints(sprite.points, `${path}.points`, 2, err);
    if (sprite.width !== undefined) positiveScalar(sprite.width, `${path}.width`, err);
    if (sprite.curve !== undefined && sprite.curve !== 'smooth' && sprite.curve !== 'linear') err(`${path}.curve`, "must be 'smooth' | 'linear'");
    if (sprite.taper !== undefined && typeof sprite.taper !== 'boolean') err(`${path}.taper`, 'must be a boolean');
    if (sprite.orient !== undefined && typeof sprite.orient !== 'boolean') err(`${path}.orient`, 'must be a boolean');
    if (sprite.draw !== undefined) validateDraw(sprite.draw, `${path}.draw`, err, warn);
    color(sprite.color, `${path}.color`, err, SPRITE_COLOR_MISSING);
    validatePalette(sprite, path, err);
  } else if (sprite.kind === 'textBlock') {
    knownSet = KNOWN_TEXT_BLOCK;
    // `""` is legal and draws nothing (F148, X732) — the blank a keyed
    // caption swaps to between lines, as `strings: [""]` is on a `text` sprite.
    if (typeof sprite.text !== 'string') {
      err(`${path}.text`, 'must be a string ("" draws nothing)');
    } else if (sprite.text.length > LIMITS.maxTextBlockLength) {
      err(`${path}.text`, `must be at most ${LIMITS.maxTextBlockLength} characters`);
    }
    if (Array.isArray(sprite.maxWidth)) {
      err(`${path}.maxWidth`, 'must be a single number (viewport fraction), not a [min,max] range');
    } else if (!isNum(sprite.maxWidth) || sprite.maxWidth <= 0 || sprite.maxWidth > LIMITS.maxTextBlockMaxWidth) {
      err(`${path}.maxWidth`, `must be a positive number up to ${LIMITS.maxTextBlockMaxWidth} (viewport fraction)`);
    }
    if (Array.isArray(sprite.fontSize)) {
      err(`${path}.fontSize`, 'must be a single number (viewport fraction), not a [min,max] range');
    } else if (!isNum(sprite.fontSize) || sprite.fontSize < LIMITS.minTextBlockFontSize || sprite.fontSize > LIMITS.maxTextBlockFontSize) {
      err(`${path}.fontSize`, `must be between ${LIMITS.minTextBlockFontSize} and ${LIMITS.maxTextBlockFontSize} (viewport fraction)`);
    }
    if (sprite.lineHeight !== undefined && (!isNum(sprite.lineHeight) || sprite.lineHeight < 0.5 || sprite.lineHeight > 4)) {
      err(`${path}.lineHeight`, 'must be between 0.5 and 4 (multiplier)');
    }
    if (sprite.align !== undefined && !['left', 'center', 'right'].includes(sprite.align as string)) {
      err(`${path}.align`, "must be 'left' | 'center' | 'right'");
    }
    if (sprite.color !== undefined) color(sprite.color, `${path}.color`, err);
    if (sprite.anchor !== undefined && !TEXT_BLOCK_ANCHORS.has(sprite.anchor as string)) {
      err(`${path}.anchor`, "must be 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right'");
    }
    if (sprite.font !== undefined) {
      if (!isStr(sprite.font) || sprite.font.trim() === '') {
        err(`${path}.font`, 'must be a non-empty string (family and/or weight)');
      } else if (FONT_SIZE_RE.test(sprite.font)) {
        err(`${path}.font`, 'must name a family and/or weight only — fontSize owns the size');
      }
    }
    if (sprite.opacity !== undefined && (!isNum(sprite.opacity) || sprite.opacity < 0 || sprite.opacity > 1)) {
      err(`${path}.opacity`, 'must be a number between 0 and 1');
    }
    validateTextRole(sprite, path, err);
    if (sprite.number !== undefined) {
      const n = sprite.number as unknown;
      if (!isObj(n)) err(`${path}.number`, 'must be { value, decimals?, prefix?, suffix?, grouping?, minDigits? }');
      else {
        if (!isNum(n.value)) err(`${path}.number.value`, 'must be a finite number');
        if (n.decimals !== undefined && (!isNum(n.decimals) || !Number.isInteger(n.decimals) || n.decimals < 0 || n.decimals > LIMITS.maxTextNumberDecimals)) {
          err(`${path}.number.decimals`, `must be a whole number 0..${LIMITS.maxTextNumberDecimals}`);
        }
        for (const k of ['prefix', 'suffix'] as const) {
          const v = n[k];
          if (v !== undefined && (!isStr(v) || v.length > LIMITS.maxTextAffix)) err(`${path}.number.${k}`, `must be a string of at most ${LIMITS.maxTextAffix} characters`);
        }
        if (n.grouping !== undefined && typeof n.grouping !== 'boolean') err(`${path}.number.grouping`, 'must be a boolean');
        if (n.minDigits !== undefined && (!isNum(n.minDigits) || !Number.isInteger(n.minDigits) || n.minDigits < 1 || n.minDigits > LIMITS.maxTextNumberMinDigits)) {
          err(`${path}.number.minDigits`, `must be a whole number 1..${LIMITS.maxTextNumberMinDigits} (integer digits, zero-padded)`);
        }
        for (const k of unknownKeys(n, KNOWN_TEXT_NUMBER)) warn(`${path}.number.${k}`, 'unknown-property', `unknown number property '${k}' — will be ignored${fieldHint(k, KNOWN_TEXT_NUMBER)}`);
      }
    }
    if (sprite.reveal !== undefined) {
      const rv = sprite.reveal as Record<string, unknown>;
      if (typeof rv !== 'object' || rv === null || Array.isArray(rv)) {
        err(`${path}.reveal`, 'must be an object');
      } else {
        for (const k of Object.keys(rv)) {
          if (!KNOWN_REVEAL.has(k)) err(`${path}.reveal.${k}`, `unknown reveal field${fieldHint(k, KNOWN_REVEAL)}`);
        }
        if (rv.progress !== undefined && (!isNum(rv.progress) || rv.progress < 0 || rv.progress > 1)) {
          err(`${path}.reveal.progress`, 'must be a number between 0 and 1');
        }
        if (rv.mode !== undefined && !['typewriter', 'word', 'line', 'glyphFade'].includes(rv.mode as string)) {
          err(`${path}.reveal.mode`, "must be 'typewriter' | 'word' | 'line' | 'glyphFade'");
        }
        if (rv.fade !== undefined && (!isNum(rv.fade) || rv.fade <= 0 || rv.fade > 1)) {
          err(`${path}.reveal.fade`, 'must be between 0 (exclusive) and 1 (fraction of progress)');
        }
        if (rv.speed !== undefined && (!isNum(rv.speed) || rv.speed < 0 || rv.speed > LIMITS.maxRevealSpeed)) {
          err(`${path}.reveal.speed`, `must be between 0 and ${LIMITS.maxRevealSpeed} (graphemes/sec)`);
        }
        if (rv.rise !== undefined) {
          if (!isNum(rv.rise) || rv.rise < 0 || rv.rise > LIMITS.maxRevealRise) err(`${path}.reveal.rise`, `must be 0..${LIMITS.maxRevealRise} (em below the line a glyph rises from)`);
          else if (rv.mode !== 'glyphFade') warn(`${path}.reveal.rise`, 'unknown-property', "rise applies to mode 'glyphFade' only — will be ignored");
        }
        if (rv.caret !== undefined && typeof rv.caret !== 'boolean') {
          const caret = rv.caret as Record<string, unknown>;
          if (typeof caret !== 'object' || caret === null || Array.isArray(caret)) {
            err(`${path}.reveal.caret`, 'must be a boolean or an object');
          } else {
            for (const k of Object.keys(caret)) {
              if (!KNOWN_REVEAL_CARET.has(k)) err(`${path}.reveal.caret.${k}`, `unknown caret field${fieldHint(k, KNOWN_REVEAL_CARET)}`);
            }
            if (caret.blink !== undefined && (!isNum(caret.blink) || caret.blink <= 0 || caret.blink > LIMITS.maxCaretBlinkHz)) {
              err(`${path}.reveal.caret.blink`, `must be between 0 (exclusive) and ${LIMITS.maxCaretBlinkHz} Hz (flash safety)`);
            }
            if (caret.color !== undefined) color(caret.color, `${path}.reveal.caret.color`, err);
          }
        }
      }
    }
  } else {
    err(`${path}.kind`, 'must be emoji | text | circle | ring | streak | rect | bar | polygon | stroke | textBlock');
    return;
  }

  for (const k of unknownKeys(sprite, knownSet)) {
    // `size` is kind-dependent (aliased for emoji/text, ignored elsewhere), so
    // it is warned about in `validateLayer`, which can see `layer.size`.
    if (k === 'size') continue;
    if (LAYER_PROPS_ON_SPRITE.has(k)) {
      warn(`${path}.${k}`, 'misplaced-property', `'${k}' belongs on the layer, not inside sprite — move it up one level`);
    } else {
      // A layer field (`opacity`, `position`, `transform`, …) outranks a sibling kind
      // that shares the name: a circle's `opacity` is the layer's, not textBlock's.
      const hint = KNOWN_LAYER.has(k) ? ` — '${k}' belongs on the layer` : fieldHint(k, knownSet, SPRITE_OWNERS);
      warn(`${path}.${k}`, 'unknown-property', `unknown sprite property '${k}' — will be ignored${hint}`);
    }
  }
}

/** Shared colors[] + colorWeights[] validation for circle/ring/streak/rect sprites. */
function validatePalette(sprite: Record<string, unknown>, path: string, err: (p: string, m: string) => void): void {
  if (sprite.colors !== undefined) {
    if (!Array.isArray(sprite.colors) || sprite.colors.length === 0) {
      err(`${path}.colors`, 'must be a non-empty array of hex colours');
    } else {
      sprite.colors.forEach((c: unknown, ci: number) => color(c, `${path}.colors[${ci}]`, err));
    }
  }
  if (sprite.colorWeights !== undefined) {
    if (!Array.isArray(sprite.colors)) {
      err(`${path}.colorWeights`, 'requires colors to be set');
    } else if (!Array.isArray(sprite.colorWeights) || sprite.colorWeights.length !== sprite.colors.length) {
      err(`${path}.colorWeights`, 'must be an array the same length as colors');
    } else if (!sprite.colorWeights.every((v: unknown) => isNum(v) && v >= 0) || !sprite.colorWeights.some((v: unknown) => isNum(v) && v > 0)) {
      err(`${path}.colorWeights`, 'weights must be >= 0 with at least one > 0');
    }
  }
}

/** `role` on `text` / `textBlock`: a declaration of intent, one of two words. */
function validateTextRole(sprite: Record<string, unknown>, path: string, err: (p: string, m: string) => void): void {
  if (sprite.role !== undefined && !TEXT_ROLES.has(sprite.role as string)) {
    err(`${path}.role`, "must be 'read' | 'atmosphere'");
  }
}

function validateCycle(sprite: Record<string, unknown>, path: string, err: (p: string, m: string) => void): void {
  if (sprite.cycle === undefined) return;
  if (!isObj(sprite.cycle)) return err(`${path}.cycle`, 'must be an object');
  if (!isNum(sprite.cycle.period) || sprite.cycle.period < LIMITS.minCyclePeriod) {
    err(`${path}.cycle.period`, `must be >= ${LIMITS.minCyclePeriod} ms (flash-safety floor)`);
  }
}

function validateMotion(motion: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn, spec?: unknown): void {
  if (!isObj(motion)) return err(path, 'must be an object');
  const isViewport = !isObj(spec) || (spec as Record<string, unknown>).units !== 'px';
  const refVp = isObj(spec) && isNum((spec as Record<string, unknown>).referenceViewport) ? (spec as Record<string, unknown>).referenceViewport as number : LIMITS.referenceViewport;
  const speedCap = isViewport ? LIMITS.maxSpeed / refVp : LIMITS.maxSpeed;
  const speedOk = (v: unknown, p: string): void => {
    if (!isRange(v)) err(p, 'must be a [min,max] range');
    else if (v[0] < 0) err(p, 'speed lower bound must be >= 0');
    else if (v[1] > speedCap) err(p, `speed exceeds cap ${isViewport ? speedCap.toFixed(2) + ' viewport-units/sec' : LIMITS.maxSpeed + ' px/sec'}`);
  };
  // `bob` / `sway` are amplitudes in min(w,h) units, not px (X575): `bob: 4`
  // swings a layer four screen-heights each way. A warning, not an error —
  // stored scenes carry px-sized values (8–24) and must still recall.
  const wobbleCap = isViewport ? LIMITS.maxWobble : LIMITS.maxWobble * refVp;
  const wobbleCheck = (v: unknown, p: string, name: string, axis: string): void => {
    if (!isNum(v) || Math.abs(v) <= wobbleCap) return;
    const px = isViewport ? ` (≈${Math.round(Math.abs(v) * refVp)} px at ${refVp} px)` : '';
    warn(p, 'motion-amplitude', `${name} ${v} is a ${axis} swing of ${isViewport ? `${Math.abs(v)}× min(w, h)` : `${Math.abs(v)} px`}${px} each way, so entities leave the frame — ${name} is in ${isViewport ? 'min(w, h) units, not px' : 'px'}; typical ${isViewport ? '0.002–0.02' : '2–20 px'}, at most ${isViewport ? wobbleCap : Math.round(wobbleCap) + ' px'} before this warning`);
  };

  let knownSet: Set<string>;
  if (motion.type === 'drift') {
    knownSet = KNOWN_DRIFT;
    speedOk(motion.speed, `${path}.speed`);
    if (motion.angle !== undefined && !isNum(motion.angle)) err(`${path}.angle`, 'must be a number (degrees)');
    if (motion.bidirectional !== undefined && typeof motion.bidirectional !== 'boolean') err(`${path}.bidirectional`, 'must be a boolean');
    if (motion.bob !== undefined && !isNum(motion.bob)) err(`${path}.bob`, 'must be a number');
    else wobbleCheck(motion.bob, `${path}.bob`, 'bob', 'vertical');
    validateEase(motion.ease, `${path}.ease`, err, warn);
    if (isRange(motion.speed) && motion.speed[1] < 1 && !isViewport) {
      warn(`${path}.speed`, 'near-zero-speed', `max speed is ${motion.speed[1]} px/sec — entities will appear frozen. Typical range: 10–200 px/sec`);
    }
  } else if (motion.type === 'rise') {
    knownSet = KNOWN_RISE;
    speedOk(motion.speed, `${path}.speed`);
    if (motion.sway !== undefined && !isNum(motion.sway)) err(`${path}.sway`, 'must be a number');
    else wobbleCheck(motion.sway, `${path}.sway`, 'sway', 'horizontal');
    validateEase(motion.ease, `${path}.ease`, err, warn);
    if (isRange(motion.speed) && motion.speed[1] < 1 && !isViewport) {
      warn(`${path}.speed`, 'near-zero-speed', `max speed is ${motion.speed[1]} px/sec — entities will appear frozen. Typical range: 5–80 px/sec`);
    }
  } else if (motion.type === 'bounce') {
    knownSet = KNOWN_BOUNCE;
    speedOk(motion.speed, `${path}.speed`);
    if (isRange(motion.speed) && motion.speed[1] < 1 && !isViewport) {
      warn(`${path}.speed`, 'near-zero-speed', `max speed is ${motion.speed[1]} px/sec — entities will appear frozen. Typical range: 20–150 px/sec`);
    }
  } else if (motion.type === 'static') {
    knownSet = KNOWN_STATIC;
  } else if (motion.type === 'orbit') {
    knownSet = KNOWN_ORBIT;
    if (!isRange(motion.speed)) err(`${path}.speed`, 'must be a [min,max] range');
    else {
      if (Math.abs(motion.speed[0]) > LIMITS.maxOrbitSpeed || Math.abs(motion.speed[1]) > LIMITS.maxOrbitSpeed) err(`${path}.speed`, `orbit speed exceeds cap ${LIMITS.maxOrbitSpeed} deg/sec`);
      if (Math.max(Math.abs(motion.speed[0]), Math.abs(motion.speed[1])) < 1) {
        warn(`${path}.speed`, 'near-zero-speed', `orbit speed is under 1 deg/sec — it plays as written, but one lap takes over 6 minutes (at 0 there is no lap), so it can read as still. Keep it for a deliberate slow orbit; typical range: 5–60 deg/sec`);
      }
    }
    if (!isRange(motion.radius) || motion.radius[0] <= 0) err(`${path}.radius`, rangeMsg(spec));
    if (motion.center !== undefined) {
      if (!isObj(motion.center)) {
        err(`${path}.center`, 'must be {x, y} (0..1) or { layer: key }');
      } else if ('layer' in motion.center) {
        if (!isStr(motion.center.layer) || motion.center.layer.trim() === '') {
          err(`${path}.center.layer`, 'must be a non-empty layer key');
        } else if (isObj(spec) && Array.isArray((spec as Record<string, unknown>).layers)) {
          // Scene-graph lite: parent must exist, be a single entity, and not itself
          // orbit a layer (strictly one level deep — keeps positionAt analytic).
          const layers = (spec as { layers: unknown[] }).layers;
          const parent = layers.find((l) => isObj(l) && l.key === (motion.center as { layer: string }).layer) as Record<string, unknown> | undefined;
          if (!parent) {
            err(`${path}.center.layer`, `no layer with key '${motion.center.layer}'`);
          } else {
            if (parent.count !== 1) err(`${path}.center.layer`, 'parent layer must have count: 1');
            const pm = parent.motion;
            if (isObj(pm) && pm.type === 'orbit' && isObj(pm.center) && 'layer' in pm.center) {
              err(`${path}.center.layer`, 'parent may not itself orbit a layer (one level deep only)');
            }
          }
        }
      } else if (!isNum(motion.center.x) || !isNum(motion.center.y)) {
        err(`${path}.center`, 'must be {x, y} with numbers 0..1');
      } else {
        if (motion.center.x < 0 || motion.center.x > 1) err(`${path}.center.x`, 'must be 0..1');
        if (motion.center.y < 0 || motion.center.y > 1) err(`${path}.center.y`, 'must be 0..1');
      }
    }
  } else if (motion.type === 'wander') {
    knownSet = KNOWN_WANDER;
    validateEase(motion.ease, `${path}.ease`, err, warn);
    speedOk(motion.speed, `${path}.speed`);
    if (motion.angle !== undefined && !isNum(motion.angle)) err(`${path}.angle`, 'must be a number (degrees)');
    const meanderCap = isViewport ? LIMITS.maxMeander / refVp : LIMITS.maxMeander;
    if (motion.meander !== undefined && (!isNum(motion.meander) || motion.meander <= 0 || motion.meander > meanderCap)) {
      err(`${path}.meander`, `must be > 0 and <= ${isViewport ? meanderCap.toFixed(3) + ' viewport-units' : LIMITS.maxMeander + ' px'}`);
    }
    if (motion.coherence !== undefined && (!isNum(motion.coherence) || motion.coherence < 0 || motion.coherence > 1)) {
      err(`${path}.coherence`, 'must be 0..1');
    }
  } else if (motion.type === 'warp') {
    knownSet = KNOWN_WARP;
    if (!isRange(motion.speed) || motion.speed[0] < 0) err(`${path}.speed`, 'must be a [min,max] range >= 0 (depth-units/sec)');
    else if (motion.speed[1] > LIMITS.maxWarpSpeed) err(`${path}.speed`, `warp speed exceeds cap ${LIMITS.maxWarpSpeed} depth-units/sec`);
    if (motion.center !== undefined) {
      if (!isObj(motion.center) || !isNum(motion.center.x) || !isNum(motion.center.y)) {
        err(`${path}.center`, 'must be {x, y} with numbers 0..1');
      } else {
        if (motion.center.x < 0 || motion.center.x > 1) err(`${path}.center.x`, 'must be 0..1');
        if (motion.center.y < 0 || motion.center.y > 1) err(`${path}.center.y`, 'must be 0..1');
      }
    }
  } else if (motion.type === 'path') {
    knownSet = KNOWN_PATH;
    if (!Array.isArray(motion.points) || motion.points.length < LIMITS.minPathPoints || motion.points.length > LIMITS.maxPathPoints) {
      err(`${path}.points`, `must be an array of ${LIMITS.minPathPoints}..${LIMITS.maxPathPoints} points`);
    } else {
      motion.points.forEach((p: unknown, pi: number) => {
        if (!isObj(p) || !isNum(p.x) || !isNum(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) {
          err(`${path}.points[${pi}]`, 'must be {x, y} with numbers 0..1');
        }
      });
    }
    if (!isNum(motion.duration) || motion.duration < LIMITS.minPathDuration) {
      err(`${path}.duration`, `must be >= ${LIMITS.minPathDuration} ms`);
    }
    if (motion.curve !== undefined && motion.curve !== 'linear' && motion.curve !== 'smooth') {
      err(`${path}.curve`, "must be 'linear' | 'smooth'");
    }
    if (motion.closed !== undefined && typeof motion.closed !== 'boolean') err(`${path}.closed`, 'must be a boolean');
    const scatterCap = isViewport ? LIMITS.maxMeander / refVp : LIMITS.maxMeander;
    if (motion.scatter !== undefined && (!isNum(motion.scatter) || motion.scatter <= 0 || motion.scatter > scatterCap)) {
      err(`${path}.scatter`, `must be > 0 and <= ${isViewport ? scatterCap.toFixed(3) + ' viewport-units' : LIMITS.maxMeander + ' px'}`);
    }
    if (motion.phase !== undefined && (!isNum(motion.phase) || motion.phase < 0 || motion.phase >= 1)) {
      err(`${path}.phase`, 'must be a number, 0 <= phase < 1 (the fraction of the lap at t = 0)');
    }
    if (motion.loop !== undefined && motion.loop !== 'loop' && motion.loop !== 'once' && motion.loop !== 'hold') {
      err(`${path}.loop`, "must be 'loop' | 'once' | 'hold'");
    }
  } else {
    err(`${path}.type`, 'must be drift | rise | bounce | static | orbit | wander | warp | path');
    return;
  }

  for (const k of unknownKeys(motion, knownSet)) {
    warn(`${path}.${k}`, 'unknown-property', unknownMessage('motion', k, `unknown motion property '${k}' — will be ignored`, fieldHint(k, knownSet, MOTION_OWNERS)));
  }
}

const isPair = (v: unknown, lim = 2): boolean => Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]) && Math.abs(v[0]) <= lim && Math.abs(v[1]) <= lim;

/** Most parts one multi-colour path drawing may have. */
const MAX_PATH_PARTS = 256;

/** A path piece — a path polygon itself, or one of its parts: the d string, fill, fill rule, gradient, stroke. */
/**
 * Geometry verdicts by fill rule, fill and d string. A timeline check
 * re-validates a keyed layer's every part at each sample time, and most of
 * those parts never change, so the flatten-and-bound walk runs once per path.
 */
const pathVerdicts = new Map<string, string | null>();
/** Key bytes held: a morph's in-between paths are each new and up to 64 KB long. */
let pathVerdictBytes = 0;

const NO_AREA = 'must enclose an area (at least 3 points), or set fill: false and a stroke for line art';
const NO_LINE = 'must draw at least one line (2+ points)';
/**
 * Nesting depth of a timeline check. A path a key sets (or glides through)
 * may collapse to nothing — an eye that blinks shut, a ring that shrinks to
 * a point — and draws nothing at that moment rather than rejecting the
 * scene (X583). The base spec's own paths still must draw something.
 */
let keyedPathDepth = 0;

/**
 * The largest magnitude any number in a path may have. A drawing lives in
 * the -1..1 box, so nothing it draws needs more; past it are only numbers
 * that break a flattener. An arc radius beyond ~9e12 makes
 * `acos(1 - tolerance / r)` exactly 0, so the segment count is +Infinity,
 * and a `1e400` token is Infinity outright, so the count is NaN. shapes.ts
 * then clamps the curve or silently drops it, and the path still passed —
 * but the iPhone and Apple TV flatteners before 2026-11 converted that count
 * to an Int and crashed on every screen that loaded the scene (audit
 * 2026-11-18 #6). Refusing the numbers here protects the builds already
 * installed. 1e6 leaves arcs huge enough to read as straight lines.
 */
const MAX_PATH_NUMBER = 1e6;
/** An exponent, or a run of 7 digits before any point: without either, every number in a path is under 1e6. */
const MAYBE_BIG_NUMBER = /[eE]|(?:^|[^.\d])\d{7}/;
/**
 * Every number token in `d`, read with shapes.ts's own tokenizer. Known
 * limitation: arc flags written without separators ("a1 1 0 011 1") stay one
 * token here, where the flattener splits them, so a packed run with 7+ digits
 * before the point (`a1 1 0 1000000.5 0`) is refused although it draws. No
 * minifier writes that; refusing is the safe side for the installed apps.
 */
function pathNumberProblem(d: string): string | null {
  if (!MAYBE_BIG_NUMBER.test(d)) return null;
  for (const t of d.match(PATH_TOKENS) ?? []) {
    if (t.length === 1 && /[a-zA-Z]/.test(t)) continue;
    if (!(Math.abs(Number(t)) <= MAX_PATH_NUMBER)) {
      return `has the number ${t.length > 24 ? `${t.slice(0, 24)}…` : t}; every number in a path must be finite and within ±${MAX_PATH_NUMBER} (the drawing lives in the -1..1 box — an arc that flat is a straight line, L)`;
    }
  }
  return null;
}

/**
 * The unit-box refusal: how far the path reaches, and the step that always
 * fixes it (X1520). What else keeps the drawing looking the same depends on the
 * rest of the sprite, so that recipe lives in FORMAT.md, not in this sentence.
 */
function outsideUnitBox(flat: { points: readonly (readonly number[])[]; lines: readonly { points: readonly (readonly number[])[] }[] }): string {
  let reach = 0;
  for (const pts of [flat.points, ...flat.lines.map((l) => l.points)]) {
    for (const [x, y] of pts) reach = Math.max(reach, Math.abs(x!), Math.abs(y!));
  }
  const by = Math.ceil(reach * 1000) / 1000;
  return `must stay inside the -1..1 unit box (curves included) — reaches ${by}: divide its coordinates and arc radii by ${by}, but not an arc's rotation or flags. ` +
    `That shrinks the drawing: multiply radius by ${by} to keep its size, and if it has a stroke, gradient, origin, span, soft or parts, see "Refitting a drawing" in FORMAT.md`;
}

function pathGeometryProblem(d: string, rule: PathFillRule, filled: boolean): string | null {
  const key = `${rule}|${filled ? 1 : 0}|${d}`;
  const hit = pathVerdicts.get(key);
  if (hit !== undefined) return hit;
  const flat = flattenPath(d, rule);
  const problem = pathNumberProblem(d) ?? (flat.error ? `not a usable path: ${flat.error}`
    : flat.pointCount > MAX_PATH_POINTS ? `flattens to ${flat.pointCount} points; at most ${MAX_PATH_POINTS}`
    // Bounds first: a keyed path may collapse (NO_AREA/NO_LINE are waived), but its stroke must still stay in the box.
    : !flat.within(1.0001) ? outsideUnitBox(flat)
    : filled && flat.pointCount < 3 ? NO_AREA
    : !filled && flat.lineCount === 0 ? NO_LINE
    : null);
  if (pathVerdicts.size >= 1024 || pathVerdictBytes + key.length > 2_000_000) {
    pathVerdicts.clear();
    pathVerdictBytes = 0;
  }
  pathVerdicts.set(key, problem);
  pathVerdictBytes += key.length;
  return problem;
}

function validatePathPiece(piece: Record<string, unknown>, path: string, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (typeof piece.path !== 'string' || piece.path.length === 0 || piece.path.length > 65536) {
    err(`${path}.path`, 'must be an SVG path d string (1..65536 chars) in the -1..1 unit box');
  } else {
    const problem = pathGeometryProblem(piece.path, (piece.fillRule as PathFillRule | undefined) ?? 'auto', piece.fill !== false);
    if (problem && !(keyedPathDepth > 0 && (problem === NO_AREA || problem === NO_LINE))) err(`${path}.path`, problem);
  }
  validatePiecePaint(piece, path, err, warn);
  if (piece.fillRule !== undefined && !['auto', 'nonzero', 'evenodd'].includes(piece.fillRule as string)) err(`${path}.fillRule`, "must be 'auto' | 'nonzero' | 'evenodd'");
}

/** The paint a path piece (or a points polygon) carries: `fill`, `gradient`, `stroke`. */
function validatePiecePaint(piece: Record<string, unknown>, path: string, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (piece.fill !== undefined && typeof piece.fill !== 'boolean') err(`${path}.fill`, 'must be a boolean');
  if (piece.fill === false && piece.stroke === undefined) err(`${path}.fill`, 'fill: false draws nothing without a stroke');
  if (piece.gradient !== undefined) validatePathGradient(piece.gradient, `${path}.gradient`, err, warn);
  if (piece.stroke !== undefined) validatePathStroke(piece.stroke, `${path}.stroke`, err, warn);
}

/** A path gradient: linear {from, to} or radial {center, radius, focus?}, 2..8 stops, in unit-box coordinates. */
function validatePathGradient(g: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (!isObj(g)) return err(path, "must be { type: 'linear', from, to, stops } or { type: 'radial', center, radius, stops }");
  if (g.type === 'linear') {
    if (!isPair(g.from)) err(`${path}.from`, 'must be [x, y] in unit-box coordinates (-2..2)');
    if (!isPair(g.to)) err(`${path}.to`, 'must be [x, y] in unit-box coordinates (-2..2)');
  } else if (g.type === 'radial') {
    if (!isPair(g.center)) err(`${path}.center`, 'must be [x, y] in unit-box coordinates (-2..2)');
    if (!isNum(g.radius) || g.radius <= 0 || g.radius > 4) err(`${path}.radius`, 'must be > 0 and <= 4 (unit-box units)');
    if (g.focus !== undefined && !isPair(g.focus)) err(`${path}.focus`, 'must be [x, y] in unit-box coordinates (-2..2)');
  } else {
    return err(`${path}.type`, "must be 'linear' | 'radial'");
  }
  const gradientKnown = KNOWN_PATH_GRADIENT[g.type as 'linear' | 'radial'];
  for (const k of unknownKeys(g, gradientKnown)) warn(`${path}.${k}`, 'unknown-property', `unknown ${g.type} gradient property '${k}' — will be ignored${fieldHint(k, gradientKnown, GRADIENT_OWNERS)}`);
  if (g.units !== undefined && g.units !== 'box' && g.units !== 'part') err(`${path}.units`, "must be 'box' (the drawing's unit box, default) | 'part' (the part's own box, -1..1)");
  if (!Array.isArray(g.stops) || g.stops.length < 2 || g.stops.length > 8) return err(`${path}.stops`, 'must be 2..8 stops');
  let last = -Infinity;
  g.stops.forEach((st: unknown, i: number) => {
    if (!isObj(st)) return err(`${path}.stops[${i}]`, 'must be { at, color, opacity? }');
    if (!isNum(st.at) || st.at < 0 || st.at > 1 || st.at < last) err(`${path}.stops[${i}].at`, STOP_ORDER);
    else last = st.at;
    color(st.color, `${path}.stops[${i}].color`, err);
    if (st.opacity !== undefined && (!isNum(st.opacity) || st.opacity < 0 || st.opacity > 1)) err(`${path}.stops[${i}].opacity`, 'must be 0..1');
    for (const k of unknownKeys(st, KNOWN_PATH_STOP)) warn(`${path}.stops[${i}].${k}`, 'unknown-property', `unknown stop property '${k}' — will be ignored${fieldHint(k, KNOWN_PATH_STOP)}`);
  });
}

/** A path stroke: colour, width in unit-box units, optional opacity / join / cap. */
function validatePathStroke(st: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (!isObj(st)) return err(path, "must be { color, width, opacity?, join?, cap?, draw? }");
  color(st.color, `${path}.color`, err, '`color` is required on a stroke (a hex colour like #0a3a52); a stroke does not inherit the entity colour');
  if (!isNum(st.width) || st.width <= 0 || st.width > 0.5) err(`${path}.width`, 'must be > 0 and <= 0.5 (unit-box units, not a fraction of min(width, height): 0.01 is 1% of the drawing\'s half-size, so it draws width × radius × min(width, height) px (width × radius px under units: "px") and 0.5 is half the radius — raise the radius for a heavier line)');
  if (st.opacity !== undefined && (!isNum(st.opacity) || st.opacity < 0 || st.opacity > 1)) err(`${path}.opacity`, 'must be 0..1');
  if (st.join !== undefined && !['round', 'miter', 'bevel'].includes(st.join as string)) err(`${path}.join`, "must be 'round' | 'miter' | 'bevel'");
  if (st.cap !== undefined && !['round', 'butt', 'square'].includes(st.cap as string)) err(`${path}.cap`, "must be 'round' | 'butt' | 'square'");
  if (st.draw !== undefined) validateDraw(st.draw, `${path}.draw`, err, warn);
  for (const k of unknownKeys(st, KNOWN_PATH_STROKE)) warn(`${path}.${k}`, 'unknown-property', `unknown stroke property '${k}' — will be ignored${fieldHint(k, KNOWN_PATH_STROKE)}`);
}

/** A wipe transition's edge: shape, origin, angle and feather. */
function validateWipe(tr: Record<string, unknown>, path: string, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (tr.shape !== undefined && tr.shape !== 'circle' && tr.shape !== 'line') err(`${path}.shape`, "must be 'circle' | 'line'");
  if (tr.origin !== undefined) {
    const o = tr.origin;
    if (!isObj(o) || !isNum(o.x) || !isNum(o.y) || o.x < 0 || o.x > 1 || o.y < 0 || o.y > 1) err(`${path}.origin`, 'must be { x, y } with each 0..1 (where the iris opens)');
    else if (tr.shape === 'line') err(`${path}.origin`, "applies to shape 'circle' only — a line wipe sweeps along `angle`");
  }
  if (tr.angle !== undefined) {
    if (!isNum(tr.angle) || Math.abs(tr.angle) > 360) err(`${path}.angle`, 'must be degrees, -360..360 (0 = left to right, 90 = top to bottom)');
    else if (tr.shape !== 'line') err(`${path}.angle`, "applies to shape 'line' only — an iris opens from `origin`");
  }
  if (tr.feather !== undefined && (!isNum(tr.feather) || tr.feather < 0 || tr.feather > 1)) err(`${path}.feather`, 'must be 0..1 (the edge width, as a fraction of the distance it travels)');
  // The wipe's own keys are checked with every transition's in validateSequence.
  if (isObj(tr.origin)) {
    for (const k of Object.keys(tr.origin)) {
      if (k !== 'x' && k !== 'y') warn(`${path}.origin.${k}`, 'unknown-property', `unknown origin property '${k}' — origin takes x and y; will be ignored${fieldHint(k, ['x', 'y'])}`);
    }
  }
}

/**
 * `unknown-property` warnings for an idle-sequence envelope, its segments
 * and their transitions (vork-review A7: a typo there used to pass silently
 * end to end). A scene field written one level too high gets told where it
 * belongs. `text` on a non-morph transition is already an error, so it is
 * not reported twice; neither is an unrecognised transition `type`.
 */
function warnUnknownSequenceKeys(seq: Record<string, unknown>, warn: WarnFn): void {
  for (const k of unknownKeys(seq, KNOWN_SEQUENCE)) {
    const hint = KNOWN_TOP.has(k) ? " — a scene field: it belongs on each segment's `scene` (or the `bed`)" : fieldHint(k, KNOWN_SEQUENCE);
    warn(k, 'unknown-property', `unknown sequence property '${k}' — will be ignored${hint}`);
  }
  if (!Array.isArray(seq.segments)) return;
  seq.segments.forEach((s: unknown, i: number) => {
    if (!isObj(s)) return;
    const p = `segments[${i}]`;
    for (const k of unknownKeys(s, KNOWN_SEGMENT)) {
      const hint = k === 'dur'
        ? " — a segment's length is `duration` (ms); `dur` belongs to its `transition`"
        : KNOWN_TOP.has(k) ? " — a scene field: put it under this segment's `scene`" : fieldHint(k, KNOWN_SEGMENT);
      warn(`${p}.${k}`, 'unknown-property', `unknown segment property '${k}' — will be ignored${hint}`);
    }
    const tr = s.transition;
    if (!isObj(tr) || typeof tr.type !== 'string' || !Object.prototype.hasOwnProperty.call(KNOWN_TRANSITION, tr.type)) return;
    const type = tr.type;
    for (const k of unknownKeys(tr, KNOWN_TRANSITION[type]!)) {
      if (k === 'text') continue; // an error on every non-morph transition already
      const hint = k === 'dur' && type === 'cut' ? ' — a cut is instant; `dur` applies to morph, fade and wipe' : fieldHint(k, KNOWN_TRANSITION[type]!, TRANSITION_OWNERS);
      warn(`${p}.transition.${k}`, 'unknown-property', `unknown ${type} property '${k}' — will be ignored${hint}`);
    }
  });
}

/** A line's draw-on span: `{ start?, end?, mode? }`, each a fraction of its arc length 0..1. */
function validateDraw(d: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (!isObj(d)) return err(path, "must be { start?, end?, mode? } — fractions of the line, 0..1; mode 'run' | 'each'");
  for (const k of ['start', 'end'] as const) {
    const v = d[k];
    if (v !== undefined && (!isNum(v) || v < 0 || v > 1)) err(`${path}.${k}`, 'must be 0..1 (a fraction of the line\'s length)');
  }
  if (d.mode !== undefined && d.mode !== 'run' && d.mode !== 'each') err(`${path}.mode`, "must be 'run' (one pen run through every subpath, default) | 'each' (every subpath draws at once)");
  for (const k of Object.keys(d)) if (k !== 'start' && k !== 'end' && k !== 'mode') warn(`${path}.${k}`, 'unknown-property', `unknown draw property '${k}' — draw takes start, end and mode; will be ignored${fieldHint(k, ['start', 'end', 'mode'])}`);
}

/** `points` for polygon/stroke: 2..24 (or 3..24) unit pairs inside the −1..1 box. */
function validateShapePoints(points: unknown, path: string, min: number, err: (p: string, m: string) => void): void {
  if (!Array.isArray(points) || points.length < min || points.length > LIMITS.maxShapePoints) {
    // Only a polygon (3 points or more) has a `path` to move to.
    const more = min === 3 && Array.isArray(points) && points.length > LIMITS.maxShapePoints
      ? ` — got ${points.length}; for more points write the outline as \`path\`` : '';
    return err(path, `must be ${min}..${LIMITS.maxShapePoints} [x, y] pairs in unit coordinates (-1..1)${more}`);
  }
  for (let i = 0; i < points.length; i++) {
    const pt: unknown = points[i]; // by index, so a sparse array's holes are rejected too
    if (!Array.isArray(pt) || pt.length !== 2 || !isNum(pt[0]) || !isNum(pt[1]) || Math.abs(pt[0]) > 1 || Math.abs(pt[1]) > 1) {
      err(`${path}[${i}]`, 'must be an [x, y] pair with each coordinate in -1..1');
    }
  }
}

function validateEase(ease: unknown, path: string, err: (p: string, m: string) => void, warn: WarnFn): void {
  if (ease === undefined) return;
  if (!isObj(ease)) return err(path, "must be an object { type: 'settle' | 'buoyant', tau }");
  if (ease.type !== 'settle' && ease.type !== 'buoyant') err(`${path}.type`, "must be 'settle' | 'buoyant'");
  if (!isNum(ease.tau) || ease.tau < LIMITS.minEaseTau || ease.tau > LIMITS.maxEaseTau) {
    err(`${path}.tau`, `must be ${LIMITS.minEaseTau}..${LIMITS.maxEaseTau} ms`);
  }
  for (const k of unknownKeys(ease, new Set(['type', 'tau']))) {
    warn(`${path}.${k}`, 'unknown-property', `unknown ease property '${k}' — will be ignored${fieldHint(k, ['type', 'tau'])}`);
  }
}

/** Narrowing helper: validate + cast. Throws with a joined message when invalid. */
export function assertValidSpec(spec: unknown): SaverSpec {
  const r = validateSpec(spec);
  if (!r.valid) {
    throw new Error(`invalid saver spec:\n${r.errors.map((e) => `  ${e.path || '<root>'}: ${e.message}`).join('\n')}`);
  }
  return spec as SaverSpec;
}

/**
 * Validate a sequence envelope. Each segment's `scene` goes through `validateSpec`;
 * sequence-level rules (segment count, duration floors, key uniqueness, transition
 * bounds) are checked here.
 */
export function validateSequence(seq: unknown): ValidationResult {
  // Normalize each segment's scene (F3: colors-without-color auto-default).
  // Best effort: a frozen scene is repaired on a copy by validateSpec below.
  try {
    if (isObj(seq) && Array.isArray(seq.segments)) {
      for (const seg of seq.segments) {
        if (isObj(seg) && isObj((seg as Record<string, unknown>).scene)) {
          normalizeColors((seg as Record<string, unknown>).scene);
        }
      }
    }
    if (isObj(seq) && isObj(seq.bed)) normalizeColors(seq.bed);
  } catch { /* read-only input */ }
  const errors: SpecError[] = [];
  const warnings: SpecWarning[] = [];
  const err = (path: string, message: string): void => void errors.push({ path, message: message + enumHint(seq, path, message) });

  if (!isObj(seq)) return { valid: false, errors: [{ path: '', message: 'sequence must be an object' }], warnings: [] };

  if (seq.format !== 'idle-sequence') err('format', "must be 'idle-sequence'");
  if (seq.schemaVersion !== SCHEMA_VERSION) err('schemaVersion', `must be ${SCHEMA_VERSION}`);
  if (!isStr(seq.id) || seq.id.trim() === '') err('id', 'must be a non-empty string');
  if (!isStr(seq.label) || seq.label.trim() === '') err('label', 'must be a non-empty string');
  if (seq.seed !== undefined && !isNum(seq.seed)) err('seed', 'must be a number');
  if (typeof seq.loop !== 'boolean') err('loop', 'must be a boolean');
  if (seq.sync !== undefined && seq.sync !== 'mount' && seq.sync !== 'epoch') err('sync', "must be 'mount' | 'epoch'");
  if (seq.wrapMorph !== undefined && typeof seq.wrapMorph !== 'boolean') err('wrapMorph', 'must be a boolean');
  if (seq.finish !== undefined) validateFinish(seq.finish, 'finish', err, (p, code, message) => void warnings.push({ path: p, code, message }));
  warnUnknownSequenceKeys(seq, (p, code, message) => void warnings.push({ path: p, code, message }));

  if (!Array.isArray(seq.segments) || seq.segments.length === 0) {
    err('segments', 'must be a non-empty array');
    return { valid: false, errors, warnings };
  }

  if (seq.segments.length > LIMITS.maxSegments) {
    err('segments', `at most ${LIMITS.maxSegments} segments`);
  }

  const keys = new Set<string>();
  let hasDurationless = false;

  for (let i = 0; i < seq.segments.length; i++) {
    const s = seq.segments[i];
    const p = `segments[${i}]`;
    if (!isObj(s)) { err(p, 'must be an object'); continue; }

    if (!isStr(s.key) || s.key.trim() === '') {
      err(`${p}.key`, 'must be a non-empty string');
    } else if (keys.has(s.key as string)) {
      err(`${p}.key`, `duplicate key '${s.key}'`);
    } else {
      keys.add(s.key as string);
    }

    if (s.duration !== undefined) {
      if (hasDurationless) {
        err(`${p}.duration`, 'a segment after a durationless segment may not have a duration');
      }
      if (!isNum(s.duration) || s.duration < LIMITS.minSegmentDuration) {
        err(`${p}.duration`, `must be >= ${LIMITS.minSegmentDuration} ms`);
      }
    } else {
      if (i < seq.segments.length - 1) {
        err(`${p}.duration`, 'only the final segment may omit duration');
      }
      hasDurationless = true;
    }

    if (s.advance !== undefined && !['auto', 'input', 'either'].includes(s.advance as string)) {
      err(`${p}.advance`, "must be 'auto' | 'input' | 'either'");
    }

    if (s.transition !== undefined) {
      if (!isObj(s.transition)) {
        err(`${p}.transition`, 'must be an object');
      } else if (s.transition.type === 'morph' || s.transition.type === 'fade' || s.transition.type === 'wipe') {
        if (!isNum(s.transition.dur) || s.transition.dur < LIMITS.minTransitionDur || s.transition.dur > LIMITS.maxTransitionDur) {
          err(`${p}.transition.dur`, `must be a number between ${LIMITS.minTransitionDur} and ${LIMITS.maxTransitionDur}`);
        }
        if (s.transition.type === 'wipe') validateWipe(s.transition, `${p}.transition`, err, (wp, code, message) => void warnings.push({ path: wp, code, message }));
      } else if (s.transition.type !== 'cut') {
        err(`${p}.transition.type`, "must be 'cut', 'morph', 'fade' or 'wipe'");
      }
      if (isObj(s.transition) && s.transition.text !== undefined) {
        if (s.transition.type !== 'morph') {
          err(`${p}.transition.text`, 'is a morph option (fade and wipe already change whole frames; cut has no window)');
        } else if (s.transition.text !== 'step' && s.transition.text !== 'crossfade' && s.transition.text !== 'dip') {
          err(`${p}.transition.text`, "must be 'step' | 'crossfade' | 'dip'");
        }
      }
    }

    if (isObj(s.scene)) {
      const sceneResult = validateSpec(s.scene);
      for (const e of sceneResult.errors) errors.push({ path: `${p}.scene.${e.path}`, message: e.message });
      if (sceneResult.warnings) {
        for (const w of sceneResult.warnings) warnings.push({ path: `${p}.scene.${w.path}`, code: w.code, message: w.message });
      }
    } else {
      err(`${p}.scene`, 'must be a valid SaverSpec object');
    }
  }

  if (seq.loop === true && hasDurationless) {
    err('loop', 'loop: true requires all segments to have a duration');
  }

  // The bed: a full SaverSpec, live alongside whichever segment is up.
  if (seq.bed !== undefined) {
    if (!isObj(seq.bed)) {
      err('bed', 'must be a SaverSpec object');
    } else {
      const bedResult = validateSpec(seq.bed);
      for (const e of bedResult.errors) errors.push({ path: `bed.${e.path}`, message: e.message });
      for (const w of bedResult.warnings ?? []) warnings.push({ path: `bed.${w.path}`, code: w.code, message: w.message });
      if (bedResult.valid) {
        const entityTotal = (spec: unknown): number =>
          isObj(spec) && Array.isArray(spec.layers)
            ? spec.layers.reduce<number>((n, l) => n + (isObj(l) && isNum(l.count) ? l.count : 0), 0)
            : 0;
        const bedTotal = entityTotal(seq.bed);
        const largest = seq.segments.reduce<number>((m, s) => Math.max(m, isObj(s) ? entityTotal(s.scene) : 0), 0);
        if (bedTotal + largest > LIMITS.maxTotal) {
          err('bed', `bed entities ${bedTotal} + largest segment ${largest} = ${bedTotal + largest} exceeds cap ${LIMITS.maxTotal} (the two are live at once)`);
        }
        // The bed owns the ground: a segment background is never painted over it.
        seq.segments.forEach((s, i) => {
          if (isObj(s) && isObj(s.scene) && s.scene.background !== undefined) {
            warnings.push({
              path: `segments[${i}].scene.background`,
              code: 'bed-hides-segment-background',
              message: `segment ${i} declares a background but the sequence has a bed — segments render transparently over the bed, so this background is never painted`,
            });
          }
        });
      }
    }
  }

  // Warn when morph is requested but signatures differ (will fall back to cut)
  if (errors.length === 0 && Array.isArray(seq.segments)) {
    for (let i = 0; i < seq.segments.length; i++) {
      const s = seq.segments[i];
      if (!isObj(s) || !isObj(s.transition) || s.transition.type !== 'morph') continue;
      const next = seq.segments[i + 1];
      if (!next || !isObj(next) || !isObj(s.scene) || !isObj(next.scene)) continue;
      const sigA = structuralSignature(s.scene as unknown as SaverSpec);
      const sigB = structuralSignature((next as Record<string, unknown>).scene as unknown as SaverSpec);
      if (sigA !== sigB) {
        warnings.push({
          path: `segments[${i}].transition`,
          code: 'morph-structural-mismatch',
          message: `segments ${i}→${i + 1} differ structurally (${describeStructuralDifferences(s.scene as unknown as SaverSpec, (next as Record<string, unknown>).scene as unknown as SaverSpec)}): morph will fall back to cut`,
        });
      } else if (s.scene.timeline === undefined && (next as Record<string, unknown> & { scene: Record<string, unknown> }).scene.timeline === undefined
        && morphNothingMorphable(s.scene as unknown as SaverSpec, (next as Record<string, unknown>).scene as unknown as SaverSpec, { textCrossfade: s.transition.text === 'crossfade' || s.transition.text === 'dip' })) {
        // Structural twins whose only differences are values lerpSpec steps
        // (strings — textBlock.text above all). The morph runs, but every
        // frame of it shows segment i+1: it reads as a cut. A warning, never
        // an error, so every stored sequence stays valid.
        warnings.push({
          path: `segments[${i}].transition`,
          code: 'morph-nothing-morphable',
          message: `segments ${i}→${i + 1} differ only in values morph cannot interpolate (strings such as textBlock.text step on the first frame): the morph will look like a cut — fade text via colour or reveal.progress`,
        });
      }
    }
  }

  // `wrapMorph`: say why the wrap will still be a cut, when it will.
  if (errors.length === 0 && seq.wrapMorph === true) {
    const sq = seq as unknown as IdleSequence;
    const last = sq.segments.length - 1;
    const lastTr = sq.segments[last]?.transition;
    let why: string | null = null;
    if (sq.loop !== true) why = 'the sequence does not loop';
    else if (last < 1) why = 'there is only one segment';
    else if (lastTr?.type !== 'morph') why = 'the last segment declares no morph transition';
    else if (structuralSignature(sq.segments[last]!.scene) !== structuralSignature(sq.segments[0]!.scene)) why = `segment ${last} and segment 0 differ structurally (${describeStructuralDifferences(sq.segments[last]!.scene, sq.segments[0]!.scene)})`;
    else if (morphChainRoot(sq, last) !== 0) why = `the lap is not one morph chain (segment ${morphChainRoot(sq, last)} starts a new chain), so the wrap would jump seeds`;
    if (why || !canWrapMorph(sq)) {
      warnings.push({ path: 'wrapMorph', code: 'wrap-morph-inactive', message: `wrapMorph has no effect: ${why ?? 'the wrap cannot morph'} — the wrap stays a cut` });
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function assertValidSequence(seq: unknown): IdleSequence {
  const r = validateSequence(seq);
  if (!r.valid) {
    throw new Error(`invalid sequence:\n${r.errors.map((e) => `  ${e.path || '<root>'}: ${e.message}`).join('\n')}`);
  }
  return seq as IdleSequence;
}
