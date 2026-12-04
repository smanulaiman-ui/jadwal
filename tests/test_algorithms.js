// Run with:  node tests/test_algorithms.js
// Checks that the simultaneous ("All at Once") search finds a meeting point exactly as fair as the
// exhaustive sequential ("One by One") search, on random synthetic road grids, and reports work saved.
const { RoadGraph } = require('../js/graph.js');
const A = require('../js/algorithms.js');

function syntheticCity(size, seed) {
  let x = seed;
  const rand = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const nodes = [], segs = [];
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    nodes.push(Math.round((33.6 + r * 0.0015 + (rand() - 0.5) * 0.0005) * 1e6),
      Math.round((73.0 + c * 0.0018 + (rand() - 0.5) * 0.0005) * 1e6));
  }
  const id = (r, c) => r * size + c;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    for (const [dr, dc] of [[0, 1], [1, 0]]) {
      const r2 = r + dr, c2 = c + dc;
      if (r2 >= size || c2 >= size || rand() < 0.08) continue; // some missing roads
      const arterial = r % 10 === 0 || c % 10 === 0;
      const cls = arterial ? 2 : 6;
      const oneway = !arterial && rand() < 0.1 ? 1 : 0;
      const len = Math.round((dr ? 166 : 167) * (0.9 + rand() * 0.2) * 10);
      segs.push(id(r, c), id(r2, c2), len, cls, arterial ? 60 : 25, oneway, 0);
    }
  }
  return new RoadGraph({ nodes, segs, names: [''] });
}

let failures = 0;
for (let t = 0; t < 30; t++) {
  const g = syntheticCity(60 + (t % 4) * 20, 7 + t * 31);
  let y = t + 1;
  const pick = () => { for (;;) { y = (y * 48271) % 2147483647; const n = y % g.N; if (g.inMain[n]) return n; } };
  const k = 2 + (t % 4);
  const sources = Array.from({ length: k }, pick);
  const hazards = new Map();
  for (let h = 0; h < 40; h++) { y = (y * 48271) % 2147483647; hazards.set(y % g.S, { type: ['jam', 'checkpoint', 'block'][h % 3] }); }
  const cost = A.buildCosts(g, t % 2 ? hazards : null, { peak: t % 3 === 0 });

  const slow = A.sequential(g, sources, cost);
  const fast = A.simultaneous(g, sources, cost);
  const ok = Math.abs(slow.longest - fast.longest) < 1e-6;
  // confirm the found node really has that max distance
  const check = Math.max(...slow.states.map((s) => s.dist[fast.meet]));
  const ok2 = Math.abs(check - fast.longest) < 1e-6;
  if (!ok || !ok2) { failures++; console.log('FAIL', t, slow.longest, fast.longest, check); }
  const route = A.path(g, fast.states[0], fast.meet);
  if (!route || route.nodes[0] !== sources[0]) { failures++; console.log('FAIL path', t); }
  if (t < 6) console.log(`grid ${g.N} nodes, ${k} friends: longest trip ${(fast.longest / 60).toFixed(1)} min | ` +
    `work slow ${slow.work} vs fast ${fast.work} -> ${(100 * (1 - fast.work / slow.work)).toFixed(0)}% saved`);
}
// Transport-aware: each friend has their own mode (car / motorbike / bus / on foot) and start delay.
// motorbike model: same roads as a car, but jams hurt less, motorways hurt a lot, closures still close
{
  const g = syntheticCity(20, 5), seg = (cls) => { for (let s = 0; s < g.S; s++) if (g.segCls[s] === cls) return s; return -1; };
  const s = [...Array(g.S).keys()].find((i) => g.segCls[i] !== 0);
  const jam = new Map([[s, { type: 'jam' }]]), shut = new Map([[s, { type: 'block' }]]);
  const car = A.buildCosts(g, jam, {}, 'car'), moto = A.buildCosts(g, jam, {}, 'moto');
  const ok = moto[s] < car[s] && A.buildCosts(g, shut, {}, 'moto')[s] === Infinity && A.MODES.moto.startDelay === 0 &&
    (seg(0) < 0 || A.buildCosts(g, null, {}, 'moto')[seg(0)] > A.buildCosts(g, null, {}, 'car')[seg(0)]);
  if (!ok) { failures++; console.log('FAIL motorbike cost model'); } else console.log('Motorbike cost model ✔');
}

let mixedFail = 0;
for (let t = 0; t < 20; t++) {
  const g = syntheticCity(50 + (t % 3) * 20, 101 + t * 17);
  let y = t + 7;
  const pick = () => { for (;;) { y = (y * 48271) % 2147483647; const n = y % g.N; if (g.inMain[n]) return n; } };
  const k = 2 + (t % 4);
  const sources = Array.from({ length: k }, pick);
  const modes = sources.map((_, i) => ['car', 'bus', 'walk', 'moto'][(i + t) % 4]);
  const hazards = new Map();
  for (let h = 0; h < 30; h++) { y = (y * 48271) % 2147483647; hazards.set(y % g.S, { type: ['jam', 'congestion', 'security'][h % 3], factor: 1.7 }); }
  const costs = modes.map((m) => A.buildCosts(g, hazards, { peak: t % 2 === 0 }, m));
  const offsets = modes.map((m) => A.MODES[m].startDelay);
  const slow = A.sequential(g, sources, costs, { offsets, record: false });
  const fast = A.simultaneous(g, sources, costs, { offsets, record: false });
  const check = Math.max(...slow.states.map((s) => s.dist[fast.meet]));
  if (Math.abs(slow.longest - fast.longest) > 1e-6 || Math.abs(check - fast.longest) > 1e-6) {
    mixedFail++; console.log('FAIL mixed', t, modes.join('/'), slow.longest, fast.longest, check);
  }
}
failures += mixedFail;
console.log(mixedFail ? `${mixedFail} mixed-transport FAILURES` : 'All 20 mixed car/bike/bus/walk cities: simultaneous == sequential minimax ✔');
console.log(failures ? `${failures} FAILURES` : 'All 30 random cities: simultaneous == sequential minimax ✔');
process.exit(failures ? 1 : 0);
