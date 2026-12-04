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
    minDriftBase: 500,        // metres
    driftFactor: 2,
    driftHits: 2,             // location updates in a row
    electionStepMs: 8000,     // stagger so normally only one phone performs a shared action
  };

  const emptyTrip = () => ({ rev: 0, by: '', status: 'lobby', leader: null, removed: [], spot: null, at: 0, startedAt: 0, endedAt: 0, eta: 0 });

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

  /** Drift: road distance grows by more than 2 x base above the closest approach, twice in a row. */
  const driftTracker = (nearestFriendMetres) => ({
    base: Math.max(RULES.minDriftBase, isFinite(nearestFriendMetres) ? nearestFriendMetres : 0), best: Infinity, hits: 0,
  });
  function stepDrift(t, metres) {
    if (!isFinite(metres)) return false;
    t.best = Math.min(t.best, metres);
    t.hits = metres - t.best > RULES.driftFactor * t.base ? t.hits + 1 : 0;
    if (t.hits < RULES.driftHits) return false;
    t.hits = 0; t.best = metres;                   // ask again only after a further 2 x base
    return true;
  }

  const api = { RULES, emptyTrip, mergeTrip, isOnline, readiness, waitingRejoin, requests, openRequest, nextLeader, electionDelay, driftTracker, stepDrift };
  root.JadwalTrip = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
