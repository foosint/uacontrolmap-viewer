// Run: node geodesic.test.mjs   (Node >= 22.18 strips TS types natively)
import assert from 'node:assert/strict';
import { midpoint, distKm, densify, densifyLine } from './src/geodesic.ts';
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
let m = midpoint([0, 0], [90, 0]);
near(m[0], 45, 1e-9, 'equator mid lon'); near(m[1], 0, 1e-9, 'equator mid lat');
// two points at 60N, 90 deg apart: midpoint lat = atan(tan60 / cos45) = 67.79
m = midpoint([0, 60], [90, 60]);
near(m[0], 45, 1e-9, 'lon'); near(m[1], Math.atan(Math.tan(Math.PI / 3) / Math.SQRT1_2) * 180 / Math.PI, 1e-9, 'lat bulges poleward');
near(distKm([0, 0], [0, 1]), 111.195, 0.01, '1 deg of latitude');
assert.equal(densify([37, 48], [37.01, 48.01]).length, 2, 'short segment untouched');
const long = densify([36, 48], [38, 49.5]); // ~ 220 km
console.log('densified long segment:', long.length, 'points, ~', Math.round(distKm([36, 48], [38, 49.5])), 'km');
assert.ok(long.length > 10 && long.length <= 65);
console.log('line of 3 points ->', densifyLine([[36, 48], [38, 49.5], [38.1, 49.5]]).length);
console.log('ok');
