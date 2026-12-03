/* Jadwal - UI: map, pins, flood-fill animation, dashboard, incidents, venues, group ride. */
(function () {
  'use strict';
  const GraphLib = window.JadwalGraph, A = window.JadwalAlgo;

  const COLORS = [
    { name: 'Gold', hex: '#FFC83D' }, { name: 'Pink', hex: '#FF4FA3' }, { name: 'Cyan', hex: '#22D3EE' },
    { name: 'Purple', hex: '#A78BFA' }, { name: 'Green', hex: '#4ADE80' },
  ];
  const MAX_FRIENDS = 5;
  const HAZARD_STYLE = {
    block: { color: '#ff3b4f', icon: '⛔', label: 'Roadblock / security diversion', reach: 150 },
    checkpoint: { color: '#60a5fa', icon: '👮', label: 'Police checkpoint (+7 min)', reach: 150 },
    jam: { color: '#fb923c', icon: '🚗', label: 'Traffic jam (3× slower)', reach: 500 },
  };
  const VENUE_ICON = { cafe: '☕', restaurant: '🍽️', fast_food: '🍔', ice_cream: '🍦', food_court: '🍜',
    park: '🌳', mall: '🛍️', cinema: '🎬' };
  const RIDE_SPEEDUP = 60; // 1 real second = 1 simulated minute

  const $ = (id) => document.getElementById(id);
  const state = {
    g: null, friends: [], mode: 'simultaneous', tool: null,
    slow: null, fast: null, shown: null, target: -1, venue: null,
    routes: [], routeLayer: null, meetMarker: null,
    hazards: new Map(), hazardSeq: 1, segHazard: new Map(),
    anim: null, ride: null, nav: null, venueLayer: null, nextId: 1,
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
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
  }
  function setStatus(msg, cls = '') { const s = $('status'); s.textContent = msg; s.className = 'status ' + cls; }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function isPeak() {
    const v = $('traffic').value;
    if (v === 'peak') return true;
    if (v === 'off') return false;
    const h = new Date().getHours();
    return (h >= 8 && h < 10) || (h >= 16 && h < 19);
  }
  function hazardMap() {
    const m = new Map();
    for (const h of state.hazards.values()) for (const s of h.segs) m.set(s, { type: h.type });
    return m;
  }
  const currentCosts = () => A.buildCosts(state.g, hazardMap(), { peak: isPeak() });

  /* ---------------- map ---------------- */
  const map = L.map('map', { zoomControl: true, minZoom: 10, maxZoom: 18 }).setView([33.6844, 73.0479], 12);
  // CARTO basemaps now require an API key (tiles show "API KEY REQUIRED"), so the default is
  // keyless OSM tiles darkened with a CSS filter (.tiles-dark-filter in style.css).
  const osmDark = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, className: 'tiles-dark-filter',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  });
  L.control.layers({ 'Dark': osmDark, 'Light (OSM standard)': osm }, null, { position: 'topright' }).addTo(map);
  map.createPane('flood').style.zIndex = 420;
  map.createPane('hazards').style.zIndex = 425;
  map.createPane('routes').style.zIndex = 430;
  state.routeLayer = L.layerGroup().addTo(map);
  state.venueLayer = L.layerGroup().addTo(map);

  /* ---------------- flood-fill canvas (60 FPS animation layer) ---------------- */
  class FloodLayer {
    constructor(map) {
      this.map = map; this.log = null; this.drawn = 0; this.proj = new Map(); this.pad = 0.25;
      this.canvas = L.DomUtil.create('canvas', 'flood-canvas', map.getPane('flood'));
      this.ctx = this.canvas.getContext('2d');
      map.on('moveend zoomend resize viewreset', () => this.reset());
      map.on('zoomstart', () => { this.canvas.style.visibility = 'hidden'; });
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
      this.canvas.width = w * dpr; this.canvas.height = h * dpr;
      this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const origin = this.map.getPixelOrigin();
      this.ox = origin.x + topLeft.x; this.oy = origin.y + topLeft.y;
      this.p = this.projection(this.map.getZoom());
      this.canvas.style.visibility = 'visible';
      if (this.log) this.drawRange(0, this.drawn);
    }
    start(log, friends) { this.log = log; this.colors = friends.map((f) => f.color.hex); this.drawn = 0; this.reset(); }
    clear() { this.log = null; this.drawn = 0; this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); }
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
      ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
      ctx.lineWidth = this.map.getZoom() >= 15 ? 3 : 1.8; ctx.globalAlpha = 0.8;
      paths.forEach((p, i) => { ctx.strokeStyle = this.colors[i]; ctx.stroke(p); });
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
  }
  const flood = new FloodLayer(map);

  /* ---------------- friends ---------------- */
  function pinIcon(f, idx) {
    return L.divIcon({ className: '', iconSize: [28, 28], iconAnchor: [14, 34],
      html: `<div class="pin" style="background:${f.color.hex};color:${f.color.hex}"><b>${idx + 1}</b></div>` });
  }
  function placeName(lat, lon) {
    const g = state.g; let best = null, bd = 2500;
    for (const p of g.places) { const d = GraphLib.haversine(lat, lon, p[1], p[2]); if (d < bd) { bd = d; best = p[0]; } }
    if (best) return best;
    const node = g.nearestNode(lat, lon);
    for (let k = g.incStart[node]; k < g.incStart[node + 1]; k++) { const n = g.names[g.segName[g.incSeg[k]]]; if (n) return n; }
    return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  }
  function inArea(lat, lon) { const [s, w, n, e] = state.g.bbox; return lat >= s && lat <= n && lon >= w && lon <= e; }

  function addFriend(lat, lon, name) {
    if (state.friends.length >= MAX_FRIENDS) { toast(`Up to ${MAX_FRIENDS} friends.`); return null; }
    if (!inArea(lat, lon)) { toast('That spot is outside the mapped Islamabad area.'); return null; }
    const used = new Set(state.friends.map((f) => f.color.name));
    const color = COLORS.find((c) => !used.has(c.name));
    const f = { id: state.nextId++, color, name: name || color.name, lat, lon, node: state.g.nearestNode(lat, lon) };
    f.marker = L.marker([lat, lon], { draggable: true, icon: pinIcon(f, state.friends.length), autoPan: true }).addTo(map);
    f.marker.on('drag', () => onPinMove(f, false));
    f.marker.on('dragend', () => onPinMove(f, true));
    f.where = placeName(lat, lon);
    state.friends.push(f);
    renderFriends();
    afterFriendsChanged();
    return f;
  }
  function removeFriend(f) {
    map.removeLayer(f.marker);
    state.friends = state.friends.filter((x) => x !== f);
    state.friends.forEach((x, i) => x.marker.setIcon(pinIcon(x, i)));
    renderFriends(); afterFriendsChanged();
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
    if (final) { f.where = placeName(f.lat, f.lon); renderFriends(); }
    if (!$('liveRecalc').checked && !final) return;
    const now = performance.now();
    if (!final && now - dragTimer < 90) return;
    dragTimer = now;
    if (state.friends.length >= 2) recalc({ full: final });
  }
  function renderFriends() {
    const ul = $('friends'); ul.innerHTML = '';
    state.friends.forEach((f, i) => {
      const li = document.createElement('li'); li.className = 'friend';
      li.innerHTML = `<span class="dot" style="background:${f.color.hex};color:${f.color.hex}"></span>
        <input class="name" value="${escapeHtml(f.name)}" aria-label="Friend ${i + 1} name">
        <span class="where" title="${escapeHtml(f.where)}">${escapeHtml(f.where)}</span>
        <button title="Use my current location">📍</button><button title="Zoom to">🔎</button><button title="Remove">✕</button>`;
      const [nameEl] = li.getElementsByTagName('input');
      nameEl.addEventListener('change', () => { f.name = nameEl.value.trim() || f.color.name; renderTrips(); renderMeSelect(); });
      const [gps, zoom, del] = li.getElementsByTagName('button');
      gps.onclick = () => locate((lat, lon) => { if (moveFriend(f, lat, lon)) { f.where = placeName(lat, lon); renderFriends(); recalc({ full: true }); } });
      zoom.onclick = () => map.setView([f.lat, f.lon], 15);
      del.onclick = () => removeFriend(f);
      ul.appendChild(li);
    });
    $('friendHint').textContent = state.friends.length < 2
      ? 'Click the map to drop at least 2 friends (up to 5). Drag pins to adjust.'
      : 'Drag pins to adjust. Click the map to add more friends.';
    renderMeSelect();
  }
  function afterFriendsChanged() {
    const ok = state.friends.length >= 2;
    $('run').disabled = !ok; $('race').disabled = !ok;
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
    const g = state.g, cost = currentCosts(), sources = state.friends.map((f) => f.node);
    state.cost = cost;
    state.fast = A.simultaneous(g, sources, cost, { record });
    state.slow = A.sequential(g, sources, cost, { record });
  }
  let slowTimer = 0;
  /** Recalculate without animation (pin moved, hazard added, traffic changed, venue chosen). */
  function recalc({ full = false } = {}) {
    if (state.friends.length < 2 || !state.g) return;
    stopAnim(); flood.clear();
    const g = state.g, cost = currentCosts(), sources = state.friends.map((f) => f.node);
    state.cost = cost;
    // mid-ride the destination is locked in: just reroute the moving cars around the change
    if (state.ride) { rerouteRiders(); return; }
    let res;
    if (state.venue) res = A.toTarget(g, sources, state.venue.node, cost);
    else { res = A.simultaneous(g, sources, cost, { record: false }); state.fast = res; }
    showResult(res, { keepVenues: !!state.venue });
    clearTimeout(slowTimer);
    if (!state.venue) {
      // the exhaustive search is only needed for the comparison numbers: do it when the user pauses
      slowTimer = setTimeout(() => {
        state.slow = A.sequential(g, sources, cost, { record: false });
        renderStats(state.mode === 'sequential' ? state.slow : state.fast);
      }, full ? 30 : 400);
    }
    updateHash();
  }

  function run(mode, then) {
    if (state.friends.length < 2) return;
    stopAnim(); stopRide(); clearResult(true);
    state.venue = null;
    setStatus('Searching…');
    computeBoth(true);
    const res = mode === 'sequential' ? state.slow : state.fast;
    // same drawing rate for both modes, so the smart way visibly finishes sooner
    const speed = +$('speed').value;
    const slowSeconds = 48 / speed;
    const rate = Math.max(20, state.slow.log.n / (slowSeconds * 60));
    flood.start(res.log, state.friends);
    let shown = 0;
    const tick = () => {
      shown = Math.min(res.log.n, shown + rate);
      flood.advance(Math.floor(shown));
      const i = Math.max(0, Math.floor(shown) - 1);
      $('statWork').textContent = fmtInt(res.log.work[i]);
      if (mode === 'sequential') {
        const f = state.friends[res.log.src[i]];
        setStatus(`🐢 One by One: exploring the whole city from ${f.name} (${res.log.src[i] + 1}/${state.friends.length})…`);
      } else setStatus('⚡ All at Once: all frontiers expanding together until they meet…');
      if (shown < res.log.n) state.anim = requestAnimationFrame(tick);
      else { state.anim = null; showResult(res); doneStatus(res); then && then(); }
    };
    state.anim = requestAnimationFrame(tick);
  }
  function doneStatus(res) {
    if (res.meet < 0) return;
    const saved = 100 * (1 - state.fast.work / state.slow.work);
    setStatus(res.mode === 'sequential'
      ? `Done. One by One checked ${fmtInt(res.work)} road segments.`
      : `Found it! All at Once checked ${fmtInt(res.work)} segments, ${saved.toFixed(0)}% less work.`, 'ok');
  }
  function stopAnim() { if (state.anim) cancelAnimationFrame(state.anim); state.anim = null; }

  function showResult(res, { keepVenues = false } = {}) {
    state.shown = res;
    const g = state.g;
    if (res.meet < 0 || !isFinite(res.longest)) {
      clearRoutes();
      setStatus('No meeting point is reachable by everyone. Roadblocks may have cut someone off.', 'err');
      toast('Someone is cut off by roadblocks. Clear one and try again.');
      return;
    }
    state.target = res.meet;
    state.routes = state.friends.map((f, i) => A.path(g, res.states[i], res.meet));
    drawRoutes();
    const ll = [g.lat[res.meet], g.lon[res.meet]];
    if (!state.meetMarker) {
      state.meetMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="meet"></div>', iconSize: [40, 40], iconAnchor: [20, 20] }), zIndexOffset: 1000 })
        .addTo(map);
    } else slideMarker(state.meetMarker, ll);
    state.meetMarker.bindTooltip(state.venue ? `Meet at ${escapeHtml(state.venue.name)}` : 'Fairest meetup point', { direction: 'top', offset: [0, -16] });
    renderStats(res);
    renderTrips();
    if (!keepVenues) renderVenues();
    $('simulate').disabled = false; $('navigate').disabled = false;
    renderDirections();
  }
  function slideMarker(marker, to) {
    const from = marker.getLatLng(), t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 400), e = 1 - Math.pow(1 - k, 3);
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
      const pts = routeLatLngs(f, r);
      f.casingLine = L.polyline(pts, { pane: 'routes', color: '#05070b', weight: 9, opacity: 0.85, interactive: false }).addTo(state.routeLayer);
      f.routeLine = L.polyline(pts, { pane: 'routes', color: f.color.hex, weight: 4.5, opacity: 0.95 })
        .bindTooltip(`${escapeHtml(f.name)}: ${fmtKm(r.metres)} · ${fmtMin(r.seconds)}`, { sticky: true })
        .addTo(state.routeLayer);
    });
  }
  function clearRoutes() { state.routeLayer.clearLayers(); }
  function clearResult(keepStats) {
    clearRoutes(); flood.clear(); state.shown = null; state.target = -1;
    if (state.meetMarker) { map.removeLayer(state.meetMarker); state.meetMarker = null; }
    state.venueLayer.clearLayers(); $('venues').innerHTML = ''; $('trips').innerHTML = '';
    $('simulate').disabled = true; $('navigate').disabled = true; $('directions').innerHTML = '';
    if (!keepStats) { ['statWork', 'statSaved', 'statLongest', 'statTime'].forEach((id) => { $(id).textContent = '—'; }); $('compare').hidden = true; }
  }

  function renderStats(res) {
    if (!res) return;
    const venueMode = !!state.venue;
    $('statWork').textContent = res.work != null ? fmtInt(res.work) : '—';
    $('statLongest').textContent = fmtMin(res.longest);
    $('statTime').textContent = res.ms != null ? `${res.ms.toFixed(0)} ms` : '—';
    const cmp = $('compare');
    if (state.slow && state.fast && !venueMode && state.slow.work) {
      const saved = 100 * (1 - state.fast.work / state.slow.work);
      $('statSaved').textContent = `${saved.toFixed(0)}%`;
      const max = state.slow.work;
      cmp.innerHTML = `
        <div class="bar"><b>🐢 One by One</b><div class="track"><div class="fill" style="width:100%;background:#ff5c6c"></div></div><span>${fmtInt(state.slow.work)}</span></div>
        <div class="bar"><b>⚡ All at Once</b><div class="track"><div class="fill" style="width:${(100 * state.fast.work / max).toFixed(1)}%;background:#4ade80"></div></div><span>${fmtInt(state.fast.work)}</span></div>
        <div class="hint">Intersections visited: ${fmtInt(state.slow.settled)} vs ${fmtInt(state.fast.settled)}. Same fair answer, ${saved.toFixed(0)}% less work.</div>`;
      cmp.hidden = false;
    } else if (venueMode) { $('statSaved').textContent = '—'; cmp.hidden = true; }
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
      const extra = rider ? (rider.done ? ' · arrived ✓' : ` · ETA ${fmtMin(rider.remain)} · ${fmtKm(rider.remainM)} left`) : '';
      li.innerHTML = `<span class="dot" style="background:${f.color.hex};color:${f.color.hex}"></span>
        <span class="grow">${escapeHtml(f.name)}<span class="hint">${extra}</span></span>
        <span class="num">${fmtKm(r.metres)} · ${fmtMin(r.seconds)}</span>`;
      ul.appendChild(li);
    });
  }

  /* ---------------- road incidents ---------------- */
  document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => {
    state.tool = state.tool === b.dataset.tool ? null : b.dataset.tool;
    document.querySelectorAll('.tool').forEach((x) => x.classList.toggle('active', x.dataset.tool === state.tool));
    map.getContainer().classList.toggle('leaflet-crosshair', !!state.tool);
    if (state.tool) toast(state.tool === 'clear' ? 'Tap a marked road to clear it.' : 'Now tap a road on the map.');
  }));
  function onHazardClick(lat, lon) {
    const g = state.g, hit = g.nearestSeg(lat, lon);
    if (hit.seg < 0 || hit.dist > 80) { toast('Tap closer to a road.'); return; }
    const existing = state.segHazard.get(hit.seg);
    if (state.tool === 'clear') { if (existing) removeHazard(existing); else toast('No incident on that road.'); return; }
    if (existing) {
      const same = state.hazards.get(existing).type === state.tool;
      removeHazard(existing);
      if (same) return;
    }
    const style = HAZARD_STYLE[state.tool];
    const segs = g.streetSegments(hit.seg, style.reach).filter((s) => !state.segHazard.has(s));
    const id = state.hazardSeq++;
    const layer = L.layerGroup();
    for (const s of segs) {
      L.polyline([[g.lat[g.segU[s]], g.lon[g.segU[s]]], [g.lat[g.segV[s]], g.lon[g.segV[s]]]],
        { pane: 'hazards', color: style.color, weight: 8, opacity: 0.8, dashArray: state.tool === 'block' ? '2 10' : null, lineCap: 'round' }).addTo(layer);
      state.segHazard.set(s, id);
    }
    const name = g.names[g.segName[hit.seg]];
    L.marker([lat, lon], { icon: L.divIcon({ className: '', html: `<div class="hazard-icon">${style.icon}</div>`, iconSize: [24, 24], iconAnchor: [12, 12] }) })
      .bindTooltip(`${style.label}${name ? ' · ' + escapeHtml(name) : ''}<br><small>Tap with 🧽 Clear to remove</small>`)
      .on('click', () => { if (state.tool === 'clear') removeHazard(id); })
      .addTo(layer);
    layer.addTo(map);
    state.hazards.set(id, { type: state.tool, segs, layer });
    hazardsChanged();
    toast(`${style.icon} ${style.label}${name ? ' on ' + name : ''}. Routes updated.`);
  }
  function removeHazard(id) {
    const h = state.hazards.get(id); if (!h) return;
    map.removeLayer(h.layer);
    for (const s of h.segs) state.segHazard.delete(s);
    state.hazards.delete(id); hazardsChanged();
  }
  function hazardsChanged() {
    const n = state.hazards.size;
    $('hazardCount').textContent = n ? `${n} incident${n > 1 ? 's' : ''} on the map.` : 'No incidents reported.';
    if (state.shown && state.friends.length >= 2) recalc({ full: true });
  }
  $('clearHazards').onclick = () => { for (const id of [...state.hazards.keys()]) removeHazard(id); };
  $('traffic').onchange = () => { if (state.shown) recalc({ full: true }); toast(isPeak() ? 'Rush-hour traffic on: main roads are slower.' : 'Rush-hour traffic off.'); };

  /* ---------------- venues ---------------- */
  function venueCap() {
    const g = state.g, t = state.fast && state.fast.meet >= 0 ? state.fast.meet : state.target;
    if (t < 0) return 0;
    const closest = Math.min(...state.friends.map((f) => GraphLib.haversine(f.lat, f.lon, g.lat[t], g.lon[t])));
    return { cap: Math.max(100, closest / 2), centre: [g.lat[t], g.lon[t]] };
  }
  function renderVenues() {
    const g = state.g, ul = $('venues'); ul.innerHTML = ''; state.venueLayer.clearLayers();
    const vc = venueCap(); if (!vc) return;
    if (!g.pois.length) { $('venueHint').textContent = 'No venue data loaded. Run the Python script to include cafés & restaurants.'; return; }
    const radius = vc.cap * (+$('radius').value / 100);
    $('radius').disabled = false;
    $('radiusLabel').textContent = `${fmtKm(radius)} (max ${fmtKm(vc.cap)})`;
    const list = [];
    for (const p of g.pois) {
      const d = GraphLib.haversine(vc.centre[0], vc.centre[1], p[0], p[1]);
      if (d <= radius) list.push({ lat: p[0], lon: p[1], kind: p[2], name: p[3], d });
    }
    list.sort((a, b) => a.d - b.d);
    $('venueHint').textContent = list.length
      ? `${list.length} place${list.length > 1 ? 's' : ''} within ${fmtKm(radius)}. The radius is capped at half the closest friend's distance, so the spot stays fair.`
      : `Nothing within ${fmtKm(radius)}. You can meet at the pin itself.`;
    state.venueLayer.addLayer(L.circle(vc.centre, { radius, color: '#ffc83d', weight: 1, dashArray: '4 6', fillOpacity: 0.04, interactive: false }));
    list.slice(0, 40).forEach((v) => {
      const icon = VENUE_ICON[v.kind] || '📍';
      const choose = () => chooseVenue(v);
      L.marker([v.lat, v.lon], { icon: L.divIcon({ className: '', html: `<div class="venue-icon">${icon}</div>`, iconSize: [26, 26], iconAnchor: [13, 13] }) })
        .bindTooltip(`${escapeHtml(v.name)} · ${fmtKm(v.d)}`).on('click', choose).addTo(state.venueLayer);
      const li = document.createElement('li'); li.className = 'venue';
      li.innerHTML = `<span>${icon}</span><span class="grow">${escapeHtml(v.name)}<small>${v.kind.replace('_', ' ')} · ${fmtKm(v.d)} from the fair point</small></span><button class="btn small">Meet here</button>`;
      li.querySelector('button').onclick = choose;
      ul.appendChild(li);
    });
  }
  function chooseVenue(v) {
    state.venue = { name: v.name, node: state.g.nearestNode(v.lat, v.lon) };
    $('backToFair').hidden = false;
    recalc({ full: true });
    setStatus(`Meeting at ${v.name}. Longest trip ${fmtMin(state.shown.longest)}.`, 'ok');
  }
  $('backToFair').onclick = () => { state.venue = null; $('backToFair').hidden = true; recalc({ full: true }); renderVenues(); };
  $('radius').oninput = renderVenues;

  /* ---------------- group ride (simulation) + real GPS navigation ---------------- */
  function makeRider(route, startT = 0) {
    const costs = route.segs.map((s) => state.cost[s]);
    return { route, costs, idx: 0, t: startT, done: route.segs.length === 0, remain: route.seconds, remainM: route.metres };
  }
  function startRide() {
    if (!state.routes.length) return;
    stopNav();
    state.ride = { riders: state.routes.map((r) => (r ? makeRider(r) : null)), last: performance.now(), markers: [] };
    state.friends.forEach((f, i) => {
      const m = L.marker([f.lat, f.lon], { icon: L.divIcon({ className: '', html: `<div class="car" style="color:${f.color.hex}">🚘</div>`, iconSize: [24, 24], iconAnchor: [12, 12] }), zIndexOffset: 900 }).addTo(map);
      state.ride.markers[i] = m;
    });
    $('simulate').textContent = '⏹ Stop ride';
    setStatus('🚘 Group ride: 1 second = 1 minute. Add a roadblock ahead of someone to watch them reroute.', 'ok');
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
      if (allDone) { setStatus('Everyone has arrived. Enjoy the meetup! 🎉', 'ok'); stopRide(false); return; }
      state.ride.frame = requestAnimationFrame(tick);
    };
    state.ride.frame = requestAnimationFrame(tick);
  }
  function advanceRider(r, dt) {
    while (dt > 0 && !r.done) {
      const c = r.costs[r.idx];
      if (r.t + dt < c) { r.t += dt; dt = 0; } else { dt -= c - r.t; r.idx++; r.t = 0; if (r.idx >= r.costs.length) r.done = true; }
    }
    let remain = 0, remainM = 0;
    if (!r.done) {
      const c = r.costs[r.idx], frac = c ? r.t / c : 0;
      remain = c - r.t; remainM = state.g.segLen[r.route.segs[r.idx]] * (1 - frac);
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
  /** Called when incidents/traffic change mid-ride: each rider keeps their current road and reroutes from its end. */
  function rerouteRiders() {
    const g = state.g, target = state.target; let changed = 0;
    state.ride.riders.forEach((r, i) => {
      if (!r || r.done) return;
      const from = r.route.nodes[r.idx + 1];
      const res = A.toTarget(g, [from], target, state.cost), p = A.path(g, res.states[0], target);
      if (!p) return;
      const curSeg = r.route.segs[r.idx], curCost = r.costs[r.idx];
      const nodes = [r.route.nodes[r.idx], ...p.nodes], segs = [curSeg, ...p.segs];
      const oldRemain = r.remain;
      r.route = { nodes, segs, metres: g.segLen[curSeg] + p.metres, seconds: curCost + p.seconds };
      r.costs = [curCost, ...p.segs.map((s) => state.cost[s])]; r.idx = 0;
      advanceRider(r, 0);
      if (Math.abs(r.remain - oldRemain) > 5) changed++;
      state.routes[i] = { ...r.route, seconds: r.remain, metres: r.remainM };
      const f = state.friends[i], pts = r.route.nodes.map((n) => [g.lat[n], g.lon[n]]);
      if (f.routeLine) f.routeLine.setLatLngs(pts);
      if (f.casingLine) f.casingLine.setLatLngs(pts);
    });
    if (changed) toast(`🔀 ${changed} friend${changed > 1 ? 's' : ''} rerouted around the incident.`);
  }
  function stopRide(resetStatus = true) {
    if (!state.ride) return;
    cancelAnimationFrame(state.ride.frame);
    state.ride.markers.forEach((m) => m && map.removeLayer(m));
    state.ride = null; $('simulate').textContent = '🚘 Simulate group ride';
    if (resetStatus && state.shown) setStatus('Ride stopped.');
  }
  $('simulate').onclick = () => (state.ride ? stopRide() : startRide());

  function renderMeSelect() {
    const sel = $('me'), prev = sel.value; sel.innerHTML = '';
    state.friends.forEach((f, i) => { const o = document.createElement('option'); o.value = i; o.textContent = f.name; sel.appendChild(o); });
    if (prev && +prev < state.friends.length) sel.value = prev;
  }
  function renderDirections(activeStep = -1) {
    const ol = $('directions'); ol.innerHTML = '';
    const i = +($('me').value || 0), r = state.routes[i];
    if (!r) return;
    $('meWrap').hidden = false;
    const steps = A.directions(state.g, r);
    steps.forEach((s, k) => {
      const li = document.createElement('li'); if (k === activeStep) li.className = 'current';
      li.innerHTML = `${s.turn} on <b>${escapeHtml(s.name)}</b> <small>${fmtKm(s.metres)}</small>`;
      ol.appendChild(li);
    });
    const li = document.createElement('li'); li.innerHTML = `Arrive at ${state.venue ? '<b>' + escapeHtml(state.venue.name) + '</b>' : 'the meetup point ⭐'}`;
    ol.appendChild(li);
  }
  $('me').onchange = () => renderDirections();
  function startNav() {
    if (!navigator.geolocation) { toast('GPS is not available in this browser.'); return; }
    stopRide();
    $('meWrap').hidden = false;
    const i = +($('me').value || 0), f = state.friends[i];
    $('navigate').textContent = '⏹ Stop navigation';
    setStatus(`🧭 Navigating ${f.name}. Your pin follows your GPS and reroutes if you take a detour.`, 'ok');
    state.nav = { watch: navigator.geolocation.watchPosition((p) => onGps(p.coords.latitude, p.coords.longitude),
      () => { toast('GPS permission denied.'); stopNav(); }, { enableHighAccuracy: true, maximumAge: 3000 }) };
  }
  function onGps(lat, lon) {
    const i = +($('me').value || 0), f = state.friends[i], g = state.g;
    if (!f || !inArea(lat, lon)) { toast('You are outside the mapped Islamabad area.'); return; }
    moveFriend(f, lat, lon);
    let r = state.routes[i];
    let best = -1, bd = Infinity;
    if (r) r.nodes.forEach((n, k) => { const d = GraphLib.haversine(lat, lon, g.lat[n], g.lon[n]); if (d < bd) { bd = d; best = k; } });
    if (!r || bd > 80) { // off route: reroute from where you are
      const res = A.toTarget(g, [f.node], state.target, state.cost);
      r = state.routes[i] = A.path(g, res.states[0], state.target); best = 0;
      drawRoutes(); if (bd !== Infinity) toast('🔀 Rerouting…');
    }
    if (!r) return;
    let remainM = 0, remainS = 0;
    for (let k = best; k < r.segs.length; k++) { remainM += g.segLen[r.segs[k]]; remainS += state.cost[r.segs[k]]; }
    setStatus(`🧭 ${f.name}: ${fmtKm(remainM)} left · ETA ${fmtMin(remainS)}`, 'ok');
    const steps = A.directions(g, r); let active = 0;
    steps.forEach((s, k) => { if (r.nodes.indexOf(s.node) <= best) active = k; });
    renderDirections(active);
  }
  function stopNav() {
    if (!state.nav) return;
    navigator.geolocation.clearWatch(state.nav.watch); state.nav = null;
    $('navigate').textContent = '🧭 Navigate me';
  }
  $('navigate').onclick = () => { if (state.nav) stopNav(); else { $('meWrap').hidden = false; startNav(); } };

  /* ---------------- mode / buttons ---------------- */
  document.querySelectorAll('.seg').forEach((b) => b.addEventListener('click', () => {
    state.mode = b.dataset.mode;
    document.querySelectorAll('.seg').forEach((x) => x.classList.toggle('active', x === b));
  }));
  $('run').onclick = () => run(state.mode);
  $('race').onclick = () => {
    toast('🐢 First the slow way… then ⚡ the smart way, at the same speed.');
    run('sequential', () => setTimeout(() => run('simultaneous'), 1200));
  };
  $('addFriend').onclick = () => {
    const c = map.getCenter();
    const f = addFriend(c.lat, c.lng);
    if (f) toast(`${f.name} added at the map centre. Drag the pin to their location.`);
  };
  $('panelToggle').onclick = () => { $('panel').classList.toggle('collapsed'); setTimeout(() => map.invalidateSize(), 300); };

  map.on('click', (e) => {
    if (!state.g) return;
    if (state.tool) { onHazardClick(e.latlng.lat, e.latlng.lng); return; }
    if (state.friends.length < MAX_FRIENDS) addFriend(e.latlng.lat, e.latlng.lng);
    else toast('5 friends max. Drag a pin, or remove one first.');
  });

  /* ---------------- share link ---------------- */
  function updateHash() {
    const f = state.friends.map((x) => `${x.lat.toFixed(5)},${x.lon.toFixed(5)},${encodeURIComponent(x.name)}`).join(';');
    history.replaceState(null, '', f ? '#f=' + f : location.pathname);
  }
  $('share').onclick = async () => {
    updateHash();
    try { await navigator.clipboard.writeText(location.href); toast('Link copied. Friends will see the same pins.'); }
    catch (e) { toast('Copy this link from the address bar.'); }
  };
  function loadHash() {
    const m = location.hash.match(/f=([^&]+)/); if (!m) return false;
    m[1].split(';').forEach((p) => { const [la, lo, n] = p.split(','); if (la && lo) addFriend(+la, +lo, n ? decodeURIComponent(n) : undefined); });
    return state.friends.length >= 2;
  }

  /* ---------------- offline (service worker) ---------------- */
  function setupOffline() {
    const pill = $('offline');
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') { pill.textContent = 'offline: n/a'; return; }
    navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => {
      pill.textContent = 'offline ready ✓'; pill.classList.add('ready');
    }).catch(() => { pill.textContent = 'offline: unavailable'; });
    window.addEventListener('offline', () => toast('You are offline. Pathfinding still works on the cached road map.'));
  }

  /* ---------------- boot ---------------- */
  async function boot(force = false) {
    const overlay = $('loading');
    overlay.classList.remove('hidden');
    try {
      const { graph, from } = await GraphLib.loadGraph((msg) => { $('loadingText').textContent = msg; }, { forceDownload: force });
      state.g = graph;
      const [s, w, n, e] = graph.bbox;
      map.setMaxBounds([[s - 0.05, w - 0.08], [n + 0.05, e + 0.08]]);
      flood.reset();
      const src = { file: 'data file', cache: 'offline cache', overpass: 'live OpenStreetMap download' }[from];
      setStatus(`Road network ready: ${fmtInt(graph.mainSize)} intersections · ${fmtInt(graph.S)} road segments (${src}).`, 'ok');
      overlay.classList.add('hidden');
      if (loadHash()) recalc({ full: true });
      else toast('Click the map to drop your friends, then press ▶ Run.', 5000);
    } catch (err) {
      console.error(err);
      $('loadingText').innerHTML = `Could not load the road network.<br><small>${escapeHtml(err.message || err)}</small><br><br>
        Run <code>python scripts/extract_graph.py</code> to create <code>data/islamabad_graph.json</code>,<br>or check your internet connection.<br><br>
        <button class="btn primary" id="retry">Retry download</button>`;
      $('retry').onclick = () => boot(true);
    }
  }
  setupOffline();
  boot();
  window.jadwal = { state, map, recalc, run }; // handy for debugging in the console
})();
