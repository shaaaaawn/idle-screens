# Canvas 2D feature bench

What do the canvas features we might add to the scene format cost, and does each browser draw them? This is a measurement only. It uses plain Canvas 2D, not the scene engine, and none of these features exist in the format yet.

## Run it

In a browser, the numbers that matter most: from this folder, run `npx http-server .`, open the address it prints, and leave the tab in front until it says "Done." It takes about a minute. The full result is in `window.__result`; copy it from the console with `copy(JSON.stringify(window.__result, null, 2))`.

From the command line, from the repository root after `pnpm install` and `pnpm exec playwright install chromium webkit`:

```sh
node docs/research/canvas-2d-bench/run.mjs chromium --headed
node docs/research/canvas-2d-bench/run.mjs webkit --headed
```

On a Mac, in the real browsers (it opens a tab, waits, and prints the result):

```sh
node docs/research/canvas-2d-bench/run.mjs --app Safari
node docs/research/canvas-2d-bench/run.mjs --app "Google Chrome"
```

What today's format accepts, in an empty folder with `format-check.mjs` copied in:

```sh
npm i --no-save @idle-screens/schema@3.25.1
node format-check.mjs
```

## Reading the result

- Every case draws the same background and 12 large shapes, lines or lines of text at 1920x1080. `added` is the extra time over the same picture without the feature, and `ratio` divides the two. Every frame also paints the background, which pulls ratios towards 1, so read `added` first.
- Times include waiting for the frame to finish. They compare cases on one machine. They are not frame rates, and real scenes are heavier.
- Check `gpu` first. If it says SwiftShader, llvmpipe or "Basic Render", the graphics card was not used, and the result says nothing about real screens. WebKit always says "Apple GPU", even on a Linux machine without one, so check `platform` too: it must be `MacIntel` for a Mac.
- Some browsers time in whole milliseconds. Don't read anything into differences under 0.5 ms there.
- "clip, small window" is what a scene would do, but it also leaves less to paint. The two large clips let nearly everything through, so they show the cost of the clip itself.
- "second canvas, no mask" is the part of a soft mask's cost that comes from drawing off screen first.
- "shadow, stored image" moves one stored picture, so it is close to the live version but not identical.
- `drawn` is a separate check on small pictures: `yes` means the browser drew the feature correctly.
- Playwright's WebKit is not Safari. Report real Safari separately, and use visible windows rather than headless.

## Claims to confirm or dispute

1. Clipping to a rectangle costs little, even when it hides almost nothing. An angled shape may cost more.
2. A soft mask costs clearly more than a hard clip.
3. A shadow drawn every frame is the most expensive case, and drawing it once and reusing the image is much cheaper.
4. `soft-light` costs more than `multiply`.
5. Dashes, slant and built-in letter spacing cost little.
6. Current Chrome and Safari draw every feature here correctly.
7. The published format (3.25.1) accepts an unknown group `clip` with only a warning, and refuses `soft-light`, `overlay` and `color-dodge`.

## Results so far

On a MacBook Pro (M1 Max, macOS 27.2.1, on power, in normal use), 31 December 2026, version 2 of this bench, two runs in each browser. Chrome 159 ran in a blank profile. The numbers are the extra ms per frame over the same picture without the feature.

| Case | Safari 27.2 | Chrome 159 | Chrome 159, graphics card off |
| --- | --- | --- | --- |
| clip, small window | 0.04, -0.09 | 0.00, -0.08 | -0.41, -0.41 |
| clip, large rectangle | 0.04, -0.06 | 0.03, -0.02 | -0.01, -0.03 |
| clip, large angled shape | 0.17, 0.06 | 0.07, 0.04 | 3.24, 3.14 |
| second canvas, no mask | 0.04, -0.05 | 0.09, 0.05 | 1.13, 1.15 |
| soft mask | 0.67, 0.54 | 0.19, 0.19 | 11.52, 11.43 |
| shadow, every frame | 5.24, 5.21 | 5.40, 5.57 | 31.00, 30.98 |
| shadow, stored image | -0.21, -0.18 | -0.06, -0.11 | 5.43, 5.38 |
| blend multiply | 0.63, 0.55 | 0.01, -0.02 | 4.94, 5.07 |
| blend soft-light | 0.62, 0.55 | 0.19, 0.16 | 17.24, 17.41 |
| blend overlay | 0.65, 0.68 | 0.11, 0.04 | 6.29, 6.23 |
| blend color-dodge | 0.54, 0.70 | 0.15, 0.07 | 12.84, 12.84 |
| slant | -0.11, -0.04 | 0.03, 0.00 | 0.02, 0.16 |
| sweep gradient | 0.13, 0.21 | 0.35, 0.32 | 18.66, 18.58 |
| gradient on lines | 0.27, 0.39 | 0.03, 0.03 | 1.84, 1.76 |
| dashes | 0.00, 0.05 | 0.05, 0.11 | 0.15, 0.14 |
| letter spacing, built in | 0.25, 0.04 | -0.05, -0.05 | 0.00, -0.02 |
| letter spacing, letter by letter | 0.09, 0.04 | 0.64, 0.56 | 0.29, 0.39 |
| outlined text | 0.85, 0.77 | 0.09, 0.03 | 0.20, 0.37 |

Every drawing check said `yes` in all six runs. Safari times in whole milliseconds, so differences under 0.5 ms mean little there. In the first Safari run another app was in front.

Where the claims stand, on this one fast Mac:

1. **Supported.** An angled clip is also cheap with a graphics card, but not without one.
2. **Supported, but the gap is small:** about 0.5 ms in Safari and 0.15 ms in Chrome. Without a graphics card it is large.
3. **Supported.** The live shadow is the only expensive case, and the stored image adds nothing measurable.
4. **Not supported in Safari,** where the two cost the same. In Chrome the gap is under 0.2 ms. It is large only without a graphics card.
5. **Supported.**
6. **Supported** for Safari 27.2 and Chrome 159.
7. **Confirmed** by Scout with version 3.25.1.

Still open: a slower graphics card, a television and Apple TV. Scout [reviewed the first version](https://github.com/shaaaaawn/idle-screens/pull/538#issuecomment-8266460919) on a machine with no graphics card. Version 2 (`"bench": 2`) fixes the main points: the clip case only measured a small window, several drawing checks were weak, and ratios hid the fixed cost. Steve [repeated the Mac runs](https://github.com/shaaaaawn/idle-screens/pull/538#issuecomment-8288511414) separately on 1 January 2027, on the same MacBook Pro, and reached the same verdict on every claim.

### Without a graphics card, in a cloud container

Two runs of this version in headless Chromium 159, in a cloud container with no graphics card. They show that the bench works and repeats, nothing more.

| Case | Run 1, ms | Run 2, ms | Ratio, both runs |
| --- | --- | --- | --- |
| background only (base) | 2.6 | 2.6 | |
| shapes (base) | 5.0 | 5.1 | |
| clip, small window | 4.0 | 3.9 | 0.81, 0.77 |
| clip, large rectangle | 5.1 | 5.0 | 1.03, 0.99 |
| clip, large angled shape | 9.5 | 9.3 | 1.93, 1.84 |
| second canvas, no mask | 6.5 | 6.4 | 1.32, 1.25 |
| soft mask | 21.9 | 20.9 | 4.42, 4.11 |
| shadow, every frame | 49.0 | 47.9 | 9.88, 9.45 |
| shadow, stored image | 11.7 | 10.5 | 2.35, 2.07 |
| blend multiply | 8.9 | 9.0 | 1.80, 1.77 |
| blend soft-light | 16.5 | 16.7 | 3.33, 3.29 |
| blend overlay | 9.7 | 9.6 | 1.96, 1.90 |
| blend color-dodge | 11.5 | 11.5 | 2.32, 2.28 |
| slant | 5.0 | 5.1 | 1.00, 1.01 |
| sweep gradient | 14.6 | 14.4 | 2.94, 2.85 |
| lines (base) | 4.0 | 3.9 | |
| gradient on lines | 6.2 | 6.2 | 1.58, 1.60 |
| dashes | 4.0 | 4.0 | 1.03, 1.04 |
| text (base) | 3.1 | 3.2 | |
| letter spacing, built in | 3.1 | 3.2 | 0.99, 1.01 |
| letter spacing, letter by letter | 3.8 | 3.8 | 1.20, 1.21 |
| outlined text | 3.5 | 3.4 | 1.12, 1.09 |

Every drawing check said `yes`, and all six format checks passed.
