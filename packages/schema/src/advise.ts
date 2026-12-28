import { createRng } from '@idle-screens/core';
import { analyzeFlashes, srgbToLinear } from '@idle-screens/validator';
import { additivePlate, backgroundLuma, backgroundRgb, backgroundRgbAt, colourSeparation, hexLuma, hexRgb, legibilityRatio, multiplyPlate, relativeLuminance, sourceOverPlate, spriteHex, spriteInks, type Rgb } from './luma';
import { buriedAreaOf, COHESION_T, cohesionOf, seamsWorthWarning } from './cohesion';
import { FONT_PX_RE, UNPAINTED_COLOR, barFraction, entityColor, isShapedSprite, flattenSprite, gradientStopWeights, isPathPolygon, lineInkArea, partInkArea, partsCompositeAlone, pathFrame, pathInkArea, pathParts, polygonArea, polygonInkArea, polygonPoints, ruleArea, type PolygonSprite, type ResolvedPart } from './shapes';
import { breakTextBlock, textBlockText, buildEntities, entityScales, linkEdges, linkFlowWidth, linkMaxDistPx, linkPairs, positionAt, revealState, rotationAt, textBlockAnchorOffset, textMetricsClassFor, textWidthEm, textWords, WARP_MAX_SCALE, type Entity } from './simulate';
import { describeStructuralDifferences, morphNothingMorphable, readSpecPath, structuralSignature } from './steer';
import { luminanceGrid } from './perceive';
import { groupOf, mapBox, paintMap, paintOpacity, paintSize, paintStretch, type Box as ScreenBox, type Pt } from './paint';
import { DEFAULT_KEY_DUR, resolveTimelineAt, timelineSampleTimes, timelineTracks, withoutTimeline } from './timeline';
import { flashSampleTimes, lumaKeyTimes } from './flash-timeline';
import { SEAMLESS_PERIOD_KINDS, periodWithoutTimeline } from './period';
import { LIMITS, type IdleSequence, type LayerSpec, type SaverSpec, type SpecWarning, type WarningBox } from './types';

/**
 * Minimum RGB-space colour distance (see `colourSeparation`) between a layer
 * and its background before the layer stops reading as a distinct thing.
 *
 * Calibrated against real specs rather than picked: a layer painted the literal
 * background hex measures 0.000, a near-background dark-on-dark layer ~0.036,
 * while every one of the 15 shipped examples and all 150 style-eval screens
 * clear it except the genuinely-flawed ones. Note this is a *colour* distance —
 * a Seurat-style gold-on-grey field separates by 0.39 here but only 0.013 in
 * luma, which is exactly why the measure is not luminance-based.
 */
const LOW_CONTRAST_FLOOR = 0.05;

/**
 * A spec that declares `density: 'sparse'` is promising a mostly-empty frame.
 * Above this alpha-weighted coverage the promise is broken (2 % of the frame
 * is a comfortable field, not restraint — `lanterns` measures ~1.5 %).
 */
const SPARSE_DECLARED_MAX_COVERAGE = 0.02;

/**
 * WCAG AA floor for body text. Only layers that declare `role: 'read'` are
 * measured against it — atmospheric text is texture, not copy, and the
 * shipped examples paint it at 2–3:1 on purpose.
 */
const READ_LEGIBILITY_FLOOR = 4.5;

/** A `role: 'read'` box closer than this to any edge is in the overscan / bezel zone. */
const READ_SAFE_AREA = 0.05;
/** Undeclared text this long is judged as a caption for `text-safe-area`. */
const CAPTION_MIN_WORDS = 5;

/**
 * Alpha-weighted area (in viewport-areas) that additive `lighter`/`screen`
 * layers stack onto the frame before the analytic model is warned that it can
 * no longer see what it is measuring. The analytic luminance/dominance model
 * sums glow splats with no saturation ceiling, so a stack that clips to white
 * on a real canvas reports tame numbers and zero advisories (F35 — a
 * 250-entity white/cream `lighter` stack came back coverage 0.25, meanLuminance
 * 0.25, advisories []). Measured: the brightest shipped examples (`aurora`,
 * `warp-tunnel`) sit at 0.1, the recommended "80 tiny soft circles at alpha
 * 0.2" atmosphere at 0.0, and that stack at 2.0 — so 1.0 is an order of
 * magnitude above anything shipped and still half of the known blowout.
 */
const ADDITIVE_INK_CEILING = 1.0;

/**
 * Mean turn rate, in degrees a second, above which a spinning layer breaks a
 * `motionIntensity: 'calm'` declaration. About three times the fastest shipped
 * calm spin (`sakura`'s near petals at 32°/s); confetti tumbling on a
 * [-220, 220] range averages 110.
 */
const CALM_MAX_SPIN = 90;

/** Key boundaries of one window the near-limit flash check resolves: 10 is 5 flashes a second, past the gate's line. */
const NEAR_FLASH_MAX_BOUNDARIES = 10;

/** True when a region window is butted against an edge on the given axis and
 *  is a band rather than the whole axis — the shape of a deliberate anchor
 *  (a skyline along the bottom, a ceiling of stars along the top). */
function edgeAnchored(range: [number, number] | undefined): boolean {
  if (!range) return false;
  const [a, b] = range;
  return (a <= 0.02 || b >= 0.98) && b - a <= 0.6;
}

/**
 * Non-blocking advisory warnings for a valid spec. Does NOT replace validateSpec —
 * call advise only on specs that have already passed validation.
 */
export function adviseSpec(
  spec: SaverSpec,
  viewport = { width: 1920, height: 1080 },
  /**
   * Sample point. `perceiveScene` forwards its own `t`/`seed` so the advisories
   * describe the same scene its other channels do — without them a caller
   * perceiving at t = 30 s would get `form` for that instant beside an
   * `overlap-seams` advisory computed for a different one.
   *
   * `backgroundSeed` is separate from `seed` because a sequence's
   * `inkOverBed` (the segment's ink layers judged against the bed's
   * background — see `perceiveSequenceFrame`) mixes two scenes with
   * potentially different seeds: `seed` drives the ink layers' own entity
   * stream, `backgroundSeed` samples the bed's field. Defaults to `seed` —
   * every other caller has one scene and one seed for both.
   *
   * `until` bounds the timeline times the over-time checks sample (a
   * sequence segment's `duration`): a segment never plays past its end.
   */
  opts: { t?: number; seed?: number; backgroundSeed?: number; until?: number } = {},
): SpecWarning[] {
  // Which layers never show in this scene — paint opacity (the layer's own ×
  // its group's) 0 at every key boundary of its timeline, or simply 0 without
  // one. A timed piece keeps every prop in every act and hides the unused
  // ones; judging those would bury the real advisories. Without `opacity` or
  // `groups` no layer is hidden and every check below runs as it always has.
  const hidden = hiddenLayers(spec);
  // The timeline as authored, for the checks that read it over time.
  const authored = spec;
  // Which layers a timeline key can change (F145, X776): text counts as
  // static only when no key touches it. Null without a timeline.
  const keyed = keyedLayers(authored);
  // …and which of them a key can move: an additive one may then sweep under any text.
  const swept = sweptLayers(authored);
  // A `timeline` resolves at the sample time; without one this is `spec` itself.
  spec = resolveTimelineAt(spec, opts.t ?? COHESION_T);
  // F160 (X969): without an explicit `t`, one default instant is not "the
  // scene" — a caption faded out at 5 s is still a caption. Each layer whose
  // visibility a key changes is re-judged at its peak (`peakVisibility`), but
  // only by the checks that call this, only after they would fire, and never
  // when the caller named a `t` (that instant is the question asked).
  let peakMemo: PeakVisibility | null | undefined;
  const peak = (): PeakVisibility | null => {
    if (peakMemo === undefined) peakMemo = opts.t === undefined ? peakVisibility(authored, spec, opts.until) : null;
    return peakMemo;
  };
  const warnings: SpecWarning[] = [];
  const w = viewport.width;
  const h = viewport.height;
  const { scale, countScale } = entityScales(spec, w, h);
  const rng = createRng(opts.seed ?? spec.seed ?? 42);
  const allEntities = spec.layers.map((l) => buildEntities(l, rng, w, h, scale, countScale));
  // Entities per scene structure, for the F160 settle instants (built on demand).
  const settleBuilt = new Map<string, Entity[][]>([[structuralSignature(spec), allEntities]]);

  // Do overlapping layers actually merge? Computed once from the entities we
  // already built; the advisory below fires only on the case where the author
  // clearly wanted one shape and the paint settings defeat it.
  const cohesion = cohesionOf(
    spec.layers.map((layer, i) => ({ layer, entities: allEntities[i]! })),
    opts.t ?? COHESION_T, w, h,
  );

  // Count-based advisories read the DECLARED count, not the build: the build
  // is density-scaled to the viewport (`entityScales`), so the same 532
  // entities raised dense-scene at 1920×1080 and not at previewScene's
  // 480×270 (F146, X771 — the F49 family). Viewport-free, so every caller agrees.
  let declaredEntities = 0;
  let textLayerCount = 0;
  let motionLayerCount = 0;

  for (let li = 0; li < spec.layers.length; li++) {
    if (hidden?.[li]) continue;
    const layer = spec.layers[li]!;
    const entities = allEntities[li]!;
    declaredEntities += layer.count;

    const isText = layer.sprite.kind === 'text' || layer.sprite.kind === 'textBlock';
    // A keyed layer moves on the timeline (an opacity fade, a transform), so
    // static text a key touches is not a document line (F145, X776).
    const isKeyed = !!keyed?.[li];
    const isStaticText = isText && layer.motion.type === 'static' && !isKeyed;
    if (isStaticText) textLayerCount++;
    if (layer.motion.type !== 'static' || isKeyed) motionLayerCount++;

    const coh = cohesion[li]!;
    if (seamsWorthWarning(layer, coh, entities.length, () => buriedAreaOf(layer, entities, opts.t ?? COHESION_T, w, h))) {
      // A soft or feathered edge has no edge to paint: overlaps pool into
      // smooth lumps, which is a cloud or a haze, not a seam. Measured live
      // (X423): the hard-edged control showed every overlap as an outline,
      // the soft storm showed none. What soft cannot do is make ONE solid
      // shape — say that, and leave clouds to the author.
      const s = layer.sprite;
      const softEdged = ((s.kind === 'circle' || s.kind === 'polygon') && s.soft) || (s.kind === 'rect' && !!s.feather);
      warnings.push({
        path: `layers[${li}]`,
        code: 'overlap-seams',
        message: softEdged
          ? `entities bury ${Math.round((coh.overlap ?? 0) * 100)}% of each other's outlines, but ${coh.seamCause}: `
            + 'overlaps pool into soft lumps rather than one solid silhouette (no hard edges — a cloud, smoke or haze reads well this way). '
            + 'If this layer is meant to be ONE solid shape, make it one flat colour at alpha 1, hard-edged, with no blend and no pulse.'
          : `entities bury ${Math.round((coh.overlap ?? 0) * 100)}% of each other's outlines, so this layer is drawn as one shape — `
            + `but ${coh.seamCause}, so every overlap paints a visible edge and it will read as a pile of sprites instead. `
            + 'A layer merges into a single silhouette only when it is one flat colour at alpha 1, hard-edged, with no blend and no pulse.',
      });
    }

    if (layer.trail && layer.motion.type === 'static') {
      warnings.push({
        path: `layers[${li}].trail`,
        code: 'trail-on-static',
        message: 'trail has no effect on static entities — they have no past positions to draw',
      });
    }

    // A spinning streak has an orientation of its own (a rotor, a clock hand),
    // so "no heading" is not a problem for it (F34.5).
    if ((layer.sprite.kind === 'streak' || (layer.sprite.kind === 'stroke' && layer.sprite.orient)) && layer.motion.type === 'static' && !layer.spin) {
      warnings.push({
        path: `layers[${li}].sprite`,
        code: 'streak-on-static',
        message: `${layer.sprite.kind === 'streak' ? 'streak sprites orient' : 'an oriented stroke turns'} along the motion heading — static entities have none, so the heading contributes nothing and it renders at angle 0`,
      });
    }

    if (layer.motion.type === 'wander' && layer.motion.coherence === 1 && layer.count >= 20) {
      warnings.push({
        path: `layers[${li}].motion.coherence`,
        code: 'full-coherence',
        message: 'coherence 1 makes every entity share identical harmonics — the layer moves as a rigid sheet. 0.5–0.8 reads as schooling',
      });
    }

    // F24: a glyph larger than the frame. A px-scale `size` in a viewport-unit
    // spec ([20, 40] × min(w,h) ≈ 21,600 px at 1080p) paints blurred blobs that
    // blanket the frame — coverage reads near-perfect and nothing else fires.
    // Scoped to emoji/text: their size is a font size, and no glyph is meant to
    // be taller than the screen, while shaped sprites (soft glows, full-bleed
    // rects, polygon spans) legitimately exceed it. A text `font` with an
    // explicit px size renders at that size, rescaled (the `textBoxAt` rule).
    if (layer.sprite.kind === 'emoji' || layer.sprite.kind === 'text') {
      const vpMin = Math.min(w, h);
      const fontPx = layer.sprite.kind === 'text' && layer.sprite.font
        ? FONT_PX_RE.exec(layer.sprite.font)
        : null;
      const maxGlyph = fontPx
        ? Number(fontPx[1]) * (spec.units === 'px' ? 1 : vpMin / (spec.referenceViewport ?? LIMITS.referenceViewport))
        : entities.reduce((m, e) => Math.max(m, e.size), 0);
      if (maxGlyph > vpMin) {
        const unitHint = spec.units === 'px'
          ? 'sizes are px under units: "px"'
          : `sizes are fractions of min(width, height) — ${fontPx ? 'the font\'s px size is rescaled from the reference viewport' : 'write e.g. [0.03, 0.06], not px'}`;
        warnings.push({
          path: `layers[${li}]`,
          code: 'giant-entity',
          message: `layer ${layer.key ? `'${layer.key}'` : li} renders ${layer.sprite.kind} glyphs up to ${Math.round(maxGlyph)}px — taller than the ${vpMin}px viewport (its min dimension), so they blanket the frame as blurred blobs; ${unitHint}`,
        });
      }
    }

    if (layer.sprite.kind === 'circle') {
      const maxR = entities.reduce((m, e) => Math.max(m, e.size / 2), 0);
      const maxAlpha = entities.reduce((m, e) => Math.max(m, e.alpha), 0);
      // The pulse peak, not the base: a layer at alpha 0 that pulses lit is
      // seen (F172), if the layer's own opacity lets the pulse through — now,
      // or once a key raises it.
      const pulseAlpha = entities.reduce((m, e) => Math.max(m, Math.min(1, e.alpha + e.pulseAmp)), 0);
      const pulseShows = (at: SaverSpec): boolean => maxR * pulseAlpha * paintOpacity(at, at.layers[li]!) >= 0.05;
      const unlit = maxR * maxAlpha < 0.05
        && !(pulseAlpha > maxAlpha && (pulseShows(spec) || ((): boolean => { const p = peak(); return !!p && pulseShows(p.spec); })()));
      if (unlit) {
        warnings.push({
          path: `layers[${li}]`,
          code: 'invisible-layer',
          message: `layer's max visible radius (${maxR.toFixed(1)}px × ${maxAlpha.toFixed(2)} alpha) is below perceptual floor`,
        });
      }
    }

    // Colour separation: a layer painted the same brightness as the plate
    // behind it is invisible no matter how big or opaque it is. `invisible-layer`
    // above only measures radius × alpha, so a full-strength layer in a
    // background-matched colour passes every other check in this file.
    if (entities.length > 0 && layer.sprite.kind !== 'emoji') {
      // The best separation any of this layer's inks reaches in scene `at`
      // (its layers, its built entities, its background at time `t`).
      const bestSeparation = (at: SaverSpec, built: Entity[][], t: number, inkOverride?: string): number => {
        const lay = at.layers[li]!;
        // Judge against the plate the layer actually sits on: a gradient is
        // sampled across the layer's vertical extent (its region window, or its
        // pinned position), not averaged over a sky the layer never touches. A
        // layer is visible if it separates ANYWHERE in that extent (F19).
        const [y0, y1] = lay.position ? [lay.position.y, lay.position.y] : (lay.region?.y ?? [0, 1]);
        const plates = [y0, (y0 + y1) / 2, y1].map((y) => {
          const rgb = backgroundRgbAt(at, y * h, h, scale, undefined, undefined, opts.backgroundSeed ?? opts.seed, t);
          return { rgb, luma: 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b };
        });
        // A palette layer is visible if ANY of its colours separates — flag only
        // when every colour it can paint with disappears into the plate.
        // A path drawing is judged by the colours its parts paint (X608); an
        // entity whose every part is invisible paints nothing to judge.
        const seps = (built[li] ?? []).map((e) => {
          const own = spriteInks(lay, e);
          const inks = inkOverride !== undefined && own !== null && own.length === 1 ? [inkOverride] : own;
          if (inks === null || inks.length === 0) return Infinity;
          return Math.max(...inks.map((hex) => {
            const ink = { rgb: hexRgb(hex), luma: hexLuma(hex) };
            const sep = Math.max(...plates.map((bg) => colourSeparation(lay, ink, bg)));
            if (sep >= LOW_CONTRAST_FLOOR || lay.blend === 'lighter' || lay.blend === 'screen') return sep;
            // Close to the page colour — but the page may not be what is behind
            // it. A dark key plate on an opaque yellow panel is judged against the
            // panel, which is what the eye (and perception's dominance) sees (X388).
            const pos = positionAt(e, 0, w, h);
            const under = groundUnder(at, built, li, hidden, pos, w, h);
            const framed = holeFrame(at, built, li, hidden, pos, w, h);
            return Math.max(under ? colourSeparation(lay, ink, under) : sep, framed ? colourSeparation(lay, ink, framed) : sep);
          }));
        });
        // No entity at all paints nothing: never visible.
        return seps.length === 0 ? -Infinity : Math.max(...seps);
      };
      let best = bestSeparation(spec, allEntities, opts.t ?? COHESION_T);
      // F160 (X969), as the caption checks above: no `t` was asked for and a
      // key changes this layer's colour or opacity — it reads as background
      // only if it does in every keyed colour and at every instant its own
      // keys settle (the whole scene resolved there). Only ever silences.
      if (best < LOW_CONTRAST_FLOOR) {
        const p = peak();
        if (p?.lifted.has(li)) {
          const visible = (p.colours.get(li) ?? []).some((hex) => bestSeparation(spec, allEntities, COHESION_T, hex) >= LOW_CONTRAST_FLOOR)
            || p.settleTimes(li).some((t) => {
              const at = resolveTimelineAt(authored, t, true);
              if (!at.layers[li]) return false;
              const sc = entityScales(at, w, h);
              const sig = structuralSignature(at);
              let built = settleBuilt.get(sig);
              if (!built) {
                const rngAt = createRng(opts.seed ?? spec.seed ?? 42);
                built = at.layers.map((l) => buildEntities(l, rngAt, w, h, sc.scale, sc.countScale));
                settleBuilt.set(sig, built);
              }
              return bestSeparation(at, built, t) >= LOW_CONTRAST_FLOOR;
            });
          if (visible) best = Infinity;
        }
      }
      if (best < LOW_CONTRAST_FLOOR) {
        const additive = layer.blend === 'lighter' || layer.blend === 'screen';
        warnings.push({
          path: `layers[${li}].sprite`,
          code: 'low-contrast-layer',
          message: additive
            ? `additive layer adds almost no light (luma ${best.toFixed(3)}) — a "lighter"/"screen" layer is only as visible as it is bright`
            : `layer colour is within ${best.toFixed(3)} of the background, or of the solid layer under it (floor ${LOW_CONTRAST_FLOOR}) — it will read as background, not as content`,
        });
      }
    }

  }

  // A ring, streak or stroke lights the line it draws, not the box it sits in:
  // three hairline rings are not a full frame of light (F165, X1194). Only the
  // additive sum is weighed this way; the coverage total keeps the box.
  const lineShare = (s: LayerSpec['sprite'], e: Entity, pixArea: number, areaScale: number): number =>
    pixArea > 0 && (s.kind === 'ring' || s.kind === 'streak' || s.kind === 'stroke')
      ? Math.min(1, (lineInkArea(s, e.size, scale) * areaScale) / pixArea)
      : 1;

  // A blended drawing's parts land one on another, each a layer of light of its
  // own (F173, X1292), so for the additive sum the frame caps every part and
  // not the drawing: ten full-frame parts are ten frames of light. A heavy
  // drawing lands once, as one picture, but only while it holds still, so one
  // whose sprite a key changes counts as stacked. Its size is taken on a
  // 1080-px screen, whatever viewport the caller samples at. A drawing that
  // stays in place counts only what lands in the frame.
  const spriteKeyed = (li: number): boolean =>
    !!keyed?.[li] && [...timelineTracks(authored).keys()].some((p) => p === `layers.${li}.sprite` || p.startsWith(`layers.${li}.sprite.`));
  const partsStack = (at: SaverSpec, li: number, s: LayerSpec['sprite'], e: Entity, pixArea: number, areaScale: number, map: ((p: Pt) => Pt) | null): number => {
    if (!(pixArea > 0) || s.kind !== 'polygon' || !isPathPolygon(s)) return 1;
    const r = e.size / 2;
    const fr = pathFrame(s, r, w, h);
    const px = (LIMITS.referenceViewport / Math.min(w, h)) * Math.sqrt(areaScale);
    const travels = e.motion !== 'static';
    const moves = travels || e.spinSpeed !== 0 || !!e.rock || e.growAmp > 0 || (!!e.emit && e.emit.growFrom !== e.emit.growTo);
    if (!partsCompositeAlone(s, fr.sx * px, fr.sy * px, moves) && !spriteKeyed(li)) return 1;
    const place = placePath(s, e, w, h, map);
    const stretch = map ? paintStretch(at, at.layers[li]!) : 1;
    const lit = pathParts(s).reduce((sum, part) => {
      const ink = partInkArea(part, fr.sx, fr.sy, r);
      const box = partBoxAt(part, place);
      const shown = travels ? ink.fill + ink.stroke
        : ink.fill * shareInFrame(box, w, h) + ink.stroke * shareInFrame(box, w, h, part.stroke ? (part.stroke.width * r * stretch) / 2 : 0);
      return sum + Math.min(w * h, shown * areaScale);
    }, 0);
    return lit / pixArea;
  };

  // Alpha-weighted pixel coverage: how much of the viewport is "visibly filled".
  // A closure over the built entities so the F160 peak (below) can re-measure
  // the same picture with only its paint opacities changed.
  const coverageOf = (at: SaverSpec, pulsePeak = false): { total: number; additive: number } => {
    let totalCoverage = 0;
    let additiveInk = 0;
    for (let li = 0; li < at.layers.length; li++) {
      if (hidden?.[li]) continue;
      const layer = at.layers[li]!;
      const entities = allEntities[li]!;
      // Paint opacity weighs coverage like alpha does (unset ⇒ exactly as before).
      const paintA = layer.opacity === undefined && layer.group === undefined ? 1 : paintOpacity(at, layer);
      // A layer/group transform scales what is painted, so it scales the area
      // too — the text boxes below already land where the transform puts them,
      // and coverage must judge the same picture (X418: a word zoomed 8× read
      // as both "the scene is empty" and "the text runs 33 000 px off-screen").
      const map = paintMap(at, layer, w, h, scale);
      const areaScale = map ? paintSize(at, layer) ** 2 : 1;
      const additive = layer.blend === 'lighter' || layer.blend === 'screen';
      for (const e of entities) {
        const r = e.size / 2;
        let pixArea: number;
        if (layer.sprite.kind === 'circle') {
          pixArea = Math.PI * r * r;
        } else if (layer.sprite.kind === 'polygon') {
          // The outline's own area, not its bounding square (4r²) — a flat band
          // or ridge fills a fraction of that. A path drawing counts what its
          // parts paint: an unfilled line is its stroke, not the area its
          // points enclose (X605), and a part at opacity 0 is nothing.
          if (isPathPolygon(layer.sprite)) {
            const fr = pathFrame(layer.sprite, r, w, h);
            pixArea = pathInkArea(layer.sprite, fr.sx, fr.sy, r);
          } else pixArea = polygonInkArea(layer.sprite, r);
        } else if (layer.sprite.kind === 'bar') {
          pixArea = e.size * barFraction(layer.sprite, e.barIndex ?? 0) * (e.size2 ?? e.size * 0.2);
        } else if (layer.sprite.kind === 'textBlock') {
          const fsPx = layer.sprite.fontSize * scale;
          const lh = (layer.sprite.lineHeight ?? 1.4) * fsPx;
          const maxWPx = layer.sprite.maxWidth * scale;
          const lines = breakTextBlock(textBlockText(layer.sprite), maxWPx / fsPx, textMetricsClassFor(layer.sprite.font));
          pixArea = maxWPx * lines.length * lh * 0.55 * (layer.sprite.opacity ?? 1);
        } else if (layer.sprite.kind === 'text') {
          // The renderer's own box (a px `font` wins over the seeded size), at
          // the ~55 % ink fill a textBlock line is credited with.
          const b = textBoxAt(layer.sprite, e, positionAt(e, 0, w, h), at, w, h);
          pixArea = (b.x1 - b.x0) * (b.y1 - b.y0) * 0.55;
        } else {
          pixArea = e.size * e.size; // emoji: approximate as square of its size
        }
        // Scaled by the transform, and never more than the frame it lands in.
        if (areaScale !== 1) pixArea *= areaScale;
        if (pixArea > w * h) pixArea = w * h;
        // Sparse-event layers are lit only for `life` of every `every` ms, at a
        // mean envelope of ~½, and at a mean grown size — judge their coverage
        // by that duty, not by whichever instant we happen to sample.
        let duty = 1;
        if (layer.emit) {
          // Area scales with size², so the time-mean over a linear size ramp
          // a→b is mean(f²) = (a² + ab + b²) / 3, not mean(f)².
          const [ga, gb] = layer.emit.grow ?? [1, 1];
          const g2 = (ga * ga + ga * gb + gb * gb) / 3;
          duty = (Math.min(layer.emit.life, layer.emit.every) / layer.emit.every) * 0.5 * g2;
        }
        const alpha = pulsePeak ? Math.min(1, e.alpha + e.pulseAmp) : e.alpha;
        const ink = paintA === 1 ? (pixArea * alpha * duty) / (w * h) : (pixArea * alpha * duty * paintA) / (w * h);
        totalCoverage += ink;
        if (additive) additiveInk += ink * lineShare(layer.sprite, e, pixArea, areaScale) * partsStack(at, li, layer.sprite, e, pixArea, areaScale, map);
      }
      // Link lines are visual coverage too (for Mystify-style scenes they ARE the scene).
      if (layer.links) {
        const positions = entities.map((e) => positionAt(e, 0, w, h));
        const to = layer.links.mode === 'pairs' ? layer.links.to : undefined;
        const targets = to === undefined ? undefined : allEntities[at.layers.findIndex((l) => l.key === to)]?.map((e) => positionAt(e, 0, w, h));
        // A wire into another layer shows only while that layer does.
        const far = to === undefined ? undefined : at.layers.find((l) => l.key === to);
        const farA = !far || (far.opacity === undefined && far.group === undefined) ? 1 : paintOpacity(at, far);
        const edges = linkEdges(layer.links, positions, linkMaxDistPx(layer.links, scale), layer.wrap !== false, w, h, targets);
        const defaultWidth = scale === 1 ? 1 : 1 / LIMITS.referenceViewport;
        const lwPx = (layer.links.width ?? defaultWidth) * scale;
        const la = layer.links.alpha ?? 1;
        const flow = layer.links.flow;
        const flowPx = flow ? linkFlowWidth(layer.links, defaultWidth, at.units) * scale * Math.min(1, (flow.length ?? flow.spacing / 4) / flow.spacing) * (flow.alpha ?? 1) : 0;
        const ink = (lwPx * la + flowPx) * paintA * farA;
        for (const edge of edges) totalCoverage += (edge.dist * ink) / (w * h);
      }
    }
    return { total: totalCoverage, additive: additiveInk };
  };
  const { total: totalCoverage, additive: additiveInk } = coverageOf(spec);

  // A declared `density` is read before either density advisory fires — and
  // then checked against the measurement, so the declaration cannot be used
  // to silence a scene that is empty by accident rather than by intent.
  const density = spec.density ?? 'normal';
  // F160 (X969): with no `t`, a scene empty only because a keyed fade is out
  // at the sample instant is not empty — re-measured at its peak visibility,
  // lazily, and only to silence. Additive saturation and the declared-sparse
  // mismatch stay at the instant: summing the peaks of acts never on screen
  // together would invent ink.
  // F172: the same for a pulse — judged at its peak, and only to silence.
  const wouldBeSparse = totalCoverage < 0.0005 && spec.layers.length > 0
    && coverageOf(spec, true).total < 0.0005
    && !((): boolean => { const p = peak(); return !!p && coverageOf(p.spec, true).total >= 0.0005; })();
  if (wouldBeSparse && density !== 'sparse') {
    warnings.push({
      path: 'layers',
      code: 'sparse-scene',
      message: `alpha-weighted coverage is ${(totalCoverage * 100).toFixed(4)}% — scene will look empty on most displays`,
    });
  }

  if (additiveInk > ADDITIVE_INK_CEILING) {
    warnings.push({
      path: 'layers',
      code: 'additive-saturation',
      message: `"lighter"/"screen" layers stack ${additiveInk.toFixed(1)}× the frame's area in alpha-weighted light — overlapping additive sprites clip to white on a real canvas, and the analytic perception model sums them without a ceiling so its coverage/luminance/dominance numbers cannot see it. Thin the count, lower alpha (summed additive alpha at any point ≲ 0.5), or drop blend on the densest layer`,
    });
  }

  if (declaredEntities > 500 && density !== 'dense') {
    warnings.push({
      path: 'layers',
      code: 'dense-scene',
      message: `${declaredEntities} entities — scene may feel crowded and hurt performance on low-end devices`,
    });
  }

  if (density === 'sparse' && totalCoverage > SPARSE_DECLARED_MAX_COVERAGE) {
    warnings.push({
      path: 'density',
      code: 'density-mismatch',
      message: `declared sparse but alpha-weighted coverage is ${(totalCoverage * 100).toFixed(2)}% — either the declaration or the scene is wrong`,
    });
  } else if (density === 'dense' && wouldBeSparse) {
    warnings.push({
      path: 'density',
      code: 'density-mismatch',
      message: `declared dense but alpha-weighted coverage is ${(totalCoverage * 100).toFixed(4)}% — the scene will look empty`,
    });
  }

  if (spec.layers.length > 0 && textLayerCount > 0 && motionLayerCount === 0) {
    const textRatio = textLayerCount / spec.layers.length;
    if (textRatio >= 0.8) {
      warnings.push({
        path: 'layers',
        code: 'text-heavy',
        message: 'most layers are static text — reads as a document, not a screensaver',
      });
    }
  }

  // `calm` is a promise about tempo, like `density` is one about emptiness —
  // and spin is motion the eye reads (perception.motion counts it, X607).
  // Only the turn rate is judged: drift speed cannot tell calm from moderate
  // (the shipped calm `sakura` gusts outrun the moderate `comets`), while
  // every shipped calm spin turns at ≤ 32°/s.
  if (spec.motionIntensity === 'calm') {
    for (let li = 0; li < spec.layers.length; li++) {
      if (hidden?.[li]) continue;
      const layer = spec.layers[li]!;
      // A disc or ring looks the same turned.
      if (!layer.spin || layer.sprite.kind === 'circle' || layer.sprite.kind === 'ring') continue;
      const entities = allEntities[li]!;
      if (entities.length === 0) continue;
      const rate = (entities.reduce((s, e) => s + Math.abs(e.spinSpeed), 0) / entities.length) * (180 / Math.PI);
      if (rate <= CALM_MAX_SPIN) continue;
      warnings.push({
        path: `layers[${li}].spin`,
        code: 'motion-intensity-mismatch',
        message: `declared motionIntensity: 'calm' but ${layer.key ? `\`${layer.key}\`` : `layers[${li}]`} spins at ~${Math.round(rate)}°/s on average — that reads busy, not calm (calm spins sit at ≤ ${CALM_MAX_SPIN}°/s); slow the spin or declare 'moderate' / 'energetic'`,
      });
    }
  }

  // Flash, near the line: the publish-time gate (`timelineFlashReport`) only
  // refuses MORE than 3 flashes a second, so a full-frame step keyed at the
  // 200 ms floor — 2.5 a second, right at the edge — passes it silently (X589).
  const flicker = nearLimitFlash(authored);
  if (flicker) {
    warnings.push({
      path: 'timeline',
      code: 'flash-near-limit',
      message: `the timeline flickers ${flicker.flashesPerSecond} times a second over ${Math.round(flicker.area * 100)}% of the frame around ${Math.round(flicker.at)} ms — at or near WCAG 2.3.1's limit of 3; space opposing luminance changes ≥ 500 ms apart, or lower the contrast between the two states`,
    });
  }

  // Loop seam: a looping timeline says "this lap is the piece". When the
  // rest of the scene repeats too, but on a period that does not divide the
  // lap, one lap cannot come round to its own first frame — and the fix is
  // one number. A scene whose other motion never repeats (drifting stars) is
  // not judged: that is ambient by design, and the wall does not need a seam.
  // Nor are spin, rock, pulse and grow (F145, X725, X823): they run on scene
  // time and change smoothly, so nothing jumps when the timeline wraps, and
  // "make the lap a multiple of 1800000 ms" was advice no piece could take.
  // Only the parts left after them have to fit the lap. Keyed paths need no
  // check of their own: under `loop` a path enters each lap from its last
  // key's value, so it is continuous at the wrap unless a key cuts there on
  // purpose (`t: 0, dur: 0`) or a glide overruns the lap, which the
  // validator already warns about (`timeline-glide-overruns-lap`).
  if (authored.timeline?.loop && (authored.timeline.duration ?? 0) > 0) {
    const lap = Math.round(authored.timeline.duration!);
    const rest = periodWithoutTimeline(authored);
    const seam = rest.period !== null && rest.period > 0 && lap % rest.period !== 0 ? periodWithoutTimeline(authored, SEAMLESS_PERIOD_KINDS) : null;
    if (seam && seam.period !== null && seam.period > 0 && lap % seam.period !== 0) {
      let a = lap;
      let b = seam.period;
      while (b) [a, b] = [b, a % b];
      warnings.push({
        path: 'timeline.duration',
        code: 'loop-seam',
        message: `the timeline loops every ${lap} ms but ${seam.parts.join(', ')} repeat${seam.parts.length === 1 ? 's' : ''} every ${seam.period} ms, so the scene only comes round to its first frame every ${(lap / a) * seam.period} ms — make the lap a multiple of ${seam.period} ms for one lap to loop`,
      });
    }
  }

  // `life` under a looping timeline (F145, X808): the envelope runs on scene
  // time from mount (a sequence segment's own start), not on the lap clock, so
  // an `enter` build plays once and an `exit` stays gone — it never replays
  // when the timeline wraps. Informational: a once-only intro is a fine piece.
  if (authored.timeline?.loop && (authored.timeline.duration ?? 0) > 0) {
    const lap = Math.round(authored.timeline.duration!);
    for (let li = 0; li < authored.layers.length; li++) {
      if (hidden?.[li]) continue;
      const layer = authored.layers[li]!;
      const life = layer.life;
      if (!life || (life.enter === undefined && life.exit === undefined && !life.stagger)) continue;
      const label = layer.key ? `\`${layer.key}\`` : `layers[${li}]`;
      warnings.push({
        path: `layers[${li}].life`,
        code: 'life-runs-once',
        message: `informational: ${label}'s \`life\` runs once on scene time, from when the scene (or its sequence segment) starts — it does not replay when the timeline loops every ${lap} ms${life.exit !== undefined ? ', so after its exit the layer stays gone for every later lap' : ''}; to build it on every lap, key its \`opacity\` in the timeline instead`,
      });
    }
  }

  // The same trap for a path that stops (`loop: 'once' | 'hold'`): its pass
  // is counted on scene time, so it keeps progressing across timeline
  // wraps until its pass ends, and a pass that outlasts a lap is not
  // restarted by the loop. With `emit` the pass
  // replays per event instead, which is its own clock — not noted.
  if (authored.timeline?.loop && (authored.timeline.duration ?? 0) > 0) {
    const lap = Math.round(authored.timeline.duration!);
    for (let li = 0; li < authored.layers.length; li++) {
      if (hidden?.[li]) continue;
      const layer = authored.layers[li]!;
      const m = layer.motion;
      if (m.type !== 'path' || (m.loop !== 'once' && m.loop !== 'hold') || layer.emit) continue;
      const label = layer.key ? `\`${layer.key}\`` : `layers[${li}]`;
      warnings.push({
        path: `layers[${li}].motion.loop`,
        code: 'path-runs-once',
        message: `informational: ${label}'s path (\`loop: '${m.loop}'\`) runs its pass once on scene time, from when the scene (or its sequence segment) starts — it does not replay when the timeline loops every ${lap} ms; give the layer an \`emit\` to replay the pass on each event`,
      });
    }
  }

  // Link starvation: links layer where few edges actually form.
  // Chain mode always forms its edges — only distance-gated modes can starve.
  for (let li = 0; li < spec.layers.length; li++) {
    if (hidden?.[li]) continue;
    const layer = spec.layers[li]!;
    if (!layer.links || layer.links.mode === 'chain') continue;
    const entities = allEntities[li]!;
    const positions = entities.map((e) => positionAt(e, 0, w, h));
    const k = layer.links.k ?? 1;
    const pairs = linkPairs(positions, k, linkMaxDistPx(layer.links, scale), layer.wrap !== false, w, h);
    const maxPossible = Math.min(entities.length * k, entities.length * (entities.length - 1) / 2);
    if (maxPossible > 0 && pairs.length / maxPossible < 0.1) {
      warnings.push({
        path: `layers[${li}].links`,
        code: 'link-starvation',
        message: `only ${pairs.length}/${maxPossible} possible edges formed — raise count or widen links.maxDist`,
      });
    }
  }

  // Motion variety: all entities in a layer have nearly identical velocity
  for (let li = 0; li < spec.layers.length; li++) {
    if (hidden?.[li]) continue;
    const layer = spec.layers[li]!;
    if (layer.motion.type === 'static') continue;
    const entities = allEntities[li]!;
    if (entities.length < 3) continue;
    // An orbit stores its angular speed (deg/s) in `vx`: what the eye reads is
    // the speed along the circle, angular speed × radius (F146, X739), so a
    // fixed angular speed over a range of radii is varied motion, not uniform.
    const speeds = layer.motion.type === 'orbit'
      ? entities.map((e) => Math.abs(e.vx) * (Math.PI / 180) * e.orbitR)
      : entities.map((e) => Math.sqrt(e.vx * e.vx + e.vy * e.vy));
    const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    if (mean === 0) continue;
    const maxDev = Math.max(...speeds.map((s) => Math.abs(s - mean)));
    if (maxDev / mean < 0.05) {
      warnings.push({
        path: `layers[${li}].motion`,
        code: 'uniform-motion',
        message: 'all entities move at nearly identical speed — widen the speed range for visual variety',
      });
    }
  }

  // Composition balance: entities clustered in one region. Motions that sweep the
  // whole viewport (bounce, warp, path) have transient spawn positions that say
  // nothing about composition — exclude them from the centroid.
  const composed = spec.layers
    .map((l, li) => ({ l, li, ents: allEntities[li]! }))
    .filter(({ li }) => !hidden?.[li])
    .filter(({ l }) => !['bounce', 'warp', 'path'].includes(l.motion.type))
    // Layer-parented orbits position relative to their parent (resolved at render
    // time) — their raw positionAt is an offset around (0,0), not a screen position.
    .filter(({ l }) => !(l.motion.type === 'orbit' && l.motion.center && 'layer' in l.motion.center));
  const composedCount = composed.reduce((s, c) => s + c.ents.length, 0);
  if (composedCount >= 8) {
    const positions = composed.flatMap(({ ents }) => ents.map((e) => positionAt(e, 0, w, h)));
    const px = positions.reduce((s, p) => s + p.x, 0) / positions.length / w;
    const py = positions.reduce((s, p) => s + p.y, 0) / positions.length / h;
    // A skyline sits low on purpose. When the offset is along ONE axis and most
    // of the composed entities come from layers whose region is butted against
    // an edge on that axis, the offset is the composition, not a mistake (F20).
    const offX = Math.abs(px - 0.5);
    const offY = Math.abs(py - 0.5);
    const anchoredOn = (axis: 'x' | 'y'): number =>
      composed.reduce((n, { l, ents }) => n + (edgeAnchored(l.region?.[axis]) ? ents.length : 0), 0) / composedCount;
    const intentional =
      (offY > 0.2 && offX <= 0.2 && anchoredOn('y') >= 0.5) ||
      (offX > 0.2 && offY <= 0.2 && anchoredOn('x') >= 0.5);
    if ((offX > 0.2 || offY > 0.2) && !intentional) {
      // Where the entities are is only a suspicion; where the ink is decides.
      // Confirmed on the same luminance grid — the same rule, cells weighted
      // by how far they sit from the background — that perception reports
      // beside it, so the two can no longer disagree in one response (X384:
      // 24 overlapping slivers in one half outweighed a full-height stripe in
      // the other, 0.73 counted vs 0.58 seen). It can only silence the head
      // count, never add a warning, and costs a grid only when it fires.
      const grid = luminanceGrid({ ...spec, layers: composed.map(({ l }) => l) }, { viewport: { width: w, height: h }, t: opts.t ?? COHESION_T, seed: opts.seed });
      const c = grid.centroid;
      if (c && (Math.abs(c.x - 0.5) > 0.2 || Math.abs(c.y - 0.5) > 0.2)) {
        warnings.push({
          path: 'layers',
          code: 'off-center',
          message: `centroid at (${c.x.toFixed(2)}, ${c.y.toFixed(2)}) — composition is heavily offset from center`,
        });
      }
    }
  }

  // Spatial text: the one layout bug an author without eyes makes most and
  // cannot detect — a caption that runs off the frame, a title painted over a
  // body. Only static text is judged (moving text has no fixed box). Boxes use
  // the character-class width table the textBlock line-breaker uses, so the
  // estimate is the renderer's own idea of the text, not a separate guess.
  const textBoxes = staticTextBoxes(spec, allEntities, hidden, w, h, scale);
  const asFraction = (b: Pick<Box, 'x0' | 'y0' | 'x1' | 'y1'>): WarningBox => ({
    x: +(b.x0 / w).toFixed(4),
    y: +(b.y0 / h).toFixed(4),
    w: +((b.x1 - b.x0) / w).toFixed(4),
    h: +((b.y1 - b.y0) / h).toFixed(4),
  });

  // Off-screen: any edge past the viewport by more than 1% of that dimension
  // (the width table is approximate; a hairline overhang is not a finding).
  const tolX = w * 0.01;
  const tolY = h * 0.01;
  const offFlagged = new Set<number>();
  for (const b of textBoxes) {
    if (offFlagged.has(b.li)) continue;
    const edges: string[] = [];
    if (b.x0 < -tolX) edges.push(`left edge by ~${Math.round(-b.x0)}px`);
    if (b.x1 > w + tolX) edges.push(`right edge by ~${Math.round(b.x1 - w)}px`);
    if (b.y0 < -tolY) edges.push(`top edge by ~${Math.round(-b.y0)}px`);
    if (b.y1 > h + tolY) edges.push(`bottom edge by ~${Math.round(b.y1 - h)}px`);
    if (edges.length === 0) continue;
    offFlagged.add(b.li);
    warnings.push({
      path: `layers[${b.li}]`,
      code: 'text-off-screen',
      message: `${b.label} text runs off the ${edges.join(' and the ')} at ${w}×${h} — move position, or shrink fontSize / maxWidth`,
    });
  }

  // Overlap: two different static text layers whose boxes share more than 10%
  // of the smaller box. Reported once per layer pair, on the earlier layer.
  // A pair whose boxes overlap at the sample instant is then judged over the
  // piece (F145, X759/X776): at that instant and at every key boundary of a
  // timeline that touches the text, a box counts only while it is visible —
  // opacity in force, an effective scale above 2 %, a reveal that has begun,
  // on screen — and the pair is flagged only if both are visible together
  // while they overlap. This can only silence: a pair that never overlaps at
  // the sample instant is not raised here. Text that declares
  // `role: 'atmosphere'` is texture and is never judged (F146, X807).
  const overlapSamples = textOverlapSamples(authored, spec, allEntities, keyed, hidden, opts.t ?? COHESION_T, opts.until, opts.seed ?? spec.seed ?? 42, w, h);
  const overlapAt = new Map<string, { share: number; a: TextBoxAt; b: TextBoxAt; t: number | null }>();
  if (overlapSamples) {
    const pairsIn = (boxes: TextBoxAt[], each: (pair: string, a: TextBoxAt, b: TextBoxAt, share: number) => void): void => {
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          if (a.li === b.li) continue;
          const share = overlapShare(a, b);
          if (share <= 0.1 || isOutlineStack(a, b)) continue;
          each(`${Math.min(a.li, b.li)}:${Math.max(a.li, b.li)}`, a, b, share);
        }
      }
    };
    // The pairs the instant itself raises (every box, visible or not)…
    const raised = new Set<string>();
    pairsIn(overlapSamples.now, (pair) => raised.add(pair));
    // …kept only where both show together, the instant itself first.
    for (const sample of overlapSamples.visible) {
      pairsIn(sample.boxes, (pair, a, b, share) => {
        if (!raised.has(pair) || overlapAt.has(pair)) return;
        overlapAt.set(pair, { share, a, b, t: sample.t });
      });
    }
  }
  for (const pair of [...overlapAt.keys()].sort((x, y) => {
    const [x0, x1] = x.split(':').map(Number) as [number, number];
    const [y0, y1] = y.split(':').map(Number) as [number, number];
    return x0 - y0 || x1 - y1;
  })) {
    const { share, a, b, t } = overlapAt.get(pair)!;
    const [first, second] = a.li < b.li ? [a, b] : [b, a];
    warnings.push({
      path: `layers[${first.li}]`,
      code: 'text-overlap',
      message: `${first.label} and ${second.label} text boxes overlap (~${Math.round(share * 100)}% of the smaller one)${t === null ? '' : `, both visible at ${Math.round(t)} ms`} — they will paint over each other; move one or shrink it`,
      // The two boxes, so an agent can move one without re-deriving the
      // layout. Additive: the message is unchanged.
      boxes: [asFraction(first), asFraction(second)],
    });
  }

  // Cells of ONE list/table layer painting over each other (X214). A data
  // layout's `gap` is the pitch between cell anchors, not the space between
  // cells, so a label wider than the column pitch runs into its neighbour.
  // Only data layouts are judged: scattered text in one layer overlapping is
  // texture, not a layout bug. Same 10%-of-the-smaller-box rule as above.
  const cellFlagged = new Set<number>();
  for (let i = 0; i < textBoxes.length; i++) {
    const a = textBoxes[i]!;
    if (cellFlagged.has(a.li)) continue;
    const layer = spec.layers[a.li]!;
    const layout = layer.layout;
    if (layout?.type !== 'list' && layout?.type !== 'table') continue;
    // Atmospheric text is texture: a dense wall of dim labels is the look (X807).
    if (isAtmosphere(layer)) continue;
    for (let j = i + 1; j < textBoxes.length; j++) {
      const b = textBoxes[j]!;
      if (b.li !== a.li) continue;
      const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (ix <= 0 || iy <= 0) continue;
      const smaller = Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
      if (smaller <= 0 || (ix * iy) / smaller <= 0.1) continue;
      cellFlagged.add(a.li);
      const cells = textBoxes.filter((x) => x.li === a.li);
      const dflt = scale === 1 ? LIMITS.defaultListGapPx : LIMITS.defaultListGap;
      const g = layout.gap ?? dflt;
      const gx = typeof g === 'number' ? g : g.x ?? dflt;
      const gy = typeof g === 'number' ? g : g.y ?? dflt;
      const cols = layout.type === 'list' ? 1 : Math.max(1, Math.round(layout.columns));
      const unitPx = (v: number): number => (scale === 1 ? v : v * scale);
      const fromPx = (px: number): number => (scale === 1 ? Math.ceil(px) : Math.ceil((px / scale) * 100) / 100);
      const maxW = cells.reduce((m, c) => Math.max(m, c.rawW), 0);
      const maxH = cells.reduce((m, c) => Math.max(m, c.rawH), 0);
      const fixes: string[] = [];
      const across = cols > 1 && maxW > unitPx(gx);
      if (across) fixes.push(`its labels are up to ~${Math.round(maxW)}px wide against a ${Math.round(unitPx(gx))}px column pitch (gap${typeof g === 'number' ? '' : '.x'} ${gx}) — raise gap${typeof g === 'number' ? '' : '.x'} to ≥ ${fromPx(maxW * 1.1)}`);
      if (!across || maxH > unitPx(gy)) fixes.push(`rows are ~${Math.round(maxH)}px tall against a ${Math.round(unitPx(gy))}px row pitch (gap${typeof g === 'number' ? '' : '.y'} ${gy}) — raise gap${typeof g === 'number' ? '' : '.y'} to ≥ ${fromPx(maxH * 1.1)}`);
      warnings.push({
        path: `layers[${a.li}].layout.gap`,
        code: 'layout-text-overlap',
        message: `${a.label} cells overlap at ${w}×${h}: a ${layout.type}'s \`gap\` is the pitch between cell anchors, not the space between cells; ${fixes.join('; and ')}, or shrink the text`,
        boxes: [asFraction(a), asFraction(b)],
      });
      break;
    }
  }

  // Legibility, for text that declared it must be read (`role: 'read'`).
  // Everything below is opt-in: a layer without the role is never measured
  // for legibility, so the atmospheric text the examples paint at 2–3:1 stays
  // silent. (Safe area also judges long undeclared text, below.)
  const readFlagged = new Set<number>();
  for (const b of textBoxes) {
    if (readFlagged.has(b.li)) continue;
    const layer = spec.layers[b.li]!;
    const s = layer.sprite;
    if ((s.kind !== 'text' && s.kind !== 'textBlock') || s.role !== 'read') continue;
    // Every box of the layer (a `list` of labels is several), worst one wins.
    const boxes = textBoxes.filter((x) => x.li === b.li);
    readFlagged.add(b.li);

    // The worst ratio over every box of the layer, judged in `at` (the
    // instant, or the F160 peak) with `inkHex` as the text colour.
    type Worst = { ground: number; plate: number; plateLabel: string | null; onSolid: boolean };
    const worstOf = (at: SaverSpec, layerBoxes: TextBoxAt[], inkHex: string, scene: { entities: Entity[][]; t: number; scale: number } = { entities: allEntities, t: opts.t ?? COHESION_T, scale }): Worst | null => {
      const ink = hexRgb(inkHex);
      const blend = (at.layers[b.li] ?? layer).blend;
      // What the layer actually paints over `base`, at its own alpha and blend —
      // a `role: 'read'` label at low opacity, or under `lighter`/`screen`/
      // `multiply`, is not free to hide behind a source-over assumption.
      const textPlate = (base: Rgb, alpha: number): Rgb => {
        if (blend === 'lighter' || blend === 'screen') return additivePlate(base, ink, alpha, blend);
        if (blend === 'multiply') return multiplyPlate(base, ink, alpha);
        return sourceOverPlate(base, ink, alpha);
      };
      let out: Worst | null = null;
      for (const box of layerBoxes) {
        const cy = (box.y0 + box.y1) / 2;
        const cx = (box.x0 + box.x1) / 2;
        const bgAt = (x: number, y: number): Rgb => backgroundRgbAt(at, y, h, scene.scale, x, w, opts.backgroundSeed ?? opts.seed, scene.t);
        // The ground is what is painted behind the text, not just the page: a
        // solid backing chip drawn under a label is the standard remedy, and
        // the one this message recommends (X562 — the same root cause as X388
        // on low-contrast-layer). The chip must cover the whole box to replace
        // the page: centre and corners are probed, and any probe it misses
        // keeps the page at the box centre in play, judged as before.
        const ix = (box.x1 - box.x0) * 0.02;
        const iy = (box.y1 - box.y0) * 0.02;
        const probes = [[cx, cy], [box.x0 + ix, box.y0 + iy], [box.x1 - ix, box.y0 + iy], [box.x0 + ix, box.y1 - iy], [box.x1 - ix, box.y1 - iy]] as const;
        const grounds: Array<{ rgb: Rgb; onSolid: boolean }> = [];
        let bare = false;
        for (const [x, y] of probes) {
          const under = groundUnder(at, scene.entities, box.li, hidden, { x, y }, w, h, bgAt(x, y));
          if (under) grounds.push({ rgb: under.rgb, onSolid: true });
          else bare = true;
        }
        if (bare) grounds.push({ rgb: bgAt(cx, cy), onSolid: false });
        for (const g of grounds) {
          const ground = legibilityRatio(textPlate(g.rgb, box.alpha), g.rgb);
          const lit = brightestAdditivePlate(at, scene.entities, g.rgb, box, w, h, swept);
          const plate = lit ? legibilityRatio(textPlate(lit.rgb, box.alpha), lit.rgb) : Infinity;
          if (!out || Math.min(ground, plate) < Math.min(out.ground, out.plate)) {
            out = { ground, plate, plateLabel: lit?.label ?? null, onSolid: g.onSolid };
          }
        }
      }
      return out;
    };
    let worst = worstOf(spec, boxes, s.color ?? '#e6e8ef');
    // F160 (X969): no `t` was asked for and a key changes this layer's
    // opacity or colour — it is unreadable only if it is unreadable at its
    // peak too, in any of its keyed colours. Its peak boxes carry the peak
    // alpha, and the ground lookup sees a backing chip that fades in with it.
    if (worst && Math.min(worst.ground, worst.plate) < READ_LEGIBILITY_FLOOR) {
      const p = peak();
      if (p?.lifted.has(b.li)) {
        const peakBoxes = staticTextBoxes(p.spec, allEntities, hidden, w, h, scale, new Set([b.li]));
        const inks = p.colours.get(b.li) ?? [s.color ?? '#e6e8ef'];
        const readable = inks.some((hex) => {
          const atPeak = worstOf(p.spec, peakBoxes, hex);
          return !atPeak || Math.min(atPeak.ground, atPeak.plate) >= READ_LEGIBILITY_FLOOR;
        })
          // The peak maxes every layer's opacity on its own, so it can set
          // this caption against a glow or chip that is only on screen once
          // the caption has gone. Before warning, look at the moments its own
          // keys settle — the whole scene resolved there, as `text-overlap`
          // samples it: readable at one of those instants is readable.
          || p.settleTimes(b.li).some((t) => {
            const at = resolveTimelineAt(authored, t, true);
            const then = at.layers[b.li]?.sprite;
            if (!then || (then.kind !== 'text' && then.kind !== 'textBlock')) return false;
            const sc = entityScales(at, w, h);
            const sig = structuralSignature(at);
            let entities = settleBuilt.get(sig);
            if (!entities) {
              const rngAt = createRng(opts.seed ?? spec.seed ?? 42);
              entities = at.layers.map((l) => buildEntities(l, rngAt, w, h, sc.scale, sc.countScale));
              settleBuilt.set(sig, entities);
            }
            const atT = worstOf(at, staticTextBoxes(at, entities, hidden, w, h, sc.scale, new Set([b.li])), then.color ?? '#e6e8ef', { entities, t, scale: sc.scale });
            return !!atT && Math.min(atT.ground, atT.plate) >= READ_LEGIBILITY_FLOOR;
          });
        if (readable) worst = null;
      }
    }
    if (worst && Math.min(worst.ground, worst.plate) < READ_LEGIBILITY_FLOOR) {
      const under = worst.plateLabel
        ? ` and ${worst.plate.toFixed(1)}:1 under ${worst.plateLabel} at its brightest`
        : '';
      const against = worst.onSolid ? 'against the solid layer painted under it' : 'against the background at the box centre';
      warnings.push({
        path: `layers[${b.li}].sprite`,
        code: 'text-legibility',
        message: `${b.label} is declared role: 'read' but its colour reads at ${worst.ground.toFixed(1)}:1 ${against}${under} — below ${READ_LEGIBILITY_FLOOR}:1; brighten the text, darken the ground under it, or declare role: 'atmosphere' if it is texture`,
      });
    }

    // Safe area: readable text that sits in the outer 5 % of the frame lands
    // in the bezel / overscan zone on a real display.
    const warn = safeAreaWarning(b.li, b.label, 'text', boxes, w, h, asFraction);
    if (warn) warnings.push(warn);
  }

  // Long text that did not declare `role: 'read'` is still a caption to whoever
  // is watching: an `atmosphere` line (or a bare textBlock) of 5+ words in the
  // outer 5 % is cropped by bezels and sits under the viewer's control bar just
  // the same. Short labels and texture stay silent; a `read` layer is judged above.
  const captionChecked = new Set<number>();
  for (const b of textBoxes) {
    if (captionChecked.has(b.li)) continue;
    const s = spec.layers[b.li]!.sprite;
    if ((s.kind !== 'text' && s.kind !== 'textBlock') || s.role === 'read') continue;
    captionChecked.add(b.li);
    // A textBlock is judged by its rendered (wrapped, `\n`-split) lines, not its source string.
    const wordsPerLine = (str: string): number =>
      s.kind === 'textBlock'
        ? Math.max(0, ...breakTextBlock(str, (s.maxWidth * scale) / (s.fontSize * scale), textMetricsClassFor(s.font)).map((l) => textWords(l.text).length))
        : textWords(str).length;
    const long = textBoxes.filter((x) => x.li === b.li && wordsPerLine(x.str) >= CAPTION_MIN_WORDS);
    const warn = safeAreaWarning(b.li, b.label, 'caption', long, w, h, asFraction);
    if (warn) warnings.push(warn);
  }

  return warnings;
}

/** Text that declares itself texture (`role: 'atmosphere'`): the overlap and layout checks leave it alone (X807). */
function isAtmosphere(layer: LayerSpec): boolean {
  const s = layer.sprite;
  return (s.kind === 'text' || s.kind === 'textBlock') && s.role === 'atmosphere';
}

/** `text-safe-area` for one layer: the union of its boxes within 5 % of an edge. */
function safeAreaWarning(li: number, label: string, noun: 'text' | 'caption', boxes: Array<{ x0: number; y0: number; x1: number; y1: number }>, w: number, h: number, asFraction: (b: { x0: number; y0: number; x1: number; y1: number }) => WarningBox): SpecWarning | null {
  if (boxes.length === 0) return null;
  const edges: string[] = [];
  const x0 = Math.min(...boxes.map((x) => x.x0));
  const x1 = Math.max(...boxes.map((x) => x.x1));
  const y0 = Math.min(...boxes.map((x) => x.y0));
  const y1 = Math.max(...boxes.map((x) => x.y1));
  if (x0 < w * READ_SAFE_AREA) edges.push('left');
  if (x1 > w * (1 - READ_SAFE_AREA)) edges.push('right');
  if (y0 < h * READ_SAFE_AREA) edges.push('top');
  if (y1 > h * (1 - READ_SAFE_AREA)) edges.push('bottom');
  if (edges.length === 0) return null;
  return {
    path: `layers[${li}]`,
    code: 'text-safe-area',
    message: `${label} ${noun === 'caption' ? "is a long line of text without role: 'read'" : "is declared role: 'read'"} but its box is within ${READ_SAFE_AREA * 100}% of the ${edges.join(' and ')} edge${edges.length === 1 ? '' : 's'} at ${w}×${h} — displays crop and bezels hide that zone; move it inward`,
    boxes: [asFraction({ x0, y0, x1, y1 })],
  };
}

/**
 * Every static text box of `spec` (built as `entities`) — `text` entities and
 * `textBlock`s, through rotation and the layer / group transform — as the
 * renderer would place them. The single-instant checks (off-screen, layout,
 * legibility, safe area) read these at the sample time; the overlap check
 * reads them at each key boundary (`textOverlapSamples`).
 */
function staticTextBoxes(spec: SaverSpec, allEntities: Entity[][], hidden: boolean[] | null, w: number, h: number, scale: number, only?: ReadonlySet<number>): TextBoxAt[] {
  const textBoxes: TextBoxAt[] = [];
  for (let li = 0; li < spec.layers.length; li++) {
    if (hidden?.[li]) continue;
    if (only && !only.has(li)) continue;
    const layer = spec.layers[li]!;
    const s = layer.sprite;
    if (layer.motion.type !== 'static') continue;
    if (s.kind !== 'text' && s.kind !== 'textBlock') continue;
    const label = layer.key ? `\`${layer.key}\`` : `layers[${li}]`;
    for (const e of allEntities[li]!) {
      const p = positionAt(e, 0, w, h);
      const unturned = s.kind === 'textBlock' ? textBlockBoxAt(s, p, w, h) : textBoxAt(s, e, p, spec, w, h);
      // The renderer turns text about its entity by `rotate`: a vertical
      // caption is tall and narrow, not a long line off the edge (X603).
      const rot = rotationAt(e, 0);
      const turn = (q: { x: number; y: number }) => ({ x: p.x + (q.x - p.x) * Math.cos(rot) - (q.y - p.y) * Math.sin(rot), y: p.y + (q.x - p.x) * Math.sin(rot) + (q.y - p.y) * Math.cos(rot) });
      // A layer `transform` moves (and scales) the painted text: judge the box where it lands.
      // Both turns compose on the corners before one box is taken, so rotations that cancel don't grow it.
      const map = paintMap(spec, layer, w, h, scale);
      const both = rot && map ? (q: { x: number; y: number }) => map(turn(q)) : rot ? turn : map;
      const box = both ? { ...unturned, ...mapBox(both, unturned) } : unturned;
      const corners = both && cornersOf(unturned).map(both);
      const raw = rot ? { ...unturned, ...mapBox(turn, unturned) } : unturned;
      // What the layer guarantees it paints, worst case: base alpha minus its
      // pulse trough (ignoring `emit`'s on/off envelope — a mark's on-screen
      // duty cycle is a readability question, not an ink-colour one; sampling
      // at `t = 0` would otherwise flag every emitting layer as invisible)
      // times a textBlock's own `opacity` — so faint or invisible
      // `role: 'read'` text can't hide behind an unmeasured alpha.
      const baseAlpha = Math.max(0, Math.min(1, e.alpha - e.pulseAmp)) * (s.kind === 'textBlock' ? (s.opacity ?? 1) : 1);
      const alpha = layer.opacity === undefined && layer.group === undefined ? baseAlpha : baseAlpha * paintOpacity(spec, layer);
      const str = s.kind === 'textBlock' ? textBlockText(s) : (s.strings[e.spriteIndex] ?? s.strings[0] ?? '');
      textBoxes.push({ li, label, alpha, peak: Math.min(1, e.alpha + e.pulseAmp), str, ...box, rawW: raw.x1 - raw.x0, rawH: raw.y1 - raw.y0, ...(corners ? { corners } : {}) });
    }
  }
  return textBoxes;
}

/**
 * Per layer, whether any `timeline` key can change it: a key on the layer, on
 * its group, on a whole-object parent of either, or on a root field that
 * resizes every layer. Null without a timeline (nothing is keyed).
 */
function keyedLayers(spec: SaverSpec): boolean[] | null {
  if (!spec.timeline) return null;
  const paths = [...timelineTracks(spec).keys()];
  if (paths.length === 0) return null;
  return spec.layers.map((l, i) => paths.some((p) => keyTouchesLayer(p, i, l)));
}

/** Per layer, whether a `timeline` key can change its own or its group's `transform`. Null without a timeline. */
function sweptLayers(spec: SaverSpec): boolean[] | null {
  if (!spec.timeline) return null;
  const paths = [...timelineTracks(spec).keys()];
  const keyedUnder = (tf: string): boolean => paths.some((p) => `${p}.`.startsWith(`${tf}.`) || tf.startsWith(`${p}.`));
  return spec.layers.map((l, i) => keyedUnder(`layers.${i}.transform`) || (l.group !== undefined && keyedUnder(`groups.${l.group}.transform`)));
}

/** Whether a key on (index-form) `path` can change layer `i`. */
function keyTouchesLayer(path: string, i: number, layer: LayerSpec): boolean {
  const lp = `layers.${i}`;
  if (path === 'layers' || path === lp || path.startsWith(`${lp}.`)) return true;
  if (path === 'referenceViewport' || path === 'units') return true;
  if (layer.group === undefined) return false;
  const gp = `groups.${layer.group}`;
  return path === 'groups' || path === gp || path.startsWith(`${gp}.`);
}

/** Text visible below this alpha or effective scale reads as gone (X759, X776: a box at scale 0.001 is not a box). */
const TEXT_VISIBLE_FLOOR = 0.02;

/** The smaller of a layer's two painted axis scales (its own transform × its group's). */
function paintAxisScale(spec: SaverSpec, layer: LayerSpec): number {
  const axes = (tf: LayerSpec['transform']): [number, number] => {
    const s = Math.abs(tf?.scale ?? 1);
    return [s * Math.abs(tf?.scaleX ?? 1), s * Math.abs(tf?.scaleY ?? 1)];
  };
  const [lx, ly] = axes(layer.transform);
  const [gx, gy] = axes(groupOf(spec, layer)?.transform);
  return Math.min(lx * gx, ly * gy);
}

/** Cap on the key boundaries the overlap check resolves (each one rebuilds the scene's entities when its structure changes). */
const TEXT_OVERLAP_MAX_SAMPLES = 48;

/**
 * What the text-overlap check judges. `now`: every static text box at the
 * sample instant `tNow`, visible or not — the pairs it may raise. `visible`:
 * the boxes that SHOW, at `tNow` first (its `t` null, so the message stays
 * the instant's own) and then, when a timeline keys the text, at every key
 * boundary of those keys (starts and ends, folded into one lap under `loop`,
 * none past `until`), the scene resolved there and its entities rebuilt
 * whenever its structure differs. Null with fewer than two judged layers.
 */
function textOverlapSamples(
  authored: SaverSpec,
  spec: SaverSpec,
  allEntities: Entity[][],
  keyed: boolean[] | null,
  hidden: boolean[] | null,
  tNow: number,
  until: number | undefined,
  seed: number,
  w: number,
  h: number,
): { now: TextBoxAt[]; visible: Array<{ t: number | null; boxes: TextBoxAt[] }> } | null {
  const candidates = new Set<number>();
  spec.layers.forEach((l, li) => {
    const k = l.sprite.kind;
    if (!hidden?.[li] && (k === 'text' || k === 'textBlock') && !isAtmosphere(l)) candidates.add(li);
  });
  if (candidates.size < 2) return null;
  const visibleAt = (t: number, at: SaverSpec, entities: Entity[][], boxes?: TextBoxAt[]): TextBoxAt[] => {
    const { scale } = entityScales(at, w, h);
    return (boxes ?? staticTextBoxes(at, entities, hidden, w, h, scale, candidates)).filter((b) => textBoxVisible(at, at.layers[b.li]!, b, t, w, h, scale));
  };
  const now = staticTextBoxes(spec, allEntities, hidden, w, h, entityScales(spec, w, h).scale, candidates);
  const visible: Array<{ t: number | null; boxes: TextBoxAt[] }> = [{ t: null, boxes: visibleAt(tNow, spec, allEntities, now) }];
  if (keyed && [...candidates].some((li) => keyed[li])) {
    const touches = (path: string): boolean => [...candidates].some((li) => keyTouchesLayer(path, li, authored.layers[li]!));
    let times = timelineSampleTimes(authored, false, 120, touches).filter((t) => t !== tNow && (until === undefined || t <= until));
    if (times.length > TEXT_OVERLAP_MAX_SAMPLES) {
      const step = times.length / TEXT_OVERLAP_MAX_SAMPLES;
      times = Array.from({ length: TEXT_OVERLAP_MAX_SAMPLES }, (_, i) => times[Math.floor(i * step)]!);
    }
    const built = new Map<string, Entity[][]>([[structuralSignature(spec), allEntities]]);
    for (const t of times) {
      const at = resolveTimelineAt(authored, t, true);
      const sig = structuralSignature(at);
      let entities = built.get(sig);
      if (!entities) {
        const sc = entityScales(at, w, h);
        const rng = createRng(seed);
        entities = at.layers.map((l) => buildEntities(l, rng, w, h, sc.scale, sc.countScale));
        built.set(sig, entities);
      }
      visible.push({ t, boxes: visibleAt(t, at, entities) });
    }
  }
  return { now, visible };
}

/** Whether a static text box shows at `t` (see `textOverlapSamples`). */
function textBoxVisible(spec: SaverSpec, layer: LayerSpec, b: TextBoxAt, t: number, w: number, h: number, scale: number): boolean {
  if (b.x1 <= 0 || b.x0 >= w || b.y1 <= 0 || b.y0 >= h) return false;
  if (paintAxisScale(spec, layer) <= TEXT_VISIBLE_FLOOR) return false;
  const s = layer.sprite;
  let a = paintOpacity(spec, layer) * b.peak;
  if (s.kind === 'textBlock') {
    a *= s.opacity ?? 1;
    if (s.reveal) {
      const fsPx = s.fontSize * scale;
      const lines = breakTextBlock(textBlockText(s), (s.maxWidth * scale) / fsPx, textMetricsClassFor(s.font));
      if (revealState(lines, s.reveal, t).progress <= 0) return false;
    }
  }
  return a > TEXT_VISIBLE_FLOOR;
}

/** A box's four corners, in order round it. */
const cornersOf = (b: Edges): Pt[] => [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];

/**
 * Two boxes' intersection as a share of the smaller box. A turned box is judged
 * as it is painted, not by the upright box around it: two parallel slanted
 * labels with a clear gap share nothing (F165, X1191). The upright boxes are
 * still the first test, so turning a pair can only lower its share.
 */
function overlapShare(a: TextBoxAt, b: TextBoxAt): number {
  const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (ix <= 0 || iy <= 0) return 0;
  const smaller = Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
  const upright = smaller > 0 ? (ix * iy) / smaller : 0;
  if (!a.corners && !b.corners) return upright;
  const qa = a.corners ?? cornersOf(a);
  const qb = b.corners ?? cornersOf(b);
  const smallerTurned = Math.min(polygonArea(qa), polygonArea(qb));
  return smallerTurned > 0 ? Math.min(upright, polygonArea(clipConvex(qa, qb)) / smallerTurned) : 0;
}

/** The part of convex polygon `a` inside convex polygon `b`: `a` cut along each of `b`'s edges in turn. */
function clipConvex(a: Pt[], b: Pt[]): Pt[] {
  /** Which side of the line p→q the point r is on (and how far, times its length). */
  const side = (p: Pt, q: Pt, r: Pt): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  // `b` may be wound either way (a mirroring `scaleX` flips it): its inside is where its own next corner lies.
  const inside = Math.sign(side(b[0]!, b[1]!, b[2]!));
  let cut = a;
  b.forEach((p, i) => {
    const d = cut.map((r) => inside * side(p, b[(i + 1) % b.length]!, r));
    cut = cut.flatMap((r, j) => {
      const k = (j + 1) % cut.length;
      const kept = d[j]! >= 0 ? [r] : [];
      if (d[j]! * d[k]! >= 0) return kept;
      const f = d[j]! / (d[j]! - d[k]!);
      return [...kept, { x: r.x + (cut[k]!.x - r.x) * f, y: r.y + (cut[k]!.y - r.y) * f }];
    });
  });
  return cut;
}

/**
 * The densest one-second window of luminance key boundaries in a timeline,
 * resolved and run through the WCAG analyzer at a stricter rate — a tile
 * counts once it reaches 2 flashes a second — or null when nothing flickers
 * that fast over a quarter of the frame. One window, at most
 * {@link NEAR_FLASH_MAX_BOUNDARIES} boundaries of it: this runs on every
 * preview, and a window denser than that is the publish gate's to judge.
 */
function nearLimitFlash(spec: SaverSpec): { flashesPerSecond: number; area: number; at: number } | null {
  if (!spec.timeline) return null;
  const { times, lap } = lumaKeyTimes(spec);
  // Two flashes are four reversals inside the window.
  let best: { from: number; n: number } | null = null;
  for (let i = 0, e = 0; i < times.length; i++) {
    while (e < times.length && times[e]! < times[i]! + 1000) e++;
    if (e - i >= 4 && (!best || e - i > best.n)) best = { from: i, n: e - i };
  }
  if (!best) return null;
  const window = times.slice(best.from, best.from + Math.min(best.n, NEAR_FLASH_MAX_BOUNDARIES));
  const samples = flashSampleTimes(window).map((t) => ({ t, lum: luminanceGrid(spec, { t, cols: 16, rows: 9 }).cells.flat().map((v) => srgbToLinear(v * 255)) }));
  const r = analyzeFlashes(samples, { maxFlashesPerSecond: 1 }).general;
  if (!r.fails) return null;
  return { flashesPerSecond: r.worstTileFlashesPerSecond, area: r.flashingAreaFraction, at: lap ? window[0]! % lap : window[0]! };
}

/**
 * The brightest ground a `role: 'read'` box can find itself on: for every
 * additive layer (`lighter` / `screen`) whose entities can reach the box and
 * are big enough to sit under a glyph, the brightest per-entity plate — its
 * own colour composited at its own peak alpha (base + pulse), never a
 * different entity's alpha borrowed onto it. Reach is judged at rest: a
 * static entity is its disc at `t = 0` (a path drawing, the ink in it:
 * `inksOnBox`); an orbit is its centre ± radius; every travelling motion, and
 * a layer whose `transform` the timeline keys (`swept`), can be anywhere. The disc's diameter is the
 * entity's largest possible rendered extent — grow breathing, a rect/bar's
 * second dimension (thickness/aspect height can exceed the primary size),
 * and the peak scale warp/emit reach over their lifecycle — so a mote that
 * balloons under a line is not dismissed as dust because it starts small.
 */
function brightestAdditivePlate(
  spec: SaverSpec,
  allEntities: Entity[][],
  ground: Rgb,
  box: TextBoxAt,
  w: number,
  h: number,
  swept: boolean[] | null,
): { rgb: Rgb; label: string } | null {
  const unitScale = spec.units === 'px' ? 1 : Math.min(w, h);
  let best: { rgb: Rgb; label: string; lum: number } | null = null;
  for (let lj = 0; lj < spec.layers.length; lj++) {
    const layer = spec.layers[lj]!;
    const blend = layer.blend;
    if (blend !== 'lighter' && blend !== 'screen') continue;
    if (lj === box.li) continue;
    const entities = allEntities[lj]!;
    // Only a layer that is actually moved at draw time (its own or its
    // group's transform) may reach anywhere; opacity alone moves nothing. A
    // sprite is followed through a transform no key changes (F165, X1274).
    const map = paintMap(spec, layer, w, h, unitScale);
    const moved = map !== null;
    const anywhere = !!swept?.[lj];
    for (const e of entities) {
      const growScale = (e.motion === 'warp' ? WARP_MAX_SCALE : 1) * (e.emit ? Math.max(e.emit.growFrom, e.emit.growTo) : 1);
      const maxDim = Math.max(e.size, e.size2 ?? 0) * (1 + e.growAmp) * growScale;
      if (maxDim < box.fs) continue;
      const counts = anywhere ? undefined : inksOnBox(spec, layer, e, box, w, h, map);
      if (!anywhere && !counts && !entityReachesBox(e, maxDim / 2, box, w, h, map)) continue;
      // What the entity actually paints: a path drawing's parts (fill,
      // gradient stops, stroke), else its one colour. A drawing whose paint is
      // all its own never paints the entity colour, declared or not, so that
      // colour must not light the plate.
      const inks = spriteInks(layer, e, counts);
      if (!inks || inks.length === 0) continue;
      const a = layer.opacity === undefined && layer.group === undefined ? Math.min(1, e.alpha + e.pulseAmp) : Math.min(1, e.alpha + e.pulseAmp) * paintOpacity(spec, layer);
      if (a <= 0) continue;
      for (const hex of inks) {
        const plate = additivePlate(ground, hexRgb(hex), a, blend);
        const lum = relativeLuminance(plate);
        if (!best || lum > best.lum) {
          best = { rgb: plate, label: layer.key ? `\`${layer.key}\`` : `layers[${lj}]`, lum };
        }
      }
    }
    // The layer's `links` are paint of their own: lines in `links.color`, or
    // in each line's start entity's colour (`compile.ts` `drawLinks`). Like a
    // sprite, a line lights the plate only when it is at least a glyph tall.
    const links = layer.links;
    if (!links || (entities.length < 2 && links.mode !== 'pairs')) continue;
    const linkTo = links.mode === 'pairs' ? links.to : undefined;
    const targets = linkTo === undefined ? undefined : allEntities[spec.layers.findIndex((l) => l.key === linkTo)]?.map((e) => positionAt(e, 0, w, h));
    const lw = (links.width ?? (unitScale === 1 ? 1 : 1 / LIMITS.referenceViewport)) * unitScale;
    if (lw < box.fs) continue;
    const sprite = layer.sprite;
    const lineInk = (e: Entity): string => links.color ?? (isShapedSprite(sprite) ? entityColor(sprite, e.colorIndex) : UNPAINTED_COLOR);
    const lineAlpha = (e: Entity): number => {
      const a = links.alpha ?? Math.min(1, e.alpha + e.pulseAmp);
      return layer.opacity === undefined && layer.group === undefined ? a : a * paintOpacity(spec, layer);
    };
    // Reach: static lines between static entities are judged where they lie;
    // anything that moves may sweep a line across the box.
    // A static line also keeps its own `falloff` fade (`drawLinks`); a moving
    // one can close to any length, so it is judged unfaded.
    const farStill = linkTo === undefined || (allEntities[spec.layers.findIndex((l) => l.key === linkTo)] ?? []).every((e) => e.motion === 'static');
    const still = !moved && farStill && entities.every((e) => e.motion === 'static');
    let starts: Array<{ e: Entity; fade: number }>;
    if (still) {
      const positions = entities.map((e) => positionAt(e, 0, w, h));
      const maxDistPx = linkMaxDistPx(links, unitScale);
      const edges = linkEdges(links, positions, maxDistPx, false, w, h, targets);
      starts = edges
        .filter(({ i, j }) => segmentReachesBox(positions[i]!, (targets ?? positions)[j]!, lw / 2, box))
        .map(({ i, dist }) => ({ e: entities[i]!, fade: links.falloff && Number.isFinite(maxDistPx) ? Math.max(0, 1 - dist / maxDistPx) : 1 }));
    } else starts = entities.map((e) => ({ e, fade: 1 }));
    for (const { e, fade } of starts) {
      const a = lineAlpha(e) * fade;
      if (a <= 0) continue;
      const plate = additivePlate(ground, hexRgb(lineInk(e)), a, blend);
      const lum = relativeLuminance(plate);
      if (!best || lum > best.lum) best = { rgb: plate, label: `${layer.key ? `\`${layer.key}\`` : `layers[${lj}]`} links`, lum };
      // Flow dashes pass over the text too, in their own colour.
      const flow = links.flow;
      if (!flow) continue;
      const over = additivePlate(ground, hexRgb(flow.color ?? lineInk(e)), (flow.alpha ?? 1) * fade, blend);
      const overLum = relativeLuminance(over);
      if (overLum > best.lum) best = { rgb: over, label: `${layer.key ? `\`${layer.key}\`` : `layers[${lj}]`} link flow`, lum: overLum };
    }
  }
  return best ? { rgb: best.rgb, label: best.label } : null;
}

/**
 * Whether the line p→q as the canvas strokes it — `lineCap: 'butt'`, so the
 * rectangle p→q widened by `r` on each side and not extended past either end —
 * overlaps the box. Separating axes: the box's two and the line's two.
 */
function segmentReachesBox(p: { x: number; y: number }, q: { x: number; y: number }, r: number, box: TextBoxAt): boolean {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return false; // a zero-length butt-capped line paints nothing
  const nx = (-dy / len) * r;
  const ny = (dx / len) * r;
  const stroke = [
    { x: p.x + nx, y: p.y + ny },
    { x: q.x + nx, y: q.y + ny },
    { x: q.x - nx, y: q.y - ny },
    { x: p.x - nx, y: p.y - ny },
  ];
  const corners = [
    { x: box.x0, y: box.y0 },
    { x: box.x1, y: box.y0 },
    { x: box.x1, y: box.y1 },
    { x: box.x0, y: box.y1 },
  ];
  for (const [ax, ay] of [[1, 0], [0, 1], [dx, dy], [-dy, dx]] as const) {
    let sMin = Infinity;
    let sMax = -Infinity;
    for (const c of stroke) {
      const v = c.x * ax + c.y * ay;
      sMin = Math.min(sMin, v);
      sMax = Math.max(sMax, v);
    }
    let bMin = Infinity;
    let bMax = -Infinity;
    for (const c of corners) {
      const v = c.x * ax + c.y * ay;
      bMin = Math.min(bMin, v);
      bMax = Math.max(bMax, v);
    }
    if (sMax <= bMin || bMax <= sMin) return false;
  }
  return true;
}

/**
 * The colour of a layer ABOVE `li` that frames the point through a hole: a
 * static, opaque path drawing with more than one subpath whose outline box
 * holds the point while its fill does not (a window, a slit, a porthole).
 * What shows through is seen against that frame, not the background (X610).
 */
function holeFrame(
  spec: SaverSpec,
  allEntities: Entity[][],
  li: number,
  hidden: boolean[] | null,
  pt: { x: number; y: number },
  w: number,
  h: number,
): { rgb: Rgb; luma: number } | null {
  for (let lj = li + 1; lj < spec.layers.length; lj++) {
    if (hidden?.[lj]) continue;
    const layer = spec.layers[lj]!;
    const sp = layer.sprite;
    if (sp.kind !== 'polygon' || !isPathPolygon(sp) || sp.soft) continue;
    if (layer.motion.type !== 'static' || layer.blend !== undefined || layer.transform !== undefined || groupOf(spec, layer)?.transform !== undefined) continue;
    if (flattenSprite(sp).subpaths < 2) continue;
    const a = layer.opacity === undefined && layer.group === undefined ? 1 : paintOpacity(spec, layer);
    for (const e of allEntities[lj]!) {
      if (e.spinSpeed !== 0 || e.rotate || e.alpha * a < 0.9) continue;
      const c = positionAt(e, 0, w, h);
      // The outline lands through the drawing's frame (span stretches it,
      // origin anchors it), as the renderer draws it.
      const fr = pathFrame(sp, e.size / 2, w, h);
      const pts = flattenSprite(sp).points.map(([u, v]) => ({ x: (u - fr.ox) * fr.sx, y: (v - fr.oy) * fr.sy }));
      if (pts.length < 3) continue;
      const dx = pt.x - c.x;
      const dy = pt.y - c.y;
      if (dx < Math.min(...pts.map((q) => q.x)) || dx > Math.max(...pts.map((q) => q.x))) continue;
      if (dy < Math.min(...pts.map((q) => q.y)) || dy > Math.max(...pts.map((q) => q.y))) continue;
      if (pointInPolygon(dx, dy, pts)) continue;
      // What the frame paints, not its base colour: parts may override it, and
      // a frame whose parts are all invisible frames nothing.
      const ink = spriteInks(layer, e)?.[0];
      if (ink === undefined) continue;
      const rgb = hexRgb(ink);
      return { rgb, luma: 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b };
    }
  }
  return null;
}

/**
 * What an earlier layer has painted at `pt` (t = 0), composited over the
 * page colour (or over `base`, the page sampled where `pt` is, when the
 * caller has it), or null when nothing solid sits there. Conservative on
 * purpose: only static, transform-free, hard-edged shapes painted normally
 * or with `multiply` (an ink plate darkens what is under it: F165, X1186)
 * count, with exact containment for circles, axis-aligned (or quarter-turned)
 * rects and unrotated polygons — so the low-contrast check can only be
 * talked out of firing by a plate that is really there. An unrotated path
 * drawing counts through the filled parts that hold the point, their colours
 * weighted by each part's area (F146, X783: a chip on a seven-part card is
 * on the card, as it is on a rect card).
 */
function groundUnder(
  spec: SaverSpec,
  allEntities: Entity[][],
  li: number,
  hidden: boolean[] | null,
  pt: { x: number; y: number },
  w: number,
  h: number,
  base: Rgb = backgroundRgb(spec),
): { rgb: Rgb; luma: number } | null {
  let plate: Rgb = base;
  let covered = false;
  for (let lj = 0; lj < li; lj++) {
    if (hidden?.[lj]) continue;
    const layer = spec.layers[lj]!;
    const sp = layer.sprite;
    if (layer.motion.type !== 'static' || (layer.blend !== undefined && layer.blend !== 'multiply') || layer.transform !== undefined || groupOf(spec, layer)?.transform !== undefined) continue;
    const over = layer.blend === 'multiply' ? multiplyPlate : sourceOverPlate;
    // A chip that is not there for the whole run (lifecycle, sparse emit) is
    // not a ground the text can lean on.
    if (layer.life !== undefined || layer.emit !== undefined) continue;
    if ((sp.kind === 'circle' || sp.kind === 'polygon') && sp.soft) continue;
    if (sp.kind !== 'circle' && sp.kind !== 'rect' && sp.kind !== 'polygon') continue;
    // A path drawing paints through its parts (own colours, opacity, holes), not its base colour.
    const drawing = sp.kind === 'polygon' && isPathPolygon(sp);
    const a = layer.opacity === undefined && layer.group === undefined ? 1 : paintOpacity(spec, layer);
    for (const e of allEntities[lj]!) {
      if (e.spinSpeed !== 0 || e.pulseAmp > 0 || e.growAmp > 0 || e.alpha * a <= 0) continue;
      const hex = spriteHex(layer, e);
      if (hex === null) continue;
      const c = positionAt(e, 0, w, h);
      const dx = pt.x - c.x;
      const dy = pt.y - c.y;
      if (drawing) {
        if (e.rotate) continue;
        const ink = pathGroundAt(sp, e, dx, dy, w, h);
        if (!ink) continue;
        plate = over(plate, ink.rgb, Math.min(1, e.alpha * a * ink.opacity));
        covered = true;
        continue;
      }
      let inside = false;
      if (sp.kind === 'circle') inside = Math.hypot(dx, dy) <= e.size / 2;
      else if (sp.kind === 'rect') {
        const rot = ((e.rotate ?? 0) % Math.PI + Math.PI) % Math.PI;
        const quarter = Math.abs(rot - Math.PI / 2) < 0.01;
        if (rot > 0.01 && rot < Math.PI - 0.01 && !quarter) continue;
        const hx = (quarter ? (e.size2 ?? e.size) : e.size) / 2;
        const hy = (quarter ? e.size : (e.size2 ?? e.size)) / 2;
        inside = Math.abs(dx) <= hx && Math.abs(dy) <= hy;
      } else {
        if (e.rotate) continue;
        inside = pointInPolygon(dx, dy, polygonPoints(sp, e.size / 2));
      }
      if (!inside) continue;
      plate = over(plate, hexRgb(hex), Math.min(1, e.alpha * a));
      covered = true;
    }
  }
  return covered ? { rgb: plate, luma: 0.2126 * plate.r + 0.7152 * plate.g + 0.0722 * plate.b } : null;
}

/**
 * The paint a path drawing lays at an offset (`dx`, `dy`) px from its entity
 * centre: the filled, visible parts whose outline holds the point, as one
 * colour — each part's fill (a gradient by its stops, weighted by the span
 * each governs, a translucent stop leaning toward the part's colour) weighted
 * by the part's area × opacity — and their area-weighted opacity. Null when
 * no filled part holds the point (a stroke-only line is not a ground).
 */
function pathGroundAt(
  sp: Extract<LayerSpec['sprite'], { kind: 'polygon' }>,
  e: Entity,
  dx: number,
  dy: number,
  w: number,
  h: number,
): { rgb: Rgb; opacity: number } | null {
  const base = sp.colors?.[e.colorIndex] ?? sp.color;
  const fr = pathFrame(sp, e.size / 2, w, h);
  // The point in the drawing's unit box (the inverse of the renderer's frame).
  const u = dx / fr.sx + fr.ox;
  const v = dy / fr.sy + fr.oy;
  let r = 0, g = 0, b = 0, wsum = 0, area = 0;
  for (const part of pathParts(sp)) {
    if (!part.fill || part.opacity <= 0 || part.flat.points.length < 3) continue;
    const box = part.box;
    if (Math.abs(u - box.cx) > box.hw || Math.abs(v - box.cy) > box.hh) continue;
    const ring = part.flat.points.map(([x, y]) => ({ x, y }));
    if (!pointInPolygon(u, v, ring, part.rule === 'evenodd')) continue;
    // A colourless polygon (nothing paints its entity colour): a translucent
    // stop reads as its own colour, as in `spriteRgb`.
    const under = part.color ?? base;
    const pc = under === undefined ? null : hexRgb(under);
    let rgb = pc ?? hexRgb(UNPAINTED_COLOR);
    if (part.gradient) {
      const weights = gradientStopWeights(part.gradient.stops);
      rgb = { r: 0, g: 0, b: 0 };
      part.gradient.stops.forEach((st, i) => {
        const o = st.opacity ?? 1;
        const c = hexRgb(st.color);
        const beneath = pc ?? c;
        const k = weights[i]!;
        rgb = { r: rgb.r + (c.r * o + beneath.r * (1 - o)) * k, g: rgb.g + (c.g * o + beneath.g * (1 - o)) * k, b: rgb.b + (c.b * o + beneath.b * (1 - o)) * k };
      });
    }
    const pa = Math.max(1e-6, ruleArea(part.flat.points, part.rule === 'evenodd', 1, 1));
    const wt = pa * part.opacity;
    r += rgb.r * wt; g += rgb.g * wt; b += rgb.b * wt;
    wsum += wt;
    area += pa;
  }
  if (wsum <= 0 || area <= 0) return null;
  return { rgb: { r: r / wsum, g: g / wsum, b: b / wsum }, opacity: Math.min(1, wsum / area) };
}

/** Whether a point lies inside a polygon by the even-odd rule (default) or the nonzero winding rule. */
function pointInPolygon(x: number, y: number, pts: Array<{ x: number; y: number }>, evenodd = true): boolean {
  let inside = false;
  let wind = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!;
    const b = pts[j]!;
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
      wind += a.y > b.y ? 1 : -1;
    }
  }
  return evenodd ? inside : wind !== 0;
}

const boxesMeet = (a: Edges, b: Edges): boolean => a.x1 > b.x0 && a.x0 < b.x1 && a.y1 > b.y0 && a.y0 < b.y1;

/** The square of half-extent `r` about a point. */
const boxAbout = (p: Pt, r: number): Edges => ({ x0: p.x - r, y0: p.y - r, x1: p.x + r, y1: p.y + r });

/** Whether an entity's disc of half-extent `r`, painted through `map`, can overlap `box` (see `brightestAdditivePlate`). */
function entityReachesBox(e: Entity, r: number, box: TextBoxAt, w: number, h: number, map: ((p: Pt) => Pt) | null): boolean {
  const orbits = e.motion === 'orbit' && !e.orbitParent;
  if (e.motion !== 'static' && !orbits) return true;
  const reach = orbits ? boxAbout({ x: e.orbitCx, y: e.orbitCy }, e.orbitR + r) : boxAbout(positionAt(e, 0, w, h), r);
  return boxesMeet(map ? mapBox(map, reach) : reach, box);
}

/** Where a path drawing's unit-box points land on screen, as the renderer paints them: the frame, then the turn, the place, the transform (`map`). */
function placePath(s: PolygonSprite, e: Entity, w: number, h: number, map: ((p: Pt) => Pt) | null): (q: Pt) => Pt {
  const fr = pathFrame(s, e.size / 2, w, h);
  const c = positionAt(e, 0, w, h);
  const cos = Math.cos(e.rotate ?? 0);
  const sin = Math.sin(e.rotate ?? 0);
  return (q) => {
    const x = (q.x - fr.ox) * fr.sx;
    const y = (q.y - fr.oy) * fr.sy;
    const p = { x: c.x + x * cos - y * sin, y: c.y + x * sin + y * cos };
    return map ? map(p) : p;
  };
}

/** The screen box round one part of a placed drawing. */
const partBoxAt = ({ box: { cx, cy, hw, hh } }: ResolvedPart, place: (q: Pt) => Pt): ScreenBox => mapBox(place, { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh });

/** The share of a box, grown by `pad` (half a line's width) on every side, that lies inside the frame, 0..1. */
function shareInFrame(b: ScreenBox, w: number, h: number, pad = 0): number {
  const [x0, y0, x1, y1] = [b.x0 - pad, b.y0 - pad, b.x1 + pad, b.y1 + pad];
  const area = (x1 - x0) * (y1 - y0);
  const seen = Math.max(0, Math.min(w, x1) - Math.max(0, x0)) * Math.max(0, Math.min(h, y1) - Math.max(0, y0));
  return area > 0 ? seen / area : 1;
}

/**
 * Which inks of a path drawing that stays in place land on `box`: a fill by its
 * own part's bounds, a stroke by the lines it draws, never by the unit box the
 * whole drawing sits in (F165: a hairline far under a title, X1190; one part
 * painting at the drawing's foot, X1274). A turning one sweeps each part's ink
 * round its centre. Undefined when that cannot be told — not a path drawing,
 * or one that travels or grows — so every ink counts.
 */
function inksOnBox(spec: SaverSpec, layer: LayerSpec, e: Entity, box: TextBoxAt, w: number, h: number, map: ((p: Pt) => Pt) | null): ((part: ResolvedPart, ink: 'fill' | 'stroke') => boolean) | undefined {
  const s = layer.sprite;
  if (s.kind !== 'polygon' || !isPathPolygon(s)) return undefined;
  const grows = e.growAmp > 0 || (e.emit && (e.emit.growFrom !== 1 || e.emit.growTo !== 1));
  if (e.motion !== 'static' || grows) return undefined;
  const turns = e.spinSpeed !== 0 || !!e.rock;
  const r = e.size / 2;
  const fr = pathFrame(s, r, w, h);
  const c = positionAt(e, 0, w, h);
  const place = placePath(s, e, w, h, map);
  return (part, ink) => {
    if (ink === 'fill' && part.flat.points.length < 3) return false;
    const half = ink === 'stroke' ? (part.stroke!.width * r) / 2 : 0;
    if (turns) {
      let far = 0;
      for (const { points } of part.flat.lines) for (const [x, y] of points) {
        far = Math.max(far, Math.hypot((x - fr.ox) * fr.sx, (y - fr.oy) * fr.sy));
      }
      const reach = boxAbout(c, far + half);
      return boxesMeet(map ? mapBox(map, reach) : reach, box);
    }
    if (ink === 'fill') return boxesMeet(partBoxAt(part, place), box);
    // The whole line, whatever span `draw` shows now: it may be drawn on later.
    // Its width grows by the most any axis is stretched, not the mean of the two.
    const lineHalf = half * paintStretch(spec, layer);
    return part.flat.lines.some(({ points, closed }) => {
      const pts = points.map(([x, y]) => place({ x, y }));
      if (closed) pts.push(pts[0]!);
      // Each end too: a round cap, or a dot (a line of no length), reaches past the segment itself.
      return pts.some((p, i) => boxesMeet(boxAbout(p, lineHalf), box) || (i > 0 && segmentReachesBox(pts[i - 1]!, p, lineHalf, box)));
    });
  };
}

/**
 * The outline / drop-shadow idiom (X416): the SAME string painted twice at the
 * same size, nudged a few px — a dark copy under the fill. That is one title,
 * not two labels colliding. "A few px" is judged against the glyph height, so
 * it holds at every viewport: centres within 15 % of it on EACH axis, sizes
 * within 10 %. Per axis, not by straight-line distance: the four-corner
 * outline puts copies at (±d, ±d), and the diagonal opposites sit √2 further
 * apart than the axis neighbours for the same nudge (X611).
 */
const OUTLINE_STACK_OFFSET = 0.15;

function isOutlineStack(a: TextBoxAt, b: TextBoxAt): boolean {
  if (a.str !== b.str || a.str.trim() === '') return false;
  const fs = Math.min(a.fs, b.fs);
  if (fs <= 0 || Math.abs(a.fs - b.fs) > 0.1 * Math.max(a.fs, b.fs)) return false;
  const dx = (a.x0 + a.x1) / 2 - (b.x0 + b.x1) / 2;
  const dy = (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2;
  return Math.max(Math.abs(dx), Math.abs(dy)) <= OUTLINE_STACK_OFFSET * fs;
}

interface TextBoxAt {
  li: number;
  label: string;
  /** The painted string — two boxes of one string offset a hair are an outline, not a clash. */
  str: string;
  /**
   * Worst case, not "at rest": base alpha minus its pulse trough (never the
   * `emit` envelope, whose on/off duty cycle is excluded on purpose) times a
   * textBlock's own `opacity`.
   */
  alpha: number;
  /** The entity's own peak alpha (base + pulse), before paint opacity: whether it ever shows, not what it guarantees. */
  peak: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Glyph height in px — what an additive layer must out-size to sit under a line. */
  fs: number;
  /** The box's size before the layer `transform` — in the units a layout `gap` is measured in. */
  rawW: number;
  rawH: number;
  /** Its four corners in order, when the text is turned or transformed: the box itself, where x0…y1 only bound it. */
  corners?: Pt[];
}

type Edges = Pick<TextBoxAt, 'x0' | 'y0' | 'x1' | 'y1'>;
type Box = Edges & Pick<TextBoxAt, 'fs'>;

/**
 * Box of one `text` entity, mirroring the renderer: a `font` with a px size is
 * used verbatim (scaled by the same viewport/reference ratio the renderer
 * applies), otherwise the seeded per-entity size; `align`/`baseline` move the
 * anchor; `maxWidth` is a hard cap because `fillText(text, x, y, maxWidth)`
 * squeezes the glyphs to fit.
 */
function textBoxAt(
  s: Extract<LayerSpec['sprite'], { kind: 'text' }>,
  e: Entity,
  p: { x: number; y: number },
  spec: SaverSpec,
  w: number,
  h: number,
): Box {
  const m = s.font ? FONT_PX_RE.exec(s.font) : null;
  const fontScale = spec.units === 'px' ? 1 : Math.min(w, h) / (spec.referenceViewport ?? LIMITS.referenceViewport);
  const fh = m ? Number(m[1]) * fontScale : e.size;
  const str = s.strings[e.spriteIndex] ?? s.strings[0] ?? '';
  let fw = textWidthEm(str, textMetricsClassFor(s.font)) * fh;
  if (s.maxWidth) fw = Math.min(fw, s.maxWidth * (spec.units === 'px' ? 1 : Math.min(w, h)));
  const align = s.align ?? 'center';
  const baseline = s.baseline ?? 'middle';
  const x0 = align === 'left' ? p.x : align === 'right' ? p.x - fw : p.x - fw / 2;
  const y0 = baseline === 'top' ? p.y : baseline === 'bottom' ? p.y - fh : p.y - fh / 2;
  return { x0, y0, x1: x0 + fw, y1: y0 + fh, fs: fh };
}

/**
 * Box of a `textBlock`, mirroring the renderer: `position` is the block's
 * top-left, lines break with `breakTextBlock`, `align` moves the painted lines
 * inside the `maxWidth` box (not the box itself).
 */
function textBlockBoxAt(
  s: Extract<LayerSpec['sprite'], { kind: 'textBlock' }>,
  p: { x: number; y: number },
  w: number,
  h: number,
): Box {
  const unit = Math.min(w, h);
  const fsPx = s.fontSize * unit;
  const lh = (s.lineHeight ?? 1.4) * fsPx;
  const maxWPx = s.maxWidth * unit;
  const lines = breakTextBlock(textBlockText(s), maxWPx / fsPx, textMetricsClassFor(s.font));
  const maxLineW = lines.reduce((mx, l) => Math.max(mx, l.widthEm), 0) * fsPx;
  const totalH = lines.length * lh;
  const align = s.align ?? 'left';
  const x0 = align === 'center' ? p.x + (maxWPx - maxLineW) / 2 : align === 'right' ? p.x + maxWPx - maxLineW : p.x;
  // Anchor moves the whole block the same way the renderer does (0,0 when absent).
  const { dx, dy } = textBlockAnchorOffset(s, maxWPx, maxLineW, totalH);
  return { x0: x0 + dx, y0: p.y + dy, x1: x0 + dx + maxLineW, y1: p.y + dy + totalH, fs: fsPx };
}

/**
 * Per layer, whether it never shows: its own `opacity`, or its group's, is
 * pinned to 0 — 0 in the base scene and every `timeline` key on that path
 * (and no whole-object key above it) sets 0 too. A glide between zeros stays
 * at zero, so this is exact at every instant, not just at key boundaries,
 * and costs no timeline resolution. Membership is fixed per scene (not
 * steerable or keyable), so a group's pin covers its members. Null when no
 * layer uses `opacity` or `groups` (nothing can be hidden — the common case).
 */
function hiddenLayers(spec: SaverSpec): boolean[] | null {
  if (!spec.groups && !spec.layers.some((l) => l.opacity !== undefined)) return null;
  const tracks = spec.timeline ? timelineTracks(spec) : null;
  const pinnedZero = (path: string, base: unknown, ancestors: string[]): boolean => {
    if (base !== 0) return false;
    if (!tracks) return true;
    for (const [p, keys] of tracks) {
      if (p === path && keys.some((k) => k.value !== 0)) return false;
      if (ancestors.includes(p)) return false; // a whole-object key could set anything
    }
    return true;
  };
  const out = spec.layers.map((l, i) => {
    const lp = `layers.${i}`;
    if (pinnedZero(`${lp}.opacity`, l.opacity, ['layers', lp])) return true;
    const g = l.group !== undefined && spec.groups && Object.prototype.hasOwnProperty.call(spec.groups, l.group) ? spec.groups[l.group] : undefined;
    return !!g && pinnedZero(`groups.${l.group}.opacity`, g.opacity, ['groups', `groups.${l.group}`]);
  });
  return out.some(Boolean) ? out : null;
}

/**
 * Each layer at its most visible (F160, X969): `resolved` (the scene at the
 * default instant) with every keyed paint opacity a layer reads — its own
 * `opacity`, a textBlock's `sprite.opacity`, its group's `opacity` — raised
 * to the largest value the timeline ever gives it, and the colours a keyed
 * `sprite.color` passes through on a text layer. Analytic: the max over the
 * key values (plus the base value, which shows before the first key unless
 * the timeline loops), so it costs one pass over the keys, not a re-advise
 * per sample. Each path is maxed on its own, which can only overstate
 * visibility, so callers use it to silence, never to raise. A path a
 * whole-object key on an ancestor (`layers.0`, `groups.g`) can also set is
 * left at the instant. Keys at or after `until` (a segment's end) never play,
 * and a glide `until` cuts short counts only as far as it has got by then.
 * `settleTimes` are the instants to fall back on where the per-path max
 * misleads (a caption set against a glow that only arrives after it leaves).
 * Null when no key lifts anything — the common case.
 */
interface PeakVisibility {
  spec: SaverSpec;
  /** Layers whose visibility the peak changes. */
  lifted: Set<number>;
  /** A layer's keyed `sprite.color` values, the instant's own first. */
  colours: Map<number, string[]>;
  /**
   * Scene times at which one of layer `li`'s own visibility keys (its paint
   * opacities, its text colour) has finished its glide, plus 0 unless the
   * timeline loops — the moments worth resolving the whole scene at when a
   * check needs to know what is on screen WITH the layer, which `spec`
   * (every path at its own peak) cannot say. At most `PEAK_SETTLE_CAP`,
   * spread evenly over the timeline when there are more.
   */
  settleTimes: (li: number) => number[];
}

/** Most settle instants `PeakVisibility.settleTimes` returns for one layer. */
const PEAK_SETTLE_CAP = 12;

function peakVisibility(authored: SaverSpec, resolved: SaverSpec, until?: number): PeakVisibility | null {
  const tl = authored.timeline;
  if (!tl) return null;
  const tracks = timelineTracks(authored);
  if (tracks.size === 0) return null;
  const base = withoutTimeline(authored);
  const loop = !!tl.loop && (tl.duration ?? 0) > 0;
  const shadowed = (path: string): boolean => {
    for (const p of tracks.keys()) if (path.startsWith(`${p}.`)) return true;
    return false;
  };
  let untilMemo: SaverSpec | undefined;
  const atUntil = (u: number): SaverSpec => (untilMemo ??= resolveTimelineAt(authored, u, true));
  const valuesOf = (path: string): unknown[] | null => {
    const keys = tracks.get(path);
    if (!keys || shadowed(path)) return null;
    const out: unknown[] = [];
    for (const k of keys) {
      if (until === undefined) out.push(k.value);
      else if (k.t >= until) continue;
      // A glide the segment cuts short never reaches its value: it gets as
      // far as the path stands at `until`, no further.
      else if (k.t + Math.max(0, k.dur ?? DEFAULT_KEY_DUR) <= until) out.push(k.value);
      else out.push(readSpecPath(atUntil(until), path));
    }
    if (!loop) out.push(readSpecPath(base, path));
    return out;
  };
  /** The track's largest opacity, when it beats the instant's; else undefined. */
  const peakOf = (path: string, now: number | undefined): number | undefined => {
    const vs = valuesOf(path);
    if (!vs) return undefined;
    const at = now ?? 1;
    let m = at;
    for (const v of vs) if (typeof v === 'number' && Number.isFinite(v) && v > m) m = v;
    return m > at ? Math.min(1, m) : undefined;
  };

  const lifted = new Set<number>();
  const colours = new Map<number, string[]>();
  let layers = resolved.layers;
  let groups = resolved.groups;
  for (const [name, g] of Object.entries(resolved.groups ?? {})) {
    const op = peakOf(`groups.${name}.opacity`, g.opacity);
    if (op === undefined) continue;
    if (groups === resolved.groups) groups = { ...resolved.groups };
    groups![name] = { ...g, opacity: op };
    resolved.layers.forEach((l, li) => { if (l.group === name) lifted.add(li); });
  }
  resolved.layers.forEach((layer, li) => {
    const s = layer.sprite;
    const own = peakOf(`layers.${li}.opacity`, layer.opacity);
    const sprite = s.kind === 'textBlock' ? peakOf(`layers.${li}.sprite.opacity`, s.opacity) : undefined;
    if (own !== undefined || sprite !== undefined) {
      if (layers === resolved.layers) layers = [...resolved.layers];
      layers[li] = {
        ...layer,
        ...(own === undefined ? {} : { opacity: own }),
        ...(sprite === undefined ? {} : { sprite: { ...s, opacity: sprite } }),
      } as LayerSpec;
      lifted.add(li);
    }
    // A keyed colour, on any sprite that has one: text is judged for
    // legibility in each, every other kind for `low-contrast-layer`.
    if ('color' in s || s.kind === 'text' || s.kind === 'textBlock') {
      const vs = valuesOf(`layers.${li}.sprite.color`);
      const own = 'color' in s && typeof s.color === 'string' ? s.color : (s.kind === 'text' || s.kind === 'textBlock' ? '#e6e8ef' : undefined);
      if (vs && own !== undefined) {
        const hexes = [...new Set([own, ...vs.filter((v): v is string => typeof v === 'string')])];
        if (hexes.length > 1) {
          colours.set(li, hexes);
          lifted.add(li);
        }
      }
    }
  });
  if (lifted.size === 0) return null;

  const settleTimes = (li: number): number[] => {
    const layer = resolved.layers[li];
    if (!layer) return [];
    const paths = [`layers.${li}.opacity`, `layers.${li}.sprite.opacity`, `layers.${li}.sprite.color`];
    if (layer.group !== undefined) paths.push(`groups.${layer.group}.opacity`);
    const times = new Set<number>(loop ? [] : [0]);
    for (const path of paths) {
      if (shadowed(path)) continue;
      for (const k of tracks.get(path) ?? []) {
        const end = k.t + Math.max(0, k.dur ?? DEFAULT_KEY_DUR);
        if (Number.isFinite(end) && (until === undefined || end < until)) times.add(end);
      }
    }
    const sorted = [...times].sort((a, b) => a - b);
    if (sorted.length <= PEAK_SETTLE_CAP) return sorted;
    const step = sorted.length / PEAK_SETTLE_CAP;
    return Array.from({ length: PEAK_SETTLE_CAP }, (_, i) => sorted[Math.floor(i * step)]!);
  };
  return { spec: { ...resolved, layers, ...(groups === undefined ? {} : { groups }) }, lifted, colours, settleTimes };
}

/**
 * Non-blocking advisory warnings for a validated sequence envelope.
 * Checks cross-segment luminance jumps at boundaries and per-segment advisories.
 */
export function adviseSequence(
  seq: IdleSequence,
  viewport = { width: 1920, height: 1080 },
): SpecWarning[] {
  const warnings: SpecWarning[] = [];

  for (let i = 0; i < seq.segments.length; i++) {
    const seg = seq.segments[i]!;
    // A timed segment changes as it plays, so its advisories describe ONE
    // stated moment of it — never a moment past its end. The default sample
    // (COHESION_T, 5 s) used to land beyond a 2 s segment and judge its
    // timeline's final frame while the request asked about another (X418).
    const timed = !!seg.scene.timeline && seg.duration !== undefined;
    const tSample = timed ? Math.min(COHESION_T, seg.duration!) : undefined;
    const segWarnings = adviseSpec(seg.scene, viewport, tSample === undefined ? {} : { t: tSample, until: seg.duration });
    const at = tSample === undefined ? '' : ` (judged ${(tSample / 1000).toFixed(1)} s into this ${(seg.duration! / 1000).toFixed(1)} s segment)`;
    for (const w of segWarnings) {
      warnings.push({ path: `segments[${i}].scene.${w.path}`, code: w.code, message: w.message + at, boxes: w.boxes });
    }
  }

  // Informational, once per sequence: a fade costs two live segments for
  // `dur`, which the lowest tiers cannot afford, so they play it as a cut.
  // A `fade` on the last segment only ever runs under `loop: true` (it's the
  // wrap's transition into segment 0) — without loop there is no next
  // segment for it to transition into, so it never executes and should not
  // be counted.
  const fadeBound = seq.loop ? seq.segments.length : seq.segments.length - 1;
  const live = (s: { transition?: { type: string } }): boolean => s.transition?.type === 'fade' || s.transition?.type === 'wipe';
  const fades = seq.segments.slice(0, fadeBound).filter(live).length;
  if (fades > 0) {
    const first = seq.segments.slice(0, fadeBound).findIndex(live);
    const wipes = seq.segments.slice(0, fadeBound).some((s) => s.transition?.type === 'wipe');
    warnings.push({
      path: `segments[${first}].transition`,
      code: 'fade-degrades-on-low-tier',
      message: wipes
        ? `informational: ${fades} fade/wipe transition${fades === 1 ? '' : 's'} declared — viewers on the 'basic' or 'minimal' capability tier render them as cuts (two live segments for dur is over that budget); the show still plays`
        : `informational: ${fades} fade transition${fades === 1 ? '' : 's'} declared — viewers on the 'basic' or 'minimal' capability tier render fade as cut (two live segments for dur is over that budget); the show still plays`,
    });
  }

  for (let i = 0; i < seq.segments.length - 1; i++) {
    const tr = seq.segments[i]!.transition;
    // The ground each side of the cut actually shows: the outgoing segment at
    // its end, the incoming at its start (a timeline may end on a different
    // colour than it began; without one these are the scenes themselves).
    // A declared `fade` is the documented remedy — the jump is ramped over
    // `dur`, not cut — so it is not raised there (low tiers that play the
    // fade as a cut are covered by `fade-degrades-on-low-tier`).
    const lumaA = backgroundLuma(resolveTimelineAt(seq.segments[i]!.scene, seq.segments[i]!.duration ?? 0));
    const lumaB = backgroundLuma(resolveTimelineAt(seq.segments[i + 1]!.scene, 0));
    const delta = Math.abs(lumaA - lumaB);
    if (delta > 0.5 && tr?.type !== 'fade' && tr?.type !== 'wipe') {
      warnings.push({
        path: `segments[${i}]`,
        code: 'boundary-luminance-jump',
        message: `background luminance jumps ${delta.toFixed(2)} at boundary ${i}→${i + 1} — may flash on cut; declare transition: { type: 'fade', dur } on segments[${i}] to ramp it`,
      });
    }

    if (tr?.type === 'morph') {
      const sigA = structuralSignature(seq.segments[i]!.scene);
      const sigB = structuralSignature(seq.segments[i + 1]!.scene);
      if (sigA !== sigB) {
        warnings.push({
          path: `segments[${i}].transition`,
          code: 'morph-structural-mismatch',
          message: `segments ${i}→${i + 1} differ structurally (${describeStructuralDifferences(seq.segments[i]!.scene, seq.segments[i + 1]!.scene)}): morph will fall back to cut`,
        });
      } else if (!seq.segments[i]!.scene.timeline && !seq.segments[i + 1]!.scene.timeline
        && morphNothingMorphable(seq.segments[i]!.scene, seq.segments[i + 1]!.scene, { textCrossfade: tr.text === 'crossfade' || tr.text === 'dip' })) {
        warnings.push({
          path: `segments[${i}].transition`,
          code: 'morph-nothing-morphable',
          message: `segments ${i}→${i + 1} differ only in values morph cannot interpolate (strings such as textBlock.text step on the first frame): the morph will look like a cut — fade text via colour or reveal.progress`,
        });
      }
    }
  }

  return warnings;
}
