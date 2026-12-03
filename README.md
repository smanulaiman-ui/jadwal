# Jadwal — Islamabad Optimal Meetup Finder

Find the **fairest** place for friends across Islamabad to meet (the spot that minimises the *longest* drive)
on the real road network, and watch why the smart algorithm does far less work than the naive one.

**Bahria University Islamabad · ICT · Fall 2026** · Usman Ahmed Sulaiman & Chasmaan Nadeem

## Quick start (5 minutes)

1. **Get the real Islamabad road data** (once, needs internet and Python 3.10+):
   ```bash
   pip install osmnx
   python scripts/extract_graph.py
   ```
   This creates `data/islamabad_graph.json` (roads, cafés/restaurants, sector names).
   *Skip this step and the app will download the roads itself on first load. That's slower but works.*

2. **Run it locally**:
   ```bash
   python -m http.server 8000
   ```
   Open http://localhost:8000. (Double-clicking `index.html` won't work: it needs a local server.)

3. **Use it**: click the map to drop 2–5 friends, then press **▶ Run animation** or **🏁 Race both**.

## Features
- 📍 Drop and drag pins anywhere in Islamabad (incl. Bahria Town & DHA); search sectors, streets and cafés
- 🐢 vs ⚡ **One by One** vs **All at Once** search, animated live on the road network in each friend's colour
- 📊 Live dashboard: road segments checked, % work saved, each person's km/minutes, longest trip
- ⚖️ Fairness = minimise the longest trip (minimax), never a simple average
- ⛔ Roadblocks, 👮 police checkpoints, 🚗 traffic jams and rush-hour presets; routes and the meetup point update instantly
- ☕ Nearby cafés/restaurants, with the radius capped at half the closest friend's distance so the spot stays fair
- 🚘 Simulated group ride with live ETAs and rerouting; 🧭 real GPS navigation with turn-by-turn steps
- 📴 Works offline after the first visit (service worker + IndexedDB); 🔗 share link

## Demo script for the presentation (~3 min)
1. Drop 4 friends: F-6, G-11, I-8, Bahria Town.
2. Press **🏁 Race both**. The slow way floods the whole city 4 times, then the smart way stops as soon as the colours meet. Point at the **work saved %**.
3. Drag one pin and the meetup point slides live.
4. Pick **⛔ Roadblock** and tap a road on someone's route. It reroutes and the meetup point shifts.
5. Set **Rush hour → Always on** and watch the trip times change.
6. Pick a café under **Nearby places → Meet here**.
7. Press **🚘 Simulate group ride**, then drop a 🚗 jam ahead of a car to show it rerouting.
8. Optional: turn on airplane mode and show it still works offline.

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
js/algorithms.js             priority queue + both searches + routes + directions
js/app.js                    map UI, animation, dashboard, incidents, venues, ride
sw.js                        offline support
scripts/extract_graph.py     OSMnx + NetworkX road extraction
tests/test_algorithms.js     correctness test
AGENTS.md / CLAUDE.md        rules for AI coding agents (Antigravity / Claude Code)
```

Road data © OpenStreetMap contributors (ODbL). Map tiles © OpenStreetMap contributors.
