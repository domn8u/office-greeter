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
function greet(names) {
  names.forEach((n) => onScreen.add(n));
  const list = [...onScreen].map((n) => n.split(' ')[0]);
  $('names').textContent = list.length > 1 ? `${list.slice(0, -1).join(', ')} & ${list.at(-1)}` : list[0];
  $('names').classList.toggle('many', list.length > 2);
  $('greeting').hidden = false;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { onScreen.clear(); $('greeting').hidden = true; }, showMs);
}

// Reload once a night to pick up roster changes.
const next = new Date(); next.setHours(3, 0, 0, 0);
if (next <= new Date()) next.setDate(next.getDate() + 1);
setTimeout(() => location.reload(), next - new Date());

startGreeter({ onGreet: greet, onStatus: (m) => ($('status').textContent = m) }).catch((e) => {
  $('status').textContent = `Error: ${e.message}. Retrying in 60s.`;
  console.error(e);
  setTimeout(() => location.reload(), 60_000);
});
