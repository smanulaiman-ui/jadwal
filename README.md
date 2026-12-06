# Jadwal: Islamabad meetup finder

**Live site: https://smanulaiman-ui.github.io/jadwal/**

Jadwal finds the fairest place for 2–5 friends to meet on Islamabad's real road network: the spot that makes the
**longest trip as short as possible**, taking into account how each person travels. It runs in the browser, installs
like an app and needs no account, no API keys and no server of our own.

## How to use it

**On one phone or computer**
1. Open the site and tap the map to add friends (2–5), or search a sector, street or café. Drag a pin to adjust it.
2. Choose how each friend travels: car, bike, bus or on foot.
3. Press **Find meetup ping**. The map races two search methods, then shows the meetup, each friend's route and time.
4. Open **Places to meet nearby** to pick a café or restaurant near the ping.
5. Optional: simulate the group ride, or start GPS navigation.

**As a party, each friend on their own phone**
1. One person taps **Start a party** and shares the invite link or the 4-letter code.
2. Friends join, allow location, and appear on everyone's map with their live position.
3. Everyone taps **I'm ready**. Once more than half are ready, a 2 min 30 s countdown starts the trip.
4. The trip start screen plays, the search runs, and the meetup is revealed. Until then it stays a surprise.
5. Everyone votes on a nearby place. Most votes wins; a tie is settled by a coin flip that every phone computes the same way.
6. Tap **I'm ready** (or wait for the bar to fill) and the driving view starts with turn-by-turn directions.

## Features

**Finding the fairest spot**
- Fairness means minimising the longest trip, with total travel time as the tie-break. It never uses an average.
- Each person can travel by car, bike, bus (including the wait) or on foot, and the result accounts for it.
- Two search methods race on the map: one friend at a time, then all friends at once. The all-at-once search stops at
  the first road junction every friend has reached, which is provably the same answer with far less work.
- The search stays drawn on the map, meeting at the ping, until navigation starts.
- Nearby café and restaurant suggestions, limited to places that keep the trip fair.

**Party mode**
- Join with a link or a 4-letter code and share live locations. Closing the app doesn't drop you: reopen it within 3 hours
  and you are back in the party.
- Ready-up with a majority countdown, a place vote, and a result animation.
- Moving the spot during a trip needs everyone's approval. If you drift 2 km farther from the spot than your closest
  approach, the app asks whether to move the meetup. Approval replays the search and opens a new place vote.
- Automatic statuses from movement and distance to the spot (on the way, almost there, parking, stopped, heading away, arrived). Tap a friend in the list, their avatar or their pin to see their status, distance and transport.
- Someone who leaves has 5 minutes to come back. If they don't, everyone is asked whether to carry on or relocate.
- The party leader can remove members and end the trip. If the leader goes quiet, the nearest member takes over.
- Phones talk through two free relays at once (ntfy.sh and a public MQTT broker), so one blocked relay doesn't break the party.

**Driving view**
- A map that turns with your heading (or stays flat, north up), your speed, a recenter button, and friends' arrival times.
- The road conditions for the current time of day are shown on the route.
- The turn card and the time bar stay out of the way while a relocation or vote is being decided.

**Roads and conditions**
- Automatic road conditions: rush hour and known Islamabad and Rawalpindi hotspots by day and time (typical patterns, not live traffic).
- Tap a slow spot, checkpoint or report on the map to see the delay, hours and who it affects.
- Report closures, jams and checkpoints; routes and the meetup update at once.

**On your phone**
- Installs from the browser like an app.
- Finds meetups offline after the first visit (party mode needs internet).
- iOS-style dark interface with a draggable bottom sheet on phones.

## Known limits

- It is a website: it can't keep tracking location once the phone is locked or the browser is closed.
- Road conditions use typical timings, not a live traffic feed.
- Anyone who has a party code can see that party's live locations, so share it only with friends.
- The free relays limit message volume (roughly 250 per day per network), so very long trips with many phones on one Wi-Fi can hit it.
- Mostly checked with simulations and a few browsers; more testing on real phones is planned.

## How it is built

Plain HTML, CSS and JavaScript, no build step. Leaflet and MapLibre GL draw the map; the road graph from OpenStreetMap
is bundled in `data/islamabad_graph.json`. Dijkstra searches run in the browser. `AGENTS.md` describes the architecture
and rules in detail.

---

Road data © OpenStreetMap contributors (ODbL). Map © OpenFreeMap / OpenMapTiles / OpenStreetMap contributors.
