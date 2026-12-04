# Jadwal — Islamabad Optimal Meetup Finder

Find the **fairest** place for friends across Islamabad to meet (the spot that minimises the *longest* drive)
on the real road network, and watch why the smart algorithm does far less work than the naive one.

**Bahria University Islamabad · ICT · Fall 2026** · Usman Ahmed Sulaiman & Chasmaan Nadeem

## Party trips
- Everyone taps **I'm ready**; if more than half are ready, navigation starts after 2:30.
- The meetup spot locks and each phone gets turn-by-turn directions.
- Drifting far away asks to move the meetup; it moves only if everyone agrees.
- The party leader can remove members and end the trip; leadership passes on if the leader is offline too long.

## Quick start (5 minutes)

1. **Get the real Islamabad road data** (once, needs internet and Python 3.10+):
   ```bash
   pip install osmnx
   python scripts/extract_graph.py
   ```
   This creates `data/islamabad_graph.json` (roads, cafés/restaurants, sector names).
   *Skip this step and the app will download the roads itself on first load. That's slower but works.*

2. **Run it locally** (Node.js *or* Python):
   ```bash
   node scripts/serve.js            # or: python -m http.server 8000
   ```
   Open http://localhost:8000. (Double-clicking `index.html` won't work: it needs a local server.)
   On Windows you can just double-click **`start-mobile-test.cmd`**.

3. **Use it**: click the map to drop 2–5 friends (tap *Car / Bike / Bus / On foot* to set how each one travels), then press
   **Find Meetup Ping**. Or tap **Start a Party** and send the invite link, so everyone adds themselves from their own phone.

## Features
- 📍 Drop and drag pins anywhere in Islamabad (incl. Bahria Town & DHA); search sectors, streets and cafés
- 👥 **Party mode**: friends join with a link from their own phones and share live locations; the meetup point recalculates
  every time someone joins or moves (free ntfy.sh and HiveMQ relays, no account, no key)
- 🚗🚌🚶 **Considerate routing**: each friend travels by car, motorbike, bus (incl. ~8 min wait, walking to the main road) or on foot,
  and the fair point accounts for it
- 🏁 **Find Meetup Ping** races the two searches on the map: *one-by-one* (each friend's whole-city search, shown one at a time)
  then *all-at-once* (every friend's search together, stopping as soon as they meet)
- ⚖️ Fairness = minimise the longest trip (minimax), never a simple average
- 🚦 **Automatic road conditions**: known Islamabad/Rawalpindi hotspots (Faizabad, Zero Point, Khanna Pul, Red Zone pickets,
  Friday prayers at Faisal Mosque, …) switch on by day and time, plus rush hour. Manual reports are optional.
- ☕ Nearby cafés and restaurants pop up as suggestions once the ping is found, capped so the spot stays fair
- 🚘 Simulated group ride with live ETAs and rerouting; 🧭 real GPS navigation with turn-by-turn steps
- 🗺️ Clean vector map (OpenFreeMap) with English labels; iOS-style interface
- 📴 Works offline after the first visit; installable as a phone app

## Mobile app
Jadwal is an installable **Progressive Web App**: the same code runs as a phone app, no app store or build step.
- **Install on Android (Chrome):** open the site → tap **📲 Install app** in the panel footer (or menu ⋮ → *Install app*).
- **Install on iPhone (Safari):** open the site → Share ⬆️ → *Add to Home Screen*.
- On phones the panel is a **bottom sheet**: drag the handle (or tap it) between peek / half / full.
  It drops to *peek* automatically while an animation plays so the map stays visible.
- Phone extras: native share sheet for the share link, screen stays on during a ride or navigation,
  a buzz when GPS navigation reroutes, home-screen icons, and notch / safe-area support.

Installing on a real phone needs **https** (GitHub Pages, Netlify, …). Over plain `http://<your-PC-IP>:8000`
the app opens on a phone on the same Wi-Fi, but GPS, offline mode and *Install* are blocked by the browser.

## Testing on a phone (emulate on your PC)
1. **Phone emulator page** (quick look at several phones): double-click `start-mobile-test.cmd`, or run
   `node scripts/serve.js` and open http://localhost:8000/emulator.html. Pick a device, rotate, pop out.
2. **Chrome device mode** (real touch, GPS and offline): open http://localhost:8000, press **F12**, then
   **Ctrl+Shift+M**. Pick a phone at the top. Useful extras:
   - *⋮ → More tools → Sensors → Location*: fake a GPS position (e.g. 33.6844, 73.0479) to test 🧭 Navigate me.
   - *Network → Offline*: check pathfinding still works with no internet.
   - *Application → Manifest*: confirms the app is installable and shows the icons.
3. **Full Android emulator** (optional, ~10 GB): Android Studio → Device Manager → create a Pixel →
   open `http://10.0.2.2:8000` in its Chrome (`10.0.2.2` is your PC as seen from the emulator).

## Demo script for the presentation (~3 min)
1. Drop 4 friends: F-6, G-11, I-8, Bahria Town. Set one to **Bus** and one to **On foot**.
2. Press **Find Meetup Ping**. One-by-one floods the city once per friend, then all-at-once stops as soon as the colours meet.
   Open **How it was found** to show the work saved.
3. Switch the walker back to **Car** and watch the ping move: transport changes what "fair" means.
4. Drag one pin and the ping slides live.
5. Open **Road Conditions**: hotspots are applied automatically. Set *Traffic → Worst case* and watch trip times change.
6. Pick a café from the **Places to Meet** pop-up.
7. Press **Simulate Group Ride**, then *Report a Problem → Road closed* ahead of a car to show it rerouting.
8. Party: on two phones, **Start a Party** → **Invite** → join on the other phone (needs the https site, see below).
9. Optional: turn on airplane mode and show it still works offline.

## Deploy free on GitHub Pages
1. Create a GitHub repo and push this folder, **including `data/islamabad_graph.json`**.
2. Repo → Settings → Pages → Source: *Deploy from a branch* → `main` / root → Save.
3. Your app goes live at `https://<username>.github.io/<repo>/` within a minute or two.

(Cloudflare Pages, Netlify and Vercel also work: drag-and-drop the folder, no build command.)

## How the algorithm works
Each road segment has a cost in **seconds** (length ÷ speed, adjusted for incidents and traffic).

- **One by One**: run Dijkstra's algorithm over the *entire* city from friend 1, then friend 2, and so on.
  Then check every intersection and keep the one whose longest trip is smallest.
- **All at Once**: start all friends' searches together in **one priority queue**, always expanding the closest
  frontier next. The first intersection that *every* friend has reached is the answer.
  Searches pop in increasing travel time, so when the last friend reaches node *v* at time *D*, no other node can have
  a longest trip under *D* (it would have been completed earlier). That makes the early stop **exact, not an approximation**.

`node tests/test_algorithms.js` checks this on 30 random cities: both methods always give the same fair answer.

## Project structure
```
index.html, css/, js/        the web app (no build step, no API keys)
js/graph.js                  road graph, connectivity, nearest-road lookup, data loading
js/algorithms.js             priority queue + both searches (per-friend transport) + routes + directions
js/conditions.js             automatic road conditions (time-based hotspots)
js/relay.js                  backup party relay: encrypted messages over HiveMQ
js/party.js                  party mode: live locations between phones via ntfy.sh + the backup
js/basemap.js                vector map (OpenFreeMap + MapLibre) with raster fallback
js/app.js                    map UI, race animation, results, conditions, places, party, ride, navigation
sw.js                        offline support
manifest.webmanifest, icons/ installable phone app (PWA) metadata and home-screen icons
emulator.html                phone-frame preview for testing on a PC (dev tool)
scripts/serve.js             zero-dependency Node dev server (prints the Wi-Fi address for phones)
start-mobile-test.cmd        Windows one-click: start server + open the emulator
scripts/extract_graph.py     OSMnx + NetworkX road extraction
tests/test_algorithms.js     correctness test
AGENTS.md / CLAUDE.md        rules for AI coding agents (Antigravity / Claude Code)
UNFORGET.md                  deferred work, rated and tagged by release
```

Road data © OpenStreetMap contributors (ODbL). Map © OpenFreeMap / OpenMapTiles / OpenStreetMap contributors.
Party messages are relayed by ntfy.sh and, as a backup, HiveMQ's public MQTT broker (both free). HiveMQ messages are encrypted. Party codes are 4 random letters, so they can be guessed; messages expire after 12 hours.
