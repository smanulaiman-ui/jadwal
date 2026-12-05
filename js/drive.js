/* Jadwal - driving view for a party ride (Waze-like, but flat: no tilt).
 * A MapLibre map laid over the Leaflet one while navigating: it can turn so your direction points up, the arrow
 * faces the way you move, the road you have driven is faded and friends show their arrival times.
 * If WebGL or the map style is unavailable this stays out of the way and the Leaflet navigation carries on. */
(function (root) {
  'use strict';
  const ZOOM = 16.3;                      // MapLibre zoom (one less than the same Leaflet zoom)
  const STALE_MS = 6000;                  // no GPS fix for this long: show 0 km/h

  const rad = (d) => (d * Math.PI) / 180;
  /** Compass direction from a to b ([lat, lon]), 0 = north. */
  function bearing(a, b) {
    const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
    const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  }
  const metres = (a, b) => Math.hypot((b[0] - a[0]) * 111320, (b[1] - a[1]) * 111320 * Math.cos(rad(a[0])));
  /**
   * Speed (m/s) from a new GPS reading. Uses the phone's own value when it gives one; otherwise the distance
   * from the last place we measured from. Repeated readings of the same place must not read as "stopped" at once.
   * prev: the result of the last call (or null).
   */
  function track(prev, lat, lon, reported, now) {
    if (Number.isFinite(reported)) return { speed: Math.max(0, reported), lat, lon, at: now };
    if (!prev) return { speed: 0, lat, lon, at: now };
    const gap = (now - prev.at) / 1000, moved = metres([prev.lat, prev.lon], [lat, lon]);
    if (moved < 3 || gap < 0.5) return gap > 5 ? { speed: 0, lat, lon, at: now } : prev;
    return { speed: gap < 15 ? moved / gap : 0, lat, lon, at: now };
  }
  const line = (pts) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: pts.map((p) => [p[1], p[0]]) } });

  const tinted = (list) => ({ type: 'FeatureCollection', features: list.map((c) => ({ type: 'Feature', properties: { color: c.color },
    geometry: { type: 'MultiLineString', coordinates: c.lines.map((l) => l.map((p) => [p[1], p[0]])) } })) });

  /**
   * host: the element to draw in. read(): the current picture, or null when the view should be hidden:
   *   { me: {lat, lon, heading, speed (m/s), at}, color, route: [[lat,lon]], spot: {lat, lon},
   *     friends: [{id, lat, lon, color, initial, label}],
   *     conditions: [{id, color, lines: [[[lat,lon],[lat,lon]]], lat, lon, html, open()}] }   active road conditions
   */
  function create({ host, loadStyle, read, onTap, onChange, padding }) {
    let map = null, ready = false, failed = false, timer = 0, token = 0;
    let following = true, flat = localStorage.getItem('jadwal-flat') === '1';
    let arrow = null, flag = null, trail = [], heading = null, anchor = null, lastCamera = '', lastRoute = '';
    const pins = new Map(), badges = new Map();
    let lastConditions = null;
    const state = () => ({ shown: !!map && ready && !host.hidden, following, flat, heading });
    const tell = () => onChange(state());

    function marker(html, className, options = {}) {
      const el = document.createElement('div'); el.className = className; el.innerHTML = html;
      return new root.maplibregl.Marker({ element: el, ...options });
    }

    async function build(mine) {
      const style = await loadStyle();
      if (mine !== token) return;
      host.hidden = false;
      map = new root.maplibregl.Map({ container: host, style, center: [73.05, 33.69], zoom: ZOOM, pitch: 0, maxPitch: 0,
        attributionControl: false });
      const m = map;
      // map credit as a small (i) button under the turn banner, folded until tapped
      m.addControl(new root.maplibregl.AttributionControl({ compact: true }), 'top-right');
      const fold = () => { const c = host.querySelector('.maplibregl-ctrl-attrib'); if (c) { c.classList.remove('maplibregl-compact-show'); c.removeAttribute('open'); } };
      m.once('idle', fold);
      // any touch gesture by the person stops the camera following until they recenter
      for (const type of ['dragstart', 'zoomstart', 'rotatestart']) m.on(type, (e) => { if (e.originalEvent && following) { following = false; tell(); } });
      m.on('click', (e) => onTap(e.lngLat.lat, e.lngLat.lng));
      m.on('load', () => {
        if (map !== m) return;
        for (const id of ['trail', 'route']) m.addSource(id, { type: 'geojson', data: line([]) });
        m.addSource('conditions', { type: 'geojson', data: tinted([]) });
        const round = { 'line-cap': 'round', 'line-join': 'round' };
        m.addLayer({ id: 'conditions', type: 'line', source: 'conditions', layout: round, paint: { 'line-color': ['get', 'color'], 'line-width': 9, 'line-opacity': 0.5 } });
        m.addLayer({ id: 'trail', type: 'line', source: 'trail', layout: round, paint: { 'line-color': '#8e8e93', 'line-width': 6, 'line-opacity': 0.55 } });
        m.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#000', 'line-width': 13, 'line-opacity': 0.55 } });
        m.addLayer({ id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#0a84ff', 'line-width': 8 } });
        ready = true; lastCamera = ''; lastRoute = ''; lastConditions = null; fold(); draw();
      });
    }

    /** Tinted roads and badges for whatever is slow right now (the list changes with the clock). */
    function drawConditions(list) {
      const key = list.map((c) => c.id).join('|');
      if (key === lastConditions) return;
      lastConditions = key;
      map.getSource('conditions').setData(tinted(list));
      for (const b of badges.values()) b.remove();
      badges.clear();
      for (const c of list) {
        const pin = marker(c.html, 'drive-cond').setLngLat([c.lon, c.lat]).addTo(map);
        pin.getElement().onclick = (e) => { e.stopPropagation(); c.open(); };      // not a "move me here" tap
        badges.set(c.id, pin);
      }
    }

    function draw() {
      const p = read();
      if (!p) { if (!host.hidden) { host.hidden = true; tell(); } return; }
      if (!map || !ready) return;
      if (host.hidden) { host.hidden = false; map.resize(); lastCamera = ''; tell(); }
      const here = [p.me.lat, p.me.lon], now = Date.now();

      // which way am I heading: the GPS says so when moving, else the last real movement, else along the route
      if (Number.isFinite(p.me.heading) && p.me.speed > 1) { heading = p.me.heading; anchor = here; }
      else if (anchor && metres(anchor, here) > 8) { heading = bearing(anchor, here); anchor = here; }
      if (!anchor) anchor = here;
      if (heading === null) {
        const ahead = p.route.find((q) => metres(here, q) > 15);
        if (ahead) heading = bearing(here, ahead);
      }
      const facing = heading || 0;

      if (!trail.length || metres(trail[trail.length - 1], here) > 5) { trail.push(here); if (trail.length > 600) trail.shift(); }
      // draw the route from where I am now (it is only recalculated every few dozen metres)
      let from = 0, best = Infinity;
      p.route.forEach((q, i) => { const d = metres(here, q); if (d < best) { best = d; from = i; } });
      const route = [here, ...p.route.slice(best < 120 ? from + 1 : 0)];
      const key = `${here}|${route.length}|${route[route.length >> 1]}|${route[route.length - 1]}`;
      if (key !== lastRoute) {
        lastRoute = key;
        map.getSource('route').setData(line(route));
        map.getSource('trail').setData(line(trail));
        map.setPaintProperty('route', 'line-color', p.color);
      }

      drawConditions(p.conditions || []);

      if (!arrow) arrow = marker('<svg viewBox="0 0 24 24"><path d="M12 2.5 20 21l-8-4.2L4 21z"/></svg>', 'drive-arrow', { rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([here[1], here[0]]).addTo(map);
      arrow.setLngLat([here[1], here[0]]).setRotation(facing);
      arrow.getElement().style.background = p.color;
      if (!flag) flag = marker('<div class="meet"><div class="core"></div></div>', 'drive-spot').setLngLat([p.spot.lon, p.spot.lat]).addTo(map);
      flag.setLngLat([p.spot.lon, p.spot.lat]);
      const seen = new Set();
      for (const f of p.friends) {
        seen.add(f.id);
        let pin = pins.get(f.id);
        if (!pin) { pin = marker('<i></i><span></span>', 'drive-friend').setLngLat([f.lon, f.lat]).addTo(map); pins.set(f.id, pin); }
        pin.setLngLat([f.lon, f.lat]);
        const [dot, label] = pin.getElement().querySelectorAll('i, span');
        dot.textContent = f.initial; dot.style.background = f.color; label.textContent = f.label;
      }
      for (const [id, pin] of pins) if (!seen.has(id)) { pin.remove(); pins.delete(id); }

      const camera = `${following}|${flat}|${p.me.lat.toFixed(6)},${p.me.lon.toFixed(6)}|${Math.round(facing / 3)}`;
      if (following && camera !== lastCamera) {
        map.easeTo({ center: [here[1], here[0]], zoom: ZOOM, bearing: flat ? 0 : facing, padding: padding(), duration: lastCamera ? 700 : 0 });
        tell();
      }
      lastCamera = camera;
      api.speed = now - p.me.at < STALE_MS && p.me.speed > 0.5 ? Math.round(p.me.speed * 3.6) : 0;
    }

    const api = {
      speed: 0,
      state,
      supported: () => !failed && !!root.maplibregl,
      start() {
        if (map || timer || !api.supported()) return;
        const mine = ++token;
        following = true; trail = []; heading = null; anchor = null;
        build(mine).catch((e) => { console.warn('Driving view unavailable, keeping the flat map:', e); failed = true; api.stop(); });
        timer = setInterval(() => { draw(); tell(); }, 500);
      },
      stop() {
        token++; clearInterval(timer); timer = 0; ready = false;
        if (arrow) arrow.remove(); if (flag) flag.remove();
        for (const pin of pins.values()) pin.remove();
        pins.clear(); arrow = flag = null;
        for (const b of badges.values()) b.remove();
        badges.clear(); lastConditions = null;
        if (map) map.remove();
        map = null; host.hidden = true; host.innerHTML = '';
        tell();
      },
      recenter() { following = true; lastCamera = ''; draw(); tell(); },
      toggleFlat() { flat = !flat; localStorage.setItem('jadwal-flat', flat ? '1' : '0'); following = true; lastCamera = ''; draw(); tell(); },
      /** For checks: what the camera is doing. */
      camera: () => (map ? { bearing: (map.getBearing() + 360) % 360, zoom: map.getZoom(), center: map.getCenter() } : null),
      project: (lat, lon) => (map ? map.project([lon, lat]) : null),
    };
    return api;
  }

  root.JadwalDrive = { create, bearing, track };
  if (typeof module !== 'undefined') module.exports = root.JadwalDrive;
})(typeof window !== 'undefined' ? window : globalThis);
