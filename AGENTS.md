# AGENTS.md — Jadwal (Islamabad Optimal Meetup Finder)

Rules and context for any AI coding agent (Google Antigravity, Claude Code) working in this repo.
Read this fully before editing. Keep it updated when the architecture changes.

## What this is
A static web app (no backend, no build step, no API keys) that finds the **fairest** meetup point
for 2–5 friends on Islamabad's real road network and **visualises** two graph-search strategies:

- **One by One** (`sequential` in `js/algorithms.js`): full-city Dijkstra from each friend, then
  pick the node minimising the *longest* trip.
- **All at Once** (`simultaneous`): k Dijkstra frontiers in one shared priority queue; the **first
  node settled by all k friends is the exact minimax point**, so the search stops early.

University ICT project (Bahria University, Fall 2026) by Usman Ahmed Sulaiman & Chasmaan Nadeem.
**Presentation is a live demo**, so stability beats new features.

## File map
| File | Role |
|---|---|
| `index.html` | Layout: control panel (6 numbered cards) + map |
| `css/style.css` | Dark theme, mobile bottom-sheet layout (≤800px) |
| `js/graph.js` | `RoadGraph` (CSR adjacency, largest strongly-connected component, spatial grid, nearest node/segment), loading order: `data/islamabad_graph.json` → IndexedDB cache → live Overpass download |
| `js/algorithms.js` | `MinHeap`, `buildCosts` (travel-time weights + hazards + rush hour), `sequential`, `simultaneous`, `toTarget`, `path`, `directions` |
| `js/app.js` | All UI: Leaflet map, pins, `FloodLayer` canvas animation, dashboard, incidents, venues, ride simulation, GPS navigation, share link, service-worker registration |
| `sw.js` | Offline: app shell + graph cache, viewed tiles only (max 1500) |
| `scripts/extract_graph.py` | OSMnx + NetworkX → `data/islamabad_graph.json` |
| `tests/test_algorithms.js` | `node tests/test_algorithms.js`: proves simultaneous == sequential minimax on 30 random cities |

## Hard rules (do not break)
1. **No API keys, no paid services, no build step.** Plain HTML/CSS/JS with classic `<script>` tags; Leaflet 1.9.4 from cdnjs.
2. **Edge weights are travel time in seconds**: `length / (speed/3.6)`, then hazards:
   block = `Infinity`; jam = `3× + 120 s`; checkpoint = `1.5× + 420 s`; rush hour multiplies by road class.
   Change these only in `buildCosts`.
3. **Fairness = minimax** (minimise the longest trip), with total trip time as tie-break. Never switch to a geometric average/centroid.
4. **The early stop in `simultaneous` must stay exact.** After any change to the algorithms, run
   `node tests/test_algorithms.js` and make sure it passes.
5. **Pins snap only to `graph.inMain` nodes** (largest strongly-connected component), so one-way roads can never make a friend unreachable.
6. **Islamabad bounds**: `DEFAULT_BBOX = [33.47, 72.93, 33.76, 73.22]` (S, W, N, E), which includes Bahria Town & DHA. Reject pins outside `graph.bbox`.
7. **Venue radius cap** = half the straight-line distance from the *closest* friend to the fair point (minimum 100 m).
8. **Offline**: the graph must work with no internet after the first load. Do not pre-download tile ranges (OSM/CARTO policy); cache only viewed tiles.
9. Graph JSON format (shared by Python and JS):
   `nodes: [lat*1e6, lon*1e6, …]`, `segs: [u, v, length_dm, class, speed_kph, oneway(1=u→v only), nameIdx, …]` (stride 7),
   plus `names`, `pois: [lat, lon, kind, name]`, `places: [name, lat, lon]`, `bbox`.
   Road class codes: 0 motorway, 1 trunk, 2 primary, 3 secondary, 4 tertiary, 5 unclassified, 6 residential, 7 link.
10. Friend colours, in order: Gold `#FFC83D`, Pink `#FF4FA3`, Cyan `#22D3EE`, Purple `#A78BFA`, Green `#4ADE80`.

## How to run
```bash
python -m http.server 8000      # then open http://localhost:8000
node tests/test_algorithms.js   # algorithm correctness
pip install osmnx && python scripts/extract_graph.py   # real road data -> data/islamabad_graph.json
```
Opening `index.html` as a `file://` URL will NOT work (fetch + service worker need http).
If `data/islamabad_graph.json` is missing, the app downloads roads from Overpass on first load (~30–90 s) and caches them.

## Debugging
`window.jadwal` exposes `{ state, map, recalc, run }` in the browser console.
Example: `jadwal.state.g.mainSize`, `jadwal.state.fast.work`, `jadwal.state.slow.work`.

## Status
Done: map + pins + search, both algorithms + flood animation + race mode, live dashboard + comparison bars,
live recalculation on drag, roadblocks/police/jams + rush hour, venues with fair radius cap, simulated group ride
with live ETAs + mid-ride rerouting, real GPS "Navigate me" with off-route rerouting + directions, share link, offline mode, mobile layout.

## Roadmap (next tasks, in priority order)
1. **Verify on real data**: run the Python script, then test with friends in F-6, G-11, I-8, Bahria Town. Check one-way roads,
   Expressway / Srinagar Highway speeds, and that the animation stays smooth (if slow, try `--no-residential`).
2. **Transport-aware fairness** (in the proposal): per-friend toggle "has ride / no ride".
   Suggested rule: a no-ride friend gets their travel time weighted ×1.5 for minimax, *or* is paired with the driver whose route
   passes closest to them (pickup = nearest node on that driver's route; the driver's route becomes driver→pickup→meet).
   Metrobus stations can come from OSM `public_transport=station` + `route=bus` in the Python script.
3. **Live group tracking across phones** needs a realtime backend (Firebase Realtime DB or Supabase, free tier).
   This is the ONLY feature that needs a server. Keep it optional so the static demo still works without it.
4. Presentation polish: an "Explain" overlay that walks through the algorithm step by step.
