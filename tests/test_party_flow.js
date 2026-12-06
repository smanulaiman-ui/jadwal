/* node tests/test_party_flow.js
 * Several simulated phones running the real party.js + trip.js + tripui.js against an in-memory relay with a
 * fake clock: no browser, no network, and the 2:30 / 5 min / half-trip timers run at their real values. */
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const src = ['trip', 'party', 'tripui'].map((n) => new vm.Script(fs.readFileSync(path.join(__dirname, '..', 'js', n + '.js'), 'utf8'), { filename: n + '.js' }));

/* ---- fake clock ---- */
let now = 1_800_000_000_000, timerId = 1; const timers = new Map();
const addTimer = (fn, ms, every) => { const id = timerId++; timers.set(id, { fn, at: now + (ms || 0), every: every ? ms : 0 }); return id; };
const flush = () => new Promise((r) => setImmediate(r));
async function advance(ms) {
  const end = now + ms;
  for (;;) {
    await flush();
    let next = null;
    for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
    if (!next) break;
    const [id, t] = next; now = Math.max(now, t.at);
    if (t.every) t.at = now + t.every; else timers.delete(id);
    t.fn();
  }
  now = end; await flush();
}
class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }

/* ---- in-memory relay (like ntfy: replay, then live) ---- */
const log = [], streams = new Set();
const deliver = (es, line) => { if (!es.closed && !es.phone.offline) es.listeners.message?.({ data: line }); };

/* ---- the little bit of DOM that tripui.js touches ---- */
function el(id = '') {
  const node = { id, children: [], dataset: {}, style: {}, hidden: false, textContent: '', className: '', onclick: null, _html: '', _sub: {},
    classList: { add() {}, remove() {}, toggle() {} },
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = v; this.children = []; this._sub = {}; },
    appendChild(c) { this.children.push(c); return c; },
    querySelector(sel) { if (sel === '.del' && !this._html.includes('icon-btn del')) return null; return (this._sub[sel] ||= el()); } };
  return node;
}

function phone(name, { code, leader, lat, lon }) {
  const els = new Map(), $ = (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); };
  ['tripCard', 'tripPrompt', 'endTrip', 'tripRing', 'navBanner', 'navBar'].forEach((id) => ($(id).hidden = true));
  const store = new Map(), p = { name, offline: false, toasts: [], nav: false, removedFromParty: false, spot: null };
  const listeners = { addEventListener() {}, removeEventListener() {} };
  const ctx = {
    console, Math, JSON, Map, Set, Array, Object, String, Number, Promise, Uint8Array, isFinite, parseInt,
    Date: FakeDate, setTimeout: (f, ms) => addTimer(f, ms), setInterval: (f, ms) => addTimer(f, ms, true),
    clearTimeout: (id) => timers.delete(id), clearInterval: (id) => timers.delete(id),
    crypto: require('crypto').webcrypto, navigator: {}, location: { hostname: 'example.test' },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    document: { ...listeners, visibilityState: 'visible', createElement: () => el() }, ...listeners,
    fetch: async (url, opts) => {
      if (p.offline) throw new TypeError('offline');
      const line = JSON.stringify({ event: 'message', time: Math.floor(now / 1000), message: opts.body });
      log.push(line); for (const es of streams) setImmediate(() => deliver(es, line));
      return { ok: true, status: 200 };
    },
    EventSource: class {
      constructor() { this.listeners = {}; this.phone = p; this.readyState = 1; streams.add(this);
        const replay = log.slice(); setImmediate(() => replay.forEach((l) => deliver(this, l))); }
      addEventListener(type, fn) { this.listeners[type] = fn; }
      close() { this.closed = true; this.readyState = 2; streams.delete(this); }
    },
  };
  ctx.window = ctx.globalThis = ctx; vm.createContext(ctx);
  src.forEach((s) => s.runInContext(ctx));
  const state = { g: {}, party: null };
  const hav = (a, b, c, d) => Math.hypot((a - c) * 111000, (b - d) * 93000);
  const located = () => state.party.list().filter((m) => m.lat != null);
  const roadMetres = (id) => { const m = state.party.members.get(id), s = state.party.trip.spot; return m && s && m.lat != null ? 1.3 * hav(m.lat, m.lon, s.lat, s.lon) : Infinity; };
  const ui = ctx.JadwalTripUI.create({
    state, $, svg: () => '', esc: String, fmtKm: String, fmtMin: String, haversine: hav, roadMetres,
    map: { on() {}, setView() {}, getZoom: () => 12 }, toast: (t) => p.toasts.push(t), colour: () => '#000',
    computeSpot: (pick) => {
      const ms = located(); if (!ms.length) return null;
      const lat = pick ? pick.lat : ms.reduce((s, m) => s + m.lat, 0) / ms.length, lon = pick ? pick.lon : ms.reduce((s, m) => s + m.lon, 0) / ms.length;
      return { lat, lon, name: pick ? pick.name : 'F-7', eta: 1200 };
    },
    setSpot: (s) => (p.spot = s), setNav: (on) => (p.nav = on), directions: () => [],
    myRoute: () => (state.party ? { metres: roadMetres(state.party.me.id), seconds: 600 } : null),
    playRace: (done) => { p.races = (p.races || 0) + 1; done(); }, openPlaces: () => { p.opened = (p.opened || 0) + 1; }, revealWinner: (r, done) => { (p.reveals = p.reveals || []).push(r); done(); },
    showMoving: (o) => { p.moving = o; p.movingShown = (p.movingShown || 0) + 1; }, endMoving: () => { p.moving = null; },
    startShow: (name, done) => { p.navEarly = p.nav; p.shows = (p.shows || 0) + 1; p.races = (p.races || 0) + 1; done(); },
    hasPlaces: () => !p.noPlaces,
    leaveParty: () => { p.removedFromParty = true; ui.detach(); state.party.leave(); state.party = null; },
  });
  state.party = new ctx.JadwalParty.Party({ code, leader, me: { name, mode: 'car' }, onChange: () => ui.sync() });
  Object.assign(p, {
    $, state, ui,
    join() { state.party.start(); ui.attach(); state.party.update({ lat, lon }, { urgent: true }); },
    rejoin() { p.removedFromParty = false; state.party = new ctx.JadwalParty.Party({ code, me: { name, mode: 'car' }, onChange: () => ui.sync() }); p.join(); },
    leave() { ui.detach(); state.party.leave(); state.party = null; },
    move(a, b) { state.party.update({ lat: a, lon: b }, { urgent: true }); ui.onRoute(); },
    ready() { $('readyBtn').onclick(); },
    prompt: () => ($('tripPrompt').hidden ? '' : `${$('promptTitle').textContent} | ${$('promptText').textContent}`),
    press(label) { const b = !$('tripPrompt').hidden && $('promptButtons').children.find((x) => x.textContent === label); assert.ok(b, `${name}: no "${label}" button in "${p.prompt()}"`); b.onclick(); },
    removeButton(who) { const li = $('readyList').children.find((c) => c.innerHTML.includes(`>${who}<small>`) || c.innerHTML.includes(`>${who}<small`)); return li && li.querySelector('.del'); },
  });
  // live getters (Object.assign would copy their value once)
  Object.defineProperties(p, { party: { get: () => state.party }, trip: { get: () => state.party.trip }, id: { get: () => state.party.me.id } });
  return p;
}

let checks = 0;
const ok = (cond, what) => { assert.ok(cond, what); checks++; console.log('✔ ' + what); };
const spot = (p) => (p.trip.spot ? `${p.trip.spot.lat},${p.trip.spot.lon}@${p.trip.at}` : '');
const same = (...ps) => ps.every((p) => spot(p) && spot(p) === spot(ps[0]));

(async () => {
  const code = 'testparty01';
  const A = phone('Ali', { code, leader: true, lat: 33.72, lon: 73.06 });
  const B = phone('Bina', { code, lat: 33.69, lon: 73.04 });
  const C = phone('Chand', { code, lat: 33.66, lon: 73.06 });
  for (const p of [A, B, C]) { p.join(); await advance(1000); }
  await advance(5000);
  ok([A, B, C].every((p) => p.party.list().length === 3 && p.trip.leader === A.id), 'three phones see each other; the creator leads');

  console.log('\n-- ready-up');
  A.ready(); await advance(2000);
  ok(B.$('tripMain').textContent === '1 of 3 ready', 'ready status is shared');
  B.ready(); await advance(2000);
  ok(C.$('tripMain').textContent === 'Waiting for the rest' && /^2:2\d$/.test(C.$('tripClock').textContent), `majority starts the 2:30 countdown (${C.$('tripClock').textContent})`);
  B.ready(); await advance(2000);
  ok(C.$('tripMain').textContent === '1 of 3 ready', 'undo cancels the countdown');
  B.ready(); await advance(140000);
  ok(A.trip.status === 'lobby', 'nothing starts before 2:30');
  await advance(15000);
  ok([A, B, C].every((p) => p.trip.status === 'going') && same(A, B, C), 'after 2:30 every phone has the same locked spot');
  ok([A, B, C].every((p) => p.shows === 1), 'every phone gets the start screen once, ready or not');
  ok(![A, B, C].some((p) => p.navEarly), 'nobody navigates before the start screen');
  ok([A, B, C].every((p) => p.opened === 1 && p.$('tripMain').textContent === 'Vote on a place') && !A.nav && !B.nav, 'the ping is out: a place vote opens and nobody rides yet');
  await advance(120000);
  ok(!A.trip.round && A.nav && B.nav && !C.nav, 'after the vote ready members navigate; the late one does not yet');
  C.ready(); await advance(2000);
  ok(C.nav, 'the late member joins navigation');
  const row = (p, who) => p.$('readyList').children.find((c) => c.innerHTML.includes('>' + who + '<small>') || c.innerHTML.includes('>' + who + ' (you)<small>'));
  row(A, 'Bina').onclick(); await advance(500);
  ok(!A.$('profileCard').hidden && /Bina/.test(A.$('profileCard').innerHTML) && /by road to/.test(A.$('profileCard').innerHTML), 'tapping a friend opens their profile card with distance to the spot');
  A.$('profileCard').onclick(); ok(A.$('profileCard').hidden, 'tapping the card closes it');
  await advance(70000);
  ok(/Stopped|Parking|Arrived/.test(A.$('readyList').children.map((c) => c.innerHTML).join()), 'members who stay put show a stopped status after a minute');

  console.log('\n-- drifting and approval');
  const s1 = spot(A);
  C.move(33.69, 73.05); await advance(3000);
  const drift = async (p, lat) => { p.move(lat, 73.2); await advance(3000); p.move(lat - 0.004, 73.2); await advance(3000); };
  await drift(C, 33.55);
  ok(/heading away/.test(C.prompt()), 'the drifting member is asked');
  C.press('Move the meetup'); await advance(2000);
  ok(C.moving && /Notifying friends/.test(C.moving.title) && typeof C.moving.cancel === 'function' && !C.prompt(), 'requester sees the loading screen "Notifying friends" with a cancel button, no card');
  ok(/wants to move/.test(A.prompt()) && /wants to move/.test(B.prompt()), 'everyone else is asked');
  A.press('Move'); await advance(3000);
  ok(spot(A) === s1 && C.moving && /Bina/.test(C.moving.text), 'one approval is not enough; still waiting for Bina');
  ok(A.nav && A.$('navBanner').hidden && A.$('navBar').hidden, 'while a relocation is being decided the directions card and the timer bar are away');
  B.press('Move'); await advance(25000);
  ok(spot(A) !== s1 && same(A, B, C), 'all approve: the new spot reaches every phone');
  ok(!A.prompt() && !B.prompt() && !C.prompt(), 'prompts close');
  ok([A, B, C].every((p) => !p.moving), 'the loading screen closes once the new spot is found');
  ok([A, B, C].every((p) => p.movingShown >= 1), 'every phone saw the loading screen while the move was under way');
  ok([A, B, C].every((p) => p.races === 2 && p.opened === 2), 'after relocating every phone replays the search and offers places');
  ok([A, B, C].every((p) => p.$('tripMain').textContent === 'Vote on a place' && p.nav), 'a place vote opens while everyone keeps navigating');
  ok([A, B, C].every((p) => p.$('navBanner').hidden && p.$('navBar').hidden), 'after a relocation both navigation cards stay away during the place vote');
  const choose = async (p, name, lat) => { p.party.update({ pick: { lat, lon: 73.05, name, at: p.trip.round + 1 } }, { urgent: true }); await advance(2000); };
  await choose(A, 'Cafe R', 33.70);
  await choose(B, 'Cafe R', 33.70);
  ok(A.trip.round > 0 && /2 of 3 voted · leading: Cafe R/.test(C.$('tripSub').textContent), 'the vote waits for the last member: ' + C.$('tripSub').textContent);
  await choose(C, 'Cafe S', 33.68); await advance(5000);
  ok(!A.trip.round && A.trip.spot.name === 'Cafe R' && same(A, B, C), 'all voted: every phone moves to the winner');
  ok([A, B].every((p) => !p.$('navBanner').hidden && !p.$('navBar').hidden), 'the vote is over: the directions card and the timer bar come back');

  console.log('-- drifting again straight after a relocation (without coming back first)');
  await drift(C, C.party.members.get(C.id).lat - 0.09);      // about 10 km farther out than where C is now
  ok(/heading away/.test(C.prompt()), 'moving farther from the new spot asks again');
  C.press('Keep this spot'); await advance(2000);

  console.log('\n-- one "no"');
  console.log('-- relocating where there is nothing to vote on');
  const s9 = spot(A), seen = C.races;
  for (const p of [A, B, C]) p.noPlaces = true;
  C.move(33.69, 73.05); await advance(3000);
  await drift(C, 33.50);
  C.press('Move the meetup'); await advance(2000);
  A.press('Move'); B.press('Move'); await advance(30000);
  ok(spot(A) !== s9 && same(A, B, C) && !A.trip.round && C.races === seen + 1, 'the search replays but no vote opens');
  ok([A, B, C].every((p) => p.toasts.some((t) => /no vote/.test(t)) && p.$('tripMain').textContent !== 'Vote on a place'), 'and everyone is told why');
  for (const p of [A, B, C]) p.noPlaces = false;
  const s2 = spot(A);
  C.move(33.69, 73.05); await advance(3000);
  await drift(C, 33.45);
  C.press('Move the meetup'); await advance(2000);
  B.press('Keep this spot'); await advance(5000);
  ok(spot(A) === s2 && !A.prompt() && !C.prompt() && C.toasts.some((t) => /said no/.test(t)), 'one "no" keeps the spot and tells the requester');
  C.move(33.69, 73.05); await advance(3000);

  console.log('\n-- leaving');
  C.leave(); await advance(5000);
  ok(A.$('tripMain').textContent === 'Waiting for Chand to rejoin', 'others wait for the leaver');
  await advance(200000);
  ok(!A.prompt(), 'no question during the 5 minute window');
  await advance(100000);
  ok(/didn't rejoin/.test(A.prompt()) && /didn't rejoin/.test(B.prompt()), 'after 5 minutes the others are asked');
  A.press('Keep this spot'); await advance(3000);
  ok(spot(A) === s2 && !B.prompt(), '"keep" leaves the spot unchanged');

  console.log('\n-- rejoin, then removed by the leader');
  C.rejoin(); await advance(8000);
  ok(A.party.list().length === 3 && C.trip.status === 'going', 'a leaver can rejoin and receives the trip');
  ok(!B.removeButton('Chand') && A.removeButton('Chand'), 'only the leader can remove people');
  A.removeButton('Chand').onclick(); await advance(1000);
  ok(/Remove Chand/.test(A.prompt()), 'removal asks for confirmation');
  A.press('Remove'); await advance(3000);
  ok(C.removedFromParty && /You were removed/.test(C.prompt()), 'the removed member is told and taken out');
  ok(/Chand was removed/.test(A.prompt()) && /Chand was removed/.test(B.prompt()), 'everyone is asked to carry on or relocate');
  const s3 = spot(A), races = A.races;
  A.press('Relocate'); await advance(3000);
  ok(spot(A) === s3, 'the leader alone cannot relocate');
  B.press('Relocate'); await advance(30000);
  ok(spot(A) !== s3 && same(A, B) && A.trip.round > 0 && A.races === races + 1 && !B.prompt(), 'both agree: new spot, replayed search, new place vote');
  await advance(100000);
  ok(!A.trip.round && A.$('tripMain').textContent !== 'Vote on a place', 'with no votes the vote closes after 90 s and the ping stays');
  C.rejoin(); await advance(10000);
  ok(C.removedFromParty && A.party.list().length === 2, 'a removed member cannot silently rejoin');

  console.log('\n-- offline leader');
  A.offline = true;
  await advance(9 * 60 * 1000);
  ok(B.trip.leader === A.id, 'leader keeps the role at 9 of a 20 minute trip');
  ok(/Ali is offline/.test(B.$('tripSub').textContent), 'others see that the leader is offline');
  const s4 = spot(B);
  await advance(3 * 60 * 1000);
  ok(B.trip.leader === B.id, 'past half the trip the online member takes over');
  ok(B.party.list().length === 2 && spot(B) === s4, 'the silent member is not dropped and the spot stays');
  A.offline = false; A.party.wake(); await advance(5000);
  ok(A.trip.leader === B.id && same(A, B), 'the old leader returns as a normal member');

  console.log('\n-- a phone that loses its own signal');
  A.offline = true;                               // A is not the leader now
  await advance(15 * 60 * 1000);
  ok(A.trip.leader === B.id, 'a cut-off phone does not make itself leader');
  A.offline = false; A.party.wake(); await advance(5000);
  ok(B.trip.leader === B.id && A.trip.leader === B.id && same(A, B), 'and it rejoins cleanly');

  console.log('\n-- ending the trip');
  B.$('endTrip').onclick(); await advance(5000);
  ok(A.trip.status === 'lobby' && B.trip.status === 'lobby' && !A.nav && !B.nav && /0 of 2/.test(A.$('tripMain').textContent), 'the leader ends the trip; ready flags reset');

  console.log('-- voting on a place, after the ping is out and before riding');
  const later = B.trip.endedAt + 1;
  A.party.update({ pick: { lat: 33.70, lon: 73.05, name: 'Cafe early', at: later } }, { urgent: true }); await advance(3000);
  ok(!/Cafe/.test(B.$('tripSub').textContent), 'before the trip no votes or places are shown');
  A.ready(); await advance(2000); B.ready(); await advance(15000);
  ok(A.trip.status === 'going' && A.trip.round > 0 && !A.nav && !B.nav && same(A, B), 'everyone ready: ping out, vote open, nobody riding');
  const vote = async (p, name, lat) => { p.party.update({ pick: { lat, lon: 73.05, name, at: p.trip.round + 1 } }, { urgent: true }); await advance(3000); };
  await vote(A, 'Cafe X', 33.70);
  ok(/1 of 2 voted · leading: Cafe X/.test(B.$('tripSub').textContent), 'a vote shows on the other phone: ' + B.$('tripSub').textContent);
  ok(B.toasts.some((t) => /Ali voted for Cafe X/.test(t)), 'and is announced');
  await vote(B, 'Cafe Y', 33.68); await advance(8000);
  ok(!A.trip.round && /^Cafe [XY]$/.test(A.trip.spot.name) && same(A, B), 'a tie is settled the same way everywhere: ' + A.trip.spot.name);
  ok(A.nav && B.nav, 'then the ride starts');
  const [ra, rb] = [A.reveals.at(-1), B.reveals.at(-1)];
  ok(ra.tied && ra.winner === rb.winner && ra.places.length === 2 && ra.button === "I'm ready", 'both phones reveal the same coin-flip winner with "I\'m ready"');
  ok(!A.toasts.some((t) => /New meetup spot: Cafe [XY]/.test(t)), 'the reveal replaces the message');

  console.log(`\nAll ${checks} party-flow checks passed ✔`);
  process.exit(0);
})().catch((e) => { console.error('\n✘ ' + e.message); process.exit(1); });
