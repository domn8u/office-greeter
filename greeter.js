// Office greeter: matches webcam faces against staff portraits, entirely in the browser.
// No video or images leave this device; nothing is recorded.
//
// URL options (e.g. index.html?debug=1&threshold=0.45):
//   debug=1        show camera, face boxes and match distances
//   threshold=0.5  max face distance to count as a match (lower = stricter)
//   cooldown=600   seconds before the same person is greeted again
//   show=7         seconds a greeting stays on screen
//   camera=<text>  pick a camera whose label contains this text
import * as faceapi from './vendor/face-api.esm.js';

const params = new URLSearchParams(location.search);
const CFG = {
  debug: params.get('debug') === '1',
  threshold: parseFloat(params.get('threshold') ?? '0.5'),
  cooldownMs: parseFloat(params.get('cooldown') ?? '600') * 1000,
  showMs: parseFloat(params.get('show') ?? '7') * 1000,
  camera: params.get('camera'),
  confirmFrames: 3,     // same person must match in this many of the last WINDOW frames
  window: 5,
  frameGapMs: 200,
  minFacePx: 60,        // ignore faces this small (people far across the room)
};

const $ = (id) => document.getElementById(id);
const video = $('video');
const status = (msg) => { $('status').textContent = msg; log(msg); };
const log = (msg) => { if (CFG.debug) { const l = $('log'); l.textContent = `${msg}\n${l.textContent}`.slice(0, 4000); } };

// ---------- clock ----------
function tickClock() {
  $('clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
setInterval(tickClock, 10_000); tickClock();

// ---------- enrollment ----------
async function loadRoster() {
  const res = await fetch('staff/roster.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('staff/roster.json not found');
  return res.json();
}

const CACHE_KEY = 'greeter-descriptors-v1';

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
    if (!desc) {
      status(`Learning faces ${i}/${roster.length} (first run only): ${person.name}`);
      try {
        const img = await faceapi.fetchImage(person.photo);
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
  status(`Ready: ${labeled.length} of ${roster.length} staff enrolled`);
  return new faceapi.FaceMatcher(labeled, CFG.threshold);
}

// ---------- camera ----------
async function startCamera() {
  let deviceId;
  if (CFG.camera) {
    await navigator.mediaDevices.getUserMedia({ video: true }).then((s) => s.getTracks().forEach((t) => t.stop()));
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    deviceId = cams.find((c) => c.label.toLowerCase().includes(CFG.camera.toLowerCase()))?.deviceId;
  }
  video.srcObject = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, ...(deviceId && { deviceId: { exact: deviceId } }) },
    audio: false,
  });
  await new Promise((r) => (video.readyState >= 2 ? r() : (video.onloadeddata = r)));
}

// ---------- greeting display ----------
const lastGreeted = new Map(); // name -> timestamp
const onScreen = new Set();
let hideTimer;

function greet(names) {
  for (const n of names) { lastGreeted.set(n, Date.now()); onScreen.add(n); }
  const list = [...onScreen].map((n) => n.split(' ')[0]);
  $('names').textContent = list.length > 1 ? `${list.slice(0, -1).join(', ')} & ${list.at(-1)}` : list[0];
  $('names').classList.toggle('many', list.length > 2);
  $('idle').hidden = true;
  $('greeting').hidden = false;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { onScreen.clear(); $('greeting').hidden = true; $('idle').hidden = false; }, CFG.showMs);
  log(`Greeted: ${names.join(', ')}`);
}

// ---------- recognition loop ----------
const recent = []; // array of Set<name> per frame

async function loop(matcher) {
  const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 });
  const canvas = $('overlay');
  for (;;) {
    const t0 = performance.now();
    let results = [];
    try {
      results = await faceapi.detectAllFaces(video, opts).withFaceLandmarks().withFaceDescriptors();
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
    if (confirmed.length) greet(confirmed);

    if (CFG.debug) drawDebug(canvas, boxes);
    const wait = CFG.frameGapMs - (performance.now() - t0);
    await new Promise((r) => setTimeout(r, Math.max(30, wait)));
  }
}

function drawDebug(canvas, boxes) {
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.lineWidth = 3; ctx.font = '24px sans-serif';
  for (const { box, label } of boxes) {
    ctx.strokeStyle = label.startsWith('unknown') ? '#f55' : '#5f5';
    ctx.strokeRect(box.x, box.y, box.width, box.height);
    ctx.save(); ctx.scale(-1, 1); // text readable on the mirrored canvas
    ctx.fillStyle = ctx.strokeStyle; ctx.fillText(label, -(box.x + box.width), box.y - 6);
    ctx.restore();
  }
}

// Reload once a night to pick up roster changes and clear any memory build-up.
function scheduleNightlyReload() {
  const next = new Date(); next.setHours(3, 0, 0, 0);
  if (next <= new Date()) next.setDate(next.getDate() + 1);
  setTimeout(() => location.reload(), next - new Date());
}

async function main() {
  $('debug').hidden = !CFG.debug;
  try {
    status('Loading face models…');
    await faceapi.tf.ready();
    await Promise.all([
      faceapi.nets.ssdMobilenetv1.loadFromUri('models'),
      faceapi.nets.tinyFaceDetector.loadFromUri('models'),
      faceapi.nets.faceLandmark68Net.loadFromUri('models'),
      faceapi.nets.faceRecognitionNet.loadFromUri('models'),
    ]);
    status('Starting camera…');
    await startCamera();
    const matcher = await buildMatcher(await loadRoster());
    status(`Ready: ${matcher.labeledDescriptors.length} staff enrolled · ${faceapi.tf.getBackend()}`);
    scheduleNightlyReload();
    await loop(matcher);
  } catch (e) {
    status(`Error: ${e.message}. Retrying in 60s.`);
    console.error(e);
    setTimeout(() => location.reload(), 60_000);
  }
}

main();
