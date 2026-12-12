// A circuit a time step on: modified nodal analysis, as in the core of Falstad's circuit simulator and of SPICE.
// Every element adds to one set of straight-line equations: a conductance between two nodes, a current into a node,
// or a row of its own where it fixes a voltage. What is curved (diodes, transistors) is made straight about the last
// guess and solved again until it stays (Newton). Capacitors and inductors go by backward Euler: stable, and this is
// for teaching circuits, not for precision. No imports and no DOM, so it runs in the browser and in node.
//
// The unknowns: x[k] is the voltage of node k (x[0] is ground, its row says 0), and after the nodes one current for
// each row an element asked for. A current is always counted from the node into the element.
//
// Two things are there so that circuits which feed themselves (a multivibrator, a latch of transistors) turn over:
// a step Newton cannot settle is gone in smaller steps (`step`), and a transistor has a little capacitance (`held`).
// Logic is ideal and reads the step before, so a gate is one step late; see `drive`.

const VT = 0.025865;   // the thermal voltage kT/q at 300 K
const SHORT = 1e-3;    // ohms: a closed switch, an inductor at DC, the least one side of a pot can be
const ROUT = 50;       // ohms: behind every logic output
const TOP = 80;        // an exponent stops here and goes on as a straight line, so nothing overflows
const TRIES = 100;     // solves a step may take before it gives up
const IZ = 5e-3;       // amps: a zener drops its vz at this current
const CJ = 1e-11;      // farads: across the junctions of a transistor, about what a small one has (see `held`)
const SUBSTEPS = 5000; // smaller steps one step may be gone in

const pair = (i, c) => { i[0] = c; i[1] = 0 - c; };   // 0 - c: no current is 0, never -0
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** e^u and its slope, as [value, slope] in `E`: one array for all, since this runs for every junction in every solve. */
const E = [0, 0];
function exp(u) {
  const top = Math.exp(Math.min(u, TOP));
  E[0] = u > TOP ? top * (1 + u - TOP) : top;
  E[1] = top;
}

/**
 * SPICE's pnjlim: a junction's voltage may not run ahead of the exponential. Newton's straight line through a diode
 * that hardly conducts lands volts too far, where e^(v/vt) is astronomical; so a big step up is cut to a logarithm.
 */
function pnjlim(vnew, vold, vt, vcrit, S) {
  if (vnew <= vcrit || Math.abs(vnew - vold) <= 2 * vt) return vnew;
  S.limited = true;
  if (vold <= 0) return vt * Math.log(vnew / vt);
  const arg = 1 + (vnew - vold) / vt;
  return arg > 0 ? vold + vt * Math.log(arg) : vcrit;
}

/** A FET has no exponential, but its kinks can throw Newton back and forth: half a volt a solve, as Falstad does. */
function creep(vnew, vold, S) {
  if (Math.abs(vnew - vold) <= 0.5) return vnew;
  S.limited = true;
  return vold + Math.sign(vnew - vold) * 0.5;
}

/**
 * The little capacitance every real transistor has from its control terminal to the other two (terminals as node
 * differences a - b, `was` what it was a step ago). It is far too small to be seen at a teaching circuit's time step,
 * and it is what lets a circuit that feeds itself turn over: without it a multivibrator's flip is a jump with no way
 * across, and Newton strays about where the old answer went missing. With it the flip takes nanoseconds, and a step
 * gone in small enough steps (see `step`) follows it. Its own current is left out of `currents`: a gate takes none.
 */
const held = (S, a, b, was, rhs) => {
  if (!S.dt) return;
  if (rhs) S.through(a, b, -CJ / S.dt * was); else S.g(a, b, CJ / S.dt);
};

const vcrit = (is, nvt) => nvt * Math.log(nvt / (Math.SQRT2 * is));

function wave(p, t) {
  const { v, offset = 0, freq = 1000, duty = 0.5, phase = 0 } = p;
  if (p.wave === 'sine') return offset + v * Math.sin(2 * Math.PI * freq * t + phase);
  if (p.wave !== 'square') return v;
  const turn = freq * t + phase / (2 * Math.PI) + 1e-9;   // a hair on, so an edge is not missed by the rounding of t
  return offset + (turn - Math.floor(turn) < duty ? v : 0);
}

/**
 * A diode and what is like one. `model(p)` gives { is, nvt } and for a zener `zoff`: in reverse a second diode
 * conducts, its curve shifted so that it passes IZ at vz.
 */
function diode(p, [a, k], S, model) {
  let m = model(p), kept = 0, at = 0, now = 0, g = 0;   // kept: across it after the last step; at: where it was last made straight
  const flow = (v) => {
    exp(v / m.nvt);
    let i = m.is * (E[0] - 1);
    g = m.is / m.nvt * E[1];
    if (m.zoff !== undefined) {
      exp((-v - m.zoff) / VT);
      i -= m.is * E[0];
      g += m.is / VT * E[1];
    }
    return i;
  };
  const limit = (v) => (m.zoff !== undefined && v < 0
    ? -(pnjlim(-v - m.zoff, -at - m.zoff, VT, m.vcrit, S) + m.zoff)
    : pnjlim(v, at, m.nvt, m.vcrit, S));
  return {
    start: () => { m = model(p); at = kept; },
    load: (x) => {
      at = limit(x[a] - x[k]);
      const i = flow(at);
      S.g(a, k, g + S.gmin);
      S.through(a, k, i - g * at);
    },
    commit: (x, i) => { kept = x[a] - x[k]; now = flow(kept) + S.gmin * kept; pair(i, now); },
    save: () => [kept, now], restore: (s) => { [kept, now] = s; },
    current: () => now,
  };
}

const plain = (p) => { const is = p.is ?? 1e-14, nvt = (p.n ?? 1) * VT; return { is, nvt, vcrit: vcrit(is, nvt) }; };

/** Ebers-Moll in its transport form; `sign` is 1 for an npn and -1 for a pnp, which is the same with every voltage and current turned. */
function bjt(p, [b, c, e], S, sign) {
  const br = 1;                                      // reverse beta
  let is, bf, crit, keptE = 0, keptC = 0, atE = 0, atC = 0;
  let ib, ic, bE, bC, cE, cC;                        // into base and collector, and their slopes by vbe and vbc
  const flow = (vbe, vbc) => {
    exp(vbe / VT);
    const f = is * (E[0] - 1), gf = is / VT * E[1];
    exp(vbc / VT);
    const r = is * (E[0] - 1), gr = is / VT * E[1];
    ib = f / bf + r / br; bE = gf / bf; bC = gr / br;
    ic = f - r * (1 + 1 / br); cE = gf; cC = -gr * (1 + 1 / br);
  };
  return {
    matrix: () => { held(S, b, e); held(S, b, c); },
    rhs: () => { held(S, b, e, sign * keptE, true); held(S, b, c, sign * keptC, true); },
    start: () => { is = p.is ?? 1e-14; bf = p.beta ?? 100; crit = vcrit(is, VT); atE = keptE; atC = keptC; },
    load: (x) => {
      atE = pnjlim(sign * (x[b] - x[e]), atE, VT, crit, S);
      atC = pnjlim(sign * (x[b] - x[c]), atC, VT, crit, S);
      flow(atE, atC);
      S.add(b, b, bE + bC); S.add(b, e, -bE); S.add(b, c, -bC);
      S.add(c, b, cE + cC); S.add(c, e, -cE); S.add(c, c, -cC);
      S.add(e, b, -(bE + bC + cE + cC)); S.add(e, e, bE + cE); S.add(e, c, bC + cC);   // what goes in at two comes out at the third
      const ib0 = sign * (ib - bE * atE - bC * atC), ic0 = sign * (ic - cE * atE - cC * atC);
      S.leave(b, ib0); S.leave(c, ic0); S.leave(e, -ib0 - ic0);
      S.g(b, e, S.gmin); S.g(b, c, S.gmin);
    },
    commit: (x, i) => {
      keptE = sign * (x[b] - x[e]); keptC = sign * (x[b] - x[c]);
      flow(keptE, keptC);
      i[0] = sign * ib; i[1] = sign * ic; i[2] = -i[0] - i[1];
    },
    save: () => [keptE, keptC], restore: (s) => { [keptE, keptC] = s; },
  };
}

/** The square law, drain and source changing places when vds turns; `sign` is 1 for an nmos and -1 for a pmos. */
function mosfet(p, [gate, d, s], S, sign) {
  let keptG = 0, keptD = 0, atG = 0, atD = 0;        // vgs and vds
  let id, gm, gds;                                   // drain to source, and its slopes by vgs and vds
  const forward = (vgs, vds) => {
    const k = p.k ?? 0.5, over = vgs - (p.vt ?? 1.5);
    if (over <= 0) { id = 0; gm = 0; gds = 0; }
    else if (vds < over) { id = k * (over * vds - vds * vds / 2); gm = k * vds; gds = k * (over - vds); }
    else { id = k / 2 * over * over; gm = k * over; gds = 0; }
  };
  const flow = (vgs, vds) => {
    if (vds >= 0) return forward(vgs, vds);
    forward(vgs - vds, -vds);                        // the drain is the source now
    id = -id; gds += gm; gm = -gm;
  };
  return {
    matrix: () => { held(S, gate, s); held(S, gate, d); },
    rhs: () => { held(S, gate, s, sign * keptG, true); held(S, gate, d, sign * (keptG - keptD), true); },
    start: () => { atG = keptG; atD = keptD; },
    load: (x) => {
      atG = creep(sign * (x[gate] - x[s]), atG, S);
      atD = creep(sign * (x[d] - x[s]), atD, S);
      flow(atG, atD);
      S.add(d, gate, gm); S.add(d, d, gds); S.add(d, s, -gm - gds);
      S.add(s, gate, -gm); S.add(s, d, -gds); S.add(s, s, gm + gds);
      S.through(d, s, sign * (id - gm * atG - gds * atD));
      S.g(d, s, S.gmin);
    },
    commit: (x, i) => {
      keptG = sign * (x[gate] - x[s]); keptD = sign * (x[d] - x[s]);
      flow(keptG, keptD);
      i[0] = 0; i[1] = sign * id; i[2] = 0 - i[1];
    },
    save: () => [keptG, keptD], restore: (s) => { [keptG, keptD] = s; },
  };
}

const LOGIC = {
  and: (ins) => ins.every(Boolean), nand: (ins) => !ins.every(Boolean),
  or: (ins) => ins.some(Boolean), nor: (ins) => !ins.some(Boolean),
  xor: (ins) => ins.filter(Boolean).length % 2 === 1,
  not: (ins) => !ins[0], buf: (ins) => ins[0],
};
const vhigh = (p) => p.vhigh ?? 5;
const threshold = (p) => p.threshold ?? vhigh(p) / 2;

/**
 * A logic output: 0 or vhigh behind ROUT, written as a conductance to ground beside a current, so it needs no row of
 * its own. What it drives to was read from the step before: that makes the matrix the same every step (fast), gives
 * every gate one step of delay, and lets latches and rings feed themselves.
 */
const drive = (S, node, high, p) => S.leave(node, -(high ? vhigh(p) : 0) / ROUT);
const driven = (x, node, high, p) => (x[node] - (high ? vhigh(p) : 0)) / ROUT;

/** kind → (params, nodes, S) → what the solver calls; every method is optional (see createSim). */
const KINDS = {
  resistor(p, [a, b], S) {
    const g = () => 1 / Math.max(p.r, 1e-6);
    return { matrix: () => S.g(a, b, g()), commit: (x, i) => pair(i, (x[a] - x[b]) * g()) };
  },

  /** Backward Euler: i = C/dt (v - v before), a conductance beside a current. At DC it is not there. */
  capacitor(p, [a, b], S) {
    let v = p.v0 ?? 0;
    return {
      matrix: () => { if (S.dt) S.g(a, b, p.c / S.dt); },
      rhs: () => { if (S.dt) S.through(a, b, -p.c / S.dt * v); },
      commit: (x, i) => { const now = x[a] - x[b]; pair(i, S.dt ? p.c / S.dt * (now - v) : 0); v = now; },
      set: (q) => { if (q.v0 !== undefined) v = q.v0; },
      save: () => v, restore: (s) => { v = s; },
    };
  },

  /** Backward Euler: i = i before + dt/L v, a conductance beside a current too, so loops of inductors solve. At DC a short. */
  inductor(p, [a, b], S) {
    let i0 = p.i0 ?? 0;
    const g = () => (S.dt ? S.dt / p.l : 1 / SHORT);
    return {
      matrix: () => S.g(a, b, g()),
      rhs: () => { if (S.dt) S.through(a, b, i0); },
      commit: (x, i) => { i0 = (S.dt ? i0 : 0) + g() * (x[a] - x[b]); pair(i, i0); },
      set: (q) => { if (q.i0 !== undefined) i0 = q.i0; },
      save: () => i0, restore: (s) => { i0 = s; },
    };
  },

  /** A row of its own: v plus - v minus - r i = v(t), with i the current into the plus node (negative when it delivers). */
  vsource(p, [a, b], S) {
    const j = S.row();
    return {
      matrix: () => { S.add(a, j, 1); S.add(b, j, -1); S.add(j, a, 1); S.add(j, b, -1); S.add(j, j, -(p.r ?? 0)); },
      rhs: () => S.fix(j, wave(p, S.t)),
      commit: (x, i) => pair(i, x[j]),
    };
  },

  isource: (p, [a, b], S) => ({ rhs: () => S.through(a, b, p.i), commit: (x, i) => pair(i, p.i) }),

  switch: (p, [a, b], S) => ({
    matrix: () => { if (p.closed) S.g(a, b, 1 / SHORT); },
    commit: (x, i) => pair(i, p.closed ? (x[a] - x[b]) / SHORT : 0),
    state: () => ({ closed: !!p.closed }),
  }),

  pot(p, [a, w, b], S) {
    const g = (part) => 1 / Math.max(p.r * part, SHORT);
    const pos = () => clamp(p.pos ?? 0.5, 0, 1);
    return {
      matrix: () => { S.g(a, w, g(pos())); S.g(w, b, g(1 - pos())); },
      commit: (x, i) => { i[0] = (x[a] - x[w]) * g(pos()); i[2] = (x[b] - x[w]) * g(1 - pos()); i[1] = -i[0] - i[2]; },
    };
  },

  diode: (p, nodes, S) => diode(p, nodes, S, plain),

  /** A diode with n = 2 whose saturation current makes it drop vf at if. */
  led(p, nodes, S) {
    const rated = () => p.if ?? 0.02;
    const d = diode(p, nodes, S, () => {
      const nvt = 2 * VT, is = rated() / (Math.exp((p.vf ?? 2) / nvt) - 1);
      return { is, nvt, vcrit: vcrit(is, nvt) };
    });
    return { ...d, state: () => ({ on: clamp(d.current() / rated(), 0, 1) }) };
  },

  zener: (p, nodes, S) => diode(p, nodes, S, () => {
    const is = 1e-14;
    return { is, nvt: VT, vcrit: vcrit(is, VT), zoff: (p.vz ?? 5.1) - VT * Math.log(IZ / is) };
  }),

  npn: (p, nodes, S) => bjt(p, nodes, S, 1),
  pnp: (p, nodes, S) => bjt(p, nodes, S, -1),
  nmos: (p, nodes, S) => mosfet(p, nodes, S, 1),
  pmos: (p, nodes, S) => mosfet(p, nodes, S, -1),

  /**
   * Three straight pieces: out = gain (v+ - v-) between the rails, and a rail beyond. It is solved in one piece and
   * then asked whether the answer belongs there (`check`); a piece that does not fit is changed and the step solved
   * again. Newton on the bend itself would jump from rail to rail for ever. A rail is left only by an answer that has
   * settled; the middle piece already by a guess on the way (`early`), or where what it drives has no gain yet (two
   * transistors both still off) its output runs to hundreds of kilovolts and Newton with it. One trap is left: with
   * positive feedback (a Schmitt trigger) the middle piece has an answer of its own, the balance no real op-amp stays
   * on, and it points back at the rail just left. Then the other rail is the one.
   */
  opamp(p, [plus, minus, out], S) {
    const j = S.row();
    const gain = () => p.gain ?? 1e5, hi = () => p.vmax ?? 15, lo = () => p.vmin ?? -15;
    let region = 0, kept = 0, left = 0;              // -1 at vmin, 0 between, 1 at vmax; the rail just left
    return {
      matrix: () => {
        S.add(out, j, 1); S.add(j, out, 1);
        if (!region) { S.add(j, plus, -gain()); S.add(j, minus, gain()); }
      },
      rhs: () => { if (region) S.fix(j, region > 0 ? hi() : lo()); },
      start: () => { kept = region; left = 0; },
      undo: () => { region = kept; },
      check: (x, early) => {
        const want = gain() * (x[plus] - x[minus]), was = region, slack = 1e-9 * (1 + Math.abs(want));
        if (region) {
          if (!early && (region > 0 ? want < hi() - slack : want > lo() + slack)) { left = region; region = 0; }
        } else if (!region && (want > hi() + slack || want < lo() - slack)) {
          const to = want > hi() ? 1 : -1;
          region = to === left ? -to : to;
          left = 0;
        }
        return region !== was;
      },
      commit: (x, i) => { i[0] = 0; i[1] = 0; i[2] = x[j]; },
      save: () => region, restore: (s) => { region = s; },
    };
  },

  gate(p, nodes, S, id) {
    if (!LOGIC[p.fn]) throw new Error(`unknown gate fn "${p.fn}" (element "${id}")`);
    const ins = nodes.slice(0, -1), out = nodes[nodes.length - 1];
    let high = false, next = false;
    return {
      matrix: () => S.g(out, 0, 1 / ROUT),
      rhs: (v) => {
        const fn = LOGIC[p.fn], level = threshold(p);
        next = fn ? !!fn(ins.map((k) => v[k] > level)) : high;
        drive(S, out, next, p);
      },
      commit: (x, i) => { const changed = next !== high; high = next; i.fill(0); i[ins.length] = driven(x, out, high, p); return changed; },
      save: () => high, restore: (s) => { high = s; },
      state: () => ({ high }),
    };
  },

  /** Takes d on the rising edge of clk; at DC there is no edge, only the level to tell the next edge by. */
  dff(p, [d, clk, q, qn], S) {
    let is = false, was = false, next = false, level = false;
    return {
      matrix: () => { S.g(q, 0, 1 / ROUT); S.g(qn, 0, 1 / ROUT); },
      rhs: (v) => {
        level = v[clk] > threshold(p);
        next = S.dt && level && !was ? v[d] > threshold(p) : is;
        drive(S, q, next, p); drive(S, qn, !next, p);
      },
      commit: (x, i) => {
        const changed = next !== is;
        is = next; was = level;
        i[0] = 0; i[1] = 0; i[2] = driven(x, q, is, p); i[3] = driven(x, qn, !is, p);
        return changed;
      },
      save: () => [is, was], restore: (s) => { [is, was] = s; },
      state: () => ({ q: is }),
    };
  },
};

const PINS = { pot: 3, npn: 3, pnp: 3, nmos: 3, pmos: 3, opamp: 3, dff: 4 };   // the rest have two; a gate its inputs and one

/**
 * A circuit ready to run. Nodes are integers, 0 the ground; `elements` are { id, kind, nodes, ...params }.
 * Returns { time, v, step(dt), solveDC(), currents(id), set(id, params), state(id) }.
 *
 * What an element may give the solver:
 *   matrix()       its part of the matrix that holds from step to step (until dt or a `set` changes it)
 *   rhs(v)         its part of the right side for this step; v is the solution of the step before
 *   load(x)        a curved element: matrix and right side made straight about the guess x
 *   start()        before a step is solved; undo() when it failed
 *   check(x, early)   an element in straight pieces: true when x asks for another piece; early: x is a guess on the way
 *   commit(x, i)   the step is taken: remember what the next needs, write the currents into i
 *   save(), restore(s)   what it remembers from step to step, to go back to when a step in smaller steps fails half way
 */
export function createSim(elements, nodeCount, opts = {}) {
  const gmin = opts.gmin ?? 1e-12;
  let m = nodeCount, time = 0;
  const S = {
    dt: 0, t: 0, gmin, limited: false, A: null, b: null,
    row: () => m++,
    add(i, j, x) { if (i && j) S.A[i * m + j] += x; },                  // ground has no row and no column
    g(a, b, g) { S.add(a, a, g); S.add(b, b, g); S.add(a, b, -g); S.add(b, a, -g); },
    leave(a, i) { if (a) S.b[a] -= i; },                                 // a current that leaves node a for the element
    through(a, b, i) { if (a) S.b[a] -= i; if (b) S.b[b] += i; },        // from a through the element to b
    fix(j, v) { S.b[j] += v; },
  };

  const byId = new Map();
  const parts = elements.map(({ id, kind, nodes, ...params }) => {
    if (!Object.hasOwn(KINDS, kind)) throw new Error(`unknown kind "${kind}" (element "${id}")`);
    const pins = PINS[kind] ?? 2;
    if (!Array.isArray(nodes) || (kind === 'gate' ? nodes.length < 2 : nodes.length !== pins)
      || nodes.some((k) => !Number.isInteger(k) || k < 0 || k >= nodeCount)) {
      throw new Error(`${kind} "${id}" has nodes ${JSON.stringify(nodes)}: ${kind === 'gate' ? 'two or more' : pins} of 0 … ${nodeCount - 1} are needed`);
    }
    const e = KINDS[kind](params, nodes, S, id);
    e.p = params;
    e.i = new Array(nodes.length).fill(0);
    byId.set(id, e);
    return e;
  });
  const curved = parts.filter((e) => e.load), pieced = parts.filter((e) => e.check);
  const element = (id) => {
    const e = byId.get(id);
    if (!e) throw new Error(`no element "${id}"`);
    return e;
  };

  const lin = new Float64Array(m * m);     // what holds from step to step
  const A = new Float64Array(m * m);       // lin and the curved elements, then its own LU
  const perm = new Int32Array(m);
  const b0 = new Float64Array(m);          // the right side without the curved elements
  const x = new Float64Array(m), xn = new Float64Array(m), kept = new Float64Array(m);
  let dirty = true, ready = false, last = -1, tries = 0;

  function refill() {
    lin.fill(0);
    lin[0] = 1;
    for (let k = 1; k < nodeCount; k++) lin[k * m + k] = gmin;
    S.A = lin;
    for (const e of parts) e.matrix?.();
    dirty = false;
    ready = false;
  }

  /** A into L and U in place, rows changed for the largest pivot; false when it is singular. */
  function factor() {
    for (let k = 0; k < m; k++) {
      let p = k, big = Math.abs(A[k * m + k]);
      for (let i = k + 1; i < m; i++) {
        const a = Math.abs(A[i * m + k]);
        if (a > big) { big = a; p = i; }
      }
      if (!(big > 1e-300)) return false;   // nothing to divide by; a NaN ends here too
      perm[k] = p;
      if (p !== k) for (let j = 0, r = k * m, q = p * m; j < m; j++) { const t = A[r + j]; A[r + j] = A[q + j]; A[q + j] = t; }
      const pivot = A[k * m + k];
      for (let i = k + 1; i < m; i++) {
        const f = A[i * m + k] / pivot;
        if (f === 0) continue;             // most of a circuit's matrix is empty: this is what makes it quick
        A[i * m + k] = f;
        for (let j = k + 1, r = i * m, q = k * m; j < m; j++) A[r + j] -= f * A[q + j];
      }
    }
    return true;
  }

  /** The right side y into the solution, by the LU in A; false when it is not numbers. */
  function substitute(y) {
    for (let k = 0; k < m; k++) { const p = perm[k]; if (p !== k) { const t = y[k]; y[k] = y[p]; y[p] = t; } }
    for (let i = 1; i < m; i++) {
      let sum = y[i];
      for (let j = 0, r = i * m; j < i; j++) sum -= A[r + j] * y[j];
      y[i] = sum;
    }
    for (let i = m - 1; i >= 0; i--) {
      let sum = y[i];
      for (let j = i + 1, r = i * m; j < m; j++) sum -= A[r + j] * y[j];
      y[i] = sum / A[i * m + i];
    }
    for (let k = 0; k < m; k++) if (!Number.isFinite(y[k])) return false;
    return true;
  }

  /** x, from where it is, to where the curved elements agree with their straight lines; null when a piece changed on the way. */
  function newton() {
    while (tries-- > 0) {
      A.set(lin); xn.set(b0);
      S.A = A; S.b = xn; S.limited = false;
      for (const e of curved) e.load(x);
      if (!factor() || !substitute(xn)) return false;
      let moved = false;
      for (const e of pieced) if (e.check(xn, true)) moved = true;
      if (moved) return null;
      let still = !S.limited;
      for (let k = 1; k < nodeCount && still; k++) still = Math.abs(xn[k] - x[k]) < 1e-6 + 1e-6 * Math.max(Math.abs(xn[k]), Math.abs(x[k]));
      x.set(xn);
      if (still) return true;
    }
    return false;
  }

  /** The step's solution into x; false when there is none, with every element as it was. */
  function solve(most = TRIES) {
    for (const e of parts) e.start?.();
    x.set(kept);
    tries = most;
    let ok = false;
    while (tries > 0) {
      if (dirty) refill();
      b0.fill(0);
      S.b = b0;
      for (const e of parts) e.rhs?.(kept);
      if (curved.length) {
        const settled = newton();
        if (settled === null) { dirty = true; continue; }
        if (!settled) break;
      } else {
        tries--;
        if (!ready) { A.set(lin); if (!factor()) break; ready = true; }   // all straight and as before: the LU of last time
        x.set(b0);
        if (!substitute(x)) break;
      }
      let changed = false;
      for (const e of pieced) if (e.check(x)) changed = true;
      if (!changed) { ok = true; break; }
      dirty = true;
    }
    if (!ok) { for (const e of parts) e.undo?.(); dirty = true; }
    return ok;
  }

  /** The solution taken as the state; true when a logic output changed with it. */
  function commit() {
    kept.set(x);
    let changed = false;
    for (const e of parts) if (e.commit(x, e.i)) changed = true;
    return changed;
  }

  const mode = (dt) => { if (dt !== last) dirty = true; last = dt; S.dt = dt; };

  function advance(dt, most = TRIES) {
    mode(dt);
    S.t = time + dt;
    if (!solve(most)) return false;
    time += dt;
    commit();
    return true;
  }

  const save = () => ({ time, x: kept.slice(), parts: parts.map((e) => [e.save?.(), [...e.i]]) });
  function restore(s) {
    time = s.time;
    kept.set(s.x);
    parts.forEach((e, k) => { e.restore?.(s.parts[k][0]); s.parts[k][1].forEach((c, n) => { e.i[n] = c; }); });
    dirty = true;
  }

  return {
    get time() { return time; },
    v: kept.subarray(0, nodeCount),

    /**
     * dt on. Where Newton does not settle (a multivibrator as it turns over: within one step its loop gain is above
     * one, and there is more than one answer), the same dt is gone in smaller steps, as SPICE and Falstad do: short
     * enough, the capacitors hold every node near where it was and the answer is next to the last. Logic then has
     * its delay in those smaller steps. False, with everything as it was, when that does not get there either.
     */
    step(dt) {
      if (!(dt > 0) || !Number.isFinite(dt)) return false;
      if (advance(dt)) return true;
      if (!curved.length && !pieced.length) return false;       // all straight: it is singular, at any dt
      const from = save();
      for (let h = dt / 8, left = dt, n = 0; left > dt * 1e-9; n++) {
        h = Math.min(h, left);
        if (advance(h, 30)) { left -= h; h *= 2; }                // a small step that is right settles soon; one that is not is not waited for
        else if ((h /= 8) < dt * 1e-9 || n > SUBSTEPS) { restore(from); return false; }
      }
      time = from.time + dt;                                    // as one step would have it, without the sum's rounding
      return true;
    },

    /** Capacitors open, inductors shorted, the sources as they are now; logic is given a few rounds to settle (a ring never does). */
    solveDC() {
      mode(0);
      S.t = time;
      for (let round = 0; round < 50; round++) {
        if (!solve()) return false;
        if (!commit()) break;
      }
      return true;
    },

    currents: (id) => [...element(id).i],

    set(id, params) {
      const e = element(id), { id: _, kind, nodes, ...rest } = params;   // what it is and where it sits is not changed here
      Object.assign(e.p, rest);
      e.set?.(rest);
      dirty = true;
    },

    state: (id) => element(id).state?.() ?? {},
  };
}
