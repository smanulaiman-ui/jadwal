/* Jadwal - automatic road conditions (no user input needed).
 *
 * Instead of asking people to mark every jam, the app ships a list of well-known, recurring trouble
 * spots in Islamabad / Rawalpindi with the days and hours they usually bite. At search time the ones
 * that are active "now" slow down the major roads inside their radius. Rush hour (by road class) is
 * still applied separately in buildCosts.
 *
 * These are TYPICAL patterns, not live traffic: there is no free, keyless live-traffic feed.
 * Coordinates are approximate centres; the radius covers the junction and its approaches.
 */
(function (root) {
  'use strict';

  const WEEKDAYS = [1, 2, 3, 4, 5];       // Mon-Fri (Date.getDay)
  const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
  const PEAKS = [[8, 10], [16, 19.5]];     // hours, local time

  // type: congestion (x factor) | security (x factor + pickets). radius in metres.
  const HOTSPOTS = [
    { id: 'faizabad', name: 'Faizabad Interchange', lat: 33.6627, lon: 73.0838, radius: 650,
      type: 'congestion', factor: 2.2, days: WEEKDAYS, hours: PEAKS, why: 'Murree Rd / Expressway / IJP Rd merge' },
    { id: 'zero-point', name: 'Zero Point', lat: 33.6939, lon: 73.0486, radius: 550,
      type: 'congestion', factor: 1.8, days: WEEKDAYS, hours: PEAKS, why: 'Kashmir Hwy & Expressway junction' },
    { id: 'peshawar-mor', name: 'Peshawar Mor', lat: 33.6880, lon: 73.0232, radius: 550,
      type: 'congestion', factor: 1.8, days: WEEKDAYS, hours: PEAKS, why: 'Kashmir Hwy / IJP Rd interchange' },
    { id: 'khanna-pul', name: 'Khanna Pul (Expressway)', lat: 33.6386, lon: 73.1146, radius: 700,
      type: 'congestion', factor: 2.0, days: WEEKDAYS, hours: PEAKS, why: 'Expressway bottleneck' },
    { id: 'koral', name: 'Koral Chowk', lat: 33.6070, lon: 73.1480, radius: 650,
      type: 'congestion', factor: 2.0, days: WEEKDAYS, hours: PEAKS, why: 'Expressway towards DHA / Bahria' },
    { id: 'committee-chowk', name: 'Committee Chowk, Murree Rd', lat: 33.6136, lon: 73.0656, radius: 800,
      type: 'congestion', factor: 1.8, days: ALL_DAYS, hours: [[10, 21]], why: 'Busy market stretch of Murree Rd' },
    { id: 'blue-area', name: 'Blue Area, Jinnah Avenue', lat: 33.7150, lon: 73.0700, radius: 900,
      type: 'congestion', factor: 1.5, days: WEEKDAYS, hours: [[9, 18]], why: 'Office district' },
    { id: 'faisal-mosque', name: 'Faisal Mosque (Friday prayers)', lat: 33.7296, lon: 73.0373, radius: 700,
      type: 'congestion', factor: 2.0, days: [5], hours: [[12.5, 14.5]], why: 'Jumu\'ah traffic' },
    { id: 'red-zone', name: 'Red Zone / D-Chowk', lat: 33.7290, lon: 73.0935, radius: 1000,
      type: 'security', factor: 1.4, days: ALL_DAYS, hours: [[0, 24]], why: 'Security pickets around government buildings' },
    { id: 'serena', name: 'Serena Chowk', lat: 33.7190, lon: 73.1005, radius: 450,
      type: 'security', factor: 1.3, days: ALL_DAYS, hours: [[0, 24]], why: 'Police checkpoint' },
  ];
  const MAJOR = [1, 1, 1, 1, 1, 0, 0, 1];  // only main roads + links get slowed

  function activeAt(h, date) {
    const hour = date.getHours() + date.getMinutes() / 60;
    return h.days.includes(date.getDay()) && h.hours.some(([a, b]) => hour >= a && hour < b);
  }

  /** Hotspots active at `date`, each with the road segments it affects (cached per graph). */
  const segCache = new WeakMap();
  function hotspotSegments(g, h) {
    let m = segCache.get(g); if (!m) { m = new Map(); segCache.set(g, m); }
    if (m.has(h.id)) return m.get(h.id);
    const out = [], R = 6371000, toR = Math.PI / 180, cosLat = Math.cos(h.lat * toR);
    for (let s = 0; s < g.S; s++) {
      if (!MAJOR[g.segCls[s]]) continue;
      const u = g.segU[s], v = g.segV[s];
      const lat = (g.lat[u] + g.lat[v]) / 2, lon = (g.lon[u] + g.lon[v]) / 2;
      const dx = (lon - h.lon) * toR * cosLat * R, dy = (lat - h.lat) * toR * R;
      if (dx * dx + dy * dy <= h.radius * h.radius) out.push(s);
    }
    m.set(h.id, out); return out;
  }

  /**
   * mode: 'auto' (time-based) | 'off' | 'all' (every hotspot on, for demos).
   * Returns { hazards: Map(seg -> {type, factor}), active: [hotspot...] }.
   */
  function current(g, { mode = 'auto', date = new Date(), disabled = new Set() } = {}) {
    const hazards = new Map(), active = [];
    if (mode === 'off' || !g) return { hazards, active };
    for (const h of HOTSPOTS) {
      if (disabled.has(h.id)) continue;
      if (mode !== 'all' && !activeAt(h, date)) continue;
      const segs = hotspotSegments(g, h);
      if (!segs.length) continue;
      active.push({ ...h, segs });
      for (const s of segs) if (!hazards.has(s)) hazards.set(s, { type: h.type, factor: h.factor });
    }
    return { hazards, active };
  }

  root.JadwalConditions = { HOTSPOTS, current, activeAt };
})(typeof window !== 'undefined' ? window : globalThis);
