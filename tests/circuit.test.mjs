// node --test tests/circuit.test.mjs   (a circuit's netlist as the canvas works it out, held against the server's:
// tests/netlist.json is written by monet/circuit.py; what the simulator is given; the current in each wire)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { elements, netlist, parseValue, railVolts, sourceValue, wireFlow } from '../canvas/circuit.js';
import { createSim } from '../canvas/sim.js';

const here = new URL('.', import.meta.url);
const library = JSON.parse(readFileSync(new URL('../canvas/symbols.json', here))).kinds;
const cases = JSON.parse(readFileSync(new URL('./netlist.json', here)));

test('values as they are written on parts', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) <= Math.abs(b) * 1e-9, `${a} is not ${b}`);
  near(parseValue('10k'), 1e4); near(parseValue('4k7'), 4700); near(parseValue('100n'), 1e-7); near(parseValue('4.7uF'), 4.7e-6);
  near(parseValue('2R2'), 2.2); near(parseValue('49.9R'), 49.9); near(parseValue('1M'), 1e6); near(parseValue('22p'), 22e-12);
  near(parseValue('2.2µH'), 2.2e-6); near(parseValue('33'), 33); near(parseValue('5V'), 5); near(parseValue('10m'), 0.01);
  assert.equal(parseValue('BC547'), null);
  assert.equal(railVolts('+5V'), 5); assert.equal(railVolts('3V3'), 3.3); assert.equal(railVolts('-12V'), -12); assert.equal(railVolts('1V8A'), 1.8);
  assert.equal(railVolts('VCC'), null);
  assert.deepEqual(sourceValue('5V 1kHz 30%'), { v: 5, freq: 1000, duty: 0.3 });
});

for (const [name, c] of Object.entries(cases)) {
  test(`the netlist is the server's: ${name}`, () => {
    const net = netlist(c.circuit, library);
    assert.deepEqual(net.nets, c.nets);
    assert.deepEqual(net.shorts, c.shorts);
    assert.deepEqual(net.single, c.single);
    assert.deepEqual(net.loose, c.loose);
  });
}

const divider = cases['a divider: pins that touch, a wire, a tee and a crossing'].circuit;

test('a divider simulated: 10 V over 1 k and 3 k', () => {
  const made = elements(divider, library);
  assert.equal(made.ground, 'GND');
  assert.deepEqual(made.elements.map((e) => e.kind).sort(), ['resistor', 'resistor', 'resistor', 'vsource']);
  const sim = createSim(made.elements, made.nodeCount);
  assert.ok(sim.step(1e-5));
  assert.ok(Math.abs(sim.v[made.nodeOf.MID] - 7.5) < 1e-6);
  assert.ok(Math.abs(sim.currents('R1')[0] - 2.5e-3) < 1e-9);
});

test('the current in each stretch of wire: what a pin feeds in runs to where it is taken', () => {
  const made = elements(divider, library);
  const sim = createSim(made.elements, made.nodeCount);
  sim.step(1e-5);
  const flow = wireFlow(divider, library, made.net, 1);
  // a pin feeds its net what its part takes out of it, the other way round
  const amps = flow.flow((pid) => { const [ref, pin] = pid.split('.'); const of = made.of[ref]; const k = of?.pins.indexOf(pin); return of?.id && k >= 0 ? -sim.currents(of.id)[k] : 0; });
  const piece = (x1, y1, x2, y2) => flow.pieces.findIndex((p) => (p[0] === x1 && p[1] === y1 && p[2] === x2 && p[3] === y2) || (p[0] === x2 && p[1] === y2 && p[2] === x1 && p[3] === y1));
  // the ground wire from R2 back to the source carries the 2.5 mA of the divider
  const back = piece(0, -7.62, 10.16, -7.62);
  assert.ok(back >= 0);
  assert.ok(Math.abs(Math.abs(amps[back]) - 2.5e-3) < 1e-8, `${amps[back]}`);
  // nothing runs in the wire to R3, whose other end hangs free, nor in the wire that only crosses
  const stub = piece(12.7, 5.08, 12.7, 2.54);
  assert.ok(Math.abs(amps[stub]) < 1e-9);
});

test('a rail is one source however many of its symbols are drawn; a ground is node 0; an input drives its net', () => {
  const c = { parts: { P1: { kind: 'rail', value: '+5V', at: [0, 5.08] }, P2: { kind: 'rail', value: '+5V', at: [20, 5.08] },
    R1: { kind: 'resistor', value: '1k', at: [0, 0], rot: 90 }, G1: { kind: 'ground', at: [0, -5.08] },
    IN1: { kind: 'input', at: [30, 0], closed: true }, U1: { kind: 'not', at: [40.16, 0] } }, wires: [], labels: [] };
  const made = elements(c, library);
  assert.equal(made.elements.filter((e) => e.id === 'rail:+5V').length, 1);
  const sim = createSim(made.elements, made.nodeCount);
  for (let i = 0; i < 5; i++) sim.step(1e-5);
  assert.ok(Math.abs(sim.currents('R1')[0]) > 4.9e-3);
  assert.equal(sim.state('U1').high, false);      // its input is high
});
