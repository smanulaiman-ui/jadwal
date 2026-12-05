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
console.log('Driving view checks passed ✔');
