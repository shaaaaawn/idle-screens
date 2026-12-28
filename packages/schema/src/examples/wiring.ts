import type { SaverSpec } from '../types';

const hosts = ['www', 'api', 'docs', 'files', 'mail'];
const services = ['cdn', 'box', 'store'];
/** Which service answers each host. */
const answers = [0, 1, 0, 2, 2];

/**
 * Wiring — a map of what goes where, in three layers. `links` in `pairs` mode
 * draws exactly the wires named, from the hosts' layer across to the services',
 * and `flow` sends traffic along them. Every mark carries `info` with `tags`, so
 * a host can trace one route with `instance.focus('www')` or everything a
 * service answers with `instance.focus('cdn')`.
 */
export const WIRING_SPEC: SaverSpec = {
  schemaVersion: 1,
  id: 'wiring',
  label: 'Wiring',
  seed: 4,
  motionIntensity: 'calm',
  background: { type: 'solid', color: '#0b0d12' },
  layers: [
    {
      key: 'hosts',
      count: hosts.length,
      sprite: { kind: 'circle', radius: [0.016, 0.016], color: '#6ed6c4', colors: ['#6ed6c4', '#f29ac0', '#8fb8ff', '#c3e27a', '#e8b04b'] },
      motion: { type: 'static' },
      layout: { type: 'list', gap: 0.15 },
      position: { x: 0.2, y: 0.2 },
      info: hosts.map((h, i) => ({ title: `${h}.example.com`, tags: [h, services[answers[i]!]!] })),
      links: {
        mode: 'pairs',
        to: 'services',
        pairs: answers.map((to, from): [number, number] => [from, to]),
        curve: 'x',
        width: 0.003,
        alpha: 0.45,
        flow: { speed: 0.09, spacing: 0.07, length: 0.016, width: 0.006 },
      },
    },
    {
      key: 'services',
      count: services.length,
      sprite: { kind: 'ring', radius: [0.036, 0.036], color: '#e6e8ef', width: 0.006 },
      motion: { type: 'static' },
      layout: { type: 'list', gap: 0.27 },
      position: { x: 0.8, y: 0.23 },
      info: services.map((s) => ({ title: s, tags: [s, ...hosts.filter((_, i) => services[answers[i]!] === s)] })),
    },
    {
      key: 'names',
      count: hosts.length,
      sprite: { kind: 'text', strings: hosts, color: '#c9d1de', font: '34px monospace', align: 'right', role: 'read' },
      motion: { type: 'static' },
      layout: { type: 'list', gap: 0.15 },
      position: { x: 0.15, y: 0.2 },
      info: hosts.map((h, i) => ({ title: `${h}.example.com`, tags: [h, services[answers[i]!]!] })),
    },
  ],
};
