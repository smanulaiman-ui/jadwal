/* Jadwal - trip rules: ready-up, countdown, relocation votes, leaving, offline members, leader hand-over, drift.
 * Pure functions (no DOM, no network, the clock is passed in), so every phone reaches the same answer from the
 * same member list and the rules are testable in Node (tests/test_trip.js).
 *
 * member: { id, name, joined, seen, me, lat, lon, ready: ts|0, move: {id,at}|null, votes: {reqId: bool}, pick }
 * left:   { id, name, at }                       (pressed Leave and has not come back)
 * trip:   { rev, by, status: 'lobby'|'going', leader, removed: [id], spot: {lat,lon,name}|null,
 *           at: ts of the last spot change, startedAt, endedAt, eta: seconds }
 */
(function (root) {
  'use strict';
  const RULES = {
    countdownMs: 150000,      // majority ready: start after 2 min 30 s
    rejoinMs: 300000,         // a member who left has 5 min to come back
    offlineMs: 180000,        // nothing received for 3 min = offline (heartbeat is 90 s)
    driftMetres: 2000,        // this much farther from the spot than the closest approach
    driftHits: 2,             // GPS location updates in a row (a pin moved by hand counts at once)
    placeVoteMs: 90000,       // voting on places stays open this long
    introMs: 25000,           // extra time for the first vote: the start screen and search play first
    electionStepMs: 8000,     // stagger so normally only one phone performs a shared action
    arrivedM: 60,             // status: this close to the spot = Arrived
    almostM: 1000,            // status: less than this much road left = Almost there
    parkM: 400,               // status: stopped this close to the spot = Parking (farther away = Stopped)
    stopM: 40,                // status: moved less than this in stopMs = stopped (GPS wobble is smaller)
    stopMs: 60000,
    awayM: 300,               // status: road distance grew by this much over the trail = Heading away
    trailMs: 180000, trailGapMs: 15000,
  };

  const emptyTrip = () => ({ rev: 0, by: '', status: 'lobby', leader: null, removed: [], spot: null, at: 0, startedAt: 0, endedAt: 0, eta: 0, round: 0, moved: 0, cut: null });

  /** Higher revision wins; same revision: the smaller author id wins. Commutative, so phones converge. */
  function mergeTrip(a, b) {
    if (!b) return a;
    if (!a) return b;
    if (b.rev !== a.rev) return b.rev > a.rev ? b : a;
    return String(b.by) < String(a.by) ? b : a;
  }

  const isOnline = (m, now) => !!m && (m.me || now - m.seen < RULES.offlineMs);

  /** Who is ready, and when navigation should start. Strict majority starts the countdown. */
  function readiness(members, trip, now) {
    const since = trip.endedAt || 0;
    const stamps = members.filter((m) => m.ready > since).map((m) => m.ready).sort((a, b) => a - b);
    const total = members.length, ready = stamps.length;
    const all = total >= 2 && ready === total;
    const majority = total >= 2 && ready * 2 > total;
    const deadline = majority ? stamps[Math.floor(total / 2)] + RULES.countdownMs : 0;
    return { ready, total, all, majority, deadline, due: all || (majority && now >= deadline),
      remaining: majority && !all ? Math.max(0, deadline - now) : 0 };
  }

  function hash(text) {                       // FNV-1a with a final mix
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    return (h ^ (h >>> 13)) >>> 0;
  }
  /**
   * Votes on places: each member's `pick` {lat, lon, name, at}. Most votes wins; a tie is settled by a "coin flip"
   * that every phone works out identically (from the party code and when the tied votes were cast).
   */
  function tally(members, trip, seed) {
    const places = new Map();
    for (const m of members) {
      const p = m.pick;
      if (!p || !(p.at > (trip.endedAt || 0)) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
      const key = `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
      if (!places.has(key)) places.set(key, { key, lat: p.lat, lon: p.lon, name: String(p.name || 'Place').slice(0, 60), voters: [], times: [] });
      const place = places.get(key);
      place.voters.push(m.id); place.times.push(p.at);
    }
    const list = [...places.values()].sort((a, b) => b.voters.length - a.voters.length || (a.key < b.key ? -1 : 1));
    const top = list.filter((p) => p.voters.length === list[0].voters.length);
    const tied = top.length > 1;
    const flip = tied ? hash(`${seed}|${top.map((p) => p.key + ':' + p.times.slice().sort().join(',')).join('|')}`) % top.length : 0;
    const voted = list.reduce((n, p) => n + p.voters.length, 0);
    return { places: list, winner: top[flip] || null, tied, voted, total: members.length, complete: members.length >= 2 && voted === members.length };
  }

  /** The first vote of a trip: the ping is out, and nobody rides until the place is chosen. */
  const holding = (trip) => trip.status === 'going' && !!trip.round && trip.round === trip.startedAt;

  /**
   * The place vote that follows a trip start or a relocation (trip.round = when it opened), or null if none is running.
   * It is done once every online member has voted, or when the time is up.
   */
  function voteRound(members, trip, now, seed) {
    if (trip.status !== 'going' || !trip.round) return null;
    const t = tally(members, { endedAt: trip.round }, seed);
    const online = members.filter((m) => isOnline(m, now));
    t.complete = online.length > 0 && online.every((m) => t.places.some((p) => p.voters.includes(m.id)));
    const remaining = Math.max(0, trip.round + RULES.placeVoteMs + (holding(trip) ? RULES.introMs : 0) - now);
    return { tally: t, remaining, done: t.complete || !remaining };
  }

  /** Members who left less than 5 min ago: everyone waits for them. */
  function waitingRejoin(left, trip, now) {
    return left.filter((l) => !trip.removed.includes(l.id) && l.at + RULES.rejoinMs > now)
      .map((l) => ({ ...l, remaining: l.at + RULES.rejoinMs - now }));
  }

  /**
   * Every relocation question that exists right now. A request needs a yes from ALL members (silent ones too).
   * 'move' requests come from a member who drifted; 'left' ones appear when someone did not rejoin in time.
   */
  function requests(members, left, trip, now) {
    if (trip.status !== 'going') return [];
    const out = [];
    for (const m of members) if (m.move && m.move.at > trip.at) out.push({ id: m.move.id, by: m.id, at: m.move.at, why: 'move', who: m.name });
    for (const l of left) {
      const due = l.at + RULES.rejoinMs;
      if (!trip.removed.includes(l.id) && due <= now && due > trip.at) out.push({ id: `left:${l.id}:${l.at}`, by: null, at: due, why: 'left', who: l.name });
    }
    // someone was removed: everyone decides whether to carry on or relocate
    if (trip.cut && trip.cut.at > trip.at) out.push({ id: `cut:${trip.cut.id}:${trip.cut.at}`, by: null, at: trip.cut.at, why: 'removed', who: trip.cut.name });
    for (const r of out) {
      const voters = members.filter((m) => m.id !== r.by);
      r.rejected = voters.some((m) => m.votes && m.votes[r.id] === false);
      r.waiting = voters.filter((m) => !(m.votes && r.id in m.votes));
      r.approved = !r.rejected && !r.waiting.length && members.length > 0;
    }
    return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  }
  /** One question at a time: the oldest that has not been turned down. */
  const openRequest = (members, left, trip, now) => requests(members, left, trip, now).find((r) => !r.rejected) || null;

  /**
   * Who should lead now, or null if no change.
   * During a trip: leader offline in one stretch for longer than half the trip, or left and did not rejoin.
   * Successor = online member with the shortest road distance to the spot (tie: joined earlier).
   */
  function nextLeader(members, left, trip, now, distanceToSpot) {
    if (!trip.leader) return null;
    const lead = members.find((m) => m.id === trip.leader), gone = left.find((l) => l.id === trip.leader);
    if (lead && isOnline(lead, now)) return null;
    if (trip.status === 'going') {
      if (gone) { if (now < gone.at + RULES.rejoinMs) return null; }
      else {
        const since = lead ? lead.seen : trip.startedAt;
        if (now - since <= Math.max(RULES.offlineMs, (trip.eta * 1000) / 2)) return null;
      }
    } else if (!gone) return null;               // before the trip only a real "Leave" passes leadership on
    const online = members.filter((m) => m.id !== trip.leader && isOnline(m, now));
    if (!online.length) return null;
    const dist = (m) => (trip.status === 'going' && distanceToSpot ? distanceToSpot(m) : 0);
    return online.sort((a, b) => dist(a) - dist(b) || a.joined - b.joined || (a.id < b.id ? -1 : 1))[0].id;
  }

  /** How long this phone waits before doing a job that every phone could do (leader first, then by id). */
  function electionDelay(members, trip, myId, now) {
    const order = members.filter((m) => isOnline(m, now))
      .sort((a, b) => (b.id === trip.leader) - (a.id === trip.leader) || (a.id < b.id ? -1 : 1));
    return Math.max(0, order.findIndex((m) => m.id === myId)) * RULES.electionStepMs;
  }

  /** Drift: road distance to the spot grows more than driftMetres above the closest approach. */
  const driftTracker = () => ({ best: Infinity, hits: 0 });
  function stepDrift(t, metres, byHand = false) {
    if (!isFinite(metres)) return false;
    t.best = Math.min(t.best, metres);
    t.hits = metres - t.best > RULES.driftMetres ? t.hits + 1 : 0;
    if (t.hits < (byHand ? 1 : RULES.driftHits)) return false;
    t.hits = 0; t.best = metres;                   // ask again only after a further driftMetres
    return true;
  }

  /* ---------------- statuses: worked out from movement and distance to the spot; display only, never a rule ---------------- */
  const metres = (a, b) => Math.hypot((a.lat - b.lat) * 111000, (a.lon - b.lon) * 111000 * Math.cos((a.lat * Math.PI) / 180));
  /** Remember where a member was (a position, or a gap of trailGapMs); old points are dropped. Returns the same array. */
  function pushTrail(trail, p, now) {
    const last = trail[trail.length - 1];
    if (!last || now - last.at >= RULES.trailGapMs || last.lat !== p.lat || last.lon !== p.lon) trail.push({ at: now, lat: p.lat, lon: p.lon, road: p.road });
    while (trail.length && now - trail[0].at > RULES.trailMs) trail.shift();
    return trail;
  }
  /**
   * What a member is doing on the way to the locked spot: { key, label }.
   * straight / road: metres to the spot (straight line, along the roads); trail: pushTrail points, oldest first.
   */
  function memberStatus({ now, online, ready, straight, road, trail }) {
    if (!online) return { key: 'offline', label: 'Offline' };
    if (!ready) return { key: 'idle', label: 'Not ready' };
    if (straight < RULES.arrivedM) return { key: 'arrived', label: 'Arrived' };
    const recent = trail.filter((p) => now - p.at <= RULES.stopMs), last = recent[recent.length - 1];
    const stopped = recent.length >= 3 && last.at - recent[0].at >= RULES.stopMs * 0.6 && recent.every((p) => metres(p, last) < RULES.stopM);
    if (stopped) return straight < RULES.parkM ? { key: 'parking', label: 'Parking' } : { key: 'stopped', label: 'Stopped' };
    if (road < RULES.almostM) return { key: 'almost', label: 'Almost there' };
    const far = trail.filter((p) => Number.isFinite(p.road));
    if (far.length >= 3 && far[far.length - 1].road - far[0].road > RULES.awayM) return { key: 'away', label: 'Heading away' };
    return { key: 'going', label: 'On the way' };
  }

  const api = { pushTrail, memberStatus, RULES, emptyTrip, mergeTrip, isOnline, readiness, tally, holding, voteRound, waitingRejoin, requests, openRequest, nextLeader, electionDelay, driftTracker, stepDrift };
  root.JadwalTrip = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
