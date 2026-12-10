// Face greeting engine, shared by this repo's page and the calendar display.
// Everything runs in the browser: video never leaves the device and nothing is recorded.
//
//   import { startGreeter } from 'https://domn8u.github.io/office-greeter/greeter-core.js';
//   startGreeter({ onGreet: (names) => ..., onStatus: (msg) => ... });
//
// Press D on the keyboard to show or hide the camera panel. In the panel you can:
//  - drag a box over the camera picture (for example around a doorway) to "zoom": the greeter then
//    also looks inside that box at full camera resolution, which finds faces much farther away;
//  - teach it a face: type a staff name, have that person stand where they'll be greeted, and press
//    "Teach this face". Signatures from the real camera match far better than studio portraits.
//
// Recognizers (engine=...):
//   sface    (default) YuNet face finder + SFace recognizer from the OpenCV model zoo, run with
//            onnxruntime-web. In tests with all /staff portraits made small, blurry, dim and
//            webcam-like, it never gave a staff member the wrong name and named far more of them.
//   faceapi  the original face-api.js models. Kept as a fallback (also used automatically if the
//            SFace models can't start on a device).
// Each recognizer keeps its own saved signatures, so faces taught to one aren't used by the other.
//
// URL options read from the host page's address (e.g. ?debug=1&threshold=0.5):
//   debug=1        start with the camera panel showing
//   engine=sface   which recognizer to use (sface or faceapi)
//   gpu=0          SFace only: don't try the graphics chip, run on the processor
//   threshold=     max face distance to count as a match (lower = stricter).
//                  Default 0.6 for sface (= similarity 0.4), 0.55 for faceapi.
//   margin=        the best match must beat the next-closest person by at least this much.
//                  Default 0.12 for sface (0.15 for faces at least 70 px wide), 0.04 for faceapi.
//                  Stricter still (0.5 and a 0.2 lead for sface) for a face that has been in view
//                  for 2-3 seconds without being recognized, or in a dark room.
//   cooldown=600   seconds before the same person is greeted again
//   camera=<text>  pick a camera whose label contains this text
//   res=1080       camera resolution to ask for (1080, 720 or 480). Higher sees farther.
//   size=          face-finder size for the whole picture. Default 640 for sface, 416 for faceapi.
//                  Drops automatically on slow devices.
//   zoom=x,y,w,h   zoom box as fractions of the picture (e.g. 0.4,0.2,0.25,0.3); zoom=off clears it.
//                  Usually easier to drag it in the camera panel. Remembered on this device.
//   learn=0        turn off automatic learning from this camera (see below)
//
// Learning: when someone is recognized with high confidence, a compact face signature from this
// camera is saved for them on this device (up to 5 each). Taught faces are kept separately (up to 5
// each) and are never pushed out by automatic learning. Signatures are only numbers, never images,
// and are dropped automatically when someone leaves /staff.

const asset = (p) => new URL(p, import.meta.url).href;   // files live next to this module
const ZOOM_KEY = 'greeter-zoom';
const MAX_LEARNED = 5, MAX_TAUGHT = 5;
const RES = { 1080: [1920, 1080], 720: [1280, 720], 480: [640, 480] };

// Settings that depend on the recognizer (distances mean different things for each).
const ENGINE_DEFAULTS = {
  // SFace distance = 1 - cosine similarity. Chosen from synthetic tests on all 108 portraits.
  // Wrong names come from look-alikes winning by a hair, so the best match must also beat the
  // next-closest person clearly (by more for big, sharp faces, where that's easy for the real person).
  // Someone who stays in view without being recognized gets many chances to be mistaken for a
  // look-alike (about 1 in 11 in dim light in tests), so after 15 tries (2-3 seconds), and in a dark
  // room, the match must be much closer ("strict"). Staff are normally greeted on the 3rd frame.
  sface: { threshold: 0.6, margin: 0.12, marginBig: 0.15, bigFacePx: 70, steadySlack: 0,
    strictThreshold: 0.5, strictMargin: 0.2, lingerTries: 15, dimLight: 40, tooDarkLight: 20,
    learnMax: 0.45, learnMargin: 0.2, sameLook: 0.08, minFacePx: 30, detectorSize: 640,
    // Portraits of the same person measured 0.02-0.27 apart; the closest two different people, 0.54.
    samePerson: 0.4 },
  // face-api's distances are on another scale; its strict values are a rough equivalent.
  faceapi: { threshold: 0.55, margin: 0.04, marginBig: 0.04, bigFacePx: 70, steadySlack: 0.07,
    strictThreshold: 0.48, strictMargin: 0.08, lingerTries: 15, dimLight: 0, tooDarkLight: 0,
    learnMax: 0.45, learnMargin: 0.1, sameLook: 0.15, minFacePx: 48, detectorSize: 416, samePerson: 0.3 },
};

export function readOptions(params = new URLSearchParams(location.search)) {
  const engine = params.get('engine') === 'faceapi' ? 'faceapi' : 'sface';
  const D = ENGINE_DEFAULTS[engine];
  const num = (key, fallback) => (params.has(key) && !isNaN(parseFloat(params.get(key))) ? parseFloat(params.get(key)) : fallback);
  return {
    engine,
    debug: params.get('debug') === '1',
    gpu: params.get('gpu') !== '0',
    threshold: num('threshold', D.threshold),
    margin: num('margin', D.margin),
    marginBig: Math.max(num('margin', D.margin), D.marginBig),   // lead needed for faces at least bigFacePx wide
    bigFacePx: D.bigFacePx,
    strictThreshold: Math.min(num('threshold', D.threshold), D.strictThreshold),   // for the "strict" cases:
    strictMargin: Math.max(num('margin', D.margin), D.strictMargin),             // lingering or dim faces
    lingerTries: D.lingerTries,   // this many tries on a face without recognizing it -> strict
    dimLight: D.dimLight,         // face brightness (0-255, before any brightening) below this -> strict
    tooDarkLight: D.tooDarkLight, // ...and below this, don't name at all
    cooldownMs: num('cooldown', 600) * 1000,
    camera: params.get('camera'),
    res: RES[params.get('res')] ? params.get('res') : '1080',
    detectorSize: Math.round(num('size', D.detectorSize)),
    autoSize: !params.has('size'),
    zoom: params.get('zoom'),
    learn: params.get('learn') !== '0',
    learnMax: D.learnMax,         // only learn automatically from well-lit matches at least this close...
    learnMargin: D.learnMargin,   // ...and this far ahead of the next-closest person
    sameLook: D.sameLook,         // a new signature this close to a saved one adds nothing
    samePerson: D.samePerson,     // a gallery photo this close to someone's /staff portrait is that person
    steadySlack: D.steadySlack,   // a face that names the same person frame after frame may be this much farther
    trackFrames: 6,               // frames of one face averaged together before matching
    frameGapMs: 100,
    minFacePx: D.minFacePx,       // don't name faces narrower than this many camera pixels (too blurry to tell apart)
  };
}

const round32 = (n) => Math.max(224, Math.min(608, Math.round(n / 32) * 32));
const plainMean = (list) => {
  const m = new Float32Array(list[0].length);
  for (const v of list) for (let i = 0; i < m.length; i++) m[i] += v[i] / list.length;
  return m;
};
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const unit = (v) => { const n = Math.sqrt(dot(v, v)) || 1; return Float32Array.from(v, (x) => x / n); };
const euclid = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); };
const compact = (desc) => Array.from(desc, (v) => +v.toFixed(4));
const loadImage = (url) => new Promise((resolve, reject) => {
  const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error(`couldn't load ${url}`)); img.src = url;
});

// Approved portraits from the company's private photo gallery: people who aren't on /staff but have
// signed the image and likeness waiver. This repo and its site are public, so the photos are kept
// encrypted (staff/gallery.bin, made by scripts/gallery-pack.mjs). A device unlocks them once by
// opening the page with #gallery-key=... (the part after # never leaves the device); the key is kept
// in this browser's storage.
const GALLERY_KEY = 'greeter-gallery-key';
const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function loadGalleryPhotos(log) {
  const m = location.hash.match(/gallery-key=([\w-]{43})/);
  if (m) {
    localStorage.setItem(GALLERY_KEY, m[1]);
    history.replaceState(null, '', location.href.split('#')[0]);
    log('Photo-gallery key saved on this device');
  }
  const res = await fetch(asset('staff/gallery.bin'), { cache: 'no-cache' }).catch(() => null);
  if (!res || !res.ok) return [];
  const key = localStorage.getItem(GALLERY_KEY);
  if (!key) { log('Photo-gallery portraits are locked on this device: open the key link once to add them'); return []; }
  try {
    const buf = new Uint8Array(await res.arrayBuffer());
    const k = await crypto.subtle.importKey('raw', fromB64(key), 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.subarray(0, 12) }, k, buf.subarray(12));
    const { people } = JSON.parse(new TextDecoder().decode(plain));
    log(`Photo gallery: ${people.length} portraits of ${new Set(people.map((p) => p.name)).size} people`);
    return people.map(({ jpeg, ...p }) => ({ ...p, src: URL.createObjectURL(new Blob([fromB64(jpeg)], { type: 'image/jpeg' })) }));
  } catch (e) {
    log(`Photo-gallery portraits couldn't be unlocked (${e.name}): open the newest key link`);
    return [];
  }
}

// Closest person (by their closest stored signature) and the runner-up.
function bestTwo(gallery, desc, dist) {
  let best = { name: null, d: Infinity }, second = { name: null, d: Infinity };
  for (const [name, list] of gallery) {
    let d = Infinity;
    for (const g of list) d = Math.min(d, dist(g, desc));
    if (d < best.d) { second = best; best = { name, d }; } else if (d < second.d) second = { name, d };
  }
  return { best, second, margin: second.d - best.d };
}

function parseZoom(s) {
  const v = String(s).split(',').map(Number);
  if (v.length !== 4 || v.some((n) => !(n >= 0 && n <= 1)) || v[2] < 0.03 || v[3] < 0.03) return null;
  return { x: v[0], y: v[1], w: Math.min(v[2], 1 - v[0]), h: Math.min(v[3], 1 - v[1]) };
}

// ======================= recognizers =======================
// Each one: find(source, { tile, slow }) -> [{ box, describe() }], where describe() gives the face's
// signature; enrollPortrait(img) -> signature or null; extras: more signatures made from each portrait
// in the background ({ kind, key, make(img) }); dist(a, b), lower = more alike.

// A plain pair of dark-rimmed glasses drawn over the eyes of a portrait, using the face's 5 points.
// Most portraits are taken without glasses, and glasses alone cut the match a lot. With the extra
// "with glasses" signatures, glasses-wearers at doorway size were greeted 89% of the time instead of
// 56% in tests (wearing glasses of other shapes and colours), with no wrong names; strangers in
// glasses were given a name 1.9% of the time, about the same as strangers without glasses.
function withGlasses(img, lm) {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const [re, le] = lm, d = Math.hypot(le[0] - re[0], le[1] - re[1]);
  g.translate((re[0] + le[0]) / 2, (re[1] + le[1]) / 2); g.rotate(Math.atan2(le[1] - re[1], le[0] - re[0]));
  const lw = 0.92 * d, lh = 0.62 * d, cx = d / 2;
  g.strokeStyle = '#1e1a18';
  for (const x of [-cx, cx]) {
    g.beginPath(); g.roundRect(x - lw / 2, -lh / 2 + 0.04 * d, lw, lh, 0.15 * d);
    g.fillStyle = 'rgba(180,200,220,0.10)'; g.fill(); g.lineWidth = 0.08 * d; g.stroke();
  }
  g.lineWidth = 0.064 * d;
  g.beginPath(); g.moveTo(-cx + lw / 2, -0.02 * d); g.quadraticCurveTo(0, -0.12 * d, cx - lw / 2, -0.02 * d); g.stroke();
  for (const s of [-1, 1]) { g.beginPath(); g.moveTo(s * (cx + lw / 2), -0.05 * d); g.lineTo(s * (cx + lw / 2 + 0.35 * d), -0.02 * d); g.stroke(); }
  return c;
}

// ---------- YuNet + SFace (OpenCV model zoo) on onnxruntime-web ----------
const SFACE_TEMPLATE = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
// Rotation + uniform scale + shift that best moves the 5 face points (eyes, nose, mouth corners)
// onto where SFace expects them in its 112x112 picture.
function similarity(src) {
  let mx = 0, my = 0, ux = 0, uy = 0;
  for (let i = 0; i < 5; i++) { mx += src[i][0]; my += src[i][1]; ux += SFACE_TEMPLATE[i][0]; uy += SFACE_TEMPLATE[i][1]; }
  mx /= 5; my /= 5; ux /= 5; uy /= 5;
  let a = 0, b = 0, v = 0;
  for (let i = 0; i < 5; i++) {
    const X = src[i][0] - mx, Y = src[i][1] - my, U = SFACE_TEMPLATE[i][0] - ux, V = SFACE_TEMPLATE[i][1] - uy;
    a += X * U + Y * V; b += X * V - Y * U; v += X * X + Y * Y;
  }
  const c = a / v, s = b / v;
  return [c, s, -s, c, ux - (c * mx - s * my), uy - (s * mx + c * my)];
}
const iou = (a, b) => {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height);
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return i / (a.width * a.height + b.width * b.height - i);
};

async function sfaceEngine({ gpu, detectorSize, log }) {
  const ort = await import('./vendor/ort/ort.webgpu.min.mjs');
  ort.env.wasm.wasmPaths = asset('vendor/ort/');
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  ort.env.logLevel = 'error';
  const open = (file, ep) => ort.InferenceSession.create(asset(`models/${file}`), { executionProviders: [ep], graphOptimizationLevel: 'all' });
  let yunet = await open('yunet.onnx', 'wasm'), sface = await open('sface.onnx', 'wasm'), where = 'CPU';
  if (gpu && navigator.gpu) {
    // Use the graphics chip when there is one, but only after checking it gives the same answers.
    let y2, s2;
    try {
      if (!(await navigator.gpu.requestAdapter())) throw new Error('no graphics adapter');
      [y2, s2] = await Promise.all([open('yunet.onnx', 'webgpu'), open('sface.onnx', 'webgpu')]);
      const f = new ort.Tensor('float32', Float32Array.from({ length: 3 * 112 * 112 }, (_, i) => (i * 37) % 255), [1, 3, 112, 112]);
      const same = dot(unit((await sface.run({ data: f })).fc1.data), unit((await s2.run({ data: f })).fc1.data));
      const y = new ort.Tensor('float32', Float32Array.from({ length: 3 * 64 * 64 }, (_, i) => (i * 53) % 255), [1, 3, 64, 64]);
      const ya = (await yunet.run({ input: y })).bbox_8.data, yb = (await y2.run({ input: y })).bbox_8.data;
      let worst = 0; for (let i = 0; i < ya.length; i++) worst = Math.max(worst, Math.abs(ya[i] - yb[i]));
      if (!(same > 0.999 && worst < 0.01)) throw new Error(`graphics results differ (${same.toFixed(4)}, ${worst.toFixed(4)})`);
      await Promise.all([yunet.release(), sface.release()]);
      yunet = y2; sface = s2; where = 'GPU';
    } catch (e) {
      log(`Running on the processor (${e.message})`);
      await Promise.all([y2?.release(), s2?.release()].filter(Boolean)).catch(() => {});
    }
  }

  const yc = document.createElement('canvas'), yx = yc.getContext('2d', { willReadFrequently: true });
  let ybuf = new Float32Array(0);
  // YuNet: faces + 5 points each. The picture is shrunk to fit maxSide (never enlarged).
  async function detect(src, sw, sh, maxSide, minScore = 0.7) {
    const k = Math.min(1, maxSide / Math.max(sw, sh));
    const dw = Math.max(1, Math.round(sw * k)), dh = Math.max(1, Math.round(sh * k));
    const W = Math.ceil(dw / 32) * 32, H = Math.ceil(dh / 32) * 32;
    if (yc.width !== W || yc.height !== H) { yc.width = W; yc.height = H; }
    yx.fillStyle = '#000'; yx.fillRect(0, 0, W, H);
    yx.imageSmoothingEnabled = true; yx.imageSmoothingQuality = 'high';
    yx.drawImage(src, 0, 0, sw, sh, 0, 0, dw, dh);
    const px = yx.getImageData(0, 0, W, H).data, P = W * H;
    if (ybuf.length !== 3 * P) ybuf = new Float32Array(3 * P);
    for (let i = 0, j = 0; j < P; i += 4, j++) { ybuf[j] = px[i + 2]; ybuf[P + j] = px[i + 1]; ybuf[2 * P + j] = px[i]; }  // BGR 0-255
    const out = await yunet.run({ input: new ort.Tensor('float32', ybuf, [1, 3, H, W]) });
    const faces = [];
    for (const s of [8, 16, 32]) {
      const cls = out[`cls_${s}`].data, obj = out[`obj_${s}`].data, bb = out[`bbox_${s}`].data, kp = out[`kps_${s}`].data;
      const cols = W / s;
      for (let i = 0; i < cls.length; i++) {
        const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
        if (score < minScore) continue;
        const r = Math.floor(i / cols), c = i % cols;
        const w = Math.exp(bb[i * 4 + 2]) * s, h = Math.exp(bb[i * 4 + 3]) * s;
        const cx = (c + bb[i * 4]) * s, cy = (r + bb[i * 4 + 1]) * s;
        const lm = [];
        for (let n = 0; n < 5; n++) lm.push([(c + kp[i * 10 + 2 * n]) * s / k, (r + kp[i * 10 + 2 * n + 1]) * s / k]);
        faces.push({ box: { x: (cx - w / 2) / k, y: (cy - h / 2) / k, width: w / k, height: h / k }, score, lm });
      }
    }
    faces.sort((a, b) => b.score - a.score);
    const keep = [];
    for (const f of faces) if (keep.every((q) => iou(q.box, f.box) < 0.3)) keep.push(f);
    return keep;
  }

  const al = document.createElement('canvas'); al.width = al.height = 112;
  const ax = al.getContext('2d', { willReadFrequently: true });
  const pre = document.createElement('canvas'), prex = pre.getContext('2d', { willReadFrequently: true });
  const sbuf = new Float32Array(3 * 112 * 112);
  // SFace: turn the face upright at 112x112 using its 5 points, then get its 128-number signature.
  async function embed(src, lm) {
    let m = similarity(lm), img = src;
    if (Math.hypot(m[0], m[1]) < 0.7) {
      // Big face: shrink just the face area smoothly first, so the small picture isn't jagged.
      const f = Math.min(1, Math.hypot(m[0], m[1]) * 1.4);
      const xs = lm.map((p) => p[0]), ys = lm.map((p) => p[1]);
      const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      const x0 = Math.max(0, Math.min(...xs) - span * 1.5), y0 = Math.max(0, Math.min(...ys) - span * 1.5);
      const sw = Math.max(...xs) + span * 1.5 - x0, sh = Math.max(...ys) + span * 1.5 - y0;
      pre.width = Math.max(1, Math.ceil(sw * f)); pre.height = Math.max(1, Math.ceil(sh * f));
      prex.imageSmoothingEnabled = true; prex.imageSmoothingQuality = 'high';
      prex.drawImage(src, x0, y0, sw, sh, 0, 0, sw * f, sh * f);
      img = pre; m = similarity(lm.map(([x, y]) => [(x - x0) * f, (y - y0) * f]));
    }
    ax.setTransform(1, 0, 0, 1, 0, 0); ax.fillStyle = '#000'; ax.fillRect(0, 0, 112, 112);
    ax.imageSmoothingEnabled = true; ax.imageSmoothingQuality = 'high';
    ax.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]); ax.drawImage(img, 0, 0); ax.setTransform(1, 0, 0, 1, 0, 0);
    const px = ax.getImageData(0, 0, 112, 112).data, P = 112 * 112;
    for (let i = 0, j = 0; j < P; i += 4, j++) { sbuf[j] = px[i]; sbuf[P + j] = px[i + 1]; sbuf[2 * P + j] = px[i + 2]; }  // RGB 0-255
    const out = await sface.run({ data: new ort.Tensor('float32', sbuf, [1, 3, 112, 112]) });
    const desc = unit(out.fc1.data);
    // How bright the face is (eyes to chin, 0-255), to recognize a dark room.
    let sum = 0, cnt = 0;
    for (let y = 30; y < 104; y += 2) for (let x = 24; x < 88; x += 2) {
      const i = (y * 112 + x) * 4; sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]; cnt++;
    }
    desc.light = sum / cnt;
    return desc;
  }

  // A still copy of the current video frame, so faces are cut from the same moment they were found in.
  const still = document.createElement('canvas'), stillx = still.getContext('2d', { willReadFrequently: true });
  const nearest = (faces, x, y) => faces.reduce((b, f) => (!b || Math.hypot(f.box.x + f.box.width / 2 - x, f.box.y + f.box.height / 2 - y) <
    Math.hypot(b.box.x + b.box.width / 2 - x, b.box.y + b.box.height / 2 - y) ? f : b), null);

  // The portrait with glasses drawn on, and/or shrunk to a far-away doorway face size.
  async function enrollExtra(img, glasses, far) {
    const f = (await detect(img, img.width, img.height, 640))[0];
    if (!f) return null;
    const src = glasses ? withGlasses(img, f.lm) : img;
    if (!far) return compact(await embed(src, f.lm));
    const c = document.createElement('canvas'); c.width = 480; c.height = 270;
    const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#3a3a3a'; g.fillRect(0, 0, 480, 270);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    const s = 46 / f.box.width;
    g.drawImage(src, 240 - (f.box.x + f.box.width / 2) * s, 135 - (f.box.y + f.box.height / 2) * s, src.width * s, src.height * s);
    const near = nearest(await detect(c, 480, 270, 640, 0.5), 240, 135);
    return near ? compact(await embed(c, near.lm)) : null;
  }
  return {
    label: `SFace (${where})`,
    // Learned faces were reset once (v1 -> v2) on 2026-12-10, when the look-alike safeguards arrived,
    // in case a mix-up had already been learned. Taught faces are kept.
    keys: { cache: 'greeter-sface-portrait-v1', learn: 'greeter-sface-learned-v2', taught: 'greeter-sface-taught-v1',
      retired: ['greeter-sface-learned-v1'] },
    extras: [
      { kind: 'far-away', key: 'greeter-sface-far-v1', make: (img) => enrollExtra(img, false, true) },
      { kind: 'with glasses', key: 'greeter-sface-glasses-v1', make: (img) => enrollExtra(img, true, false) },
      { kind: 'far-away with glasses', key: 'greeter-sface-far-glasses-v1', make: (img) => enrollExtra(img, true, true) },
    ],
    dist: (a, b) => 1 - dot(a, b),
    mean: (list) => unit(plainMean(list)),
    grab(video) {
      if (still.width !== video.videoWidth || still.height !== video.videoHeight) { still.width = video.videoWidth; still.height = video.videoHeight; }
      stillx.drawImage(video, 0, 0);
      return still;
    },
    async find(src, { tile, slow }) {
      const sw = src.videoWidth || src.width, sh = src.videoHeight || src.height;
      const faces = await detect(src, sw, sh, tile ? 640 : slow ? Math.min(480, detectorSize) : detectorSize);
      return faces.map((f) => ({ box: f.box, describe: () => embed(src, f.lm) }));
    },
    async enrollPortrait(img) {
      const f = (await detect(img, img.width, img.height, 640))[0];
      return f ? compact(await embed(img, f.lm)) : null;
    },
  };
}

// ---------- face-api.js (the original recognizer) ----------
async function faceapiEngine({ detectorSize }) {
  const faceapi = await import('./vendor/face-api.esm.js');
  await faceapi.tf.ready();
  const models = asset('models');
  await Promise.all([
    faceapi.nets.ssdMobilenetv1.loadFromUri(models),
    faceapi.nets.tinyFaceDetector.loadFromUri(models),
    faceapi.nets.faceLandmark68Net.loadFromUri(models),
    faceapi.nets.faceRecognitionNet.loadFromUri(models),
  ]);
  const ssd = new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 });
  const tinyLo = new faceapi.TinyFaceDetectorOptions({ inputSize: 480, scoreThreshold: 0.4 });
  const full = new faceapi.TinyFaceDetectorOptions({ inputSize: detectorSize, scoreThreshold: 0.5 });
  const fullSlow = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.4 });

  // Portrait shrunk so the face is ~55px wide, as a doorway face looks to a 1080p webcam.
  async function enrollFar(img) {
    const big = await faceapi.detectSingleFace(img, tinyLo);
    if (!big) return null;
    const c = document.createElement('canvas'); c.width = 480; c.height = 270;
    const g = c.getContext('2d'); g.fillStyle = '#3a3a3a'; g.fillRect(0, 0, 480, 270);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    const s = 55 / big.box.width, w = img.width * s, h = img.height * s;
    g.drawImage(img, 240 - w / 2, 135 - h / 2, w, h);
    const det = await faceapi.detectSingleFace(c, tinyLo).withFaceLandmarks().withFaceDescriptor();
    return det ? compact(det.descriptor) : null;
  }
  return {
    label: `face-api (${faceapi.tf.getBackend()})`,
    keys: { cache: 'greeter-descriptors-v1', learn: 'greeter-learned-v1', taught: 'greeter-taught-v1' },
    extras: [{ kind: 'far-away', key: 'greeter-descriptors-lo-v1', make: (img) => enrollFar(img) }],
    dist: euclid,
    mean: plainMean,
    grab: (video) => video,
    async find(src, { tile, slow }) {
      const w = src.videoWidth || src.width, h = src.videoHeight || src.height;
      // Tiles are searched at their own resolution: enlarging them made the face finder worse in tests.
      const opts = tile ? new faceapi.TinyFaceDetectorOptions({ inputSize: Math.min(round32(Math.max(w, h)), slow ? 416 : 608), scoreThreshold: 0.3 })
        : slow ? fullSlow : full;
      return (await faceapi.detectAllFaces(src, opts).withFaceLandmarks().withFaceDescriptors())
        .map((r) => ({ box: r.detection.box, describe: async () => r.descriptor }));
    },
    async enrollPortrait(img) {
      const det = await faceapi.detectSingleFace(img, ssd).withFaceLandmarks().withFaceDescriptor();
      return det ? Array.from(det.descriptor) : null;
    },
  };
}

export async function startGreeter({ onGreet, onStatus = () => {}, options = readOptions() } = {}) {
  const CFG = options;

  // ---------- zoom box (fractions of the camera picture), remembered on this device ----------
  if (CFG.zoom === 'off') localStorage.removeItem(ZOOM_KEY);
  else if (CFG.zoom && parseZoom(CFG.zoom)) localStorage.setItem(ZOOM_KEY, JSON.stringify(parseZoom(CFG.zoom)));
  let zoom = null;
  try { zoom = JSON.parse(localStorage.getItem(ZOOM_KEY) || 'null'); } catch {}

  // ---------- camera panel ----------
  // The video must stay rendered (never display:none) or Chrome stops decoding frames.
  const panel = document.createElement('div');
  const HIDDEN = 'position:fixed;right:0;bottom:0;width:320px;opacity:0;pointer-events:none;z-index:-1';
  const SHOWN = 'position:fixed;right:1vw;top:1vh;width:42vw;max-height:98vh;overflow:auto;background:#000d;color:#fff;z-index:1000;font:12px monospace;cursor:default';
  const btn = 'font:inherit;cursor:pointer';
  let showPanel = CFG.debug;
  panel.style.cssText = showPanel ? SHOWN : HIDDEN;
  panel.innerHTML = '<div class="gview" style="position:relative;cursor:crosshair;touch-action:none">' +
    '<video autoplay muted playsinline style="width:100%;display:block;transform:scaleX(-1)"></video>' +
    '<canvas style="position:absolute;inset:0;width:100%;height:100%;transform:scaleX(-1)"></canvas></div>' +
    '<div style="padding:6px 6px 0;display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
    '<span>Drag a box around the doorway to zoom there.</span>' +
    `<button class="gclear" style="${btn}">Clear zoom</button></div>` +
    '<div style="padding:6px 6px 0;display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
    '<input class="gname" list="greeter-names" placeholder="Staff name" autocomplete="off" style="font:inherit;width:15em;cursor:text">' +
    `<button class="gteach" style="${btn}">Teach this face</button>` +
    `<button class="gforget" style="${btn}">Forget taught faces</button>` +
    '<span class="gteachmsg" style="flex-basis:100%;color:#9cf"></span></div>' +
    '<datalist id="greeter-names"></datalist>' +
    '<div class="gstat" style="padding:6px 6px 0"></div>' +
    '<pre class="gnear" style="margin:0;padding:6px;white-space:pre-wrap"></pre>' +
    '<pre class="glog" style="margin:0;padding:6px;max-height:14vh;overflow:auto;white-space:pre-wrap;opacity:.7"></pre>';
  document.body.appendChild(panel);
  const $p = (sel) => panel.querySelector(sel);
  const view = $p('.gview'), video = $p('video'), canvas = $p('canvas');
  const logEl = $p('.glog'), nearEl = $p('.gnear'), statEl = $p('.gstat'), teachMsg = $p('.gteachmsg');
  addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;  // typing a name
    if (e.key.toLowerCase() !== 'd' || e.ctrlKey || e.metaKey || e.altKey) return;
    showPanel = !showPanel;
    panel.style.cssText = showPanel ? SHOWN : HIDDEN;
  });

  const logLines = [];
  const log = (msg) => {
    logLines.unshift(`${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ${msg}`);
    logLines.length = Math.min(logLines.length, 40);
    logEl.textContent = logLines.join('\n');
  };
  let statusText = '';
  const status = (msg) => { statusText = msg; onStatus(msg); renderStat(); };
  const renderStat = () => {
    const res = video.videoWidth ? `${video.videoWidth}×${video.videoHeight}` : '';
    statEl.textContent = [statusText, res, zoom ? 'zoom on' : 'no zoom'].filter(Boolean).join(' · ');
  };

  // Drag on the (mirrored) picture to set the zoom box.
  let drag = null, lastBoxes = [];
  const toFrac = (e) => {
    const r = view.getBoundingClientRect();
    return { x: 1 - Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),   // picture is mirrored
             y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  view.addEventListener('pointerdown', (e) => { drag = { a: toFrac(e), b: toFrac(e) }; view.setPointerCapture(e.pointerId); });
  view.addEventListener('pointermove', (e) => { if (drag) { drag.b = toFrac(e); drawDebug(lastBoxes); } });
  view.addEventListener('pointerup', () => {
    if (!drag) return;
    const z = { x: Math.min(drag.a.x, drag.b.x), y: Math.min(drag.a.y, drag.b.y),
      w: Math.abs(drag.a.x - drag.b.x), h: Math.abs(drag.a.y - drag.b.y) };
    drag = null;
    if (z.w < 0.03 || z.h < 0.03) { drawDebug(lastBoxes); return; }
    zoom = z;
    localStorage.setItem(ZOOM_KEY, JSON.stringify(zoom));
    log(`Zoom set to ${zoom.x.toFixed(2)},${zoom.y.toFixed(2)},${zoom.w.toFixed(2)},${zoom.h.toFixed(2)}`);
    renderStat(); drawDebug(lastBoxes);
  });
  $p('.gclear').addEventListener('click', () => {
    zoom = null; localStorage.removeItem(ZOOM_KEY); log('Zoom cleared'); renderStat(); drawDebug(lastBoxes);
  });

  // ---------- recognizer ----------
  let engine;   // set below, once the camera is running
  const dist = (a, b) => engine.dist(a, b);

  // ---------- enrollment state ----------
  // Each person: their portrait signature, plus (added in the background) the same portrait
  // shrunk to a far-away face size, plus anything taught or learned from this camera.
  const base = new Map();     // name -> [portrait, shrunk portrait?]
  const gallery = new Map();  // name -> base + taught + learned
  let learned = {}, taught = {};
  const rebuild = (name) => gallery.set(name, [...base.get(name), ...(taught[name] || []), ...(learned[name] || [])]);
  // A face from the camera is only learned for someone if it's closer to that person's own portrait
  // signatures than to anyone else's, so a mistake can't teach the greeter to repeat it.
  function anchored(name, desc) {
    let own = Infinity, other = Infinity;
    for (const [n, list] of base) for (const g of list) {
      const d = dist(g, desc);
      if (n === name) own = Math.min(own, d); else other = Math.min(other, d);
    }
    return own < other;
  }

  // ---------- teaching: collect the biggest face in view for ~3 seconds, save its average ----------
  let teach = null;   // { name, until, descs: [] }
  const rosterName = () => {
    const typed = $p('.gname').value.trim().toLowerCase();
    return [...base.keys()].find((n) => n.toLowerCase() === typed) || null;
  };
  $p('.gteach').addEventListener('click', () => {
    const name = rosterName();
    if (!name) { teachMsg.textContent = 'Pick a name from the list (people on /staff only).'; return; }
    teach = { name, until: Date.now() + 3000, descs: [] };
    teachMsg.textContent = `Watching ${name}… keep only them in view, looking toward the camera.`;
  });
  $p('.gforget').addEventListener('click', () => {
    const name = rosterName();
    if (!name) { teachMsg.textContent = 'Pick a name from the list first.'; return; }
    delete taught[name]; delete learned[name];
    localStorage.setItem(engine.keys.taught, JSON.stringify(taught));
    localStorage.setItem(engine.keys.learn, JSON.stringify(learned));
    rebuild(name);
    teachMsg.textContent = `Forgot taught and learned faces for ${name}. The portrait is still used.`;
    log(`Forgot camera faces for ${name}`);
  });
  function finishTeach() {
    const { name, descs } = teach;
    teach = null;
    if (descs.length < 3) { teachMsg.textContent = `Couldn't see ${name}'s face clearly enough. Try again a little closer or in better light.`; return; }
    const list = (taught[name] ||= []);
    list.push(compact(engine.mean(descs)));
    if (list.length > MAX_TAUGHT) list.shift();
    localStorage.setItem(engine.keys.taught, JSON.stringify(taught));
    rebuild(name);
    teachMsg.textContent = `Learned ${name} from ${descs.length} frames (${list.length}/${MAX_TAUGHT} taught). Teaching again from another angle helps.`;
    log(`Taught ${name} (${list.length}/${MAX_TAUGHT})`);
  }

  async function startCamera() {
    let deviceId;
    if (CFG.camera) {
      await navigator.mediaDevices.getUserMedia({ video: true }).then((s) => s.getTracks().forEach((t) => t.stop()));
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      deviceId = cams.find((c) => c.label.toLowerCase().includes(CFG.camera.toLowerCase()))?.deviceId;
    }
    const [w, h] = RES[CFG.res];
    video.srcObject = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: w }, height: { ideal: h }, ...(deviceId && { deviceId: { exact: deviceId } }) },
      audio: false,
    });
    await new Promise((r) => (video.readyState >= 2 ? r() : (video.onloadeddata = r)));
    log(`Camera: ${video.videoWidth}×${video.videoHeight}`);
  }

  async function buildGallery(roster) {
    const K = engine.keys;
    const cache = JSON.parse(localStorage.getItem(K.cache) || '{}');
    const saved = engine.extras.map((x) => JSON.parse(localStorage.getItem(x.key) || '{}'));
    const fresh = {}, freshExtras = engine.extras.map(() => ({}));
    const pending = [];   // extra signatures still to make: [{ person, key, n }]
    const portraits = new Map();   // name -> portrait signatures (without the far-away/glasses extras)
    let i = 0;
    for (const person of roster) {
      i++;
      const key = `${person.photo}#${person.sha}`;
      let desc = cache[key];
      if (desc === undefined) {
        status(`Learning faces ${i}/${roster.length} (first run only): ${person.name}`);
        try {
          desc = await engine.enrollPortrait(await loadImage(person.src || asset(person.photo)));
          if (!desc) log(`No face found in photo for ${person.name}`);
        } catch (e) { log(`Photo failed for ${person.name}: ${e.message}`); desc = null; }
        // Save as we go, so a refresh part-way through keeps what was already learned.
        cache[key] = desc;
        localStorage.setItem(K.cache, JSON.stringify(cache));
      }
      fresh[key] = desc;
      if (!desc) continue;
      // Someone can have several photos (/staff plus the photo gallery, or two gallery shots).
      if (!base.has(person.name)) { base.set(person.name, []); portraits.set(person.name, []); }
      base.get(person.name).push(desc); portraits.get(person.name).push(desc);
      engine.extras.forEach((x, n) => {
        const v = saved[n][key];
        if (v === undefined) pending.push({ person, key, n });
        else { freshExtras[n][key] = v; if (v) base.get(person.name).push(v); }
      });
    }
    foldRenamed(roster, portraits);
    for (let j = pending.length - 1; j >= 0; j--) if (!base.has(pending[j].person.name)) pending.splice(j, 1);
    // Make extras kind by kind (all far-away ones first), so each kind is ready for everyone sooner.
    pending.sort((a, b) => a.n - b.n);
    localStorage.setItem(K.cache, JSON.stringify(fresh));   // also drops people who left
    engine.extras.forEach((x, n) => localStorage.setItem(x.key, JSON.stringify(freshExtras[n])));

    for (const old of K.retired || []) localStorage.removeItem(old);
    learned = JSON.parse(localStorage.getItem(K.learn) || '{}');
    taught = JSON.parse(localStorage.getItem(K.taught) || '{}');
    for (const store of [learned, taught]) for (const name of Object.keys(store)) if (!base.has(name)) delete store[name];  // left /staff
    // Drop learned looks that resemble someone else's portrait more than the person's own.
    let dropped = 0;
    for (const name of Object.keys(learned)) {
      const keep = learned[name].filter((g) => anchored(name, g));
      dropped += learned[name].length - keep.length;
      learned[name] = keep;
    }
    if (dropped) log(`Removed ${dropped} learned look${dropped > 1 ? 's' : ''} that looked more like someone else`);
    localStorage.setItem(K.learn, JSON.stringify(learned));
    localStorage.setItem(K.taught, JSON.stringify(taught));
    for (const name of base.keys()) rebuild(name);
    $p('#greeter-names').innerHTML = [...base.keys()].sort().map((n) => `<option value="${n.replace(/"/g, '&quot;')}">`).join('');
    return { pending, freshExtras };
  }

  // A gallery photo of someone who is on /staff under another name (a new surname, a nickname, a typo)
  // would give one face two names, and neither would ever win by the lead. Use the /staff name instead.
  function foldRenamed(roster, portraits) {
    const onStaff = [...new Set(roster.filter((p) => !p.from).map((p) => p.name))].filter((n) => portraits.has(n));
    for (const name of new Set(roster.filter((p) => p.from).map((p) => p.name))) {
      if (onStaff.includes(name) || !portraits.has(name)) continue;
      let who = null, d = Infinity;
      for (const s of onStaff) for (const a of portraits.get(s)) for (const b of portraits.get(name)) {
        const x = dist(a, b);
        if (x < d) { d = x; who = s; }
      }
      if (d > CFG.samePerson) continue;
      log(`${name} (photo gallery) is ${who} on /staff (${d.toFixed(2)} apart), so they're greeted as ${who}`);
      base.get(who).push(...base.get(name)); portraits.get(who).push(...portraits.get(name));
      base.delete(name); portraits.delete(name);
    }
  }

  async function enrollExtra({ person, key, n }, freshExtras) {
    const x = engine.extras[n];
    let desc = null;
    try { desc = await x.make(await loadImage(person.src || asset(person.photo))); } catch {}
    freshExtras[n][key] = desc;
    localStorage.setItem(x.key, JSON.stringify(freshExtras[n]));
    if (desc && base.has(person.name)) { base.get(person.name).push(desc); rebuild(person.name); }
  }

  function learn(name, desc) {
    const list = (learned[name] ||= []);
    // Skip near-duplicates of what we already have; otherwise keep the newest MAX_LEARNED.
    if (list.some((g) => dist(g, desc) < CFG.sameLook)) return;
    list.push(compact(desc));
    if (list.length > MAX_LEARNED) list.shift();
    rebuild(name);
    localStorage.setItem(engine.keys.learn, JSON.stringify(learned));
    log(`Learned a new look for ${name} (${list.length}/${MAX_LEARNED})`);
  }

  // ---------- debug drawing ----------
  function drawDebug(boxes) {
    lastBoxes = boxes;
    if (!showPanel || !video.videoWidth) return;
    const W = video.videoWidth, H = video.videoHeight;
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    const px = Math.max(2, W / 320);   // keep lines and text readable at any camera resolution
    ctx.lineWidth = px; ctx.font = `${Math.round(px * 7)}px sans-serif`;
    const rect = (z, color, dash) => {
      ctx.save(); ctx.strokeStyle = color; ctx.setLineDash(dash ? [px * 4, px * 3] : []);
      ctx.strokeRect(z.x * W, z.y * H, z.w * W, z.h * H); ctx.restore();
    };
    if (zoom) rect(zoom, '#ffd23f', true);
    if (drag) rect({ x: Math.min(drag.a.x, drag.b.x), y: Math.min(drag.a.y, drag.b.y),
      w: Math.abs(drag.a.x - drag.b.x), h: Math.abs(drag.a.y - drag.b.y) }, '#4fc3ff', false);
    for (const { box, label, ok, color } of boxes) {
      ctx.strokeStyle = color || (ok ? '#5f5' : '#f55');
      ctx.strokeRect(box.x, box.y, box.width, box.height);
      ctx.save(); ctx.scale(-1, 1); // keep text readable on the mirrored canvas
      ctx.fillStyle = ctx.strokeStyle; ctx.fillText(label, -(box.x + box.width), box.y - px * 2);
      ctx.restore();
    }
  }

  // Faces that came close but weren't accepted, so a missed greeting can be explained.
  const nearMisses = new Map(); // name -> { d, margin, w, light, strict, t }
  function noteNearMiss(m, w, light, strict) {
    const prev = nearMisses.get(m.best.name);
    if (!prev || m.best.d < prev.d || Date.now() - prev.t > 60_000)
      nearMisses.set(m.best.name, { d: m.best.d, margin: m.margin, w, light, strict, t: Date.now() });
    renderNear();
  }
  function renderNear() {
    const cutoff = Date.now() - 60 * 60_000;
    const rows = [...nearMisses].filter(([, v]) => v.t > cutoff).sort((a, b) => b[1].t - a[1].t).slice(0, 8);
    nearEl.textContent = rows.length
      ? `Near misses (last hour; needs ≤ ${CFG.threshold} and a ${CFG.margin === CFG.marginBig ? CFG.margin : `${CFG.margin}-${CFG.marginBig}`} lead, or ≤ ${CFG.strictThreshold} ` +
        `and a ${CFG.strictMargin} lead for a face in view a while or in dim light):\n` + rows.map(([n, v]) =>
        `${new Date(v.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}  ${n}  ${v.d.toFixed(2)}  lead ${v.margin.toFixed(2)}  face ${v.w}px` +
        `${Number.isFinite(v.light) ? `  light ${Math.round(v.light)}` : ''}${v.strict ? '  (strict)' : ''}`).join('\n')
      : 'No near misses yet.';
  }

  // ---------- following faces from frame to frame ----------
  // Averaging several frames of the same face cancels out noise from blur, light and compression,
  // which steadies the match far more than any single frame.
  let tracks = [];
  function follow(faces, now) {
    for (const t of tracks) t.taken = false;
    for (const f of faces) {
      const cx = f.box.x + f.box.width / 2, cy = f.box.y + f.box.height / 2;
      let best = null, bestD = Infinity;
      for (const t of tracks) {
        if (t.taken) continue;
        const ratio = f.box.width / t.box.width;
        const d = Math.hypot(cx - (t.box.x + t.box.width / 2), cy - (t.box.y + t.box.height / 2)) / Math.max(f.box.width, t.box.width);
        if (ratio > 0.6 && ratio < 1.6 && d < 0.9 && d < bestD) { best = t; bestD = d; }
      }
      if (!best) { best = { descs: [], names: [], lights: [], holdUntil: 0, tries: 0 }; tracks.push(best); }
      else if (now - best.seen > 1500) {
        // Back after a gap (lost for a moment, or someone else in the same spot): start the averaging
        // afresh, but keep count of how many tries this spot has had.
        Object.assign(best, { descs: [], names: [], lights: [], holdUntil: 0, pass: null, known: null });
      }
      best.taken = true; best.box = f.box; best.seen = now;
      f.track = best;
    }
    tracks = tracks.filter((t) => now - t.seen < 10_000);
  }

  // ---------- recognition loop ----------
  async function loop({ pending, freshExtras }) {
    let slow = false, slowRuns = 0;
    const tileCanvases = [document.createElement('canvas'), document.createElement('canvas')];
    const probe = document.createElement('canvas'); probe.width = 32; probe.height = 18;
    let gain = 1;   // brightens a dark doorway before looking for faces (the face finder misses dim faces)
    const lastGreeted = new Map();
    let frames = 0, fpsT = performance.now();
    const inside = (f, list) => {
      const cx = f.box.x + f.box.width / 2, cy = f.box.y + f.box.height / 2;
      return list.some((o) => cx > o.box.x && cx < o.box.x + o.box.width && cy > o.box.y && cy < o.box.y + o.box.height);
    };
    for (;;) {
      const t0 = performance.now();
      const W = video.videoWidth, H = video.videoHeight;
      let faces = [];
      try {
        const src = engine.grab(video);   // this moment's picture
        if (zoom) {
          // Look inside the zoom box at full camera resolution (split in two if it's large),
          // then map boxes back to the whole picture.
          const zx = Math.round(zoom.x * W), zy = Math.round(zoom.y * H);
          const zw = Math.max(64, Math.round(zoom.w * W)), zh = Math.max(64, Math.round(zoom.h * H));
          const split = Math.max(zw, zh) > 700;
          const tiles = !split ? [[zx, zy, zw, zh]] : zw >= zh
            ? [[zx, zy, Math.round(zw * 0.6), zh], [zx + Math.round(zw * 0.4), zy, zw - Math.round(zw * 0.4), zh]]
            : [[zx, zy, zw, Math.round(zh * 0.6)], [zx, zy + Math.round(zh * 0.4), zw, zh - Math.round(zh * 0.4)]];
          for (let k = 0; k < tiles.length; k++) {
            const [tx, ty, tw, th] = tiles[k], c = tileCanvases[k];
            if (c.width !== tw || c.height !== th) { c.width = tw; c.height = th; }
            const cx2 = c.getContext('2d', { willReadFrequently: true });
            cx2.filter = gain > 1.05 ? `brightness(${gain.toFixed(2)})` : 'none';
            cx2.drawImage(src, tx, ty, tw, th, 0, 0, tw, th);
            if (k === 0 && frames % 10 === 0) {
              // Re-check how bright the zoom area is now and then (lights, daylight, auto-exposure).
              const pg = probe.getContext('2d', { willReadFrequently: true });
              pg.drawImage(src, tx, ty, tw, th, 0, 0, 32, 18);
              const d = pg.getImageData(0, 0, 32, 18).data, lum = [];
              for (let i = 0; i < d.length; i += 4) lum.push((0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255);
              lum.sort((x, y) => x - y);
              // Brighten only when even the brighter parts are dim, so a well-lit face isn't washed out.
              const p90 = lum[Math.floor(lum.length * 0.9)];
              gain = p90 < 0.5 ? Math.min(2, 0.7 / Math.max(0.05, p90)) : 1;
            }
            for (const f of await engine.find(c, { tile: true, slow })) {
              const b = f.box;
              const moved = { ...f, box: { x: b.x + tx, y: b.y + ty, width: b.width, height: b.height }, gain: gain > 1.05 ? gain : 1 };
              if (!inside(moved, faces)) faces.push(moved);   // tiles overlap when split
            }
          }
        }
        // The whole picture; faces already found in the zoom box keep their brightened version.
        for (const f of await engine.find(src, { tile: false, slow })) if (!inside(f, faces)) faces.push(f);
      } catch (e) { log(`detect error: ${e.message}`); }

      const now = Date.now();
      const boxes = faces.filter((f) => f.box.width < CFG.minFacePx)
        .map((f) => ({ box: f.box, ok: false, label: `too small ${Math.round(f.box.width)}px` }));
      faces = faces.filter((f) => f.box.width >= CFG.minFacePx);
      follow(faces, now);

      // Teaching in progress: take the biggest face in view and skip matching it.
      let teachFace = null;
      if (teach) {
        teachFace = faces.reduce((a, f) => (!a || f.box.width > a.box.width ? f : a), null);
        if (teachFace) {
          try { teach.descs.push(await teachFace.describe()); } catch (e) { log(`teach error: ${e.message}`); }
          boxes.push({ box: teachFace.box, color: '#4fc3ff', label: `teaching ${teach.name}` });
        }
        if (now > teach.until || teach.descs.length >= 10) finishTeach();
      }

      const accepted = new Map(); // name -> { d, margin, desc, frames }
      for (const f of faces) {
        if (f === teachFace) continue;
        const t = f.track;
        // Someone just recognized: keep their box and name for a moment without redoing the work.
        if (t.holdUntil > now && t.label) { boxes.push({ box: f.box, ok: t.ok, label: t.label }); continue; }
        let desc;
        try { desc = await f.describe(); } catch (e) { log(`match error: ${e.message}`); continue; }
        t.descs.push(desc); if (t.descs.length > CFG.trackFrames) t.descs.shift();
        // Face brightness as the camera saw it (undoing any doorway brightening); SFace only.
        if (desc.light !== undefined) { t.lights.push(desc.light / (f.gain || 1)); if (t.lights.length > CFG.trackFrames) t.lights.shift(); }
        const light = t.lights.length ? t.lights.reduce((a, b) => a + b, 0) / t.lights.length : Infinity;
        const n = t.descs.length;
        const w = Math.round(f.box.width);
        const lightTag = Number.isFinite(light) ? ` · light ${Math.round(light)}` : '';
        if (light < CFG.tooDarkLight) {
          t.ok = false; t.pass = null; t.label = `too dark to name${lightTag}`;
          boxes.push({ box: f.box, ok: false, label: t.label });
          continue;
        }
        const single = bestTwo(gallery, desc, dist);
        t.names.push(single.best.name); if (t.names.length > CFG.trackFrames) t.names.shift();
        const avg = n > 1 ? engine.mean(t.descs) : desc;
        const m = n > 1 ? bestTwo(gallery, avg, dist) : single;
        const steady = t.names.slice(-5).filter((x) => x === m.best.name).length >= 4;
        // Strict when this face has been around a while without being recognized, or the room is dark
        // (but not for the person this face was already recognized as).
        const dim = light < CFG.dimLight;
        const strict = t.known !== m.best.name && (t.tries >= CFG.lingerTries || dim);
        const lead = strict ? CFG.strictMargin : w >= CFG.bigFacePx ? CFG.marginBig : CFG.margin;
        const pass = n >= 2 && (
          (m.best.d <= (strict ? CFG.strictThreshold : CFG.threshold) && m.margin >= lead) ||
          (!strict && steady && CFG.steadySlack > 0 && m.best.d <= CFG.threshold + CFG.steadySlack && m.margin >= lead + 0.02));
        // ...and the same answer on two frames in a row, so one odd frame can't name anyone.
        const ok = pass && t.pass === m.best.name;
        t.pass = pass ? m.best.name : null;
        if (n >= 2 && !ok) t.tries++;
        t.ok = ok;
        t.label = `${ok ? '' : '? '}${m.best.name} ${m.best.d.toFixed(2)} · ${w}px · ${n}f${lightTag}${strict ? ' · strict' : ''}`;
        boxes.push({ box: f.box, ok, label: t.label });
        if (ok) {
          t.holdUntil = now + 1500;
          t.known = m.best.name;
          const prev = accepted.get(m.best.name);
          if (!prev || m.best.d < prev.d) accepted.set(m.best.name, { d: m.best.d, margin: m.margin, desc: avg, frames: n, light, dim });
        } else if (!pass && n >= 2 && m.best.d <= CFG.threshold + 0.15) noteNearMiss(m, w, light, strict);
      }

      const confirmed = [...accepted.keys()].filter((n) => now - (lastGreeted.get(n) ?? 0) > CFG.cooldownMs);
      if (confirmed.length) {
        confirmed.forEach((n) => lastGreeted.set(n, now));
        log(`Greeted: ${confirmed.map((n) => { const a = accepted.get(n); return `${n} ${a.d.toFixed(2)} (lead ${a.margin.toFixed(2)}` +
          `${Number.isFinite(a.light) ? `, light ${Math.round(a.light)}` : ''}, ${a.frames} frames)`; }).join(', ')}`);
        onGreet(confirmed);
      }
      if (CFG.learn && !teach) {
        for (const [n, s] of accepted) {
          if (s.d <= CFG.learnMax && s.margin >= CFG.learnMargin && !s.dim && anchored(n, s.desc)) learn(n, s.desc);
        }
      }
      // Prepare extra portrait signatures (far-away, with glasses) a little at a time, first run after
      // an update: whenever nobody is in view, and every 5th frame otherwise.
      if (pending.length && (!faces.length || frames % 5 === 0)) {
        const job = pending.shift();
        await enrollExtra(job, freshExtras);
        if (!pending.length || pending[0].n !== job.n) log(`Portrait signatures ready: ${engine.extras[job.n].kind}`);
      }

      drawDebug(boxes);
      if (++frames === 20) {
        const fps = 20000 / (performance.now() - fpsT);
        // On a slow device, trade a little range for speed.
        if (CFG.autoSize && !slow && (fps < 1.5 ? ++slowRuns : (slowRuns = 0)) >= 2) {
          slow = true;
          log(`Slow device (${fps.toFixed(1)} fps): using smaller face-finder sizes`);
        }
        status(`Ready: ${gallery.size} staff · ${engine.label} · ${fps.toFixed(1)} fps` +
          (pending.length ? ` · preparing extra portrait signatures (${pending.length} left)` : ''));
        frames = 0; fpsT = performance.now();
      }
      const wait = CFG.frameGapMs - (performance.now() - t0);
      await new Promise((r) => setTimeout(r, Math.max(30, wait)));
    }
  }

  status('Loading face models…');
  if (CFG.engine === 'sface') {
    try { engine = await sfaceEngine({ gpu: CFG.gpu, detectorSize: CFG.detectorSize, log }); }
    catch (e) {
      // Fall back to the original recognizer with its own settings.
      log(`SFace couldn't start (${e.message}); using face-api instead`);
      console.error(e);
      Object.assign(CFG, readOptions(new URLSearchParams({ engine: 'faceapi' })), {
        debug: CFG.debug, cooldownMs: CFG.cooldownMs, camera: CFG.camera, res: CFG.res, zoom: CFG.zoom, learn: CFG.learn });
    }
  }
  if (!engine) engine = await faceapiEngine({ detectorSize: CFG.detectorSize });
  status('Starting camera…');
  await startCamera();
  const res = await fetch(asset('staff/roster.json'), { cache: 'no-cache' });
  if (!res.ok) throw new Error('staff/roster.json not found');
  const roster = await res.json();
  for (const p of await loadGalleryPhotos(log)) roster.push({ ...p, from: p.from || 'gallery' });
  // Unlocked from another tab (unlock.html): start again so the gallery portraits are added.
  addEventListener('storage', (e) => { if (e.key === GALLERY_KEY && e.newValue && e.newValue !== e.oldValue) location.reload(); });
  const g = await buildGallery(roster);
  renderNear();
  status(`Ready: ${gallery.size} staff enrolled · ${engine.label}`);
  await loop(g);
}
