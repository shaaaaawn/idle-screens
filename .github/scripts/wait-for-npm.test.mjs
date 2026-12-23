import { describe, expect, it } from 'vitest';
import { reached, waitForNpm } from './wait-for-npm.mjs';

/** Runs the wait against `npm(name, seconds)`, on a clock that only the waits and lookups move. */
async function run(npm, { packages = [{ name: 'a', version: '3.22.0' }], limit = 480, lookup = 0 } = {}) {
  let ms = 0;
  const logs = [];
  const timeouts = [];
  const listed = await waitForNpm(packages, {
    limitMs: limit * 1000,
    now: () => ms,
    wait: async (t) => { ms += t; },
    log: (line) => logs.push(line),
    view: async (name, timeout) => {
      timeouts.push(timeout);
      ms += Math.min(lookup * 1000, timeout);
      return npm(name, ms / 1000);
    },
  });
  return { listed, seconds: ms / 1000, logs, timeouts };
}

describe('waitForNpm', () => {
  it('waits for every package, then for the CDN to settle', async () => {
    const packages = [{ name: 'a', version: '3.22.0' }, { name: 'b', version: '0.4.9' }];
    const r = await run((name, s) => (name === 'b' ? '0.4.9\n' : s < 95 ? '3.21.0\n' : '3.22.0\n'), { packages });
    expect(r).toMatchObject({ listed: true, seconds: 100 + 30 });
    expect(r.logs[0]).toBe('0s: waiting for a@3.22.0 (npm: 3.21.0)');
    expect(r.logs.at(-1)).toMatch(/waited 100s/);
  });

  it('retries a lookup that fails, such as a new package not listed yet', async () => {
    const r = await run((_, s) => { if (s < 20) throw Object.assign(new Error('x'), { stderr: 'npm error code E404\nmore' }); return '3.22.0'; });
    expect(r).toMatchObject({ listed: true, seconds: 20 + 30 });
    expect(r.logs[0]).toContain('npm view failed: npm error code E404)');
  });

  it('gives up inside the limit, naming what is missing', async () => {
    const r = await run(() => '3.21.0', { limit: 60 });
    expect(r).toMatchObject({ listed: false, seconds: 60 });
    expect(r.logs.at(-1)).toBe('::error::npm still does not list a@3.22.0 (npm: 3.21.0) after 60s');
  });

  it('does not let a hanging lookup run past the limit', async () => {
    const r = await run(() => { throw new Error('timed out'); }, { limit: 60, lookup: 30 });
    expect(r.listed).toBe(false);
    expect(r.timeouts).toEqual([30_000, 20_000]);
    expect(r.seconds).toBe(60);
  });

  it('accepts a newer version, and nothing that is not a version', () => {
    for (const seen of ['3.22.0', '3.22.1', '3.100.0', '4.0.0']) expect(reached(seen, '3.22.0')).toBe(true);
    for (const seen of ['3.21.9', '3.9.0', '', 'not checked', 'npm view failed: x']) expect(reached(seen, '3.22.0')).toBe(false);
  });
});
