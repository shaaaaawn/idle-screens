// Plain Canvas 2D: what each candidate feature costs, and whether this browser
// draws it. Nothing here uses the scene engine. See README.md.
const W = 1920;
const H = 1080;
const TAU = Math.PI * 2;

// mulberry32, so every browser draws the same scene.
function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas() {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  return c.getContext('2d');
}

function blob(r, cx, cy, size) {
  const p = new Path2D();
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU;
    const d = size * (0.7 + r() * 0.3);
    p.lineTo(cx + Math.cos(a) * d, cy + Math.sin(a) * d);
  }
  p.closePath();
  return p;
}

const rand = rng(42);
const backdrop = Array.from({ length: 28 }, () => ({ path: blob(rand, rand() * W, rand() * H, 90 + rand() * 260), hue: rand() * 360 }));
// The 12 layers a feature is applied to. All cross the middle of the frame.
const group = Array.from({ length: 12 }, () => ({ path: blob(rand, W / 2 + (rand() - 0.5) * 500, H / 2 + (rand() - 0.5) * 300, 260 + rand() * 180), hue: rand() * 360 }));
const lines = Array.from({ length: 12 }, () => {
  const p = new Path2D();
  p.moveTo(100, rand() * H);
  p.bezierCurveTo(W * 0.3, rand() * H, W * 0.6, rand() * H, W - 100, rand() * H);
  return p;
});
const WORDS = 'THE CORRIDOR THAT BREATHES';
// A small window shows clipping as a scene would use it, but it also leaves less to
// paint. The two large ones let nearly everything through, so they show the clip itself.
const smallWindow = new Path2D();
smallWindow.rect(660, 240, 600, 600);
const largeWindow = new Path2D();
largeWindow.rect(2, 2, W - 4, H - 4);
const angledWindow = new Path2D();
for (const [x, y] of [[8, 2], [W - 2, 9], [W - 9, H - 2], [2, H - 8]]) angledWindow.lineTo(x, y);
angledWindow.closePath();
const clipped = (shape) => (g, n) => eachLayer(g, n, (draw) => { g.clip(shape); draw(); });

function ground(g) {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#10131c';
  g.fillRect(0, 0, W, H);
  for (const b of backdrop) {
    g.fillStyle = `hsl(${b.hue} 40% 24%)`;
    g.fill(b.path);
  }
}

// `n` moves the group a little each frame, so nothing can be skipped as unchanged.
function eachLayer(g, n, wrap) {
  for (const l of group) {
    g.save();
    g.globalAlpha = 0.6;
    g.fillStyle = `hsl(${l.hue} 70% 60%)`;
    wrap(() => {
      g.translate(Math.sin(n / 20) * 12, 0);
      g.fill(l.path);
    });
    g.restore();
  }
}
const plain = (g, n) => eachLayer(g, n, (draw) => draw());

function strokeAll(g, n, style, before) {
  g.lineWidth = 10;
  g.strokeStyle = style;
  before?.();
  for (const l of lines) g.stroke(l);
  g.setLineDash([]);
}

function text(g, n, draw) {
  g.font = '600 64px system-ui, sans-serif';
  g.textBaseline = 'top';
  g.fillStyle = '#f2ead8';
  for (let i = 0; i < 12; i++) draw(80 + Math.sin(n / 20) * 12, 40 + i * 84);
}

const layer = canvas();
let maskFill = null;
// The shapes on a second canvas, then copied over: what a soft mask needs before any masking.
function secondCanvas(g, n, mask) {
  layer.setTransform(1, 0, 0, 1, 0, 0);
  layer.clearRect(0, 0, W, H);
  plain(layer, n);
  mask?.();
  g.drawImage(layer.canvas, 0, 0);
}
function fadeEdges() {
  if (!maskFill) {
    maskFill = layer.createRadialGradient(W / 2, H / 2, 150, W / 2, H / 2, 420);
    maskFill.addColorStop(0, 'rgba(0,0,0,1)');
    maskFill.addColorStop(1, 'rgba(0,0,0,0)');
  }
  layer.globalCompositeOperation = 'destination-in';
  layer.fillStyle = maskFill;
  layer.fillRect(0, 0, W, H);
  layer.globalCompositeOperation = 'source-over';
}

function shadowed(g, n) {
  eachLayer(g, n, (draw) => {
    g.shadowColor = '#ffcf70';
    g.shadowBlur = 40;
    draw();
  });
}
let shadowPlate = null;
function shadowStored(g, n) {
  if (!shadowPlate) {
    shadowPlate = canvas();
    shadowed(shadowPlate, 0);
  }
  g.drawImage(shadowPlate.canvas, Math.sin(n / 20) * 12, 0);
}

let lineFill = null;
let sweepFill = null;
const CASES = [
  { name: 'background only', draw: () => {} },
  { name: 'shapes', draw: plain },
  { name: 'clip, small window', base: 'shapes', draw: clipped(smallWindow) },
  { name: 'clip, large rectangle', base: 'shapes', draw: clipped(largeWindow) },
  { name: 'clip, large angled shape', base: 'shapes', draw: clipped(angledWindow) },
  { name: 'second canvas, no mask', base: 'shapes', draw: (g, n) => secondCanvas(g, n) },
  { name: 'soft mask', base: 'shapes', draw: (g, n) => secondCanvas(g, n, fadeEdges) },
  { name: 'shadow, every frame', base: 'shapes', draw: shadowed },
  { name: 'shadow, stored image', base: 'shapes', draw: shadowStored },
  ...['multiply', 'soft-light', 'overlay', 'color-dodge'].map((mode) => ({
    name: `blend ${mode}`, base: 'shapes', draw: (g, n) => eachLayer(g, n, (draw) => { g.globalCompositeOperation = mode; draw(); }),
  })),
  { name: 'slant', base: 'shapes', draw: (g, n) => eachLayer(g, n, (draw) => { g.transform(1, 0, 0.3, 1, -160, 0); draw(); }) },
  {
    name: 'sweep gradient', base: 'shapes', draw: (g, n) => {
      if (!sweepFill) {
        sweepFill = g.createConicGradient(0, W / 2, H / 2);
        sweepFill.addColorStop(0, '#ffcf70');
        sweepFill.addColorStop(1, '#203a70');
      }
      eachLayer(g, n, (draw) => { g.fillStyle = sweepFill; draw(); });
    },
  },
  { name: 'lines', draw: (g, n) => strokeAll(g, n, '#ffcf70') },
  {
    name: 'gradient on lines', base: 'lines', draw: (g, n) => {
      if (!lineFill) {
        lineFill = g.createLinearGradient(100, 0, W - 100, 0);
        lineFill.addColorStop(0, '#ffcf70');
        lineFill.addColorStop(1, '#4060ff');
      }
      strokeAll(g, n, lineFill);
    },
  },
  { name: 'dashes', base: 'lines', draw: (g, n) => strokeAll(g, n, '#ffcf70', () => g.setLineDash([60, 40])) },
  { name: 'text', draw: (g, n) => text(g, n, (x, y) => g.fillText(WORDS, x, y)) },
  {
    name: 'letter spacing, built in', base: 'text', draw: (g, n) => {
      g.letterSpacing = '12px';
      text(g, n, (x, y) => g.fillText(WORDS, x, y));
      g.letterSpacing = '0px';
    },
  },
  {
    name: 'letter spacing, letter by letter', base: 'text', draw: (g, n) => text(g, n, (x0, y) => {
      let x = x0;
      for (const ch of WORDS) {
        g.fillText(ch, x, y);
        x += g.measureText(ch).width + 12;
      }
    }),
  },
  {
    name: 'outlined text', base: 'text', draw: (g, n) => text(g, n, (x, y) => {
      g.fillText(WORDS, x, y);
      g.lineWidth = 3;
      g.strokeStyle = '#c0392b';
      g.strokeText(WORDS, x, y);
    }),
  },
];

// Does the browser draw each feature? Exact small pictures, not timings.
function drawnChecks() {
  const c = document.createElement('canvas');
  c.width = 100;
  c.height = 100;
  const g = c.getContext('2d', { willReadFrequently: true });
  const px = (x, y) => [...g.getImageData(x, y, 1, 1).data];
  const fresh = (fill = '#000') => {
    g.reset?.();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = fill;
    g.fillRect(0, 0, 100, 100);
  };
  const near = (a, b) => Math.abs(a - b) <= 3;
  const out = {};
  const check = (name, fn) => {
    try { g.save(); fresh(); out[name] = fn() ? 'yes' : 'NO'; } catch (e) { out[name] = `NO (${e.message})`; } finally { g.restore(); }
  };
  const bright = (x0, y0, w, h) => {
    const d = g.getImageData(x0, y0, w, h).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 128) n++;
    return n;
  };
  // A second small canvas, for features that draw off screen first.
  const small = () => {
    const o = document.createElement('canvas');
    o.width = o.height = 100;
    return o.getContext('2d');
  };
  const clipCheck = (points) => () => {
    g.beginPath();
    for (const [x, y] of points) g.lineTo(x, y);
    g.closePath(); g.clip();
    g.fillStyle = '#fff'; g.fillRect(0, 0, 100, 100);
    return px(50, 50)[0] === 255 && px(6, 6)[0] === 0 && px(94, 94)[0] === 0;
  };
  const box = [[20, 20], [80, 20], [80, 80], [20, 80]];
  check('clip, small window', clipCheck(box));
  check('clip, large rectangle', clipCheck(box));
  check('clip, large angled shape', clipCheck([[50, 10], [90, 50], [50, 90], [10, 50]]));
  const offscreen = (mask) => {
    const o = small();
    o.fillStyle = '#fff'; o.fillRect(0, 0, 100, 100);
    mask?.(o);
    g.drawImage(o.canvas, 0, 0);
  };
  check('second canvas, no mask', () => { offscreen(); return px(50, 50)[0] === 255; });
  check('soft mask', () => {
    offscreen((o) => {
      const f = o.createRadialGradient(50, 50, 0, 50, 50, 40);
      f.addColorStop(0, 'rgba(0,0,0,1)'); f.addColorStop(1, 'rgba(0,0,0,0)');
      o.globalCompositeOperation = 'destination-in';
      o.fillStyle = f; o.fillRect(0, 0, 100, 100);
    });
    return px(50, 50)[0] > 240 && Math.abs(px(70, 50)[0] - 128) < 12 && px(95, 50)[0] === 0;
  });
  const glow = (t) => {
    t.shadowColor = '#fff'; t.shadowBlur = 20;
    t.fillStyle = '#fff'; t.fillRect(40, 40, 20, 20);
  };
  const glows = () => px(35, 50)[0] > 0 && px(35, 50)[0] < 255 && px(2, 2)[0] === 0;
  check('shadow, every frame', () => { glow(g); return glows(); });
  check('shadow, stored image', () => {
    const o = small();
    glow(o);
    g.drawImage(o.canvas, 0, 0);
    return glows();
  });
  // Expected values from the W3C Compositing and Blending formulas, backdrop 100/255, source 200/255.
  const b = 100 / 255;
  const s = 200 / 255;
  const want = {
    multiply: b * s,
    'soft-light': b + (2 * s - 1) * ((b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)) - b),
    overlay: b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s),
    'color-dodge': Math.min(1, b / (1 - s)),
  };
  for (const [mode, v] of Object.entries(want)) {
    check(`blend ${mode}`, () => {
      fresh('rgb(100,100,100)');
      g.globalCompositeOperation = mode;
      g.fillStyle = 'rgb(200,200,200)'; g.fillRect(0, 0, 100, 100);
      return near(px(50, 50)[0], v * 255);
    });
  }
  check('slant', () => {
    g.transform(1, 0, 1, 1, 0, 0);
    g.fillStyle = '#fff'; g.fillRect(0, 0, 20, 60);
    return px(50, 50)[0] > 0 && px(5, 50)[0] === 0;
  });
  check('sweep gradient', () => {
    const f = g.createConicGradient(0, 50, 50);
    f.addColorStop(0, '#000'); f.addColorStop(1, '#fff');
    g.fillStyle = f; g.fillRect(0, 0, 100, 100);
    return px(50, 90)[0] < px(10, 50)[0] && px(10, 50)[0] < px(50, 10)[0];
  });
  check('gradient on lines', () => {
    const f = g.createLinearGradient(0, 0, 100, 0);
    f.addColorStop(0, '#000'); f.addColorStop(1, '#fff');
    g.strokeStyle = f; g.lineWidth = 20; g.beginPath(); g.moveTo(0, 50); g.lineTo(100, 50); g.stroke();
    return near(px(50, 50)[0], 128) && px(90, 50)[0] > 200;
  });
  check('dashes', () => {
    g.strokeStyle = '#fff'; g.lineWidth = 20; g.setLineDash([30, 30]);
    g.beginPath(); g.moveTo(0, 50); g.lineTo(100, 50); g.stroke();
    return px(15, 50)[0] === 255 && px(45, 50)[0] === 0;
  });
  // Two letters pushed apart must leave the middle empty and paint further right.
  const spaced = (draw) => () => {
    g.font = '30px sans-serif'; g.textBaseline = 'middle'; g.fillStyle = '#fff';
    g.fillText('II', 5, 50);
    const before = bright(50, 0, 50, 100);
    g.fillStyle = '#000'; g.fillRect(0, 0, 100, 100); g.fillStyle = '#fff';
    draw();
    return before === 0 && bright(0, 0, 25, 100) > 0 && bright(25, 0, 25, 100) === 0 && bright(50, 0, 50, 100) > 0;
  };
  check('letter spacing, built in', spaced(() => { g.letterSpacing = '50px'; g.fillText('II', 5, 50); }));
  check('letter spacing, letter by letter', spaced(() => {
    let x = 5;
    for (const ch of 'II') { g.fillText(ch, x, 50); x += g.measureText(ch).width + 50; }
  }));
  check('outlined text', () => {
    // The outline of a heavy bar: bright edge, empty inside.
    g.font = '900 120px sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
    g.strokeStyle = '#fff'; g.lineWidth = 3; g.strokeText('I', 50, 50);
    return bright(0, 0, 100, 100) > 50 && px(50, 50)[0] === 0;
  });
  return out;
}

const pick = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
// The mean without the slowest and fastest tenth. Some browsers only time in whole
// milliseconds, which a middle value would keep and an average smooths out.
function typical(sorted) {
  const cut = Math.floor(sorted.length / 10);
  const kept = sorted.slice(cut, sorted.length - cut);
  return kept.reduce((a, b) => a + b, 0) / kept.length;
}
const round = (v) => Math.round(v * 100) / 100;

export async function run(c, { frames, rounds }) {
  const g = c.getContext('2d');
  // Finish each frame by copying one pixel to a second canvas and reading that.
  // Reading the big canvas itself would make some browsers move it off the GPU.
  const probe = document.createElement('canvas');
  probe.width = probe.height = 1;
  const pg = probe.getContext('2d', { willReadFrequently: true });
  const drawn = drawnChecks();
  const usable = CASES.filter((k) => !(drawn[k.name] ?? 'yes').startsWith('NO'));
  const times = new Map(CASES.map((k) => [k.name, []]));
  for (let r = 0; r < rounds; r++) {
    // Turn the order each round, so warming up or slowing down hits every case.
    const order = r % 2 ? [...usable].reverse() : usable;
    for (const k of order) {
      for (let n = 0; n < frames; n++) {
        const t0 = performance.now();
        ground(g);
        k.draw(g, n);
        pg.drawImage(c, 960, 540, 1, 1, 0, 0, 1, 1);
        pg.getImageData(0, 0, 1, 1);
        if (n >= 5) times.get(k.name).push(performance.now() - t0);
      }
      await new Promise((ok) => requestAnimationFrame(ok));
    }
  }
  const stat = {};
  for (const [name, t] of times) {
    t.sort((a, b) => a - b);
    if (t.length) stat[name] = { typical: typical(t), p95: pick(t, 0.95) };
  }
  let gpu = 'unknown';
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    gpu = gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  } catch { /* stays unknown */ }
  return {
    bench: 2,
    browser: navigator.userAgent,
    platform: navigator.platform,
    gpu,
    size: `${W}x${H}`,
    frames,
    rounds,
    cases: CASES.map((k) => {
      const s = stat[k.name];
      return {
        name: k.name,
        ...(k.base ? { base: k.base } : {}),
        typical: s ? round(s.typical) : null,
        p95: s ? round(s.p95) : null,
        ...(k.base ? { added: s ? round(s.typical - stat[k.base].typical) : null, ratio: s ? round(s.typical / stat[k.base].typical) : null } : {}),
        drawn: drawn[k.name] ?? 'not checked',
      };
    }),
  };
}
