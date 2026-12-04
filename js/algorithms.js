/* Jadwal - pathfinding engine.
 *
 *  "One by One"  (sequential):   a full Dijkstra over the whole city from each friend in turn,
 *                                then pick the node whose LONGEST trip is smallest.
 *  "All at Once" (simultaneous): k Dijkstra frontiers grow together, always expanding the globally
 *                                closest frontier entry. The FIRST intersection reached by every
 *                                friend is the minimax ("fairest") meeting point, so we stop there.
 *
 * Why the early stop is exact: entries are popped in non-decreasing travel time. When node v is
 * settled by its last friend at time D, max_i d_i(v) = D. Any node w with max_i d_i(w) < D would have
 * had all k of its settlements popped earlier, so it would have been found first. Contradiction.
 *
 * Edge cost = travel time in seconds (length / speed), adjusted by traffic multipliers, checkpoint
 * delays and blocked roads (Infinity).
 *
 * Transport-aware fairness: every friend can have their OWN cost array (car / bus / on foot) and a
 * start delay (e.g. waiting for a bus). Each frontier is still an ordinary Dijkstra over non-negative
 * weights with its own start distance, so the early-stop proof above is unchanged.
 */
(function (root) {
  'use strict';

  /** Binary min-heap over (key: Float64, value: Int32) with growable typed arrays. */
  class MinHeap {
    constructor(cap = 1024) { this.k = new Float64Array(cap); this.v = new Int32Array(cap); this.n = 0; }
    get size() { return this.n; }
    push(key, val) {
      if (this.n === this.k.length) {
        const k2 = new Float64Array(this.n * 2); k2.set(this.k); this.k = k2;
        const v2 = new Int32Array(this.n * 2); v2.set(this.v); this.v = v2;
      }
      let i = this.n++;
      const K = this.k, V = this.v;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (K[p] <= key) break;
        K[i] = K[p]; V[i] = V[p]; i = p;
      }
      K[i] = key; V[i] = val;
    }
    /** Pops the minimum; read this.topKey / this.topVal afterwards. */
    pop() {
      const K = this.k, V = this.v;
      this.topKey = K[0]; this.topVal = V[0];
      const n = --this.n;
      if (n === 0) return;
      const key = K[n], val = V[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && K[c + 1] < K[c]) c++;
        if (K[c] >= key) break;
        K[i] = K[c]; V[i] = V[c]; i = c;
      }
      K[i] = key; V[i] = val;
    }
  }

  /** Growable event log used to replay the search as an animation. */
  class EventLog {
    constructor() { this.cap = 4096; this.n = 0; this.node = new Int32Array(this.cap);
      this.parent = new Int32Array(this.cap); this.src = new Uint8Array(this.cap); this.work = new Int32Array(this.cap); }
    add(node, parent, src, work) {
      if (this.n === this.cap) {
        this.cap *= 2;
        for (const f of ['node', 'parent', 'work']) { const a = new Int32Array(this.cap); a.set(this[f]); this[f] = a; }
        const s = new Uint8Array(this.cap); s.set(this.src); this.src = s;
      }
      this.node[this.n] = node; this.parent[this.n] = parent; this.src[this.n] = src; this.work[this.n] = work; this.n++;
    }
  }

  /** How each way of travelling is modelled (speeds in km/h). */
  const MODES = {
    car:  { label: 'Car',     startDelay: 0 },
    moto: { label: 'Bike',    startDelay: 0, maxKph: 60 },   // motorbike: filters through traffic, barred from motorways
    bus:  { label: 'Bus',     startDelay: 480, busKph: 20, walkKph: 4.8 }, // ~8 min wait; walk to the main road
    walk: { label: 'On foot', startDelay: 0,   walkKph: 4.8 },
  };
  const BUS_ROAD = [1, 1, 1, 1, 1, 0, 0, 1]; // classes a bus runs on (motorway..tertiary + links)

  /**
   * Per-road cost model (seconds). hazards: Map(segId -> {type, factor?}):
   *   block = closed (Infinity) · jam = 3x + 2 min · checkpoint = 1.5x + 7 min ·
   *   congestion = typical hotspot, x factor · security = x factor + 20 s (Red Zone style pickets).
   * traffic: { peak: bool } rush hour slows arterial roads. mode: 'car' | 'moto' | 'bus' | 'walk'.
   * Motorbikes feel half of a jam's or hotspot's slowdown and 40% of rush hour's.
   */
  function buildCosts(g, hazards, traffic = {}, mode = 'car') {
    const cost = new Float64Array(g.S);
    const peakMult = traffic.peak ? [1.3, 1.8, 1.7, 1.5, 1.3, 1.1, 1.05, 1.6] : null;
    const M = MODES[mode] || MODES.car;
    for (let s = 0; s < g.S; s++) {
      const cls = g.segCls[s];
      let t;
      if (mode === 'walk') t = g.segLen[s] / (M.walkKph / 3.6) * (cls === 0 ? 1.5 : 1); // motorways: detour to a crossing
      else if (mode === 'bus') t = BUS_ROAD[cls] ? g.segLen[s] / (Math.min(g.segSpeed[s], M.busKph) / 3.6)
        : g.segLen[s] / (M.walkKph / 3.6);
      else if (mode === 'moto') t = g.segLen[s] / (Math.min(g.segSpeed[s], M.maxKph) / 3.6) * (cls === 0 ? 8 : 1); // motorway: not allowed
      else t = g.segLen[s] / (g.segSpeed[s] / 3.6);
      if (peakMult && (mode === 'car' || (mode === 'bus' && BUS_ROAD[cls]))) t *= peakMult[cls];
      else if (peakMult && mode === 'moto') t *= 1 + (peakMult[cls] - 1) * 0.4;
      cost[s] = t;
    }
    if (hazards) for (const [s, h] of hazards) {
      if (h.type === 'block') cost[s] = Infinity;                            // closed for everyone
      else if (mode === 'walk') continue;                                    // traffic doesn't slow walkers
      else if (mode === 'moto' && h.type === 'jam') cost[s] = cost[s] * 2 + 60;
      else if (mode === 'moto' && h.type === 'congestion') cost[s] *= 1 + ((h.factor || 1.8) - 1) * 0.5;
      else if (h.type === 'jam') cost[s] = cost[s] * 3 + 120;                // 3x slower + 2 min
      else if (h.type === 'checkpoint') cost[s] = cost[s] * 1.5 + 420;       // ~7 min stop
      else if (h.type === 'congestion') cost[s] *= h.factor || 1.8;          // known daily hotspot
      else if (h.type === 'security') cost[s] = cost[s] * (h.factor || 1.4) + 20;
    }
    return cost;
  }
  /** Accept one shared cost array or one per source. */
  const perSource = (cost, k) => (Array.isArray(cost) ? cost : Array.from({ length: k }, () => cost));

  function newState(N) {
    const dist = new Float64Array(N).fill(Infinity);
    const parent = new Int32Array(N).fill(-1);
    const parentSeg = new Int32Array(N).fill(-1);
    const done = new Uint8Array(N);
    return { dist, parent, parentSeg, done };
  }

  /** "One by One": full-city Dijkstra from each friend, then minimax over all nodes. */
  function sequential(g, sources, cost, { record = true, offsets = null } = {}) {
    const t0 = performance.now();
    const k = sources.length, N = g.N, C = perSource(cost, k);
    const states = [], log = record ? new EventLog() : null;
    let work = 0, settled = 0;
    const perSourceWork = [];
    for (let i = 0; i < k; i++) {
      const st = newState(N); states.push(st);
      const heap = new MinHeap(4096);
      const d0 = offsets ? offsets[i] : 0, ci = C[i];
      st.dist[sources[i]] = d0; heap.push(d0, sources[i]);
      const before = work;
      while (heap.size) {
        heap.pop();
        const u = heap.topVal, du = heap.topKey;
        if (st.done[u]) continue;
        st.done[u] = 1; settled++;
        for (let e = g.outStart[u]; e < g.outStart[u + 1]; e++) {
          work++;
          const v = g.outTo[e], nd = du + ci[g.outSeg[e]];
          if (nd < st.dist[v]) { st.dist[v] = nd; st.parent[v] = u; st.parentSeg[v] = g.outSeg[e]; heap.push(nd, v); }
        }
        if (log) log.add(u, st.parent[u], i, work);
      }
      perSourceWork.push(work - before);
    }
    // minimax over every reachable intersection (tie-break: smaller total travel time)
    let meet = -1, best = Infinity, bestSum = Infinity;
    for (let v = 0; v < N; v++) {
      let mx = 0, sum = 0;
      for (let i = 0; i < k; i++) { const d = states[i].dist[v]; if (d > mx) mx = d; sum += d; }
      if (mx < best || (mx === best && sum < bestSum)) { best = mx; bestSum = sum; meet = v; }
    }
    return { mode: 'sequential', meet, longest: best, states, log, work, settled, perSourceWork, ms: performance.now() - t0 };
  }

  /** "All at Once": simultaneous multi-source flood fill with early stop at the first common node. */
  function simultaneous(g, sources, cost, { record = true, offsets = null } = {}) {
    const t0 = performance.now();
    const k = sources.length, N = g.N, C = perSource(cost, k);
    const states = [], log = record ? new EventLog() : null;
    const reached = new Uint8Array(N);
    const heap = new MinHeap(8192);
    for (let i = 0; i < k; i++) {
      const st = newState(N); states.push(st);
      const d0 = offsets ? offsets[i] : 0;
      st.dist[sources[i]] = d0; heap.push(d0, sources[i] * 8 + i);
    }
    let work = 0, settled = 0, meet = -1, longest = Infinity;
    while (heap.size) {
      heap.pop();
      const code = heap.topVal, du = heap.topKey;
      const u = code >> 3, i = code & 7, st = states[i];
      if (st.done[u]) continue;
      st.done[u] = 1; settled++;
      if (log) log.add(u, st.parent[u], i, work);
      if (++reached[u] === k) { meet = u; longest = du; break; }
      for (let e = g.outStart[u]; e < g.outStart[u + 1]; e++) {
        work++;
        const v = g.outTo[e], nd = du + C[i][g.outSeg[e]];
        if (nd < st.dist[v]) { st.dist[v] = nd; st.parent[v] = u; st.parentSeg[v] = g.outSeg[e]; heap.push(nd, v * 8 + i); }
      }
    }
    if (log && log.n) log.work[log.n - 1] = work;
    return { mode: 'simultaneous', meet, longest, states, log, work, settled, ms: performance.now() - t0 };
  }

  /** Shortest path from each source to a fixed target (used for venues & navigation reroutes). */
  function toTarget(g, sources, target, cost, offsets = null) {
    const C = perSource(cost, sources.length);
    const states = sources.map((s, i) => {
      const st = newState(g.N), heap = new MinHeap(4096), cost = C[i], d0 = offsets ? offsets[i] : 0;
      st.dist[s] = d0; heap.push(d0, s);
      while (heap.size) {
        heap.pop();
        const u = heap.topVal, du = heap.topKey;
        if (st.done[u]) continue;
        st.done[u] = 1;
        if (u === target) break;
        for (let e = g.outStart[u]; e < g.outStart[u + 1]; e++) {
          const v = g.outTo[e], nd = du + cost[g.outSeg[e]];
          if (nd < st.dist[v]) { st.dist[v] = nd; st.parent[v] = u; st.parentSeg[v] = g.outSeg[e]; heap.push(nd, v); }
        }
      }
      return st;
    });
    return { meet: target, states, longest: Math.max(...states.map((s) => s.dist[target])) };
  }

  /** Reconstruct the route from source to target for one friend. */
  function path(g, st, target, cost) {
    if (!isFinite(st.dist[target])) return null;
    const nodes = [], segs = [];
    let v = target;
    while (v !== -1) { nodes.push(v); if (st.parentSeg[v] !== -1) segs.push(st.parentSeg[v]); v = st.parent[v]; }
    nodes.reverse(); segs.reverse();
    let metres = 0;
    for (const s of segs) metres += g.segLen[s];
    return { nodes, segs, metres, seconds: st.dist[target] };
  }

  /** Turn-by-turn steps: group consecutive segments by street name and detect turns by bearing. */
  function directions(g, route) {
    if (!route || route.segs.length === 0) return [];
    const bearing = (a, b) => {
      const toR = Math.PI / 180, y = Math.sin((g.lon[b] - g.lon[a]) * toR) * Math.cos(g.lat[b] * toR);
      const x = Math.cos(g.lat[a] * toR) * Math.sin(g.lat[b] * toR) -
        Math.sin(g.lat[a] * toR) * Math.cos(g.lat[b] * toR) * Math.cos((g.lon[b] - g.lon[a]) * toR);
      return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    };
    const steps = [];
    let cur = null;
    for (let i = 0; i < route.segs.length; i++) {
      const s = route.segs[i], a = route.nodes[i], b = route.nodes[i + 1];
      const name = g.names[g.segName[s]] || 'unnamed road';
      const br = bearing(a, b);
      if (cur && name === cur.name) { cur.metres += g.segLen[s]; cur.lastBearing = br; continue; }
      let turn = 'Head';
      if (cur) {
        const d = ((br - cur.lastBearing + 540) % 360) - 180;
        turn = Math.abs(d) < 25 ? 'Continue' : Math.abs(d) > 150 ? 'Make a U-turn' :
          d > 0 ? (d > 60 ? 'Turn right' : 'Bear right') : (d < -60 ? 'Turn left' : 'Bear left');
      }
      cur = { turn, name, metres: g.segLen[s], lastBearing: br, node: a };
      steps.push(cur);
    }
    // merge tiny unnamed fragments into neighbours to keep the list readable
    return steps.filter((st, i) => st.metres > 40 || i === 0 || i === steps.length - 1)
      .map(({ turn, name, metres, node }) => ({ turn, name, metres, node }));
  }

  const api = { MinHeap, MODES, buildCosts, sequential, simultaneous, toTarget, path, directions };
  root.JadwalAlgo = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
