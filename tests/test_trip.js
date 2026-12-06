/* node tests/test_trip.js : trip rules with a fake clock. */
const T = require('../js/trip.js');
const assert = require('assert');
let n = 0; const test = (name, fn) => { fn(); n++; console.log('✔ ' + name); };
const NOW = 10_000_000;
const m = (id, extra = {}) => ({ id, name: id, joined: id.charCodeAt(0), seen: NOW, me: false, ready: 0, move: null, votes: {}, ...extra });
const going = (extra = {}) => ({ ...T.emptyTrip(), status: 'going', leader: 'a', at: NOW - 1000_000, startedAt: NOW - 1000_000, eta: 1800, ...extra });

test('3 of 4 ready starts a 2:30 countdown from the third tap', () => {
  const ms = [m('a', { ready: NOW - 50000 }), m('b', { ready: NOW - 10000 }), m('c', { ready: NOW - 30000 }), m('d')];
  const r = T.readiness(ms, T.emptyTrip(), NOW);
  assert.strictEqual(r.majority, true); assert.strictEqual(r.deadline, NOW - 10000 + 150000);
  assert.strictEqual(r.due, false); assert.strictEqual(r.remaining, 140000);
  assert.strictEqual(T.readiness(ms, T.emptyTrip(), NOW + 140000).due, true);
});
test('half is not a majority; party of two needs both; all ready starts at once', () => {
  assert.strictEqual(T.readiness([m('a', { ready: 1 }), m('b', { ready: 1 }), m('c'), m('d')], T.emptyTrip(), NOW).majority, false);
  assert.strictEqual(T.readiness([m('a', { ready: 1 }), m('b')], T.emptyTrip(), NOW).majority, false);
  assert.strictEqual(T.readiness([m('a', { ready: NOW }), m('b', { ready: NOW })], T.emptyTrip(), NOW).due, true);
  assert.strictEqual(T.readiness([m('a', { ready: 1 })], T.emptyTrip(), NOW).due, false);
});
test('ready taps from before the last trip ended do not count', () => {
  const trip = { ...T.emptyTrip(), endedAt: NOW - 1000 };
  assert.strictEqual(T.readiness([m('a', { ready: NOW - 5000 }), m('b', { ready: NOW - 5000 })], trip, NOW).ready, 0);
});
test('move needs every member, including offline ones; one no cancels', () => {
  const a = m('a', { move: { id: 'r1', at: NOW } }), b = m('b', { votes: { r1: true } }), c = m('c', { seen: 0 });
  let r = T.openRequest([a, b, c], [], going(), NOW);
  assert.strictEqual(r.approved, false); assert.deepStrictEqual(r.waiting.map((x) => x.id), ['c']);
  c.votes = { r1: true }; assert.strictEqual(T.openRequest([a, b, c], [], going(), NOW).approved, true);
  c.votes = { r1: false }; assert.strictEqual(T.openRequest([a, b, c], [], going(), NOW), null);
});
test('only one request is open at a time, oldest first; old ones die when the spot changes', () => {
  const ms = [m('a', { move: { id: 'late', at: NOW } }), m('b', { move: { id: 'early', at: NOW - 5 } })];
  assert.strictEqual(T.openRequest(ms, [], going(), NOW).id, 'early');
  assert.strictEqual(T.openRequest(ms, [], going({ at: NOW + 1 }), NOW), null);
});
test('a leaver gets 5 minutes, then the others are asked', () => {
  const ms = [m('a'), m('b')], left = [{ id: 'c', name: 'c', at: NOW }];
  assert.strictEqual(T.waitingRejoin(left, going(), NOW + 1000).length, 1);
  assert.strictEqual(T.openRequest(ms, left, going(), NOW + 299000), null);
  const r = T.openRequest(ms, left, going(), NOW + 300000);
  assert.strictEqual(r.why, 'left'); assert.strictEqual(r.waiting.length, 2);
});
test('a removed member causes no wait and no vote', () => {
  const trip = going({ removed: ['c'] }), left = [{ id: 'c', name: 'c', at: NOW }];
  assert.strictEqual(T.waitingRejoin(left, trip, NOW).length, 0);
  assert.strictEqual(T.openRequest([m('a')], left, trip, NOW + 400000), null);
});
test('leader offline for more than half the trip: closest online member takes over', () => {
  const dist = (x) => ({ b: 900, c: 200, d: 50 }[x.id]);
  const ms = [m('a', { seen: NOW - 899000 }), m('b'), m('c'), m('d', { seen: 0 })];
  assert.strictEqual(T.nextLeader(ms, [], going(), NOW, dist), null);              // 899 s of an 1800 s trip
  ms[1].seen = ms[2].seen = NOW + 2000;
  assert.strictEqual(T.nextLeader(ms, [], going(), NOW + 2000, dist), 'c');       // d is closer but offline
});
test('short trips still need 3 minutes of silence before leadership moves', () => {
  const ms = [m('a', { seen: NOW - 100000 }), m('b')];
  assert.strictEqual(T.nextLeader(ms, [], going({ eta: 60 }), NOW, () => 1), null);
});
test('trip merge: higher revision wins, ties resolve the same way on both phones', () => {
  const x = { rev: 3, by: 'b' }, y = { rev: 3, by: 'a' }, z = { rev: 4, by: 'z' };
  assert.strictEqual(T.mergeTrip(x, y), y); assert.strictEqual(T.mergeTrip(y, x), y); assert.strictEqual(T.mergeTrip(y, z), z);
});
test('drift: more than 2 km farther than the closest approach; GPS needs two updates', () => {
  const t = T.driftTracker();
  for (const d of [4000, 3000, 5000]) assert.strictEqual(T.stepDrift(t, d), false);    // exactly 2 km over: not yet
  assert.strictEqual(T.stepDrift(t, 5100), false);                                     // first update over
  assert.strictEqual(T.stepDrift(t, 4900), false);                                     // back under: reset
  assert.strictEqual(T.stepDrift(t, 5200), false); assert.strictEqual(T.stepDrift(t, 5300), true);
  assert.strictEqual(T.stepDrift(t, 7000), false);                                     // needs a further 2 km
  const h = T.driftTracker();
  assert.strictEqual(T.stepDrift(h, 1000, true), false);
  assert.strictEqual(T.stepDrift(h, 3100, true), true);                                // a hand-moved pin asks at once
});
test('place votes: majority wins, a tie is a coin flip every phone agrees on', () => {
  const pick = (name, lat, at = 100) => ({ lat, lon: 73, name, at });
  const ms = [m('a', { pick: pick('X', 33.7) }), m('b', { pick: pick('Y', 33.6) }), m('c', { pick: pick('Y', 33.6) })];
  let t = T.tally(ms, {}, 'abcd');
  assert.strictEqual(t.winner.name, 'Y'); assert.strictEqual(t.tied, false); assert.strictEqual(t.complete, true);
  const two = ms.slice(0, 2), won = new Set();
  assert.strictEqual(T.tally(two, {}, 'abcd').tied, true);
  assert.strictEqual(T.tally(two, {}, 'abcd').winner.key, T.tally([...two].reverse(), {}, 'abcd').winner.key);
  for (let at = 1; at <= 40; at++) won.add(T.tally([m('a', { pick: pick('X', 33.7, at) }), m('b', { pick: pick('Y', 33.6, at + 7) })], {}, 'abcd').winner.name);
  assert.strictEqual(won.size, 2);                                          // either side can win the flip
  t = T.tally(ms, { endedAt: 100 }, 'abcd');                                // votes from the last trip do not count
  assert.strictEqual(t.winner, null); assert.strictEqual(t.voted, 0);
  assert.strictEqual(T.tally([m('a', { pick: { lat: 'x', lon: 73, at: 5 } }), m('b')], {}, 'abcd').voted, 0);
});
test('removal asks everyone; the place vote after a relocation closes when all online voted or in 90 s', () => {
  const trip = { ...T.emptyTrip(), status: 'going', at: 100, cut: { id: 'z', name: 'Zed', at: 200 } };
  let r = T.requests([m('a'), m('b', { votes: { 'cut:z:200': true } })], [], trip, NOW)[0];
  assert.strictEqual(r.why, 'removed'); assert.strictEqual(r.approved, false); assert.deepStrictEqual(r.waiting.map((x) => x.id), ['a']);
  r = T.requests([m('a', { votes: { 'cut:z:200': false } }), m('b')], [], trip, NOW)[0];
  assert.strictEqual(r.rejected, true);                                      // one "carry on" keeps the spot
  assert.strictEqual(T.requests([m('a')], [], { ...trip, at: 300 }, NOW).length, 0);   // already relocated since
  const open = { status: 'going', round: NOW - 1000 }, pick = { lat: 33.7, lon: 73, name: 'X', at: NOW };
  assert.strictEqual(T.voteRound([m('a')], { status: 'going', round: 0 }, NOW, 'k'), null);
  assert.strictEqual(T.voteRound([m('a', { pick }), m('b')], open, NOW, 'k').done, false);
  assert.strictEqual(T.voteRound([m('a', { pick }), m('b', { seen: NOW - 10 * 60 * 1000 })], open, NOW, 'k').done, true);  // offline members do not block
  assert.strictEqual(T.voteRound([m('a'), m('b')], open, NOW + 90000, 'k').done, true);
});
test('only one phone acts first: the leader, then by id', () => {
  const ms = [m('a'), m('b'), m('c')];
  assert.strictEqual(T.electionDelay(ms, { leader: 'c' }, 'c', NOW), 0);
  assert.strictEqual(T.electionDelay(ms, { leader: 'c' }, 'a', NOW), 8000);
});
test('statuses: from movement and distance to the spot', () => {
  const at = (dLat, ago, road) => ({ at: NOW - ago, lat: 33.7 + dLat, lon: 73.05, road });
  const still = (road) => [at(0, 45000, road), at(0, 30000, road), at(0, 15000, road), at(0, 0, road)];       // not moving
  const moving = (r0, r1) => [at(0.004, 45000, r0), at(0.003, 30000, (2 * r0 + r1) / 3), at(0.002, 15000, (r0 + 2 * r1) / 3), at(0.001, 0, r1)];
  const s = (o) => T.memberStatus({ now: NOW, online: true, ready: true, straight: 3000, road: 4000, trail: moving(4200, 4000), ...o }).label;
  assert.strictEqual(s({ online: false }), 'Offline');
  assert.strictEqual(s({ ready: false }), 'Not ready');
  assert.strictEqual(s({ straight: 30 }), 'Arrived');
  assert.strictEqual(s({ straight: 200, road: 260, trail: still(260) }), 'Parking', 'stopped close to the spot');
  assert.strictEqual(s({ straight: 3000, trail: still(4000) }), 'Stopped', 'stopped far from the spot');
  assert.strictEqual(s({ straight: 700, road: 800, trail: moving(1200, 800) }), 'Almost there');
  assert.strictEqual(s({ trail: moving(4000, 4500) }), 'Heading away', 'road distance grew by more than 300 m');
  assert.strictEqual(s({}), 'On the way');
  assert.strictEqual(s({ trail: still(4000).slice(2) }), 'On the way', 'two points are not enough to call someone stopped');
  const tr = [];
  T.pushTrail(tr, { lat: 1, lon: 2, road: 9 }, NOW); T.pushTrail(tr, { lat: 1, lon: 2, road: 9 }, NOW + 1000);
  assert.strictEqual(tr.length, 1, 'the same place a moment later adds nothing');
  T.pushTrail(tr, { lat: 1, lon: 2, road: 9 }, NOW + 16000); T.pushTrail(tr, { lat: 5, lon: 2, road: 7 }, NOW + 17000);
  assert.strictEqual(tr.length, 3, 'a 15 s gap or a new position adds a point');
  T.pushTrail(tr, { lat: 6, lon: 2, road: 6 }, NOW + 400000);
  assert.strictEqual(tr.length, 1, 'points older than 3 minutes are dropped');
});
console.log(`All ${n} trip-rule tests passed ✔`);
