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
// URL options read from the host page's address (e.g. ?debug=1&threshold=0.5):
//   debug=1        start with the camera panel showing
//   threshold=0.55 max face distance to count as a match (lower = stricter)
//   margin=0.04    the best match must beat the next-closest person by at least this much
//   cooldown=600   seconds before the same person is greeted again
//   camera=<text>  pick a camera whose label contains this text
//   res=1080       camera resolution to ask for (1080, 720 or 480). Higher sees farther.
//   size=416       face-finder size for the whole picture (multiple of 32). Drops to 320 on slow devices.
//   zoom=x,y,w,h   zoom box as fractions of the picture (e.g. 0.4,0.2,0.25,0.3); zoom=off clears it.
//                  Usually easier to drag it in the camera panel. Remembered on this device.
//   learn=0        turn off automatic learning from this camera (see below)
//
// Learning: when someone is recognized with high confidence, a compact face signature from this
// camera is saved for them on this device (up to 5 each). Taught faces are kept separately (up to 5
// each) and are never pushed out by automatic learning. Signatures are only numbers, never images,
// and are dropped automatically when someone leaves /staff.
import * as faceapi from './vendor/face-api.esm.js';

const asset = (p) => new URL(p, import.meta.url).href;   // files live next to this module
const CACHE_KEY = 'greeter-descriptors-v1';      // portrait signatures, keyed by photo + hash
const LORES_KEY = 'greeter-descriptors-lo-v1';   // same portraits shrunk to a far-away face size
const LEARN_KEY = 'greeter-learned-v1';          // { name: [[...128 numbers], ...] } learned automatically
const TAUGHT_KEY = 'greeter-taught-v1';          // { name: [[...128 numbers], ...] } taught in the panel
const ZOOM_KEY = 'greeter-zoom';
const MAX_LEARNED = 5, MAX_TAUGHT = 5;
const RES = { 1080: [1920, 1080], 720: [1280, 720], 480: [640, 480] };

export function readOptions(params = new URLSearchParams(location.search)) {
  return {
    debug: params.get('debug') === '1',
    threshold: parseFloat(params.get('threshold') ?? '0.55'),
    margin: parseFloat(params.get('margin') ?? '0.04'),
    cooldownMs: parseFloat(params.get('cooldown') ?? '600') * 1000,
    camera: params.get('camera'),
    res: RES[params.get('res')] ? params.get('res') : '1080',
    detectorSize: parseInt(params.get('size') ?? '416'),
    autoSize: !params.has('size'),
    zoom: params.get('zoom'),
    learn: params.get('learn') !== '0',
    learnMax: 0.45,       // only learn automatically from matches at least this close...
    learnMargin: 0.1,     // ...and this far ahead of the next-closest person
    steadySlack: 0.07,    // a face that names the same person frame after frame may be this much farther
    trackFrames: 6,       // frames of one face averaged together before matching
    frameGapMs: 100,
    minFacePx: 48,        // don't name faces narrower than this many camera pixels (too blurry to tell apart)
  };
}

const dist = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); };
const round32 = (n) => Math.max(224, Math.min(608, Math.round(n / 32) * 32));
const mean = (list) => {
  const m = new Float32Array(list[0].length);
  for (const v of list) for (let i = 0; i < m.length; i++) m[i] += v[i] / list.length;
  return m;
};
const compact = (desc) => Array.from(desc, (v) => +v.toFixed(4));

// Closest person (by their closest stored signature) and the runner-up.
function bestTwo(gallery, desc) {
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

  // ---------- enrollment state ----------
  // Each person: their portrait signature, plus (added in the background) the same portrait
  // shrunk to a far-away face size, plus anything taught or learned from this camera.
  const base = new Map();     // name -> [portrait, shrunk portrait?]
  const gallery = new Map();  // name -> base + taught + learned
  let learned = {}, taught = {};
  const rebuild = (name) => gallery.set(name, [...base.get(name), ...(taught[name] || []), ...(learned[name] || [])]);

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
    localStorage.setItem(TAUGHT_KEY, JSON.stringify(taught));
    localStorage.setItem(LEARN_KEY, JSON.stringify(learned));
    rebuild(name);
    teachMsg.textContent = `Forgot taught and learned faces for ${name}. The portrait is still used.`;
    log(`Forgot camera faces for ${name}`);
  });
  function finishTeach() {
    const { name, descs } = teach;
    teach = null;
    if (descs.length < 3) { teachMsg.textContent = `Couldn't see ${name}'s face clearly enough. Try again a little closer or in better light.`; return; }
    const list = (taught[name] ||= []);
    list.push(compact(mean(descs)));
    if (list.length > MAX_TAUGHT) list.shift();
    localStorage.setItem(TAUGHT_KEY, JSON.stringify(taught));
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
    const cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    const lores = JSON.parse(localStorage.getItem(LORES_KEY) || '{}');
    const fresh = {}, freshLo = {};
    const ssd = new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 });
    const pendingLo = [];
    let i = 0;
    for (const person of roster) {
      i++;
      const key = `${person.photo}#${person.sha}`;
      let desc = cache[key];
      if (desc === undefined) {
        status(`Learning faces ${i}/${roster.length} (first run only): ${person.name}`);
        try {
          const img = await faceapi.fetchImage(asset(person.photo));
          const det = await faceapi.detectSingleFace(img, ssd).withFaceLandmarks().withFaceDescriptor();
          desc = det ? Array.from(det.descriptor) : null;
          if (!det) log(`No face found in photo for ${person.name}`);
        } catch (e) { log(`Photo failed for ${person.name}: ${e.message}`); desc = null; }
        // Save as we go, so a refresh part-way through keeps what was already learned.
        cache[key] = desc;
        localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
      }
      fresh[key] = desc;
      if (!desc) continue;
      base.set(person.name, [desc]);
      if (lores[key] !== undefined) { freshLo[key] = lores[key]; if (lores[key]) base.get(person.name).push(lores[key]); }
      else pendingLo.push({ person, key });
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(fresh));   // also drops people who left
    localStorage.setItem(LORES_KEY, JSON.stringify(freshLo));

    learned = JSON.parse(localStorage.getItem(LEARN_KEY) || '{}');
    taught = JSON.parse(localStorage.getItem(TAUGHT_KEY) || '{}');
    for (const store of [learned, taught]) for (const name of Object.keys(store)) if (!base.has(name)) delete store[name];  // left /staff
    localStorage.setItem(LEARN_KEY, JSON.stringify(learned));
    localStorage.setItem(TAUGHT_KEY, JSON.stringify(taught));
    for (const name of base.keys()) rebuild(name);
    $p('#greeter-names').innerHTML = [...base.keys()].sort().map((n) => `<option value="${n.replace(/"/g, '&quot;')}">`).join('');
    return { pendingLo, freshLo };
  }

  // Portrait shrunk so the face is ~55px wide, as a doorway face looks to a 1080p webcam.
  const tinyLo = new faceapi.TinyFaceDetectorOptions({ inputSize: 480, scoreThreshold: 0.4 });
  async function enrollLowRes({ person, key }, freshLo) {
    let desc = null;
    try {
      const img = await faceapi.fetchImage(asset(person.photo));
      const big = await faceapi.detectSingleFace(img, tinyLo);
      if (big) {
        const c = document.createElement('canvas'); c.width = 480; c.height = 270;
        const g = c.getContext('2d'); g.fillStyle = '#3a3a3a'; g.fillRect(0, 0, 480, 270);
        g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
        const s = 55 / big.box.width, w = img.width * s, h = img.height * s;
        g.drawImage(img, 240 - w / 2, 135 - h / 2, w, h);
        const det = await faceapi.detectSingleFace(c, tinyLo).withFaceLandmarks().withFaceDescriptor();
        if (det) desc = compact(det.descriptor);
      }
    } catch {}
    freshLo[key] = desc;
    localStorage.setItem(LORES_KEY, JSON.stringify(freshLo));
    if (desc && base.has(person.name)) { base.get(person.name).push(desc); rebuild(person.name); }
  }

  function learn(name, desc) {
    const list = (learned[name] ||= []);
    // Skip near-duplicates of what we already have; otherwise keep the newest MAX_LEARNED.
    if (list.some((g) => dist(g, desc) < 0.15)) return;
    list.push(compact(desc));
    if (list.length > MAX_LEARNED) list.shift();
    rebuild(name);
    localStorage.setItem(LEARN_KEY, JSON.stringify(learned));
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
  const nearMisses = new Map(); // name -> { d, margin, w, t }
  function noteNearMiss(m, w) {
    const prev = nearMisses.get(m.best.name);
    if (!prev || m.best.d < prev.d || Date.now() - prev.t > 60_000)
      nearMisses.set(m.best.name, { d: m.best.d, margin: m.margin, w, t: Date.now() });
    renderNear();
  }
  function renderNear() {
    const cutoff = Date.now() - 60 * 60_000;
    const rows = [...nearMisses].filter(([, v]) => v.t > cutoff).sort((a, b) => b[1].t - a[1].t).slice(0, 8);
    nearEl.textContent = rows.length
      ? `Near misses (last hour, needs ≤ ${CFG.threshold} and a ${CFG.margin} lead):\n` + rows.map(([n, v]) =>
        `${new Date(v.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}  ${n}  ${v.d.toFixed(2)}  lead ${v.margin.toFixed(2)}  face ${v.w}px`).join('\n')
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
      if (!best) { best = { descs: [], names: [] }; tracks.push(best); }
      best.taken = true; best.box = f.box; best.seen = now;
      best.descs.push(f.descriptor); if (best.descs.length > CFG.trackFrames) best.descs.shift();
      f.track = best;
    }
    tracks = tracks.filter((t) => now - t.seen < 1500);
  }

  // ---------- recognition loop ----------
  async function detectIn(source, opts) {
    return (await faceapi.detectAllFaces(source, opts).withFaceLandmarks().withFaceDescriptors())
      .map((r) => ({ box: r.detection.box, descriptor: r.descriptor }));
  }

  async function loop({ pendingLo, freshLo }) {
    let opts = new faceapi.TinyFaceDetectorOptions({ inputSize: CFG.detectorSize, scoreThreshold: 0.5 });
    let slow = false, slowRuns = 0;
    const tileCanvases = [document.createElement('canvas'), document.createElement('canvas')];
    const probe = document.createElement('canvas'); probe.width = 32; probe.height = 18;
    let gain = 1;   // brightens a dark doorway before looking for faces (the face finder misses dim faces)
    const lastGreeted = new Map();
    let frames = 0, fpsT = performance.now();
    for (;;) {
      const t0 = performance.now();
      const W = video.videoWidth, H = video.videoHeight;
      let faces = [];
      try {
        faces = await detectIn(video, opts);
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
            const cx2 = c.getContext('2d');
            cx2.filter = gain > 1.05 ? `brightness(${gain.toFixed(2)})` : 'none';
            cx2.drawImage(video, tx, ty, tw, th, 0, 0, tw, th);
            if (k === 0 && frames % 10 === 0) {
              // Re-check how bright the zoom area is now and then (lights, daylight, auto-exposure).
              const pg = probe.getContext('2d', { willReadFrequently: true });
              pg.drawImage(video, tx, ty, tw, th, 0, 0, 32, 18);
              const d = pg.getImageData(0, 0, 32, 18).data, lum = [];
              for (let i = 0; i < d.length; i += 4) lum.push((0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255);
              lum.sort((x, y) => x - y);
              // Brighten only when even the brighter parts are dim, so a well-lit face isn't washed out.
              const p90 = lum[Math.floor(lum.length * 0.9)];
              gain = p90 < 0.5 ? Math.min(2, 0.7 / Math.max(0.05, p90)) : 1;
            }
            // Search at the box's own resolution: enlarging it made the face finder worse in tests.
            const size = Math.min(round32(Math.max(tw, th)), slow ? 416 : 608);
            const found = await detectIn(c, new faceapi.TinyFaceDetectorOptions({ inputSize: size, scoreThreshold: 0.3 }));
            for (const f of found) {
              const b = f.box;
              const box = new faceapi.Box({ x: b.x + tx, y: b.y + ty, width: b.width, height: b.height });
              const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
              const dup = faces.some((o) => cx > o.box.x && cx < o.box.x + o.box.width && cy > o.box.y && cy < o.box.y + o.box.height);
              if (!dup) faces.push({ box, descriptor: f.descriptor });
            }
          }
        }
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
        if (teachFace) { teach.descs.push(teachFace.descriptor); boxes.push({ box: teachFace.box, color: '#4fc3ff', label: `teaching ${teach.name}` }); }
        if (now > teach.until || teach.descs.length >= 10) finishTeach();
      }

      const accepted = new Map(); // name -> { d, margin, desc, frames }
      for (const f of faces) {
        if (f === teachFace) continue;
        const t = f.track, n = t.descs.length;
        const single = bestTwo(gallery, f.descriptor);
        t.names.push(single.best.name); if (t.names.length > CFG.trackFrames) t.names.shift();
        const avg = n > 1 ? mean(t.descs) : f.descriptor;
        const m = n > 1 ? bestTwo(gallery, avg) : single;
        const steady = t.names.slice(-5).filter((x) => x === m.best.name).length >= 4;
        const ok = n >= 2 && (
          (m.best.d <= CFG.threshold && m.margin >= CFG.margin) ||
          (steady && m.best.d <= CFG.threshold + CFG.steadySlack && m.margin >= CFG.margin + 0.02));
        const w = Math.round(f.box.width);
        boxes.push({ box: f.box, ok, label: `${ok ? '' : '? '}${m.best.name} ${m.best.d.toFixed(2)} · ${w}px · ${n}f` });
        if (ok) {
          const prev = accepted.get(m.best.name);
          if (!prev || m.best.d < prev.d) accepted.set(m.best.name, { d: m.best.d, margin: m.margin, desc: avg, frames: n });
        } else if (n >= 2 && m.best.d <= CFG.threshold + 0.15) noteNearMiss(m, w);
      }

      const confirmed = [...accepted.keys()].filter((n) => now - (lastGreeted.get(n) ?? 0) > CFG.cooldownMs);
      if (confirmed.length) {
        confirmed.forEach((n) => lastGreeted.set(n, now));
        log(`Greeted: ${confirmed.map((n) => `${n} ${accepted.get(n).d.toFixed(2)} (${accepted.get(n).frames} frames)`).join(', ')}`);
        onGreet(confirmed);
      }
      if (CFG.learn && !teach) {
        for (const [n, s] of accepted) if (s.d <= CFG.learnMax && s.margin >= CFG.learnMargin) learn(n, s.desc);
      }
      // Prepare far-away portrait signatures a little at a time (first run after an update):
      // whenever nobody is in view, and every 5th frame otherwise.
      if (pendingLo.length && (!faces.length || frames % 5 === 0)) {
        await enrollLowRes(pendingLo.shift(), freshLo);
        if (!pendingLo.length) log('Far-away portrait signatures ready');
      }

      drawDebug(boxes);
      if (++frames === 20) {
        const fps = 20000 / (performance.now() - fpsT);
        // On a slow device, trade a little range for speed (but never below 320).
        if (CFG.autoSize && !slow && (fps < 1.5 ? ++slowRuns : (slowRuns = 0)) >= 2) {
          slow = true;
          opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.4 });
          log(`Slow device (${fps.toFixed(1)} fps): using smaller face-finder sizes`);
        }
        status(`Ready: ${gallery.size} staff · ${faceapi.tf.getBackend()} · ${fps.toFixed(1)} fps` +
          (pendingLo.length ? ` · preparing far-away signatures (${pendingLo.length} left)` : ''));
        frames = 0; fpsT = performance.now();
      }
      const wait = CFG.frameGapMs - (performance.now() - t0);
      await new Promise((r) => setTimeout(r, Math.max(30, wait)));
    }
  }

  status('Loading face models…');
  await faceapi.tf.ready();
  const models = asset('models');
  await Promise.all([
    faceapi.nets.ssdMobilenetv1.loadFromUri(models),
    faceapi.nets.tinyFaceDetector.loadFromUri(models),
    faceapi.nets.faceLandmark68Net.loadFromUri(models),
    faceapi.nets.faceRecognitionNet.loadFromUri(models),
  ]);
  status('Starting camera…');
  await startCamera();
  const res = await fetch(asset('staff/roster.json'), { cache: 'no-cache' });
  if (!res.ok) throw new Error('staff/roster.json not found');
  const g = await buildGallery(await res.json());
  renderNear();
  status(`Ready: ${gallery.size} staff enrolled · ${faceapi.tf.getBackend()}`);
  await loop(g);
}
