# Office greeter

A full-screen web page that watches the office webcam and shows **"Welcome, (first name)"** when a staff member walks up.

- Everything runs in Chrome on the device. Video never leaves the machine and nothing is recorded. The only things it saves (on the device) are face signatures: numbers, never images.
- Faces are matched only against portraits of people listed on <https://leadershipinstitute.org/staff/>, because those people have signed the image and likeness waiver. Nobody else is ever enrolled.
- Faces it doesn't recognize get no greeting.
- The office calendar display ([calendar-display](https://domn8u.github.io/calendar-display/)) uses the same engine (`greeter-core.js`): the calendar stays up until someone is recognized, then the greeting covers it for 20 seconds. This repo's own page is a plain clock screen, handy for testing.

## How it works

1. `scripts/fetch-staff.mjs` reads the /staff page and saves each portrait to `staff/photos/`, with names in `staff/roster.json`. A GitHub Action reruns it every weekday morning, so new hires are added and people who leave are removed.
2. When the page opens, it learns each portrait once (a minute or two the first time, then only new photos) and caches the result in the browser.
3. It then checks the camera as fast as the device allows (the camera panel shows frames per second). It follows each face from frame to frame and averages the last few frames before matching, which cancels out blur and noise. A face must be seen for at least 2 frames before it's greeted, and the same person isn't greeted again for 10 minutes.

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
| `margin=0.1` | 0.1 (faceapi: 0.04) | The best match must beat the next-closest person by this much, so look-alikes aren't mixed up. |
| `cooldown=600` | 600 | Seconds before the same person is greeted again. |
| `show=20` | 20 | Seconds the greeting stays on screen (this repo's page only; the calendar uses 20). |
| `res=1080` | 1080 | Camera resolution to ask for (1080, 720 or 480). Higher sees farther; 720 is lighter on slow devices. |
| `size=640` | 640 (faceapi: 416) | Face-finder size for the whole picture. Slow devices drop to 480 (faceapi: 320) automatically. |
| `zoom=x,y,w,h` | none | Zoom box as fractions of the picture, e.g. `0.6,0.25,0.2,0.3`. Easier to drag it in the camera panel. `zoom=off` clears it. |
| `camera=logitech` | first camera | Picks a camera whose name contains this text. |
| `learn=0` | on | Turns off learning from the office camera (below). |

### The camera panel (press D)

Shows the camera, a box around each face with the closest name and its distance (green = accepted, red = not), and a list of **near misses** from the last hour: people who came close but weren't greeted, with their distance and lead over the next-closest person. If someone is missed, press D and read their line. A distance just above the threshold (0.6) means the match setting could be a bit more forgiving; a small lead means they look similar to another staff member.

### Zooming on a doorway

On its own, the greeter reliably spots faces down to about 45 pixels wide in a 1080p picture (roughly 2–3 metres from a typical webcam). For a doorway farther away, press **D**, then drag a box over the camera picture around where faces appear in the doorway (head height, a bit wider than the door). The box is drawn as a yellow dashed outline and remembered on that device. The greeter then also searches inside the box at the camera's full resolution (brightening it first if the doorway is dim), which finds faces a few metres away. Faces narrower than 30 pixels (48 with face-api) are outlined but never named, because they are too blurry to tell people apart reliably. Keep the box tight: the smaller it is, the farther it can see. **Clear zoom** removes it.

For far-away faces it also prepares a second signature from each portrait, shrunk to doorway size, which matches small faces noticeably better. This happens in the background on first load after an update.

### Teaching it a face (press D)

Studio portraits can look quite different from your webcam's picture: different light, angle and sharpness. If someone isn't recognized, or the name on their box keeps changing, teach it their face:

1. Press **D** to open the camera panel.
2. Type their name in the **Staff name** box and pick it from the list. Only people on /staff are listed.
3. Have them stand where they'll normally be greeted, looking roughly toward the camera, with nobody else in view.
4. Press **Teach this face**. The face being learned is outlined in blue for about 3 seconds.

Teaching again from another angle or in different light adds more (up to 5 per person). Faces taught before the switch to SFace (December 2026) need teaching again. **Forget taught faces** clears everything taught or learned for that name; their portrait is still used. Taught faces are stored only on that device, as numbers, never images.

### Learning from the office camera

Each person starts with one studio portrait, which can look quite different from the office webcam. When someone is recognized with high confidence, the greeter saves a face signature from this camera for them (up to 5 each, only on this device, numbers only, never images). Recognition gets faster and more reliable after a few visits. People who leave /staff are dropped automatically.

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
