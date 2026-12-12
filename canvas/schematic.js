// The Schematic room: the circuit of a Note (its CIRCUIT, a plain literal: monet/circuit.py), drawn, changed and run.
// Like Falstad's simulator with fewer devices: place a device from the list, wire pins together, press Run, and the
// wires take the colour of their voltage while dots run with the current; a switch or a logic input is clicked, a
// probe draws its net on the scope. A part Monet has no model of (a chip drawn as a box) is drawn and not simulated.
//
// It lies over the room it was opened from, as Docs and Materials do. What is changed is written to the Note a moment
// later (PUT …/electronics with the sha it was read with: a change by the agent meanwhile is never written over), and
// the netlist is worked out here by the same rules as on the server (circuit.js).
import { elements, netlist, placed, symbolOf, wireFlow } from './circuit.js';
import { createSim } from './sim.js';
import { esc } from './markdown.js';

const GRID = 2.54, STEP = 1.27, NAME_RE = /^[a-z][a-z0-9_]{0,47}$/;
const GROUPS = [['passive', 'Passive'], ['semiconductor', 'Semiconductors'], ['source', 'Sources and rails'], ['logic', 'Logic']];
const INK = '#c8d3e6', DIM = '#7f8ea8', PICKED = '#ffd23f', WIRE = '#6fd6c9', BAD = '#ff6b6b', DOT = '#ffe66b';
const TRACES = ['#5ef6ff', '#ffd23f', '#ff7ad9', '#8dff8a', '#ffa45c', '#b8a6ff'];
const snap = (v, g = STEP) => Math.round(v / g) * g;
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const si = (v, unit) => { const a = Math.abs(v); const [m, p] = a >= 1e6 ? [1e-6, 'M'] : a >= 1e3 ? [1e-3, 'k'] : a >= 1 || a === 0 ? [1, ''] : a >= 1e-3 ? [1e3, 'm'] : a >= 1e-6 ? [1e6, 'µ'] : a >= 1e-9 ? [1e9, 'n'] : [1e12, 'p']; return `${(v * m).toPrecision(3).replace(/\.?0+$/, '')} ${p}${unit}`; };

let libraryLoad = null;
/** Monet's own devices (canvas/symbols.json: the server reads the same file). */
export const loadLibrary = () => (libraryLoad ??= fetch(new URL('./symbols.json', import.meta.url)).then((r) => r.json()).then((j) => j.kinds));

/** The box a symbol is drawn in, in its own millimetres. */
function boxOf(sym) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const take = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  const walk = (d) => {
    if (d[0] === 'when') return walk(d[2]);
    if (d[0] === 'line' || d[0] === 'rect') { take(d[1], d[2]); take(d[3], d[4]); }
    else if (d[0] === 'circle' || d[0] === 'arc') { take(d[1] - d[3], d[2] - d[3]); take(d[1] + d[3], d[2] + d[3]); }
    else if (d[0] === 'poly' || d[0] === 'fill') for (let i = 0; i < d[1].length; i += 2) take(d[1][i], d[1][i + 1]);
  };
  (sym.draw ?? []).forEach(walk);
  for (const p of Object.values(sym.pins ?? {})) take(p.at[0], p.at[1]);
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : [-2, -2, 2, 2];
}

/** hooks: { project(), notes() → the project's rows, call(path, method, body) → {status, data}, ask, tell, notice,
 *  saved(): the project again, pcb(name): go to the board } */
export function createSchematic(room, list, hooks) {
  room.innerHTML = `<div class="docs-bar sch-bar">
      <span class="docs-path" id="schPath"></span><span class="docs-dirty" id="schDirty" title="changed: written to the Note in a moment" hidden>●</span>
      <span class="sch-sheets" id="schSheets"></span>
      <span class="sp"></span>
      <span class="sch-tools">
        <button data-tool="select" title="select and move (Esc) · drag the page with the right button, zoom with the wheel">Select</button><button data-tool="wire" title="draw wires: click, click, … and end on a pin or with a double click (W)">Wire</button><button data-tool="label" title="name a net: click a wire or a pin (L). What bears the same name is one net">Label</button>
        <span class="docs-sep"></span>
        <button id="schRot" title="turn what is selected (R)">⟳</button><button id="schMirror" title="mirror what is selected (X)">⇋</button><button id="schDel" title="take away what is selected (Delete)">✕</button>
        <button id="schUndo" title="undo (Ctrl/⌘-Z)">↶</button><button id="schRedo" title="redo (Ctrl/⌘-Shift-Z)">↷</button><button id="schFit" title="the whole sheet in view (F)">Fit</button>
      </span>
      <span class="docs-sep"></span>
      <button class="primary" id="schRun" title="run the circuit (Space)">▶ Run</button><button id="schReset" title="start again from nothing charged">Reset</button>
      <label class="sch-speed" title="how much of the circuit's time passes in a second of yours">speed <input type="range" id="schSpeed" min="-5" max="0" step="0.1" value="-2.3"></label>
      <span class="sch-time mono" id="schTime"></span>
      <button id="schPcb" title="the board of this circuit, in the PCB room">Board</button>
    </div>
    <div class="docs-body sch-body">
      <div class="sch-stage" id="schStage"><canvas id="schView"></canvas><canvas id="schScope" class="sch-scope" hidden></canvas>
        <div class="sch-status mono" id="schStatus"></div><input id="schAsk" class="sch-ask" spellcheck="false" hidden>
        <div class="sch-empty muted" id="schEmpty" hidden></div></div>
      <div class="sch-side" id="schInfo"></div>
    </div>`;
  const $ = (s) => room.querySelector(s);
  const cv = $('#schView'), g = cv.getContext('2d'), scopeCv = $('#schScope'), sg = scopeCv.getContext('2d');
  let library = null, project = null, note = null, data = null, sha = null, facts = null, readonly = false;
  let net = null, wireNet = [], sheet = 1, view = { x: 0, y: 0, zoom: 4 }, sel = new Set(), tool = 'select', placing = null;
  let wireFrom = null, mouse = [0, 0], drag = null, undo = [], redo = [], dirty = false, saveTimer = 0, saving = false, frame = 0, hover = null;
  const boxes = new Map();
  const run = { on: false, made: null, sim: null, flows: new Map(), offsets: new Map(), partOffsets: new Map(), dt: 5e-6, traces: [], t0: 0, failed: '' };

  // ---- the circuit ----------------------------------------------------------------------------------------------
  const parts = () => Object.entries(data?.parts ?? {}).filter(([, p]) => (p.sheet ?? 1) === sheet);
  const sym = (part) => symbolOf(part, data, library);
  const box = (part) => { const s = sym(part); if (!s) return [-2, -2, 2, 2]; if (!boxes.has(s)) boxes.set(s, boxOf(s)); return boxes.get(s); };
  const pinXY = (part, pin) => placed(part, ...sym(part).pins[pin].at);
  function worked() {      // the netlist again, and which net each wire is of
    net = netlist(data, library);
    const byRoot = new Map();
    for (const [pid, [s, x, y]] of Object.entries(net.at)) byRoot.set(net.find(s, x, y), net.pins[pid]);
    wireNet = (data.wires ?? []).map((w) => byRoot.get(net.find(w[4] ?? 1, Math.round(w[0] * 100), Math.round(w[1] * 100))) ?? null);
    run.flows.clear();
  }
  function changed(keepSim = false) {
    worked();
    dirty = true;
    if (!keepSim && run.on) startSim();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 700);
    bar(); info(); draw();
  }
  const snapshot = () => JSON.stringify(data);
  function edit(fn, keepSim = false) {
    if (readonly) { hooks.notice('this circuit is only read here'); return; }
    undo.push(snapshot()); if (undo.length > 60) undo.shift();
    redo = [];
    fn();
    changed(keepSim);
  }
  function back(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    data = JSON.parse(from.pop());
    sel.clear(); boxes.clear();
    changed();
  }

  async function save() {
    clearTimeout(saveTimer);
    if (!dirty || saving || !note || readonly) return;
    saving = true;
    const sent = snapshot(), at = { project, note };
    const r = await hooks.call(`/p/${project}/n/${note}/electronics`, 'PUT', { circuit: JSON.parse(sent), was: sha });
    saving = false;
    if (at.project !== project || at.note !== note) return;
    if (r.status === 409 && r.data.current) {
      hooks.notice(`${note} was changed meanwhile (by your agent, or in another window): shown as it is now`);
      take(r.data.current); return;
    }
    if (r.status !== 200) { hooks.tell(r.data.error ?? `not saved (${r.status})`); dirty = false; bar(); return; }
    sha = r.data.sha; facts = r.data.facts;
    dirty = snapshot() !== sent;
    if (dirty) saveTimer = setTimeout(save, 400);
    bar(); info();
    hooks.saved?.();
  }

  function take(got) {
    data = got.circuit ?? { parts: {}, wires: [], labels: [] };
    data.parts ??= {}; data.wires ??= []; data.labels ??= []; data.symbols ??= {};
    sha = got.sha; facts = got.facts; dirty = false;
    boxes.clear(); sel.clear(); undo = []; redo = [];
    const sheets = sheetCount();
    if (sheet > sheets) sheet = 1;
    worked();
    if (run.on) startSim();
    bar(); info(); drawList(); draw();
  }
  const sheetCount = () => Math.max(1, (data?.sheets ?? []).length, ...Object.values(data?.parts ?? {}).map((p) => p.sheet ?? 1));

  async function open(name, fit = true) {
    library ??= await loadLibrary();
    project = hooks.project();
    const r = await hooks.call(`/p/${project}/n/${name}/electronics`);
    if (r.status !== 200) { hooks.tell(r.data.error ?? `${name} could not be read`); return false; }
    stopSim();
    note = name; sheet = 1; run.paced = false;
    take(r.data);
    if (fit) fitView();
    return true;
  }

  // ---- the view ---------------------------------------------------------------------------------------------------
  const toScreen = (x, y) => [(x - view.x) * view.zoom + cv.clientWidth / 2, cv.clientHeight / 2 - (y - view.y) * view.zoom];
  const toWorld = (px, py) => [(px - cv.clientWidth / 2) / view.zoom + view.x, (cv.clientHeight / 2 - py) / view.zoom + view.y];
  function extent() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const take = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
    for (const [, p] of parts()) { const b = box(p); for (const [x, y] of [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]) take(...placed(p, x, y)); }
    for (const w of data?.wires ?? []) if ((w[4] ?? 1) === sheet) { take(w[0], w[1]); take(w[2], w[3]); }
    for (const t of data?.text ?? []) if ((t.sheet ?? 1) === sheet) take(...t.at);
    return Number.isFinite(x0) ? [x0, y0, x1, y1] : [-40, -30, 40, 30];
  }
  function fitView() {
    const [x0, y0, x1, y1] = extent(), w = cv.clientWidth || 800, h = cv.clientHeight || 500;
    view.x = (x0 + x1) / 2; view.y = (y0 + y1) / 2;
    view.zoom = Math.max(0.6, Math.min(14, Math.min(w / (x1 - x0 + 24), h / (y1 - y0 + 24))));
    draw();
  }
  function sized() {
    const dpr = Math.min(2, window.devicePixelRatio || 1), w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return [w, h];
  }

  /** The colour of a voltage, as Falstad has it: green above ground, red below, grey at it. */
  function volts(v) {
    const range = run.made?.range || 5, k = Math.max(-1, Math.min(1, v / range));
    const a = Math.abs(k), base = 128 * (1 - a);
    return k >= 0 ? `rgb(${base | 0},${(base + 255 * a) | 0},${base | 0})` : `rgb(${(base + 255 * a) | 0},${base | 0},${base | 0})`;
  }
  const netVolts = (name) => { const n = run.made?.nodeOf[name]; return n === undefined ? null : run.sim.v[n]; };
  const stateOf = (ref) => { const of = run.on ? run.made.of[ref] : null; return of?.id && of.model !== 'rail' ? run.sim.state(of.id) : null; };
  const isClosed = (ref, part) => (stateOf(ref)?.closed ?? part.closed) === true;

  /** One part's symbol, where the part puts it. */
  function drawPart(ref, part, colour, ghost = false) {
    const s = sym(part);
    if (!s) return;
    const z = view.zoom, at = (x, y) => toScreen(...placed(part, x, y));
    const closed = isClosed(ref, part), lit = stateOf(ref)?.on ?? 0;
    g.strokeStyle = colour; g.fillStyle = colour; g.lineWidth = Math.max(1, z * 0.22); g.lineCap = 'round'; g.lineJoin = 'round';
    if (ghost) g.globalAlpha = 0.55;
    // which way a text reads on a part that is turned or mirrored: never upside down
    const turned = (part.rot ?? 0) % 180 !== 0, flip = (((part.rot ?? 0) === 180 || (part.rot ?? 0) === 270) !== !!part.mirror);
    const text = (x, y, words, size, anchor = 'c', tone = colour) => {
      const [px, py] = at(x, y);
      g.save(); g.translate(px, py); if (turned) g.rotate(-Math.PI / 2);
      g.font = `${Math.max(6, size * z * 0.95)}px 'Share Tech Mono', ui-monospace, monospace`;
      g.textAlign = anchor === 'c' ? 'center' : (anchor === 'l') !== flip ? 'left' : 'right'; g.textBaseline = 'middle'; g.fillStyle = tone;
      g.fillText(words, 0, 0); g.restore();
    };
    const one = (d) => {
      if (d[0] === 'when') { if ((d[1] === 'closed') === closed) one(d[2]); return; }
      g.beginPath();
      if (d[0] === 'line') { g.moveTo(...at(d[1], d[2])); g.lineTo(...at(d[3], d[4])); g.stroke(); }
      else if (d[0] === 'rect') { g.moveTo(...at(d[1], d[2])); g.lineTo(...at(d[3], d[2])); g.lineTo(...at(d[3], d[4])); g.lineTo(...at(d[1], d[4])); g.closePath(); g.stroke(); }
      else if (d[0] === 'circle') { const [cx, cy] = at(d[1], d[2]); g.arc(cx, cy, d[3] * z, 0, Math.PI * 2); g.stroke(); }
      else if (d[0] === 'arc') { for (let a = d[4]; a <= d[5] + 0.01; a += 10) { const p = at(d[1] + d[3] * Math.cos(a * Math.PI / 180), d[2] + d[3] * Math.sin(a * Math.PI / 180)); if (a === d[4]) g.moveTo(...p); else g.lineTo(...p); } g.stroke(); }
      else if (d[0] === 'poly' || d[0] === 'fill') { for (let i = 0; i < d[1].length; i += 2) { const p = at(d[1][i], d[1][i + 1]); if (i) g.lineTo(...p); else g.moveTo(...p); } if (d[0] === 'fill') { g.closePath(); g.fill(); } else g.stroke(); }
      else if (d[0] === 'text') text(d[1], d[2], d[3].replace('{value}', part.value ?? '').replace('{ref}', ref), d[4], d[5] ?? 'c', d[3].includes('{') ? DIM : colour);
    };
    if (lit > 0.02) {      // an LED that is on glows in its colour
      const [cx, cy] = at(0, 0), tone = part.color ?? ({ red: '#ff3b30', green: '#3cff6e', blue: '#4b8bff', yellow: '#ffd23f', white: '#ffffff', orange: '#ff9f1c' }[String(part.value ?? '').toLowerCase()] ?? '#ff3b30');
      const glow = g.createRadialGradient(cx, cy, 0, cx, cy, z * 6);
      glow.addColorStop(0, tone); glow.addColorStop(1, 'transparent');
      g.save(); g.globalAlpha = Math.min(0.9, 0.25 + Math.sqrt(lit)); g.fillStyle = glow; g.beginPath(); g.arc(cx, cy, z * 6, 0, Math.PI * 2); g.fill(); g.restore();
    }
    (s.draw ?? []).forEach(one);
    for (const [name, p] of Object.entries(s.pins ?? {})) {      // a pin of a symbol of the circuit's own: its line and its name
      if (!p.len) continue;
      const a = (p.rot ?? 0) * Math.PI / 180, ex = p.at[0] + p.len * Math.cos(a), ey = p.at[1] + p.len * Math.sin(a);
      g.beginPath(); g.moveTo(...at(p.at[0], p.at[1])); g.lineTo(...at(ex, ey)); g.stroke();
      if (p.show !== false && z > 1.6) {
        const horizontal = (p.rot ?? 0) % 180 === 0;
        if (horizontal) text(ex + (p.rot ? -0.8 : 0.8), ey, name.replace(/@.*$/, ''), 1.3, p.rot ? 'r' : 'l', DIM);
        else text(ex, ey + (p.rot === 90 ? 1.2 : -1.2), name.replace(/@.*$/, ''), 1.3, 'c', DIM);
      }
    }
    if (!ghost && part.kind !== 'ground' && part.kind !== 'rail' && z > 1.2) {      // its reference and its value
      const b = box(part), where = s.label ?? [(b[0] + b[2]) / 2, b[3] + 1.6], custom = !!data.symbols?.[part.symbol];
      const words = part.kind === 'probe' && run.on ? `${ref} ${si(netVolts(net.pins[`${ref}.A`]) ?? 0, 'V')}` : ref + (!custom && part.value ? ` ${part.value}` : '');
      text(where[0], where[1], words, 1.5, custom || where[0] > 3 ? 'l' : where[0] < -3 ? 'r' : 'c', DIM);
    }
    g.globalAlpha = 1;
  }

  function draw() { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint); }
  function paint(now) {
    if (room.classList.contains('away')) return;
    const [w, h] = sized();
    g.clearRect(0, 0, w, h);
    if (!data) return;
    const z = view.zoom;
    if (z > 2.2) {      // the grid, where it is not a fog of dots
      g.fillStyle = 'rgba(140, 160, 200, .22)';
      const [x0, y1] = toWorld(0, 0), [x1, y0] = toWorld(w, h);
      for (let x = Math.ceil(x0 / GRID) * GRID; x <= x1; x += GRID) for (let y = Math.ceil(y0 / GRID) * GRID; y <= y1; y += GRID) { const [px, py] = toScreen(x, y); g.fillRect(px - 0.5, py - 0.5, 1, 1); }
    }
    for (const t of data.text ?? []) {      // what is written on the sheet
      if ((t.sheet ?? 1) !== sheet) continue;
      const [px, py] = toScreen(...t.at);
      g.font = `${Math.max(5, (t.size ?? 1.8) * z * 0.9)}px Montserrat, system-ui, sans-serif`; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = DIM;
      g.fillText(t.text, px, py);
    }
    // wires, in the colour of their voltage while it runs
    g.lineCap = 'round';
    (data.wires ?? []).forEach((wr, i) => {
      if ((wr[4] ?? 1) !== sheet) return;
      const v = run.on && wireNet[i] ? netVolts(wireNet[i]) : null;
      g.strokeStyle = sel.has(`w:${i}`) ? PICKED : v === null ? WIRE : volts(v);
      g.lineWidth = Math.max(1.2, z * 0.3);
      g.beginPath(); g.moveTo(...toScreen(wr[0], wr[1])); g.lineTo(...toScreen(wr[2], wr[3])); g.stroke();
    });
    const flow = flowOf(sheet);
    g.fillStyle = WIRE;      // a dot where three or more ends meet
    flow.degree.forEach((d, i) => { if (d >= 3) { const [px, py] = toScreen(flow.points[i][0] / 100, flow.points[i][1] / 100); g.beginPath(); g.arc(px, py, Math.max(2, z * 0.55), 0, Math.PI * 2); g.fill(); } });
    for (const [ref, part] of parts()) drawPart(ref, part, sel.has(`p:${ref}`) ? PICKED : part.kind === 'part' || data.symbols?.[part.symbol] ? INK : '#e3ebfa');
    // a pin that is on a net by its name alone, and joined by no wire: a flag with the name
    const touched = new Set(flow.points.map((p, i) => (flow.degree[i] ? `${p[0]}:${p[1]}` : null)));
    g.font = `${Math.max(6, 1.3 * z)}px 'Share Tech Mono', ui-monospace, monospace`; g.textBaseline = 'middle';
    for (const [ref, part] of parts()) {
      for (const [pin, name] of Object.entries(part.nets ?? {})) {
        const where = net.at[`${ref}.${pin}`];
        if (!where || touched.has(`${where[1]}:${where[2]}`)) continue;
        const p = sym(part).pins[pin], [x, y] = pinXY(part, pin), [ix, iy] = placed(part, p.at[0] + Math.cos((p.rot ?? 0) * Math.PI / 180), p.at[1] + Math.sin((p.rot ?? 0) * Math.PI / 180));
        const dx = x - ix, dy = y - iy, [px, py] = toScreen(x, y);
        g.strokeStyle = g.fillStyle = run.on && netVolts(name) !== null ? volts(netVolts(name)) : '#9fb4ff';
        g.lineWidth = Math.max(1, z * 0.2);
        g.beginPath(); g.moveTo(px, py); g.lineTo(px + dx * z * 1.2, py - dy * z * 1.2); g.stroke();
        g.textAlign = Math.abs(dx) < 0.5 ? 'center' : dx > 0 ? 'left' : 'right';
        g.fillText(name, px + dx * z * 1.6, py - dy * z * (Math.abs(dx) < 0.5 ? 2.2 : 1.6));
      }
    }
    (data.labels ?? []).forEach((lab, i) => {      // the labels: a net's name, on its wire
      if ((lab.sheet ?? 1) !== sheet) return;
      const [px, py] = toScreen(...lab.at), rot = lab.rot ?? 0;
      g.fillStyle = sel.has(`l:${i}`) ? PICKED : run.on && netVolts(lab.net) !== null ? volts(netVolts(lab.net)) : '#9fb4ff';
      g.save(); g.translate(px, py); if (rot === 90 || rot === 270) g.rotate(-Math.PI / 2);
      g.textAlign = rot === 180 || rot === 270 ? 'right' : 'left'; g.textBaseline = 'bottom';
      g.fillText(lab.net, (rot === 180 || rot === 270 ? -1 : 1) * z * 0.4, -z * 0.25); g.restore();
    });
    if (net.shorts.length || net.loose.length) {      // what is wrong is said on the sheet too
      g.fillStyle = BAD; g.font = '12px Montserrat, system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
      g.fillText([...net.shorts.map((s) => `${s.join(' and ')} are joined`), ...net.loose.map((n) => `the label ${n} touches nothing`)].slice(0, 3).join(' · '), 12, 10);
    }
    if (run.on) dots(now);
    // what is being drawn or put down
    if (tool === 'wire' && wireFrom) {
      const [mx, my] = mouse;
      g.strokeStyle = PICKED; g.lineWidth = Math.max(1.2, z * 0.3); g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(...toScreen(...wireFrom));
      for (const p of elbow(wireFrom, [mx, my])) g.lineTo(...toScreen(...p));
      g.stroke(); g.setLineDash([]);
    }
    if (tool === 'place' && placing) drawPart('', { ...placing, at: [snap(mouse[0]), snap(mouse[1])] }, PICKED, true);
    if (drag?.kind === 'box') { const [ax, ay] = toScreen(...drag.from), [bx, by] = toScreen(...mouse); g.strokeStyle = PICKED; g.setLineDash([3, 3]); g.strokeRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)); g.setLineDash([]); }
    if (tool !== 'select' || hover?.pin) {      // the pin or wire end a click would take
      const p = nearPoint(mouse);
      if (p) { const [px, py] = toScreen(...p); g.strokeStyle = PICKED; g.lineWidth = 1.5; g.beginPath(); g.arc(px, py, 5, 0, Math.PI * 2); g.stroke(); }
    }
  }

  // ---- running ------------------------------------------------------------------------------------------------------
  function flowOf(s) {
    if (!run.flows.has(s)) {
      const ports = new Set(Object.entries(data.parts).flatMap(([ref, p]) => (p.kind === 'ground' || p.kind === 'rail' ? Object.keys(sym(p)?.pins ?? {}).map((pin) => `${ref}.${pin}`) : [])));
      run.flows.set(s, wireFlow(data, library, net, s, ports));
      run.offsets.set(s, new Float64Array(run.flows.get(s).pieces.length));
    }
    return run.flows.get(s);
  }
  function startSim() {
    run.failed = '';
    try {
      run.made = elements(data, library, net);
      run.sim = createSim(run.made.elements, run.made.nodeCount);
    } catch (e) { run.on = false; run.failed = e.message; bar(); return; }
    if (!run.paced) $('#schSpeed').value = pace(run.made.elements);
    run.on = true; run.t0 = performance.now(); run.last = 0;
    run.traces = Object.entries(data.parts).filter(([, p]) => p.kind === 'probe').slice(0, 6).map(([ref]) => ({ ref, net: net.pins[`${ref}.A`], v: new Float32Array(1200), n: 0 }));
    run.partOffsets.clear(); for (const o of run.offsets.values()) o.fill(0);
    scopeCv.hidden = !run.traces.length;
    bar(); loop();
  }
  /** The speed a circuit is first run at: its own time (a source's period, else what its largest capacitor takes to
   *  fill through its largest resistor) is seen in a second or two. The slider's value: the power of ten. */
  function pace(made) {
    const most = (key) => Math.max(0, ...made.filter((e) => e[key] > 0 && e.kind !== 'vsource').map((e) => e[key]));
    const waves = made.filter((e) => e.kind === 'vsource' && e.wave && e.wave !== 'dc' && e.freq > 0).map((e) => 1 / e.freq);
    const r = most('r'), own = waves.length ? Math.max(...waves) : most('c') && r ? most('c') * r * 0.7 : most('l') && r ? most('l') / r * 5 : 1e-3;
    return Math.max(-5, Math.min(0, Math.log10(own / 1.5))).toFixed(1);
  }
  function stopSim() { run.on = false; cancelAnimationFrame(run.raf); scopeCv.hidden = true; bar(); draw(); }
  function loop() {
    cancelAnimationFrame(run.raf);
    if (!run.on) return;
    run.raf = requestAnimationFrame((now) => {
      if (!run.on) return;
      if (!room.classList.contains('away')) {
        const real = Math.min(0.05, run.last ? (now - run.last) / 1000 : 0.016);
        run.last = now;
        // as much of the circuit's time as the speed gives this picture, in steps small enough to be smooth, for at most 9 ms
        const want = real * 10 ** Number($('#schSpeed').value), dt = Math.min(5e-5, Math.max(1e-8, want / 12)), until = performance.now() + 9;
        let stepped = 0, every = Math.max(1, Math.round(want / dt / 6));
        for (let t = 0; t < want && performance.now() < until; t += dt) {
          if (!run.sim.step(dt) && !run.sim.step(dt / 8)) { run.failed = 'the circuit does not settle here: stopped (a loop of sources, or a short?)'; stopSim(); return; }
          if (++stepped % every === 0) for (const tr of run.traces) { tr.v[tr.n % tr.v.length] = netVolts(tr.net) ?? 0; tr.n++; }
        }
        run.moved = real;
        $('#schTime').textContent = `t = ${si(run.sim.time, 's')}`;
        paint(now); scope(); status();
      }
      loop();
    });
  }
  /** The dots that run with the current: along every stretch of wire, and through each part of two pins. */
  function dots() {
    const z = view.zoom, gap = 5.08, k = 2500 * (run.moved ?? 0.016);      // 1 mA moves 2.5 mm a second
    const current = (pid) => { const dot = pid.lastIndexOf('.'), of = run.made.of[pid.slice(0, dot)], i = of?.pins.indexOf(pid.slice(dot + 1)); return of?.id && of.model !== 'rail' && i >= 0 ? -(run.sim.currents(of.id)[i] ?? 0) : 0; };
    const flow = flowOf(sheet), amps = flow.flow(current), off = run.offsets.get(sheet);
    g.fillStyle = DOT;
    const along = (x1, y1, x2, y2, o) => {
      const len = Math.hypot(x2 - x1, y2 - y1);
      for (let d = ((o % gap) + gap) % gap; d < len; d += gap) { const [px, py] = toScreen(x1 + (x2 - x1) * d / len, y1 + (y2 - y1) * d / len); g.beginPath(); g.arc(px, py, Math.max(1.3, z * 0.32), 0, Math.PI * 2); g.fill(); }
    };
    const step = (i) => Math.max(-gap * 0.45, Math.min(gap * 0.45, i * k));
    flow.pieces.forEach((p, i) => { if (Math.abs(amps[i]) < 1e-7) return; off[i] += step(amps[i]); along(p[0], p[1], p[2], p[3], off[i]); });
    for (const [ref, part] of parts()) {
      const of = run.made.of[ref];
      if (!of?.id || of.pins.length !== 2 || of.model === 'rail') continue;
      const i = run.sim.currents(of.id)[0] ?? 0;
      if (Math.abs(i) < 1e-7) continue;
      const o = (run.partOffsets.get(ref) ?? 0) + step(i);
      run.partOffsets.set(ref, o);
      along(...pinXY(part, of.pins[0]), ...pinXY(part, of.pins[1]), o);
    }
  }
  function scope() {
    if (scopeCv.hidden) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1), w = scopeCv.clientWidth, h = scopeCv.clientHeight;
    if (scopeCv.width !== Math.round(w * dpr)) { scopeCv.width = Math.round(w * dpr); scopeCv.height = Math.round(h * dpr); }
    sg.setTransform(dpr, 0, 0, dpr, 0, 0);
    sg.clearRect(0, 0, w, h);
    const range = run.made.range || 5, mid = h / 2, y = (v) => mid - (v / range) * (h / 2 - 8);
    sg.strokeStyle = 'rgba(140,160,200,.3)'; sg.lineWidth = 1; sg.beginPath(); sg.moveTo(0, mid); sg.lineTo(w, mid); sg.stroke();
    sg.font = '11px ui-monospace, monospace'; sg.textBaseline = 'top';
    run.traces.forEach((tr, k) => {
      const n = tr.v.length, have = Math.min(tr.n, n);
      sg.strokeStyle = sg.fillStyle = TRACES[k % TRACES.length]; sg.lineWidth = 1.4; sg.beginPath();
      for (let i = 0; i < have; i++) { const v = tr.v[(tr.n - have + i) % n], px = w - (have - 1 - i) * (w / n); if (i) sg.lineTo(px, y(v)); else sg.moveTo(px, y(v)); }
      sg.stroke();
      sg.fillText(`${tr.ref} ${tr.net}  ${si(netVolts(tr.net) ?? 0, 'V')}`, 8 + k * 150, 4);
    });
    sg.fillStyle = DIM; sg.textAlign = 'right'; sg.fillText(`±${range} V`, w - 6, 4); sg.textAlign = 'left';
  }

  // ---- what is under the pointer --------------------------------------------------------------------------------------
  /** A pin or a wire's end near a point (in mm), for a wire to join: [x, y] or null. */
  function nearPoint([x, y], reach = 7 / view.zoom) {
    let best = null, least = reach;
    const take = (px, py) => { const d = Math.hypot(px - x, py - y); if (d < least) { least = d; best = [px, py]; } };
    for (const [ref, part] of parts()) for (const pin of Object.keys(sym(part)?.pins ?? {})) take(...pinXY(part, pin));
    for (const w of data.wires) if ((w[4] ?? 1) === sheet) { take(w[0], w[1]); take(w[2], w[3]); }
    return best;
  }
  const toSeg = (x, y, w) => { const dx = w[2] - w[0], dy = w[3] - w[1], t = Math.max(0, Math.min(1, ((x - w[0]) * dx + (y - w[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(x - w[0] - t * dx, y - w[1] - t * dy); };
  function under([x, y]) {
    const reach = 6 / view.zoom;
    for (const [ref, part] of [...parts()].reverse()) {
      const b = box(part), s = sym(part);
      if (!s) continue;
      // back into the symbol's own millimetres: undo the move, the turn and the mirror
      let lx = x - part.at[0], ly = y - part.at[1];
      const rot = part.rot ?? 0;
      if (rot === 90) [lx, ly] = [ly, -lx]; else if (rot === 180) [lx, ly] = [-lx, -ly]; else if (rot === 270) [lx, ly] = [-ly, lx];
      if (part.mirror) lx = -lx;
      if (lx >= b[0] - 0.6 && lx <= b[2] + 0.6 && ly >= b[1] - 0.6 && ly <= b[3] + 0.6) return { id: `p:${ref}`, ref, part };
    }
    for (let i = data.labels.length - 1; i >= 0; i--) { const lab = data.labels[i]; if ((lab.sheet ?? 1) === sheet && Math.hypot(lab.at[0] - x, lab.at[1] - y) < reach * 1.5) return { id: `l:${i}`, label: lab }; }
    for (let i = data.wires.length - 1; i >= 0; i--) { const w = data.wires[i]; if ((w[4] ?? 1) === sheet && toSeg(x, y, w) < reach) return { id: `w:${i}`, wire: w, net: wireNet[i] }; }
    return null;
  }
  /** A corner between two points: along x, then along y. */
  const elbow = (a, b) => (Math.abs(a[0] - b[0]) < 0.01 || Math.abs(a[1] - b[1]) < 0.01 ? [b] : [[b[0], a[1]], b]);

  function status() {
    const el = $('#schStatus');
    if (!data) { el.textContent = ''; return; }
    const hit = hover;
    let words = '';
    if (hit?.ref) {
      const of = run.on ? run.made.of[hit.ref] : null, part = hit.part;
      words = `${hit.ref}${part.value ? ` ${part.value}` : ''}`;
      if (of?.id && of.model !== 'rail') {
        const i = run.sim.currents(of.id), pins = of.pins;
        if (pins.length === 2) { const v = (netVolts(net.pins[`${hit.ref}.${pins[0]}`]) ?? 0) - (netVolts(net.pins[`${hit.ref}.${pins[1]}`]) ?? 0); words += `   ${si(v, 'V')} across, ${si(i[0], 'A')} through, ${si(Math.abs(v * i[0]), 'W')}`; }
        else words += `   ${pins.map((p, k) => `${p} ${si(netVolts(net.pins[`${hit.ref}.${p}`]) ?? 0, 'V')} ${si(i[k] ?? 0, 'A')}`).join(' · ')}`;
      }
    } else if (hit?.wire || hit?.label) {
      const name = hit.net ?? hit.label?.net;
      words = name ? `net ${name}${run.on && netVolts(name) !== null ? `   ${si(netVolts(name), 'V')}` : ''}   ${(net.nets[name] ?? []).length} pins` : 'a wire that joins no pin';
    }
    el.textContent = run.failed || words || (tool === 'wire' ? 'wire: click a pin or a point, click again for a corner, end on a pin or with a double click · Esc: leave' : tool === 'label' ? 'label: click a wire or a pin, then type the net\'s name' : tool === 'place' ? 'click to put one down, R to turn it, Esc when done' : '');
    el.classList.toggle('err', !!run.failed);
  }

  // ---- changing it ------------------------------------------------------------------------------------------------------
  function nextRef(prefix) {
    for (let n = 1; ; n++) if (!data.parts[`${prefix}${n}`]) return `${prefix}${n}`;
  }
  function addWire(a, b) {
    for (const p of elbow(a, b)) { if (Math.hypot(p[0] - a[0], p[1] - a[1]) > 0.01) data.wires.push([r4(a[0]), r4(a[1]), r4(p[0]), r4(p[1]), ...(sheet > 1 ? [sheet] : [])]); a = p; }
  }
  function removeSelected() {
    if (!sel.size) return;
    edit(() => {
      const wires = new Set(), labels = new Set();
      for (const id of sel) { if (id[0] === 'p') delete data.parts[id.slice(2)]; else if (id[0] === 'w') wires.add(Number(id.slice(2))); else labels.add(Number(id.slice(2))); }
      data.wires = data.wires.filter((_, i) => !wires.has(i));
      data.labels = data.labels.filter((_, i) => !labels.has(i));
      sel.clear();
    });
  }
  function turnSelected(mirror) {
    const refs = [...sel].filter((id) => id[0] === 'p').map((id) => id.slice(2));
    if (tool === 'place' && placing) { if (mirror) placing.mirror = !placing.mirror; else placing.rot = ((placing.rot ?? 0) + 90) % 360; draw(); return; }
    if (!refs.length) return;
    edit(() => { for (const ref of refs) { const p = data.parts[ref]; if (mirror) { if (p.mirror) delete p.mirror; else p.mirror = true; } else { p.rot = ((p.rot ?? 0) + 90) % 360; if (!p.rot) delete p.rot; } } });
  }
  function askName(at, start, then) {
    const input = $('#schAsk'), [px, py] = toScreen(...at);
    input.hidden = false; input.value = start; input.style.left = `${px}px`; input.style.top = `${py - 30}px`;
    input.focus(); input.select();
    const done = () => { input.hidden = true; input.onkeydown = input.onblur = null; cv.focus(); };
    input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Escape') done(); else if (e.key === 'Enter') { const v = input.value.trim(); done(); if (v) then(v); } };
    input.onblur = done;
  }
  function setTool(next, kind = null) {
    tool = next; wireFrom = null;
    placing = next === 'place' ? { kind, ...(library[kind].value ? { value: library[kind].value } : {}), ...(sheet > 1 ? { sheet } : {}) } : null;
    room.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
    list.querySelectorAll('[data-kind]').forEach((b) => b.classList.toggle('on', b.dataset.kind === placing?.kind));
    cv.style.cursor = tool === 'select' ? '' : 'crosshair';
    status(); draw();
  }

  cv.tabIndex = 0;
  const at = (e) => { const r = cv.getBoundingClientRect(); return toWorld(e.clientX - r.left, e.clientY - r.top); };
  cv.addEventListener('contextmenu', (e) => e.preventDefault());
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    const before = at(e);
    view.zoom = Math.max(0.5, Math.min(40, view.zoom * Math.exp(-e.deltaY * 0.0015)));
    const after = at(e);
    view.x += before[0] - after[0]; view.y += before[1] - after[1];
    draw();
  }, { passive: false });
  cv.addEventListener('pointerdown', (e) => {
    if (!data) return;
    cv.focus(); cv.setPointerCapture(e.pointerId);
    const p = at(e);
    mouse = p;
    if (e.button !== 0) { drag = { kind: 'pan', px: e.clientX, py: e.clientY, x: view.x, y: view.y }; return; }
    if (tool === 'place') {
      const kind = placing.kind;
      edit(() => { data.parts[nextRef(library[kind].ref === '#' ? '#' : library[kind].ref)] = { ...placing, at: [r4(snap(p[0])), r4(snap(p[1]))] }; });
      return;
    }
    if (tool === 'wire') {
      const to = nearPoint(p) ?? [snap(p[0]), snap(p[1])];
      if (!wireFrom) { wireFrom = to; draw(); return; }
      const from = wireFrom, ends = !!nearPoint(p) || data.wires.some((w) => (w[4] ?? 1) === sheet && toSeg(to[0], to[1], w) < 0.02);
      if (Math.hypot(to[0] - from[0], to[1] - from[1]) > 0.01) edit(() => addWire(from, to));
      wireFrom = ends || e.detail > 1 ? null : to;
      draw(); return;
    }
    if (tool === 'label') {
      const hit = nearPoint(p), on = hit ?? (() => { const u = under(p); return u?.wire ? [snap(p[0]), snap(p[1])] : null; })();
      if (!on) { hooks.notice('a label goes on a wire or a pin'); return; }
      askName(on, '', (name) => { if (/[\s"'\\]/.test(name)) return hooks.notice('a net\'s name has no spaces or quotes'); edit(() => data.labels.push({ net: name.slice(0, 48), at: [r4(on[0]), r4(on[1])], ...(sheet > 1 ? { sheet } : {}) })); });
      return;
    }
    const hit = under(p);
    if (run.on && hit?.ref && ['switch', 'button', 'input'].includes(hit.part.kind)) {      // while it runs, a switch is thrown by a click
      const closed = hit.part.kind === 'button' ? true : !hit.part.closed, of = run.made.of[hit.ref];
      if (hit.part.kind === 'button') { run.sim.set(of.id, { closed: true }); drag = { kind: 'press', ref: hit.ref }; draw(); return; }
      edit(() => { if (closed) hit.part.closed = true; else delete hit.part.closed; }, true);
      run.sim.set(of.id, of.model === 'input' ? { v: closed ? (data.logic ?? 5) : 0 } : { closed });
      return;
    }
    if (!hit) {
      if (!e.shiftKey) sel.clear();
      drag = e.shiftKey ? { kind: 'box', from: p } : { kind: 'pan', px: e.clientX, py: e.clientY, x: view.x, y: view.y };
      info(); draw(); return;
    }
    if (e.shiftKey) { if (sel.has(hit.id)) sel.delete(hit.id); else sel.add(hit.id); } else if (!sel.has(hit.id)) { sel.clear(); sel.add(hit.id); }
    drag = { kind: 'move', from: p, moved: false, start: snapshot() };
    info(); draw();
  });
  cv.addEventListener('pointermove', (e) => {
    if (!data) return;
    const p = at(e);
    mouse = p;
    if (drag?.kind === 'pan') { view.x = drag.x - (e.clientX - drag.px) / view.zoom; view.y = drag.y + (e.clientY - drag.py) / view.zoom; }
    else if (drag?.kind === 'move' && !readonly) {
      const dx = snap(p[0] - drag.from[0]), dy = snap(p[1] - drag.from[1]);
      if (dx || dy) {
        if (!drag.moved) { undo.push(drag.start); redo = []; drag.moved = true; }
        drag.from = [drag.from[0] + dx, drag.from[1] + dy];
        for (const id of sel) {
          if (id[0] === 'p') { const part = data.parts[id.slice(2)]; part.at = [r4(part.at[0] + dx), r4(part.at[1] + dy)]; }
          else if (id[0] === 'w') { const w = data.wires[Number(id.slice(2))]; w[0] = r4(w[0] + dx); w[1] = r4(w[1] + dy); w[2] = r4(w[2] + dx); w[3] = r4(w[3] + dy); }
          else { const lab = data.labels[Number(id.slice(2))]; lab.at = [r4(lab.at[0] + dx), r4(lab.at[1] + dy)]; }
        }
        worked();
      }
    } else if (!drag) { const was = hover?.id; hover = under(p); if (hover?.id !== was || run.on) status(); }
    draw();
  });
  cv.addEventListener('pointerup', (e) => {
    if (drag?.kind === 'move' && drag.moved) changed();
    if (drag?.kind === 'press') { run.sim?.set(run.made.of[drag.ref].id, { closed: false }); }
    if (drag?.kind === 'box') {
      const [x0, x1] = [drag.from[0], mouse[0]].sort((a, b) => a - b), [y0, y1] = [drag.from[1], mouse[1]].sort((a, b) => a - b), inside = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
      for (const [ref, part] of parts()) if (inside(...part.at)) sel.add(`p:${ref}`);
      data.wires.forEach((w, i) => { if ((w[4] ?? 1) === sheet && inside(w[0], w[1]) && inside(w[2], w[3])) sel.add(`w:${i}`); });
      data.labels.forEach((lab, i) => { if ((lab.sheet ?? 1) === sheet && inside(...lab.at)) sel.add(`l:${i}`); });
      info();
    }
    drag = null; cv.releasePointerCapture?.(e.pointerId); draw();
  });
  cv.addEventListener('dblclick', (e) => { const hit = under(at(e)); if (tool === 'select' && hit?.ref) { sel.clear(); sel.add(hit.id); info(); room.querySelector('#schValue')?.focus(); } });
  cv.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase(), mod = e.metaKey || e.ctrlKey;
    if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) back(redo, undo); else back(undo, redo); return; }
    if (mod && k === 's') { e.preventDefault(); save(); return; }
    if (mod || e.altKey) return;
    if (k === 'escape') { if (wireFrom) { wireFrom = null; draw(); } else setTool('select'); }
    else if (k === 'w') setTool('wire'); else if (k === 'l') setTool('label');
    else if (k === 'r') turnSelected(false); else if (k === 'x') turnSelected(true);
    else if (k === 'delete' || k === 'backspace') removeSelected();
    else if (k === 'f') fitView();
    else if (k === ' ') { e.preventDefault(); if (run.on) stopSim(); else startSim(); }
    else return;
    e.stopPropagation();
  });
  room.querySelectorAll('[data-tool]').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
  $('#schRot').onclick = () => turnSelected(false);
  $('#schMirror').onclick = () => turnSelected(true);
  $('#schDel').onclick = removeSelected;
  $('#schUndo').onclick = () => back(undo, redo);
  $('#schRedo').onclick = () => back(redo, undo);
  $('#schFit').onclick = fitView;
  $('#schRun').onclick = () => { if (run.on) stopSim(); else startSim(); };
  $('#schReset').onclick = () => { if (run.on) startSim(); };
  $('#schSpeed').oninput = () => { run.paced = true; };      // the person's own pace from here on
  $('#schPcb').onclick = () => note && hooks.pcb?.(note);
  new ResizeObserver(draw).observe(cv);

  // ---- the bar, the list beside the view, what is said of the circuit ---------------------------------------------------
  function bar() {
    $('#schPath').textContent = note ? `${note}.py · CIRCUIT` : '';
    $('#schDirty').hidden = !dirty;
    $('#schRun').textContent = run.on ? '■ Stop' : '▶ Run';
    $('#schRun').classList.toggle('on', run.on);
    $('#schTime').textContent = run.on ? $('#schTime').textContent : '';
    const n = data ? sheetCount() : 1;
    $('#schSheets').innerHTML = n > 1 ? Array.from({ length: n }, (_, i) => `<button class="${sheet === i + 1 ? 'on' : ''}" data-sheet="${i + 1}" title="${esc(data.sheets?.[i] ?? `sheet ${i + 1}`)}">${i + 1}</button>`).join('') : '';
    $('#schSheets').querySelectorAll('button').forEach((b) => { b.onclick = () => { sheet = Number(b.dataset.sheet); sel.clear(); bar(); info(); fitView(); }; });
    $('#schEmpty').hidden = !!note;
    $('#schEmpty').innerHTML = note ? '' : 'No circuit in this project yet.<br>Start one with <b>New circuit</b> on the left, or ask your agent: a Note with a <span class="mono">CIRCUIT</span> in it.';
    $('#schPcb').hidden = !note || !hooks.notes().find((n2) => n2.name === note)?.board;
    status();
  }
  function drawList() {
    if (!hooks.project()) { list.innerHTML = '<p class="muted">no project open</p>'; return; }
    const rows = hooks.notes().filter((n) => n.circuit);
    const circuits = rows.map((n) => `<button class="docs-file${n.name === note ? ' on' : ''}" data-open="${esc(n.name)}" title="${esc(n.name)}.py">${esc(n.name)}${n.board ? ' <span class="muted">· board</span>' : ''}</button>`).join('');
    const kinds = Object.entries(library ?? {});
    const palette = GROUPS.map(([group, title]) => `<div class="docs-group">${title}</div><div class="sch-palette">${kinds.filter(([, k]) => k.group === group).map(([kind, k]) =>
      `<button data-kind="${kind}" class="${placing?.kind === kind ? 'on' : ''}" title="${esc(k.name)}: click, then click on the sheet">${esc(k.name.replace(/ \(.*$/, ''))}</button>`).join('')}</div>`).join('');
    list.innerHTML = `<div class="docs-group">Circuits</div>${circuits || '<p class="muted mats-none">none yet</p>'}
      <button class="docs-file sch-new" id="schNew" title="a Note with an empty circuit and a small board">＋ New circuit</button>
      <input id="schNewName" class="sch-newname" placeholder="its name: blinker   (Enter)" spellcheck="false" hidden>
      ${note && !readonly ? palette : ''}`;
    list.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => open(b.dataset.open); });
    list.querySelectorAll('[data-kind]').forEach((b) => { b.onclick = () => setTool('place', b.dataset.kind); });
    list.querySelector('#schNew').onclick = () => {
      const input = list.querySelector('#schNewName');
      input.hidden = false; input.focus();
      input.onkeydown = async (e) => {
        if (e.key === 'Escape') { input.hidden = true; return; }
        if (e.key !== 'Enter') return;
        const name = input.value.trim().toLowerCase().replace(/[\s-]+/g, '_');
        if (!NAME_RE.test(name)) { hooks.notice('a name of lowercase letters, digits and _, starting with a letter'); return; }
        const r = await hooks.call(`/p/${hooks.project()}/electronics`, 'POST', { name });
        if (r.status !== 200) { hooks.tell(r.data.error ?? 'not made'); return; }
        await hooks.saved?.();
        await open(name);
      };
    };
  }
  function info() {
    const el = $('#schInfo');
    if (!data) { el.innerHTML = ''; return; }
    const refs = [...sel].filter((id) => id[0] === 'p').map((id) => id.slice(2));
    let card = '';
    if (refs.length === 1 && sel.size === 1) {
      const ref = refs[0], part = data.parts[ref], k = library[part.kind], pins = Object.keys(sym(part)?.pins ?? {});
      const tune = part.kind === 'pot' ? `<label class="sch-row">wiper <input type="range" id="schPos" min="0" max="1" step="0.01" value="${part.pos ?? 0.5}"></label>` : '';
      card = `<div class="card"><h3>${esc(ref)} <span class="muted">${esc(k?.name ?? part.symbol ?? '')}</span></h3><div class="body">
        <label class="sch-row">value <input id="schValue" value="${esc(part.value ?? '')}" spellcheck="false" placeholder="${esc(k?.value ?? '')}"></label>${tune}
        <label class="sch-row">footprint <input id="schFoot" value="${esc(part.footprint ?? '')}" spellcheck="false" placeholder="on the board: R0603"></label>
        <div class="sch-pins">${pins.map((pin) => `<div><span class="k mono">${esc(pin)}</span><span class="v mono">${esc(net.pins[`${ref}.${pin}`] ?? '')}${run.on && netVolts(net.pins[`${ref}.${pin}`]) !== null ? ` · ${si(netVolts(net.pins[`${ref}.${pin}`]), 'V')}` : ''}</span></div>`).join('')}</div>
        ${k?.sim ? '' : '<p class="muted">drawn only: Monet has no model of it, so its pins float when the circuit runs</p>'}</div></div>`;
    } else if (sel.size) card = `<div class="card"><h3>${sel.size} selected</h3><div class="body muted">drag to move · R turns · X mirrors · Delete takes away</div></div>`;
    const f = facts?.circuit, real = Object.values(data.parts).filter((p) => !['rail', 'ground', 'probe'].includes(p.kind)).length;
    const wrong = [...net.shorts.map((s) => `${s.join(' and ')} are joined: one net under ${s.length} names`), ...net.loose.map((n) => `the label ${n} touches no wire and no pin`)];
    const b = facts?.board, differs = b?.differs ?? [];
    el.innerHTML = `${card}<div class="card"><h3>Circuit</h3><div class="body">
        <div class="row"><span class="k">parts</span><span class="v">${real}</span></div><div class="row"><span class="k">nets</span><span class="v">${Object.keys(net.nets).length}</span></div>
        <div class="row"><span class="k">pins joined to nothing</span><span class="v">${net.single.length}</span></div>
        ${wrong.map((w) => `<div class="why err">${esc(w)}</div>`).join('')}
        ${net.single.length ? `<details class="sch-more"><summary class="muted">which pins</summary><div class="mono muted">${esc(net.single.slice(0, 80).join('  '))}</div></details>` : ''}
        ${f?.problems?.length && !wrong.length ? f.problems.map((w) => `<div class="why err">${esc(w)}</div>`).join('') : ''}</div></div>
      ${b ? `<div class="card"><h3>Against the board</h3><div class="body">${differs.length ? differs.slice(0, 8).map((w) => `<div class="why err">${esc(w)}</div>`).join('') : `<div class="fact ok">the board's pads are joined as this schematic says${dirty ? ' (as last written)' : ''}</div>`}</div></div>` : ''}
      <div class="card"><h3>Nets</h3><div class="body sch-nets">${Object.entries(net.nets).filter(([, pins]) => pins.length > 1).slice(0, 400).map(([name, pins]) => `<button data-net="${esc(name)}" title="${esc(pins.join('  '))}"><span class="mono">${esc(name)}</span><span class="muted">${pins.length}</span></button>`).join('')}</div></div>`;
    const set = (key, input) => { const ref = refs[0], v = input.value.trim(); edit(() => { if (v) data.parts[ref][key] = v; else delete data.parts[ref][key]; }); };
    const value = el.querySelector('#schValue'), foot = el.querySelector('#schFoot'), pos = el.querySelector('#schPos');
    if (value) value.onchange = () => set('value', value);
    if (foot) foot.onchange = () => set('footprint', foot);
    if (pos) pos.oninput = () => { const ref = refs[0], v = Number(pos.value); data.parts[ref].pos = v; dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(save, 700); if (run.on) run.sim.set(ref, { pos: v }); bar(); draw(); };
    el.querySelectorAll('[data-net]').forEach((b) => { b.onclick = () => {      // a net picked: its wires and its pins' parts
      sel.clear();
      wireNet.forEach((n, i) => { if (n === b.dataset.net && (data.wires[i][4] ?? 1) === sheet) sel.add(`w:${i}`); });
      for (const pid of net.nets[b.dataset.net] ?? []) { const ref = pid.slice(0, pid.lastIndexOf('.')); if ((data.parts[ref]?.sheet ?? 1) === sheet) sel.add(`p:${ref}`); }
      draw();
    }; });
  }

  return {
    /** The room is shown: the circuit open before, else the one of the Note that is open, else the first there is. */
    async show(prefer = null) {
      library ??= await loadLibrary();
      const was = project;
      project = hooks.project();
      const rows = hooks.notes().filter((n) => n.circuit);
      const want = prefer && rows.find((n) => n.name === prefer) ? prefer : was === project && note && rows.find((n) => n.name === note) ? note : rows[0]?.name ?? null;
      if (!want) { stopSim(); note = null; data = null; bar(); drawList(); info(); draw(); return; }
      if (want !== note || was !== project) await open(want); else { bar(); drawList(); info(); draw(); }
      cv.focus();
    },
    open,
    /** The project changed on the server: the list again, and the circuit if it was changed there and not here. */
    async poll() {
      if (room.classList.contains('away') || !library) return;
      if (hooks.project() !== project) return this.show();
      drawList();
      if (!note || dirty || saving || drag) return;
      const r = await hooks.call(`/p/${project}/n/${note}/electronics`);
      if (r.status === 200 && r.data.sha !== sha && !dirty) { const keep = { ...view }; take(r.data); view = keep; draw(); hooks.notice(`${note} changed (by your agent, or in another window): shown as it is now`); }
      else if (r.status === 200) { facts = r.data.facts; info(); }
    },
    /** Where a point of the sheet is in the window (mm): for a script that clicks. */
    screenOf(x, y) { const r = cv.getBoundingClientRect(), [px, py] = toScreen(x, y); return [Math.round(r.left + px), Math.round(r.top + py)]; },
    /** A picture of the sheet as it is shown, for the agent's `view`. */
    picture: () => { paint(performance.now()); return cv.toDataURL('image/png'); },
    words: () => (note ? `schematic of ${note}, sheet ${sheet}: ${Object.keys(data.parts).length} parts, ${Object.keys(net.nets).length} nets${run.on ? `, running (t = ${si(run.sim.time, 's')})` : ''}` : 'no circuit open'),
    get note() { return note; },
    get dirty() { return dirty; },
  };
}
