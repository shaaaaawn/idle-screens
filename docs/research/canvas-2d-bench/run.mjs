// Serves this folder, runs the bench in a browser and prints JSON.
//   node docs/research/canvas-2d-bench/run.mjs [chromium|webkit|firefox] [--headed]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import playwright from '@playwright/test';

const name = process.argv.slice(2).find((a) => !a.startsWith('-')) ?? 'chromium';
const files = { '/': ['index.html', 'text/html'], '/bench.js': ['bench.js', 'text/javascript'] };
const server = createServer(async (req, res) => {
  const hit = files[req.url.split('?')[0]];
  if (!hit) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': hit[1] }).end(await readFile(new URL(hit[0], import.meta.url)));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const browser = await playwright[name].launch({
  headless: !process.argv.includes('--headed'),
  ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}),
});
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.__result, null, { timeout: 600_000 });
  const result = await page.evaluate(() => window.__result);
  console.log(JSON.stringify(result, null, 2));
  if (result.error) process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
