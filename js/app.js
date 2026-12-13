/* Jadwal - UI: map, friends & party, transport-aware search + race animation, automatic road
 * conditions, nearby-place suggestions, group ride simulation, GPS navigation, PWA bits. */
(function () {
  'use strict';
  const GraphLib = window.JadwalGraph, A = window.JadwalAlgo, Cond = window.JadwalConditions;
  const PartyLib = window.JadwalParty, Basemap = window.JadwalBasemap;

  // iOS dark-mode system colours, in this order (AGENTS.md rule)
  const COLORS = [
    { name: 'Orange', hex: '#FF9F0A' }, { name: 'Pink', hex: '#FF375F' }, { name: 'Teal', hex: '#64D2FF' },
    { name: 'Purple', hex: '#BF5AF2' }, { name: 'Green', hex: '#30D158' },
  ];
  const MAX_FRIENDS = 5;
  const MODE_ORDER = ['car', 'moto', 'bus', 'walk'];
  const MODE_INFO = { car: { label: 'Car', icon: 'car' }, moto: { label: 'Bike', icon: 'moto' }, bus: { label: 'Bus', icon: 'bus' }, walk: { label: 'On foot', icon: 'walk' } };
  const HAZARD_STYLE = {
    block: { color: '#FF453A', icon: 'xmark', label: 'Road closed', reach: 150 },
    checkpoint: { color: '#5E5CE6', icon: 'police', label: 'Police stop (+7 min)', reach: 150 },
    jam: { color: '#FF9F0A', icon: 'warn', label: 'Traffic jam (3× slower)', reach: 500 },
  };
  const VENUE_ICON = { cafe: 'cup', ice_cream: 'cup', restaurant: 'fork', fast_food: 'fork', food_court: 'fork', cinema: 'film' };
  const RIDE_SPEEDUP = 60; // 1 real second = 1 simulated minute
  const svg = (name) => `<svg><use href="#i-${name}"/></svg>`;

  const $ = (id) => document.getElementById(id);
  const touchUI = matchMedia('(pointer: coarse)').matches;
  const mobileMQ = matchMedia('(max-width: 800px)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const tapWord = touchUI ? 'Tap' : 'Click';
  const state = {
    g: null, friends: [], tool: null, basemap: null,
    slow: null, fast: null, shown: null, target: -1, venue: null,
    costs: [], offsets: [], routes: [], routeLayer: null, floodHold: null, meetMarker: null, activeConds: [],
    hazards: new Map(), hazardSeq: 1, segHazard: new Map(),
    anim: null, ride: null, nav: null, venueLayer: null, nextId: 1, party: null, partyWatch: null,
    tripSpot: null,          // { node, name } while a party trip has a locked meetup spot
  };

  /* ---------------- helpers ---------------- */
  const fmtInt = (n) => Math.round(n).toLocaleString('en-US');
  const fmtKm = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);
  const fmtMin = (s) => {
    if (!isFinite(s)) return '∞';
    const m = Math.max(1, Math.round(s / 60));
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
  };
  let toastTimer;
  function toast(msg, ms = 3200) {
    const t = $('toast'); t.textContent = msg; t.hidden = false; t.classList.remove('out');
    t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.classList.add('out'); toastTimer = setTimeout(() => { t.hidden = true; }, 260); }, ms);
  }
  function setStatus(msg, cls = '') { const s = $('status'); s.textContent = msg; s.className = 'status ' + cls; }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  const initial = (name) => escapeHtml(((name || '?').trim()[0] || '?').toUpperCase());
  const setRowLabel = (btn, text) => { btn.querySelector('b').textContent = text; };
  function isPeak() {
    const v = $('traffic').value;
    if (v === 'all') return true;
    if (v === 'off') return false;
    const d = new Date(), h = d.getHours() + d.getMinutes() / 60;
    return d.getDay() !== 0 && ((h >= 8 && h < 10) || (h >= 16 && h < 19.5));
  }
  /** Automatic conditions (known hotspots active now) + anything the user reported by hand. */
  function hazardMap() {
    const { hazards, active } = Cond.current(state.g, { mode: $('traffic').value });
    state.activeConds = active;
    for (const h of state.hazards.values()) for (const s of h.segs) hazards.set(s, { type: h.type });
    return hazards;
  }
  /** One cost array per friend, by how they travel (cars share one array, etc.). */
  function currentCosts() {
    const hz = hazardMap(), peak = isPeak(), byMode = new Map();
    state.costs = state.friends.map((f) => {
      if (!byMode.has(f.mode)) byMode.set(f.mode, A.buildCosts(state.g, hz, { peak }, f.mode));
      return byMode.get(f.mode);
    });
    state.offsets = state.friends.map((f) => A.MODES[f.mode].startDelay);
    renderConditions();
    return { costs: state.costs, offsets: state.offsets };
  }

  /* ---------------- map ---------------- */
  const map = L.map('map', { zoomControl: false, minZoom: 10, maxZoom: 18 }).setView([33.6844, 73.0479], 12);
  L.control.zoom({ position: 'topright' }).addTo(map);
  Basemap.addBasemap(map).then((kind) => { state.basemap = kind; });
  map.createPane('flood').style.zIndex = 420;
  map.createPane('hazards').style.zIndex = 425;
  map.createPane('routes').style.zIndex = 430;
  state.routeLayer = L.layerGroup().addTo(map);
  state.venueLayer = L.layerGroup().addTo(map);
  state.condLayer = L.layerGroup().addTo(map);

  /** Keep results clear of the floating sheet / pop-up when framing the map. */
  function padOpts() {
    if (document.body.classList.contains('starting')) return { paddingTopLeft: [30, 60], paddingBottomRight: [30, 170], maxZoom: 15 };
    if (mobileMQ.matches) {
      const sheetH = $('panel').dataset.sheet === 'peek' ? 100 : $('panel').getBoundingClientRect().height;
      const extra = $('suggest').hidden ? 0 : 230;
      return { paddingTopLeft: [28, 70], paddingBottomRight: [28, sheetH + extra + 20], maxZoom: 15 };
    }
    return { paddingTopLeft: [420, 50], paddingBottomRight: [60, $('suggest').hidden ? 50 : 270], maxZoom: 15 };
  }
  function fitResult() {
    if (state.target < 0) return;
    const g = state.g, pts = state.friends.map((f) => [f.lat, f.lon]);
    pts.push([g.lat[state.target], g.lon[state.target]]);
    map.fitBounds(L.latLngBounds(pts), padOpts());
  }

  /* ---------------- flood-fill canvas (60 FPS animation layer) ---------------- */
  const FLOOD_SHADE = 0.68;            // flood lines use friend colours darkened to 68% brightness
  function shade(hex, k) {
    const n = parseInt(hex.slice(1), 16), c = (v) => Math.round(v * k);
    return `rgb(${c(n >> 16)}, ${c((n >> 8) & 255)}, ${c(n & 255)})`;
  }
  class FloodLayer {
    constructor(map) {
      this.map = map; this.log = null; this.drawn = 0; this.from = 0; this.proj = new Map(); this.pad = 0.25;
      this.canvas = L.DomUtil.create('canvas', 'flood-canvas', map.getPane('flood'));
      this.ctx = this.canvas.getContext('2d');
      L.DomUtil.addClass(this.canvas, 'leaflet-zoom-animated');      // glide with Leaflet's zoom animation
      this.canvas.style.transformOrigin = '0 0';
      map.on('moveend resize viewreset', () => this.reset());
      // while a zoom or drag is still going on, stretch / refill what is drawn instead of hiding it
      map.on('zoomanim', (e) => this.stretch(e.center, e.zoom));
      map.on('zoom', () => this.stretch(map.getCenter(), map.getZoom()));
      map.on('move', () => this.refill());
    }
    stretch(center, zoom) {
      if (!this.corner) return;
      L.DomUtil.setTransform(this.canvas, this.map._latLngToNewLayerPoint(this.corner, zoom, center), this.map.getZoomScale(zoom, this.zoom));
    }
    /** Dragged past the drawn margin: redraw (at most ~7 times a second). */
    refill() {
      if (!this.log || this.map.getZoom() !== this.zoom || performance.now() - this.at < 150) return;
      const off = this.map.containerPointToLayerPoint([0, 0]).subtract(this.topLeft), size = this.map.getSize();
      if (off.x < 0 || off.y < 0 || off.x + size.x > this.w || off.y + size.y > this.h) this.reset();
    }
    projection(z) {
      if (this.proj.has(z)) return this.proj.get(z);
      const g = state.g, scale = 256 * Math.pow(2, z);
      const x = new Float32Array(g.N), y = new Float32Array(g.N);
      for (let i = 0; i < g.N; i++) {
        x[i] = (g.lon[i] + 180) / 360 * scale;
        const s = Math.sin(g.lat[i] * Math.PI / 180);
        y[i] = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale;
      }
      const p = { x, y }; this.proj.set(z, p); return p;
    }
    reset() {
      if (!state.g) return;
      const size = this.map.getSize(), p = this.pad, dpr = window.devicePixelRatio || 1;
      const w = Math.round(size.x * (1 + 2 * p)), h = Math.round(size.y * (1 + 2 * p));
      const topLeft = this.map.containerPointToLayerPoint([-size.x * p, -size.y * p]).round();
      L.DomUtil.setPosition(this.canvas, topLeft);
      this.topLeft = topLeft; this.w = w; this.h = h; this.at = performance.now();
      this.zoom = this.map.getZoom(); this.corner = this.map.layerPointToLatLng(topLeft);
      this.canvas.width = w * dpr; this.canvas.height = h * dpr;
      this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const origin = this.map.getPixelOrigin();
      this.ox = origin.x + topLeft.x; this.oy = origin.y + topLeft.y;
      this.p = this.projection(this.map.getZoom());
      if (this.log) this.drawRange(this.from, this.drawn);
    }
    /** solo = one-by-one: only the current friend's flood is on screen (see wipeFrom). */
    start(log, friends, solo = false) {
      this.log = log; this.solo = solo; this.drawn = 0; this.from = 0;
      this.colors = friends.map((f) => shade(f.color.hex, FLOOD_SHADE));
      this.reset();
    }
    /** One-by-one: erase the previous friend's flood and continue from log index i. */
    wipeFrom(i) { this.from = this.drawn = i; this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); }
    clear() { this.log = null; this.drawn = 0; this.from = 0; this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); }
    advance(to) { const from = this.drawn; this.drawn = Math.min(to, this.log.n); this.drawRange(from, this.drawn); }
    drawRange(a, b) {
      if (b <= a) return;
      const L_ = this.log, px = this.p.x, py = this.p.y, ox = this.ox, oy = this.oy;
      const paths = this.colors.map(() => new Path2D());
      for (let i = a; i < b; i++) {
        const par = L_.parent[i]; if (par < 0) continue;
        const n = L_.node[i], path = paths[L_.src[i]];
        path.moveTo(px[par] - ox, py[par] - oy); path.lineTo(px[n] - ox, py[n] - oy);
      }
      const ctx = this.ctx;
      // normal blending: overlaps mix into a tint of both colours instead of adding up to white
      ctx.globalCompositeOperation = 'source-over'; ctx.lineCap = 'round';
      ctx.lineWidth = this.map.getZoom() >= 15 ? 3 : 1.8; ctx.globalAlpha = this.solo ? 0.85 : 0.6;
      paths.forEach((p, i) => { ctx.strokeStyle = this.colors[i]; ctx.stroke(p); });
      ctx.globalAlpha = 1;
    }
  }
  const flood = new FloodLayer(map);
  /* The all-at-once search stays drawn after it ends, meeting at the ping, until navigation or a ride starts, the party's spot is
   * decided, or the friends / meetup change (then it would show a stale picture). Routine recalculations leave it alone. */
  const floodSig = () => state.friends.map((f) => f.node + ':' + f.mode).join('|') + '|' + (state.tripSpot ? state.tripSpot.node : '') + '|' + (state.venue ? state.venue.name : '');
  function dropFlood() { flood.clear(); state.floodHold = null; }

  /* ---------------- friends ---------------- */
  function pinIcon(f) {
    return L.divIcon({ className: '', iconSize: [30, 40], iconAnchor: [15, 40],
      html: `<div class="pin${f.me ? ' me' : ''}" style="background:${f.color.hex}">${initial(f.name)}</div><div class="pin-tail"></div>` });
  }
  const ARABIC = /[؀-ۿݐ-ݿ]/;
  /** Nearest named area, preferring English/Latin names (many OSM names here are Urdu only). */
  function placeName(lat, lon) {
    const g = state.g; let best = null, bd = 2500, any = null, ad = 2500;
    for (const p of g.places) {
      const d = GraphLib.haversine(lat, lon, p[1], p[2]);
      if (d < ad) { ad = d; any = p[0]; }
      if (d < bd && !ARABIC.test(p[0])) { bd = d; best = p[0]; }
    }
    if (best) return best;
    const node = g.nearestNode(lat, lon);
    for (let k = g.incStart[node]; k < g.incStart[node + 1]; k++) { const n = g.names[g.segName[g.incSeg[k]]]; if (n && !ARABIC.test(n)) return n; }
    return any || `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  }
  function inArea(lat, lon) { const [s, w, n, e] = state.g.bbox; return lat >= s && lat <= n && lon >= w && lon <= e; }

  function addFriend(lat, lon, name, mode = 'car', extra = {}) {
    if (state.friends.length >= MAX_FRIENDS) { toast(`Up to ${MAX_FRIENDS} friends.`); return null; }
    if (!inArea(lat, lon)) { toast('That spot is outside the mapped Islamabad area.'); return null; }
    const used = new Set(state.friends.map((f) => f.color.name));
    const color = extra.color || COLORS.find((c) => !used.has(c.name));
    const f = { id: state.nextId++, color, name: name || color.name, lat, lon, node: state.g.nearestNode(lat, lon),
      mode: MODE_INFO[mode] ? mode : 'car', pid: extra.pid || null, me: !!extra.me };
    const draggable = !state.party || f.me;
    f.marker = L.marker([lat, lon], { draggable, icon: pinIcon(f), autoPan: true, zIndexOffset: 500 }).addTo(map);
    f.marker.on('click', () => { if (state.party && f.pid && tripUI) tripUI.profile(f.pid); });
    f.marker.on('drag', () => onPinMove(f, false));
    f.marker.on('dragend', () => onPinMove(f, true));
    f.where = placeName(lat, lon);
    state.friends.push(f);
    if (!extra.silent) { renderFriends(); afterFriendsChanged(); }
    return f;
  }
  function removeFriend(f, { silent = false } = {}) {
    map.removeLayer(f.marker);
    state.friends = state.friends.filter((x) => x !== f);
    if (!silent) { renderFriends(); afterFriendsChanged(); }
  }
  function moveFriend(f, lat, lon) {
    if (!inArea(lat, lon)) { toast('Outside the mapped Islamabad area.'); f.marker.setLatLng([f.lat, f.lon]); return false; }
    f.lat = lat; f.lon = lon; f.node = state.g.nearestNode(lat, lon); f.marker.setLatLng([lat, lon]);
    return true;
  }
  let dragTimer = 0;
  function onPinMove(f, final) {
    const ll = f.marker.getLatLng();
    if (!moveFriend(f, ll.lat, ll.lng)) return;
    if (final) {
      f.where = placeName(f.lat, f.lon); renderFriends();
      if (state.party && f.me) { $('partyGps').checked = false; stopPartyGps(); state.party.update({ lat: f.lat, lon: f.lon }, { urgent: true }); }
    }
    if (!$('liveRecalc').checked && !final) return;
    const now = performance.now();
    if (!final && now - dragTimer < 90) return;
    dragTimer = now;
    if (state.friends.length >= 2 && (state.shown || final)) recalc({ full: final });
  }
  function setMode(f, mode) {
    f.mode = mode; renderFriends();
    if (state.party && f.me) state.party.update({ mode }, { urgent: true });
    if (state.shown) { recalc({ full: true }); toast(`${f.name} goes by ${MODE_INFO[mode].label.toLowerCase()}. Meetup updated.`); }
    updateHash();
  }
  function renderFriends() {
    const ul = $('friends'), seen = new Set([...ul.children].map((li) => li.dataset.id)); ul.innerHTML = '';
    const inParty = !!state.party;
    state.friends.forEach((f, i) => {
      f.marker.setIcon(pinIcon(f));
      const mine = !inParty || f.me;
      const li = document.createElement('li'); li.className = 'friend' + (seen.has(String(f.id)) ? '' : ' enter'); li.dataset.id = f.id;
      li.innerHTML = `<span class="avatar" style="background:${f.color.hex}">${initial(f.name)}</span>
        <span class="who"><input class="name" value="${escapeHtml(f.name)}" aria-label="Friend ${i + 1} name" ${mine ? '' : 'readonly'}>
          <span class="where">${f.me ? 'You · ' : ''}${escapeHtml(f.where)}</span></span>
        <button class="mode-btn" title="How ${escapeHtml(f.name)} travels" ${mine ? '' : 'disabled'}>${svg(MODE_INFO[f.mode].icon)}${MODE_INFO[f.mode].label}</button>
        ${mine ? `<button class="icon-btn" title="Use my location">${svg('locate')}</button>` : ''}
        ${inParty ? '' : `<button class="icon-btn del" title="Remove">${svg('minus')}</button>`}`;
      const nameEl = li.querySelector('input.name');
      nameEl.addEventListener('change', () => {
        f.name = nameEl.value.trim() || f.color.name; renderFriends(); renderTrips(); renderMeSelect();
        if (state.party && f.me) { localStorage.setItem('jadwal-name', f.name); state.party.update({ name: f.name }, { urgent: true }); }
        updateHash();
      });
      const modeBtn = li.querySelector('.mode-btn');
      if (mine) modeBtn.onclick = () => setMode(f, MODE_ORDER[(MODE_ORDER.indexOf(f.mode) + 1) % MODE_ORDER.length]);
      li.querySelector('.avatar').onclick = () => { map.setView([f.lat, f.lon], 15); if (inParty && f.pid) tripUI.profile(f.pid); };
      const [loc, del] = [li.querySelector('.icon-btn:not(.del)'), li.querySelector('.icon-btn.del')];
      if (loc) loc.onclick = () => locate((lat, lon) => {
        if (moveFriend(f, lat, lon)) {
          f.where = placeName(lat, lon); renderFriends();
          if (state.party && f.me) state.party.update({ lat, lon }, { urgent: true });
          if (state.friends.length >= 2) recalc({ full: true });
        }
      });
      if (del) del.onclick = () => removeFriend(f);
      ul.appendChild(li);
    });
    if (!state.friends.length) ul.innerHTML = `<li class="friends-empty"><span class="pin-demo"><i></i><i></i>${svg('ping')}</span>
      <span><b>${inParty ? 'Waiting for friends' : 'No friends yet'}</b><small>${inParty ? 'They appear here as they join' : `${tapWord} the map to drop a pin`}</small></span></li>`;
    $('friendHint').textContent = inParty
      ? 'Everyone who joins the party appears here with their live location.'
      : state.friends.length < 2
        ? `${tapWord} the map to add 2–5 friends, or start a party so everyone adds themselves. Tap a mode to change how someone travels.`
        : `Drag pins to adjust. Tap Car / Bus / On foot to change how someone travels.`;
    $('addFriend').hidden = inParty;
    renderMeSelect();
  }
  function afterFriendsChanged() {
    const ok = state.friends.length >= 2;
    $('race').disabled = !ok;
    stopAnim(); stopRide();
    if (ok && state.shown) recalc({ full: true });
    if (!ok) clearResult();
    updateHash();
  }
  function locate(cb) {
    if (!navigator.geolocation) { toast('Location is not available in this browser.'); return; }
    navigator.geolocation.getCurrentPosition((p) => cb(p.coords.latitude, p.coords.longitude),
      () => toast('Could not get your location (permission denied?).'), { enableHighAccuracy: true, timeout: 10000 });
  }

  /* ---------------- search ---------------- */
  const norm = (s) => s.toLowerCase().replace(/[\s\-_.]/g, '');
  $('search').addEventListener('input', () => {
    const q = norm($('search').value), box = $('searchResults');
    if (q.length < 2 || !state.g) { box.hidden = true; return; }
    const out = [];
    for (const p of state.g.places) if (norm(p[0]).includes(q)) out.push({ name: p[0], lat: p[1], lon: p[2], kind: 'area' });
    out.sort((a, b) => (norm(a.name) === q ? -1 : 0) - (norm(b.name) === q ? -1 : 0) || a.name.length - b.name.length);
    for (const p of state.g.pois) { if (out.length >= 30) break; if (norm(p[3]).includes(q)) out.push({ name: p[3], lat: p[0], lon: p[1], kind: p[2] }); }
    box.innerHTML = '';
    out.slice(0, 8).forEach((r) => {
      const b = document.createElement('button');
      b.innerHTML = `${escapeHtml(r.name)}<small>${escapeHtml(r.kind.replace('_', ' '))}</small>`;
      b.onclick = () => {
        box.hidden = true; $('search').value = '';
        map.setView([r.lat, r.lon], 15);
        if (state.party) { toast('Map moved there.'); return; }
        if (state.friends.length < MAX_FRIENDS) addFriend(r.lat, r.lon);
        else toast('Map moved there. Remove a friend to add a new pin.');
      };
      box.appendChild(b);
    });
    if (!out.length) box.innerHTML = '<button disabled>No matches in the offline index</button>';
    box.hidden = false;
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) $('searchResults').hidden = true; });

  /* ---------------- search + results ---------------- */
  function computeBoth(record) {
    const g = state.g, { costs, offsets } = currentCosts(), sources = state.friends.map((f) => f.node);
    state.fast = A.simultaneous(g, sources, costs, { record, offsets });
    state.slow = A.sequential(g, sources, costs, { record, offsets });
  }
  let slowTimer = 0;
  /** Recalculate without animation (pin moved, mode changed, party update, conditions, venue chosen). */
  /** In a party the meetup stays a surprise until the trip starts. */
  const secretMeetup = () => !!state.party && !state.tripSpot;
  function recalc({ full = false } = {}) {
    if (secretMeetup()) { stopAnim(); if (state.shown) clearResult(); return; }
    const fixed = state.tripSpot || state.venue;
    if (state.friends.length < (state.tripSpot ? 1 : 2) || !state.g) return;
    stopAnim(); if (state.floodHold !== floodSig()) dropFlood();
    const g = state.g, { costs, offsets } = currentCosts(), sources = state.friends.map((f) => f.node);
    // mid-ride the destination is locked in: just reroute the moving cars around the change
    if (state.ride) { rerouteRiders(); return; }
    let res;
    if (fixed) res = A.toTarget(g, sources, fixed.node, costs, offsets);
    else { res = A.simultaneous(g, sources, costs, { record: false, offsets }); state.fast = res; }
    showResult(res, { keepVenues: !!state.venue });
    clearTimeout(slowTimer);
    if (!fixed) {
      // the exhaustive search is only needed for the comparison numbers: do it when the user pauses
      slowTimer = setTimeout(() => {
        state.slow = A.sequential(g, sources, costs, { record: false, offsets });
        renderStats(state.fast);
      }, full ? 30 : 400);
    }
    updateHash();
  }

  /** The one main action: race one-by-one vs all-at-once on the map, then show the meetup ping. */
  function findPing() {
    if (state.friends.length < 2 || !state.g) return;
    hideSuggest(); state.venue = null; $('backToFair').hidden = true;
    if (!$('showAnim').checked) {
      recalc({ full: true });
      if (state.target >= 0) setStatus(`Found the fairest spot · longest trip ${fmtMin(state.shown.longest)}`, 'ok');
      afterFound(); return;
    }
    peekOnMobile();
    run('sequential', () => { state.anim = setTimeout(() => run('simultaneous', afterFound), 900); });
  }
  function afterFound() {
    if (state.target < 0) return;
    fitResult();
    if (!mobileMQ.matches) $('panel').scrollTo({ top: $('resultCard').offsetTop - 12, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    setTimeout(() => { if (state.target >= 0 && !state.anim) { showSuggest(); fitResult(); } }, 650);   // frame the paths again: the pop-up now covers the bottom
  }
  function run(mode, then) {
    if (state.friends.length < 2) return;
    stopAnim(); stopRide(); clearResult(true);
    computeBoth(true);
    const res = mode === 'sequential' ? state.slow : state.fast;
    // same drawing rate for both, so the smart way visibly finishes sooner
    const speed = +$('speed').value;
    const rate = Math.max(20, state.slow.log.n / ((48 / speed) * 60));
    const solo = mode === 'sequential';
    flood.start(res.log, state.friends, solo);
    const bounds = [];   // one-by-one: log index where each next friend's search begins (log is grouped by friend)
    if (solo) for (let i = 1; i < res.log.n; i++) if (res.log.src[i] !== res.log.src[i - 1]) bounds.push(i);
    const HOLD_MS = 550;
    let shown = 0;
    const tick = () => {
      const next = bounds.length ? bounds[0] : res.log.n;
      shown = Math.min(next, shown + rate);
      flood.advance(Math.floor(shown));
      if (solo && bounds.length && shown >= next) {   // this friend is done: hold, wipe, start the next one
        bounds.shift();
        state.anim = setTimeout(() => { flood.wipeFrom(next); state.anim = requestAnimationFrame(tick); }, HOLD_MS);
        return;
      }
      const i = Math.max(0, Math.floor(shown) - 1);
      if (solo) {
        const f = state.friends[res.log.src[i]];
        setStatus(`1 of 2 · One-by-one: searching the whole city from ${f.name} (${res.log.src[i] + 1}/${state.friends.length})`);
      } else setStatus('2 of 2 · All-at-once: every search grows together until they meet');
      if (shown < res.log.n) state.anim = requestAnimationFrame(tick);
      else {
        state.anim = null; showResult(res);
        if (!solo) state.floodHold = floodSig();                 // keep the meeting search on the map
        if (solo) setStatus(`One-by-one checked ${fmtInt(res.work)} roads. Now the smart way…`);
        else doneStatus();
        if (then) then();
      }
    };
    state.anim = requestAnimationFrame(tick);
  }
  function doneStatus() {
    if (!state.fast || state.fast.meet < 0) return;
    const saved = 100 * (1 - state.fast.work / state.slow.work);
    setStatus(`Found the fairest spot · ${saved.toFixed(0)}% less work than one-by-one`, 'ok');
  }
  function stopAnim() { if (state.anim) { cancelAnimationFrame(state.anim); clearTimeout(state.anim); } state.anim = null; }

  function showResult(res, { keepVenues = false } = {}) {
    state.shown = res;
    const g = state.g;
    if (res.meet < 0 || !isFinite(res.longest)) {
      clearRoutes(); $('resultCard').hidden = true;
      setStatus('No meetup point is reachable by everyone. A closed road may have cut someone off.', 'err');
      toast('Someone is cut off by a closed road. Remove a report and try again.');
      return;
    }
    state.target = res.meet;
    state.routes = state.friends.map((f, i) => A.path(g, res.states[i], res.meet));
    drawRoutes();
    const ll = [g.lat[res.meet], g.lon[res.meet]];
    if (!state.meetMarker) {
      state.meetMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="meet"><div class="core"></div></div>', iconSize: [46, 46], iconAnchor: [23, 23] }), zIndexOffset: 1000 })
        .on('click', showSuggest).addTo(map);
    } else slideMarker(state.meetMarker, ll);
    const fixed = state.tripSpot || state.venue;
    state.meetMarker.bindTooltip(fixed ? `Meet at ${escapeHtml(fixed.name)}` : 'Fairest meetup point', { direction: 'top', offset: [0, -18] });
    $('resultCard').hidden = false;
    $('meetName').textContent = fixed ? fixed.name : `Near ${placeName(ll[0], ll[1])}`;
    $('meetSub').textContent = state.tripSpot ? 'Locked for this trip' : state.venue ? 'Your chosen place' : 'Fairest spot: the longest trip is as short as possible';
    renderStats(res);
    renderTrips();
    if (!keepVenues && !$('suggest').hidden) renderVenues();
    $('simulate').disabled = !!state.tripSpot; $('navigate').disabled = !!state.tripSpot;
    renderDirections();
  }
  function slideMarker(marker, to) {
    const from = marker.getLatLng(), t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 450), e = 1 - Math.pow(1 - k, 3);
      marker.setLatLng([from.lat + (to[0] - from.lat) * e, from.lng + (to[1] - from.lng) * e]);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function routeLatLngs(f, route, fromIdx = 0) {
    const g = state.g, pts = route.nodes.slice(fromIdx).map((n) => [g.lat[n], g.lon[n]]);
    if (fromIdx === 0) pts.unshift([f.lat, f.lon]);
    return pts;
  }
  function drawRoutes() {
    clearRoutes();
    state.friends.forEach((f, i) => {
      const r = state.routes[i]; if (!r) return;
      const pts = routeLatLngs(f, r), walk = f.mode === 'walk';
      f.casingLine = L.polyline(pts, { pane: 'routes', color: '#000', weight: walk ? 7 : 9, opacity: 0.5, interactive: false }).addTo(state.routeLayer);
      f.routeLine = L.polyline(pts, { pane: 'routes', color: f.color.hex, weight: walk ? 4 : 5.5, opacity: 1,
        dashArray: walk ? '1 9' : f.mode === 'bus' ? '12 7' : null, lineCap: 'round' })
        .bindTooltip(`${escapeHtml(f.name)} · ${MODE_INFO[f.mode].label}: ${fmtKm(r.metres)} · ${fmtMin(r.seconds)}`, { sticky: true })
        .addTo(state.routeLayer);
    });
  }
  function clearRoutes() { state.routeLayer.clearLayers(); }
  function clearResult(keepStats) {
    clearRoutes(); dropFlood(); state.shown = null; state.target = -1;
    if (state.meetMarker) { map.removeLayer(state.meetMarker); state.meetMarker = null; }
    hideSuggest(); $('trips').innerHTML = '';
    $('simulate').disabled = true; $('navigate').disabled = true; $('directions').innerHTML = '';
    if (!keepStats) { $('resultCard').hidden = true; $('compare').hidden = true; }
  }

  function renderStats(res) {
    if (!res) return;
    $('statLongest').textContent = fmtMin(res.longest);
    $('statWork').textContent = state.fast ? fmtInt(state.fast.work) : '—';
    $('statTime').textContent = state.fast && state.fast.ms != null ? `${state.fast.ms.toFixed(0)} ms` : '—';
    const cmp = $('compare');
    if (state.slow && state.fast && !state.venue && state.slow.work) {
      const saved = 100 * (1 - state.fast.work / state.slow.work);
      $('statSaved').textContent = `${saved.toFixed(0)}%`;
      cmp.innerHTML = `
        <div class="bar"><b>One-by-one</b><div class="track"><div class="fill" style="width:100%;background:#FF453A"></div></div><span>${fmtInt(state.slow.work)}</span></div>
        <div class="bar"><b>All-at-once</b><div class="track"><div class="fill" style="width:${(100 * state.fast.work / state.slow.work).toFixed(1)}%;background:#30D158"></div></div><span>${fmtInt(state.fast.work)}</span></div>
        <div class="note">One-by-one searches the whole city once per friend, then compares. All-at-once grows every friend's search together and stops at the first spot all of them reach: the same fair answer with ${saved.toFixed(0)}% less work. Each friend's search uses their own travel mode.</div>`;
      cmp.hidden = false;
    } else if (state.venue || state.tripSpot) { $('statSaved').textContent = '—'; cmp.hidden = true; }
  }
  function renderTrips() {
    const ul = $('trips'); ul.innerHTML = '';
    if (!state.routes.length) return;
    const longest = Math.max(...state.routes.map((r) => (r ? r.seconds : 0)));
    state.friends.forEach((f, i) => {
      const r = state.routes[i]; if (!r) return;
      const rider = state.ride && state.ride.riders[i];
      const li = document.createElement('li');
      li.className = 'trip' + (Math.abs(r.seconds - longest) < 1 ? ' longest' : '');
      const eta = rider ? (rider.done ? 'Arrived' : rider.wait > 0 ? `Waiting for the bus · ${fmtMin(rider.wait)}` : `ETA ${fmtMin(rider.remain)} · ${fmtKm(rider.remainM)} left`) : '';
      const wait = f.mode === 'bus' && !rider ? ' · includes bus wait' : '';
      // one scale for everyone: the longest trip fills the bar, so fairness is visible at a glance
      const share = longest > 0 ? Math.max(4, (100 * r.seconds) / longest) : 100;
      li.innerHTML = `<span class="avatar small" style="background:${f.color.hex}">${initial(f.name)}</span>
        <span class="grow"><span class="line"><span class="who">${escapeHtml(f.name)}</span><span class="num">${fmtMin(r.seconds)}</span></span>
          <span class="meter"><i style="width:${share.toFixed(0)}%;background:${f.color.hex}"></i></span>
          <span class="sub" title="${MODE_INFO[f.mode].label}">${svg(MODE_INFO[f.mode].icon)}<span>${fmtKm(r.metres)}${wait}</span>${eta ? `<span class="eta">· ${eta}</span>` : ''}</span></span>`;
      ul.appendChild(li);
    });
  }

  /* ---------------- road conditions: automatic + optional reports ---------------- */
  function renderConditions() {
    const v = $('traffic').value, act = state.activeConds || [];
    $('condSummary').textContent = v === 'off' ? 'Ignoring traffic'
      : `${act.length ? `${act.length} slow spot${act.length > 1 ? 's' : ''} right now` : 'Main roads look clear'}${isPeak() ? ' · rush hour' : ''}${v === 'all' ? ' (worst case)' : ''}`;
    drawConditions();
    if (condShown && condShown.startsWith('a:') && !act.some((h) => 'a:' + h.id === condShown)) hideCondition();
    const ul = $('condList'); ul.innerHTML = '';
    // checkpoints first, so a long rush-hour list never cuts them off
    [...act].sort((a, b) => (b.type === 'security') - (a.type === 'security')).slice(0, 6).forEach((h) => {
      const li = document.createElement('li'); li.className = 'cond';
      li.innerHTML = `<span class="cond-badge ${h.type}">${svg(h.type === 'security' ? 'police' : 'traffic')}</span><span class="grow">${escapeHtml(h.name)}<small>${escapeHtml(h.why)}</small></span>
        <span class="tag ${h.type}">${h.type === 'security' ? 'Checkpoints' : `${h.factor}× slower`}</span>`;
      li.onclick = () => { map.setView([h.lat, h.lon], 15, { animate: false }); showHotspot(h); };
      ul.appendChild(li);
    });
  }
  /** Show every active automatic condition on the map: tinted roads + a pulsing badge with details. */
  let condKey = '';
  function drawConditions() {
    const act = state.activeConds || [], key = act.map((h) => h.id).join('|');
    if (key === condKey) return;
    condKey = key; state.condLayer.clearLayers();
    const g = state.g;
    for (const h of act) {
      const color = h.type === 'security' ? '#5E5CE6' : '#FF9F0A';
      const lines = h.segs.map((s) => [[g.lat[g.segU[s]], g.lon[g.segU[s]]], [g.lat[g.segV[s]], g.lon[g.segV[s]]]]);
      L.polyline(lines, { pane: 'hazards', color, weight: 6, opacity: 0.4, lineCap: 'round', interactive: false }).addTo(state.condLayer);
      tapLine(lines, () => showHotspot(h)).addTo(state.condLayer);
      const pin = L.marker([h.lat, h.lon], { pane: 'hazards', zIndexOffset: 300,
        icon: L.divIcon({ className: '', iconSize: [30, 30], iconAnchor: [15, 15],
          html: `<div class="cond-pin ${h.type}">${svg(h.type === 'security' ? 'police' : 'traffic')}</div>` }) })
        .on('click', () => { if (!state.tool) showHotspot(h); })
        .addTo(state.condLayer);
      if (!touchUI) pin.bindTooltip(escapeHtml(h.name), { direction: 'top', offset: [0, -14] });
    }
  }
  $('traffic').onchange = () => {
    if (state.shown) recalc({ full: true }); else hazardMap(), renderConditions();
    const v = $('traffic').value;
    toast(v === 'auto' ? 'Traffic: automatic, by day and time.' : v === 'all' ? 'Worst case: every hotspot and rush hour on.' : 'Traffic ignored.');
  };
  // conditions change with the clock: refresh every 5 minutes, on a trip too
  setInterval(() => { if (!state.g) return; if (state.shown && !state.ride && !state.anim) recalc({ full: true }); else { hazardMap(); renderConditions(); } }, 5 * 60 * 1000);

  document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => {
    state.tool = state.tool === b.dataset.tool ? null : b.dataset.tool;
    document.querySelectorAll('.tool').forEach((x) => x.classList.toggle('active', x.dataset.tool === state.tool));
    map.getContainer().classList.toggle('leaflet-crosshair', !!state.tool);
    if (state.tool) { toast(state.tool === 'clear' ? 'Tap a reported road to remove it.' : 'Now tap the road on the map.'); peekOnMobile(); }
  }));
  function onHazardClick(lat, lon) {
    const g = state.g, hit = g.nearestSeg(lat, lon);
    if (hit.seg < 0 || hit.dist > 80) { toast('Tap closer to a road.'); return; }
    const existing = state.segHazard.get(hit.seg);
    if (state.tool === 'clear') { if (existing) removeHazard(existing); else toast('Nothing reported on that road.'); return; }
    if (existing) {
      const same = state.hazards.get(existing).type === state.tool;
      removeHazard(existing);
      if (same) return;
    }
    const style = HAZARD_STYLE[state.tool];
    const segs = g.streetSegments(hit.seg, style.reach).filter((s) => !state.segHazard.has(s));
    const id = state.hazardSeq++;
    const layer = L.layerGroup(), reported = [];
    for (const s of segs) {
      L.polyline([[g.lat[g.segU[s]], g.lon[g.segU[s]]], [g.lat[g.segV[s]], g.lon[g.segV[s]]]],
        { pane: 'hazards', color: style.color, weight: 7, opacity: 0.85, dashArray: state.tool === 'block' ? '2 9' : null, lineCap: 'round' }).addTo(layer);
      state.segHazard.set(s, id);
      reported.push([[g.lat[g.segU[s]], g.lon[g.segU[s]]], [g.lat[g.segV[s]], g.lon[g.segV[s]]]]);
    }
    tapLine(reported, () => showReport(id)).addTo(layer);
    const name = g.names[g.segName[hit.seg]];
    L.marker([lat, lon], { icon: L.divIcon({ className: '', html: `<div class="hazard-icon" style="background:${style.color}">${svg(style.icon)}</div>`, iconSize: [24, 24], iconAnchor: [12, 12] }) })
      .bindTooltip(`${style.label}${name ? ' · ' + escapeHtml(name) : ''}`)
      .on('click', () => { if (state.tool === 'clear') removeHazard(id); else if (!state.tool) showReport(id); })
      .addTo(layer);
    layer.addTo(map);
    state.hazards.set(id, { type: state.tool, segs, layer, name, at: [lat, lon] });
    hazardsChanged();
    toast(`${style.label}${name ? ' on ' + name : ''}. Routes updated.`);
  }
  function removeHazard(id) {
    const h = state.hazards.get(id); if (!h) return;
    if (condShown === 'r:' + id) hideCondition();
    map.removeLayer(h.layer);
    for (const s of h.segs) state.segHazard.delete(s);
    state.hazards.delete(id); hazardsChanged();
  }
  function hazardsChanged() {
    const n = state.hazards.size;
    $('hazardCount').textContent = n ? `${n} report${n > 1 ? 's' : ''} on the map` : 'No reports.';
    if (state.shown && state.friends.length >= 2) recalc({ full: true });
  }
  $('clearHazards').onclick = () => { for (const id of [...state.hazards.keys()]) removeHazard(id); };

  /* ---------------- nearby places: pop-up suggestions ---------------- */
  function venueCap() {
    // during a trip, places are offered around the locked ping
    const g = state.g, t = state.tripSpot ? state.tripSpot.node : state.fast && state.fast.meet >= 0 ? state.fast.meet : state.target;
    if (t < 0) return 0;
    const closest = Math.min(...state.friends.map((f) => GraphLib.haversine(f.lat, f.lon, g.lat[t], g.lon[t])));
    return { cap: Math.max(100, closest / 2), centre: [g.lat[t], g.lon[t]] };
  }
  const MAP_PLACES = 8;         // the cards list more; the map shows only the nearest few
  const WIDE_M = 1500;          // a party vote looks this far when nothing is within the fair radius
  const placeWithin = (lat, lon, metres) => state.g.pois.some((p) => GraphLib.haversine(lat, lon, p[0], p[1]) <= metres);
  /** Would a vote around this spot have anything to offer? */
  function hasPlaces(spot) {
    const closest = Math.min(...state.friends.map((f) => GraphLib.haversine(f.lat, f.lon, spot.lat, spot.lon)));
    return placeWithin(spot.lat, spot.lon, Math.max(WIDE_M, closest / 2));
  }
  function renderVenues() {
    const g = state.g, ul = $('venues'), scrolled = ul.scrollLeft; ul.innerHTML = ''; state.venueLayer.clearLayers();
    const vc = venueCap(); if (!vc) return;
    if (!g.pois.length) { ul.innerHTML = '<li class="empty">No café or restaurant data loaded yet.</li>'; return; }
    const widened = !!state.party && vc.cap < WIDE_M && !placeWithin(vc.centre[0], vc.centre[1], vc.cap);
    const radius = (widened ? WIDE_M : vc.cap) * (+$('radius').value / 100);
    $('radius').disabled = false;
    $('radiusLabel').textContent = fmtKm(radius);
    const list = [];
    for (const p of g.pois) {
      const d = GraphLib.haversine(vc.centre[0], vc.centre[1], p[0], p[1]);
      if (d <= radius) list.push({ lat: p[0], lon: p[1], kind: p[2], name: p[3], d });
    }
    list.sort((a, b) => a.d - b.d);
    $('venueHint').textContent = list.length
      ? (widened ? `Nothing very close: showing places up to ${fmtKm(WIDE_M)}` : `${list.length} place${list.length > 1 ? 's' : ''} close enough to stay fair (max ${fmtKm(vc.cap)})`)
      : `Nothing within ${fmtKm(radius)}. Meet at the ping itself.`;
    if (!list.length) ul.innerHTML = '<li class="empty">No cafés or restaurants this close to the fair point.</li>';
    state.venueLayer.addLayer(L.circle(vc.centre, { radius, color: '#0A84FF', weight: 1, dashArray: '4 6', fillOpacity: 0.05, interactive: false }));
    const inParty = !!state.party, locked = !!state.tripSpot && !state.tally, shown = list.slice(0, 24);
    const votes = inParty && state.tally ? state.tally.places : [];
    const keyOf = (v) => `${v.lat.toFixed(5)},${v.lon.toFixed(5)}`;
    // places others voted for stay on top, even if this phone's list would not include them
    for (const p of [...votes].reverse()) {
      const i = shown.findIndex((v) => keyOf(v) === p.key);
      const v = i >= 0 ? shown.splice(i, 1)[0]
        : { lat: p.lat, lon: p.lon, name: p.name, kind: 'voted', d: GraphLib.haversine(vc.centre[0], vc.centre[1], p.lat, p.lon) };
      shown.unshift(v);
    }
    if (votes.length) ul.innerHTML = '';
    if (inParty && !locked) {
      const t = state.tally;
      $('venueHint').textContent = !t || !t.voted ? (widened ? `Vote: nothing very close, showing up to ${fmtKm(WIDE_M)}` : 'Vote for a place: most votes wins')
        : `${t.voted} of ${t.total} voted${t.tied ? ` · tie, coin flip: ${t.winner.name}` : ` · ${t.complete ? 'chosen' : 'leading'}: ${t.winner.name}`}`;
    }
    shown.forEach((v, rank) => {
      const vote = votes.find((p) => p.key === keyOf(v)), mine = !!vote && vote.voters.includes(state.party.me.id);
      const ic = VENUE_ICON[v.kind] || 'ping', chosen = inParty ? mine : !!state.venue && state.venue.name === v.name;
      const choose = () => (inParty ? voteFor(v) : chooseVenue(v));
      const label = !inParty ? (chosen ? 'Meeting here' : 'Meet here') : locked ? 'Spot locked' : mine ? 'Your vote' : 'Vote';
      const seenVoters = state.seenVoters || (state.seenVoters = new Set());
      const count = vote ? `<span class="votes">${vote.voters.map((id) => {
        const i = state.friends.findIndex((f) => f.pid === id), f = state.friends[i];
        const fresh = !seenVoters.has(keyOf(v) + '>' + id); seenVoters.add(keyOf(v) + '>' + id);
        return f ? `<i class="${fresh ? 'pop' : ''}" style="background:${f.color.hex}" title="${escapeHtml(f.name)}">${initial(f.name)}</i>` : '';
      }).join('')}${vote.voters.length} vote${vote.voters.length > 1 ? 's' : ''}</span>` : '';
      // the map stays readable: small dots for the nearest few, a full icon only for a chosen or voted place
      if (rank < MAP_PLACES || chosen || vote) {
        const html = chosen || vote ? `<div class="venue-icon${chosen ? ' chosen' : ''}">${svg(ic)}</div>` : '<div class="venue-dot"></div>';
        L.marker([v.lat, v.lon], { icon: L.divIcon({ className: '', html, iconSize: [28, 28], iconAnchor: [14, 14] }) })
          .bindTooltip(`${escapeHtml(v.name)} · ${fmtKm(v.d)}`).on('click', choose).addTo(state.venueLayer);
      }
      const li = document.createElement('li'); li.className = 'card' + (chosen ? ' chosen' : '');
      li.innerHTML = `<span class="ic tint-orange">${svg(ic)}</span><b>${escapeHtml(v.name)}</b>
        <small><span class="kind">${escapeHtml(v.kind.replace('_', ' '))}</span> · ${fmtKm(v.d)} from the ping</small>${count}<button>${label}</button>`;
      li.querySelector('button').onclick = choose;
      li.querySelector('button').disabled = inParty && locked;
      ul.appendChild(li);
    });
    ul.scrollLeft = scrolled;
  }
  function showSuggest() {
    if (state.target < 0) return;
    const box = $('suggest');
    if (box.hidden) {                                              // cards animate in once, after a short skeleton
      box.classList.add('fresh'); setTimeout(() => box.classList.remove('fresh'), 1000);
      if (!reducedMotion.matches) { $('venues').classList.add('loading'); setTimeout(() => $('venues').classList.remove('loading'), 400); }
    }
    placesPopup.settle(); box.hidden = false; renderVenues();
    if (mobileMQ.matches) setSheet('peek');
  }
  function hideSuggest() { $('suggest').hidden = true; placesPopup.settle(); if (!state.venue) state.venueLayer.clearLayers(); }
  /** Behaviour shared by the bottom pop-ups: slide away, swipe down to close. */
  function popup(box, { canClose, hide }) {
    let leaving = null, d = null;
    const head = box.querySelector('.suggest-head');
    function settle() {
      if (leaving) { leaving.onfinish = null; leaving.cancel(); leaving = null; }
      box.style.transform = '';
    }
    function dismiss() {
      if (box.hidden || leaving) return;
      if (reducedMotion.matches || !box.animate) { hide(); return; }
      leaving = box.animate([{ transform: box.style.transform || 'none', opacity: 1 }, { transform: 'translateY(70%)', opacity: 0 }],
        { duration: 220, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' });
      leaving.onfinish = hide;
    }
    head.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button || e.target.closest('button') || !canClose()) return;
      d = { id: e.pointerId, y: e.clientY, t: e.timeStamp };
      head.setPointerCapture(e.pointerId); box.classList.add('dragging');
    });
    head.addEventListener('pointermove', (e) => {
      if (d && e.pointerId === d.id) box.style.transform = `translateY(${Math.max(0, e.clientY - d.y)}px)`;
    });
    const end = (e) => {
      if (!d || e.pointerId !== d.id) return;
      const dy = e.clientY - d.y, flick = dy > 20 && dy / Math.max(16, e.timeStamp - d.t) > 0.5;
      d = null; box.classList.remove('dragging');
      if (e.type === 'pointerup' && (dy > 70 || flick)) dismiss(); else box.style.transform = '';
    };
    head.addEventListener('pointerup', end); head.addEventListener('pointercancel', end);
    return { dismiss, settle };
  }
  /** Is the pop-up on screen and safe to close by accident? (not during a mid-trip vote) */
  const suggestOpen = () => !$('suggest').hidden && !!$('suggest').offsetParent && !document.body.classList.contains('voting');
  const placesPopup = popup($('suggest'), { canClose: suggestOpen, hide: () => hideSuggest() });

  /* ---------------- road condition details ---------------- */
  const condOpen = () => !$('condInfo').hidden;
  const condPopup = popup($('condInfo'), { canClose: condOpen, hide: () => hideCondition() });
  let condShown = null;        // 'a:<hotspot id>' or 'r:<report number>'
  function hideCondition() { $('condInfo').hidden = true; condShown = null; condPopup.settle(); }
  const clock = (h) => { const m = Math.round((h % 1) * 60), H = Math.floor(h) % 24; return `${H % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${H < 12 ? 'am' : 'pm'}`; };
  const dayText = (days) => (days.length === 7 ? 'Every day' : days.join() === '1,2,3,4,5' ? 'Mon to Fri'
    : days.map((d) => ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][d]).join(', '));
  const hoursText = (hours) => hours.map(([a, b]) => (a === 0 && b === 24 ? 'all day' : `${clock(a)} to ${clock(b)}`)).join(', ');
  function openCondition({ key, type, icon, color, name, kind, facts, note, removable, at }) {
    condShown = key;
    const badge = $('condBadge');
    badge.style.background = color; badge.innerHTML = svg(icon);
    $('condName').textContent = name; $('condKind').textContent = kind;
    $('condFacts').innerHTML = facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('');
    $('condNote').textContent = note;
    $('condRemove').hidden = !removable;
    condPopup.settle(); $('condInfo').hidden = false;
    peekOnMobile();
    // keep the tapped spot above the card
    const h = $('condInfo').offsetHeight;
    map.panInside(at, mobileMQ.matches ? { paddingTopLeft: [30, 70], paddingBottomRight: [30, h + 150] }
      : { paddingTopLeft: [430, 60], paddingBottomRight: [60, h + 50] });
  }
  function showHotspot(h) {
    const security = h.type === 'security';
    openCondition({
      key: 'a:' + h.id, icon: security ? 'police' : 'traffic', color: security ? 'var(--indigo)' : 'var(--orange)',
      name: h.name, kind: security ? 'Police checkpoint area' : 'Known slow spot', at: [h.lat, h.lon],
      facts: [
        ['Delay', security ? `${h.factor}× slower, with short stops` : `${h.factor}× slower than usual`],
        ['When', `${dayText(h.days)}, ${hoursText(h.hours)}`],
        ['Why', h.why],
        ['Affects', security ? 'Cars, bikes and buses, not walkers' : 'Cars and buses, bikes about half, not walkers'],
      ],
      note: `${$('traffic').value === 'all' ? 'Worst case is on. ' : ''}A typical pattern, not live traffic.`,
    });
  }
  function showReport(id) {
    const r = state.hazards.get(id); if (!r) return;
    const style = HAZARD_STYLE[r.type];
    const text = {
      block: ['Road closed', 'Routes avoid it completely', 'Everyone, walkers too'],
      checkpoint: ['Police stop', 'About 7 minutes', 'Cars, bikes and buses, not walkers'],
      jam: ['Traffic jam', '3× slower or worse', 'Cars and buses, bikes less, not walkers'],
    }[r.type];
    openCondition({
      key: 'r:' + id, icon: style.icon, color: style.color, name: r.name || text[0], kind: `${text[0]} · reported by you`, at: r.at,
      facts: [['Delay', text[1]], ['Affects', text[2]], ['When', 'Until you remove it'], ['Seen by', 'Only this phone']],
      note: '', removable: true,
    });
  }
  $('condClose').onclick = condPopup.dismiss;
  $('condRemove').onclick = () => { const id = +String(condShown).slice(2); hideCondition(); removeHazard(id); toast('Report removed. Routes updated.'); };
  /** An invisible, finger-sized line over a tinted road, so it can be tapped. */
  function tapLine(lines, open) {
    return L.polyline(lines, { pane: 'hazards', weight: 16, opacity: 0, lineCap: 'round', bubblingMouseEvents: true })
      .on('click', (e) => { if (state.tool) return; L.DomEvent.stop(e); open(); });     // while reporting, taps pass through
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (condOpen()) condPopup.dismiss(); else if (suggestOpen()) placesPopup.dismiss();
  });
  function chooseVenue(v) {
    state.venue = { name: v.name, node: state.g.nearestNode(v.lat, v.lon) };
    $('backToFair').hidden = false;
    recalc({ full: true }); renderVenues();
    setStatus(`Meeting at ${v.name} · longest trip ${fmtMin(state.shown.longest)}`, 'ok');
  }
  /** In a party, tapping a place is a vote (tap again to take it back). */
  function voteFor(v) {
    if (state.tripSpot && !state.tally) return;
    const mine = state.tally && state.tally.places.find((p) => p.voters.includes(state.party.me.id));
    const same = mine && mine.key === `${v.lat.toFixed(5)},${v.lon.toFixed(5)}`;
    state.party.update({ pick: same ? null : { lat: v.lat, lon: v.lon, name: v.name, at: Math.max(Date.now(), (state.party.trip.round || 0) + 1) } }, { urgent: true });
    tripUI.sync();
  }
  /** Votes changed (null when no vote is open). */
  function onVotes(t) {
    state.tally = t;
    if (!t) state.seenVoters = null;                      // a new vote starts: its faces pop in again
    const voting = !!(t && state.tripSpot), was = document.body.classList.contains('voting');
    document.body.classList.toggle('voting', voting);        // keeps the places pop-up visible while navigating
    if (was && !voting) hideSuggest();
    if (!$('suggest').hidden) renderVenues();
  }
  $('backToFair').onclick = () => { state.venue = null; $('backToFair').hidden = true; recalc({ full: true }); renderVenues(); doneStatus(); };
  $('radius').oninput = renderVenues;
  $('suggestClose').onclick = placesPopup.dismiss;
  $('showPlaces').onclick = showSuggest;

  /* ---------------- group ride (simulation) + real GPS navigation ---------------- */
  function makeRider(route, i) {
    const costs = route.segs.map((s) => state.costs[i][s]), wait = state.offsets[i] || 0;
    return { route, costs, idx: 0, t: 0, wait, done: route.segs.length === 0, remain: route.seconds, remainM: route.metres };
  }
  function startRide() {
    if (!state.routes.length) return;
    stopNav(); hideSuggest(); dropFlood();
    state.ride = { riders: state.routes.map((r, i) => (r ? makeRider(r, i) : null)), last: performance.now(), markers: [] };
    state.friends.forEach((f, i) => {
      const m = L.marker([f.lat, f.lon], { icon: L.divIcon({ className: '', html: `<div class="car" style="background:${f.color.hex}">${svg(MODE_INFO[f.mode].icon)}</div>`, iconSize: [26, 26], iconAnchor: [13, 13] }), zIndexOffset: 900 }).addTo(map);
      state.ride.markers[i] = m;
    });
    setRowLabel($('simulate'), 'Stop ride');
    setStatus('Group ride: 1 second = 1 minute. Report a closed road ahead of someone to watch them reroute.', 'live');
    peekOnMobile();
    const tick = (now) => {
      if (!state.ride) return;
      const dt = Math.min(0.1, (now - state.ride.last) / 1000) * RIDE_SPEEDUP; state.ride.last = now;
      let allDone = true;
      state.ride.riders.forEach((r, i) => {
        if (!r) return;
        if (!r.done) advanceRider(r, dt);
        if (!r.done) allDone = false;
        state.ride.markers[i].setLatLng(riderPos(r));
      });
      renderTrips();
      if (allDone) { setStatus('Everyone has arrived. Enjoy the meetup!', 'ok'); stopRide(false); return; }
      state.ride.frame = requestAnimationFrame(tick);
    };
    state.ride.frame = requestAnimationFrame(tick);
    syncWakeLock();
  }
  function advanceRider(r, dt) {
    if (r.wait > 0) { const w = Math.min(r.wait, dt); r.wait -= w; dt -= w; }   // bus riders wait at the stop first
    while (dt > 0 && !r.done) {
      const c = r.costs[r.idx];
      if (r.t + dt < c) { r.t += dt; dt = 0; } else { dt -= c - r.t; r.idx++; r.t = 0; if (r.idx >= r.costs.length) r.done = true; }
    }
    let remain = r.wait, remainM = 0;
    if (!r.done) {
      const c = r.costs[r.idx], frac = c ? r.t / c : 0;
      remain += c - r.t; remainM = state.g.segLen[r.route.segs[r.idx]] * (1 - frac);
      for (let k = r.idx + 1; k < r.costs.length; k++) { remain += r.costs[k]; remainM += state.g.segLen[r.route.segs[k]]; }
    }
    r.remain = remain; r.remainM = remainM;
  }
  function riderPos(r) {
    const g = state.g, n = r.route.nodes;
    if (r.done) { const t = n[n.length - 1]; return [g.lat[t], g.lon[t]]; }
    const a = n[r.idx], b = n[r.idx + 1], c = r.costs[r.idx], f = c ? r.t / c : 0;
    return [g.lat[a] + (g.lat[b] - g.lat[a]) * f, g.lon[a] + (g.lon[b] - g.lon[a]) * f];
  }
  /** Called when conditions change mid-ride: each rider keeps their current road and reroutes from its end. */
  function rerouteRiders() {
    const g = state.g, target = state.target; let changed = 0;
    state.ride.riders.forEach((r, i) => {
      if (!r || r.done) return;
      const from = r.route.nodes[r.idx + 1], cost = state.costs[i];
      const res = A.toTarget(g, [from], target, cost), p = A.path(g, res.states[0], target);
      if (!p) return;
      const curSeg = r.route.segs[r.idx], curCost = r.costs[r.idx];
      const nodes = [r.route.nodes[r.idx], ...p.nodes], segs = [curSeg, ...p.segs];
      const oldRemain = r.remain;
      r.route = { nodes, segs, metres: g.segLen[curSeg] + p.metres, seconds: curCost + p.seconds };
      r.costs = [curCost, ...p.segs.map((s) => cost[s])]; r.idx = 0;
      advanceRider(r, 0);
      if (Math.abs(r.remain - oldRemain) > 5) changed++;
      state.routes[i] = { ...r.route, seconds: r.remain, metres: r.remainM };
      const f = state.friends[i], pts = r.route.nodes.map((n) => [g.lat[n], g.lon[n]]);
      if (f.routeLine) f.routeLine.setLatLngs(pts);
      if (f.casingLine) f.casingLine.setLatLngs(pts);
    });
    if (changed) toast(`${changed} friend${changed > 1 ? 's' : ''} rerouted around the problem.`);
  }
  function stopRide(resetStatus = true) {
    if (!state.ride) return;
    cancelAnimationFrame(state.ride.frame);
    state.ride.markers.forEach((m) => m && map.removeLayer(m));
    state.ride = null; setRowLabel($('simulate'), 'Simulate group ride'); syncWakeLock();
    if (resetStatus && state.shown) setStatus('Ride stopped.');
  }
  $('simulate').onclick = () => (state.ride ? stopRide() : startRide());

  function renderMeSelect() {
    const sel = $('me'), prev = sel.value; sel.innerHTML = '';
    state.friends.forEach((f, i) => { const o = document.createElement('option'); o.value = i; o.textContent = f.name; sel.appendChild(o); });
    const mine = state.friends.findIndex((f) => f.me);
    if (mine >= 0) sel.value = mine; else if (prev && +prev < state.friends.length) sel.value = prev;
  }
  function renderDirections(activeStep = -1) {
    const ol = $('directions'); ol.innerHTML = '';
    if (!state.nav) return;
    const i = +($('me').value || 0), r = state.routes[i];
    if (!r) return;
    const steps = A.directions(state.g, r);
    steps.forEach((s, k) => {
      const li = document.createElement('li'); if (k === activeStep) li.className = 'current';
      li.innerHTML = `${s.turn} on <b>${escapeHtml(s.name)}</b> <small>${fmtKm(s.metres)}</small>`;
      ol.appendChild(li);
    });
    const li = document.createElement('li'); li.innerHTML = `Arrive at ${state.venue ? '<b>' + escapeHtml(state.venue.name) + '</b>' : 'the meetup ping'}`;
    ol.appendChild(li);
  }
  $('me').onchange = () => renderDirections();
  function startNav() {
    if (!navigator.geolocation) { toast('GPS is not available in this browser.'); return; }
    stopRide(); dropFlood();
    $('meWrap').hidden = false;
    const i = +($('me').value || 0), f = state.friends[i];
    setRowLabel($('navigate'), 'Stop navigation');
    setStatus(`Navigating ${f.name}. Your pin follows your GPS and reroutes if you take a detour.`, 'live');
    state.nav = { watch: navigator.geolocation.watchPosition((p) => onGps(p.coords.latitude, p.coords.longitude),
      () => { toast('GPS permission denied.'); stopNav(); }, { enableHighAccuracy: true, maximumAge: 3000 }) };
    renderDirections();
    syncWakeLock();
  }
  function onGps(lat, lon) {
    const i = +($('me').value || 0), f = state.friends[i], g = state.g;
    if (!f || !inArea(lat, lon)) { toast('You are outside the mapped Islamabad area.'); return; }
    moveFriend(f, lat, lon);
    const cost = state.costs[i];
    let r = state.routes[i];
    let best = -1, bd = Infinity;
    if (r) r.nodes.forEach((n, k) => { const d = GraphLib.haversine(lat, lon, g.lat[n], g.lon[n]); if (d < bd) { bd = d; best = k; } });
    if (!r || bd > 80) { // off route: reroute from where you are
      const res = A.toTarget(g, [f.node], state.target, cost);
      r = state.routes[i] = A.path(g, res.states[0], state.target); best = 0;
      drawRoutes(); if (bd !== Infinity) { toast('Rerouting…'); if (navigator.vibrate) navigator.vibrate(120); }
    }
    if (!r) return;
    let remainM = 0, remainS = 0;
    for (let k = best; k < r.segs.length; k++) { remainM += g.segLen[r.segs[k]]; remainS += cost[r.segs[k]]; }
    setStatus(`${f.name}: ${fmtKm(remainM)} left · ETA ${fmtMin(remainS)}`, 'live');
    const steps = A.directions(g, r); let active = 0;
    steps.forEach((s, k) => { if (r.nodes.indexOf(s.node) <= best) active = k; });
    renderDirections(active);
  }
  function stopNav() {
    if (!state.nav) return;
    if (state.nav.party) return;
    navigator.geolocation.clearWatch(state.nav.watch); state.nav = null; syncWakeLock();
    setRowLabel($('navigate'), 'Navigate me'); $('directions').innerHTML = '';
  }
  $('navigate').onclick = () => { if (state.nav) stopNav(); else startNav(); };

  /* ---------------- main buttons ---------------- */
  $('race').onclick = findPing;
  $('addFriend').onclick = () => {
    const c = map.getCenter();
    const f = addFriend(c.lat, c.lng);
    if (f) toast(`${f.name} added at the map centre. Drag the pin to their spot.`);
  };

  /* ---------------- party trip: locked spot, ready-up, navigation (screens in tripui.js) ---------------- */
  /** The meetup for everyone right now (or the leader's chosen place). */
  function computeSpot(pick) {
    if (state.friends.length < 1) return null;
    const g = state.g, { costs, offsets } = currentCosts(), sources = state.friends.map((f) => f.node);
    const res = pick ? A.toTarget(g, sources, g.nearestNode(pick.lat, pick.lon), costs, offsets)
      : A.simultaneous(g, sources, costs, { record: false, offsets });
    if (res.meet < 0 || !isFinite(res.longest)) return null;
    const lat = g.lat[res.meet], lon = g.lon[res.meet];
    return { lat: pick ? pick.lat : lat, lon: pick ? pick.lon : lon, name: pick ? pick.name : placeName(lat, lon), eta: Math.round(res.longest) };
  }
  function setSpot(spot) {
    dropFlood();                                                  // the spot is being decided or has changed
    if (!spot) { endStartShow(); endReveal(); }
    stopAnim(); stopRide(); hideSuggest(); state.venue = null; $('backToFair').hidden = true; state.venueLayer.clearLayers();
    state.tripSpot = spot ? { node: state.g.nearestNode(spot.lat, spot.lon), name: spot.name } : null;
    $('race').disabled = !!spot || state.friends.length < 2;
    if (spot) { recalc({ full: true }); fitResult(); }
    else { $('simulate').disabled = !state.shown; $('navigate').disabled = !state.shown; if (state.friends.length >= 2) recalc({ full: true }); }
  }
  /** The search race every phone plays when a trip starts; done() runs once it is over or interrupted. */
  function playRace(done) {
    if (!$('showAnim').checked || state.friends.length < 2 || document.visibilityState !== 'visible') return done();
    peekOnMobile();
    run('sequential', () => { state.anim = setTimeout(() => run('simultaneous'), 900); });
    const watch = setInterval(() => {
      if (state.anim) return;
      clearInterval(watch);
      setTimeout(() => {
        if (state.tripSpot) { recalc({ full: true }); fitResult(); }    // back to the locked spot
        done();
      }, 1200);
    }, 300);
  }
  /* ---------------- trip start: loading screen, then the search, then your own ride ---------------- */
  const SHOW_MS = 2600, SHOW_MAX_MS = 45000;      // a very slow animation speed must not lock the screen
  let showTimers = [];
  function endStartShow() {
    showTimers.forEach(clearTimeout); showTimers = [];
    $('startShow').hidden = true; $('startShow').classList.remove('watching'); $('startShow').dataset.moving = '';
    $('startCancel').hidden = true; $('startCancel').onclick = null;
    document.body.classList.remove('starting');
  }
  /** A relocation is under way (asking friends, then finding the new spot): the trip-start loading screen. Calling it
   *  again only updates the words, so it can run every second. cancel: shows a button (the person who asked). */
  function showMoving({ title, text, cancel }) {
    if (document.visibilityState !== 'visible') return;
    const box = $('startShow');
    if (box.dataset.moving !== '1') {
      endStartShow();
      hideSuggest(); hideCondition(); peekOnMobile();
      document.activeElement.blur();
      box.hidden = false; box.dataset.moving = '1'; document.body.classList.add('starting');
    }
    $('startTitle').textContent = title; $('startText').textContent = text;
    $('startCancel').hidden = !cancel; $('startCancel').onclick = cancel || null;
  }
  function startShow(spotName, done) {
    endStartShow();
    if (document.visibilityState !== 'visible') return done();     // phone in a pocket: go straight on
    hideSuggest(); hideCondition(); peekOnMobile();
    if ($('partyDialog').open) $('partyDialog').close('cancel');
    document.activeElement.blur();
    $('startTitle').textContent = 'Trip starting';
    $('startText').textContent = `Meeting near ${spotName}`;
    $('startShow').hidden = false; document.body.classList.add('starting');
    fitResult();
    showTimers = [
      setTimeout(() => {
        $('startShow').classList.add('watching');
        $('startTitle').textContent = 'Finding the way';
        $('startText').textContent = 'Searching the roads for everyone';
        playRace(() => { endStartShow(); done(); });
      }, SHOW_MS),
      setTimeout(() => stopAnim(), SHOW_MAX_MS),
    ];
  }
  /* ---------------- vote result: cards jump in, the winner comes out ---------------- */
  let revealTimers = [];
  function endReveal() {
    revealTimers.forEach((id) => { clearTimeout(id); clearInterval(id); }); revealTimers = [];
    $('reveal').hidden = true; $('reveal').className = 'reveal';
  }
  /** places: the voted places; winner: its key; tied: settled by the coin flip; done() once the person moves on. */
  function revealWinner({ places, winner, tied, button, autoMs }, done) {
    endReveal();
    const box = $('reveal'), ul = $('revealCards'), won = places.find((p) => p.key === winner);
    // a tie shows the tied cards only; otherwise the top few, always including the winner
    const shown = tied ? places.filter((p) => p.voters.length === won.voters.length) : places.slice(0, 3);
    if (!shown.includes(won)) shown[shown.length - 1] = won;
    ul.innerHTML = '';
    for (const p of shown) {
      const li = document.createElement('li'); li.className = 'card' + (p === won ? ' winner' : '');
      const faces = p.voters.map((id, n) => {
        const f = state.friends.find((x) => x.pid === id);
        return f ? `<i style="background:${f.color.hex};--n:${n}" title="${escapeHtml(f.name)}">${initial(f.name)}</i>` : '';
      }).join('');
      li.innerHTML = `<span class="ic tint-orange">${svg('cup')}</span><b>${escapeHtml(p.name)}</b>
        <span class="votes">${faces}${p.voters.length} vote${p.voters.length > 1 ? 's' : ''}</span>
        <button class="go" style="--ms:${autoMs}ms"><i class="fill"></i><span class="label">${button}</span></button>`;
      ul.appendChild(li);
    }
    // pressing the button, or letting the bar run out, both move on; the box fades away instead of vanishing
    const finish = () => {
      if (box.classList.contains('leaving')) return;
      revealTimers.forEach((id) => { clearTimeout(id); clearInterval(id); }); revealTimers = [];
      box.classList.add('leaving'); revealTimers.push(setTimeout(endReveal, quick ? 0 : 260));
      done();
    };
    ul.querySelector('.winner button').onclick = finish;
    const quick = reducedMotion.matches, flip = tied && !quick;
    $('revealTitle').textContent = 'The votes are in';
    $('revealText').textContent = '';
    box.hidden = false;
    // tidy what is behind the dim layer only once the cards have landed: doing it in the same frames made the slide-in stutter
    revealTimers.push(setTimeout(() => { hideSuggest(); hideCondition(); peekOnMobile(); }, quick ? 0 : 700));
    const decide = () => {
      box.classList.remove('flipping'); box.classList.add('decided');
      $('revealTitle').textContent = won.name;
      $('revealText').textContent = tied ? 'The coin flip picked it' : places.length === 1 ? 'Chosen by everyone who voted' : 'Chosen by most votes';
      if (navigator.vibrate) navigator.vibrate([60, 60, 140]);
      burst(ul.querySelector('.winner'));
      revealTimers.push(setTimeout(() => box.classList.add('settled'), quick ? 0 : 480));     // the other cards are gone: drop them from the layout
      // the button fills over autoMs (CSS) and shows the seconds left; at zero it acts as if it were pressed
      const left = ul.querySelector('.winner .label'), t0 = Date.now(), tick = () => {
        left.textContent = `${button} · ${Math.max(0, Math.ceil((autoMs - (Date.now() - t0)) / 1000))}`;
      };
      tick(); void box.offsetWidth; box.classList.add('counting'); revealTimers.push(setInterval(tick, 500), setTimeout(finish, autoMs));
    };
    if (flip) revealTimers.push(setTimeout(() => {
      $('revealTitle').textContent = "It's a tie"; $('revealText').textContent = 'Flipping a coin…'; box.classList.add('flipping');
    }, 1000), setTimeout(decide, 2800));
    else revealTimers.push(setTimeout(decide, quick ? 0 : 1100));
  }
  /* ---------------- driving view during a party ride ---------------- */
  /** Road conditions for the driving view: the same ones the map shows (by time of day) plus my reports. */
  function driveConditions() {
    const g = state.g, ends = (s) => [[g.lat[g.segU[s]], g.lon[g.segU[s]]], [g.lat[g.segV[s]], g.lon[g.segV[s]]]];
    const auto = (state.activeConds || []).map((h) => {
      const security = h.type === 'security';
      return { id: 'a:' + h.id, color: security ? '#5E5CE6' : '#FF9F0A', lines: h.segs.map(ends), lat: h.lat, lon: h.lon,
        html: `<div class="cond-pin ${h.type}">${svg(security ? 'police' : 'traffic')}</div>`, open: () => showHotspot(h) };
    });
    const mine = [...state.hazards].map(([id, r]) => {
      const style = HAZARD_STYLE[r.type];
      return { id: 'r:' + id, color: style.color, lines: r.segs.map(ends), lat: r.at[0], lon: r.at[1],
        html: `<div class="hazard-icon" style="background:${style.color}">${svg(style.icon)}</div>`, open: () => showReport(id) };
    });
    return [...auto, ...mine];
  }
  let gpsTrack = null;
  let gpsFix = null;           // the latest raw GPS reading: heading and speed, finer than what the party shares
  /** What the driving view should show right now, or null to uncover the normal map (search race, vote). */
  function drivePicture() {
    if (!state.nav || !state.nav.party || !state.tripSpot || state.anim) return null;
    if (document.body.classList.contains('voting') || document.body.classList.contains('starting')) return null;
    const i = state.friends.findIndex((f) => f.me), me = state.friends[i], route = state.routes[i];
    if (!me || !route || state.target < 0) return null;
    const live = $('partyGps').checked && gpsFix && Date.now() - gpsFix.at < 30000;
    const g = state.g, t = state.tripSpot.node;
    return {
      me: live ? gpsFix : { lat: me.lat, lon: me.lon, heading: null, speed: 0, at: 0 },
      color: me.color.hex, route: routeLatLngs(me, route), spot: { lat: g.lat[t], lon: g.lon[t] }, conditions: driveConditions(),
      friends: state.friends.map((f, k) => ({ f, r: state.routes[k] })).filter(({ f }) => !f.me)
        .map(({ f, r }) => ({ id: f.pid, lat: f.lat, lon: f.lon, color: f.color.hex, initial: initial(f.name), label: r ? `${f.name} · ${fmtMin(r.seconds)}` : f.name })),
    };
  }
  /** Put yourself somewhere by hand (only used while live location is off). */
  function setMySpot(lat, lon) {
    if (!inArea(lat, lon)) { toast('That spot is outside the mapped Islamabad area.'); return; }
    state.party.update({ lat, lon }, { urgent: true });
  }
  const drive = window.JadwalDrive.create({
    host: $('drive'), loadStyle: Basemap.loadStyle, read: drivePicture,
    onTap: (lat, lon) => { if (state.party && !$('partyGps').checked) setMySpot(lat, lon); },
    padding: () => (mobileMQ.matches ? { top: Math.round(window.innerHeight * 0.45), bottom: 190, left: 20, right: 20 }
      : { top: Math.round(window.innerHeight * 0.4), bottom: 60, left: 400, right: 20 }),
    onChange: (v) => {
      document.body.classList.toggle('driving', v.shown);
      $('driveTools').hidden = $('driveSpeed').hidden = !v.shown;
      if (!v.shown) return;
      $('driveRecenter').hidden = v.following;
      $('driveMode').querySelector('span').textContent = v.flat ? 'Flat' : 'Turning';
      $('driveMode').setAttribute('aria-label', v.flat ? 'North stays up. Tap to let the map turn with you' : 'The map turns with you. Tap to keep north up');
      $('driveSpeed').querySelector('b').textContent = drive.speed;
    },
  });
  $('driveRecenter').onclick = drive.recenter;
  $('driveMode').onclick = () => { drive.toggleFlat(); toast(drive.state().flat ? 'Flat map: north stays up' : 'The map turns with you'); };
  const myIndex = () => state.friends.findIndex((f) => f.me);
  function roadMetres(pid) {
    const i = state.friends.findIndex((f) => f.pid === pid), r = i >= 0 && state.routes[i];
    return r ? r.metres : Infinity;
  }
  const tripUI = window.JadwalTripUI.create({
    state, $, svg, esc: escapeHtml, fmtKm, fmtMin, map, toast, computeSpot, setSpot, roadMetres, playRace, startShow, showMoving, endMoving: endStartShow, revealWinner, onVotes, hasPlaces, openPlaces: () => { showSuggest(); fitResult(); },
    byHand: () => !$('partyGps').checked,
    haversine: GraphLib.haversine, directions: (r) => A.directions(state.g, r),
    colour: (i) => COLORS[i % COLORS.length].hex,
    myRoute: () => (myIndex() >= 0 && state.target >= 0 ? state.routes[myIndex()] : null),
    leaveParty: () => leaveParty({ quiet: true }),
    setNav: (on) => {
      if (on) { stopNav(); stopRide(); dropFlood(); state.nav = { party: true }; peekOnMobile(); drive.start(); }
      else { if (state.nav && state.nav.party) state.nav = null; drive.stop(); }
      document.body.classList.toggle('navigating', on);
      syncWakeLock();
    },
  });

  /* ---------------- party: everyone joins from their own phone ---------------- */
  let partyKind = 'start', partyMode = localStorage.getItem('jadwal-mode') || 'car';
  function openPartyDialog(kind, code = '') {
    partyKind = kind;
    $('partyDialogTitle').textContent = kind === 'join' ? 'Join a party' : 'Start a party';
    $('partyGo').textContent = kind === 'join' ? 'Join' : 'Start';
    $('codeRow').hidden = kind !== 'join';
    $('partyCodeInput').value = code; syncCode();
    $('partyName').value = localStorage.getItem('jadwal-name') || '';
    document.querySelectorAll('#partyMode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === partyMode));
    $('partyDialog').returnValue = '';
    $('partyDialog').showModal();
    setTimeout(() => ($('partyName').value ? $('partyGo') : $('partyName')).focus(), 50);
  }
  document.querySelectorAll('#partyMode button').forEach((b) => b.addEventListener('click', () => {
    partyMode = b.dataset.mode;
    document.querySelectorAll('#partyMode button').forEach((x) => x.classList.toggle('active', x === b));
  }));
  (function dialogBackdrop() {
    const d = $('partyDialog');
    const outside = (e) => { const r = d.getBoundingClientRect(); return e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
    let from = false;
    d.addEventListener('pointerdown', (e) => { from = outside(e); });
    d.addEventListener('click', (e) => { if (from && outside(e)) d.close('cancel'); from = false; });
  })();
  $('partyStart').onclick = () => openPartyDialog('start');
  $('partyJoinBtn').onclick = () => openPartyDialog('join');
  $('partyDialog').addEventListener('close', () => {
    if ($('partyDialog').returnValue !== 'ok') return;
    const name = $('partyName').value.trim() || 'Me';
    const code = $('partyCodeInput').value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (partyKind === 'join' && code.length < 4) { toast('That code looks too short.'); return; }
    localStorage.setItem('jadwal-name', name); localStorage.setItem('jadwal-mode', partyMode);
    startParty(partyKind === 'join' ? code : PartyLib.newCode(), name, partyMode, partyKind !== 'join');
  });

  /* The party survives closing the app: only "Leave party" (or being removed) forgets it. */
  const SAVED_PARTY = 'jadwal-party', RESUME_MS = 3 * 3600 * 1000;      // same as when others drop a silent member
  function saveParty() {
    const p = state.party; if (!p) return;
    const { lat, lon, ready, move, votes, pick } = p.me;
    localStorage.setItem(SAVED_PARTY, JSON.stringify({ code: p.code, name: p.me.name, mode: p.me.mode, at: Date.now(),
      gps: $('partyGps').checked, me: { lat, lon, ready, move, votes, pick }, trip: p.trip }));
  }
  function savedParty() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVED_PARTY));
      return s && s.code && Date.now() - s.at < RESUME_MS ? s : null;
    } catch (e) { return null; }
  }
  document.addEventListener('visibilitychange', saveParty);
  window.addEventListener('pagehide', saveParty);
  function startParty(code, name, mode, leader = false, restore = null) {
    if (state.party) leaveParty({ quiet: true });
    stopAnim(); stopRide(); stopNav(); clearResult();
    for (const f of [...state.friends]) removeFriend(f, { silent: true });
    $('race').hidden = true;                 // in a party, "I'm ready" is the one button
    state.partyFirstFit = true; state.venue = null; state.tally = null;
    state.party = new PartyLib.Party({
      code, me: { name, mode }, leader, restore,
      onChange: onPartyChange,
      onStatus: partyStatus,
    });
    history.replaceState(null, '', location.pathname + '#party=' + code);
    $('partyIdle').hidden = true; $('partyLive').hidden = false; $('partyCode').textContent = code;
    renderFriends(); afterFriendsChanged();
    state.party.start();
    tripUI.attach();
    if (restore) {
      $('partyGps').checked = restore.gps !== false;
      if (!$('partyGps').checked) $('partyLocInfo').textContent = 'Spot set by hand. Turn this on to follow your GPS';
    }
    if ($('partyGps').checked) startPartyGps();
    saveParty();
    setStatus(restore ? `Back in party ${code}` : 'Party started. Invite friends: the meetup is revealed when the trip starts.', 'live');
  }
  let partyInfoText = '', lastRelayWarn = 0;
  function setPartyInfo(t) { partyInfoText = t; $('partyInfo').textContent = t; $('partyInfo').style.color = ''; }
  function partyStatus(s) {
    const info = $('partyInfo');
    if (s === 'connected') { info.textContent = partyInfoText || 'Connected'; info.style.color = ''; }
    else if (s === 'reconnecting' || s === 'retrying') { info.textContent = 'Reconnecting…'; info.style.color = 'var(--orange)'; }
    else if (s === 'offline') {
      info.textContent = 'Can\'t reach the party relay · retrying'; info.style.color = 'var(--red)';
      if (Date.now() - lastRelayWarn > 60000) {
        lastRelayWarn = Date.now();
        toast('Can\'t reach the party relay (ntfy.sh). Try mobile data or Wi-Fi, or turn off any ad/content blocker.', 7000);
      }
    }
  }
  function startPartyGps() {
    stopPartyGps();
    if (!navigator.geolocation) { $('partyLocInfo').textContent = `No GPS here: ${tapWord.toLowerCase()} the map to set your spot`; return; }
    let last = null;
    state.partyWatch = navigator.geolocation.watchPosition((p) => {
      if (!state.party) return;
      const lat = p.coords.latitude, lon = p.coords.longitude;
      if (!inArea(lat, lon)) { $('partyLocInfo').textContent = `You're outside Islamabad: ${tapWord.toLowerCase()} the map to set your spot`; return; }
      $('partyLocInfo').textContent = 'Your pin follows your GPS';
      const now = Date.now();
      gpsTrack = window.JadwalDrive.track(gpsTrack, lat, lon, p.coords.speed, now);      // some phones give no speed
      gpsFix = { lat, lon, heading: p.coords.heading, speed: gpsTrack.speed, at: now };
      if (last && GraphLib.haversine(last[0], last[1], lat, lon) < 40) return;   // ignore jitter
      state.party.update({ lat, lon }, { urgent: !last }); last = [lat, lon];
    }, () => { $('partyLocInfo').textContent = `Location is off: ${tapWord.toLowerCase()} the map to set your spot`; $('partyGps').checked = false; },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  }
  function stopPartyGps() { if (state.partyWatch != null) navigator.geolocation.clearWatch(state.partyWatch); state.partyWatch = null; }
  $('partyGps').onchange = () => {
    if ($('partyGps').checked) startPartyGps();
    else { stopPartyGps(); $('partyLocInfo').textContent = `${tapWord} the map or drag your pin to set your spot`; }
  };

  let partyRecalcTimer = 0, partyStructural = false;
  /** Mirror the party's member list into friends/pins, then refresh the meetup. */
  function onPartyChange(members, why) {
    if (!state.party || !state.g) return;
    saveParty();
    const located = members.filter((m) => m.lat != null && inArea(m.lat, m.lon)).slice(0, MAX_FRIENDS);
    const keep = new Set(located.map((m) => m.id)), before = state.friends.length;
    for (const f of [...state.friends]) if (!keep.has(f.pid)) removeFriend(f, { silent: true });
    let structural = false;
    located.forEach((m, idx) => {
      let f = state.friends.find((x) => x.pid === m.id);
      if (!f) { f = addFriend(m.lat, m.lon, m.name, m.mode, { pid: m.id, me: m.me, color: COLORS[idx], silent: true }); structural = true; if (!f) return; }
      else {
        if (f.lat !== m.lat || f.lon !== m.lon) { moveFriend(f, m.lat, m.lon); f.where = placeName(m.lat, m.lon); }
        if (f.mode !== m.mode) structural = true;
        f.name = m.name; f.mode = m.mode;
      }
      f.color = COLORS[idx];
    });
    state.friends.sort((a, b) => located.findIndex((m) => m.id === a.pid) - located.findIndex((m) => m.id === b.pid));
    // a running animation indexes the friend list: stop it if people came or went
    if (state.anim && (structural || state.friends.length !== before)) { stopAnim(); flood.clear(); }
    renderFriends();
    const waiting = members.length - located.length;
    setPartyInfo(`${members.length} in the party${waiting ? ` · ${waiting} waiting for location` : ''}`);
    const who = why && (why.joined || why.left) ? members.find((m) => m.id === (why.joined || why.left)) : null;
    if (why && why.joined && who && !who.me) toast(`${who.name} joined the party`);
    if (why && why.left) toast('Someone left the party');
    tripUI.sync();
    $('race').disabled = !!state.tripSpot || state.friends.length < 2;
    if (state.friends.length < (state.tripSpot ? 1 : 2)) { clearResult(); return; }
    // throttle: everyone's GPS ticking shouldn't recompute more than every 2.5 s (a steady stream must not starve it)
    partyStructural = partyStructural || structural;
    if (partyRecalcTimer && !structural) return;
    clearTimeout(partyRecalcTimer);
    partyRecalcTimer = setTimeout(() => {
      partyRecalcTimer = 0;
      if (!state.party || state.anim) return;
      recalc({ full: true });
      const navigating = state.nav && state.nav.party;
      if ((partyStructural || state.partyFirstFit) && !navigating) {
        if (secretMeetup()) map.fitBounds(L.latLngBounds(state.friends.map((f) => [f.lat, f.lon])), padOpts()); else fitResult();
        state.partyFirstFit = false;
      }
      partyStructural = false;
      tripUI.onRoute();
      if (!state.tripSpot) setStatus(`${state.friends.length} friends in · the meetup is revealed when the trip starts`, 'live');
      else setStatus('Trip in progress · live', 'live');
    }, structural ? 200 : 1200);
  }
  function leaveParty({ quiet = false } = {}) {
    if (!state.party) return;
    localStorage.removeItem(SAVED_PARTY);
    endStartShow(); endReveal(); stopAnim(); tripUI.detach(); state.tripSpot = null;
    clearTimeout(partyRecalcTimer); partyRecalcTimer = 0;
    state.party.leave(); state.party = null; stopPartyGps(); document.body.classList.remove('voting'); state.venue = null; state.tally = null;
    for (const f of [...state.friends]) removeFriend(f, { silent: true });
    $('partyIdle').hidden = false; $('partyLive').hidden = true; $('race').hidden = false;
    clearResult(); renderFriends(); afterFriendsChanged();
    history.replaceState(null, '', location.pathname);
    if (!quiet) { setStatus('You left the party.'); toast('Left the party'); }
  }
  $('partyLeave').onclick = () => leaveParty();
  $('partyShare').onclick = async () => {
    if (!state.party) return;
    const url = location.origin + location.pathname + '#party=' + state.party.code;
    if (navigator.share && touchUI) {
      try { await navigator.share({ title: 'Join my Jadwal party', text: 'Join so we can find the fairest place to meet:', url }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(url); toast('Invite link copied. Send it to your friends.'); }
    catch (e) { toast(url, 8000); }
  };

  /* ---------------- interaction polish ---------------- */
  /** A burst of small dots from the middle of an element (reveal winner, ready-up). */
  function burst(el, colors = COLORS.map((c) => c.hex)) {
    if (reducedMotion.matches || !el) return;
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    for (let i = 0; i < 18; i++) {
      const p = document.createElement('i'), a = Math.PI * 2 * i / 18 + Math.random() * 0.4, v = 50 + Math.random() * 70;
      p.className = 'spark'; p.style.cssText = `left:${x}px;top:${y}px;background:${colors[i % colors.length]}`;
      document.body.appendChild(p);
      p.animate([{ transform: 'translate(-50%,-50%)', opacity: 1 },
        { transform: `translate(calc(-50% + ${Math.cos(a) * v}px), calc(-50% + ${Math.sin(a) * v + 24}px)) scale(.3)`, opacity: 0 }],
      { duration: 650 + Math.random() * 250, easing: 'cubic-bezier(.2,.7,.3,1)' }).onfinish = () => p.remove();
    }
  }
  $('readyBtn').addEventListener('click', () => { if (!$('readyBtn').classList.contains('on')) burst($('readyBtn')); });
  /** A risky button only acts after being held; a quick tap says so. Keyboard presses go straight through. */
  function holdToConfirm(btn, ms = 900) {
    let timer = 0, ok = false, doneAt = 0;
    const cancel = () => { clearTimeout(timer); btn.classList.remove('holding'); };
    btn.classList.add('hold'); btn.style.setProperty('--hold', ms + 'ms');
    btn.addEventListener('pointerdown', (e) => {
      if (e.button) return; cancel(); void btn.offsetWidth; btn.classList.add('holding');
      timer = setTimeout(() => { btn.classList.remove('holding'); if (navigator.vibrate) navigator.vibrate(40); ok = true; doneAt = Date.now(); btn.click(); ok = false; }, ms);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((n) => btn.addEventListener(n, cancel));
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      if (ok || e.detail === 0) return;
      e.stopImmediatePropagation();
      if (Date.now() - doneAt > 600) toast('Press and hold to confirm');
    }, true);
  }
  holdToConfirm($('partyLeave')); holdToConfirm($('endTrip'));
  /** Friend rows (pins on one device): swipe left to remove. */
  (function swipeToRemove() {
    const ul = $('friends'); let d = null;
    ul.addEventListener('pointerdown', (e) => {
      const li = e.target.closest('.friend');
      if (!li || state.party || e.button || e.target.closest('input, button, select')) return;
      d = { li, x: e.clientX, y: e.clientY, id: e.pointerId, dx: 0, on: false };
    });
    window.addEventListener('pointermove', (e) => {
      if (!d || e.pointerId !== d.id) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.on) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        if (Math.abs(dy) > Math.abs(dx)) { d = null; return; }
        d.on = true; d.li.classList.add('swiping'); try { d.li.setPointerCapture(d.id); } catch (err) { /* released */ }
      }
      d.dx = Math.min(0, dx);
      d.li.style.setProperty('--sx', (d.dx < -140 ? -140 + (d.dx + 140) * 0.25 : d.dx) + 'px');       // rubber band past the end
    });
    const end = (e) => {
      if (!d || e.pointerId !== d.id) return;
      const { li, dx, on } = d; d = null;
      if (!on) return;
      li.classList.remove('swiping');
      if (dx > -90) { li.style.setProperty('--sx', '0px'); return; }
      const f = state.friends.find((x) => String(x.id) === li.dataset.id); if (!f) return;
      if (navigator.vibrate) navigator.vibrate(30);
      li.style.height = li.offsetHeight + 'px'; void li.offsetHeight; li.classList.add('gone');
      setTimeout(() => removeFriend(f), reducedMotion.matches ? 0 : 260);
    };
    window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  })();
  /** The join code is checked as you type: only letters and digits, a count, a tick at four, Join waits for it. */
  function syncCode() {
    const inp = $('partyCodeInput'), row = $('codeRow'), v = inp.value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4);
    if (v !== inp.value) { inp.value = v; row.classList.remove('shake'); void row.offsetWidth; row.classList.add('shake'); }
    row.classList.toggle('ok', v.length === 4); row.classList.toggle('part', v.length > 0 && v.length < 4);
    $('codeFb').textContent = v.length && v.length < 4 ? `${v.length}/4` : '';
    $('partyGo').disabled = partyKind === 'join' && v.length < 4;
  }
  $('partyCodeInput').addEventListener('input', syncCode);

  /* ---------------- bottom sheet (peek / half / full) ---------------- */
  const panel = $('panel');
  let expandTimer = 0;
  function setSheet(pos) {
    if (panel.dataset.sheet === 'peek' && pos !== 'peek') {        // content was hidden: let it fade in with the sheet
      panel.classList.add('expanding'); clearTimeout(expandTimer); expandTimer = setTimeout(() => panel.classList.remove('expanding'), 450);
    }
    panel.dataset.sheet = pos;
    $('panelToggle').setAttribute('aria-label', pos === 'peek' ? 'Expand panel' : 'Collapse panel');
    if (pos === 'peek') panel.scrollTop = 0;
  }
  function peekOnMobile() { if (mobileMQ.matches) setSheet('peek'); }
  setSheet('half');
  $('panel').addEventListener('scroll', () => $('panel').classList.toggle('scrolled', $('panel').scrollTop > 4), { passive: true });
  $('panelToggle').onclick = () => setSheet(panel.dataset.sheet === 'peek' ? 'half' : 'peek');
  /** Drag from the handle or header (anywhere when collapsed). A flick or a 60px drag moves a step; a long drag snaps to the nearest. */
  (function sheetDrag() {
    const grab = $('sheetHandle'), NEXT = { peek: 'half', half: 'full', full: 'half' };
    const stops = () => [['peek', 88], ['half', window.innerHeight * 0.5], ['full', window.innerHeight - 56]];
    let d = null;
    panel.addEventListener('pointerdown', (e) => {
      if (!mobileMQ.matches || !e.isPrimary || e.button || e.target.closest('.sheet-head button')) return;
      const onTop = !!e.target.closest('.grabber, .sheet-head');
      if (!onTop && panel.dataset.sheet !== 'peek') return;      // an open sheet scrolls its content instead
      d = { id: e.pointerId, y: e.clientY, h: panel.getBoundingClientRect().height, moved: false,
        onGrab: !!e.target.closest('.grabber'), trail: [[e.timeStamp, e.clientY]] };
    });
    window.addEventListener('pointermove', (e) => {
      if (!d || e.pointerId !== d.id) return;
      const dy = d.y - e.clientY;
      if (!d.moved && Math.abs(dy) <= 6) return;
      if (!d.moved) { d.moved = true; panel.classList.add('dragging'); try { panel.setPointerCapture(d.id); } catch (err) { /* released */ } }
      const s = stops(), min = s[0][1], max = s[2][1], h = d.h + dy;
      panel.style.height = (h > max ? max + (h - max) * 0.2 : h < min ? min + (h - min) * 0.2 : h) + 'px';   // rubber band
      d.trail.push([e.timeStamp, e.clientY]);
      while (d.trail.length > 2 && e.timeStamp - d.trail[0][0] > 100) d.trail.shift();
    });
    const end = (e) => {
      if (!d || e.pointerId !== d.id) return;
      const { moved, onGrab, trail, h: startH } = d; d = null;
      if (!moved) { if (onGrab && e.type === 'pointerup') setSheet(NEXT[panel.dataset.sheet]); return; }
      const h = panel.getBoundingClientRect().height, s = stops();
      const speed = (trail[0][1] - e.clientY) / Math.max(16, e.timeStamp - trail[0][0]);    // px per ms, up is positive
      const near = s.reduce((best, x) => (Math.abs(x[1] - h) < Math.abs(best[1] - h) ? x : best));
      const wouldReturn = Math.abs(near[1] - startH) < 20;
      const dir = Math.abs(speed) > 0.3 ? Math.sign(speed) : wouldReturn && Math.abs(h - startH) > 60 ? Math.sign(h - startH) : 0;
      const pos = dir > 0 ? (s.find(([, v]) => v > h + 10) || s[2])[0]
        : dir < 0 ? ([...s].reverse().find(([, v]) => v < h - 10) || s[0])[0] : near[0];
      panel.classList.remove('dragging'); void panel.offsetHeight; panel.style.height = '';
      setSheet(pos);
    };
    window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
    grab.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSheet(NEXT[panel.dataset.sheet]); } });
  })();
  if ('ResizeObserver' in window) new ResizeObserver(() => map.invalidateSize({ pan: false })).observe($('map'));
  else window.addEventListener('resize', () => map.invalidateSize());

  map.on('click', (e) => {
    if (!state.g) return;
    if (state.tool) { onHazardClick(e.latlng.lat, e.latlng.lng); return; }
    if (condOpen()) { condPopup.dismiss(); return; }      // first tap on the map just closes a pop-up
    if (suggestOpen()) { placesPopup.dismiss(); return; }
    if (state.party) {          // in a party you can only set your own spot
      const me = state.friends.find((f) => f.me);
      if (!inArea(e.latlng.lat, e.latlng.lng)) { toast('That spot is outside the mapped Islamabad area.'); return; }
      $('partyGps').checked = false; stopPartyGps();
      $('partyLocInfo').textContent = 'Spot set by hand. Turn this on to follow your GPS';
      state.party.update({ lat: e.latlng.lat, lon: e.latlng.lng }, { urgent: true });
      if (!me) toast('Your spot is set.');
      return;
    }
    if (state.friends.length < MAX_FRIENDS) addFriend(e.latlng.lat, e.latlng.lng);
    else toast('5 friends max. Drag a pin, or remove one first.');
  });

  /* ---------------- share link (local pins) ---------------- */
  function updateHash() {
    if (state.party) return;
    const f = state.friends.map((x) => `${x.lat.toFixed(5)},${x.lon.toFixed(5)},${encodeURIComponent(x.name)},${x.mode}`).join(';');
    history.replaceState(null, '', f ? '#f=' + f : location.pathname);
  }
  $('share').onclick = async () => {
    if (state.party) { $('partyShare').click(); return; }
    updateHash();
    if (touchUI && navigator.share) {
      try { await navigator.share({ title: 'Jadwal meetup', text: 'Our pins on Jadwal: the fairest place to meet.', url: location.href }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(location.href); toast('Link copied. Friends will see the same pins.'); }
    catch (e) { toast('Copy this link from the address bar.'); }
  };
  function loadHash() {
    const m = location.hash.match(/f=([^&]+)/); if (!m) return false;
    m[1].split(';').forEach((p) => { const [la, lo, n, md] = p.split(','); if (la && lo) addFriend(+la, +lo, n ? decodeURIComponent(n) : undefined, md); });
    return state.friends.length >= 2;
  }

  /* ---------------- install as an app ---------------- */
  let installEvt = null;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; $('install').hidden = false; });
  window.addEventListener('appinstalled', () => { $('install').hidden = true; toast('Jadwal installed. Open it from your home screen.'); });
  if (isIOS && !standalone) $('install').hidden = false;   // iPhone has no install prompt: show instructions
  $('install').onclick = async () => {
    if (!installEvt) { toast('On iPhone: tap Share, then "Add to Home Screen".', 6000); return; }
    installEvt.prompt();
    await installEvt.userChoice; installEvt = null; $('install').hidden = true;
  };

  /* ---------------- keep the screen on during a ride / navigation ---------------- */
  let wakeLock = null;
  async function syncWakeLock() {
    const want = !!(state.nav || state.ride);
    try {
      if (want && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!want && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* not supported or denied: harmless */ }
  }
  document.addEventListener('visibilitychange', syncWakeLock);

  /* ---------------- offline (service worker) ---------------- */
  function setupOffline() {
    const pill = $('offline');
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') { pill.textContent = 'Offline: n/a'; return; }
    navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => {
      pill.textContent = 'Works offline'; pill.classList.add('ready');
    }).catch(() => { pill.textContent = 'Offline: unavailable'; });
    window.addEventListener('offline', () => toast('You are offline. Pathfinding still works on the saved road map.'));
  }

  /* ---------------- boot ---------------- */
  async function boot(force = false) {
    const overlay = $('loading');
    overlay.classList.remove('hidden');
    try {
      const { graph } = await GraphLib.loadGraph((msg) => { $('loadingText').textContent = msg; }, { forceDownload: force });
      state.g = graph;
      const [s, w, n, e] = graph.bbox;
      map.setMaxBounds([[s - 0.05, w - 0.08], [n + 0.05, e + 0.08]]);
      flood.reset();
      setStatus(`${tapWord} the map to add 2–5 friends`, 'ok');
      const wait = reducedMotion.matches ? 0 : 1500 - performance.now();      // measured from page open
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      overlay.classList.add('hidden'); document.body.classList.add('ready');
      hazardMap(); renderConditions(); renderFriends();
      const pm = location.hash.match(/party=([a-z0-9]+)/);
      const saved = savedParty();
      // reopened (or reloaded) while in a party: go straight back in, unless the link is for another one
      if (saved && (pm ? pm[1] === saved.code : !location.hash.includes('f='))) {
        startParty(saved.code, saved.name, saved.mode, false, saved);
        toast(`You're back in party ${saved.code}. Use Leave party to get out.`, 6000);
      } else if (pm) openPartyDialog('join', pm[1]);
      else if (loadHash()) { findPing(); }
      else toast(`${tapWord} the map to drop your friends, or start a party.`, 5000);
    } catch (err) {
      console.error(err);
      $('loadingText').innerHTML = `Could not load the road network.<br><small>${escapeHtml(err.message || err)}</small><br><br>
        Check your internet connection, or run <code>python scripts/extract_graph.py</code>.
        <br><button class="btn-primary" id="retry">Try again</button>`;
      $('retry').onclick = () => boot(true);
    }
  }
  window.addEventListener('hashchange', () => {
    const pm = location.hash.match(/party=([a-z0-9]+)/);
    if (pm && state.g && (!state.party || state.party.code !== pm[1])) openPartyDialog('join', pm[1]);
  });
  setupOffline();
  boot();
  window.jadwal = { state, map, recalc, run, findPing, drive, driveConditions, revealWinner }; // handy for debugging in the console
})();
