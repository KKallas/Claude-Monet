// node --test tests/sim.test.mjs   (the circuit simulator of canvas/sim.js: every kind of element against what it should do)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSim } from '../canvas/sim.js';

const near = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} is not ${b} ± ${eps}`);
const run = (sim, dt, steps) => { for (let k = 0; k < steps; k++) assert.equal(sim.step(dt), true, `step ${k} at ${sim.time} s`); };
const src = (id, node, v, more = {}) => ({ id, kind: 'vsource', nodes: [node, 0], v, ...more });
const res = (id, a, b, r) => ({ id, kind: 'resistor', nodes: [a, b], r });

test('a voltage divider, and the currents by their signs', () => {
  const sim = createSim([src('v', 1, 10), res('r1', 1, 2, 1000), res('r2', 2, 0, 3000)], 3);
  assert.equal(sim.solveDC(), true);
  near(sim.v[2], 7.5, 1e-6);
  assert.equal(sim.v[0], 0);
  const i = 10 / 4000;
  near(sim.currents('r1')[0], i, 1e-9); near(sim.currents('r1')[1], -i, 1e-9);
  near(sim.currents('r2')[0], i, 1e-9); near(sim.currents('r2')[1], -i, 1e-9);
  near(sim.currents('v')[0], -i, 1e-9);                        // it delivers: the current comes out of its plus
  near(sim.currents('v')[1], i, 1e-9);
  run(sim, 1e-5, 3);                                           // and a step in time says the same
  near(sim.v[2], 7.5, 1e-6);
  near(sim.time, 3e-5, 1e-12);
});

test('a source with a resistance of its own, a current source', () => {
  const a = createSim([src('v', 1, 10, { r: 1000 }), res('r', 1, 0, 1000)], 2);
  run(a, 1e-5, 1);
  near(a.v[1], 5, 1e-6);
  const b = createSim([{ id: 'i', kind: 'isource', nodes: [0, 1], i: 0.002 }, res('r', 1, 0, 1000)], 2);
  run(b, 1e-5, 1);
  near(b.v[1], 2, 1e-6);                                       // from ground through the source to node 1
  assert.deepEqual(b.currents('i'), [0.002, -0.002]);
});

test('RC charging: 1 - 1/e after one time constant', () => {
  const sim = createSim([src('v', 1, 5), res('r', 1, 2, 1000), { id: 'c', kind: 'capacitor', nodes: [2, 0], c: 1e-6 }], 3);
  run(sim, 1e-5, 100);
  near(sim.v[2], 5 * (1 - Math.exp(-1)), 0.02 * 5 * (1 - Math.exp(-1)));
  near(sim.currents('c')[0], sim.currents('r')[0], 1e-9);      // what the resistor passes goes into the capacitor
  run(sim, 1e-5, 900);
  near(sim.v[2], 5, 0.01);
});

test('a capacitor starts at v0, and solveDC leaves it open', () => {
  const parts = [src('v', 1, 5), res('r', 1, 2, 1000), { id: 'c', kind: 'capacitor', nodes: [2, 0], c: 1e-6, v0: 3 }];
  const sim = createSim(parts, 3);
  run(sim, 1e-7, 1);
  near(sim.v[2], 3, 0.01);
  const dc = createSim(parts, 3);
  assert.equal(dc.solveDC(), true);
  near(dc.v[2], 5, 1e-6);
  run(dc, 1e-5, 10);
  near(dc.v[2], 5, 1e-6);                                      // it is at rest
});

test('RL: the current rises toward 0.5 A with 100 µs', () => {
  const sim = createSim([src('v', 1, 5), res('r', 1, 2, 10), { id: 'l', kind: 'inductor', nodes: [2, 0], l: 1e-3 }], 3);
  run(sim, 1e-6, 100);
  near(sim.currents('l')[0], 0.5 * (1 - Math.exp(-1)), 0.02 * 0.5);
  run(sim, 1e-6, 900);
  near(sim.currents('l')[0], 0.5, 0.001);
  const dc = createSim([src('v', 1, 5), res('r', 1, 2, 10), { id: 'l', kind: 'inductor', nodes: [2, 0], l: 1e-3 }], 3);
  assert.equal(dc.solveDC(), true);                            // a short
  near(dc.currents('l')[0], 0.5, 0.001);
});

test('a diode: forward it drops 0.6 … 0.75 V, reversed almost nothing passes', () => {
  const fwd = createSim([src('v', 1, 5), res('r', 1, 2, 1000), { id: 'd', kind: 'diode', nodes: [2, 0] }], 3);
  assert.equal(fwd.solveDC(), true);
  assert.ok(fwd.v[2] > 0.6 && fwd.v[2] < 0.75, `${fwd.v[2]} V`);
  near(fwd.currents('d')[0], (5 - fwd.v[2]) / 1000, 1e-7);
  run(fwd, 1e-5, 5);
  assert.ok(fwd.v[2] > 0.6 && fwd.v[2] < 0.75);
  const rev = createSim([src('v', 1, 5), res('r', 1, 2, 1000), { id: 'd', kind: 'diode', nodes: [0, 2] }], 3);
  run(rev, 1e-5, 5);
  assert.ok(Math.abs(rev.currents('d')[0]) < 1e-9, `${rev.currents('d')[0]} A`);
  near(rev.v[2], 5, 1e-3);
});

test('a diode started cold in time, without a DC solve, and a source switched far', () => {
  const sim = createSim([src('v', 1, 100), res('r', 1, 2, 10), { id: 'd', kind: 'diode', nodes: [2, 0] }], 3);
  run(sim, 1e-5, 2);
  assert.ok(sim.v[2] > 0.7 && sim.v[2] < 1.0, `${sim.v[2]} V`);
  sim.set('v', { v: -100 });
  run(sim, 1e-5, 2);
  near(sim.v[2], -100, 1e-3);
});

test('an LED: 150 Ω from 5 V is about 20 mA and on; from 0 V it is off', () => {
  const sim = createSim([src('v', 1, 5), res('r', 1, 2, 150), { id: 'led', kind: 'led', nodes: [2, 0] }], 3);
  assert.deepEqual(sim.state('led'), { on: 0 });
  run(sim, 1e-5, 3);
  near(sim.currents('led')[0], 0.02, 0.001);
  near(sim.v[2], 2.0, 0.02);
  assert.ok(sim.state('led').on > 0.95 && sim.state('led').on <= 1, `on ${sim.state('led').on}`);
  sim.set('v', { v: 0 });
  run(sim, 1e-5, 3);
  assert.equal(sim.state('led').on, 0);
  sim.set('v', { v: 3 });                                      // dimmer, somewhere between
  run(sim, 1e-5, 3);
  assert.ok(sim.state('led').on > 0.1 && sim.state('led').on < 0.6, `on ${sim.state('led').on}`);
});

test('a zener clamps near its vz in reverse, and is a diode forward', () => {
  const sim = createSim([src('v', 1, 12), res('r', 1, 2, 1000), { id: 'z', kind: 'zener', nodes: [0, 2], vz: 5.1 }], 3);
  run(sim, 1e-5, 3);
  near(sim.v[2], 5.1, 0.1);
  sim.set('v', { v: 20 });
  run(sim, 1e-5, 3);
  near(sim.v[2], 5.1, 0.15);                                   // more current, hardly more voltage
  sim.set('v', { v: 3 });
  run(sim, 1e-5, 3);
  near(sim.v[2], 3, 0.01);                                     // under vz it does not conduct
  sim.set('v', { v: -12 });
  run(sim, 1e-5, 3);
  assert.ok(sim.v[2] < -0.6 && sim.v[2] > -0.8, `${sim.v[2]} V`);
});

test('an npn as a switch, and a pnp mirror of it', () => {
  const npn = createSim([src('vcc', 1, 5), src('vin', 2, 5), res('rb', 2, 3, 10e3), res('rc', 1, 4, 1000),
    { id: 'q', kind: 'npn', nodes: [3, 4, 0] }], 5);
  run(npn, 1e-5, 3);
  assert.ok(npn.v[4] < 0.3 && npn.v[4] >= 0, `collector at ${npn.v[4]} V`);
  assert.ok(npn.v[3] > 0.6 && npn.v[3] < 0.8, `base at ${npn.v[3]} V`);
  const [ib, ic, ie] = npn.currents('q');
  near(ib, (5 - npn.v[3]) / 10e3, 1e-7); near(ic, (5 - npn.v[4]) / 1000, 1e-7); near(ib + ic + ie, 0, 1e-12);
  npn.set('vin', { v: 0 });
  run(npn, 1e-5, 3);
  near(npn.v[4], 5, 1e-3);

  const pnp = createSim([src('vcc', 1, 5), src('vin', 2, 0), res('rb', 2, 3, 10e3), res('rc', 4, 0, 1000),
    { id: 'q', kind: 'pnp', nodes: [3, 4, 1] }], 5);
  run(pnp, 1e-5, 3);
  assert.ok(pnp.v[4] > 4.7 && pnp.v[4] <= 5, `collector at ${pnp.v[4]} V`);
  assert.ok(pnp.currents('q')[1] < 0 && pnp.currents('q')[2] > 0);   // in at the emitter, out at the collector
  pnp.set('vin', { v: 5 });
  run(pnp, 1e-5, 3);
  near(pnp.v[4], 0, 1e-3);
});

test('an npn in its active region amplifies by beta', () => {
  const sim = createSim([src('vcc', 1, 10), src('vin', 2, 5), res('rb', 2, 3, 1e6), res('rc', 1, 4, 1000),
    { id: 'q', kind: 'npn', nodes: [3, 4, 0], beta: 100 }], 5);
  assert.equal(sim.solveDC(), true);
  const [ib, ic] = sim.currents('q');
  near(ic / ib, 100, 0.5);
  near(sim.v[4], 10 - 1000 * ic, 1e-6);
});

test('an astable multivibrator of two npn turns over, in smaller steps where it must', () => {
  // 1 supply, 2 and 4 the collectors, 3 and 5 the bases; one capacitor starts charged, or the two sides would balance for ever
  const cap = (id, a, b, v0) => ({ id, kind: 'capacitor', nodes: [a, b], c: 1e-7, v0 });
  const sim = createSim([src('vcc', 1, 5), res('rc1', 1, 2, 1000), res('rc2', 1, 4, 1000), res('rb1', 1, 3, 47e3), res('rb2', 1, 5, 47e3),
    cap('c1', 2, 5, 0.5), cap('c2', 4, 3, 0), { id: 'q1', kind: 'npn', nodes: [3, 2, 0] }, { id: 'q2', kind: 'npn', nodes: [5, 4, 0] }], 6);
  let flips = 0, was = false, low = 5, high = 0;
  for (let k = 0; k < 5000; k++) {                             // 50 ms; a half period is 0.69 · 47 k · 100 n = 3.3 ms
    run(sim, 1e-5, 1);
    const now = sim.v[2] > 2.5;
    if (now !== was) flips++;
    was = now; low = Math.min(low, sim.v[2]); high = Math.max(high, sim.v[2]);
  }
  near(sim.time, 0.05, 1e-9);
  assert.ok(flips >= 12 && flips <= 18, `${flips} flips`);
  assert.ok(low < 0.2 && high > 4.8, `${low} … ${high} V`);
});

test('an nmos as a switch, and a pmos mirror of it', () => {
  const n = createSim([src('vdd', 1, 5), src('vin', 2, 5), res('rd', 1, 3, 1000), { id: 'm', kind: 'nmos', nodes: [2, 3, 0] }], 4);
  run(n, 1e-5, 3);
  assert.ok(n.v[3] < 0.1 && n.v[3] >= 0, `drain at ${n.v[3]} V`);
  assert.equal(n.currents('m')[0], 0);
  near(n.currents('m')[1], (5 - n.v[3]) / 1000, 1e-7);
  n.set('vin', { v: 0 });
  run(n, 1e-5, 3);
  near(n.v[3], 5, 1e-3);
  n.set('vin', { v: 2.5 });                                    // with 1 Ω above it, it is in saturation: k/2 (vgs - vt)² = 0.25 A
  n.set('rd', { r: 1 });
  run(n, 1e-5, 3);
  near(n.currents('m')[1], 0.25, 1e-6);

  const p = createSim([src('vdd', 1, 5), src('vin', 2, 0), res('rd', 3, 0, 1000), { id: 'm', kind: 'pmos', nodes: [2, 3, 1] }], 4);
  run(p, 1e-5, 3);
  assert.ok(p.v[3] > 4.9, `drain at ${p.v[3]} V`);
  p.set('vin', { v: 5 });
  run(p, 1e-5, 3);
  near(p.v[3], 0, 1e-3);
});

test('a CMOS inverter turns its input over', () => {
  const sim = createSim([src('vdd', 1, 5), src('vin', 2, 0),
    { id: 'p', kind: 'pmos', nodes: [2, 3, 1] }, { id: 'n', kind: 'nmos', nodes: [2, 3, 0] }, res('load', 3, 0, 1e6)], 4);
  run(sim, 1e-5, 3);
  near(sim.v[3], 5, 0.01);
  sim.set('vin', { v: 5 });
  run(sim, 1e-5, 3);
  near(sim.v[3], 0, 0.01);
});

test('an op-amp: inverting by ten, a follower, a comparator at its rails', () => {
  const inv = createSim([src('vin', 1, 1), res('r1', 1, 2, 1000), res('rf', 2, 3, 10e3), { id: 'u', kind: 'opamp', nodes: [0, 2, 3] }], 4);
  run(inv, 1e-5, 2);
  near(inv.v[3], -10, 0.01);
  near(inv.v[2], 0, 1e-3);                                     // the virtual ground
  near(inv.currents('u')[2], 0.001, 1e-6);                     // the output takes the feedback current in
  assert.deepEqual(inv.currents('u').slice(0, 2), [0, 0]);
  inv.set('vin', { v: -0.5 });
  run(inv, 1e-5, 2);
  near(inv.v[3], 5, 0.01);
  inv.set('vin', { v: 3 });                                    // it would be -30: the rail
  run(inv, 1e-5, 2);
  near(inv.v[3], -15, 1e-6);
  inv.set('vin', { v: 1 });                                    // and back off it
  run(inv, 1e-5, 2);
  near(inv.v[3], -10, 0.01);

  const follower = createSim([src('vin', 1, 3), { id: 'u', kind: 'opamp', nodes: [1, 2, 2] }, res('load', 2, 0, 1000)], 3);
  assert.equal(follower.solveDC(), true);
  near(follower.v[2], 3, 1e-3);

  const cmp = createSim([src('a', 1, 1), src('b', 2, 0), { id: 'u', kind: 'opamp', nodes: [1, 2, 3], vmax: 12, vmin: -12 }, res('load', 3, 0, 1000)], 4);
  assert.equal(cmp.step(1e-5), true);
  near(cmp.v[3], 12, 1e-9);
  cmp.set('b', { v: 2 });
  assert.equal(cmp.step(1e-5), true);
  near(cmp.v[3], -12, 1e-9);
  cmp.set('b', { v: 0.5 });
  assert.equal(cmp.step(1e-5), true);
  near(cmp.v[3], 12, 1e-9);
});

test('an op-amp with positive feedback is a Schmitt trigger: it snaps and holds', () => {
  // in at the inverting input; a third of the output comes back to the other: it turns at ±5 V
  const sim = createSim([src('vin', 1, -8), { id: 'u', kind: 'opamp', nodes: [2, 1, 3] }, res('r1', 3, 2, 20e3), res('r2', 2, 0, 10e3)], 4);
  const at = (v) => { sim.set('vin', { v }); run(sim, 1e-5, 2); return sim.v[3]; };
  near(at(-8), 15, 1e-6);
  near(at(0), 15, 1e-6);
  near(at(4), 15, 1e-6);                                       // not yet
  near(at(6), -15, 1e-6);
  near(at(0), -15, 1e-6);                                      // it holds
  near(at(-4), -15, 1e-6);
  near(at(-6), 15, 1e-6);
});

test('an op-amp with a diode in its feedback: a precision rectifier', () => {
  const sim = createSim([src('vin', 1, 1), res('r1', 1, 2, 10e3), res('rf', 2, 4, 10e3),
    { id: 'u', kind: 'opamp', nodes: [0, 2, 3] }, { id: 'd1', kind: 'diode', nodes: [4, 3] }, { id: 'd2', kind: 'diode', nodes: [3, 2] },
    res('load', 4, 0, 100e3)], 5);
  run(sim, 1e-5, 3);
  near(sim.v[4], -1, 0.01);                                    // a positive input comes out turned
  sim.set('vin', { v: -1 });
  run(sim, 1e-5, 3);
  near(sim.v[4], 0, 0.01);                                     // a negative one not at all
});

test('an op-amp around a push-pull pair closes the dead zone between the two transistors', () => {
  // 1 and 2 the supplies, 3 in, 4 out (the emitters, fed back), 5 the bases
  const parts = (loop) => [src('vp', 1, 10), src('vn', 2, -10), src('in', 3, -3),
    ...(loop ? [{ id: 'u', kind: 'opamp', nodes: [3, 4, 5], vmax: 10, vmin: -10 }] : [res('straight', 3, 5, 1)]),
    { id: 'qn', kind: 'npn', nodes: [5, 1, 4] }, { id: 'qp', kind: 'pnp', nodes: [5, 2, 4] }, res('load', 4, 0, 100)];
  const open = createSim(parts(false), 6);
  assert.equal(open.solveDC(), true);
  assert.ok(open.v[4] > -2.5 && open.v[4] < -2, `${open.v[4]} V`);        // a diode drop short
  const sim = createSim(parts(true), 6);
  assert.equal(sim.solveDC(), true);                           // both transistors off at the start: no gain to go by
  near(sim.v[4], -3, 1e-3);
  sim.set('in', { v: 3, wave: 'sine', freq: 1000 });
  for (let k = 0; k < 300; k++) { run(sim, 1e-5, 1); near(sim.v[4], sim.v[3], 1e-3, `at ${sim.time} s:`); }   // three periods: through zero six times
});

test('a sine through an RC low-pass at its corner comes out at 0.707', () => {
  const f = 1 / (2 * Math.PI * 1000 * 1e-6), dt = 5e-6;
  const sim = createSim([src('v', 1, 1, { wave: 'sine', freq: f }), res('r', 1, 2, 1000), { id: 'c', kind: 'capacitor', nodes: [2, 0], c: 1e-6 }], 3);
  const period = Math.round(1 / f / dt);
  run(sim, dt, 6 * period);                                    // the start has died away
  let top = 0, input = 0;
  for (let k = 0; k < period; k++) { run(sim, dt, 1); top = Math.max(top, Math.abs(sim.v[2])); input = Math.max(input, Math.abs(sim.v[1])); }
  near(input, 1, 1e-3);
  near(top, Math.SQRT1_2, 0.05 * Math.SQRT1_2);
});

test('a square source: high for its duty, at its frequency', () => {
  const sim = createSim([src('v', 1, 5, { wave: 'square', freq: 1000, duty: 0.25, offset: 1 }), res('r', 1, 0, 1000)], 2);
  let high = 0, rises = 0, was = 0;
  for (let k = 0; k < 1000; k++) {
    run(sim, 1e-5, 1);
    assert.ok(Math.abs(sim.v[1] - 6) < 1e-9 || Math.abs(sim.v[1] - 1) < 1e-9, `${sim.v[1]} V`);
    const now = sim.v[1] > 3;
    if (now) high++;
    if (now && !was) rises++;
    was = now;
  }
  assert.ok(Math.abs(high - 250) <= 10, `${high} steps of 1000 high`);
  assert.ok(Math.abs(rises - 10) <= 1, `${rises} rises`);
});

test('gates: the truth tables', () => {
  const tables = { and: [0, 0, 0, 1], or: [0, 1, 1, 1], nand: [1, 1, 1, 0], nor: [1, 0, 0, 0], xor: [0, 1, 1, 0] };
  for (const [fn, table] of Object.entries(tables)) {
    const sim = createSim([src('a', 1, 0), src('b', 2, 0), { id: 'g', kind: 'gate', fn, nodes: [1, 2, 3] }], 4);
    table.forEach((out, row) => {
      sim.set('a', { v: row & 2 ? 5 : 0 });
      sim.set('b', { v: row & 1 ? 5 : 0 });
      run(sim, 1e-6, 3);
      near(sim.v[3], out * 5, 1e-6, `${fn} of ${row >> 1} ${row & 1}:`);
      assert.equal(sim.state('g').high, !!out);
      assert.deepEqual(sim.currents('g').slice(0, 2), [0, 0]);
    });
  }
  for (const [fn, table] of Object.entries({ not: [1, 0], buf: [0, 1] })) {
    const sim = createSim([src('a', 1, 0), { id: 'g', kind: 'gate', fn, nodes: [1, 2], vhigh: 3.3 }], 3);
    table.forEach((out, row) => {
      sim.set('a', { v: row ? 3.3 : 0 });
      run(sim, 1e-6, 3);
      near(sim.v[2], out * 3.3, 1e-6, `${fn} of ${row}:`);
    });
  }
  const three = createSim([src('a', 1, 5), src('b', 2, 5), src('c', 3, 0), { id: 'g', kind: 'gate', fn: 'and', nodes: [1, 2, 3, 4] }], 5);
  run(three, 1e-6, 3);
  near(three.v[4], 0, 1e-6);
  three.set('c', { v: 5 });
  run(three, 1e-6, 3);
  near(three.v[4], 5, 1e-6);
  assert.equal(three.solveDC(), true);                         // and at DC the logic has settled too
  near(three.v[4], 5, 1e-6);
});

test('a gate output drives a load through its 50 Ω', () => {
  const sim = createSim([src('a', 1, 0), { id: 'g', kind: 'gate', fn: 'not', nodes: [1, 2] }, res('load', 2, 0, 450)], 3);
  run(sim, 1e-6, 3);
  near(sim.v[2], 4.5, 1e-6);
  near(sim.currents('g')[1], -0.01, 1e-9);                     // it delivers: out of the element
});

test('an SR latch of two nors holds its state', () => {
  // 1 set, 2 reset, 3 q, 4 not q
  const sim = createSim([src('s', 1, 5), src('r', 2, 0),
    { id: 'q', kind: 'gate', fn: 'nor', nodes: [2, 4, 3] }, { id: 'qn', kind: 'gate', fn: 'nor', nodes: [1, 3, 4] }], 5);
  const q = () => [sim.state('q').high, sim.state('qn').high];
  run(sim, 1e-6, 10);
  assert.deepEqual(q(), [true, false]);
  sim.set('s', { v: 0 });
  run(sim, 1e-6, 50);
  assert.deepEqual(q(), [true, false]);                        // held
  near(sim.v[3], 5, 1e-6);
  sim.set('r', { v: 5 });
  run(sim, 1e-6, 10);
  assert.deepEqual(q(), [false, true]);
  sim.set('r', { v: 0 });
  run(sim, 1e-6, 50);
  assert.deepEqual(q(), [false, true]);
});

test('a ring of three nots oscillates; started out of step, a step a gate, six a round', () => {
  const ring = [{ id: 'a', kind: 'gate', fn: 'not', nodes: [1, 2] }, { id: 'b', kind: 'gate', fn: 'not', nodes: [2, 3] }, { id: 'c', kind: 'gate', fn: 'not', nodes: [3, 1] }];
  const flips = (sim, steps) => {
    let n = 0, was = sim.v[1] > 2.5;
    for (let k = 0; k < steps; k++) { run(sim, 1e-6, 1); const now = sim.v[1] > 2.5; if (now !== was) n++; was = now; }
    return n;
  };
  const plain = createSim(ring, 4);
  assert.ok(flips(plain, 100) >= 30);                          // all three start alike, and stay alike: they flip together
  // held high at one node, then let go: now one edge runs round the ring
  const held = createSim([...ring, src('v', 4, 5), { id: 'hold', kind: 'switch', nodes: [4, 1], closed: true }], 5);
  run(held, 1e-6, 10);
  held.set('hold', { closed: false });
  assert.equal(flips(held, 600), 200);
});

test('a dff with not q on d halves the clock', () => {
  // 1 clk, 2 d and not q, 3 q
  const sim = createSim([src('clk', 1, 5, { wave: 'square', freq: 1000 }), { id: 'ff', kind: 'dff', nodes: [2, 1, 3, 2] }], 4);
  let rises = 0, changes = 0, clk = false, q = sim.state('ff').q;
  assert.equal(q, false);
  for (let k = 0; k < 950; k++) {                              // 9.5 ms: ten rising edges, the first at the start
    run(sim, 1e-5, 1);
    const high = sim.v[1] > 2.5;
    if (high && !clk) rises++;
    clk = high;
    if (sim.state('ff').q !== q) { changes++; q = sim.state('ff').q; near(sim.v[3], q ? 5 : 0, 1e-6); near(sim.v[2], q ? 0 : 5, 1e-6); }
  }
  assert.equal(rises, 10);
  assert.equal(changes, 10);                                   // once a rising edge, never at a falling one
  assert.deepEqual(sim.currents('ff').slice(0, 2), [0, 0]);
});

test('a switch: open nothing flows, closed it does', () => {
  const sim = createSim([src('v', 1, 5), { id: 's', kind: 'switch', nodes: [1, 2] }, res('r', 2, 0, 1000)], 3);
  run(sim, 1e-5, 2);
  assert.deepEqual(sim.state('s'), { closed: false });
  assert.deepEqual(sim.currents('s'), [0, 0]);
  near(sim.v[2], 0, 1e-6);
  near(sim.currents('r')[0], 0, 1e-9);
  sim.set('s', { closed: true });
  near(sim.v[2], 0, 1e-6);                                     // not before the next step
  run(sim, 1e-5, 1);
  assert.deepEqual(sim.state('s'), { closed: true });
  near(sim.currents('s')[0], 0.005, 1e-6);
  near(sim.currents('r')[0], 0.005, 1e-6);
  sim.set('s', { closed: false });
  run(sim, 1e-5, 1);
  near(sim.currents('r')[0], 0, 1e-9);
});

test('a pot: moving pos moves the wiper', () => {
  const sim = createSim([src('v', 1, 10), { id: 'p', kind: 'pot', nodes: [1, 2, 0], r: 10e3 }], 3);
  run(sim, 1e-5, 1);
  near(sim.v[2], 5, 1e-6);
  const [a, w, b] = sim.currents('p');
  near(a, 0.001, 1e-9); near(w, 0, 1e-9); near(b, -0.001, 1e-9);
  sim.set('p', { pos: 0.25 });                                 // a quarter of r between a and the wiper
  run(sim, 1e-5, 1);
  near(sim.v[2], 7.5, 1e-6);
  sim.set('p', { pos: 1 });
  run(sim, 1e-5, 1);
  near(sim.v[2], 0, 1e-4);
  sim.set('p', { pos: 0 });
  run(sim, 1e-5, 1);
  near(sim.v[2], 10, 1e-4);
});

test('set changes a resistance and a source while it runs', () => {
  const sim = createSim([src('v', 1, 10), res('r1', 1, 2, 1000), res('r2', 2, 0, 1000)], 3);
  run(sim, 1e-5, 2);
  near(sim.v[2], 5, 1e-6);
  sim.set('r2', { r: 3000 });
  run(sim, 1e-5, 2);
  near(sim.v[2], 7.5, 1e-6);
  sim.set('v', { v: 4 });
  run(sim, 1e-5, 2);
  near(sim.v[2], 3, 1e-6);
  assert.throws(() => sim.set('nobody', { r: 1 }), /nobody/);
});

test('a floating node does not break the solve', () => {
  // 3 hangs on one resistor, 4 on nothing at all, 5 between two capacitors
  const sim = createSim([src('v', 1, 10), res('r1', 1, 2, 1000), res('r2', 2, 0, 1000), res('hang', 2, 3, 1000),
    { id: 'c1', kind: 'capacitor', nodes: [1, 5], c: 1e-6 }, { id: 'c2', kind: 'capacitor', nodes: [5, 0], c: 1e-6 }], 6);
  assert.equal(sim.solveDC(), true);
  near(sim.v[3], 5, 1e-6);
  near(sim.v[4], 0, 1e-9);
  run(sim, 1e-5, 10);
  near(sim.v[2], 5, 1e-6); near(sim.v[3], 5, 1e-6); near(sim.v[4], 0, 1e-9);
  assert.ok([...sim.v].every(Number.isFinite));
});

test('a circuit with no answer: step says false and nothing has moved', () => {
  const sim = createSim([src('a', 1, 5), src('b', 1, 3), res('r', 1, 0, 1000)], 2);
  assert.equal(sim.step(1e-5), false);
  assert.equal(sim.solveDC(), false);
  assert.equal(sim.time, 0);
  assert.ok([...sim.v].every((x) => x === 0));
  // with a diode in it, it is tried in smaller steps first: still false, still nothing moved
  const curved = createSim([src('a', 1, 5), src('b', 1, 3), res('r', 1, 2, 1000), { id: 'd', kind: 'diode', nodes: [2, 0] },
    { id: 'c', kind: 'capacitor', nodes: [2, 0], c: 1e-6, v0: 0.3 }], 3);
  assert.equal(curved.step(1e-5), false);
  assert.equal(curved.time, 0);
  assert.ok([...curved.v].every((x) => x === 0));
  assert.deepEqual(curved.currents('d'), [0, 0]);
  const ok = createSim([src('a', 1, 5), res('r', 1, 0, 1000)], 2);
  assert.equal(ok.step(0), false);                             // no time, no step
  assert.equal(ok.step(NaN), false);
  assert.equal(ok.time, 0);
});

test('an unknown kind throws, by its name and the id', () => {
  assert.throws(() => createSim([{ id: 'x7', kind: 'memristor', nodes: [1, 0] }], 2), /memristor.*x7/);
  assert.throws(() => createSim([{ id: 'g1', kind: 'gate', fn: 'maybe', nodes: [1, 2] }], 3), /maybe.*g1/);
  assert.throws(() => createSim([{ id: 'r1', kind: 'resistor', nodes: [1, 9], r: 1 }], 2), /r1/);
  assert.throws(() => createSim([{ id: 'q1', kind: 'npn', nodes: [1, 0] }], 2), /q1/);
});

test('the elements given are not changed', () => {
  const parts = [src('v', 1, 10), res('r', 1, 0, 1000)];
  const before = JSON.stringify(parts);
  const sim = createSim(parts, 2);
  sim.set('r', { r: 5 });
  run(sim, 1e-5, 1);
  assert.equal(JSON.stringify(parts), before);
});

test('speed: a chain of 200 resistors and capacitors does 2000 steps well under 2 s', () => {
  const parts = [src('v', 1, 5)];
  for (let k = 1; k <= 200; k++) parts.push(res(`r${k}`, k, k + 1, 100), { id: `c${k}`, kind: 'capacitor', nodes: [k + 1, 0], c: 1e-9 });
  const sim = createSim(parts, 202);
  const t0 = performance.now();
  run(sim, 1e-6, 2000);
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
  assert.ok(sim.v[2] > 4.9 && sim.v[201] > 0 && sim.v[201] < 5);
});

test('speed: a hundred LEDs, each with its resistor, 500 steps under 2 s', () => {
  const parts = [src('v', 1, 5, { wave: 'sine', freq: 1000, offset: 0 })];
  for (let k = 0; k < 100; k++) parts.push(res(`r${k}`, 1, k + 2, 150), { id: `d${k}`, kind: 'led', nodes: [k + 2, 0] });
  const sim = createSim(parts, 102);
  const t0 = performance.now();
  run(sim, 1e-5, 500);
  const ms = performance.now() - t0;
  assert.ok(ms < 2000, `${ms.toFixed(0)} ms`);
});
