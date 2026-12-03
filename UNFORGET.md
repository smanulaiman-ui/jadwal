# UNFORGET — deferred work ledger
Ratings: Urgency / Fix-risk (risk of fixing) / Leave-risk (risk of NOT fixing): H M L · Effort: S (<1h) M (<1 day) L (more)
Release: the release/milestone tag it must land in, or `backlog`. `demo` = the live ICT presentation.

## Open
| ID | Added | Type | Item | Where | Urg | Fix-risk | Leave-risk | Effort | Release |
|----|-------|------|------|-------|-----|----------|------------|--------|---------|
| U-001 | 2026-12-03 | plan | Free https hosting so the party works on real phones (GPS, install and offline need https) | deploy | H | L | H | S | demo |
| U-002 | 2026-12-03 | audit | Verify the hotspot coordinates, radii and hours on the real map | js/conditions.js | M | L | M | S | demo |
| U-003 | 2026-12-03 | plan | Test on real data with friends in F-6, G-11, I-8, Bahria Town (AGENTS roadmap #1) | whole app | M | L | M | M | demo |
| U-004 | 2026-12-03 | plan | Carpool pickup: a driver collects a no-ride friend (driver → pickup → meet) | js/algorithms.js, js/app.js | M | M | L | M | v3 |
| U-005 | 2026-12-03 | bug | Walkers must follow one-way streets (the graph only has legal driving directions), so walking times run slightly long | js/graph.js adjacency, buildCosts | L | M | L | M | backlog |
| U-006 | 2026-12-03 | idea | Bus mode is a speed model, not real routes: add Metrobus / bus stops from OSM | scripts/extract_graph.py, buildCosts | L | M | L | L | backlog |
| U-007 | 2026-12-03 | audit | Party privacy and limits: anyone with the code can read locations; ntfy.sh rate limits (≈1 update per 12 s per phone) | js/party.js | L | M | M | M | backlog |
| U-008 | 2026-12-03 | spill | Only the first 5 party members with a location get pins; a 6th is silently left out | js/app.js onPartyChange | L | L | L | S | backlog |
| U-009 | 2026-12-03 | plan | "Explain" overlay that walks through the algorithm step by step (AGENTS roadmap #4) | js/app.js | L | L | L | M | backlog |

- U-001: GitHub Pages is free but needs the repo to be **public**. Cloudflare Pages and Netlify work with a private repo but need you to log in once.
- U-002: hotspot centres are approximate (Faizabad, Zero Point, Peshawar Mor, Khanna Pul, Koral, Committee Chowk, Blue Area, Faisal Mosque on Fridays, Red Zone, Serena). There is no free, key-less live-traffic feed, so these stand in for one.

## Done
| ID | Closed | Item | How |
|----|--------|------|-----|
| — | 2026-12-03 | Party mode: friends join by code, live locations, reroute on join | js/party.js via the ntfy.sh relay; tested with two separate browsers |
| — | 2026-12-03 | Transport-aware fairness (car / bus / on foot) | per-friend costs + start delays in algorithms.js; 20 mixed-mode test cities pass |
