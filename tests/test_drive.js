// Driving view maths: compass direction and speed from GPS readings. node tests/test_drive.js
const assert = require('assert');
const { bearing, track } = require('../js/drive.js');
const near = (a, b, t) => Math.abs(a - b) <= t;

assert(near(bearing([33.7, 73.06], [33.71, 73.06]), 0, 0.5), 'north');
assert(near(bearing([33.7, 73.06], [33.7, 73.07]), 90, 0.5), 'east');
assert(near(bearing([33.7, 73.06], [33.69, 73.06]), 180, 0.5), 'south');
assert(near(bearing([33.7, 73.06], [33.7, 73.05]), 270, 0.5), 'west');
console.log('✔ direction of travel');

let s = track(null, 33.7, 73.06, null, 0);
assert.strictEqual(s.speed, 0);
s = track(s, 33.7009, 73.06, null, 5000);                       // about 100 m in 5 s
assert(near(s.speed, 20, 0.5), 'speed from movement ' + s.speed);
const same = track(s, 33.7009, 73.06, null, 5200);              // the same reading again
assert.strictEqual(same.speed, s.speed, 'a repeated reading keeps the speed');
assert.strictEqual(track(s, 33.7009, 73.06, null, 11000).speed, 0, 'standing still for 6 s reads zero');
assert.strictEqual(track(s, 33.8, 73.06, null, 40000).speed, 0, 'a long gap gives no speed');
assert.strictEqual(track(s, 33.7009, 73.06, 12.5, 6000).speed, 12.5, "the phone's own speed wins");
console.log('✔ speed from GPS readings');
/* the view: road conditions are drawn, and follow the clock */
(async () => {
  const sources = {}, markers = [];
  const el = () => ({ style: {}, className: '', _kids: {}, set innerHTML(v) { this.html = v; }, get innerHTML() { return this.html; },
    querySelector() { return null; }, querySelectorAll() { return [{ style: {} }, { style: {} }]; } });
  global.document = { createElement: el };
  global.localStorage = { getItem: () => null, setItem() {} };
  global.maplibregl = {
    Map: class { constructor() { this.on_ = {}; setImmediate(() => this.on_.load()); } on(t, f) { this.on_[t] = f; } once() {} addControl() {} addLayer() {}
      addSource(id) { sources[id] = { data: null, setData(d) { this.data = d; } }; } getSource(id) { return sources[id]; } setPaintProperty() {} easeTo() {} resize() {} remove() {} },
    Marker: class { constructor(o) { this.el = o.element; markers.push(this); } setLngLat() { return this; } setRotation() { return this; } addTo() { return this; } getElement() { return this.el; } remove() { markers.splice(markers.indexOf(this), 1); } },
    AttributionControl: class {},
  };
  let opened = 0;
  const cond = (id) => ({ id, color: '#FF9F0A', lines: [[[33.66, 73.08], [33.661, 73.081]]], lat: 33.66, lon: 73.08, html: '<b></b>', open: () => opened++ });
  const picture = { me: { lat: 33.7, lon: 73.06, speed: 0, at: 0 }, color: '#000', route: [[33.7, 73.06], [33.66, 73.08]], spot: { lat: 33.66, lon: 73.08 }, friends: [], conditions: [cond('a:faizabad')] };
  const view = global.JadwalDrive.create({ host: el(), loadStyle: async () => ({}), read: () => picture, onTap() {}, onChange() {}, padding: () => ({}) });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const badges = () => markers.filter((m) => m.el.className === 'drive-cond');
  view.start(); await wait(100);
  assert.strictEqual(sources.conditions.data.features.length, 1);
  assert.deepStrictEqual(sources.conditions.data.features[0].geometry.coordinates[0][0], [73.08, 33.66], 'drawn as lon, lat');
  assert.strictEqual(badges().length, 1);
  badges()[0].el.onclick({ stopPropagation() {} });
  assert.strictEqual(opened, 1, 'tapping a badge opens its details');
  picture.conditions = [cond('a:faizabad'), cond('a:koral')]; await wait(700);
  assert.strictEqual(badges().length, 2, 'a condition that starts mid-trip appears');
  picture.conditions = []; await wait(700);
  assert.strictEqual(badges().length + sources.conditions.data.features.length, 0, 'and disappears when its time is over');
  view.stop();
  console.log('✔ road conditions show on the driving view and follow the clock');
  console.log('Driving view checks passed ✔');
  process.exit(0);
})().catch((e) => { console.error('✘ ' + e.message); process.exit(1); });
