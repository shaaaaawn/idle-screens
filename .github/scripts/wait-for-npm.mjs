// Block until npm's `latest` has reached the version in this checkout for every
// public package, so that whoever consumes the release next sees it.
//
// `changeset publish` returns 1–2 minutes before npm lists the version, and
// idle-server's consume bumps to `npm view <name> version`. Dispatched straight
// after the publish, it read the PREVIOUS version every time (3.19.2–3.21.0).
// Ask the same question it asks, not a cache-busted URL that updates sooner.
//
// Usage: node .github/scripts/wait-for-npm.mjs   (from the repo root)
// Exits 1 if npm still lags after WAIT_FOR_NPM_SECONDS (default 480).
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const POLL_MS = 10_000;
// Consume runs on another machine and can read npm 12s after the dispatch. npm's CDN
// took up to 15s to serve a listed version (53 of 53 packages sampled 2026-12-22).
const SETTLE_MS = 30_000;

/** `seen` is `want` or later: a re-run of an older release must not wait for a version npm has moved past. */
export const reached = (seen, want) => /^\d+\.\d+\.\d+$/.test(seen) && seen.localeCompare(want, 'en', { numeric: true }) >= 0;

/**
 * Poll `view(name, timeoutMs)` until npm has reached every package's version,
 * then settle. False once `limitMs` would pass first; a lookup that throws is retried.
 */
export async function waitForNpm(packages, { limitMs, view, wait = sleep, now = Date.now, log = console.log }) {
  const start = now();
  const elapsed = () => now() - start;
  let pending = packages.map(({ name, version }) => ({ name, version, seen: 'not checked' }));
  for (;;) {
    const timeout = Math.max(1000, Math.min(30_000, limitMs - elapsed()));
    await Promise.all(
      pending.map(async (pkg) => {
        try {
          pkg.seen = (await view(pkg.name, timeout)).trim();
        } catch (error) {
          // A new package 404s until it is listed, and the registry can blip: retry both.
          pkg.seen = `npm view failed: ${String(error.stderr || error.message).trim().split('\n')[0]}`;
        }
      }),
    );
    pending = pending.filter((pkg) => !reached(pkg.seen, pkg.version));
    const seconds = Math.round(elapsed() / 1000);
    if (pending.length === 0) {
      log(`npm lists every package at this release's version (waited ${seconds}s)`);
      await wait(SETTLE_MS);
      return true;
    }
    const waitingOn = pending.map((p) => `${p.name}@${p.version} (npm: ${p.seen})`).join(', ');
    if (elapsed() + POLL_MS > limitMs) {
      log(`::error::npm still does not list ${waitingOn} after ${seconds}s`);
      return false;
    }
    log(`${seconds}s: waiting for ${waitingOn}`);
    await wait(POLL_MS);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const packages = readdirSync('packages', { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => JSON.parse(readFileSync(`packages/${entry.name}/package.json`, 'utf8')))
    .filter((pkg) => !pkg.private);
  const run = promisify(execFile);
  const listed = await waitForNpm(packages, {
    limitMs: (Number(process.env.WAIT_FOR_NPM_SECONDS) || 480) * 1000,
    view: async (name, timeout) => (await run('npm', ['view', name, 'version'], { timeout })).stdout,
  });
  if (!listed) process.exit(1);
}
