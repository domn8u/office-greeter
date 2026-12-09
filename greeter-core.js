// Face greeting engine, shared by this repo's page and the calendar display.
// Everything runs in the browser: video never leaves the device and nothing is recorded.
//
//   import { startGreeter } from 'https://domn8u.github.io/office-greeter/greeter-core.js';
//   startGreeter({ onGreet: (names) => ..., onStatus: (msg) => ... });
//
// Press D on the keyboard to show or hide the camera panel, which lists recent near misses.
//
// URL options read from the host page's address (e.g. ?debug=1&threshold=0.5):
//   debug=1        start with the camera panel showing
//   threshold=0.55 max face distance to count as a match (lower = stricter)
//   margin=0.04    the best match must beat the next-closest person by at least this much
//   cooldown=600   seconds before the same person is greeted again
//   camera=<text>  pick a camera whose label contains this text
//   size=416       detector input size (multiple of 32). 416 finds faces about 65px wide (a few steps away);
//                  224 is faster but misses anyone not right up close. Drops to 320 by itself on slow devices.
//   learn=0        turn off learning from this camera (see below)
//
// Learning: when someone is recognized with high confidence, a compact face signature from this
// camera is saved for them on this device (up to 5 each). Those match far better than the studio
// portrait, so recognition improves after a few visits. Signatures are only numbers, never images,
// and are dropped automatically when someone leaves /staff.
import * as faceapi from './vendor/face-api.esm.js';

const asset = (p) => new URL(p, import.meta.url).href;   // files live next to this module
const CACHE_KEY = 'greeter-descriptors-v1';   // portrait signatures, keyed by photo + hash
const LEARN_KEY = 'greeter-learned-v1';       // { name: [[...128 numbers], ...] } from this camera
const MAX_LEARNED = 5;

export function readOptions(params = new URLSearchParams(location.search)) {
  return {
    debug: params.get('debug') === '1',
    threshold: parseFloat(params.get('threshold') ?? '0.55'),
    margin: parseFloat(params.get('margin') ?? '0.04'),
    cooldownMs: parseFloat(params.get('cooldown') ?? '600') * 1000,
    camera: params.get('camera'),
    detectorSize: parseInt(params.get('size') ?? '416'),
    autoSize: !params.has('size'),
    learn: params.get('learn') !== '0',
    learnMax: 0.45,     // only learn from matches at least this close...
    learnMargin: 0.1,   // ...and this far ahead of the next-closest person
    confirmFrames: 2,   // same person must match in this many of the last `window` frames
    window: 3,
    frameGapMs: 100,
    minFacePx: 40,      // ignore faces this small (people far across the room)
  };
}

const dist = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); };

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

export async function startGreeter({ onGreet, onStatus = () => {}, options = readOptions() } = {}) {
  const CFG = options;

  // Camera panel. The video must stay rendered (never display:none) or Chrome stops decoding frames.
  const panel = document.createElement('div');
  const HIDDEN = 'position:fixed;right:0;bottom:0;width:320px;opacity:0;pointer-events:none;z-index:-1';
  const SHOWN = 'position:fixed;right:1vw;top:1vh;width:32vw;background:#000d;color:#fff;z-index:1000;font:12px monospace';
  let showPanel = CFG.debug;
  panel.style.cssText = showPanel ? SHOWN : HIDDEN;
  panel.innerHTML = '<div style="position:relative"><video autoplay muted playsinline style="width:100%;display:block;transform:scaleX(-1)"></video>' +
    '<canvas style="position:absolute;inset:0;width:100%;height:100%;transform:scaleX(-1)"></canvas></div>' +
    '<div class="gstat" style="padding:6px 6px 0"></div>' +
    '<pre class="gnear" style="margin:0;padding:6px;white-space:pre-wrap"></pre>' +
    '<pre class="glog" style="margin:0;padding:6px;max-height:20vh;overflow:auto;white-space:pre-wrap;opacity:.7"></pre>';
  document.body.appendChild(panel);
  const video = panel.querySelector('video');
  const canvas = panel.querySelector('canvas');
  const logEl = panel.querySelector('.glog');
  const nearEl = panel.querySelector('.gnear');
  const statEl = panel.querySelector('.gstat');
  addEventListener('keydown', (e) => {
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
  const status = (msg) => { onStatus(msg); statEl.textContent = msg; };

  async function startCamera() {
    let deviceId;
    if (CFG.camera) {
      await navigator.mediaDevices.getUserMedia({ video: true }).then((s) => s.getTracks().forEach((t) => t.stop()));
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      deviceId = cams.find((c) => c.label.toLowerCase().includes(CFG.camera.toLowerCase()))?.deviceId;
    }
    video.srcObject = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, ...(deviceId && { deviceId: { exact: deviceId } }) },
      audio: false,
    });
    await new Promise((r) => (video.readyState >= 2 ? r() : (video.onloadeddata = r)));
  }

  // name -> [portrait signature, ...learned signatures]
  async function buildGallery(roster) {
    const cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    const fresh = {};
    const gallery = new Map();
    const ssd = new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 });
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
      if (desc) gallery.set(person.name, [desc]);
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(fresh)); // also drops people who left

    const learned = JSON.parse(localStorage.getItem(LEARN_KEY) || '{}');
    for (const name of Object.keys(learned)) {
      if (gallery.has(name)) gallery.get(name).push(...learned[name]);
      else delete learned[name];                                 // left /staff
    }
    localStorage.setItem(LEARN_KEY, JSON.stringify(learned));
    return { gallery, learned };
  }

  function learn(gallery, learned, name, desc) {
    const list = (learned[name] ||= []);
    // Skip near-duplicates of what we already have; otherwise keep the newest MAX_LEARNED.
    if (list.some((g) => dist(g, desc) < 0.15)) return;
    list.push(Array.from(desc, (v) => +v.toFixed(4)));
    if (list.length > MAX_LEARNED) list.shift();
    gallery.set(name, [gallery.get(name)[0], ...list]);
    localStorage.setItem(LEARN_KEY, JSON.stringify(learned));
    log(`Learned a new look for ${name} (${list.length}/${MAX_LEARNED})`);
  }

  function drawDebug(boxes) {
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.lineWidth = 3; ctx.font = '20px sans-serif';
    for (const { box, label, ok } of boxes) {
      ctx.strokeStyle = ok ? '#5f5' : '#f55';
      ctx.strokeRect(box.x, box.y, box.width, box.height);
      ctx.save(); ctx.scale(-1, 1); // keep text readable on the mirrored canvas
      ctx.fillStyle = ctx.strokeStyle; ctx.fillText(label, -(box.x + box.width), box.y - 6);
      ctx.restore();
    }
  }

  // Faces that came close but weren't accepted, so a missed greeting can be explained.
  const nearMisses = new Map(); // name -> { d, margin, t }
  function noteNearMiss(m) {
    const prev = nearMisses.get(m.best.name);
    if (!prev || m.best.d < prev.d || Date.now() - prev.t > 60_000)
      nearMisses.set(m.best.name, { d: m.best.d, margin: m.margin, t: Date.now() });
    renderNear();
  }
  function renderNear() {
    const cutoff = Date.now() - 60 * 60_000;
    const rows = [...nearMisses].filter(([, v]) => v.t > cutoff).sort((a, b) => b[1].t - a[1].t).slice(0, 8);
    nearEl.textContent = rows.length
      ? `Near misses (last hour, needs ≤ ${CFG.threshold} and a ${CFG.margin} lead):\n` + rows.map(([n, v]) =>
        `${new Date(v.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}  ${n}  ${v.d.toFixed(2)}  lead ${v.margin.toFixed(2)}`).join('\n')
      : 'No near misses yet.';
  }

  async function loop({ gallery, learned }) {
    let opts = new faceapi.TinyFaceDetectorOptions({ inputSize: CFG.detectorSize, scoreThreshold: 0.5 });
    let slowRuns = 0;
    const lastGreeted = new Map();
    const recent = [];
    let frames = 0, fpsT = performance.now();
    for (;;) {
      const t0 = performance.now();
      let results = [];
      try {
        results = await faceapi.detectAllFaces(video, opts).withFaceLandmarks().withFaceDescriptors();
      } catch (e) { log(`detect error: ${e.message}`); }
      const seen = new Map(); // name -> { d, margin, desc }
      const boxes = [];
      for (const r of results) {
        if (r.detection.box.width < CFG.minFacePx) continue;
        const m = bestTwo(gallery, r.descriptor);
        const ok = m.best.d <= CFG.threshold && m.margin >= CFG.margin;
        boxes.push({ box: r.detection.box, ok, label: `${ok ? '' : '? '}${m.best.name} ${m.best.d.toFixed(2)}` });
        if (ok) seen.set(m.best.name, { d: m.best.d, margin: m.margin, desc: r.descriptor });
        else if (m.best.d <= CFG.threshold + 0.15) noteNearMiss(m);
      }
      recent.push(seen); if (recent.length > CFG.window) recent.shift();

      const now = Date.now();
      const confirmed = [...seen.keys()].filter((n) =>
        recent.filter((s) => s.has(n)).length >= CFG.confirmFrames &&
        now - (lastGreeted.get(n) ?? 0) > CFG.cooldownMs);
      if (confirmed.length) {
        confirmed.forEach((n) => lastGreeted.set(n, now));
        log(`Greeted: ${confirmed.map((n) => `${n} ${seen.get(n).d.toFixed(2)}`).join(', ')}`);
        onGreet(confirmed);
      }
      if (CFG.learn) {
        for (const [n, s] of seen) if (s.d <= CFG.learnMax && s.margin >= CFG.learnMargin) learn(gallery, learned, n, s.desc);
      }

      if (showPanel) drawDebug(boxes);
      if (++frames === 20) {
        const fps = 20000 / (performance.now() - fpsT);
        // On a slow device, trade a little range for speed (but never below 320, which still sees ~85px faces).
        if (CFG.autoSize && opts.inputSize > 320 && (fps < 1.5 ? ++slowRuns : (slowRuns = 0)) >= 2) {
          opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.4 });
          log(`Slow device (${fps.toFixed(1)} fps): switched face finder to size 320`);
        }
        status(`Ready: ${gallery.size} staff · ${faceapi.tf.getBackend()} · ${fps.toFixed(1)} fps · size ${opts.inputSize}`);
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
  status(`Ready: ${g.gallery.size} staff enrolled · ${faceapi.tf.getBackend()}`);
  await loop(g);
}
