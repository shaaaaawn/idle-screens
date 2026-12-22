// Block until npm's `latest` is the version in this checkout for every public
// package, so that whoever consumes the release next sees it.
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
import { promisify } from 'node:util';

const run = promisify(execFile);
const LIMIT_S = Number(process.env.WAIT_FOR_NPM_SECONDS ?? 480);
const POLL_MS = 10_000;
// Consume runs on another machine and can read npm 12s after the dispatch. npm's CDN
// took up to 15s to serve a listed version (53 of 53 packages sampled 2026-12-22).
const SETTLE_MS = 30_000;

let pending = readdirSync('packages', { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => JSON.parse(readFileSync(`packages/${entry.name}/package.json`, 'utf8')))
  .filter((pkg) => !pkg.private)
  .map(({ name, version }) => ({ name, version, seen: 'not checked' }));

const start = Date.now();
const elapsed = () => Math.round((Date.now() - start) / 1000);

for (;;) {
  await Promise.all(
    pending.map(async (pkg) => {
      try {
        const { stdout } = await run('npm', ['view', pkg.name, 'version'], { timeout: 30_000 });
        pkg.seen = stdout.trim();
      } catch (error) {
        // A new package 404s until it is listed, and the registry can blip: retry both.
        pkg.seen = `npm view failed: ${String(error.stderr || error.message).trim().split('\n')[0]}`;
      }
    }),
  );
  pending = pending.filter((pkg) => pkg.seen !== pkg.version);
  if (pending.length === 0) {
    console.log(`npm lists every package at this release's version (waited ${elapsed()}s)`);
    await sleep(SETTLE_MS);
    break;
  }
  const waitingOn = pending.map((p) => `${p.name}@${p.version} (npm: ${p.seen})`).join(', ');
  if (elapsed() + POLL_MS / 1000 > LIMIT_S) {
    console.log(`::error::npm still does not list ${waitingOn} after ${elapsed()}s`);
    process.exit(1);
  }
  console.log(`${elapsed()}s: waiting for ${waitingOn}`);
  await sleep(POLL_MS);
}
