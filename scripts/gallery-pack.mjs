// Packs approved portraits from the company's private photo gallery into staff/gallery.bin, encrypted,
// because this repo (and its GitHub Pages site) is public. The greeter unlocks them on a device that
// has opened the page once with #gallery-key=<key> (the part after # is never sent to any server).
//
// Usage:
//   GALLERY_KEY=<key> node scripts/gallery-pack.mjs pack <folder>     folder holds list.json + the photos
//   GALLERY_KEY=<key> node scripts/gallery-pack.mjs unpack <folder>   writes list.json + photos from staff/gallery.bin
//   node scripts/gallery-pack.mjs newkey                              prints a new random key
//
// list.json: [{ "name": "Full Name", "firstName": "First", "file": "full-name.jpg", "from": "where it came from" }]
// One entry per photo; a person may have several. Only add people who have signed the image and
// likeness waiver. To remove someone, unpack, delete their entries and photos, and pack again.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import path from 'node:path';

const BIN = path.resolve('staff/gallery.bin');
const [cmd, dir] = process.argv.slice(2);
const keyBytes = () => {
  const k = Buffer.from(process.env.GALLERY_KEY || '', 'base64url');
  if (k.length !== 32) throw new Error('Set GALLERY_KEY to the 43-character gallery key');
  return k;
};

if (cmd === 'newkey') {
  console.log(randomBytes(32).toString('base64url'));
} else if (cmd === 'pack' && dir) {
  const list = JSON.parse(await readFile(path.join(dir, 'list.json'), 'utf8'));
  const people = [];
  for (const p of list) {
    const jpeg = await readFile(path.join(dir, p.file));
    people.push({ name: p.name, firstName: p.firstName || p.name.split(' ')[0], from: p.from || 'gallery',
      photo: `gallery/${p.file}`, sha: createHash('sha1').update(jpeg).digest('hex').slice(0, 12), jpeg: jpeg.toString('base64') });
  }
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', keyBytes(), iv);
  const body = Buffer.concat([c.update(JSON.stringify({ v: 1, people })), c.final(), c.getAuthTag()]);
  await writeFile(BIN, Buffer.concat([iv, body]));
  console.log(`Packed ${people.length} photos of ${new Set(people.map((p) => p.name)).size} people into ${BIN}`);
} else if (cmd === 'unpack' && dir) {
  const buf = await readFile(BIN);
  const d = createDecipheriv('aes-256-gcm', keyBytes(), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  const { people } = JSON.parse(Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString('utf8'));
  await mkdir(dir, { recursive: true });
  const list = [];
  for (const p of people) {
    const file = path.basename(p.photo);
    await writeFile(path.join(dir, file), Buffer.from(p.jpeg, 'base64'));
    list.push({ name: p.name, firstName: p.firstName, file, from: p.from });
  }
  await writeFile(path.join(dir, 'list.json'), JSON.stringify(list, null, 2) + '\n');
  console.log(`Unpacked ${people.length} photos into ${dir}`);
} else {
  console.log('Usage: node scripts/gallery-pack.mjs pack|unpack <folder> | newkey');
  process.exitCode = 1;
}
