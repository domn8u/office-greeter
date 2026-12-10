# Office greeter

A full-screen web page that watches the office webcam and shows **"Welcome, (first name)"** when a staff member walks up.

- Everything runs in Chrome on the device. Video never leaves the machine and nothing is recorded. The only things it saves (on the device) are face signatures: numbers, never images.
- Faces are matched only against portraits of people who have signed the image and likeness waiver: everyone listed on <https://leadershipinstitute.org/staff/>, plus approved portraits from the company's private photo gallery (see [People from the photo gallery](#people-from-the-photo-gallery)). Nobody else is ever enrolled.
- Faces it doesn't recognize get no greeting.
- The office calendar display ([calendar-display](https://domn8u.github.io/calendar-display/)) uses the same engine (`greeter-core.js`): the calendar stays up until someone is recognized, then the greeting covers it for 20 seconds. This repo's own page is a plain clock screen, handy for testing.

## How it works

1. `scripts/fetch-staff.mjs` reads the /staff page and saves each portrait to `staff/photos/`, with names in `staff/roster.json`. A GitHub Action reruns it every weekday morning, so new hires are added and people who leave are removed.
2. When the page opens, it learns each portrait once (a minute or two the first time, then only new photos) and caches the result in the browser.
3. It then checks the camera as fast as the device allows (the camera panel shows frames per second). It follows each face from frame to frame and averages the last few frames before matching, which cancels out blur and noise. Two frames in a row must agree on who it is before anyone is greeted (usually the 3rd frame), and the same person isn't greeted again for 10 minutes.

## Recognizers

The greeter uses **YuNet** to find faces and **SFace** to tell them apart. Both are neural networks from the [OpenCV model zoo](https://github.com/opencv/opencv_zoo), run in the browser with [onnxruntime-web](https://onnxruntime.ai/). It uses the device's graphics chip when Chrome offers one (WebGPU) and checks it gives the same answers as the processor; otherwise it runs on the processor. The camera panel's status line says which (`SFace (GPU)` or `SFace (CPU)`) and the frames per second.

The original recognizer ([face-api.js](https://github.com/vladmandic/face-api)) is still included: add `engine=faceapi` to the URL to use it. It's also used automatically if SFace can't start on a device. Each recognizer keeps its own saved signatures, so faces taught to one need teaching again in the other.

How they compared on the same synthetic doorway test: all 108 portraits enrolled; 35 people shown to the camera as small, blurry, dim and webcam-like faces (5 frames each, 12 conditions); "strangers" are the same faces with that person removed from the roster, standing in for visitors.

| Face width in the camera picture | ~33 px | ~43 px | ~60 px | ~83 px |
|---|---|---|---|---|
| face-api (old settings): greeted correctly | 20% | 70% | 97% | 100% |
| SFace with a zoom box: greeted correctly | 85% | 100% | 100% | 100% |
| SFace, no zoom box: greeted correctly | 38% | 84% | 100% | 100% |

Wrong names given to staff across all 420 tests: 9 with face-api, 0 with SFace (1 without a zoom box). Strangers given a staff member's name: 11.7% with face-api, 1.7% with SFace. Real webcam pictures differ from portraits more than this test can imitate, so teaching faces (below) still helps.

## Settings (add to the URL)

| Option | Default | What it does |
|---|---|---|
| `debug=1` | off | Starts with the camera panel showing. You can also press **D** on the keyboard at any time to show or hide it. |
| `engine=faceapi` | sface | Which recognizer to use: `sface` or `faceapi` (the original). |
| `gpu=0` | on | SFace only: don't use the graphics chip, run on the processor. |
| `threshold=0.6` | 0.6 (faceapi: 0.55) | How close a face must be to count as a match (distance; lower is stricter). For SFace, 0.6 means a similarity of 0.4. |
| `margin=0.12` | 0.12, or 0.15 for faces at least 70 px wide (faceapi: 0.04) | The best match must beat the next-closest person by this much, so look-alikes aren't mixed up. Stricter still for faces that stay in view unrecognized or are in a dark room (see below). |
| `cooldown=600` | 600 | Seconds before the same person is greeted again. |
| `show=20` | 20 | Seconds the greeting stays on screen (this repo's page only; the calendar uses 20). |
| `res=1080` | 1080 | Camera resolution to ask for (1080, 720 or 480). Higher sees farther; 720 is lighter on slow devices. |
| `size=640` | 640 (faceapi: 416) | Face-finder size for the whole picture. Slow devices drop to 480 (faceapi: 320) automatically. |
| `zoom=x,y,w,h` | none | Zoom box as fractions of the picture, e.g. `0.6,0.25,0.2,0.3`. Easier to drag it in the camera panel. `zoom=off` clears it. |
| `camera=logitech` | first camera | Picks a camera whose name contains this text. |
| `learn=0` | on | Turns off learning from the office camera (below). |

### The camera panel (press D)

Shows the camera, a box around each face with the closest name and its distance (green = accepted, red = not), the face's width, how many frames were averaged, how bright the face is (**light**, 0–255) and **strict** when the stricter rule below is in force. Below the picture is a list of **near misses** from the last hour: people who came close but weren't greeted, with their distance, lead over the next-closest person, face size and light, and whether the strict rule applied. If someone is missed, press D and read their line. A distance just above the threshold (0.6) means the match setting could be a bit more forgiving; a small lead means they look similar to another staff member.

### Zooming on a doorway

On its own, the greeter reliably spots faces down to about 45 pixels wide in a 1080p picture (roughly 2–3 metres from a typical webcam). For a doorway farther away, press **D**, then drag a box over the camera picture around where faces appear in the doorway (head height, a bit wider than the door). The box is drawn as a yellow dashed outline and remembered on that device. The greeter then also searches inside the box at the camera's full resolution (brightening it first if the doorway is dim), which finds faces a few metres away. Faces narrower than 30 pixels (48 with face-api) are outlined but never named, because they are too blurry to tell people apart reliably. Keep the box tight: the smaller it is, the farther it can see. **Clear zoom** removes it.

For far-away faces it also prepares a signature from each portrait shrunk to doorway size (see the next section).

### Glasses and far-away faces (automatic)

Most /staff portraits are taken without glasses, and glasses alone can push someone past the match threshold. So besides the portrait itself, the greeter makes three more signatures from every portrait: one with a pair of glasses drawn on, one shrunk to doorway size (small faces match noticeably better), and one with both (with `engine=faceapi`, only the doorway-size one). Nobody has to come by the camera for this. It runs in the background, a little at a time, on the first load after an update, and is then remembered on that device. Until it's finished, the status line says *preparing extra portrait signatures (N left)*. Like everything else, these are kept only as numbers, never images.

How it did on the synthetic doorway test above, with glasses drawn onto the test faces in other shapes, colours and thicknesses than the pair drawn onto portraits (36 people, 9 conditions each):

| Face width in the camera picture | ~43 px | ~60 px | ~83 px |
|---|---|---|---|
| Glasses wearers, portrait signatures only | 56% | 89% | 99% |
| Glasses wearers, with the glasses signatures | 89% | 99% | 100% |

No staff member was given someone else's name either way. Strangers wearing glasses given a staff name: 0% before, 1.9% after, about the same as strangers without glasses (1.7%). Results for people without glasses barely changed.

### Look-alikes, dark rooms and people who stay in view

Wrong names come from look-alikes. When someone's own portrait doesn't match well (a dark room, an unusual angle, or a visitor who isn't on /staff), the closest staff member can come out ahead by a hair. And someone who stays in view gives the greeter a new chance to make that mistake on every frame. The greeter guards against this in four ways:

- The best match must beat the next-closest person by a clear lead: 0.12, or 0.15 for faces at least 70 pixels wide, where a clear lead is easy for the real person.
- Two frames in a row must agree before anyone is greeted.
- A face that has had 15 tries (2–3 seconds) without being recognized, or one in a dark room (face light under 40), must match much more closely: distance 0.5 or less and a 0.2 lead. A face darker than 20 isn't named at all.
- The greeter only learns from faces in decent light, and only when the face is closer to that person's own portrait than to anyone else's. Learned faces that fail this check are removed when the page loads, so an earlier mix-up can't keep repeating.

In a synthetic test, 108 people each stayed in view for 48 frames (about 8 seconds), with their own portrait removed so that they stand in for a visitor or for someone whose portrait doesn't match:

| Light | Given someone else's name before | After |
|---|---|---|
| Normal office (webcam-like) | 4.6% | 0% |
| Dim | 9.3% | 0% |
| Dark room (grainy, smeared by the camera's noise reduction) | 8.3% | 0% |

With their own portraits enrolled, the same people were greeted 99% of the time either way, now on the 3rd frame instead of the 2nd. On the short doorway tests above, the cost falls on the smallest, dimmest faces: at ~43 px, 84% instead of 89% for glasses-wearers and 84% instead of 92% in dim light, with no change at ~60 px and above. Strangers given a name dropped from about 2–3% to 0–0.2%.

Taught faces aren't changed by any of this. If someone is regularly missed in a dim spot, teaching their face there still helps.

### People from the photo gallery

Some people who have signed the waiver aren't on /staff (or not yet), so approved portraits from the company's private photo gallery are added too: staff portraits and the Fall 2026 intern class. Because this repo and its website are public, those photos are stored encrypted in `staff/gallery.bin`, and nobody can see them without the key.

- **Unlocking on a device:** open the greeter or the calendar page once with the key link (`…/#gallery-key=…`, kept privately by the office). The part after `#` is never sent to any server; the page saves the key in that browser and removes it from the address bar. The camera panel log says how many gallery portraits were added, or that they're still locked.
- **Same person, two names:** if a gallery photo is of someone already on /staff under another name (a new surname, a nickname, a spelling difference), the greeter notices that the faces match and greets them by their /staff name, so one face never has two names competing.
- **Adding or removing people:** `GALLERY_KEY=… node scripts/gallery-pack.mjs unpack <folder>` gives the photos and `list.json`; edit them, then `pack <folder>` and commit `staff/gallery.bin`. Interns and others who leave aren't removed automatically.

### Teaching it a face (press D)

Studio portraits can look quite different from your webcam's picture: different light, angle and sharpness. If someone isn't recognized, or the name on their box keeps changing, teach it their face:

1. Press **D** to open the camera panel.
2. Type their name in the **Staff name** box and pick it from the list. Only people on /staff are listed.
3. Have them stand where they'll normally be greeted, looking roughly toward the camera, with nobody else in view.
4. Press **Teach this face**. The face being learned is outlined in blue for about 3 seconds.

Teaching again from another angle or in different light adds more (up to 5 per person). Faces taught before the switch to SFace (December 2026) need teaching again. **Forget taught faces** clears everything taught or learned for that name; their portrait is still used. Taught faces are stored only on that device, as numbers, never images.

### Learning from the office camera

Each person starts with one studio portrait, which can look quite different from the office webcam. When someone is recognized with high confidence in decent light, and the face is closer to their own portrait than to anyone else's, the greeter saves a face signature from this camera for them (up to 5 each, only on this device, numbers only, never images). Recognition gets faster and more reliable after a few visits. People who leave /staff are dropped automatically. Learned faces were cleared once on 10 December 2026, when the look-alike safeguards above arrived, in case a mix-up had already been learned; they're relearned on their own. Taught faces were kept.

## Chromebook setup

1. Plug in the webcam at about face height near the entrance, facing people as they walk in. Even lighting on faces helps more than a better camera does.
2. Open the page in Chrome and allow camera access when asked.
3. Chrome menu → **Cast, save, and share → Install page as app** (or **Create shortcut**, ticking "Open as window"). Launch it from the shelf and press the full-screen key.
4. **Settings → System preferences → Power**: set the screen to stay on while plugged in.
5. To open it automatically after a restart, set **Chrome Settings → On startup → Open a specific page** to the greeter URL. On a managed Chromebook, an admin can also run it as a kiosk app from the Google Admin console.

## Running the roster script by hand

```
npm ci
npm run roster
```

To leave someone out even though they appear on /staff, add their full name to `staff/overrides.json`:

```json
{ "exclude": ["Full Name"] }
```

## Credits

- YuNet face finder (MIT) and SFace face recognizer (Apache 2.0) from the [OpenCV model zoo](https://github.com/opencv/opencv_zoo), in `models/` (see `models/README.md`).
- [onnxruntime-web](https://github.com/microsoft/onnxruntime) (MIT), in `vendor/ort/`.
- [@vladmandic/face-api](https://github.com/vladmandic/face-api) (MIT), the fallback recognizer, in `vendor/` and `models/`.
