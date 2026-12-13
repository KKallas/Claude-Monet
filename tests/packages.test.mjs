// What stands on a footprint (canvas/packages.js): a chip between its caps, a SOIC on its legs, pins and wires through
// the board, and the solder on each pad. The footprints are as monet/footprints.py makes them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { packageOf, ringBox, ringRound, ringOfPad, RING } from '../canvas/packages.js';

const made = JSON.parse(execFileSync('uv', ['run', 'python', '-c',
  'import json; from monet import footprints as f; print(json.dumps({n: f.footprint(n) for n in ["R0805", "SOT23", "SOIC8", "DIP8", "AXIAL10", "HDR1x2", "LED5"]}))'], { encoding: 'utf8', cwd: new URL('..', import.meta.url) }));
const inBox = (p, b) => Math.abs(p[0] - b.at[0]) <= b.size[0] / 2 + 1e-6 && Math.abs(p[1] - b.at[1]) <= b.size[1] / 2 + 1e-6;

test('a ring of a box and a ring of a circle have their points in the same places, against the clock', () => {
  const box = ringBox(1, 2, 3, 0.5), round = ringRound(1, 2, 1);
  assert.equal(box.length, RING); assert.equal(round.length, RING);
  assert.deepEqual(box[0], [4, 2.5]); assert.deepEqual(box[RING / 4], [-2, 2.5]); assert.deepEqual(box[RING / 2], [-2, 1.5]);
  for (const ring of [box, round]) {      // the area by the shoelace: positive against the clock
    const area = ring.reduce((s, p, i) => { const q = ring[(i + 1) % RING]; return s + (p[0] * q[1] - q[0] * p[1]) / 2; }, 0);
    assert.ok(area > 0);
  }
  for (let i = 0; i < RING; i++) assert.ok(Math.sign(box[i][0] - 1) * Math.sign(round[i][0] - 1) >= 0 && Math.sign(box[i][1] - 2) * Math.sign(round[i][1] - 2) >= 0, `point ${i} on the same side`);
  // a pad turned a quarter: its ring turned with it
  const turned = ringOfPad({ at: [0, 0], size: [2, 1], rot: 90 });
  assert.ok(Math.max(...turned.map((p) => Math.abs(p[0]))) < 0.51 && Math.max(...turned.map((p) => Math.abs(p[1]))) > 0.99);
});

test('a chip is a body between two metal caps, each soldered to its pad', () => {
  const pack = packageOf(made.R0805);
  assert.equal(pack.kind, 'chip');
  assert.equal(pack.metal.length, 2); assert.equal(pack.solder.length, 2); assert.equal(pack.pins.length, 0);
  assert.deepEqual(pack.body.size, [2, 1.25, 0.5]);
  for (const cap of pack.metal) {      // a cap is as high as the body and at its end, over its pad
    assert.ok(Math.abs(cap.size[2] - 0.5) < 0.02 && Math.abs(Math.abs(cap.at[0]) - 0.78) < 0.05, JSON.stringify(cap));
    assert.ok(inBox(cap.at, { at: made.R0805.pads[cap.at[0] < 0 ? '1' : '2'].at, size: made.R0805.pads['1'].size }));
  }
  for (const s of pack.solder) { assert.equal(s.base.length, RING); assert.equal(s.top.length, RING); assert.ok(s.h > 0.2 && s.h < 0.5 && !s.far); }
  // the solder's foot is the pad's outline: it reaches past the end of the body (the toe)
  assert.ok(Math.max(...pack.solder.flatMap((s) => s.base.map((p) => Math.abs(p[0])))) > 1.4);
});

test('a SOT23 and a SOIC stand on bent legs: out of the wall, down, a foot on the pad', () => {
  for (const [name, n] of [['SOT23', 3], ['SOIC8', 8]]) {
    const fp = made[name], pack = packageOf(fp);
    assert.equal(pack.kind, 'legs');
    assert.equal(pack.metal.length, n * 3); assert.equal(pack.solder.length, n);
    assert.ok(pack.body.at[2] - pack.body.size[2] / 2 > 0.05, 'the body stands off the board');
    Object.values(fp.pads).forEach((pad, i) => {
      const [shoulder, drop, foot] = pack.metal.slice(i * 3, i * 3 + 3);
      assert.ok(inBox(foot.at, pad) && Math.abs(foot.at[2] - foot.size[2] / 2) < 2e-3, `${name} pad ${i + 1}: the foot lies on its pad`);
      assert.ok(Math.abs(shoulder.at[2] - fp.body.size[2] / 2) < 2e-3, 'the leg leaves the body at half its height');
      assert.ok(Math.abs(drop.at[2] + drop.size[2] / 2 - shoulder.at[2]) < 2e-3, 'the drop reaches the shoulder');
    });
  }
});

test('a pin under the body goes straight through the board; a wire beside it is bent down into its hole', () => {
  const header = packageOf(made.HDR1x2);
  assert.equal(header.kind, 'through');
  assert.equal(header.pins.length, 2); assert.equal(header.wires.length, 0);
  assert.equal(header.solder.filter((s) => s.far).length, 2); assert.equal(header.solder.filter((s) => !s.far).length, 0);
  for (const pin of header.pins) assert.ok(pin.r < 0.4 && pin.r > 0.2 && pin.up > 0);
  // a DIP's legs leave its walls and bend down, as they do
  const dip = packageOf(made.DIP8);
  assert.equal(dip.pins.length, 8); assert.equal(dip.wires.length, 8);
  const axial = packageOf(made.AXIAL10);
  assert.equal(axial.pins.length, 2); assert.equal(axial.wires.length, 2); assert.equal(axial.balls.length, 2);
  for (const w of axial.wires) { assert.equal(w.a[2], w.b[2]); assert.ok(Math.abs(w.b[0]) === 5.08 && Math.abs(w.a[0]) < 3.2); }
  assert.equal(axial.solder.filter((s) => s.far).length, 2); assert.equal(axial.solder.filter((s) => !s.far).length, 2);
  // the solder on the far side is a cone: from the pad's edge up the pin
  const cone = axial.solder.find((s) => s.far);
  assert.ok(cone.h >= 0.3 && cone.h <= 1 && Math.hypot(cone.top[0][0] - 5.08 * Math.sign(cone.top[0][0]), cone.top[0][1]) < 0.35);
});

test('a footprint that says nothing of a body has nothing standing on it', () => {
  assert.equal(packageOf({ pads: { 1: { at: [0, 0], size: [1, 1] } } }), null);
  assert.equal(packageOf(null), null);
});
