// A circuit as plain data (a Note's CIRCUIT: monet/circuit.py says what it is): where its pins are, which of them are
// joined (the netlist, by the same rules as the server's: a test holds the two together, tests/netlist.json), what it
// is to the simulator (sim.js), and how much current runs in each stretch of wire. No DOM: tested in node
// (tests/circuit.test.mjs).

/** A number as it is written on a part: 10k, 4k7, 100n, 4.7uF, 2R2, 1M, 33; null where there is none. */
export function parseValue(text) {
  const m = /^\s*([+-]?\d*\.?\d+)\s*([pnuµμmkKMGR]?)(\d*)/.exec(String(text ?? ''));
  if (!m) return null;
  const mult = { p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, R: 1, '': 1 }[m[2]];
  // 4k7 is 4.7 k: the letter stands where the point would
  const n = m[3] && !m[1].includes('.') && m[2] ? Number(`${m[1]}.${m[3]}`) : Number(m[1]);
  return Number.isFinite(n) ? n * mult : null;
}

/** The volts a rail's name says: +5V, 3V3, -12V, 1V8, +3.3V; null where it says none (VCC). */
export function railVolts(name) {
  const m = /([+-]?\d+(?:\.\d+)?)\s*V(\d+)?/i.exec(String(name ?? ''));
  if (!m) return null;
  return m[2] && !m[1].includes('.') ? Number(`${m[1]}.${m[2]}`) : Number(m[1]);
}

/** What a source's value says: "5V 1kHz 30%" -> {v, freq, duty}. */
export function sourceValue(text) {
  const out = {};
  for (const word of String(text ?? '').trim().split(/\s+/)) {
    if (/hz$/i.test(word)) out.freq = parseValue(word);
    else if (/%$/.test(word)) out.duty = Number.parseFloat(word) / 100;
    else if (word) out.v ??= parseValue(word);
  }
  return out;
}

/** What a part is drawn by: a symbol of the circuit's own, else Monet's for its kind. */
export const symbolOf = (part, circuit, library) => circuit.symbols?.[part.symbol] ?? library[part.kind] ?? null;

/** A point of a part's symbol where the part puts it: mirrored (x turned over), then turned, then moved. */
export function placed(part, x, y) {
  if (part.mirror) x = -x;
  const rot = part.rot ?? 0;
  if (rot === 90) [x, y] = [-y, x];
  else if (rot === 180) [x, y] = [-x, -y];
  else if (rot === 270) [x, y] = [y, -x];
  return [x + (part.at?.[0] ?? 0), y + (part.at?.[1] ?? 0)];
}

const key = (x, y) => [Math.round(x * 100), Math.round(y * 100)];
/** Whether a point lies on a wire (its ends too). In hundredths of a millimetre. */
export function onWire(px, py, w) {
  const [x1, y1, x2, y2] = w;
  if (!(Math.min(x1, x2) - 1 <= px && px <= Math.max(x1, x2) + 1 && Math.min(y1, y2) - 1 <= py && py <= Math.max(y1, y2) + 1)) return false;
  const cross = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1);
  return Math.abs(cross) <= 1.1 * Math.hypot(x2 - x1, y2 - y1);
}

const railName = (part) => (part.kind === 'ground' ? 'GND' : part.kind === 'rail' ? String(part.value || '+5V') : null);

/** {nets: {name: [pin ids]}, pins: {pin id: net}, shorts, single, loose, at: {pin id: [sheet, x, y] in hundredths}}:
 *  pins, wire ends and labels that touch are one net, and so is everything that bears the same name. */
export function netlist(circuit, library) {
  const up = new Map();
  const find = (a) => { if (!up.has(a)) up.set(a, a); let r = a; while (up.get(r) !== r) r = up.get(r); while (up.get(a) !== r) { const n = up.get(a); up.set(a, r); a = n; } return r; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) up.set(b, a); };
  const id = (sheet, x, y) => `${sheet}:${x}:${y}`;
  const points = new Map(), pinAt = {}, at = {}, named = [];
  for (const [ref, part] of Object.entries(circuit.parts ?? {})) {
    const sheet = part.sheet ?? 1;
    for (const [pin, p] of Object.entries(symbolOf(part, circuit, library)?.pins ?? {})) {
      const [kx, ky] = key(...placed(part, p.at[0], p.at[1]));
      const pt = id(sheet, kx, ky);
      pinAt[`${ref}.${pin}`] = pt; at[`${ref}.${pin}`] = [sheet, kx, ky];
      points.set(pt, [sheet, kx, ky]); find(pt);
      const name = part.nets?.[pin] ?? railName(part);
      if (name) named.push([pt, name]);
    }
  }
  const wires = new Map();
  for (const w of circuit.wires ?? []) {
    const sheet = w[4] ?? 1, a = key(w[0], w[1]), b = key(w[2], w[3]);
    if (!wires.has(sheet)) wires.set(sheet, []);
    wires.get(sheet).push([...a, ...b]);
    const pa = id(sheet, ...a), pb = id(sheet, ...b);
    points.set(pa, [sheet, ...a]); points.set(pb, [sheet, ...b]);
    join(pa, pb);
  }
  const loose = new Set();
  for (const lab of circuit.labels ?? []) {
    const sheet = lab.sheet ?? 1, [kx, ky] = key(...lab.at), pt = id(sheet, kx, ky);
    if (!points.has(pt) && !(wires.get(sheet) ?? []).some((w) => onWire(kx, ky, w))) { loose.add(lab.net); continue; }
    points.set(pt, [sheet, kx, ky]);
    named.push([pt, lab.net]);
  }
  for (const [pt, [sheet, x, y]] of points) for (const w of wires.get(sheet) ?? []) if (onWire(x, y, w)) join(pt, id(sheet, w[0], w[1]));
  for (const [pt, name] of named) join(pt, `name:${name}`);
  const names = new Map();
  for (const [pt, name] of named) { const r = find(pt); if (!names.has(r)) names.set(r, new Set()); names.get(r).add(name); }
  const groups = new Map();
  for (const [pid, pt] of Object.entries(pinAt)) { const r = find(pt); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(pid); }
  const nets = {}, pins = {}, single = [];
  for (const [root, ids] of groups) {
    ids.sort();
    const got = [...(names.get(root) ?? [])].sort();
    const name = got[0] ?? `N$${ids[0]}`;
    nets[name] = ids;
    for (const pid of ids) pins[pid] = name;
    if (ids.length === 1 && !got.length) single.push(ids[0]);
  }
  const nc = new Set(Object.entries(circuit.parts ?? {}).flatMap(([ref, part]) => (part.nc ?? []).map((pin) => `${ref}.${pin}`)));
  const shorts = [...names.values()].filter((v) => v.size > 1).map((v) => [...v].sort()).sort();
  return { nets: Object.fromEntries(Object.entries(nets).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), pins, shorts,
    single: single.filter((p) => !nc.has(p)).sort(), loose: [...loose].sort(), at, find: (sheet, x, y) => find(id(sheet, x, y)) };
}

const LED_VF = { red: 1.8, orange: 2.0, yellow: 2.0, green: 2.1, blue: 3.0, white: 3.0, ir: 1.2 };

/** The pin of a part that is terminal `k` of its model: by the names the model knows it by, else the k-th pin. */
function terminal(pins, aliases, k) {
  const have = Object.keys(pins);
  const upper = have.map((p) => p.toUpperCase().replace(/@.*$/, ''));
  for (const a of aliases) { const i = upper.indexOf(a.toUpperCase()); if (i >= 0) return have[i]; }
  return have[k] ?? null;
}

/** The circuit as the simulator takes it: {elements, nodeCount, nodeOf: {net: node}, of: {ref: {id, model, pins}},
 *  net (the netlist), range: the most volts in it}. A net named GND is node 0; where there is none, the minus of the
 *  first source is. What has no model (a chip drawn as a box) is left out: its pins float. */
export function elements(circuit, library, net = netlist(circuit, library)) {
  const logic = circuit.logic ?? 5;
  const parts = Object.entries(circuit.parts ?? {});
  let ground = net.nets.GND ? 'GND' : null;
  if (!ground) {
    for (const [ref, part] of parts) {
      const sim = library[part.kind]?.sim;
      if (sim?.model === 'vsource') { ground = net.pins[`${ref}.${terminal(symbolOf(part, circuit, library).pins, sim.pins[1], 1)}`]; break; }
    }
  }
  const nodeOf = {};
  if (ground) nodeOf[ground] = 0;
  let count = 1;
  for (const name of Object.keys(net.nets)) if (!(name in nodeOf)) nodeOf[name] = count++;
  const out = [], of = {}, rails = new Set();
  let range = logic;
  for (const [ref, part] of parts) {
    const sim = library[part.kind]?.sim, sym = symbolOf(part, circuit, library);
    if (sim && sym) {
      const pins = sim.pins.map((aliases, k) => terminal(sym.pins, aliases, k));
      const nodes = pins.map((pin) => nodeOf[net.pins[`${ref}.${pin}`]] ?? 0);
      const v = parseValue(part.value), e = { id: ref, kind: sim.model, nodes };
      if (sim.model === 'resistor') e.r = v ?? 1000;
      else if (sim.model === 'capacitor') e.c = v ?? 1e-7;
      else if (sim.model === 'inductor') e.l = v ?? 1e-3;
      else if (sim.model === 'pot') Object.assign(e, { r: v ?? 1e4, pos: part.pos ?? 0.5 });
      else if (sim.model === 'led') e.vf = part.vf ?? LED_VF[String(part.value ?? '').toLowerCase()] ?? 2.0;
      else if (sim.model === 'zener') e.vz = part.vz ?? v ?? 5.1;
      else if (sim.model === 'npn' || sim.model === 'pnp') { if (part.beta) e.beta = part.beta; }
      else if (sim.model === 'nmos' || sim.model === 'pmos') { if (part.vt) e.vt = part.vt; if (part.k) e.k = part.k; }
      else if (sim.model === 'opamp') { const [lo, hi] = part.rails ?? [-15, 15]; Object.assign(e, { vmin: lo, vmax: hi }); if (part.gain) e.gain = part.gain; range = Math.max(range, Math.abs(lo), Math.abs(hi)); }
      else if (sim.model === 'vsource') {
        const s = sourceValue(part.value);
        Object.assign(e, { v: s.v ?? 5, wave: sim.wave ?? 'dc' });
        if (sim.wave) { e.freq = part.freq ?? s.freq ?? 1000; if (part.offset) e.offset = part.offset; }
        if (sim.wave === 'square') e.duty = part.duty ?? s.duty ?? 0.5;
        range = Math.max(range, Math.abs(e.v) + Math.abs(e.offset ?? 0));
      } else if (sim.model === 'switch') e.closed = !!part.closed;
      else if (sim.model === 'gate') Object.assign(e, { fn: sim.fn, vhigh: logic });
      else if (sim.model === 'dff') e.vhigh = logic;
      else if (sim.model === 'rail') {      // one source for each rail, however many of its symbols are drawn
        const name = net.pins[`${ref}.${pins[0]}`], volts = part.volts ?? railVolts(part.value) ?? logic;
        range = Math.max(range, Math.abs(volts));
        of[ref] = { id: `rail:${name}`, model: 'rail', pins };
        if (rails.has(name) || !nodes[0]) continue;
        rails.add(name);
        out.push({ id: `rail:${name}`, kind: 'vsource', nodes: [nodes[0], 0], v: volts });
        continue;
      } else if (sim.model === 'input') { out.push({ id: ref, kind: 'vsource', nodes: [nodes[0], 0], v: part.closed ? logic : 0, r: 50 }); of[ref] = { id: ref, model: 'input', pins }; continue; }
      else if (sim.model === 'ground' || sim.model === 'probe') { of[ref] = { id: null, model: sim.model, pins }; continue; }
      out.push(e);
      of[ref] = { id: ref, model: sim.model, pins };
    }
    for (const [pin, volts] of Object.entries(part.out ?? {})) {      // a chip that is only drawn, with a pin it drives: a regulator's output
      const node = nodeOf[net.pins[`${ref}.${pin}`]];
      if (node) out.push({ id: `${ref}.${pin}`, kind: 'vsource', nodes: [node, 0], v: volts, r: 0.1 });
      range = Math.max(range, Math.abs(volts));
    }
  }
  return { elements: out, nodeCount: count, nodeOf, of, net, range, ground };
}

/** The wires of one sheet cut where a pin, an end or a label lies on them, as a tree to send the currents along:
 *  {pieces: [[x1, y1, x2, y2] in mm], flow(currentInto) -> Float64Array of each piece's current (from its first end to
 *  its second)}. currentInto(pin id): the amps that pin feeds into its net. What a stretch of wire does not get from
 *  its own pins comes through its name: a label on it, a rail or a ground (`ports`: the ids of such pins), shared
 *  alike where there are several. A loop of wire is opened somewhere: the current is drawn on the rest. */
export function wireFlow(circuit, library, net, sheet = 1, ports = new Set()) {
  const pts = new Map();      // "x:y" -> index
  const xy = [];
  const point = (x, y) => { const k = `${x}:${y}`; if (!pts.has(k)) { pts.set(k, xy.length); xy.push([x, y]); } return pts.get(k); };
  const wires = (circuit.wires ?? []).filter((w) => (w[4] ?? 1) === sheet).map((w) => [...key(w[0], w[1]), ...key(w[2], w[3])]);
  const pinPoints = [], portPoints = [];
  for (const [pid, [s, x, y]] of Object.entries(net.at)) if (s === sheet) (ports.has(pid) ? portPoints : pinPoints).push([pid, point(x, y)]);
  for (const lab of circuit.labels ?? []) if ((lab.sheet ?? 1) === sheet) portPoints.push([null, point(...key(...lab.at))]);
  for (const w of wires) { point(w[0], w[1]); point(w[2], w[3]); }
  const pieces = [], ends = [];
  for (const w of wires) {      // cut at every point that lies on it
    const on = [];
    for (let i = 0; i < xy.length; i++) if (onWire(xy[i][0], xy[i][1], w)) on.push([Math.hypot(xy[i][0] - w[0], xy[i][1] - w[1]), i]);
    on.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < on.length; i++) if (on[i][1] !== on[i - 1][1]) { ends.push([on[i - 1][1], on[i][1]]); pieces.push([xy[on[i - 1][1]][0] / 100, xy[on[i - 1][1]][1] / 100, xy[on[i][1]][0] / 100, xy[on[i][1]][1] / 100]); }
  }
  const around = xy.map(() => []);
  ends.forEach(([a, b], i) => { around[a].push([b, i, 1]); around[b].push([a, i, -1]); });
  const parent = new Int32Array(xy.length).fill(-2), via = new Int32Array(xy.length).fill(-1), sign = new Float64Array(xy.length), root = new Int32Array(xy.length), order = [];
  for (let s = 0; s < xy.length; s++) {
    if (parent[s] !== -2) continue;
    parent[s] = -1;
    const queue = [s];
    while (queue.length) {
      const a = queue.shift();
      order.push(a); root[a] = s;
      for (const [b, piece, dir] of around[a]) if (parent[b] === -2) { parent[b] = a; via[b] = piece; sign[b] = dir; queue.push(b); }
    }
  }
  const doors = new Float64Array(xy.length);      // how many ports each tree has
  for (const [, i] of portPoints) doors[root[i]]++;
  const inject = new Float64Array(xy.length), sum = new Float64Array(xy.length), flow = new Float64Array(pieces.length);
  return { pieces, degree: around.map((a) => a.length), points: xy,
    flow(currentInto) {
      inject.fill(0); sum.fill(0); flow.fill(0);
      for (const [pid, i] of pinPoints) { const amps = currentInto(pid) || 0; inject[i] += amps; sum[root[i]] += amps; }
      for (const [, i] of portPoints) inject[i] -= sum[root[i]] / doors[root[i]];      // what is over leaves by the name
      for (let k = order.length - 1; k >= 0; k--) {      // leaves first: what a branch is fed runs down it to the root
        const b = order[k], a = parent[b];
        if (a < 0) continue;
        flow[via[b]] = -sign[b] * inject[b];      // from b towards a: against the piece's own way where it runs a -> b
        inject[a] += inject[b];
      }
      return flow;
    } };
}
