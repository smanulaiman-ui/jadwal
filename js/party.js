/* Jadwal - Party: friends join from their own phones and share live locations.
 *
 * Transport: two free public relays at once, so one being unreachable does not stop the party:
 * ntfy.sh (below) and HiveMQ's MQTT broker (js/relay.js). Whichever copy arrives first counts.
 * ntfy.sh is a pub/sub relay (no account, no API key, CORS enabled).
 *   publish  = POST https://ntfy.sh/<topic>         body = one JSON message
 *   listen   = EventSource https://ntfy.sh/<topic>/sse?since=12h   (replays the last 12 h, then live)
 * The topic name comes from a random 4-letter code, short enough to say aloud (so it can be guessed: U-016).
 * No server of our own: every phone runs the same fair-point search on the same member list,
 * so everyone sees the same answer.
 *
 * Message: { v:1, k:'m'|'bye', id, n:name, mode:'car'|'moto'|'bus'|'walk', lat, lon, ts,
 *            ready?, move?, votes?, pick?, tr? }      tr = shared trip state (see js/trip.js)
 * Everything extra rides on the normal member message, so late joiners get it from the replay.
 * ntfy.sh allows about 250 messages a day per network, so location updates slow down during a trip.
 */
(function (root) {
  'use strict';
  // tests on localhost can point the party at a stand-in relay
  const local = root.location && /^(localhost|127\.0\.0\.1)$/.test(root.location.hostname);
  const BASE = (local && localStorage.getItem('jadwal-relay')) || 'https://ntfy.sh';
  const Trip = root.JadwalTrip;
  const TTL_MS = 3 * 3600 * 1000;      // forget members silent for 3 h
  const MIN_GAP_MS = 12000;            // at most one location update per 12 s (relay rate limits)
  const HEARTBEAT_MS = 90000;
  const TRIP_GAP_MS = 30000;           // during navigation: spare the daily message allowance
  const GRACE_MS = 12000;              // say "reconnecting" only if still cut off after this long

  function randomText(abc, length) {
    const b = new Uint8Array(length);
    crypto.getRandomValues(b);
    return Array.from(b, (x) => abc[x % abc.length]).join('');
  }
  // letters only, without the look-alikes i, l and o
  const newCode = () => randomText('abcdefghjkmnpqrstuvwxyz', 4);
  function deviceId() {
    let id = localStorage.getItem('jadwal-device');
    if (!id) { id = randomText('abcdefghjkmnpqrstuvwxyz23456789', 10); localStorage.setItem('jadwal-device', id); }
    return id;
  }

  class Party {
    /** opts: { code, me: {name, mode}, onChange(members, why), onStatus(text) } */
    constructor(opts) {
      this.code = opts.code; this.topic = 'jadwal-' + opts.code;
      this.onChange = opts.onChange || (() => {}); this.onStatus = opts.onStatus || (() => {});
      this.me = { id: deviceId(), name: opts.me.name, mode: opts.me.mode || 'car', lat: null, lon: null,
        ready: 0, move: null, votes: {}, pick: null };
      // the person who starts the party is its leader; joiners learn the trip state from the others
      this.trip = opts.leader ? { ...Trip.emptyTrip(), rev: 1, by: this.me.id, leader: this.me.id } : Trip.emptyTrip();
      // coming back after the app was closed: carry on with what this phone had said and last knew
      if (opts.restore) {
        const { me = {}, trip } = opts.restore;
        for (const k of ['lat', 'lon', 'ready', 'move', 'votes', 'pick']) if (me[k] != null) this.me[k] = me[k];
        if (trip && Array.isArray(trip.removed)) this.trip = trip;      // anything newer from the others wins
      }
      this.left = new Map();                                    // pressed Leave and not back yet
      this.echo = 0;                                            // when my own message last came back from the relay
      this.members = new Map(); this.lastSent = 0; this.pending = null; this.closed = false;
      this.fails = 0; this.retries = 0;
      this.byes = new Map(); this.heard = new Set(); this.latest = null; this.grace = null;
      const Link = root.JadwalRelay && root.JadwalRelay.Link;
      this.link = Link && Link.supported() ? new Link({
        code: opts.code, id: this.me.id,
        latest: () => this.latest,
        onState: () => this.health(),
        // a kept message was sent earlier: its own time says when the phone was last heard from
        onMessage: (m, kept) => {
          const seen = kept ? Math.min(Date.now(), +m.ts || 0) : Date.now();
          if (Date.now() - seen < 12 * 3600 * 1000) this.incoming(m, seen);
        },
      }) : null;
    }
    start() {
      this.connect();
      if (this.link) this.link.connect();
      this.beat = setInterval(() => { this.publishNow(); this.expire(); }, HEARTBEAT_MS);
      // Phones pause or kill connections while the app is in the background (e.g. while sharing the invite
      // on WhatsApp). When the user comes back, reconnect if needed and re-send our position.
      this.onWake = () => { if (document.visibilityState === 'visible') this.wake(); };
      document.addEventListener('visibilitychange', this.onWake);
      window.addEventListener('online', this.onWake);
      window.addEventListener('pageshow', this.onWake);
      this.publishNow();
    }
    /** (Re)open the live stream. since=12h replays everything missed while disconnected. */
    connect() {
      if (this.closed) return;
      if (this.es) this.es.close();
      clearTimeout(this.rc);
      const es = this.es = new EventSource(`${BASE}/${this.topic}/sse?since=12h`);
      es.addEventListener('open', () => { this.retries = 0; this.health(); });
      es.addEventListener('error', () => {
        if (this.closed || es !== this.es) return;
        // CONNECTING = the browser retries by itself; CLOSED = it gave up, so we retry with back-off
        if (es.readyState === 2) {
          const wait = Math.min(30000, 2000 * 2 ** this.retries++);
          this.rc = setTimeout(() => this.connect(), wait);
        }
        this.health();
      });
      es.addEventListener('message', (e) => {
        let outer, m; try { outer = JSON.parse(e.data); m = JSON.parse(outer.message); } catch (err) { return; }
        // outer.time is the relay's clock: it tells how recently someone was really heard from, even in a replay
        this.incoming(m, outer.time ? Math.min(Date.now(), outer.time * 1000) : Date.now());
      });
    }
    /** A message from either relay. The second copy of a location message is ignored. */
    incoming(m, seen) {
      if (this.closed || !m || m.v !== 1) return;
      if (m.id === this.me.id) this.echo = Math.max(this.echo, seen);
      if (m.k !== 'bye') {
        const key = m.id + '|' + m.ts;
        if (this.heard.has(key)) return;
        this.heard.add(key);
      }
      this.receive(m, seen);
    }
    /** Is at least one relay open? */
    online() { return (!!this.es && this.es.readyState === 1) || (!!this.link && this.link.up); }
    health() {
      if (this.closed) return;
      if (this.online()) { clearTimeout(this.grace); this.grace = null; this.onStatus('connected'); return; }
      if (this.grace) return;
      this.grace = setTimeout(() => {
        this.grace = null;
        if (!this.closed && !this.online() && document.visibilityState === 'visible') this.onStatus('reconnecting');
      }, GRACE_MS);
    }
    /** Can this phone really hear the party right now? A cut-off phone must not act for everyone. */
    connected() {
      const open = (!!this.es && this.es.readyState !== 2) || (!!this.link && this.link.up);
      return open && Date.now() - this.echo < Trip.RULES.offlineMs;
    }
    wake() {
      if (this.closed) return;
      clearTimeout(this.grace); this.grace = null;
      this.connect();     // a suspended phone's stream can look open but be dead: reopen and replay what was missed
      if (this.link) this.link.connect();
      this.publishNow();
    }
    receive(m, seen = Date.now()) {
      if (typeof m.id !== 'string') return;
      if (m.k !== 'bye' && this.byes.get(m.id) >= m.ts) return;      // older than their goodbye
      if (m.k === 'bye') {
        if (m.id !== this.me.id) this.byes.set(m.id, Math.max(+m.ts || 0, this.byes.get(m.id) || 0));
        const old = this.members.get(m.id);
        if (m.id === this.me.id || (old && old.ts > m.ts)) return;
        if (this.members.delete(m.id)) {
          this.left.set(m.id, { id: m.id, name: old.name, joined: old.joined, at: seen, ts: +m.ts || seen });
          this.onChange(this.list(), { left: m.id });
        }
        return;
      }
      let news = false;
      if (m.tr && typeof m.tr === 'object' && Array.isArray(m.tr.removed)) {
        const merged = Trip.mergeTrip(this.trip, m.tr);
        news = merged !== this.trip && merged.rev !== this.trip.rev;
        this.trip = merged;
      }
      // store the sender's own news (their vote, their ready) before announcing the new trip state
      const why = this.store(m, seen) || (news ? { trip: true } : null);
      if (why) this.onChange(this.list(), why);
    }
    /** Record what a message says about its sender; returns what changed, or null if it was ignored. */
    store(m, seen) {
      const gone = this.left.get(m.id);
      if (gone) { if (gone.ts >= m.ts) return null; this.left.delete(m.id); }     // they came back
      const old = this.members.get(m.id);
      if (old && old.ts > m.ts) return null;                  // out-of-order replay
      const lat = +m.lat, lon = +m.lon, hasLoc = isFinite(lat) && isFinite(lon) && m.lat !== null;
      const mine = m.id === this.me.id;
      const rec = { id: m.id, name: String(m.n || 'Friend').slice(0, 24), mode: ['car', 'moto', 'bus', 'walk'].includes(m.mode) ? m.mode : 'car',
        lat: hasLoc ? lat : null, lon: hasLoc ? lon : null, ts: +m.ts || Date.now(), seen: mine ? Date.now() : seen,
        ready: +m.ready || 0, move: m.move && m.move.id ? m.move : null, votes: m.votes || {}, pick: m.pick || null,
        joined: old ? old.joined : gone ? gone.joined : (+m.ts || Date.now()), me: mine };
      if (Date.now() - rec.ts > TTL_MS && this.trip.status !== 'going') { this.members.delete(m.id); return null; }
      this.members.set(m.id, rec);
      return !old ? { joined: m.id } : (old.lat !== rec.lat || old.lon !== rec.lon) ? { moved: m.id } : { updated: m.id };
    }
    expire() {
      if (this.trip.status === 'going') return;               // never drop a silent member mid-trip
      let changed = false;
      for (const [id, m] of this.members) if (id !== this.me.id && Date.now() - m.ts > TTL_MS) { this.members.delete(id); changed = true; }
      if (changed) this.onChange(this.list(), { expired: true });
    }
    /** Members in join order (that order decides each person's colour, identically on every phone). */
    list() {
      return [...this.members.values()].filter((m) => !this.trip.removed.includes(m.id))
        .sort((a, b) => a.joined - b.joined || (a.id < b.id ? -1 : 1));
    }
    leftList() { return [...this.left.values()].filter((l) => !this.trip.removed.includes(l.id)); }
    /** Change the shared trip state (new revision) and tell everyone now. */
    setTrip(patch) {
      this.trip = { ...this.trip, ...patch, rev: this.trip.rev + 1, by: this.me.id };
      this.publishNow();
      this.onChange(this.list(), { trip: true });
    }
    update(patch, { urgent = false } = {}) {
      Object.assign(this.me, patch);
      // this phone shows its own change at once, even while the network message is being throttled
      const mine = this.members.get(this.me.id);
      if (mine) {
        const moved = 'lat' in patch && (mine.lat !== patch.lat || mine.lon !== patch.lon);
        Object.assign(mine, { name: this.me.name, mode: this.me.mode, lat: this.me.lat, lon: this.me.lon });
        if (moved && !urgent) this.onChange(this.list(), { moved: this.me.id });
      }
      if (urgent) { clearTimeout(this.pending); this.pending = null; this.publishNow(); return; }
      if (this.pending) return;                               // already queued: it will carry the latest values
      const gap = this.trip.status === 'going' ? TRIP_GAP_MS : MIN_GAP_MS;
      this.pending = setTimeout(() => this.publishNow(), Math.max(0, gap - (Date.now() - this.lastSent)));
    }
    publishNow() {
      if (this.closed) return;
      this.lastSent = Date.now();
      clearTimeout(this.pending); this.pending = null;
      const me = this.me;
      // never reuse a timestamp: receivers treat (phone, ts) as one message and drop the repeat
      this.stamp = Math.max(Date.now(), (this.stamp || 0) + 1);
      const m = { v: 1, k: 'm', id: me.id, n: me.name, mode: me.mode, lat: me.lat, lon: me.lon, ts: this.stamp,
        ready: me.ready || undefined, move: me.move || undefined, pick: me.pick || undefined,
        votes: Object.keys(me.votes).length ? me.votes : undefined, tr: this.trip.rev ? this.trip : undefined };
      this.receive(m);                                         // show myself instantly
      this.latest = m;
      if (this.link) this.link.send(m);
      return this.post(m);
    }
    /** Send one message, retrying quietly; only report a problem if it keeps failing while the app is open. */
    async post(m, tries = 3) {
      for (let i = 0; i < tries && !this.closed; i++) {
        try {
          const r = await fetch(`${BASE}/${this.topic}`, { method: 'POST', body: JSON.stringify(m), keepalive: true });
          if (r.ok) { if (this.fails) { this.fails = 0; this.onStatus('connected'); } return true; }
          if (this.link && this.link.up) return false;                            // the other relay has it
          if (r.status === 429) await new Promise((res) => setTimeout(res, 6000));   // relay rate limit: back off
        } catch (e) { if (this.link && this.link.up) return false; /* else offline or blocked: retry */ }
        await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
      }
      if (this.link && this.link.up) return false;
      this.fails++;
      if (document.visibilityState === 'visible') this.onStatus(this.fails >= 2 ? 'offline' : 'retrying');
      return false;
    }
    leave() {
      this.closed = true; clearInterval(this.beat); clearTimeout(this.pending); clearTimeout(this.rc); clearTimeout(this.grace);
      const bye = { v: 1, k: 'bye', id: this.me.id, ts: Date.now() };
      if (this.link) this.link.close(bye);
      document.removeEventListener('visibilitychange', this.onWake);
      window.removeEventListener('online', this.onWake); window.removeEventListener('pageshow', this.onWake);
      if (this.es) this.es.close();
      fetch(`${BASE}/${this.topic}`, { method: 'POST', keepalive: true,
        body: JSON.stringify(bye) }).catch(() => {});
    }
  }

  root.JadwalParty = { Party, newCode };
})(typeof window !== 'undefined' ? window : globalThis);
