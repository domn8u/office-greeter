# Office greeter

A full-screen web page that watches the office webcam and shows **"Welcome, (first name)"** when a staff member walks up.

- Everything runs in Chrome on the device. Video never leaves the machine and nothing is recorded. The only things it saves (on the device) are face signatures: numbers, never images.
- Faces are matched only against portraits of people listed on <https://leadershipinstitute.org/staff/>, because those people have signed the image and likeness waiver. Nobody else is ever enrolled.
- Faces it doesn't recognize get no greeting.
- The office calendar display ([calendar-display](https://domn8u.github.io/calendar-display/)) uses the same engine (`greeter-core.js`): the calendar stays up until someone is recognized, then the greeting covers it for 20 seconds. This repo's own page is a plain clock screen, handy for testing.

## How it works

1. `scripts/fetch-staff.mjs` reads the /staff page and saves each portrait to `staff/photos/`, with names in `staff/roster.json`. A GitHub Action reruns it every weekday morning, so new hires are added and people who leave are removed.
2. When the page opens, it learns each portrait once (a few minutes the first time, then only new photos) and caches the result in the browser.
3. It then checks the camera as fast as the device allows (the camera panel shows frames per second). A person has to match in 2 of 3 consecutive frames before they are greeted, and the same person isn't greeted again for 10 minutes.

## Settings (add to the URL)

| Option | Default | What it does |
|---|---|---|
| `debug=1` | off | Starts with the camera panel showing. You can also press **D** on the keyboard at any time to show or hide it. |
| `threshold=0.55` | 0.55 | How close a face must be to count as a match. Lower is stricter. |
| `margin=0.04` | 0.04 | The best match must beat the next-closest person by this much, so look-alikes aren't mixed up. |
| `cooldown=600` | 600 | Seconds before the same person is greeted again. |
| `show=20` | 20 | Seconds the greeting stays on screen (this repo's page only; the calendar uses 20). |
| `size=416` | 416 | How hard it looks for faces. 416 sees people a few steps away. 224 is faster but only sees people right up close. Slow devices drop to 320 automatically. |
| `camera=logitech` | first camera | Picks a camera whose name contains this text. |
| `learn=0` | on | Turns off learning from the office camera (below). |

### The camera panel (press D)

Shows the camera, a box around each face with the closest name and its distance (green = accepted, red = not), and a list of **near misses** from the last hour: people who came close but weren't greeted, with their distance and lead over the next-closest person. If someone is missed, press D and read their line. A distance just above 0.55 means the match setting could be a bit more forgiving; a small lead means they look similar to another staff member.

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

Face detection and recognition: [@vladmandic/face-api](https://github.com/vladmandic/face-api) (MIT), vendored in `vendor/` and `models/`.
