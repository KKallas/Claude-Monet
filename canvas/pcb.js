// The PCB room: the board of a Note (its BOARD and COPPER, plain literals: monet/pcb.py), drawn by the same engine as
// the parts. Every copper layer lies at its own height in the stack (Stack pulls them apart to look between), tracks,
// pads and vias are true shapes, a pour is a mask worked out here (its outline, less the other nets' copper grown by
// the clearance), and the parts on the board are the Note's own build where it draws them, else what their footprints
// say (packages.js: a body with its terminals, legs and pins), each soldered to its pads. Two materials of Monet's do
// the metal, by their shaders (surface.js, as the parts' are): `copper` for every plated metal (pads, legs, pins, the
// copper between the layers) and `solder`. What the server says of the board (not routed, clearance, against the
// schematic) is beside it.
//
// It lies over the room it was opened from, as Docs and Materials do. A part moved or turned rewrites BOARD (a shape:
// the Note then waits for a build), a track or via drawn rewrites COPPER (a fact: nothing waits).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createLook } from './look.js';
import { surfaceMaterial } from './surface.js';
import { packageOf } from './packages.js';
import { gridSheet } from './grid.js';
import { esc } from './markdown.js';

const TOP = '#e5484d', BOTTOM = '#3b82f6', INNER = ['#f5a524', '#2fbf71', '#b56cf5', '#19c2c2', '#e879a6', '#9aa33a'];
const PICKED = '#ffe14d', SPREAD = 12;      // mm between two layers with Stack all the way out
const TIN = '#d2d4d6', BARREL = '#c9a25a', COPPER = '#d08a5c';
// where the project's materials are not at hand: the same two, plainer
const METAL = 'void surface(inout Surface s) {\n  s.color = base(hex(0xd08a5c));\n  s.metalness = 1.0;\n  s.roughness = 0.34;\n}\n';
const SOLDER = 'void surface(inout Surface s) {\n  s.color = base(hex(0xcfd2d4));\n  s.metalness = 1.0;\n  s.roughness = 0.2;\n}\n';
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

/** The colour a layer is drawn in: the top red, the bottom blue, those between each their own. */
export const layerColour = (layers, name) => { const i = layers.indexOf(name); return i <= 0 ? TOP : i === layers.length - 1 ? BOTTOM : INNER[(i - 1) % INNER.length]; };

/** {layer: z of its copper}: as monet/pcb.py stack(). */
export function stackOf(board) {
  const layers = board.layers ?? ['top', 'bottom'], t = board.thickness ?? 1.6;
  if (layers.length === 1) return { [layers[0]]: t };
  const gaps = board.gaps ?? layers.slice(1).map(() => 1), total = gaps.reduce((a, b) => a + b, 0), out = {};
  let z = t;
  layers.forEach((name, i) => { out[name] = r4(z); z -= (gaps[i] ?? 0) * t / total; });
  out[layers.at(-1)] = 0;
  return out;
}
/** A point of a part's footprint on the board: as monet/pcb.py moved(). */
export function moved(part, x, y) {
  if (part.side === 'bottom') x = -x;
  const a = (part.rot ?? 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return [part.at[0] + c * x - s * y, part.at[1] + s * x + c * y];
}
/** A pad as a core and a radius (a point, a line or a box, grown): as monet/pcb.py _pad_core(). */
function padCore(at, size, shape, rot) {
  const a = rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), [w, h] = size, p = (u, v) => [at[0] + c * u - s * v, at[1] + s * u + c * v];
  if (shape === 'round' || (shape === 'oval' && Math.abs(w - h) < 1e-6)) return [[p(0, 0)], Math.min(w, h) / 2];
  if (shape === 'oval') { const r = Math.min(w, h) / 2; return [w > h ? [p(-(w / 2 - r), 0), p(w / 2 - r, 0)] : [p(0, -(h / 2 - r)), p(0, h / 2 - r)], r]; }
  return [[p(-w / 2, -h / 2), p(w / 2, -h / 2), p(w / 2, h / 2), p(-w / 2, h / 2)], 0];
}
const segDist = (a, b, p) => { const dx = b[0] - a[0], dy = b[1] - a[1], d = dx * dx + dy * dy, t = d < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / d)); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
function inside(poly, p) {
  let inn = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [x1, y1] = poly[i], [x2, y2] = poly[j]; if ((y1 > p[1]) !== (y2 > p[1]) && p[0] < x1 + (p[1] - y1) * (x2 - x1) / (y2 - y1)) inn = !inn; }
  return inn;
}
/** How far a point is from a core. */
const coreDist = (pts, p) => (pts.length === 1 ? Math.hypot(pts[0][0] - p[0], pts[0][1] - p[1]) : pts.length === 2 ? segDist(pts[0], pts[1], p)
  : inside(pts, p) ? 0 : Math.min(...pts.map((a, i) => segDist(a, pts[(i + 1) % pts.length], p))));
const middle = (pts) => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
/** From a to b as a board's track goes: at 45° first, then straight. */
function elbow(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.min(Math.abs(dx), Math.abs(dy));
  if (d < 1e-4 || Math.abs(Math.abs(dx) - Math.abs(dy)) < 1e-4) return [b];
  return [[r4(a[0] + Math.sign(dx) * d), r4(a[1] + Math.sign(dy) * d)], b];
}

/** Flat shapes gathered into one geometry: every corner knows its net and what it is of (0 track, 1 pad, 2 via). */
function mesher() {
  const pos = [], role = [], net = [];
  const tri = (a, b, c, ro, ne) => { pos.push(a[0], a[1], 0, b[0], b[1], 0, c[0], c[1], 0); role.push(ro, ro, ro); net.push(ne, ne, ne); };
  const fan = (c, r, from, to, n, ro, ne) => {
    for (let i = 0; i < n; i++) { const a = from + (to - from) * i / n, b = from + (to - from) * (i + 1) / n; tri(c, [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)], [c[0] + r * Math.cos(b), c[1] + r * Math.sin(b)], ro, ne); }
  };
  return {
    /** A core grown by its radius: a disc, a line with round ends, or a box. */
    core(pts, r, ro = 0, ne = 0) {
      if (pts.length === 1) return fan(pts[0], r, 0, Math.PI * 2, r < 0.45 ? 14 : 24, ro, ne);
      if (pts.length === 2) {
        const [a, b] = pts, len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-6) return fan(a, r, 0, Math.PI * 2, 12, ro, ne);
        const nx = -(b[1] - a[1]) / len * r, ny = (b[0] - a[0]) / len * r, at = Math.atan2(b[1] - a[1], b[0] - a[0]), n = r < 0.3 ? 6 : 10;
        tri([a[0] + nx, a[1] + ny], [a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], ro, ne);
        tri([a[0] + nx, a[1] + ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], ro, ne);
        fan(a, r, at + Math.PI / 2, at + Math.PI * 1.5, n, ro, ne); fan(b, r, at - Math.PI / 2, at + Math.PI / 2, n, ro, ne);
        return undefined;
      }
      for (let i = 1; i + 1 < pts.length; i++) tri(pts[0], pts[i], pts[i + 1], ro, ne);
      return undefined;
    },
    get count() { return pos.length / 3; },
    geometry() {
      const g = new THREE.BufferGeometry(), n = pos.length / 3, normal = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) normal[i * 3 + 2] = 1;
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
      g.userData = { role: Uint8Array.from(role), net: Uint16Array.from(net) };
      return g;
    },
  };
}

/** The outline of a core grown by its radius, as lines: what the wire overlay draws of a piece of copper. */
function outline(arr, pts, r) {
  const seg = (a, b) => arr.push(a[0], a[1], 0, b[0], b[1], 0);
  const arc = (c, from, to, n) => { for (let i = 0; i < n; i++) { const a0 = from + (to - from) * i / n, a1 = from + (to - from) * (i + 1) / n; seg([c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)], [c[0] + r * Math.cos(a1), c[1] + r * Math.sin(a1)]); } };
  if (pts.length === 1) return arc(pts[0], 0, Math.PI * 2, 16);
  if (pts.length === 2) {
    const [a, b] = pts, len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) return arc(a, 0, Math.PI * 2, 12);
    const nx = -(b[1] - a[1]) / len * r, ny = (b[0] - a[0]) / len * r, at = Math.atan2(b[1] - a[1], b[0] - a[0]);
    seg([a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny]); seg([a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny]);
    arc(a, at + Math.PI / 2, at + Math.PI * 1.5, 6); arc(b, at - Math.PI / 2, at + Math.PI / 2, 6);
    return undefined;
  }
  pts.forEach((p, i) => seg(p, pts[(i + 1) % pts.length]));
  return undefined;
}

const FACES = [[[1, 0, 0], [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]]], [[-1, 0, 0], [[-1, 1, -1], [-1, -1, -1], [-1, -1, 1], [-1, 1, 1]]],
  [[0, 1, 0], [[1, 1, -1], [-1, 1, -1], [-1, 1, 1], [1, 1, 1]]], [[0, -1, 0], [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]]],
  [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]], [[0, 0, -1], [[-1, 1, -1], [1, 1, -1], [1, -1, -1], [-1, -1, -1]]]];
const ROUND = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

/** Boxes, round wires and balls gathered into one geometry, each corner with a colour; and the boxes' edges as lines. */
function solids() {
  const pos = [], nor = [], col = [], lines = [];
  const put = (p, n, c) => { pos.push(p[0], p[1], p[2]); nor.push(n[0], n[1], n[2]); col.push(c[0], c[1], c[2]); };
  return {
    /** A box: its middle, its size, turned by `a` (radians) about z. */
    box(at, size, a = 0, c = [1, 1, 1]) {
      const co = Math.cos(a), si = Math.sin(a), h = size.map((v) => v / 2);
      const P = (k) => [at[0] + co * k[0] * h[0] - si * k[1] * h[1], at[1] + si * k[0] * h[0] + co * k[1] * h[1], at[2] + k[2] * h[2]];
      for (const [n, q] of FACES) { const N = [co * n[0] - si * n[1], si * n[0] + co * n[1], n[2]], [p0, p1, p2, p3] = q.map(P); for (const p of [p0, p1, p2, p0, p2, p3]) put(p, N, c); }
      ROUND.forEach(([x, y], i) => { const [u, v] = ROUND[(i + 1) % 4]; lines.push(...P([x, y, 1]), ...P([u, v, 1]), ...P([x, y, -1]), ...P([u, v, -1]), ...P([x, y, 1]), ...P([x, y, -1])); });
    },
    /** A round wire from a to b. */
    wire(a, b, r, c = [1, 1, 1], n = 10) {
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(...d);
      if (len < 1e-6) return;
      const z = d.map((v) => v / len), k = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      let u = [z[1] * k[2] - z[2] * k[1], z[2] * k[0] - z[0] * k[2], z[0] * k[1] - z[1] * k[0]];
      const ul = Math.hypot(...u); u = u.map((v) => v / ul);
      const v = [z[1] * u[2] - z[2] * u[1], z[2] * u[0] - z[0] * u[2], z[0] * u[1] - z[1] * u[0]];
      const at = (i) => { const t = i / n * Math.PI * 2, cs = Math.cos(t), sn = Math.sin(t); return [u[0] * cs + v[0] * sn, u[1] * cs + v[1] * sn, u[2] * cs + v[2] * sn]; };
      for (let i = 0; i < n; i++) {
        const n0 = at(i), n1 = at(i + 1), A = (e, m) => [e[0] + m[0] * r, e[1] + m[1] * r, e[2] + m[2] * r];
        put(A(a, n0), n0, c); put(A(a, n1), n1, c); put(A(b, n1), n1, c); put(A(a, n0), n0, c); put(A(b, n1), n1, c); put(A(b, n0), n0, c);
      }
    },
    /** A ball: where a wire bends. */
    ball(at, r, c = [1, 1, 1], n = 8) {
      const P = (i, j) => { const t = i / n * Math.PI * 2, f = j / (n / 2) * Math.PI, s = Math.sin(f); return [s * Math.cos(t), s * Math.sin(t), Math.cos(f)]; };
      const A = (m) => [at[0] + m[0] * r, at[1] + m[1] * r, at[2] + m[2] * r];
      for (let i = 0; i < n; i++) for (let j = 0; j < n / 2; j++) { const q = [P(i, j), P(i, j + 1), P(i + 1, j + 1), P(i + 1, j)]; for (const m of [q[0], q[1], q[2], q[0], q[2], q[3]]) put(A(m), m, c); }
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      return g;
    },
    get lines() { return lines; },
  };
}

// solder between a pad's edge and what it holds: how far in, how far up. Hollow, as solder that has wetted both
const LOFT = [[0, 0], [0.45, 0.1], [0.8, 0.42], [1, 1]];
/** Solder gathered into one geometry: each piece a skin from one ring (the pad's outline) up to another (what stands on it). */
function lofts() {
  const pos = [], idx = [];
  return {
    add(base, top, h, z = 0.03) {
      const o = pos.length / 3, n = base.length;
      for (const [f, g] of LOFT) for (let i = 0; i < n; i++) pos.push(base[i][0] + (top[i][0] - base[i][0]) * f, base[i][1] + (top[i][1] - base[i][1]) * f, z + h * g);
      const [mx, my] = middle(top);
      pos.push(mx, my, z + h);
      for (let s = 0; s + 1 < LOFT.length; s++) for (let i = 0; i < n; i++) { const A = o + s * n + i, B = o + s * n + (i + 1) % n; idx.push(A, B, B + n, A, B + n, A + n); }
      const last = o + (LOFT.length - 1) * n;
      for (let i = 0; i < n; i++) idx.push(last + i, last + (i + 1) % n, last + n);
    },
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    },
  };
}

/** The colour of a part's body, by the letters of its reference. */
function bodyColour(ref) {
  const p = /^[A-Za-z]+/.exec(ref)?.[0].toUpperCase() ?? '';
  return p === 'C' ? '#b89a6a' : p === 'R' ? '#23262d' : p.startsWith('LED') || p === 'D' ? '#e8e4d8' : /^(J|X|P|CN|SV|JP|K)/.test(p) ? '#30343c' : p === 'L' ? '#5a5f6a' : /^(SW|S|BTN)/.test(p) ? '#8a8f99' : '#1d2026';
}

/** hooks: { project(), notes() → the project's rows, call(path, method, body) → {status, data}, tell, notice, saved(),
 *  shader(name) → the GLSL of a material of the project's (Monet's `copper` and `solder` among them), or null,
 *  built(note) → {glb, faces, key} its build as it is now (addresses, and what tells one build from the next), or null, schematic(name): go to the circuit } */
export function createPcb(room, list, hooks) {
  room.innerHTML = `<div class="docs-bar sch-bar">
      <span class="docs-path" id="pcbPath"></span><span class="docs-dirty" id="pcbDirty" title="changed: written to the Note in a moment" hidden>●</span>
      <span class="sp"></span>
      <span class="sch-tools">
        <button data-ptool="select" title="click copper: its net · click a part · drag: turn the board · right-drag: move it · wheel: zoom (Esc)">Select</button><button data-ptool="move" title="drag a part where it goes (M) · R turns it · F puts it on the other side">Move</button><button data-ptool="route" title="draw a track: click a pad or a track of a net, click on, end on its copper or with a double click (T) · V: a via, and on to the next layer">Route</button>
        <span class="docs-sep"></span>
        <button id="pcbRot" title="turn the selected part (R)">⟳</button><button id="pcbFlip" title="the selected part to the other side (F)">⇅</button><button id="pcbDel" title="take away the selected track or via (Delete)">✕</button>
        <button id="pcbUndo" title="undo (Ctrl/⌘-Z)">↶</button><button id="pcbRedo" title="redo (Ctrl/⌘-Shift-Z)">↷</button>
      </span>
      <span class="docs-sep"></span>
      <label class="sch-speed" title="pull the layers apart to look between them: each stays at its place in the stack">stack <input type="range" id="pcbStack" min="0" max="1" step="0.01" value="0"></label>
      <span class="sch-tools pcb-chips" id="pcbLayers" title="click a layer: only it is shown, and tracks are drawn on it · again: all of them · Shift-click: show or hide it · keys 1 2 3 …, 0 for all"></span>
      <span class="sch-tools"><button data-pview="top" title="from above">Top</button><button data-pview="bottom" title="from below, turned over left to right">Bottom</button><button data-pview="iso" title="from the corner">3D</button><button data-pview="fit" title="the whole board in view">Fit</button></span>
      <button id="pcbColours" title="each layer in its own colour and the board seen through, or the board as it is made">Layer colours</button>
      <button id="pcbWire" title="the outline of every piece of copper drawn over the board, each layer in its colour, through the board and the parts; and the parts' edges">Wire</button>
      <button id="pcbSync" title="the schematic's parts onto the board (those with a footprint, beside the board until they are placed) and its nets onto the pads">From schematic</button>
      <button id="pcbSch" title="the circuit of this board, in the Schematic room">Schematic</button>
    </div>
    <div class="docs-body sch-body">
      <div class="sch-stage" id="pcbStage"><canvas id="pcbView"></canvas>
        <div class="sch-status mono" id="pcbStatus"></div><div class="sch-empty muted" id="pcbEmpty" hidden></div></div>
      <div class="sch-side" id="pcbInfo"></div>
    </div>`;
  const $ = (s) => room.querySelector(s);
  const cv = $('#pcbView');
  let three = null, project = null, note = null, board = null, copper = null, sha = null, facts = null, hasCircuit = false;
  let layers = [], zs = {}, items = {}, bodies = [], netIds = new Map(), pads = {};
  let explode = 0, colours = false, wire = false, tool = 'select', active = null, picked = null, route = null, drag = null, down = null, mouse = null;
  let dirty = false, saving = false, saveTimer = 0, owed = {}, undo = [], redo = [], frame = 0, modelOf = '', hoverWords = '', shifted = false;
  const show = { parts: true, solder: true, silk: true, pours: true, rats: true, grid: true }, hidden = new Set();
  /** The board is looked through: a layer hidden, the layers pulled apart, or each in its colour. */
  const through = () => colours || explode > 0.001 || hidden.size > 0;
  /** Are the parts of a side shown: with the outer layer they stand on. */
  const partsOn = (side) => show.parts && !hidden.has(side === 'top' ? layers[0] : layers.at(-1));
  // the two metals, by Monet's materials of those names (the project's own of the same name goes first)
  const plated = (color, common = {}) => surfaceMaterial(hooks.shader?.('copper') || METAL, { color, common: { side: THREE.DoubleSide, ...common } });
  const soldered = () => surfaceMaterial(hooks.shader?.('solder') || SOLDER, { common: { side: THREE.DoubleSide } });

  // ---- the engine: the one the parts are drawn by ---------------------------------------------------------------
  function engine() {
    if (three) return three;
    const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setClearColor('#121620');
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(28, 1, 1, 5000);
    camera.up.set(0, 0, 1);
    const hemi = new THREE.HemisphereLight(0xffffff, 0x556070, 1.1), head = new THREE.DirectionalLight(0xffffff, 1.6);
    scene.add(hemi, camera); camera.add(head);
    const look = createLook(renderer, scene, { hemi, head });
    const controls = new OrbitControls(camera, cv);
    controls.zoomToCursor = true; controls.minDistance = 3; controls.maxDistance = 3000;
    controls.addEventListener('change', draw);
    new ResizeObserver(draw).observe(cv);
    const world = new THREE.Group();
    scene.add(world);
    three = { renderer, scene, camera, controls, look, world, ray: new THREE.Raycaster(), sized: '', first: true };
    return three;
  }
  function draw() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(render);
  }
  function render() {
    if (!three || room.classList.contains('away')) return;
    const { renderer, scene, camera, controls } = three, w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    if (three.sized !== `${w}x${h}`) { three.sized = `${w}x${h}`; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); if (three.first && board) { three.first = false; lookFrom('iso'); } }
    const far = camera.position.distanceTo(controls.target);      // the layers lie hundredths of a mm apart: the near plane follows the eye
    camera.near = Math.max(0.3, far / 60); camera.far = far * 12 + 800; camera.updateProjectionMatrix();
    if (three.grid && board) {      // the grid lies in the board's own plane: on the face looked at, or on the layer drawn on when the board is looked through
      const on = through() ? active : camera.position.z > zOf(layers[0]) / 2 ? layers[0] : layers.at(-1);
      three.grid.position.z = zOf(on) + 0.045 * lift(on);
      three.grid.visible = show.grid;
    }
    renderer.render(scene, camera);
  }
  function lookFrom(where) {
    if (!three || !board) return;
    const all = [...board.outline, ...bodies.flatMap((b) => b.pts)];      // with the parts that still lie beside the board
    const { camera, controls } = three, xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2, w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    const top = zOf(layers[0]), half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), flat = where === 'top' || where === 'bottom';
    const size = flat ? Math.max(h / 2 / half, w / 2 / (half * camera.aspect)) * 1.08 : Math.hypot(w, h, top + 10) / 2 / Math.min(half, half * camera.aspect) * 0.92;
    const dir = where === 'top' ? [0, -0.0012, 1] : where === 'bottom' ? [0, 0.0012, -1] : where === 'fit' ? camera.position.clone().sub(controls.target).normalize().toArray() : [0.42, -0.62, 0.66];
    controls.target.set(cx, cy, top / 2);
    camera.position.set(cx, cy, top / 2).addScaledVector(new THREE.Vector3(...dir).normalize(), size);
    controls.update(); draw();
  }

  // ---- the board, made into what is drawn ---------------------------------------------------------------------------
  const zOf = (name) => (zs[name] ?? 0) + (layers.length - 1 - layers.indexOf(name)) * explode * SPREAD;
  const lift = (name) => { const i = layers.indexOf(name); return i === layers.length - 1 && layers.length > 1 ? -1 : 1; };      // which way a layer faces
  const padsOf = () => {
    const out = {};
    for (const [ref, part] of Object.entries(board.parts ?? {})) {
      const fp = board.footprints?.[part.footprint], under = part.side === 'bottom';
      for (const [name, pad] of Object.entries(fp?.pads ?? {})) {
        const below = (pad.layer === 'bottom') !== under;
        out[`${ref}.${name}`] = { at: moved(part, ...pad.at), size: pad.size, shape: pad.shape ?? 'rect', rot: ((under ? -(pad.rot ?? 0) : (pad.rot ?? 0)) + (part.rot ?? 0)) % 360,
          drill: pad.drill ?? null, layer: pad.drill ? null : below ? layers.at(-1) : layers[0], part: ref };
      }
    }
    return out;
  };

  function build() {
    const t3 = engine(), world = t3.world;
    world.traverse((o) => { o.geometry?.dispose?.(); for (const m of [o.userData.looks ?? o.material ?? []].flat(2)) { m.map?.dispose?.(); m.dispose?.(); } });
    world.clear();
    three.groups = {}; three.pours = []; three.extra = null; three.fit = null; three.real = null; three.grid = null;
    if (!board) { draw(); return; }
    layers = board.layers ?? ['top', 'bottom'];
    zs = stackOf(board);
    if (!layers.includes(active)) active = layers[0];
    pads = padsOf();
    netIds = new Map(Object.keys(copper?.nets ?? {}).map((name, i) => [name, i + 1]));
    const padNet = {};
    for (const [name, n] of Object.entries(copper?.nets ?? {})) for (const pid of n.pads ?? []) padNet[pid] = name;
    // every piece of copper, layer by layer: what is drawn, what a click finds, what a pour keeps clear of
    items = Object.fromEntries(layers.map((name) => [name, []]));
    const drills = [];
    for (const [pid, pad] of Object.entries(pads)) {
      const [pts, r] = padCore(pad.at, pad.size, pad.shape, pad.rot);
      for (const name of pad.layer ? [pad.layer] : layers) items[name].push({ net: padNet[pid] ?? null, part: pad.part, pad: pid, pts, r, role: 1, through: !pad.layer });
      if (pad.drill) drills.push([pad.at[0], pad.at[1], pad.drill]);
    }
    for (const [name, n] of Object.entries(copper?.nets ?? {})) {
      for (const [layer, segs] of Object.entries(n.tracks ?? {})) segs.forEach((s, i) => items[layer]?.push({ net: name, pts: [[s[0], s[1]], [s[2], s[3]]], r: s[4] / 2, role: 0, seg: i }));
      (n.vias ?? []).forEach((v, i) => { for (const layer of layers) items[layer].push({ net: name, pts: [[v[0], v[1]]], r: v[3] / 2, role: 2, via: i, through: true }); drills.push([v[0], v[1], v[2]]); });
    }
    // the board itself: its outline, with the holes that carry no copper
    const shape = new THREE.Shape(board.outline.map((p) => new THREE.Vector2(p[0], p[1])));
    const holes = [...(board.holes ?? [])];
    for (const part of Object.values(board.parts ?? {})) for (const h of board.footprints?.[part.footprint]?.holes ?? []) holes.push([...moved(part, h[0], h[1]), h[2]]);
    for (const h of holes) { const path = new THREE.Path(); path.absarc(h[0], h[1], h[2] / 2, 0, Math.PI * 2, true); shape.holes.push(path); }
    const t = board.thickness ?? 1.6;
    three.slab = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: t, bevelEnabled: false, curveSegments: 24 }),
      new THREE.MeshStandardMaterial({ color: '#1d5c3a', roughness: 0.62, metalness: 0, transparent: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
    three.slab.renderOrder = 5;
    world.add(three.slab);
    three.holes = holes;
    // each layer: its copper, the holes drilled through it, its pours under the tracks, its outline when pulled apart
    const dark = new THREE.MeshBasicMaterial({ color: 0x0b0d13, side: THREE.DoubleSide });
    for (const name of layers) {
      const group = new THREE.Group(), m = mesher(), hm = mesher(), up = lift(name), outer = name === layers[0] || name === layers.at(-1), lines = [];
      const byNet = [...items[name]].sort((a, b) => (netIds.get(a.net) ?? 0) - (netIds.get(b.net) ?? 0));
      // the tracks first, then the pads and vias: two runs of the one geometry, each with its material
      for (const it of byNet) if (it.role === 0) m.core(it.pts, it.r, it.role, netIds.get(it.net) ?? 0);
      const tracks = m.count;
      for (const it of byNet) if (it.role !== 0) m.core(it.pts, it.r, it.role, netIds.get(it.net) ?? 0);
      for (const it of byNet) outline(lines, it.pts, it.r);
      for (const d of drills) hm.core([[d[0], d[1]]], d[2] / 2);
      const geometry = m.geometry();
      geometry.addGroup(0, tracks, 0); geometry.addGroup(tracks, m.count - tracks, 1);
      // as it is made: the pads and vias bare metal (the copper shader, tinned), the tracks of an outer layer under the
      // solder mask, an inner layer bare copper all over; in layer colours: flat, each colour exactly its own
      const metal = plated('#ffffff', { vertexColors: true });
      const made = outer ? [new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.1, side: THREE.DoubleSide }), metal] : [metal, metal];
      const mesh = new THREE.Mesh(geometry, made);
      mesh.userData.looks = [made, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false })];
      const drilled = new THREE.Mesh(hm.geometry(), dark);
      drilled.position.z = 0.02 * up;
      const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(board.outline.map((p) => new THREE.Vector3(p[0], p[1], 0))), new THREE.LineBasicMaterial({ color: layerColour(layers, name) }));
      group.add(mesh, drilled, edge);
      Object.assign(group.userData, { mesh, edge, pours: [] });
      for (const pour of (copper?.pours ?? []).filter((p) => p.layer === name)) {
        const poured = pourMesh(pour, name);
        poured.position.z = -0.012 * up;
        group.add(poured); group.userData.pours.push(poured);
        pour.outline.forEach((q, i) => { const b = pour.outline[(i + 1) % pour.outline.length]; lines.push(q[0], q[1], 0, b[0], b[1], 0); });
      }
      // the wire overlay: the outline of every piece of copper of the layer, seen through the board and the parts
      const wires = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines, 3)),
        new THREE.LineBasicMaterial({ color: layerColour(layers, name), transparent: true, opacity: 0.75, depthTest: false, toneMapped: false }));
      wires.position.z = 0.03 * up; wires.renderOrder = 15;
      group.add(wires); group.userData.wires = wires;
      three.groups[name] = group;
      world.add(group);
    }
    // through the board: a barrel for every via and drilled pad, seen when the layers are pulled apart
    const tube = new THREE.CylinderGeometry(1, 1, 1, 14, 1, true);
    tube.rotateX(Math.PI / 2);
    three.barrels = new THREE.InstancedMesh(tube, plated(BARREL), Math.max(1, drills.length));
    three.barrels.count = drills.length; three.drills = drills;
    world.add(three.barrels);
    silk(); fit(); marks(); sheet();
    three.ghost = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: PICKED, depthTest: false }));
    three.ghost.renderOrder = 20;
    world.add(three.ghost);
    model();
    place(); paint();
  }

  /** A pour: its outline inside the board, less every other net's copper on the layer grown by the clearance, as a
   *  mask the size of its box. Its own net's copper lies in it as it is. */
  function pourMesh(pour, name) {
    const xs = pour.outline.map((p) => p[0]), ys = pour.outline.map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
    const k = Math.min(24, 4096 / Math.max(w, h)), c = Object.assign(document.createElement('canvas'), { width: Math.ceil(w * k), height: Math.ceil(h * k) }), g = c.getContext('2d');
    g.setTransform(k, 0, 0, -k, -x0 * k, (y0 + h) * k);
    const path = (pts) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); };
    g.fillStyle = g.strokeStyle = '#fff'; g.lineJoin = g.lineCap = 'round';
    path(pour.outline); g.fill();
    g.globalCompositeOperation = 'destination-in'; path(board.outline); g.fill();
    g.globalCompositeOperation = 'destination-out';
    const clear = pour.clearance ?? board.rules?.clearance ?? 0.2, edge = board.rules?.edge ?? clear;
    path(board.outline); g.lineWidth = edge * 2; g.stroke();
    for (const hole of three.holes) { g.beginPath(); g.arc(hole[0], hole[1], hole[2] / 2 + edge, 0, Math.PI * 2); g.fill(); }
    for (const it of items[name]) {
      if (it.net === pour.net) continue;
      if (it.pts.length === 1) { g.beginPath(); g.arc(it.pts[0][0], it.pts[0][1], it.r + clear, 0, Math.PI * 2); g.fill(); }
      else if (it.pts.length === 2) { g.beginPath(); g.moveTo(...it.pts[0]); g.lineTo(...it.pts[1]); g.lineWidth = (it.r + clear) * 2; g.stroke(); }
      else { path(it.pts); g.fill(); g.lineWidth = clear * 2; g.stroke(); }
    }
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = three.renderer.capabilities.getMaxAnisotropy();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map, alphaTest: 0.5, roughness: 0.45, metalness: name === layers[0] || name === layers.at(-1) ? 0.1 : 0.9, side: THREE.DoubleSide }));      // under the mask outside, bare copper between
    mesh.position.set(x0 + w / 2, y0 + h / 2, 0);
    mesh.userData.net = pour.net;
    mesh.userData.looks = [mesh.material, new THREE.MeshBasicMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide, toneMapped: false })];
    return mesh;
  }

  /** What is printed on the board: the footprints' lines and the references, and the board's own lines and words. */
  function silk() {
    three.silk = {};
    const xs = board.outline.map((p) => p[0]), ys = board.outline.map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0, k = Math.min(22, 4096 / Math.max(w, h));
    for (const side of ['top', 'bottom']) {
      const m = mesher(), words = [];
      for (const [ref, part] of Object.entries(board.parts ?? {})) {
        if ((part.side ?? 'top') !== side) continue;
        const fp = board.footprints?.[part.footprint];
        for (const s of fp?.silk ?? []) m.core([moved(part, s[0], s[1]), moved(part, s[2], s[3])], (s[4] || 0.12) / 2);
        if (fp?.ref) words.push([...moved(part, fp.ref[0], fp.ref[1]), fp.ref[2] ?? 1, (part.rot ?? 0) % 180, ref]);
      }
      for (const s of copper?.silk?.[side]?.lines ?? []) m.core([[s[0], s[1]], [s[2], s[3]]], (s[4] || 0.12) / 2);
      words.push(...(copper?.silk?.[side]?.text ?? []));
      const group = new THREE.Group();
      if (m.count) group.add(new THREE.Mesh(m.geometry(), new THREE.MeshBasicMaterial({ color: 0xf2f2ea, side: THREE.DoubleSide })));
      if (words.length) {      // the words, written once on a sheet the size of the board
        const c = Object.assign(document.createElement('canvas'), { width: Math.ceil(w * k), height: Math.ceil(h * k) }), g = c.getContext('2d');
        g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
        for (const [x, y, height, rot, text] of words) {
          g.save(); g.translate((x - x0) * k, (y0 + h - y) * k); g.rotate(-(rot ?? 0) * Math.PI / 180); if (side === 'bottom') g.scale(-1, 1);
          g.font = `600 ${Math.max(5, height * 1.25 * k)}px 'Share Tech Mono', ui-monospace, monospace`; g.fillText(text, 0, 0); g.restore();
        }
        const map = new THREE.CanvasTexture(c);
        map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = three.renderer.capabilities.getMaxAnisotropy();
        const sheet = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map, color: 0xf2f2ea, alphaTest: 0.35, side: THREE.DoubleSide }));
        sheet.position.set(x0 + w / 2, y0 + h / 2, 0);
        group.add(sheet);
      }
      three.silk[side] = group;
      three.world.add(group);
    }
  }

  /** The grid, in the board's own plane and a little beyond it (grid.js): 5 mm, 1 mm and, near enough, the 0.25 mm
   *  a part or a track lands on. */
  function sheet() {
    const xs = board.outline.map((p) => p[0]), ys = board.outline.map((p) => p[1]);
    const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys), m = Math.max(12, 0.35 * Math.max(w, h));
    three.grid = gridSheet([0.25, 1, 5], 0.55);
    three.grid.scale.set(w / 2 + m, h / 2 + m, 1);
    three.grid.position.set((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, 0);
    three.world.add(three.grid);
  }

  /** The parts, as far as their footprints say (packages.js): a body with its terminals, legs and pins on every part
   *  the Note drew no body of its own for (three.real: those it did), and the solder on every pad of a part that is
   *  there: a side each, in a frame z up from the face of the board the parts stand on. */
  function fit() {
    for (const o of three.fit ? [...Object.values(three.fit), three.pins, three.fill] : []) { o.removeFromParent(); o.traverse((k) => { k.geometry?.dispose?.(); k.material?.dispose?.(); }); }
    bodies = [];
    const make = () => ({ body: solids(), metal: solids(), solder: lofts() }), made = { top: make(), bottom: make() }, packs = {}, pins = [], fills = [];
    for (const [ref, part] of Object.entries(board.parts ?? {})) {
      const fp = board.footprints?.[part.footprint], body = fp?.body, side = part.side === 'bottom' ? 'bottom' : 'top', other = side === 'top' ? 'bottom' : 'top';
      // where a click finds the part: its body, else the box of its pads
      let box = body ? [body.at?.[0] ?? 0, body.at?.[1] ?? 0, body.size[0], body.size[1]] : null;
      if (!box) { const ps = Object.values(fp?.pads ?? {}); if (!ps.length) continue; const xs = ps.flatMap((q) => [q.at[0] - q.size[0] / 2, q.at[0] + q.size[0] / 2]), ys = ps.flatMap((q) => [q.at[1] - q.size[1] / 2, q.at[1] + q.size[1] / 2]); box = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]; }
      const [bx, by, sx, sy] = box;
      bodies.push({ ref, side, pts: [[bx - sx / 2, by - sy / 2], [bx + sx / 2, by - sy / 2], [bx + sx / 2, by + sy / 2], [bx - sx / 2, by + sy / 2]].map((q) => moved(part, ...q)) });
      const pack = body ? (packs[part.footprint] ??= packageOf(fp)) : null;      // a footprint with no body: nothing stands there, nothing is soldered
      if (!pack) continue;
      const to = (x, y, z) => [...moved(part, x, y), z], a = (part.rot ?? 0) * Math.PI / 180, on = made[side];
      if (!three.real?.has(ref)) {
        on.body.box(to(...pack.body.at), pack.body.size, a, lin(bodyColour(ref)));
        for (const k of pack.metal) on.metal.box(to(...k.at), k.size, a);
        for (const w of pack.wires) on.metal.wire(to(...w.a), to(...w.b), w.r);
        for (const k of pack.balls) on.metal.ball(to(...k.at), k.r);
        for (const k of pack.pins) pins.push({ at: moved(part, ...k.at), r: k.r, up: k.up, out: pack.out, side });
      }
      for (const k of pack.solder) made[k.far ? other : side].solder.add(k.base.map((q) => moved(part, ...q)), k.top.map((q) => moved(part, ...q)), k.h);
      for (const pad of Object.values(fp.pads ?? {})) if (pad.drill) fills.push([...moved(part, ...pad.at), pad.drill / 2 - 0.01]);
    }
    three.fit = {};
    for (const side of ['top', 'bottom']) {
      const group = new THREE.Group(), on = made[side], parts = new THREE.Group();
      parts.add(new THREE.Mesh(on.body.geometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05 })), new THREE.Mesh(on.metal.geometry(), plated(TIN)));
      const edges = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([...on.body.lines, ...on.metal.lines], 3)),
        new THREE.LineBasicMaterial({ color: 0xe6eaf4, transparent: true, opacity: 0.6, toneMapped: false }));
      const solder = new THREE.Mesh(on.solder.geometry(), soldered());
      group.add(parts, edges, solder);
      if (side === 'bottom') group.scale.z = -1;      // the same frame, turned over
      Object.assign(group.userData, { parts, edges, solder });
      three.fit[side] = group;
      three.world.add(group);
    }
    // through the board: the pins (as long as the stack is pulled apart) and the solder in their holes
    const rod = new THREE.CylinderGeometry(1, 1, 1, 12), fill = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);
    rod.rotateX(Math.PI / 2); fill.rotateX(Math.PI / 2);
    three.pins = new THREE.InstancedMesh(rod, plated(TIN), Math.max(1, pins.length));
    three.pins.count = pins.length; three.pinsAt = pins;
    three.fill = new THREE.InstancedMesh(fill, soldered(), Math.max(1, fills.length));
    three.fill.count = fills.length; three.fills = fills;
    three.world.add(three.pins, three.fill);
  }

  /** The parts the Note drew a body for, as it built them (its build as it is now: canvas.js says). A part that is
   *  only the plain block of its footprint in the build is left to fit(): its footprint says more than the block. */
  async function model() {
    const built = shifted ? null : hooks.built?.(note), at = `${project}/${note}/${built?.key ?? ''}`;      // a part moved here: the build is of the board before
    const had = three.real?.size;
    const none = () => { three.model = null; three.real = null; if (had) { fit(); place(); } };
    if (!built) { modelOf = ''; none(); return; }
    modelOf = at;
    let gltf, described;
    try { [gltf, described] = await Promise.all([new GLTFLoader().loadAsync(built.glb), fetch(built.faces).then((r) => r.json())]); } catch { none(); return; }
    if (modelOf !== at || !three || !board) return;
    let mesh = null;
    gltf.scene.traverse((o) => { if (o.isMesh) mesh = o; });
    const g = mesh?.geometry, index = g?.index?.array, t = board.thickness ?? 1.6;
    if (!index) { none(); return; }
    if (!g.attributes.normal) g.computeVertexNormals();
    const colour = new Float32Array(g.attributes.position.count * 3).fill(0.5), sides = { top: [], bottom: [] }, real = new Set();
    for (const part of described.parts ?? []) {
      if (part.name === 'board' || /^keepout/.test(part.name) || part.tris[1] <= 12 || !board.parts[part.name]) continue;      // 12 triangles: a plain block
      const c = lin(bodyColour(part.name)), from = part.tris[0] * 3, to = from + part.tris[1] * 3, side = (part.bbox[2] + part.bbox[5]) / 2 < t / 2 ? 'bottom' : 'top';
      for (let i = from; i < to; i++) { colour.set(c, index[i] * 3); sides[side].push(index[i]); }
      real.add(part.name);
    }
    if (!real.size) { none(); info(); return; }
    g.setAttribute('color', new THREE.BufferAttribute(colour, 3));
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.1, side: THREE.DoubleSide });
    three.model = {};
    for (const side of ['top', 'bottom']) {
      const pg = new THREE.BufferGeometry();
      for (const k of ['position', 'normal', 'color']) pg.setAttribute(k, g.attributes[k]);
      pg.setIndex(sides[side]);
      const drawn = new THREE.Mesh(pg, material);
      drawn.userData.edges = new THREE.LineSegments(new THREE.EdgesGeometry(pg, 32), new THREE.LineBasicMaterial({ color: 0xe6eaf4, transparent: true, opacity: 0.6, toneMapped: false }));
      drawn.add(drawn.userData.edges);
      three.model[side] = drawn;
      three.world.add(drawn);
    }
    three.real = real;
    fit(); place(); info();
  }

  /** What is not yet joined (a line between the pieces of a net) and where the clearance is broken (a ring). */
  function marks() {
    const pts = [];
    for (const groups of Object.values(facts?.board?.pieces ?? {})) {
      const done = [...(groups[0] ?? [])];
      for (const group of groups.slice(1)) {
        let best = null;
        for (const a of group) for (const b of done) { const pa = pads[a]?.at, pb = pads[b]?.at; if (!pa || !pb) continue; const d = Math.hypot(pa[0] - pb[0], pa[1] - pb[1]); if (!best || d < best[0]) best = [d, pa, pb]; }
        if (best) pts.push(new THREE.Vector3(best[1][0], best[1][1], 0), new THREE.Vector3(best[2][0], best[2][1], 0));
        done.push(...group);
      }
    }
    three.rats = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffe14d, depthTest: false, transparent: true, opacity: 0.9 }));
    three.rats.renderOrder = 18;
    const rings = [];
    for (const b of facts?.board?.broken ?? []) for (let i = 0; i < 24; i++) { const a0 = i / 24 * Math.PI * 2, a1 = (i + 1) / 24 * Math.PI * 2; rings.push({ layer: b.layer, a: [b.at[0] + 0.7 * Math.cos(a0), b.at[1] + 0.7 * Math.sin(a0)], b: [b.at[0] + 0.7 * Math.cos(a1), b.at[1] + 0.7 * Math.sin(a1)] }); }
    three.broken = rings;
    three.rings = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xff4d4d, depthTest: false }));
    three.rings.renderOrder = 19;
    three.world.add(three.rats, three.rings);
  }

  /** Everything at its height: the layers where the stack and the Stack slider put them, the parts on the outer ones. */
  function place() {
    if (!three?.groups || !board) return;
    const t = board.thickness ?? 1.6, top = zOf(layers[0]), seen = through();
    for (const name of layers) {
      const group = three.groups[name], up = lift(name), outer = name === layers[0] || name === layers.at(-1);
      group.position.z = zOf(name) + (outer ? 0.024 * up : 0);
      group.visible = !hidden.has(name);
      group.userData.edge.visible = explode > 0.02;
      for (const pour of group.userData.pours) pour.visible = show.pours;
      group.userData.wires.visible = wire;
    }
    three.slab.scale.z = top / t;
    three.slab.material.opacity = seen ? (colours ? 0.34 : 0.5) - 0.2 * explode : 1;
    three.slab.material.depthWrite = !seen;
    three.slab.material.color.set(colours ? '#232a3b' : '#1d5c3a');
    const m = new THREE.Matrix4();
    three.drills.forEach((d, i) => three.barrels.setMatrixAt(i, m.compose(new THREE.Vector3(d[0], d[1], top / 2), new THREE.Quaternion(), new THREE.Vector3(d[2] / 2 + 0.03, d[2] / 2 + 0.03, top))));
    three.barrels.instanceMatrix.needsUpdate = true;
    three.barrels.visible = seen;
    const none = new THREE.Vector3(0, 0, 0), straight = new THREE.Quaternion();
    for (const side of ['top', 'bottom']) {
      const fitted = three.fit[side], face = side === 'top' ? layers[0] : layers.at(-1);
      fitted.position.z = side === 'top' ? top : 0;
      fitted.userData.parts.visible = partsOn(side);
      fitted.userData.edges.visible = wire && partsOn(side);
      fitted.userData.solder.visible = show.parts && show.solder && !hidden.has(face);      // the solder lies on a face of the board, whichever side its part is on
      if (three.model) { three.model[side].position.z = side === 'top' ? top - t : 0; three.model[side].visible = partsOn(side); three.model[side].userData.edges.visible = wire; }
      three.silk[side].position.z = side === 'top' ? top + 0.034 : -0.034;
      three.silk[side].visible = show.silk && !hidden.has(side === 'top' ? layers[0] : layers.at(-1));
    }
    // a pin goes from in its part, through every layer, and out of the far face
    three.pinsAt.forEach((k, i) => {
      const from = k.side === 'top' ? top + k.up : -k.up, to = k.side === 'top' ? -k.out : top + k.out;
      three.pins.setMatrixAt(i, m.compose(new THREE.Vector3(k.at[0], k.at[1], (from + to) / 2), straight, partsOn(k.side) ? new THREE.Vector3(k.r, k.r, Math.abs(from - to)) : none));
    });
    three.pins.instanceMatrix.needsUpdate = true;
    three.fills.forEach((k, i) => three.fill.setMatrixAt(i, m.compose(new THREE.Vector3(k[0], k[1], top / 2), straight, new THREE.Vector3(k[2], k[2], top))));
    three.fill.instanceMatrix.needsUpdate = true;
    three.fill.visible = show.parts && show.solder;
    three.rats.position.z = top + 0.08; three.rats.visible = show.rats;
    three.rings.geometry.setFromPoints(three.broken.flatMap((r) => [new THREE.Vector3(r.a[0], r.a[1], zOf(r.layer) + 0.06 * lift(r.layer)), new THREE.Vector3(r.b[0], r.b[1], zOf(r.layer) + 0.06 * lift(r.layer))]));
    ghost(); draw();
  }

  /** The colours: a layer's own, or the board as it is made; a net picked is bright and the rest stands back. */
  function paint() {
    if (!three?.groups) return;
    const hi = picked?.net ? netIds.get(picked.net) ?? -1 : 0, bright = lin(PICKED);
    for (const name of layers) {
      const group = three.groups[name], mesh = group.userData.mesh, { role, net } = mesh.geometry.userData, col = mesh.geometry.attributes.color;
      const outer = name === layers[0] || name === layers.at(-1), own = new THREE.Color(layerColour(layers, name));
      mesh.material = mesh.userData.looks[colours ? 1 : 0];
      const base = colours ? [lin(own), lin(own.clone().lerp(new THREE.Color('#ffffff'), 0.32)), lin(own.clone().lerp(new THREE.Color('#ffffff'), 0.5))]
        : outer ? [lin('#3f9d68'), lin(TIN), lin(TIN)] : [lin(COPPER), lin(COPPER), lin(BARREL)];
      for (let i = 0; i < role.length; i++) {
        const c = base[role[i]], k = hi === 0 ? 1 : net[i] === hi ? -1 : 0.3;
        if (k < 0) col.setXYZ(i, ...bright); else col.setXYZ(i, c[0] * k, c[1] * k, c[2] * k);
      }
      col.needsUpdate = true;
      for (const pour of group.userData.pours) {
        pour.material = pour.userData.looks[colours ? 1 : 0];
        const c = new THREE.Color(colours ? layerColour(layers, name) : outer ? '#348a5a' : COPPER).multiplyScalar(colours ? 0.5 : 1);
        pour.material.color.copy(hi === 0 ? c : pour.userData.net === picked.net ? new THREE.Color(PICKED).multiplyScalar(0.7) : c.multiplyScalar(0.3));
      }
    }
    ghost(); draw();
  }

  /** The outline of the part that is picked, and the track being drawn. */
  function ghost() {
    if (!three?.ghost) return;
    const pts = [], top = zOf(layers[0]);
    const body = picked?.part ? bodies.find((b) => b.ref === picked.part) : null;
    if (body) {
      const z = body.side === 'top' ? top + 0.1 : -0.1, by = drag?.by ?? [0, 0];
      body.pts.forEach((p, i) => { const q = body.pts[(i + 1) % 4]; pts.push(new THREE.Vector3(p[0] + by[0], p[1] + by[1], z), new THREE.Vector3(q[0] + by[0], q[1] + by[1], z)); });
      if (drag?.by) for (const [pid, pad] of Object.entries(pads)) if (pad.part === body.ref) { const [x, y] = [pad.at[0] + by[0], pad.at[1] + by[1]], r = Math.min(...pad.size) / 2; pts.push(new THREE.Vector3(x - r, y, z), new THREE.Vector3(x + r, y, z), new THREE.Vector3(x, y - r, z), new THREE.Vector3(x, y + r, z)); }
    }
    if (route && mouse) { const z = zOf(active) + 0.09 * lift(active); let a = route.last; for (const b of elbow(route.last, mouse)) { pts.push(new THREE.Vector3(a[0], a[1], z), new THREE.Vector3(b[0], b[1], z)); a = b; } }
    three.ghost.geometry.setFromPoints(pts);
  }

  // ---- reading and writing ---------------------------------------------------------------------------------------------
  function take(got, fresh = true) {
    board = got.board ?? null; copper = got.copper ?? { nets: {} };
    if (board) { copper.nets ??= {}; board.parts ??= {}; board.footprints ??= {}; }
    sha = got.sha; facts = got.facts; hasCircuit = !!got.circuit;
    dirty = false; owed = {}; shifted = false;
    if (fresh) { picked = null; route = null; undo = []; redo = []; }
    build(); bar(); info(); drawList();
  }
  async function open(name, fit = true) {
    project = hooks.project();
    const r = await hooks.call(`/p/${project}/n/${name}/electronics`);
    if (r.status !== 200) { hooks.tell(r.data.error ?? `${name} could not be read`); return false; }
    note = name;
    take(r.data);
    if (fit && board) { three.first = false; lookFrom('iso'); }
    return true;
  }
  const snapshot = () => JSON.stringify({ board, copper });
  /** A change: `what` is 'board' or 'copper'; written a moment later, the picture at once. */
  function edit(what, fn) {
    undo.push(snapshot()); if (undo.length > 24) undo.shift();
    redo = [];
    fn();
    changed(what);
  }
  function changed(what) {
    owed[what] = true; dirty = true;
    if (what === 'board') shifted = true;
    build(); bar(); info();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 600);
  }
  function back(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    ({ board, copper } = JSON.parse(from.pop()));
    route = null;
    owed = { board: true, copper: true };
    changed('board');
  }
  async function save() {
    clearTimeout(saveTimer);
    if (!dirty || saving || !note) return;
    saving = true;
    const sent = snapshot(), at = { project, note }, body = { was: sha, ...(owed.board ? { board } : {}), ...(owed.copper ? { copper } : {}) };
    owed = {};
    const r = await hooks.call(`/p/${project}/n/${note}/electronics`, 'PUT', body);
    saving = false;
    if (at.project !== project || at.note !== note) return;
    if (r.status === 409 && r.data.current) { hooks.notice(`${note} was changed meanwhile (by your agent, or in another window): shown as it is now`); take(r.data.current); return; }
    if (r.status !== 200) { hooks.tell(r.data.error ?? `not saved (${r.status})`); const again = await hooks.call(`/p/${project}/n/${note}/electronics`); if (again.status === 200) take(again.data); return; }
    sha = r.data.sha; facts = r.data.facts;
    dirty = snapshot() !== sent;
    if (dirty) saveTimer = setTimeout(save, 300);
    three.world.remove(three.rats, three.rings); marks(); place();      // what the server says of it now
    bar(); info();
    await hooks.saved?.();
    if (!dirty) shifted = false;
    info();      // whether the Note waits for a build now
  }

  // ---- what is under the pointer ---------------------------------------------------------------------------------------
  function planePoint(e, z) {
    const r = cv.getBoundingClientRect(), { ray, camera } = three;
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    if (Math.abs(d.z) < 1e-9) return null;
    const k = (z - o.z) / d.z;
    return k > 0 ? [o.x + d.x * k, o.y + d.y * k] : null;
  }
  /** The copper or the part under the pointer: the layer the eye meets first comes first. */
  function pick(e, only = null) {
    if (!board || !three) return null;
    const above = three.camera.position.z > zOf(layers[0]) / 2, order = above ? layers : [...layers].reverse();
    const shown = order.filter((n) => !hidden.has(n));
    for (const name of only ? [only] : through() ? shown : shown.slice(0, 1)) {
      const p = planePoint(e, zOf(name));
      if (!p) continue;
      let best = null;
      for (const it of items[name]) { const d = coreDist(it.pts, p) - it.r; if (d <= 0.04 && (!best || it.role > best.role || d < best.d)) best = { ...it, d, layer: name, p }; }
      if (best) return best;
    }
    return only ? null : bodyAt(e);
  }
  /** The part whose body (or whose pads' box) is under the pointer. */
  function bodyAt(e) {
    const above = three.camera.position.z > zOf(layers[0]) / 2;
    for (const side of above ? ['top', 'bottom'] : ['bottom', 'top']) {
      const p = planePoint(e, side === 'top' ? zOf(layers[0]) : 0);
      const body = p && bodies.find((b) => b.side === side && inside(b.pts, p));
      if (body) return { part: body.ref, p, body: true };
    }
    return null;
  }
  /** Where a track joins a piece of copper: a pad's or a via's middle, a track's end if near, else the spot on it. */
  function joinAt(it, p) {
    if (it.pts.length !== 2) return middle(it.pts).map(r4);
    const [a, b] = it.pts, da = Math.hypot(a[0] - p[0], a[1] - p[1]), db = Math.hypot(b[0] - p[0], b[1] - p[1]);
    if (Math.min(da, db) < Math.max(it.r * 2, 0.3)) return (da < db ? a : b).map(r4);
    const dx = b[0] - a[0], dy = b[1] - a[1], t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
    return [r4(a[0] + t * dx), r4(a[1] + t * dy)];
  }
  const grid = (p, e) => { const g = e.shiftKey ? 0.05 : 0.25; return [r4(Math.round(p[0] / g) * g), r4(Math.round(p[1] / g) * g)]; };

  function routeClick(e) {
    if (!route) {
      const hit = pick(e);
      if (!hit?.pts) return hooks.notice('a track starts on a pad, a track or a via');
      if (!hit.net) return hooks.notice(`${hit.pad ?? 'this copper'} is on no net: the schematic joins it to nothing (From schematic brings the nets over)`);
      if (!hit.through) active = hit.layer;
      route = { net: hit.net, last: joinAt(hit, hit.p) };
      picked = { net: hit.net };
      paint(); info(); drawList(); status();
      return undefined;
    }
    const hit = pick(e, active), p = planePoint(e, zOf(active));
    if (!p) return undefined;
    const ends = hit && hit.net === route.net, to = ends ? joinAt(hit, hit.p) : grid(p, e), from = route.last, net = route.net, layer = active;
    const width = board.rules?.width ?? 0.25;
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 1e-4) { if (e.detail > 1) route = null; ghost(); draw(); return undefined; }
    route = ends || e.detail > 1 ? null : { net, last: to };
    edit('copper', () => { let a = from; const segs = ((copper.nets[net].tracks ??= {})[layer] ??= []); for (const b of elbow(from, to)) { segs.push([a[0], a[1], b[0], b[1], width]); a = b; } });
    return undefined;
  }
  function viaHere() {
    if (!route) return;
    const { net, last } = route, drill = board.rules?.drill ?? 0.3, shownLayers = layers.filter((n) => !hidden.has(n));
    edit('copper', () => { (copper.nets[net].vias ??= []).push([last[0], last[1], drill, r4(drill + 0.3)]); });
    active = shownLayers[(shownLayers.indexOf(active) + 1) % shownLayers.length] ?? active;
    drawList(); status();
  }
  function removePicked() {
    if (picked?.seg) { const { net, layer, index } = picked.seg; picked = { net }; edit('copper', () => { copper.nets[net].tracks[layer].splice(index, 1); }); }
    else if (picked?.via !== undefined && picked.net) { const { net, via } = picked; picked = { net }; edit('copper', () => { copper.nets[net].vias.splice(via, 1); }); }
  }
  function turnPicked(flip) {
    const part = picked?.part && board.parts[picked.part];
    if (!part) return;
    edit('board', () => { if (flip) { if (part.side === 'bottom') delete part.side; else part.side = 'bottom'; } else { part.rot = ((part.rot ?? 0) + 90) % 360; if (!part.rot) delete part.rot; } });
  }
  /** A layer alone (again: all of them), and tracks drawn on it; with `toggle`, only shown or hidden. */
  function alone(name, toggle = false) {
    if (!name) hidden.clear();
    else if (toggle) { if (hidden.has(name)) hidden.delete(name); else hidden.add(name); }
    else {
      const was = layers.every((n) => (n === name) !== hidden.has(n));
      hidden.clear();
      if (!was) for (const n of layers) if (n !== name) hidden.add(n);
      active = name;
    }
    if (hidden.has(active)) active = layers.find((n) => !hidden.has(n)) ?? active;
    bar(); drawList(); place(); info();
  }
  function setTool(next) {
    tool = next; route = null;
    room.querySelectorAll('[data-ptool]').forEach((b) => b.classList.toggle('on', b.dataset.ptool === tool));
    cv.style.cursor = tool === 'route' ? 'crosshair' : tool === 'move' ? 'move' : '';
    ghost(); draw(); status();
  }

  cv.tabIndex = 0;
  // before the engine's own listeners: a part being dragged does not turn the board
  cv.addEventListener('pointerdown', (e) => {
    cv.focus();
    down = { x: e.clientX, y: e.clientY, button: e.button };
    if (e.button !== 0 || !board || tool !== 'move') return;
    const ref = pick(e)?.part ?? bodyAt(e)?.part;      // a part is taken by a pad of it, or by its body
    if (!ref) return;
    picked = { part: ref };
    const z = board.parts[ref].side === 'bottom' ? 0 : zOf(layers[0]), from = planePoint(e, z);
    if (!from) return;
    engine().controls.enabled = false;
    drag = { ref, z, from, by: null };
    cv.setPointerCapture(e.pointerId);
    info(); ghost(); draw();
  });
  cv.addEventListener('pointermove', (e) => {
    if (!board || !three) return;
    if (drag) {
      const p = planePoint(e, drag.z);
      if (p) { const g = e.shiftKey ? 0.05 : 0.25; drag.by = [Math.round((p[0] - drag.from[0]) / g) * g, Math.round((p[1] - drag.from[1]) / g) * g]; ghost(); draw(); }
      return;
    }
    if (route) { const hit = pick(e, active), p = planePoint(e, zOf(active)); mouse = hit && hit.net === route.net ? joinAt(hit, hit.p) : p ? grid(p, e) : null; ghost(); draw(); }
    if (e.buttons) return;
    const hit = pick(e);
    hoverWords = !hit ? '' : hit.body ? `${hit.part}  ${board.parts[hit.part].value ?? ''}  ${board.parts[hit.part].footprint}` : `${hit.pad ? `pad ${hit.pad}` : hit.role === 2 ? 'via' : `track ${r4(hit.r * 2)} mm`} · ${hit.net ? `net ${hit.net}` : 'on no net'} · ${hit.through ? 'through' : hit.layer}`;
    status();
  });
  cv.addEventListener('pointerup', (e) => {
    if (drag) {
      const { ref, by } = drag;
      drag = null; engine().controls.enabled = true; cv.releasePointerCapture?.(e.pointerId);
      if (by && (by[0] || by[1])) edit('board', () => { const part = board.parts[ref]; part.at = [r4(part.at[0] + by[0]), r4(part.at[1] + by[1])]; }); else { ghost(); draw(); }
      return;
    }
    if (!down || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || !board) return;
    if (tool === 'route') { routeClick(e); return; }
    const hit = pick(e);
    picked = !hit ? null : hit.body || (tool === 'move' && hit.part) ? { part: hit.part } : { net: hit.net, pad: hit.pad, layer: hit.layer, ...(hit.seg !== undefined ? { seg: { net: hit.net, layer: hit.layer, index: hit.seg } } : {}), ...(hit.via !== undefined ? { via: hit.via } : {}) };
    paint(); info();
  });
  cv.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase(), mod = e.metaKey || e.ctrlKey;
    if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) back(redo, undo); else back(undo, redo); return; }
    if (mod && k === 's') { e.preventDefault(); save(); return; }
    if (mod || e.altKey) return;
    if (k === 'escape') { if (route) { route = null; ghost(); draw(); status(); } else if (picked) { picked = null; paint(); info(); } else setTool('select'); }
    else if (k === 'm') setTool('move'); else if (k === 't') setTool('route');
    else if (k === 'r') turnPicked(false); else if (k === 'f') turnPicked(true);
    else if (k === 'v') viaHere();
    else if (k === 'delete' || k === 'backspace') removePicked();
    else if (k === '0') alone(null);
    else if (/^[1-9]$/.test(k) && layers[Number(k) - 1]) alone(layers[Number(k) - 1]);
    else return;
    e.stopPropagation();
  });
  room.querySelectorAll('[data-ptool]').forEach((b) => { b.onclick = () => setTool(b.dataset.ptool); });
  room.querySelectorAll('[data-pview]').forEach((b) => { b.onclick = () => lookFrom(b.dataset.pview); });
  $('#pcbRot').onclick = () => turnPicked(false);
  $('#pcbFlip').onclick = () => turnPicked(true);
  $('#pcbDel').onclick = removePicked;
  $('#pcbUndo').onclick = () => back(undo, redo);
  $('#pcbRedo').onclick = () => back(redo, undo);
  $('#pcbStack').oninput = () => { explode = Number($('#pcbStack').value); place(); info(); };
  $('#pcbColours').onclick = () => { colours = !colours; bar(); place(); paint(); };
  $('#pcbWire').onclick = () => { wire = !wire; bar(); place(); };
  $('#pcbLayers').onclick = (e) => { const b = e.target.closest('[data-chip]'); if (b) alone(b.dataset.chip, e.shiftKey); };
  $('#pcbSch').onclick = () => note && hooks.schematic?.(note);
  $('#pcbSync').onclick = async () => {
    if (!note) return;
    if (dirty) await save();
    const r = await hooks.call(`/p/${project}/n/${note}/electronics/sync`, 'POST', { was: sha });
    if (r.status !== 200) { hooks.tell(r.data.error ?? 'the schematic could not be brought over'); return; }
    take(r.data, false);
    hooks.notice(r.data.said ?? 'the board has the schematic\'s parts and nets');
    hooks.saved?.();
  };

  // ---- the bar, the list beside the view, what is said of the board ------------------------------------------------------
  function status() {
    $('#pcbStatus').textContent = route ? `net ${route.net} on ${active}: click on, end on its copper or with a double click · V: a via and the next layer · Esc: leave it`
      : hoverWords || (tool === 'route' ? 'route: click a pad, a track or a via to start from' : tool === 'move' ? 'move: drag a part · R turns it · F puts it on the other side · Shift: fine steps' : '');
  }
  function bar() {
    $('#pcbPath').textContent = note ? `${note}.py · BOARD` : '';
    $('#pcbDirty').hidden = !dirty;
    $('#pcbColours').classList.toggle('on', colours);
    $('#pcbWire').classList.toggle('on', wire);
    $('#pcbLayers').innerHTML = board ? layers.map((name, i) => `<button data-chip="${esc(name)}" class="${hidden.has(name) ? '' : 'on'}${name === active ? ' active' : ''}" title="${esc(name)}, ${r4(zs[name])} mm up (key ${i + 1})"><span class="swatch" style="background:${layerColour(layers, name)}"></span>${esc(name)}</button>`).join('') : '';
    $('#pcbSch').hidden = !note || !hasCircuit;
    $('#pcbSync').hidden = !note || !hasCircuit;
    $('#pcbEmpty').hidden = !!board;
    $('#pcbEmpty').innerHTML = board ? '' : note ? `<b>${esc(note)}</b> has no board yet: a <span class="mono">BOARD</span> in the Note (ask your agent, or start a circuit with a board in the Schematic room).`
      : 'No board in this project yet.<br>Start one with <b>New circuit</b> in the Schematic room, or ask your agent: a Note with a <span class="mono">BOARD</span> in it (an Eagle board comes in with <span class="mono">monet.py eagle</span>).';
    room.querySelectorAll('[data-ptool]').forEach((b) => b.classList.toggle('on', b.dataset.ptool === tool));
    status();
  }
  function drawList() {
    if (!hooks.project()) { list.innerHTML = '<p class="muted">no project open</p>'; return; }
    const rows = hooks.notes().filter((n) => n.board);
    const boards = rows.map((n) => `<button class="docs-file${n.name === note ? ' on' : ''}" data-open="${esc(n.name)}" title="${esc(n.name)}.py">${esc(n.name)}</button>`).join('');
    const stack = board ? layers.map((name) => `<label class="pcb-layer${name === active ? ' on' : ''}" title="click the name: tracks are drawn on it"><input type="checkbox" data-layer="${esc(name)}" ${hidden.has(name) ? '' : 'checked'}>
        <span class="swatch" style="background:${layerColour(layers, name)}"></span><span class="name" data-active="${esc(name)}">${esc(name)}</span><span class="muted mono">${r4(zs[name])} mm</span></label>`).join('') : '';
    const shown = [['parts', 'Parts'], ['solder', 'Solder'], ['silk', 'Silk'], ['pours', 'Pours'], ['rats', 'Not routed'], ['grid', 'Grid']].map(([k, words]) => `<label class="pcb-layer"><input type="checkbox" data-show="${k}" ${show[k] ? 'checked' : ''}><span class="name">${words}</span></label>`).join('');
    list.innerHTML = `<div class="docs-group">Boards</div>${boards || '<p class="muted mats-none">none yet</p>'}
      ${board ? `<div class="docs-group">Layers, from the top</div>${stack}<div class="docs-group">Shown</div>${shown}` : ''}`;
    list.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => open(b.dataset.open); });
    list.querySelectorAll('[data-layer]').forEach((b) => { b.onchange = () => alone(b.dataset.layer, true); });
    list.querySelectorAll('[data-active]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); active = b.dataset.active; bar(); drawList(); ghost(); draw(); }; });
    list.querySelectorAll('[data-show]').forEach((b) => { b.onchange = () => { show[b.dataset.show] = b.checked; place(); }; });
  }
  function info() {
    const el = $('#pcbInfo');
    if (!board) { el.innerHTML = ''; return; }
    const f = facts?.board ?? {}, row = (k, v) => `<div class="row"><span class="k">${k}</span><span class="v">${v}</span></div>`;
    let card = '';
    if (picked?.part && board.parts[picked.part]) {
      const p = board.parts[picked.part], ref = picked.part, mine = Object.entries(pads).filter(([, pad]) => pad.part === ref);
      const padNet = {}; for (const [name, n] of Object.entries(copper.nets ?? {})) for (const pid of n.pads ?? []) padNet[pid] = name;
      card = `<div class="card"><h3>${esc(ref)} <span class="muted">${esc(p.value ?? '')}</span></h3><div class="body">
        ${row('footprint', esc(p.footprint))}${row('at', `${r4(p.at[0])}, ${r4(p.at[1])} mm`)}${row('turned', `${p.rot ?? 0}°`)}${row('side', p.side === 'bottom' ? 'bottom' : 'top')}
        <div class="sch-pins">${mine.slice(0, 64).map(([pid]) => `<div><span class="k mono">${esc(pid.slice(ref.length + 1))}</span><span class="v mono">${esc(padNet[pid] ?? '')}</span></div>`).join('')}</div>
        <p class="muted">Move: drag it · R turns · F to the other side. A part moved is a changed shape: the Note waits for a build.</p></div></div>`;
    } else if (picked?.net) {
      const n = copper.nets[picked.net] ?? {}, len = Object.entries(n.tracks ?? {}).map(([layer, segs]) => [layer, segs.reduce((s, t) => s + Math.hypot(t[2] - t[0], t[3] - t[1]), 0)]).filter(([, mm]) => mm > 0);
      const seg = picked.seg && n.tracks?.[picked.seg.layer]?.[picked.seg.index];
      card = `<div class="card"><h3>net <span class="mono">${esc(picked.net)}</span></h3><div class="body">
        ${row('pads', (n.pads ?? []).length)}${len.map(([layer, mm]) => row(`track on ${esc(layer)}`, `${mm.toFixed(1)} mm`)).join('')}${row('vias', (n.vias ?? []).length)}
        ${seg ? `<div class="fact">this track: ${r4(seg[4])} mm wide, ${Math.hypot(seg[2] - seg[0], seg[3] - seg[1]).toFixed(2)} mm on ${esc(picked.seg.layer)} · Delete takes it away</div>` : picked.via !== undefined ? '<div class="fact">this via · Delete takes it away</div>' : ''}
        ${f.pieces?.[picked.net] ? `<div class="why err">not all joined: ${f.pieces[picked.net].length} pieces</div>` : ''}
        <div class="mono muted sch-padlist">${esc((n.pads ?? []).slice(0, 60).join('  '))}</div></div></div>`;
    } else if (picked?.pad) card = `<div class="card"><h3>pad <span class="mono">${esc(picked.pad)}</span></h3><div class="body muted">on no net</div></div>`;
    const unrouted = Object.entries(f.pieces ?? {}), broken = f.broken ?? [], differs = f.differs;
    const drawn = three?.real?.size ?? 0, waits = hooks.notes().find((n) => n.name === note)?.state !== 'built';
    const built = drawn ? `${drawn} as the Note built ${drawn === 1 ? 'it' : 'them'}${drawn < (f.parts ?? 0) ? ', the rest by their footprints' : ''}` : waits ? 'by their footprints: the Note waits for a build' : 'by their footprints';
    const lone = layers.filter((n) => !hidden.has(n));
    el.innerHTML = `${card}<div class="card"><h3>Board</h3><div class="body">
        ${f.size ? row('size', `${f.size[0]} × ${f.size[1]} × ${f.size[2]} mm`) : ''}${row('layers', layers.length)}
        <div class="pcb-stack">${layers.map((name) => `<div class="${hidden.has(name) ? 'off' : ''}"><span class="swatch" style="background:${layerColour(layers, name)}"></span><span>${esc(name)}</span><span class="mono muted">${r4(zs[name])} mm</span></div>`).join('')}</div>
        <p class="muted">${lone.length < layers.length ? `shown: ${esc(lone.join(', ') || 'none')} · 0: all of them. ` : ''}A layer alone: its name in the bar, or its number. Stack pulls them apart, Wire draws every layer's copper through the board.</p>
        ${row('parts', f.parts ?? 0)}${row('pads', f.pads ?? 0)}${row('nets', f.nets ?? 0)}${row('tracks', `${f.tracks ?? 0} · ${f.track_mm ?? 0} mm`)}${row('vias', f.vias ?? 0)}
        ${f.width_min ? row('narrowest track', `${f.width_min} mm`) : ''}${f.drill_min ? row('smallest drill', `${f.drill_min} mm`) : ''}
        ${row('the parts drawn', built)}</div></div>
      <div class="card"><h3>Checked</h3><div class="body">
        <div class="fact ${f.unrouted ? 'bad' : 'ok'}">${f.unrouted ? `${f.unrouted} connection${f.unrouted === 1 ? '' : 's'} not routed` : 'every net is joined by copper'}</div>
        ${unrouted.slice(0, 30).map(([name, groups]) => `<button class="pcb-jump" data-net="${esc(name)}"><span class="mono">${esc(name)}</span><span class="muted">${groups.length} pieces</span></button>`).join('')}
        <div class="fact ${f.clearance_broken ? 'bad' : 'ok'}">${f.clearance_mm == null ? 'no two nets near each other' : `smallest clearance ${f.clearance_mm} mm (the rule: ${f.rules?.clearance} mm)${f.clearance_broken ? ` · broken in ${f.clearance_broken} place${f.clearance_broken === 1 ? '' : 's'}` : ''}`}</div>
        ${broken.slice(0, 20).map((b, i) => `<button class="pcb-jump" data-broken="${i}"><span class="mono">${esc(b.a)} · ${esc(b.b)}</span><span class="muted">${b.mm} mm on ${esc(b.layer)}</span></button>`).join('')}
        ${differs ? `<div class="fact ${differs.length ? 'bad' : 'ok'}">${differs.length ? 'not as the schematic says:' : 'joined as the schematic says'}</div>${differs.slice(0, 12).map((w) => `<div class="why err">${esc(w)}</div>`).join('')}` : ''}
        ${(f.problems ?? []).map((w) => `<div class="why err">${esc(w)}</div>`).join('')}${facts?.error ? `<div class="why err">${esc(facts.error)}</div>` : ''}
        ${dirty ? '<p class="muted">as last written: checked again in a moment</p>' : ''}</div></div>
      <div class="card"><h3>Nets</h3><div class="body sch-nets">${Object.entries(copper.nets ?? {}).slice(0, 500).map(([name, n]) => `<button data-net="${esc(name)}" class="${picked?.net === name ? 'on' : ''}"><span class="mono">${esc(name)}</span><span class="muted">${(n.pads ?? []).length}</span></button>`).join('')}</div></div>`;
    el.querySelectorAll('[data-net]').forEach((b) => { b.onclick = () => { picked = picked?.net === b.dataset.net && !picked.seg ? null : { net: b.dataset.net }; paint(); info(); }; });
    el.querySelectorAll('[data-broken]').forEach((b) => { b.onclick = () => {      // to where the clearance is broken
      const at = broken[Number(b.dataset.broken)], { camera, controls } = three, off = camera.position.clone().sub(controls.target).setLength(Math.min(60, camera.position.distanceTo(controls.target)));
      controls.target.set(at.at[0], at.at[1], zOf(at.layer)); camera.position.copy(controls.target).add(off); controls.update(); draw();
    }; });
  }

  return {
    /** The room is shown: the board open before, else the one of the Note that is open, else the first there is. */
    async show(prefer = null) {
      engine();
      const was = project;
      project = hooks.project();
      const rows = hooks.notes().filter((n) => n.board);
      const want = prefer && rows.find((n) => n.name === prefer) ? prefer : was === project && note && rows.find((n) => n.name === note) ? note : rows[0]?.name ?? null;
      if (!want) { note = null; board = null; copper = null; build(); bar(); drawList(); info(); return; }
      if (want !== note || was !== project) await open(want); else { bar(); drawList(); info(); draw(); }
      cv.focus();
    },
    open,
    /** The project changed on the server: the list again, the board if it was changed there and not here, and the
     *  parts as built once a build of it as it is now has come. */
    async poll() {
      if (room.classList.contains('away') || !three) return;
      if (hooks.project() !== project) return this.show();
      drawList();
      if (!note || dirty || saving || drag || route) return;
      const r = await hooks.call(`/p/${project}/n/${note}/electronics`);
      if (r.status !== 200 || dirty) return;
      if (r.data.sha !== sha) { take(r.data, false); hooks.notice(`${note} changed (by your agent, or in another window): shown as it is now`); return; }
      facts = r.data.facts;
      const built = hooks.built?.(note);
      if (`${project}/${note}/${built?.key ?? ''}` !== (modelOf || `${project}/${note}/`)) { for (const side of ['top', 'bottom']) if (three.model?.[side]) three.world.remove(three.model[side]); await model(); place(); }
      info();
    },
    /** Where a point of the board is in the window (x, y in mm, on a layer or at a height): for a script that clicks. */
    screenOf(x, y, on = layers[0]) {
      const r = cv.getBoundingClientRect(), v = new THREE.Vector3(x, y, typeof on === 'number' ? on : zOf(on)).project(three.camera);
      return [Math.round(r.left + (v.x + 1) / 2 * r.width), Math.round(r.top + (1 - v.y) / 2 * r.height)];
    },
    /** Look at a spot of the board from near: x, y in mm, about `span` mm of it in view, from the direction `from` (for a script that takes a picture). */
    lookAt(x, y, span = 20, from = [0.42, -0.62, 0.66]) {
      const { camera, controls } = three, half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      controls.target.set(x, y, zOf(layers[0]));
      camera.position.copy(controls.target).addScaledVector(new THREE.Vector3(...from).normalize(), span / 2 / half);
      controls.update(); draw();
    },
    /** A picture of the board as it is shown, for the agent's `view`. */
    picture() { if (!three) return null; cancelAnimationFrame(frame); render(); return cv.toDataURL('image/png'); },
    words: () => (board ? `board of ${note}: ${layers.length} layers, ${facts?.board?.parts ?? 0} parts, ${facts?.board?.unrouted ?? 0} not routed, smallest clearance ${facts?.board?.clearance_mm ?? '-'} mm` : 'no board open'),
    get note() { return note; },
    get dirty() { return dirty; },
  };
}
