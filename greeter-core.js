// Face greeting engine, shared by this repo's page and the calendar display.
// Everything runs in the browser: video never leaves the device and nothing is recorded.
//
//   import { startGreeter } from 'https://domn8u.github.io/office-greeter/greeter-core.js';
//   startGreeter({ onGreet: (names) => ..., onStatus: (msg) => ... });
//
// URL options read from the host page's address (e.g. ?debug=1&threshold=0.45):
//   debug=1        show camera, face boxes and match distances in a corner panel
//   threshold=0.5  max face distance to count as a match (lower = stricter)
//   cooldown=600   seconds before the same person is greeted again
//   camera=<text>  pick a camera whose label contains this text
//   size=224       detector input size (128-608, multiple of 32); bigger finds farther faces but is slower
import * as faceapi from './vendor/face-api.esm.js';

const asset = (p) => new URL(p, import.meta.url).href;   // files live next to this module
const CACHE_KEY = 'greeter-descriptors-v1';

export function readOptions(params = new URLSearchParams(location.search)) {
  return {
    debug: params.get('debug') === '1',
    threshold: parseFloat(params.get('threshold') ?? '0.5'),
    cooldownMs: parseFloat(params.get('cooldown') ?? '600') * 1000,
    camera: params.get('camera'),
    detectorSize: parseInt(params.get('size') ?? '224'),
    confirmFrames: 2,   // same person must match in this many of the last `window` frames
    window: 3,
    frameGapMs: 100,
    minFacePx: 40,      // ignore faces this small (people far across the room)
  };
}

export async function startGreeter({ onGreet, onStatus = () => {}, options = readOptions() } = {}) {
  const CFG = options;

  // Camera panel. The video must stay rendered (never display:none) or Chrome stops decoding frames.
  const panel = document.createElement('div');
  panel.style.cssText = CFG.debug
    ? 'position:fixed;right:1vw;top:1vh;width:32vw;background:#000c;color:#fff;z-index:1000;font:11px monospace'
    : 'position:fixed;right:0;bottom:0;width:320px;opacity:0;pointer-events:none;z-index:-1';
  panel.innerHTML = '<div style="position:relative"><video autoplay muted playsinline style="width:100%;display:block;transform:scaleX(-1)"></video>' +
    '<canvas style="position:absolute;inset:0;width:100%;height:100%;transform:scaleX(-1)"></canvas></div>' +
    '<pre style="margin:0;padding:6px;max-height:30vh;overflow:auto;white-space:pre-wrap"></pre>';
  document.body.appendChild(panel);
  const video = panel.querySelector('video');
  const canvas = panel.querySelector('canvas');
  const logEl = panel.querySelector('pre');

  const log = (msg) => { if (CFG.debug) logEl.textContent = `${msg}\n${logEl.textContent}`.slice(0, 4000); };
  const status = (msg) => { onStatus(msg); log(msg); };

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

  async function buildMatcher(roster) {
    const cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    const fresh = {};
    const labeled = [];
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
      if (desc) labeled.push(new faceapi.LabeledFaceDescriptors(person.name, [new Float32Array(desc)]));
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(fresh)); // also drops people who left
    return new faceapi.FaceMatcher(labeled, CFG.threshold);
  }

  function drawDebug(boxes) {
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.lineWidth = 3; ctx.font = '20px sans-serif';
    for (const { box, label } of boxes) {
      ctx.strokeStyle = label.startsWith('unknown') ? '#f55' : '#5f5';
      ctx.strokeRect(box.x, box.y, box.width, box.height);
      ctx.save(); ctx.scale(-1, 1); // keep text readable on the mirrored canvas
      ctx.fillStyle = ctx.strokeStyle; ctx.fillText(label, -(box.x + box.width), box.y - 6);
      ctx.restore();
    }
  }

  async function loop(matcher) {
    const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: CFG.detectorSize, scoreThreshold: 0.5 });
    const lastGreeted = new Map();
    const recent = [];
    let frames = 0, fpsT = performance.now();
    for (;;) {
      const t0 = performance.now();
      let results = [];
      try {
        // Tiny landmark model: much faster on low-power devices, accurate enough for alignment.
        results = await faceapi.detectAllFaces(video, opts).withFaceLandmarks(true).withFaceDescriptors();
      } catch (e) { log(`detect error: ${e.message}`); }
      const seen = new Set();
      const boxes = [];
      for (const r of results) {
        if (r.detection.box.width < CFG.minFacePx) continue;
        const m = matcher.findBestMatch(r.descriptor);
        boxes.push({ box: r.detection.box, label: `${m.label} ${m.distance.toFixed(2)}` });
        if (m.label !== 'unknown') seen.add(m.label);
      }
      recent.push(seen); if (recent.length > CFG.window) recent.shift();

      const now = Date.now();
      const confirmed = [...seen].filter((n) =>
        recent.filter((s) => s.has(n)).length >= CFG.confirmFrames &&
        now - (lastGreeted.get(n) ?? 0) > CFG.cooldownMs);
      if (confirmed.length) {
        confirmed.forEach((n) => lastGreeted.set(n, now));
        log(`Greeted: ${confirmed.join(', ')}`);
        onGreet(confirmed);
      }

      if (CFG.debug) drawDebug(boxes);
      if (++frames === 20) {
        const fps = 20000 / (performance.now() - fpsT);
        status(`Ready: ${matcher.labeledDescriptors.length} staff · ${faceapi.tf.getBackend()} · ${fps.toFixed(1)} fps`);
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
    faceapi.nets.faceLandmark68TinyNet.loadFromUri(models),
    faceapi.nets.faceRecognitionNet.loadFromUri(models),
  ]);
  status('Starting camera…');
  await startCamera();
  const res = await fetch(asset('staff/roster.json'), { cache: 'no-cache' });
  if (!res.ok) throw new Error('staff/roster.json not found');
  const matcher = await buildMatcher(await res.json());
  status(`Ready: ${matcher.labeledDescriptors.length} staff enrolled · ${faceapi.tf.getBackend()}`);
  await loop(matcher);
}
