import { createRng } from '@idle-screens/core';
import { polygonInkArea } from './shapes';
import { buildEntities, entityScales, linkEdges, linkMaxDistPx, positionAt } from './simulate';
import type { FinishSpec, SaverSpec } from './types';

export interface LayerSnapshot {
  key: string | undefined;
  count: number;
  centroid: { x: number; y: number };
  coverage: number;
  meanAlpha: number;
  linksDrawn: number | null;
  linksExpected: number | null;
  connectedComponents: number | null;
  isolatedNodes: number | null;
}

export interface SceneSnapshot {
  t: number;
  viewport: { w: number; h: number };
  layers: LayerSnapshot[];
  warnings: string[];
}

export interface SceneDescription {
  /** `finish` is present only when the spec declares one — a print screen the luminance numbers do not include. */
  spec: { id: string; label: string; units: string; finish?: FinishSpec };
  snapshots: SceneSnapshot[];
}

/**
 * Deterministic scene analysis at one or more time values. Reuses `buildEntities`
 * and `linkPairs` — no render needed. Returns structured data a non-vision model
 * can use to understand what a spec looks like when rendered.
 */
export function describeScene(
  spec: SaverSpec,
  options: {
    viewport?: { width: number; height: number };
    seed?: number;
    times?: number[];
  } = {},
): SceneDescription {
  const { width: w, height: h } = options.viewport ?? { width: 1920, height: 1080 };
  const seed = options.seed ?? spec.seed ?? 42;
  const times = options.times ?? [0, 5000, 15000];
  const { scale, countScale } = entityScales(spec, w, h);

  const rng = createRng(seed);
  const builtLayers = spec.layers.map((layer) => ({
    layer,
    entities: buildEntities(layer, rng, w, h, scale, countScale),
  }));

  const snapshots: SceneSnapshot[] = times.map((t) => {
    const layerSnapshots: LayerSnapshot[] = builtLayers.map(({ layer, entities }) => {
      const positions = entities.map((e) => positionAt(e, t, w, h));
      const cx = positions.length > 0 ? positions.reduce((s, p) => s + p.x, 0) / positions.length : 0;
      const cy = positions.length > 0 ? positions.reduce((s, p) => s + p.y, 0) / positions.length : 0;

      // Coverage: fraction of viewport area covered by entity bounding circles
      let pixArea = 0;
      for (const e of entities) {
        const r = e.size / 2;
        pixArea += layer.sprite.kind === 'circle'
          ? Math.PI * r * r
          : layer.sprite.kind === 'polygon'
            ? polygonInkArea(layer.sprite, r)
            : e.size * e.size;
      }
      const coverage = pixArea / (w * h);
      const meanAlpha = entities.length > 0
        ? entities.reduce((s, e) => s + e.alpha, 0) / entities.length
        : 0;

      // Link analysis
      let linksDrawn: number | null = null;
      let linksExpected: number | null = null;
      let connectedComponents: number | null = null;
      let isolatedNodes: number | null = null;
      if (layer.links) {
        const n = entities.length;
        const to = layer.links.mode === 'pairs' ? layer.links.to : undefined;
        const toLayer = to === undefined ? undefined : builtLayers.find((b) => b.layer.key === to);
        const targets = toLayer?.entities.map((e) => positionAt(e, t, w, h));
        const pairs = linkEdges(layer.links, positions, linkMaxDistPx(layer.links, scale), layer.wrap !== false, w, h, targets)
          .map(({ i, j }) => [i, j] as const);
        linksDrawn = pairs.length;
        // A chain wires every entity to the next whatever the distance, so its
        // expectation is the chain itself, not k-nearest. Pairs expect what they list.
        linksExpected = layer.links.mode === 'pairs'
          ? layer.links.pairs?.length ?? 0
          : layer.links.mode === 'chain'
          ? Math.max(0, n - 1) + (layer.links.closed && n > 2 ? 1 : 0)
          : Math.min(n * (layer.links.k ?? 1), n * (n - 1) / 2);
        // Connected components via union-find
        const parent = Array.from({ length: entities.length }, (_, i) => i);
        const find = (x: number): number => {
          while (parent[x] !== x) { parent[x] = parent[parent[x]!]!; x = parent[x]!; }
          return x;
        };
        // Wires into another layer say nothing about how this layer hangs together.
        const own = to === undefined ? pairs : [];
        for (const [a, b] of own) {
          const ra = find(a); const rb = find(b);
          if (ra !== rb) parent[ra] = rb;
        }
        const roots = new Set(entities.map((_, i) => find(i)));
        connectedComponents = roots.size;
        // Isolated = nodes with zero edges
        const degree = new Uint16Array(entities.length);
        for (const [a, b] of own) { degree[a]!++; degree[b]!++; }
        if (to !== undefined) for (const [a] of pairs) degree[a]!++;
        isolatedNodes = degree.filter((d) => d === 0).length;
      }

      return {
        key: layer.key,
        count: entities.length,
        centroid: { x: +(cx / w).toFixed(3), y: +(cy / h).toFixed(3) },
        coverage: +coverage.toFixed(4),
        meanAlpha: +meanAlpha.toFixed(3),
        linksDrawn,
        linksExpected,
        connectedComponents,
        isolatedNodes,
      };
    });

    // Warnings derived from the numbers
    const warnings: string[] = [];
    for (const ls of layerSnapshots) {
      const label = ls.key ?? `layer`;
      if (ls.coverage * ls.meanAlpha < 0.0005) {
        warnings.push(`${label}: effectively invisible (coverage×alpha=${(ls.coverage * ls.meanAlpha).toFixed(5)})`);
      }
      if (ls.linksDrawn !== null && ls.linksExpected !== null && ls.linksExpected > 0) {
        const ratio = ls.linksDrawn / ls.linksExpected;
        if (ratio < 0.1) {
          warnings.push(`${label}: link starvation — ${ls.linksDrawn}/${ls.linksExpected} edges formed`);
        }
      }
      if (ls.isolatedNodes !== null && ls.count > 0 && ls.isolatedNodes / ls.count > 0.5) {
        warnings.push(`${label}: ${ls.isolatedNodes}/${ls.count} nodes isolated — graph is disconnected`);
      }
    }

    return { t, viewport: { w, h }, layers: layerSnapshots, warnings };
  });

  return {
    spec: { id: spec.id, label: spec.label, units: spec.units ?? 'viewport', ...(spec.finish ? { finish: spec.finish } : {}) },
    snapshots,
  };
}
