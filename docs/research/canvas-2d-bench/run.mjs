// Serves this folder, runs the bench in a browser and prints JSON.
//   node docs/research/canvas-2d-bench/run.mjs [chromium|webkit|firefox] [--headed]
//   node docs/research/canvas-2d-bench/run.mjs --app Safari      (a Mac's own browser)
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const appAt = process.argv.indexOf('--app');
const app = appAt > 0 ? process.argv[appAt + 1] : null;
const name = process.argv.slice(2).find((a) => !a.startsWith('-')) ?? 'chromium';
const files = { '/': ['index.html', 'text/html'], '/bench.js': ['bench.js', 'text/javascript'] };
let reported;
const report = new Promise((ok) => { reported = ok; });
const server = createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/result') {
    let body = '';
    for await (const part of req) body += part;
    res.writeHead(204).end();
    reported(JSON.parse(body));
    return;
  }
  const hit = files[req.url.split('?')[0]];
  if (!hit) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': hit[1] }).end(await readFile(new URL(hit[0], import.meta.url)));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${server.address().port}/`;

async function viaApp() {
  execFileSync('open', ['-a', app, `${url}?report`]);
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('No result after 10 minutes. Is the tab in front?')), 600_000); });
  try { return await Promise.race([report, late]); } finally { clearTimeout(timer); }
}

async function viaPlaywright() {
  const { default: playwright } = await import('@playwright/test');
  const browser = await playwright[name].launch({
    headless: !process.argv.includes('--headed'),
    ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    await page.goto(url);
    await page.waitForFunction(() => window.__result, null, { timeout: 600_000 });
    return await page.evaluate(() => window.__result);
  } finally {
    await browser.close();
  }
}

try {
  const result = await (app ? viaApp() : viaPlaywright());
  console.log(JSON.stringify(result, null, 2));
  if (result.error) process.exitCode = 1;
} finally {
  server.close();
  server.closeAllConnections();
}
