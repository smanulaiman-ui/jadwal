# UNFORGET — deferred work ledger
Ratings: Urgency / Fix-risk (risk of fixing) / Leave-risk (risk of NOT fixing): H M L · Effort: S (<1h) M (<1 day) L (more)
Release: the release/milestone tag it must land in, or `backlog`. `demo` = the live ICT presentation.

## Open
| ID | Added | Type | Item | Where | Urg | Fix-risk | Leave-risk | Effort | Release |
|----|-------|------|------|-------|-----|----------|------------|--------|---------|
| U-002 | 2026-12-03 | audit | Verify the hotspot coordinates, radii and hours on the real map | js/conditions.js | M | L | M | S | demo |
| U-003 | 2026-12-03 | plan | Test on real data with friends in F-6, G-11, I-8, Bahria Town (AGENTS roadmap #1) | whole app | M | L | M | M | demo |
| U-004 | 2026-12-03 | plan | Carpool pickup: a driver collects a no-ride friend (driver → pickup → meet) | js/algorithms.js, js/app.js | M | M | L | M | v3 |
| U-005 | 2026-12-03 | bug | Walkers must follow one-way streets (the graph only has legal driving directions), so walking times run slightly long | js/graph.js adjacency, buildCosts | L | M | L | M | backlog |
| U-006 | 2026-12-03 | idea | Bus mode is a speed model, not real routes: add Metrobus / bus stops from OSM | scripts/extract_graph.py, buildCosts | L | M | L | L | backlog |
| U-007 | 2026-12-03 | audit | Party privacy and limits: anyone with the code can read locations; ntfy.sh rate limits (≈1 update per 12 s per phone) | js/party.js | L | M | M | M | backlog |
| U-008 | 2026-12-03 | spill | Only the first 5 party members with a location get pins; a 6th is silently left out | js/app.js onPartyChange | L | L | L | S | backlog |
| U-009 | 2026-12-03 | plan | "Explain" overlay that walks through the algorithm step by step (AGENTS roadmap #4) | js/app.js | L | L | L | M | backlog |
| U-012 | 2026-12-05 | audit | Free relay allows ~250 messages a day per network: long trips or many phones on one Wi-Fi can exhaust it | js/party.js | H | M | H | M | demo |
| U-013 | 2026-12-05 | audit | Test a party trip on real phones with real GPS and the real ntfy.sh relay (only simulated so far) | whole app | H | L | H | S | demo |
| U-014 | 2026-12-05 | plan | Trip does not end by itself when everyone has arrived; only the leader can end it | js/tripui.js | L | L | L | S | backlog |
| U-015 | 2026-12-05 | audit | Confirm choices made while building: leader who presses Leave hands over after 5 min; a relocation goes to the fair point | js/trip.js, js/tripui.js | M | L | L | S | demo |
| U-016 | 2026-12-05 | audit | 4-letter party codes (about 280,000) can be guessed on the public relay, exposing live locations; lengthen before real-world use | js/party.js newCode | L | L | M | S | backlog |
| U-018 | 2026-12-05 | audit | Two relays: test on real phones (leave and return to the app, one relay blocked). Phones that each reach only a different relay cannot see each other | js/relay.js, js/party.js | H | L | H | S | demo |
| U-020 | 2026-12-06 | plan | Automatic traffic: the map shows road conditions for the user's current time (e.g. Faizabad packed at 9 am). Basic version exists; check and extend the time patterns | js/conditions.js, js/app.js renderConditions | M | L | M | M | demo |
| U-021 | 2026-12-06 | plan | Next session: work on animations and movement (user will say what to change) | js/app.js, js/drive.js, js/tripui.js, css/style.css | H | M | L | M | demo |

- U-021 (2026-12-06, pushed in cb349d9): reveal and vote animations, sheet and UI animations, relocation loading screen done; driving view, race and camera movement still to do. Preview the reveal in the console: `jadwal.revealWinner({places:[{key:'a',name:'Cafe One',lat:0,lon:0,voters:['x','y']},{key:'b',name:'Cafe Two',lat:0,lon:0,voters:['z']}],winner:'a',tied:false,button:"I'm ready",autoMs:20000},()=>console.log('go'))`. Not yet seen on a real phone.
- U-020: already in the app: with Traffic on Automatic, `conditions.js` picks hotspots by the phone's day and time, tints them on the map, slows routes, and refreshes every 5 minutes. Faizabad is Mon-Fri 8-10 am and 4-7:30 pm, so it does not show at weekends. Left to do: verify real hours and days per road (with U-002), add more roads, weekend patterns, maybe a "show conditions at another time" preview for the demo.
- U-002: hotspot centres are approximate (Faizabad, Zero Point, Peshawar Mor, Khanna Pul, Koral, Committee Chowk, Blue Area, Faisal Mosque on Fridays, Red Zone, Serena). There is no free, key-less live-traffic feed, so these stand in for one.

## Done
| ID | Closed | Item | How |
|----|--------|------|-----|
| U-010 | 2026-12-05 | Party ready-up, majority countdown, locked spot and navigation | Built (branch feature/party-trip): js/trip.js, js/tripui.js |
| U-011 | 2026-12-05 | Relocation approvals, leave / offline rules, leader removal and hand-over | Built (same branch); covered by tests/test_trip.js and tests/test_party_flow.js |
| U-001 | 2026-12-03 | Free https hosting so the party works on real phones | Repo made public, hosted on GitHub Pages; road data bundled so first load needs no Overpass. Can go back to private Pages once GitHub Student Pro is approved |
| — | 2026-12-03 | Party mode: friends join by code, live locations, reroute on join | js/party.js via the ntfy.sh relay; tested with two separate browsers |
| — | 2026-12-03 | Transport-aware fairness (car / bus / on foot) | per-friend costs + start delays in algorithms.js; 20 mixed-mode test cities pass |
| U-017 | 2026-12-05 | Delete relay-test.html once the party relay is chosen | Deleted: both relays are now used |
| U-019 | 2026-12-06 | Relocation replays the search animation and votes on places; removal asks everyone to carry on or relocate | js/tripui.js, js/trip.js; covered by both trip tests |
| U-022 | 2026-12-06 | UI rework: sentence case, shorter collapsed sheet, new meetup result card with time bars, small place dots | Kept by the user and pushed with the animation pass (reveal loading button, relocation loading screen, held flood, nav cards timing) |
