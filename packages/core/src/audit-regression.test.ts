import { describe, expect, it } from 'vitest';
import { isSaverFaultRejectionHint } from './fault-attribution';
import { integrateParam, sampleTrack } from './control-track';
import type { ControlTrack, ParamSpace } from './types';

const SPACE: ParamSpace = {
  speed: { type: 'number', default: 1, min: 0, max: 10, ease: 'linear' },
  tint: { type: 'color', default: '#000' },
};

describe('core audit regressions', () => {
  it('does not blame browser-extension promise rejections on the active saver', () => {
    const origin = 'https://idlescreens.com';
    expect(
      isSaverFaultRejectionHint('Error: ext failed\n    at chrome-extension://abcdef/content.js:12:4', origin),
    ).toBe(false);
    expect(
      isSaverFaultRejectionHint('Error: ext failed\n    at moz-extension://1234/bg.js:9:1', origin),
    ).toBe(false);
    // A socket URL in a message is not a script frame: still the saver's fault.
    expect(isSaverFaultRejectionHint("WebSocket connection to 'wss://api.example.test/socket' failed", origin)).toBe(true);
    // Linear on a long URL-free hint (CodeQL js/polynomial-redos).
    expect(isSaverFaultRejectionHint('a'.repeat(200_000), origin)).toBe(true);
  });

  it('ignores a negative dur the same way in the curve and its integral', () => {
    const track: ControlTrack = {
      program: 'test',
      seed: 1,
      deltas: [{ t: 1000, path: 'speed', value: 3, ease: 'linear', dur: -400 }],
    };
    // With dur ignored, the ramp starts at the first key's own time: 1 until t = 1000, then 3.
    expect(sampleTrack(SPACE, track, 999).speed).toBe(1);
    expect(sampleTrack(SPACE, track, 1500).speed).toBe(3);
    expect(integrateParam(SPACE, track, 'speed', 2000)).toBeCloseTo(1000 * 1 + 1000 * 3, 5);
  });

  it('handles 3-char hex colors, negative wrapped t, non-finite t, and negative keyframe t in control-track', () => {
    const track: ControlTrack = {
      program: 'test',
      seed: 1,
      loop: true,
      duration: 1000,
      deltas: [
        { t: -500, path: 'speed', value: 2 },
        { t: 500, path: 'speed', value: 4, ease: 'linear' },
        { t: 1000, path: 'tint', value: '#fff', dur: 1000, ease: 'linear' },
      ],
    };
    const midColor = sampleTrack(SPACE, track, 500);
    expect(midColor.tint).toBe('#808080');

    const negSample = sampleTrack(SPACE, track, -100);
    expect(negSample.speed).toBe(sampleTrack(SPACE, track, 900).speed);

    expect(sampleTrack(SPACE, track, Number.NaN).speed).toBe(1);
    expect(integrateParam(SPACE, track, 'speed', Number.NaN)).toBe(0);
    expect(integrateParam(SPACE, track, 'speed', Number.POSITIVE_INFINITY)).toBe(0);

    // Negative keyframe t must not move integration cursor below 0.
    const nonLoop: ControlTrack = {
      program: 'test',
      seed: 1,
      deltas: [
        { t: -1000, path: 'speed', value: 2 },
        { t: 1000, path: 'speed', value: 2 },
      ],
    };
    expect(integrateParam(SPACE, nonLoop, 'speed', 1000)).toBeCloseTo(2000, 5);
  });
});
