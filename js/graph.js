/* Jadwal - road graph: loading, compact storage (CSR), connectivity, spatial lookup.
 *
 * Graph JSON format (written by scripts/extract_graph.py or built in-browser from Overpass):
 *   nodes: [lat*1e6, lon*1e6, ...]
 *   segs:  [u, v, length_decimetres, class, speed_kph, oneway(1 = only u->v), nameIndex, ...]
 */
(function (root) {
  'use strict';

  const SEG_STRIDE = 7;
  const CLASS_NAMES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary',
    'unclassified', 'residential', 'link'];
  const DEFAULT_SPEED = [100, 80, 60, 50, 40, 30, 25, 40];
  const CLASS_CODES = {
    motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, unclassified: 5, residential: 6,
    motorway_link: 7, trunk_link: 7, primary_link: 7, secondary_link: 7, tertiary_link: 7,
  };
  const DEFAULT_BBOX = [33.47, 72.93, 33.76, 73.22]; // S, W, N, E
  const CELL = 0.004; // ~400 m spatial grid cell

  function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371000, toR = Math.PI / 180;
    const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  class RoadGraph {
    constructor(data) {
      const nodes = data.nodes, segs = data.segs;
      const N = this.N = nodes.length / 2;
      const S = this.S = segs.length / SEG_STRIDE;
      this.bbox = data.bbox || DEFAULT_BBOX;
      this.names = data.names || [''];
      this.pois = data.pois || [];
      this.places = data.places || [];
      this.source = data.source || 'OpenStreetMap';

      this.lat = new Float64Array(N);
      this.lon = new Float64Array(N);
      for (let i = 0; i < N; i++) { this.lat[i] = nodes[2 * i] / 1e6; this.lon[i] = nodes[2 * i + 1] / 1e6; }

      this.segU = new Int32Array(S); this.segV = new Int32Array(S);
      this.segLen = new Float32Array(S); this.segCls = new Uint8Array(S);
      this.segSpeed = new Uint8Array(S); this.segOneway = new Uint8Array(S);
      this.segName = new Int32Array(S);
      const deg = new Int32Array(N + 1);
      for (let s = 0; s < S; s++) {
        const o = s * SEG_STRIDE;
        const u = segs[o], v = segs[o + 1];
        this.segU[s] = u; this.segV[s] = v;
        this.segLen[s] = segs[o + 2] / 10;
        this.segCls[s] = segs[o + 3];
        this.segSpeed[s] = segs[o + 4] || DEFAULT_SPEED[segs[o + 3]] || 30;
        this.segOneway[s] = segs[o + 5];
        this.segName[s] = segs[o + 6] || 0;
        deg[u]++; if (!segs[o + 5]) deg[v]++;
      }
      // CSR adjacency of directed edges
      const start = this.outStart = new Int32Array(N + 1);
      for (let i = 0; i < N; i++) start[i + 1] = start[i] + deg[i];
      const E = this.E = start[N];
      this.outTo = new Int32Array(E); this.outSeg = new Int32Array(E);
      const fill = start.slice(0, N);
      for (let s = 0; s < S; s++) {
        const u = this.segU[s], v = this.segV[s];
        let k = fill[u]++; this.outTo[k] = v; this.outSeg[k] = s;
        if (!this.segOneway[s]) { k = fill[v]++; this.outTo[k] = u; this.outSeg[k] = s; }
      }
      // undirected incidence (for tapping a road)
      const ideg = new Int32Array(N + 1);
      for (let s = 0; s < S; s++) { ideg[this.segU[s]]++; ideg[this.segV[s]]++; }
      const istart = this.incStart = new Int32Array(N + 1);
      for (let i = 0; i < N; i++) istart[i + 1] = istart[i] + ideg[i];
      this.incSeg = new Int32Array(istart[N]);
      const ifill = istart.slice(0, N);
      for (let s = 0; s < S; s++) { this.incSeg[ifill[this.segU[s]]++] = s; this.incSeg[ifill[this.segV[s]]++] = s; }

      this._computeMainComponent();
      this._buildGrid();
    }

    /* Iterative Kosaraju: mark the largest strongly-connected component so that pins are only
     * snapped to intersections from which every other pin is reachable (one-way roads!). */
    _computeMainComponent() {
      const N = this.N, start = this.outStart, to = this.outTo;
      // reverse adjacency
      const rdeg = new Int32Array(N + 1);
      for (let k = 0; k < to.length; k++) rdeg[to[k]]++;
      const rstart = new Int32Array(N + 1);
      for (let i = 0; i < N; i++) rstart[i + 1] = rstart[i] + rdeg[i];
      const rto = new Int32Array(to.length), rfill = rstart.slice(0, N);
      for (let u = 0; u < N; u++) for (let k = start[u]; k < start[u + 1]; k++) rto[rfill[to[k]]++] = u;

      const visited = new Uint8Array(N), order = new Int32Array(N);
      let oc = 0;
      const stackN = new Int32Array(N), stackK = new Int32Array(N);
      for (let s = 0; s < N; s++) {
        if (visited[s]) continue;
        let sp = 0; stackN[0] = s; stackK[0] = start[s]; visited[s] = 1;
        while (sp >= 0) {
          const u = stackN[sp];
          if (stackK[sp] < start[u + 1]) {
            const v = to[stackK[sp]++];
            if (!visited[v]) { visited[v] = 1; sp++; stackN[sp] = v; stackK[sp] = start[v]; }
          } else { order[oc++] = u; sp--; }
        }
      }
      const comp = new Int32Array(N).fill(-1);
      const sizes = [];
      for (let i = N - 1; i >= 0; i--) {
        const s = order[i];
        if (comp[s] !== -1) continue;
        const c = sizes.length; let size = 0, sp = 0;
        stackN[0] = s; comp[s] = c;
        while (sp >= 0) {
          const u = stackN[sp--]; size++;
          for (let k = rstart[u]; k < rstart[u + 1]; k++) {
            const v = rto[k];
            if (comp[v] === -1) { comp[v] = c; stackN[++sp] = v; }
          }
        }
        sizes.push(size);
      }
      let best = 0;
      for (let c = 1; c < sizes.length; c++) if (sizes[c] > sizes[best]) best = c;
      this.inMain = new Uint8Array(N);
      let count = 0;
      for (let i = 0; i < N; i++) if (comp[i] === best) { this.inMain[i] = 1; count++; }
      this.mainSize = count;
    }

    _key(la, lo) { return Math.floor(la / CELL) * 100000 + Math.floor(lo / CELL); }

    _buildGrid() {
      this.grid = new Map();
      for (let i = 0; i < this.N; i++) {
        const k = this._key(this.lat[i], this.lon[i]);
        let cell = this.grid.get(k);
        if (!cell) { cell = []; this.grid.set(k, cell); }
        cell.push(i);
      }
    }

    _nearby(lat, lon, fn, maxRing = 6) {
      const cy = Math.floor(lat / CELL), cx = Math.floor(lon / CELL);
      for (let r = 0; r <= maxRing; r++) {
        let found = false;
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dy), Math.abs(dx)) !== r) continue;
          const cell = this.grid.get((cy + dy) * 100000 + (cx + dx));
          if (cell) for (const i of cell) if (fn(i)) found = true;
        }
        if (found && r >= 1) return;
      }
    }

    /** Nearest intersection that belongs to the main (strongly connected) road network. */
    nearestNode(lat, lon) {
      let best = -1, bd = Infinity;
      const cosLat = Math.cos(lat * Math.PI / 180);
      this._nearby(lat, lon, (i) => {
        if (!this.inMain[i]) return false;
        const dy = this.lat[i] - lat, dx = (this.lon[i] - lon) * cosLat;
        const d = dy * dy + dx * dx;
        if (d < bd) { bd = d; best = i; }
        return true;
      }, 25);
      return best;
    }

    /** Nearest road segment to a tapped point (returns {seg, dist} in metres). */
    nearestSeg(lat, lon) {
      const cosLat = Math.cos(lat * Math.PI / 180);
      let best = -1, bd = Infinity;
      const seen = new Set();
      this._nearby(lat, lon, (i) => {
        for (let k = this.incStart[i]; k < this.incStart[i + 1]; k++) {
          const s = this.incSeg[k];
          if (seen.has(s)) continue;
          seen.add(s);
          const ax = (this.lon[this.segU[s]] - lon) * cosLat, ay = this.lat[this.segU[s]] - lat;
          const bx = (this.lon[this.segV[s]] - lon) * cosLat, by = this.lat[this.segV[s]] - lat;
          const ex = bx - ax, ey = by - ay, L = ex * ex + ey * ey;
          let t = L ? -(ax * ex + ay * ey) / L : 0; t = Math.max(0, Math.min(1, t));
          const px = ax + t * ex, py = ay + t * ey, d = px * px + py * py;
          if (d < bd) { bd = d; best = s; }
        }
        return true;
      }, 3);
      return { seg: best, dist: Math.sqrt(bd) * 111320 };
    }

    /** Whole street (all connected segments sharing the tapped segment's name), capped. */
    streetSegments(seg, maxMetres = 600) {
      const name = this.segName[seg];
      const out = [seg];
      if (!name) return out;
      const seen = new Set(out); let total = this.segLen[seg];
      const queue = [this.segU[seg], this.segV[seg]];
      while (queue.length && total < maxMetres) {
        const n = queue.shift();
        for (let k = this.incStart[n]; k < this.incStart[n + 1]; k++) {
          const s = this.incSeg[k];
          if (seen.has(s) || this.segName[s] !== name) continue;
          seen.add(s); out.push(s); total += this.segLen[s];
          queue.push(this.segU[s] === n ? this.segV[s] : this.segU[s]);
        }
      }
      return out;
    }
  }

  /* ---------- In-browser fallback: build the graph straight from OpenStreetMap (Overpass) ---------- */

  const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter'];

  async function overpass(query, onProgress) {
    let lastErr;
    for (const url of OVERPASS) {
      try {
        const res = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(query),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
        if (!res.ok) throw new Error('Overpass HTTP ' + res.status);
        if (!res.body || !res.body.getReader) return await res.json();
        const reader = res.body.getReader(); const chunks = []; let got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value); got += value.length;
          onProgress && onProgress(got);
        }
        const buf = new Uint8Array(got); let o = 0;
        for (const c of chunks) { buf.set(c, o); o += c.length; }
        return JSON.parse(new TextDecoder().decode(buf));
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  }

  async function buildFromOverpass(bbox, onStatus) {
    const [s, w, n, e] = bbox;
    const b = `${s},${w},${n},${e}`;
    const hw = '^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$';
    onStatus && onStatus('Downloading Islamabad roads from OpenStreetMap…');
    const roads = await overpass(
      `[out:json][timeout:180];way["highway"~"${hw}"](${b})->.r;.r out body qt;node(w.r);out skel qt;`,
      (bytes) => onStatus && onStatus(`Downloading roads… ${(bytes / 1e6).toFixed(1)} MB`));

    onStatus && onStatus('Building road graph…');
    const coords = new Map();
    for (const el of roads.elements) if (el.type === 'node') coords.set(el.id, el);
    const idx = new Map(), nodes = [], names = [''], nameIdx = new Map([['', 0]]), segs = [];
    const seen = new Map();
    const nodeIndex = (id) => {
      let i = idx.get(id);
      if (i === undefined) {
        const c = coords.get(id); if (!c) return -1;
        i = nodes.length / 2; idx.set(id, i);
        nodes.push(Math.round(c.lat * 1e6), Math.round(c.lon * 1e6));
      }
      return i;
    };
    for (const el of roads.elements) {
      if (el.type !== 'way' || !el.nodes || el.nodes.length < 2) continue;
      const t = el.tags || {};
      const cls = CLASS_CODES[t.highway] ?? 5;
      let speed = parseFloat(t.maxspeed);
      if (!(speed >= 5 && speed <= 140)) speed = DEFAULT_SPEED[cls];
      let oneway = ['yes', '1', 'true'].includes(t.oneway) || t.junction === 'roundabout' || t.highway === 'motorway';
      if (t.oneway === 'no') oneway = false;
      const reverse = t.oneway === '-1';
      if (reverse) oneway = true;
      const name = t['name:en'] || t.name || t.ref || '';   // English first (OSM 'name' is often Urdu here)
      if (!nameIdx.has(name)) { nameIdx.set(name, names.length); names.push(name); }
      const ni = nameIdx.get(name);
      const list = reverse ? el.nodes.slice().reverse() : el.nodes;
      for (let i = 0; i + 1 < list.length; i++) {
        const u = nodeIndex(list[i]), v = nodeIndex(list[i + 1]);
        if (u < 0 || v < 0 || u === v) continue;
        const key = u < v ? u * 4294967296 + v : v * 4294967296 + u;
        const prev = seen.get(key);
        if (prev !== undefined) { if (segs[prev] !== u || !oneway) segs[prev + 5] = 0; continue; }
        const len = haversine(nodes[2 * u] / 1e6, nodes[2 * u + 1] / 1e6, nodes[2 * v] / 1e6, nodes[2 * v + 1] / 1e6);
        seen.set(key, segs.length);
        segs.push(u, v, Math.max(1, Math.round(len * 10)), cls, Math.round(speed), oneway ? 1 : 0, ni);
      }
    }

    let pois = [], places = [];
    try { ({ pois, places } = await downloadExtras(bbox, onStatus)); } catch (e) { console.warn('Venue download skipped', e); }

    return { version: 2, source: 'OpenStreetMap contributors (ODbL) via Overpass', bbox, nodes, segs, names, pois, places };
  }

  /** Cafés/restaurants/parks/malls (pois) and sector/area names (places), English names preferred. */
  async function downloadExtras(bbox, onStatus) {
    const b = bbox.join(','), pois = [], places = [];
    onStatus && onStatus('Downloading cafés, restaurants and sector names…');
    const extra = await overpass(
      `[out:json][timeout:90];(nwr["amenity"~"^(cafe|restaurant|fast_food|ice_cream|food_court|cinema)$"]["name"](${b});` +
      `nwr["leisure"="park"]["name"](${b});nwr["shop"="mall"]["name"](${b});` +
      `node["place"~"^(suburb|neighbourhood|quarter|village|town)$"]["name"](${b}););out center qt;`);
    for (const el of extra.elements) {
      const t = el.tags || {}; const la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon;
      if (la == null) continue;
      const name = t['name:en'] || t.name;
      if (t.place) places.push([name, la, lo]);
      else pois.push([la, lo, t.amenity || t.leisure || t.shop || 'place', name]);
    }
    return { pois, places };
  }

  /* ---------- IndexedDB cache so the graph works offline after the first load ---------- */
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('jadwal', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function cacheGet(key) {
    try { const db = await idb(); return await new Promise((res) => {
      const q = db.transaction('kv').objectStore('kv').get(key); q.onsuccess = () => res(q.result); q.onerror = () => res(null); });
    } catch (e) { return null; }
  }
  async function cachePut(key, val) {
    try { const db = await idb(); await new Promise((res) => {
      const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(val, key); t.oncomplete = res; t.onerror = res; });
    } catch (e) { /* storage full or private mode - ignore */ }
  }

  /** Load order: data/islamabad_graph.json (from the Python script) -> IndexedDB cache -> live OSM download. */
  async function loadGraph(onStatus, { forceDownload = false } = {}) {
    if (!forceDownload) {
      try {
        onStatus && onStatus('Loading Islamabad road network…');
        const res = await fetch('data/islamabad_graph.json');
        if (res.ok) return { graph: new RoadGraph(await res.json()), from: 'file' };
      } catch (e) { /* not present */ }
      const cached = await cacheGet('graph');
      if (cached) {
        onStatus && onStatus('Loading cached road network…');
        if ((cached.version || 1) < 2) {         // older copy: refresh place/venue names in English (roads stay)
          try { Object.assign(cached, await downloadExtras(cached.bbox || DEFAULT_BBOX, onStatus), { version: 2 }); await cachePut('graph', cached); }
          catch (e) { /* offline: keep the old names */ }
        }
        return { graph: new RoadGraph(cached), from: 'cache' };
      }
    }
    const data = await buildFromOverpass(DEFAULT_BBOX, onStatus);
    await cachePut('graph', data);
    return { graph: new RoadGraph(data), from: 'overpass' };
  }

  const api = { RoadGraph, loadGraph, buildFromOverpass, haversine, CLASS_NAMES, DEFAULT_BBOX, SEG_STRIDE };
  root.JadwalGraph = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
