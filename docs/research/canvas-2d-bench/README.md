# Canvas 2D feature bench

What do the canvas features we might add to the scene format cost, and does each browser draw them? This is a measurement only. It uses plain Canvas 2D, not the scene engine, and none of these features exist in the format yet.

## Run it

In a browser, the numbers that matter most: from this folder, run `npx http-server .`, open the address it prints, and leave the tab in front until it says "Done." It takes about a minute. The full result is in `window.__result`; copy it from the console with `copy(JSON.stringify(window.__result, null, 2))`.

From the command line, from the repository root after `pnpm install` and `pnpm exec playwright install chromium webkit`:

```sh
node docs/research/canvas-2d-bench/run.mjs chromium --headed
node docs/research/canvas-2d-bench/run.mjs webkit --headed
```

What today's format accepts, in an empty folder with `format-check.mjs` copied in:

```sh
npm i --no-save @idle-screens/schema@3.25.1
node format-check.mjs
```

## Reading the result

- Every case draws the same background and 12 large shapes, lines or lines of text at 1920x1080. `ratio` compares a case with the same picture without the feature. A ratio near 1 means the feature is almost free.
- Times include waiting for the frame to finish. They compare cases on one machine. They are not frame rates, and real scenes are heavier.
- Check `gpu` first. If it says SwiftShader, llvmpipe or "Basic Render", the graphics card was not used, and the result says nothing about real screens. Safari may hide the name.
- `drawn` is a separate check on small pictures: `yes` means the browser drew the feature correctly.
- Playwright's WebKit is not Safari. Report real Safari separately.

## Claims to confirm or dispute

1. Clipping to a rectangle costs little next to the same shapes without it.
2. A soft mask costs clearly more than a hard clip.
3. A shadow drawn every frame is the most expensive case, and drawing it once and reusing the image is much cheaper.
4. `soft-light` costs more than `multiply`.
5. Dashes, slant and built-in letter spacing cost little.
6. Current Chrome and Safari draw every feature here correctly.
7. The published format (3.25.1) accepts an unknown group `clip` with only a warning, and refuses `soft-light`, `overlay` and `color-dodge`.

## First run, 31 December 2026

Headless Chromium 159 in a cloud container with **no graphics card** (SwiftShader), two runs, typical ms. Use this to see that the bench works and repeats, not as a result.

| Case | Run 1 | Run 2 | Ratio, both runs |
| --- | --- | --- | --- |
| shapes (base) | 5.1 | 4.9 | |
| clip | 4.1 | 3.8 | 0.80, 0.78 |
| soft mask | 22.2 | 21.0 | 4.35, 4.29 |
| shadow, every frame | 49.3 | 48.6 | 9.67, 9.92 |
| shadow, stored image | 11.2 | 10.8 | 2.20, 2.20 |
| blend multiply | 9.2 | 8.9 | 1.80, 1.82 |
| blend soft-light | 16.6 | 16.7 | 3.25, 3.41 |
| blend overlay | 9.7 | 9.9 | 1.90, 2.02 |
| blend color-dodge | 11.5 | 11.8 | 2.25, 2.41 |
| slant | 5.1 | 5.1 | 1.00, 1.04 |
| sweep gradient | 14.6 | 14.8 | 2.86, 3.02 |
| lines (base) | 3.8 | 4.0 | |
| gradient on lines | 6.0 | 6.2 | 1.58, 1.55 |
| dashes | 4.1 | 4.0 | 1.08, 1.00 |
| text (base) | 3.1 | 3.1 | |
| letter spacing, built in | 3.2 | 3.2 | 1.03, 1.03 |
| letter spacing, letter by letter | 3.6 | 3.8 | 1.16, 1.23 |
| outlined text | 3.3 | 3.6 | 1.06, 1.16 |

Every drawing check said `yes`, and all six format checks passed. WebKit, Firefox, a real graphics card and Apple TV have not been run. The clip here is cheaper than no clip because it leaves less to paint.
