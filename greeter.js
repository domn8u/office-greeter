// Standalone greeter page: clock and "Welcome" until someone is recognized.
// The calendar display (domn8u/calendar-display) uses the same engine in greeter-core.js.
// Extra URL option here: show=20 (seconds a greeting stays on screen). See greeter-core.js for the rest.
import { startGreeter } from './greeter-core.js';

const $ = (id) => document.getElementById(id);
const showMs = parseFloat(new URLSearchParams(location.search).get('show') ?? '20') * 1000;

function tickClock() { $('clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
setInterval(tickClock, 10_000); tickClock();

const onScreen = new Set();
let hideTimer;
const box = $('greeting'), line = box.querySelector('.line');

// Keep "Welcome, Name" on one line: shrink it to fit the screen, and wrap only if it's still too long.
function fitLine() {
  line.classList.remove('wrap'); line.style.fontSize = '';
  const max = innerWidth * 0.9, w = line.offsetWidth;
  if (w <= max) return;
  const base = parseFloat(getComputedStyle(line).fontSize);
  line.style.fontSize = `${Math.max(40, base * 0.4, base * max / w)}px`;
  if (line.offsetWidth > max) line.classList.add('wrap');
}
const replay = (el) => { el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; };

document.fonts.load('italic 400 100px Lora').catch(() => {});   // so the first greeting measures right
async function greet(names) {
  await document.fonts.load('italic 400 100px Lora').catch(() => {});
  names.forEach((n) => onScreen.add(n));
  const list = [...onScreen].map((n) => n.split(' ')[0]);
  $('names').textContent = list.length > 1 ? `${list.slice(0, -1).join(', ')} & ${list.at(-1)}` : list[0];
  const showing = !box.hidden && box.classList.contains('in');
  box.hidden = false;
  fitLine();
  if (showing) replay($('names'));   // someone else arrived: bring the names in again
  else { box.classList.remove('in', 'out'); void box.offsetWidth; box.classList.add('in'); }
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { onScreen.clear(); box.classList.remove('in'); box.classList.add('out'); }, showMs);
}
box.addEventListener('animationend', (e) => {
  if (e.target === box && box.classList.contains('out')) { box.hidden = true; box.classList.remove('out'); }
});

// Reload once a night to pick up roster changes.
const next = new Date(); next.setHours(3, 0, 0, 0);
if (next <= new Date()) next.setDate(next.getDate() + 1);
setTimeout(() => location.reload(), next - new Date());

startGreeter({ onGreet: greet, onStatus: (m) => ($('status').textContent = m) }).catch((e) => {
  $('status').textContent = `Error: ${e.message}. Retrying in 60s.`;
  console.error(e);
  setTimeout(() => location.reload(), 60_000);
});
