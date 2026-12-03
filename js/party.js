/* Jadwal - Party: friends join from their own phones and share live locations.
 *
 * Transport: ntfy.sh, a free public pub/sub relay (no account, no API key, CORS enabled).
 *   publish  = POST https://ntfy.sh/<topic>         body = one JSON message
 *   listen   = EventSource https://ntfy.sh/<topic>/sse?since=12h   (replays the last 12 h, then live)
 * The topic name is the party's secret: a random 10-character code, shared as a link.
 * No server of our own: every phone runs the same fair-point search on the same member list,
 * so everyone sees the same answer.
 *
 * Message: { v:1, k:'m'|'bye', id, n:name, mode:'car'|'bus'|'walk', lat, lon, ts }
 */
(function (root) {
  'use strict';
  const BASE = 'https://ntfy.sh';
  const TTL_MS = 3 * 3600 * 1000;      // forget members silent for 3 h
  const MIN_GAP_MS = 12000;            // at most one location update per 12 s (relay rate limits)
  const HEARTBEAT_MS = 90000;

  function newCode() {
    const abc = 'abcdefghjkmnpqrstuvwxyz23456789', b = new Uint8Array(10);
    crypto.getRandomValues(b);
    return Array.from(b, (x) => abc[x % abc.length]).join('');
  }
  function deviceId() {
    let id = localStorage.getItem('jadwal-device');
    if (!id) { id = newCode(); localStorage.setItem('jadwal-device', id); }
    return id;
  }

  class Party {
    /** opts: { code, me: {name, mode}, onChange(members, why), onStatus(text) } */
    constructor(opts) {
      this.code = opts.code; this.topic = 'jadwal-' + opts.code;
      this.onChange = opts.onChange || (() => {}); this.onStatus = opts.onStatus || (() => {});
      this.me = { id: deviceId(), name: opts.me.name, mode: opts.me.mode || 'car', lat: null, lon: null };
      this.members = new Map(); this.lastSent = 0; this.pending = null; this.closed = false;
      this.fails = 0; this.retries = 0;
    }
    start() {
      this.connect();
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
      es.addEventListener('open', () => { this.retries = 0; this.onStatus('connected'); });
      es.addEventListener('error', () => {
        if (this.closed || es !== this.es) return;
        // CONNECTING = the browser retries by itself; CLOSED = it gave up, so we retry with back-off
        if (es.readyState === 2) {
          const wait = Math.min(30000, 2000 * 2 ** this.retries++);
          this.rc = setTimeout(() => this.connect(), wait);
        }
        if (document.visibilityState === 'visible') this.onStatus('reconnecting');
      });
      es.addEventListener('message', (e) => {
        let outer, m; try { outer = JSON.parse(e.data); m = JSON.parse(outer.message); } catch (err) { return; }
        if (m && m.v === 1) this.receive(m);
      });
    }
    wake() {
      if (this.closed) return;
      if (!this.es || this.es.readyState === 2) this.connect();
      this.publishNow();
    }
    receive(m) {
      if (typeof m.id !== 'string') return;
      if (m.k === 'bye') { if (this.members.delete(m.id)) this.onChange(this.list(), { left: m.id }); return; }
      const old = this.members.get(m.id);
      if (old && old.ts > m.ts) return;                       // out-of-order replay
      const lat = +m.lat, lon = +m.lon, hasLoc = isFinite(lat) && isFinite(lon) && m.lat !== null;
      const rec = { id: m.id, name: String(m.n || 'Friend').slice(0, 24), mode: ['car', 'bus', 'walk'].includes(m.mode) ? m.mode : 'car',
        lat: hasLoc ? lat : null, lon: hasLoc ? lon : null, ts: +m.ts || Date.now(),
        joined: old ? old.joined : (+m.ts || Date.now()), me: m.id === this.me.id };
      this.members.set(m.id, rec);
      if (Date.now() - rec.ts > TTL_MS) { this.members.delete(m.id); return; }
      const why = !old ? { joined: m.id } : (old.lat !== rec.lat || old.lon !== rec.lon) ? { moved: m.id } : { updated: m.id };
      this.onChange(this.list(), why);
    }
    expire() {
      let changed = false;
      for (const [id, m] of this.members) if (id !== this.me.id && Date.now() - m.ts > TTL_MS) { this.members.delete(id); changed = true; }
      if (changed) this.onChange(this.list(), { expired: true });
    }
    /** Members in join order (that order decides each person's colour, identically on every phone). */
    list() { return [...this.members.values()].sort((a, b) => a.joined - b.joined || (a.id < b.id ? -1 : 1)); }
    update(patch, { urgent = false } = {}) {
      Object.assign(this.me, patch);
      const wait = urgent ? 0 : Math.max(0, MIN_GAP_MS - (Date.now() - this.lastSent));
      clearTimeout(this.pending);
      this.pending = setTimeout(() => this.publishNow(), wait);
    }
    publishNow() {
      if (this.closed) return;
      this.lastSent = Date.now();
      const m = { v: 1, k: 'm', id: this.me.id, n: this.me.name, mode: this.me.mode, lat: this.me.lat, lon: this.me.lon, ts: Date.now() };
      this.receive(m);                                         // show myself instantly
      return this.post(m);
    }
    /** Send one message, retrying quietly; only report a problem if it keeps failing while the app is open. */
    async post(m, tries = 3) {
      for (let i = 0; i < tries && !this.closed; i++) {
        try {
          const r = await fetch(`${BASE}/${this.topic}`, { method: 'POST', body: JSON.stringify(m), keepalive: true });
          if (r.ok) { if (this.fails) { this.fails = 0; this.onStatus('connected'); } return true; }
          if (r.status === 429) await new Promise((res) => setTimeout(res, 6000));   // relay rate limit: back off
        } catch (e) { /* offline, backgrounded or blocked: retry */ }
        await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
      }
      this.fails++;
      if (document.visibilityState === 'visible') this.onStatus(this.fails >= 2 ? 'offline' : 'retrying');
      return false;
    }
    leave() {
      this.closed = true; clearInterval(this.beat); clearTimeout(this.pending); clearTimeout(this.rc);
      document.removeEventListener('visibilitychange', this.onWake);
      window.removeEventListener('online', this.onWake); window.removeEventListener('pageshow', this.onWake);
      if (this.es) this.es.close();
      fetch(`${BASE}/${this.topic}`, { method: 'POST', body: JSON.stringify({ v: 1, k: 'bye', id: this.me.id, ts: Date.now() }) }).catch(() => {});
    }
  }

  root.JadwalParty = { Party, newCode };
})(typeof window !== 'undefined' ? window : globalThis);
