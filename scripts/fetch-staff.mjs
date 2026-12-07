// Builds staff/roster.json and staff/photos/* from the public /staff page.
// Only people listed on /staff are used: they have signed the image and likeness waiver.
//
// Usage: node scripts/fetch-staff.mjs [--html saved-page.html]
//   --html  parse a saved copy of the page instead of downloading it (handy for testing)
//
// staff/overrides.json (optional): { "exclude": ["Full Name", ...] }

import { load } from 'cheerio';
import { mkdir, readFile, writeFile, readdir, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const STAFF_URL = 'https://leadershipinstitute.org/staff/';
const OUT_DIR = path.resolve('staff');
const PHOTO_DIR = path.join(OUT_DIR, 'photos');
const UA = 'Mozilla/5.0 (compatible; office-greeter-roster/1.0)';

const GENERIC_ALT = /^(staff image|image|photo|headshot|portrait|placeholder)?$/i;
// Section headings near banner photos (e.g. "Our People") are not people.
const SECTION_WORDS = /\b(our|people|staff|leadership|team|board|directors|meet)\b/i;
const NAME_LIKE = /^[A-Z][A-Za-z'’.\-]+(?:\s+[A-Z][A-Za-z'’.\-]*){1,4}$/;

function slug(s) {
  return s.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/\s+/g, '-');
}

function pickSrc($img) {
  const cands = [
    $img.attr('data-src'), $img.attr('data-lazy-src'), $img.attr('data-original'),
    largestFromSrcset($img.attr('data-srcset') || $img.attr('srcset')), $img.attr('src'),
  ];
  return cands.find((s) => s && !s.startsWith('data:'));
}

function largestFromSrcset(srcset) {
  if (!srcset) return undefined;
  const parts = srcset.split(',').map((p) => p.trim().split(/\s+/));
  parts.sort((a, b) => (parseInt(b[1]) || 0) - (parseInt(a[1]) || 0));
  return parts[0]?.[0];
}

// Finds the person's name for an <img>: a meaningful alt, otherwise the first
// name-like heading/strong/link text inside the nearest card-sized ancestor.
function findName($, img) {
  const alt = ($(img).attr('alt') || '').trim();
  if (!GENERIC_ALT.test(alt) && NAME_LIKE.test(alt)) return alt;
  let node = $(img).parent();
  for (let depth = 0; depth < 5 && node.length; depth++, node = node.parent()) {
    if (node.find('img').length > 1) break; // walked out of this person's card
    const texts = node.find('h1,h2,h3,h4,h5,h6,strong,b,a,[class*=name],[class*=title]')
      .map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get();
    const hit = texts.find((t) => NAME_LIKE.test(t));
    if (hit) return hit;
  }
  return null;
}

async function main() {
  const htmlArg = process.argv.indexOf('--html');
  const html = htmlArg > -1
    ? await readFile(process.argv[htmlArg + 1], 'utf8')
    : await (await fetch(STAFF_URL, { headers: { 'User-Agent': UA } })).text();
  const $ = load(html);

  let overrides = { exclude: [] };
  try { overrides = { exclude: [], ...JSON.parse(await readFile(path.join(OUT_DIR, 'overrides.json'), 'utf8')) }; } catch {}
  const excluded = new Set(overrides.exclude.map((n) => n.toLowerCase()));

  const people = new Map();
  $('img').each((_, img) => {
    const src = pickSrc($(img));
    if (!src || /logo|icon|\.svg(\?|$)/i.test(src)) return;
    const name = findName($, img);
    if (!name || SECTION_WORDS.test(name) || excluded.has(name.toLowerCase()) || people.has(name)) return;
    people.set(name, new URL(src, STAFF_URL).href);
  });

  if (people.size < 10) {
    console.error(`Only found ${people.size} people; the page layout may have changed. Not touching the roster.`);
    console.error([...people.keys()].join(', '));
    process.exit(1);
  }

  await mkdir(PHOTO_DIR, { recursive: true });
  const roster = [];
  for (const [name, url] of people) {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!res.ok) { console.warn(`skip ${name}: photo ${res.status}`); continue; }
    const buf = Buffer.from(await res.arrayBuffer());
    const ext = (path.extname(new URL(url).pathname) || '.jpg').toLowerCase();
    const file = `${slug(name)}${ext}`;
    await writeFile(path.join(PHOTO_DIR, file), buf);
    roster.push({ name, firstName: name.split(' ')[0], photo: `staff/photos/${file}`,
      sha: createHash('sha1').update(buf).digest('hex').slice(0, 12) });
  }

  // Remove photos of people no longer on /staff.
  const keep = new Set(roster.map((r) => path.basename(r.photo)));
  for (const f of await readdir(PHOTO_DIR)) if (!keep.has(f)) await unlink(path.join(PHOTO_DIR, f));

  roster.sort((a, b) => a.name.localeCompare(b.name));
  await writeFile(path.join(OUT_DIR, 'roster.json'), JSON.stringify(roster, null, 2) + '\n');
  console.log(`Roster: ${roster.length} people with photos.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
