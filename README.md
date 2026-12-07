# Office greeter

A full-screen web page that watches the office webcam and shows **"Welcome, (first name)"** when a staff member walks up.

- Everything runs in Chrome on the device. Video never leaves the machine, and nothing is recorded or saved.
- Faces are matched only against portraits of people listed on <https://leadershipinstitute.org/staff/>, because those people have signed the image and likeness waiver. Nobody else is ever enrolled.
- Faces it doesn't recognize get no greeting. Between greetings the screen shows your Google Calendar (if set) or the clock.

## How it works

1. `scripts/fetch-staff.mjs` reads the /staff page and saves each portrait to `staff/photos/`, with names in `staff/roster.json`. A GitHub Action reruns it every weekday morning, so new hires are added and people who leave are removed.
2. When the page opens, it learns each portrait once (a few minutes the first time, then only new photos) and caches the result in the browser.
3. It then checks the camera as fast as the device allows (the status line shows frames per second). A person has to match in 2 of 3 consecutive frames before they are greeted, and the same person isn't greeted again for 10 minutes.

## Settings (add to the URL)

| Option | Default | What it does |
|---|---|---|
| `debug=1` | off | Shows the camera with face boxes and match scores. Use it while tuning. |
| `threshold=0.5` | 0.5 | How close a face must be to count as a match. Lower is stricter. If it ever greets someone by the wrong name, try 0.45. If it misses people, try 0.55. |
| `cooldown=600` | 600 | Seconds before the same person is greeted again. |
| `show=20` | 20 | Seconds the greeting stays on screen. |
| `calendar=...` | none | A Google Calendar to show between greetings: either a calendar ID (like `you@company.org`) or the embed URL from Google Calendar's "Integrate calendar" settings. The device remembers it, so you only add it once. `calendar=off` removes it. |
| `camera=logitech` | first camera | Picks a camera whose name contains this text. |
| `size=224` | 224 | How hard it looks for faces. 320 or 416 spots people farther away but is slower. 160 is fastest. |

Example: `https://<you>.github.io/office-greeter/?debug=1&threshold=0.45`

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
