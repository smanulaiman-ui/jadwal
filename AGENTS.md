# AGENTS.md — Jadwal (Islamabad Optimal Meetup Finder)

Rules and context for any AI coding agent (Google Antigravity, Claude Code) working in this repo.
Read this fully before editing. Keep it updated when the architecture changes.
Deferred work, known gaps and ideas live in **`UNFORGET.md`** (one ledger: check it before starting, and add to it rather than leaving TODOs).

## What this is
A static web app (no backend of our own, no build step, no API keys) that finds the **fairest** meetup point
for 2–5 friends on Islamabad's real road network, taking into account **how each friend travels** (car / motorbike / bus / on foot).
Friends can drop pins on one device, or join a **party** from their own phones and share live locations.
It **visualises** two graph-search strategies as a race (the "Find meetup ping" button; in a party it is hidden and "I'm ready" also shows the meetup):

- **One-by-one** (`sequential` in `js/algorithms.js`): full-city Dijkstra from each friend, then
  pick the node minimising the *longest* trip.
- **All-at-once** (`simultaneous`): k Dijkstra frontiers in one shared priority queue; the **first
  node settled by all k friends is the exact minimax point**, so the search stops early.

University group project.
**Presentation is a live demo**, so stability beats new features.

## File map
| File | Role |
|---|---|
| `index.html` | iOS-style layout: full-screen map + glass sheet (party, friends, Find meetup ping, result, road conditions, on the way, settings), place-suggestion pop-up, party dialog, inline SVG icon set (`#i-*`) |
| `css/style.css` | Apple dark-mode system colours, materials (blur), inset grouped lists, iOS switch/segmented/pop-up controls; ≤800px = draggable bottom sheet |
| `js/graph.js` | `RoadGraph` (CSR adjacency, largest strongly-connected component, spatial grid, nearest node/segment), loading order: `data/islamabad_graph.json` → IndexedDB cache → live Overpass download. Prefers `name:en`; graph JSON `version: 2` |
| `js/algorithms.js` | `MinHeap`, `MODES`, `buildCosts(g, hazards, traffic, mode)`, `sequential` / `simultaneous` / `toTarget` (accept one cost array **or one per friend**, plus per-friend start `offsets`), `path`, `directions` |
| `js/conditions.js` | Automatic road conditions: known Islamabad/Rawalpindi hotspots with days/hours → hazards on major roads (no user input) |
| `js/trip.js` | Pure trip rules: ready-up + 2:30 majority countdown, relocation approvals, 5 min rejoin window, offline members, leader hand-over, drift trigger (2 km farther from the spot), automatic member statuses (`memberStatus`, display only, never a rule), state merge |
| `js/drive.js` | Driving view during a party ride: a flat MapLibre map over the Leaflet one that turns with your heading (or north-up), arrow, faded trail, friends' arrival times; falls back to the Leaflet navigation without WebGL |
| `js/tripui.js` | Trip screens: ready-up card, question prompts, leader remove / end trip, turn banner + follow camera |
| `js/party.js` | Party sync over **two** free relays at once: **ntfy.sh** (POST to publish, EventSource to listen, 12 h replay, topic = `jadwal-<4-letter code>`) and `js/relay.js` |
| `js/relay.js` | Backup relay: HiveMQ public MQTT broker over wss. AES-GCM encrypted, topic and key derived from the code (PBKDF2), one retained message per phone (12 h expiry) |
| `js/basemap.js` | OpenFreeMap vector tiles via MapLibre GL (in Leaflet), recoloured to an Apple-Maps-like dark palette, English labels; falls back to OSM raster + CSS dark filter |
| `js/app.js` | All UI: map, pins, `FloodLayer` race animation, per-friend transport, results, conditions, reports, place suggestions, party, ride simulation, GPS navigation, share link, install, wake lock, service worker |
| `sw.js` | Offline: app shell + libraries + viewed tiles only (max 1500). Bump `VERSION` when the shell file list changes |
| `manifest.webmanifest`, `icon.svg`, `icons/` | Installable PWA. Logo = white pin + "ping" ripple on a blue→indigo gradient; PNG 192/512, maskable 512, apple-touch-icon 180 |
| `emulator.html`, `scripts/serve.js`, `start-mobile-test.cmd` | Dev tools: phone-frame emulator, zero-dependency Node server, Windows one-click launcher |
| `scripts/extract_graph.py` | OSMnx + NetworkX → `data/islamabad_graph.json` |
| `tests/test_algorithms.js` | `node tests/test_algorithms.js`: simultaneous == sequential minimax on 30 random cities + 20 mixed car/bus/walk cities |
| `tests/test_trip.js`, `tests/test_party_flow.js` | `node` them: trip rules; three simulated phones with a fake relay and clock (no browser) |
| `UNFORGET.md` | Deferred-work ledger (rated, tagged by release) |

## Hard rules (do not break)
1. **No API keys, no paid services, no build step, no server of our own.** Plain HTML/CSS/JS with classic `<script>` tags.
   Libraries from CDNs: Leaflet 1.9.4 + MapLibre GL 4.7.1 (cdnjs), maplibre-gl-leaflet 0.0.22 (jsDelivr).
   Allowed key-less services: OpenStreetMap/Overpass, OpenFreeMap, ntfy.sh, broker.hivemq.com (encrypted messages only). CARTO basemaps now need a key: do not reintroduce them.
2. **Edge weights are travel time in seconds**, set **only in `buildCosts`**:
   - moto (shown as "Bike"): speed capped at 60 km/h, motorways ×8 (barred), jams `2× + 60 s`, half of a hotspot's and 40% of rush hour's slowdown.
   - car: `length / (speed/3.6)`; bus: main roads (classes 0–4, 7) at min(speed, 20 km/h), side streets walked at 4.8 km/h, start delay 480 s;
     walk: 4.8 km/h everywhere (motorway ×1.5), ignores traffic.
   - hazards: block = `Infinity` (everyone); jam = `3× + 120 s`; checkpoint = `1.5× + 420 s`; congestion = `× factor`; security = `× factor + 20 s`.
   - rush hour multiplies by road class for cars and buses on main roads.
3. **Fairness = minimax** (minimise the longest trip, start delays included), with total trip time as tie-break. Never switch to a centroid/average.
4. **The early stop in `simultaneous` must stay exact**, including with per-friend costs and offsets. After any algorithm change run
   `node tests/test_algorithms.js` and make sure both suites pass.
5. **Pins snap only to `graph.inMain` nodes** (largest strongly-connected component), so one-way roads can never make a friend unreachable.
6. **Islamabad bounds**: `DEFAULT_BBOX = [33.47, 72.93, 33.76, 73.22]` (S, W, N, E), which includes Bahria Town & DHA. Reject pins outside `graph.bbox`.
7. **Venue radius cap** = half the straight-line distance from the *closest* friend to the fair point (minimum 100 m). Exception: in a party, if nothing is within it,
   places up to 1.5 km are offered; a relocation with nothing even there skips the vote.
8. **Offline**: the graph must work with no internet after the first load. Never pre-download tile ranges; cache only viewed tiles. Never cache the party relays.
9. Graph JSON format (shared by Python and JS):
   `nodes: [lat*1e6, lon*1e6, …]`, `segs: [u, v, length_dm, class, speed_kph, oneway(1=u→v only), nameIdx, …]` (stride 7),
   plus `names`, `pois: [lat, lon, kind, name]`, `places: [name, lat, lon]`, `bbox`, `version`.
   Road class codes: 0 motorway, 1 trunk, 2 primary, 3 secondary, 4 tertiary, 5 unclassified, 6 residential, 7 link.
10. **UI is iOS-style**: Apple dark system colours (bg `#000`, cells `#1C1C1E`, blue `#0A84FF`), SVG line icons from the `#i-*` sprite
    (no emoji in UI chrome), sentence-case labels, inset grouped lists. Global icon CSS must not touch Leaflet's SVG renderer
    (`svg:not(.leaflet-zoom-animated)`), or route lines disappear.
11. **Mobile (≤800px)**: `#panel` is a bottom sheet over a full-screen map; position `data-sheet="peek|half|full"` is set only via `setSheet()`.
    Inputs ≥16px (iOS zoom), touch targets ≈44px.
12. Friend colours, in order (iOS system colours): Orange `#FF9F0A`, Pink `#FF375F`, Teal `#64D2FF`, Purple `#BF5AF2`, Green `#30D158`.
    In a party, colour = join order, identical on every phone. Flood animation uses these at 68% brightness, normal blending (never `lighter`).
13. **Party**: every phone computes the meetup itself from the same member list (deterministic); there is no server or host.
    Publish at most every 12 s (`MIN_GAP_MS`), every 30 s during a trip (ntfy.sh allows ~250 messages a day per network).
    Members silent for 3 h expire, except during a trip. Closing the app sends no goodbye: the
    phone saves the party (`jadwal-party`) and rejoins by itself when reopened within 3 h. Keep the local (pins-on-one-device) mode working without the party.
14. **Trip rules** (decided by the user; change only on request): the spot is locked once navigation starts. It moves only
    with approval from all members (silent ones included). After the leader removes someone, everyone is asked to carry on or
    relocate. At trip start every phone drops its controls for a
    loading screen, watches the search race, then flies to its own position (`startShow` in app.js). After any relocation every phone replays the search race, then members vote on places near the new ping
    (90 s or until all online members voted) while they keep driving. All shared actions require `party.connected()` so a
    cut-off phone never acts for the others.
    Until the trip starts a party sees no meetup ping, routes, times or places. At the start the ping is revealed and members
    vote on a nearby place (`pick`) before anyone rides (`holding` in trip.js). When a vote closes every phone shows the result
    animation (`revealWinner` in app.js) in place of a message. Most votes wins, a tie is a coin flip every phone computes
    identically (`tally` in trip.js), no votes means the fair point.
    Shared state travels on the normal member message (`tr`, higher `rev` wins).
15. **Testing on the user's PC**: never run several browsers. At most one headless browser at a time, no GPU, limited
    cores, total CPU/RAM under 80%, closed afterwards. Prefer the Node simulations.

## How to run
```bash
node scripts/serve.js           # or: python -m http.server 8000; then open http://localhost:8000
# phone testing: http://localhost:8000/emulator.html, or Chrome F12 → Ctrl+Shift+M (device mode + Sensors for fake GPS)
node tests/test_algorithms.js   # algorithm correctness
node tests/test_trip.js && node tests/test_party_flow.js   # party trip rules and multi-phone behaviour
node tests/test_drive.js        # driving view: direction and speed maths
pip install osmnx && python scripts/extract_graph.py   # real road data -> data/islamabad_graph.json
```
Opening `index.html` as a `file://` URL will NOT work (fetch + service worker need http).
If `data/islamabad_graph.json` is missing, the app downloads roads from Overpass on first load (~30–90 s) and caches them.
The party works between browsers on localhost; on real phones it needs **https hosting** (see `UNFORGET.md` U-001).

## Debugging
`window.jadwal` exposes `{ state, map, recalc, run, findPing }` in the browser console.
Examples: `jadwal.state.g.mainSize`, `jadwal.state.fast.work`, `jadwal.state.party.list()`, `jadwal.state.activeConds`.

## Status
Done: iOS-style redesign + vector basemap, single "Find meetup ping" race (one-by-one then all-at-once), transport-aware fairness
(car / bus / on foot), automatic road conditions (time-based hotspots + rush hour) with optional manual reports, nearby-place
suggestion pop-up, party mode across phones via ntfy.sh with a HiveMQ backup, live recalculation, simulated group ride (bus wait included) + GPS navigation,
share link, offline mode, installable PWA, phone emulator.

## Roadmap
See `UNFORGET.md` for the rated list. Top items: https hosting for the party (U-001), verifying hotspots (U-002) and real-data
testing (U-003) before the demo; carpool pickup (U-004) next.
