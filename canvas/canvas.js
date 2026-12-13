// The canvas: see the part, point at it, own the checks. The agent works through the other door (monet/agent.py);
// this page follows along by asking the project for its revision every two seconds.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { angle, closest } from './measure.js';
import { STYLES, PLAIN, createLook } from './look.js';
import { hashOf, watchErrors } from './surface.js';
import { createMaterials, ownColour, MATERIAL_RE } from './materials.js';
import { EDITING, basis, createSketcher, describe as curveWords, frameOf, outline, strokes } from './sketch.js';
import { lengthOf } from './sketch2d.js';
import { IDENTITY, apply, bodyOf, drivers, frames as poseFrames, handle, solve as reachFor, span, tipAt, values as jointValues } from './motion.js';
import { createNavCube } from './navcube.js';
import { dials } from './dial.js';
import { close as closePop, opened, pop, refill } from './pop.js';
import { railWidth } from './rails.js';
import { sideEdge } from './side.js';
import { createTimeline, played, poseAt, valueAt } from './timeline.js';
import { videoWriter, canWrite } from './video.js';
import { createLights } from './lights.js';
import { noteTree, pathsTo, letGoWith } from './tree.js';
import { found as foundNotes, noteStates, prune, query, sift } from './find.js';
import { remote } from './remote.js';
import { createTerminal } from './terminal.js';
import { createDocs } from './docs.js';
import { createSchematic } from './schematic.js';
import { createPcb } from './pcb.js';
import { gridSheet } from './grid.js';
import { createShare } from './share.js';
import { grams, howWords, materialName, materialWords, partWords, poseLines, poseValues, torqueWords } from './facts.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// in place of the browser's alert and confirm: a sheet of the page's own, so it wears the page's skin.
// ask(text, {yes, danger}) resolves true when yes was pressed; Esc or Cancel is false. tell(text) only says it.
function ask(text, { yes = 'OK', no = 'Cancel', danger = false } = {}) {
  const sheet = document.body.appendChild(Object.assign(document.createElement('dialog'), { className: 'ask' }));      // one each: two at once stack
  sheet.innerHTML = `<p class="doc">${esc(text)}</p><form method="dialog"><div class="line"><span style="flex:1"></span>
    ${no ? `<button value="no">${esc(no)}</button>` : ''}<button value="yes" class="${danger ? 'danger' : 'primary'}" autofocus>${esc(yes)}</button></div></form>`;
  sheet.showModal();
  return new Promise((done) => { sheet.onclose = () => { done(sheet.returnValue === 'yes'); sheet.remove(); }; });
}
const tell = (text) => ask(text, { no: null });
const wid = location.pathname.split('/')[2];
// a shared study (/s/<token>): one study of one project, watched by anyone with the link; the page is the same,
// with only what plays the study (share.js beside it). The server's share door answers nothing else
const sharing = location.pathname.startsWith('/s/');
const root = sharing ? `/s/${wid}/api` : `/w/${wid}/api`;
const PALETTE = ['#e26f28', '#2896c8', '#3caa5a', '#be46aa', '#d2aa1e', '#5a64dc', '#dc4650', '#14a096'];
const BASE = new THREE.Color('#b9c2d6'), PICK = new THREE.Color('#ffd23f'), CLASHED = new THREE.Color('#ff3b30');
// an assembly: every part in a colour of its own, quiet enough that a tag or a pointed-at face still stands out
const PARTS = ['#8fa8d6', '#d6a58f', '#9cc7a4', '#c9a3d0', '#d4c58a', '#8fc7cf', '#d49aa8', '#a9b0e0', '#b8cf94', '#e0b48a', '#9fb8b0', '#c7b1a0'];

let terminal = null, docs = null, share = null, mats = null, sch = null, pcb = null;      // terminal.js, docs.js, share.js, materials.js, schematic.js and pcb.js, made further down
async function api(path, method = 'GET', body) {
  const file = body instanceof Blob;      // an archive goes as it is, anything else as JSON
  const r = await fetch(root + path, { method, headers: body ? { 'content-type': file ? 'application/zip' : 'application/json' } : {}, body: file ? body : body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && data.login) { location.href = `/login?next=${encodeURIComponent(location.pathname + location.hash)}`; throw new Error('log in first'); }
  if (r.status === 401 && data.github) { location.href = data.github; throw new Error('sign in with GitHub first'); }
  if (!r.ok) throw new Error(data.error || `error ${r.status}`);
  if (method !== 'GET') terminal?.poke();      // I changed something here: Monet local brings it into the folder
  return data;
}

// what is selected: any mix of points, lines, faces and objects, by their number in this build
const nothing = () => ({ vertex: new Set(), edge: new Set(), face: new Set(), part: new Set(), curve: new Set() });
const NAMES = { vertex: ['point', 'points'], edge: ['line', 'lines'], face: ['face', 'faces'], part: ['object', 'objects'], curve: ['sketch line', 'sketch lines'] };
// a line of a sketch is told by "sketch:number"; this gives the curve, the sketch's plane to place it, and its points in the world
function curveOf(id) {
  const cut = id.lastIndexOf(':'), sketchName = id.slice(0, cut), index = Number(id.slice(cut + 1));
  const tag = S.data?.tags?.[sketchName], curve = tag?.kind === 'sketch' ? tag.curves?.[index] : null;
  return curve ? { sketch: sketchName, index, curve, tag, points: outline(curve, basis(tag.plane)) } : null;
}

// what is on screen
const S = { state: null, project: null, proj: null, note: null, data: null, faces: [], parts: [], edges: [], points: [], hotPart: null, hidden: new Set(),
  room: 'part', over: null, lastPart: null, lastAssembly: null, sketchName: '', sketchRole: '',
  mode: 'face', sel: nothing(), boxTool: false, measuring: false, inspect: null, point: null, hot: null, tagSel: null, rev: null, compare: null, message: '', saveResult: null,
  // Motion: the joints moved by hand and their values, free parts dragged somewhere, what that hits, the joint being made or changed
  pose: {}, freePose: {}, clash: [], edit: null, hotJoint: null, playing: null,
  // a motion study: how see-through each part is (1 solid … 0.05), keyed on its timeline like what is shown
  see: {},
  // Find (find.js): the words every list is narrowed to; the check being changed, and what is typed into it so far
  find: '', editCheck: null, checkDraft: {} };

// ---- the 3D view -------------------------------------------------------------------------------------
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);   // millimetres, Z up, as in the Notes
const view = $('#view'), canvas = $('#gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
renderer.localClippingEnabled = true;
const scene = new THREE.Scene();
// orthographic by default; perspective on request, but a sketch is always drawn square on, orthographic
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 10000), persp = new THREE.PerspectiveCamera(35, 1, 0.1, 10000);
let camera = ortho;
scene.add(ortho, persp);
const hemi = new THREE.HemisphereLight(0xffffff, 0x556070, 1.1), head = new THREE.DirectionalLight(0xffffff, 1.6);
scene.add(hemi);
head.position.set(0.5, 0.8, 1);
camera.add(head);
let saved = {};
try { saved = JSON.parse(localStorage.getItem('monet.view') || '{}'); } catch { /* no storage */ }
const look = createLook(renderer, scene, { hemi, head });
look.set(saved.style ?? 'rendered');
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = false;
controls.screenSpacePanning = true;
const loader = new GLTFLoader();
const groups = { part: new THREE.Group(), a: new THREE.Group(), b: new THREE.Group() };
Object.values(groups).forEach((g) => scene.add(g));
// the Note's lights (LIGHTS), shown in Motion: the light where it lands, beams in smoke, what glows (canvas/lights.js).
// The levels of the lights, the room and the haze are lines on the timeline too ("~name" there)
let lightsWanted = true;
// the view as a video rendered in the background (below, at startFilm): playing under 25 fps starts one by itself
const SMOOTH = 25;
let film = null, filmSeen = new Set(), slow = { from: 0, count: 0 }, ready = false;      // ready: the page is set up (the loop starts before)
// when the view was last used: it is drawn while it is (the render loop, below), and rests when it is not
let lastUse = performance.now(), lastDraw = 0, lastTick = performance.now(), smokeTime = 0, pictures = 0;
function wake() { lastUse = performance.now(); }
try { lightsWanted = localStorage.getItem('monet.lights') !== '0'; } catch { /* no storage */ }
const lamps = createLights({ renderer, scene, look, hooks: { parts: lightParts, camera: () => camera, pattern: patternOf } });
// what a pixels light plays (canvas/pixels.js): the animation's pattern at the timeline's frame (a video's frame while one
// is rendered), else what the Lights card previews, on the view's own clock
const previews = {};
let filmClock = null;      // {anim, frame} while a frame of a video is drawn
function patternOf(light) {
  const anim = filmClock?.anim ?? timeline.anim, frame = filmClock?.frame ?? timeline.frame;
  const keys = anim?.patterns?.[light];
  if (keys?.length) { let k = keys[0]; for (const x of keys) if (x[0] <= frame) k = x; return { spec: k[1], t: frame / (anim.fps || 30) }; }
  return previews[light] ? { spec: previews[light], t: (filmClock ? frame / (anim.fps || 30) : smokeTime / 1000) } : null;
}
function lightParts() {
  return groups.part.children.map((one) => {
    const i = one.userData.part;
    return { name: S.parts.length > 1 ? S.parts[i]?.name : S.note, object: one, mesh: one.children.find((o) => o.isMesh && !o.userData.cap), keepout: isKeepout(i), hidden: S.hidden.has(i),
      tris: one.userData.tris, bbox: S.parts[i]?.bbox };
  });
}
function syncLights() {
  const want = lightsWanted && S.room === 'motion' && !S.compare && !!S.data?.report?.built && lamps.lights.length > 0;
  if (want !== lamps.on) { lamps.enable(want); spread(); }
}
function setLevel(name, value, hand) {
  lamps.level(name, value); wake();
  document.querySelectorAll(`[data-light="${name}"]`).forEach((el) => { if (document.activeElement !== el) el.value = lamps.levels[name]; });
  if (hand) timeline.touched([`~${name}`]);
}
const cut = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
// where the section cuts through material it glows red: the inside of the part, seen through the cut, is drawn flat
// (pushed back further than the faces are, so it never shows at their silhouette)
const capMaterial = new THREE.MeshBasicMaterial({ color: 0xff2a1a, side: THREE.BackSide, toneMapped: false, clippingPlanes: [cut], polygonOffset: true, polygonOffsetFactor: 3, polygonOffsetUnits: 3 });
// in the 2077 skin the cut is neon: the fill hatched on the slant, the hatch drifting, and its outline (where the plane
// meets the faces) a tube of light, a pale hot core in a red halo, the layers added onto the picture so they glow
const cyber = () => document.documentElement.dataset.skin === 'cyber';
const capLight = { uHatch: { value: 0 }, uTime: { value: 0 }, uPitch: { value: 12 } };
capMaterial.onBeforeCompile = (shader) => {
  Object.assign(shader.uniforms, capLight);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform float uHatch;\nuniform float uTime;\nuniform float uPitch;')
    .replace('#include <color_fragment>', `#include <color_fragment>
      diffuseColor.rgb *= mix(1.0, 0.5 + 0.5 * step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / uPitch - uTime)), uHatch);`);
};
capMaterial.customProgramCacheKey = () => 'monet-cap';
const NEON = [[2, 0xffd9de, 1], [5, 0xff2e4c, 0.9], [12, 0xff2e4c, 0.35], [28, 0xff2e4c, 0.12]];     // width px, colour, strength
// (each layer writes depth and draws only where it is nearer: where its segments overlap, at their joints, it is drawn
// once, not added up into a bead; and a wider layer shows only outside the narrower ones, as rings)
const neonMaterials = NEON.map(([linewidth, color, opacity]) => new LineMaterial({ color, linewidth, opacity, transparent: true, depthFunc: THREE.LessDepth, blending: THREE.AdditiveBlending, toneMapped: false }));
let neonDirty = true, neonOn = false;
const wipeA = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), wipeB = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
const box = new THREE.Box3(), size = new THREE.Vector3(), centre = new THREE.Vector3();
let radius = 100, meshes = [], shared = null, edgesOn = true, xray = false, sectionOn = false, sectionFlip = false, explode = 0, partColours = true;
const home = new THREE.Vector3();   // the middle of the assembly as it is put together

// selected lines and points are drawn over everything, thick enough to see
const selLines = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ color: 0xffd23f, linewidth: 3.5, depthTest: false, transparent: true }));
const selDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xffd23f, size: 11, sizeAttenuation: false, depthTest: false, transparent: true }));
// the measured distance: a line between the two nearest points, with its length written beside it
const dimLine = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ color: 0x5fd0ff, linewidth: 2.5, depthTest: false, transparent: true }));
const dimDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0x5fd0ff, size: 9, sizeAttenuation: false, depthTest: false, transparent: true }));
for (const o of [selLines, selDots, dimLine, dimDots]) { o.renderOrder = 10; o.frustumCulled = false; o.visible = false; o.material.toneMapped = false; scene.add(o); }
// a tag that is pointed at in the panel shows through the part, like a hologram: wherever it is, it can be seen
const holo = new THREE.Group();
holo.renderOrder = 8;
scene.add(holo);
// the sketches of the part: what the user drew on its faces, always in sight
const drawn = new THREE.Group();
scene.add(drawn);
// in Motion, the axis of the joint pointed at: a line through the part, the dot at its end the positive way; and the
// tips (a robot's nose): a ring to drag, the joints following
const axes = new THREE.Group();
scene.add(axes);
const tipDots = new THREE.Group();
scene.add(tipDots);
// in Assembly with Place on: the assembly's snap points (SNAPS), where another Note may be put; and the instances put
// there (PLACED) that the agent has not built yet, drawn see-through from their own Notes until it has
const snapDots = new THREE.Group(), ghosts = new THREE.Group();
scene.add(snapDots, ghosts);
// the planes of the part, shown where one is chosen to draw on: Front, Top and Left through its origin are always
// there; the others are planes the user put on faces (tags of kind "plane")
const sheets = new THREE.Group();
scene.add(sheets);
// the ground: a grid at z 0 under what is built (grid.js: 1, 10 and 100 mm), in Part, Assembly and Motion; not in a
// picture or a video, not under a Note's own lights (a dimmed room has no lit floor), not beside a shared study
const ground = gridSheet([1, 10, 100]);
let groundOn = true;
try { groundOn = localStorage.getItem('monet.ground') !== '0'; } catch { /* no storage */ }
ground.visible = false;
scene.add(ground);
const READY = [['front', [0, -1, 0], 0x5b8cff], ['top', [0, 0, 1], 0x4cc38a], ['left', [-1, 0, 0], 0xff6b6b]];
function planes() {
  const out = READY.map(([name, n, colour]) => ({ name, label: name[0].toUpperCase() + name.slice(1), plane: frameOf(n, [0, 0, 0]), colour, ready: true }));
  for (const [name, t] of Object.entries(S.data?.tags ?? {})) if (t.kind === 'plane' && t.plane) out.push({ name, label: name, plane: t.plane, on: t.on ?? null, offset: t.offset ?? 0, base: t.base ?? null, colour: 0xd4832f });
  return out;
}
let shown = [];      // the planes as drawn: with where their sheet is, for clicking on it and for its label
function showPlanes(lit = null) {
  wake();
  for (const o of sheets.children) { o.geometry.dispose(); o.material.dispose(); }
  sheets.clear();
  shown = [];
  const labels = $('#planeLabels');
  const choosing = S.room === 'sketch' && !sketch.state.active && shared && !S.compare;
  if (!choosing) { labels.innerHTML = ''; return; }
  for (const q of planes()) {
    // a sheet a little larger than the part is, seen square on to this plane
    const b = basis(q.plane), lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const v of S.points) {
      const d = new THREE.Vector3(...v.at).sub(b.origin), uv = [d.dot(b.x), d.dot(b.y)];
      for (const k of [0, 1]) { lo[k] = Math.min(lo[k], uv[k]); hi[k] = Math.max(hi[k], uv[k]); }
    }
    if (!S.points.length) { lo.fill(-40); hi.fill(40); }
    const margin = Math.max(4, 0.12 * Math.max(hi[0] - lo[0], hi[1] - lo[1]));
    const half = [(hi[0] - lo[0]) / 2 + margin, (hi[1] - lo[1]) / 2 + margin];
    const c = b.origin.clone().addScaledVector(b.x, (lo[0] + hi[0]) / 2).addScaledVector(b.y, (lo[1] + hi[1]) / 2);
    const corner = (u, v) => c.clone().addScaledVector(b.x, u * half[0]).addScaledVector(b.y, v * half[1]);
    const cs = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([cs[0], cs[1], cs[2], cs[0], cs[2], cs[3]].flatMap((p) => p.toArray()), 3));
    const sheet = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: q.colour, transparent: true, opacity: q.name === lit ? 0.3 : 0.09, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }));
    const rim = strokes([[...cs, cs[0]].map((p) => p.toArray())], q.colour, q.name === lit ? 3 : 1.5, 0.9);
    rim.material.depthTest = true;
    rim.material.resolution.set(view.clientWidth, view.clientHeight);
    sheets.add(sheet, rim);
    shown.push({ ...q, b, centre: c, half, at: cs[3] });
  }
  labels.innerHTML = shown.map((q, i) => `<span data-i="${i}" style="color:#${q.colour.toString(16).padStart(6, '0')}">${esc(q.label)}</span>`).join('');
}
function planeUnder(x, y) {      // the plane whose sheet is under the cursor: the nearest one
  const r = canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2((x / r.width) * 2 - 1, -(y / r.height) * 2 + 1), camera);
  let best = null;
  for (const q of shown) {
    const hit = ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(q.b.normal, q.b.origin), new THREE.Vector3());
    if (!hit) continue;
    const d = hit.clone().sub(q.centre);
    if (Math.abs(d.dot(q.b.x)) > q.half[0] || Math.abs(d.dot(q.b.y)) > q.half[1]) continue;
    const far = hit.distanceTo(ray.ray.origin);
    if (!best || far < best.far) best = { ...q, far };
  }
  return best;
}
const sketch = createSketcher({ scene, camera, controls, canvas, view, corners: () => S.points.map((v) => v.at), changed: () => { roomBar(); showSketches(); renderPanel(true); } });

// compared versions are always drawn plainly: their colours are the distance map
const material = () => new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.8, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });

// what a part is made of and its colour: set per Note (and per part of an assembly, by its name) in the project
function lookOf(part) {
  const looks = S.proj?.looks ?? {}, name = S.parts.length > 1 ? S.parts[part]?.name : S.note;
  // a part of an instance put at a snap point (glass_stack_1/glass_3) looks as its Note does (glass)
  const spec = looks[name] ?? looks[String(name ?? '').split('/').pop().replace(/_\d+$/, '')] ?? {};
  // the part's one material: chosen here (Look), else what the report says it is made of (its Note's MATERIAL,
  // MATERIALS, the project's), else printed PLA; drawn by that material's shader (Materials room, surface.js)
  const all = S.proj?.materials ?? {};
  const made = S.parts.length > 1 ? partFact(name)?.material : S.data?.report?.material?.name;
  const kind = all[spec.material] ? spec.material : all[made] ? made : all[S.proj?.material] ? S.proj.material : 'pla';
  let shader = all[kind]?.files?.['shader.glsl'] || PLAIN;
  if (brokenShaders.has(hashOf(shader))) shader = PLAIN;      // it does not compile: drawn plain (the Materials room says why)
  return { material: kind, chosen: spec.color || null, color: spec.color || ownColour(shader), shader, name, label: all[kind]?.name ?? kind };
}
// the shaders that did not compile on this page, by hashOf(code): their parts are drawn plain until the code changes
const brokenShaders = new Map();
watchErrors(renderer, (key, lines) => {
  if (brokenShaders.has(key)) return;
  brokenShaders.set(key, lines);
  const name = Object.entries(S.proj?.materials ?? {}).find(([, m]) => hashOf(m.files?.['shader.glsl'] ?? '') === key)?.[0];
  notice(`the material ${name ?? ''} does not compile: drawn plain (the Materials room shows why)`);
  mats?.broken(key, lines);
  setTimeout(dress, 0);
});
// what the report says of a part of the assembly, by its name: its material and grams, or that it is a keep-out
let factsOf = { data: null, by: new Map() };
function partFact(name) {
  if (factsOf.data !== S.data) factsOf = { data: S.data, by: new Map((S.data?.report?.parts ?? []).map((q) => [q.name, q])) };
  return factsOf.by.get(name);
}
// a keep-out (keepout_*, or the Note's KEEPOUT) is room to keep clear, a projector's beam: drawn as a glow, not picked
const isKeepout = (i) => S.parts.length > 1 && !!partFact(S.parts[i]?.name)?.keepout;
const KEEPOUT = 0.22;
const keepoutMaterial = () => new THREE.MeshBasicMaterial({ color: 0xfff1a0, transparent: true, opacity: KEEPOUT, depthWrite: false, side: THREE.DoubleSide,
  toneMapped: false, userData: { opacity: KEEPOUT, keepout: true } });

// give every part the material of the style it is shown in
function dress() {
  const edge = look.edge();
  for (const one of groups.part.children) {
    const keep = isKeepout(one.userData.part);
    for (const o of one.children) {
      if (o.userData.cap || o.userData.neon) continue;
      if (o.isMesh) { o.material.dispose(); o.material = keep ? keepoutMaterial() : look.material((({ shader, chosen }) => ({ shader, color: chosen }))(lookOf(one.userData.part))); o.userData.keepout = keep; }
      else if (o.userData.edges && keep) { o.material.color.set(0xfff1a0); o.material.opacity = 0.18; o.material.transparent = true; }
      else if (o.userData.edges) { o.material.color.set(edge.color); o.material.opacity = edge.opacity; o.material.transparent = edge.opacity < 1; }
      else if (o.userData.dots) o.material.color.set(edge.color);
    }
  }
  lamps.restyled(); wake();
  $('#partColours').hidden = !(S.parts.length > 1 && !S.compare && look.style === 'shaded');
  styleAll(); paint();
}

// What lies over the lower part of the view (the timeline, the terminal over it): the picture is drawn for what is
// left. The middle of what is looked at stands in the middle of the part still seen, and Fit fits that part.
const under = { timeline: 0, terminal: 0 };
const covered = () => Math.max(0, Math.min(view.clientHeight - 80, Math.max(under.timeline, under.terminal)));
const fitHalf = () => radius * 1.2 * view.clientHeight / Math.max(1, view.clientHeight - covered());
function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h, false);
  for (const o of [selLines, dimLine, ...holo.children, ...drawn.children, ...sheets.children, ...axes.children]) o.material.resolution?.set(w, h);
  for (const m of neonMaterials) m.resolution.set(w, h);
  sketch.resize();
  const half = fitHalf(), aspect = w / Math.max(1, h), low = covered();
  Object.assign(ortho, { left: -half * aspect, right: half * aspect, top: half, bottom: -half, near: 0.01, far: radius * 40 });
  Object.assign(persp, { aspect, near: radius / 100, far: radius * 100 });
  for (const cam of [ortho, persp]) {      // the window of each camera moved down by half of what is covered: the picture moves up
    if (low > 0 && h > 0) cam.setViewOffset(w, h, 0, low / 2, w, h); else if (cam.view) cam.clearViewOffset();
    cam.updateProjectionMatrix();
  }
  lamps.resize();
}
// how far the perspective camera stands for the part to fill the view as the orthographic one shows it at zoom 1
const fitDistance = (fov = persp.fov) => fitHalf() / Math.tan(THREE.MathUtils.degToRad(fov) / 2);
// half the height of what is seen around the target, in mm
const seenHalf = () => camera.isOrthographicCamera ? camera.top / camera.zoom
  : camera.position.distanceTo(controls.target) * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom;

// change the camera, the view staying as it is: from the same side, the same amount in sight
let perspective = saved.projection === 'perspective';
persp.fov = Number(saved.lens) || 35;
function useCamera(next) {
  if (next === camera) return;
  const half = seenHalf(), dir = camera.position.clone().sub(controls.target).normalize();
  next.up.copy(camera.up);
  if (next.isPerspectiveCamera) { next.zoom = camera.zoom; next.position.copy(controls.target).addScaledVector(dir, fitDistance() * half * camera.zoom / fitHalf()); }
  else { next.zoom = fitHalf() / half; next.position.copy(controls.target).addScaledVector(dir, radius * 8); }
  next.add(head);
  camera = next; controls.object = camera;
  resize(); controls.update();
}
const syncCamera = () => useCamera(perspective && S.room !== 'sketch' ? persp : ortho);
new ResizeObserver(resize).observe(view);
// the notes on the left and the panel on the right can be sized, and closed to the edge of the window
sideEdge($('.app'), 'left', 'the notes');
sideEdge($('.app'), 'right', 'the panel');

const LOOK = { iso: [1, -1, 0.8], top: [0, -0.0001, 1], front: [0, -1, 0], right: [1, 0, 0] };
function lookFrom(name) {
  const far = camera.isPerspectiveCamera ? fitDistance() : radius * 8;
  if (name !== 'fit') camera.position.copy(centre).addScaledVector(new THREE.Vector3(...LOOK[name]).normalize(), far);
  else camera.position.sub(controls.target).normalize().multiplyScalar(far).add(centre);
  camera.zoom = 1;
  controls.target.copy(centre);
  resize();
  controls.update();
}

/** Where the selection is, as the view shows it now (an exploded or posed part where it has gone): a box around the
 *  objects, faces, lines and points selected, or null when nothing is. */
function selectionBox() {
  const out = new THREE.Box3(), p = new THREE.Vector3(), at = (i) => groups.part.children[i]?.matrixWorld;
  const add = (part, x, y, z) => { p.set(x, y, z); const m = at(part); if (m) p.applyMatrix4(m); out.expandByPoint(p); };
  for (const i of S.sel.part) {
    const b = S.parts[i]?.bbox;
    if (b) for (const x of [b[0], b[3]]) for (const y of [b[1], b[4]]) for (const z of [b[2], b[5]]) add(i, x, y, z);
  }
  if (shared) for (const id of S.sel.face) {
    const f = S.faces[id];
    if (!f) continue;
    const part = Math.max(0, partOfFace(id)), pos = shared.position, idx = shared.index;
    for (let k = f.tris[0] * 3; k < (f.tris[0] + f.tris[1]) * 3; k++) add(part, pos[idx[k] * 3], pos[idx[k] * 3 + 1], pos[idx[k] * 3 + 2]);
  }
  for (const id of S.sel.edge) {
    const e = S.edges[id];
    if (e?.a) { add(e.p, ...e.a); add(e.p, ...e.b); }
    else if (e?.c) for (const d of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) add(e.p, e.c[0] + d[0] * e.r, e.c[1] + d[1] * e.r, e.c[2] + d[2] * e.r);
  }
  for (const id of S.sel.vertex) { const v = S.points[id]; if (v) add(v.p, ...v.at); }
  return out.isEmpty() ? null : out;
}
/** Zoom to what is selected: it fills the part of the view still seen, from the side the camera is on. The scene's
 *  own size (radius, which the clipping planes follow) stays as it is. */
function zoomToSelection() {
  const b = selectionBox();
  if (!b) { notice('select something first: then this brings it to the middle and fills the view with it'); return; }
  // not closer than the near plane allows: a point is shown with what is around it
  const c = b.getCenter(new THREE.Vector3()), r = Math.max(radius / 40, b.getSize(new THREE.Vector3()).length() / 2);
  const dir = camera.position.clone().sub(controls.target).normalize();
  controls.target.copy(c);
  if (camera.isPerspectiveCamera) { camera.zoom = 1; camera.position.copy(c).addScaledVector(dir, fitDistance() * r / radius); }
  else { camera.zoom = radius / r; camera.position.copy(c).addScaledVector(dir, radius * 8); }
  resize();
  controls.update();
  wake();
}

function frame(object, keepCamera) {
  if (object === groups.part) {      // measured put together and as built; spread() follows
    for (const one of object.children) { one.position.set(0, 0, 0); one.quaternion.identity(); one.updateMatrix(); }
    object.updateMatrixWorld(true);
  }
  box.setFromObject(object);
  if (box.isEmpty()) return;
  box.getSize(size); box.getCenter(centre);
  if (object === groups.part) home.copy(centre);
  radius = Math.max(1, size.length() / 2);
  ground.scale.set(radius * 5, radius * 5, 1);      // a little under 0: seen from below it lies over the part's foot, without flickering in it
  ground.position.set(centre.x, centre.y, -radius * 2e-4);
  if (!keepCamera) lookFrom('iso');
  setSection();
}

async function loadInto(group, url, plain) {
  const gltf = await loader.loadAsync(url);
  group.clear();
  let found = null, lines = null;
  gltf.scene.traverse((o) => {
    if (o.isMesh) {
      if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
      if (plain || !o.geometry.attributes.color) {
        const n = o.geometry.attributes.position.count, c = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) BASE.toArray(c, i * 3);
        o.geometry.setAttribute('color', new THREE.BufferAttribute(c, 3));
      }
      o.material = material();
      found = o;
    } else if (o.isLine) {
      o.material = new THREE.LineBasicMaterial({ color: 0x10131b });
      o.userData.edges = true;
      lines = o;
    }
  });
  group.add(gltf.scene);
  return { mesh: found, lines };
}

// The draft arrives as one mesh, its triangles grouped part by part. Give every part an object of its own (they
// share the vertices), so a part can be hidden, coloured and pulled out of the assembly. A plain Note is one part.
function assemble({ mesh, lines }) {
  meshes = []; shared = null; neonDirty = true;
  groups.part.clear();
  if (!mesh) return;
  const g = mesh.geometry;
  shared = { colour: g.attributes.color, index: g.index.array, position: g.attributes.position.array, segs: lines ? lines.geometry.attributes.position.array : new Float32Array(0) };
  const parts = S.parts.length ? S.parts : [{ tris: [0, g.index.count / 3], edges: [0, shared.segs.length / 6] }];
  parts.forEach((part, i) => {
    const pg = new THREE.BufferGeometry();
    for (const k of ['position', 'normal', 'color']) pg.setAttribute(k, g.attributes[k]);
    pg.setIndex(g.index);
    pg.setDrawRange(part.tris[0] * 3, part.tris[1] * 3);
    if (part.bbox) {
      pg.boundingBox = new THREE.Box3(new THREE.Vector3(...part.bbox.slice(0, 3)), new THREE.Vector3(...part.bbox.slice(3)));
      pg.boundingSphere = pg.boundingBox.getBoundingSphere(new THREE.Sphere());
    }
    const one = new THREE.Group(), m = new THREE.Mesh(pg, new THREE.MeshBasicMaterial());     // dress() gives it its material
    m.userData.part = one.userData.part = i;
    one.userData.tris = part.tris;
    one.add(m);
    if (!isKeepout(i)) meshes.push(m);      // what a click can hit
    if (!isKeepout(i)) {      // a keep-out has no inside to show red where the section cuts it
      const cap = new THREE.Mesh(pg, capMaterial);
      cap.userData.cap = true;
      one.add(cap);
    }
    if (lines && part.edges[1]) {
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', lines.geometry.attributes.position);
      lg.setDrawRange(part.edges[0] * 2, part.edges[1] * 2);
      if (part.bbox) { lg.boundingBox = pg.boundingBox; lg.boundingSphere = pg.boundingSphere; }
      const l = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x10131b, toneMapped: false }));
      l.userData.edges = true;
      one.add(l);
    }
    // the corner points, shown while points are what is being picked
    const mine = S.points.filter((v) => v.p === i).flatMap((v) => v.at);
    if (mine.length) {
      const dg = new THREE.BufferGeometry();
      dg.setAttribute('position', new THREE.Float32BufferAttribute(mine, 3));
      const dots = new THREE.Points(dg, new THREE.PointsMaterial({ color: 0x10131b, size: 5, sizeAttenuation: false, toneMapped: false }));
      dots.userData.dots = true;
      one.add(dots);
    }
    groups.part.add(one);
  });
  dress();
}

const ZERO = new THREE.Vector3();
const offsetOf = (part) => groups.part.children[part]?.position ?? ZERO;   // where an exploded part has gone
const v3 = new THREE.Vector3();
// where a point of a part is in the view: moved with the part, pulled out of the assembly or turned on its joint
const placed = (part, x, y, z) => { const m = groups.part.children[part]?.matrix; v3.set(x, y, z); if (m) v3.applyMatrix4(m); return [v3.x, v3.y, v3.z]; };

// pull the parts away from the middle of the assembly, each along its own direction; in Motion, put each where its
// joints have it
const posed = new THREE.Matrix4(), ONE = new THREE.Vector3(1, 1, 1);
function spread() {
  const at = moving() ? partPose() : null;
  for (const one of groups.part.children) {
    const q = S.parts[one.userData.part], b = q?.bbox;
    if (at?.[q?.name]) posed.set(...at[q.name]).decompose(one.position, one.quaternion, one.scale);
    else {
      one.quaternion.identity(); one.scale.copy(ONE);
      if (b) one.position.set((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2).sub(home).multiplyScalar(at ? 0 : explode);
    }
    one.updateMatrix();
    one.visible = !S.hidden.has(one.userData.part) && !(lamps.on && isKeepout(one.userData.part));      // lit, a keep-out is drawn as its beam
  }
  groups.part.updateMatrixWorld(true);
  neonDirty = true;
  lamps.moved(); wake();
  showSelection(); showAxes(); showTips(); showSnaps();
}

// the outline of the cut, part by part: where each triangle crosses the plane, a segment
function traceCut() {
  neonDirty = false;
  neonOn = sectionOn && cyber();
  for (const one of groups.part.children) {
    for (const o of one.children.filter((c) => c.userData.neon)) { one.remove(o); o.geometry.dispose(); }
  }
  if (!neonOn || !shared) return;
  const at = shared.position, index = shared.index, n = cut.normal;
  for (const one of groups.part.children) {
    const [first, count] = one.userData.tris, k = cut.constant + n.dot(one.position);    // the plane, where this part was before it was pulled out
    const side = (v) => n.x * at[v] + n.y * at[v + 1] + n.z * at[v + 2] + k, out = [];
    for (let t = first; t < first + count; t++) {
      const hits = [];
      for (let e = 0; e < 3; e++) {
        const a = index[t * 3 + e] * 3, b = index[t * 3 + (e + 1) % 3] * 3, da = side(a), db = side(b);
        if ((da < 0) === (db < 0)) continue;
        const f = da / (da - db);
        hits.push(at[a] + (at[b] - at[a]) * f, at[a + 1] + (at[b + 1] - at[a + 1]) * f, at[a + 2] + (at[b + 2] - at[a + 2]) * f);
      }
      if (hits.length === 6) for (const v of hits) out.push(v);
    }
    if (!out.length) continue;
    const g = new LineSegmentsGeometry().setPositions(out);
    for (const material of neonMaterials) {
      const tube = new LineSegments2(g, material);
      tube.userData.neon = true;
      tube.renderOrder = 6;
      one.add(tube);
    }
  }
}

function styleAll() {
  for (const [key, g] of Object.entries(groups)) {
    g.traverse((o) => {
      if (o.userData.cap) { o.visible = sectionOn && !xray; return; }
      if (o.userData.neon) return;
      if (o.userData.dots) { o.visible = S.mode === 'vertex' || S.measuring; o.material.clippingPlanes = sectionOn && key === 'part' ? [cut] : []; return; }
      // lines are always drawn while lines are what is being picked
      if (o.userData.edges) { o.visible = edgesOn || (key === 'part' && (S.mode === 'edge' || S.measuring || look.style === 'hidden')); o.material.clippingPlanes = sectionOn && key === 'part' ? [cut] : []; return; }
      if (!o.isMesh) return;
      const m = o.material;
      m.clippingPlanes = key === 'part' ? (sectionOn ? [cut] : []) : (S.compare?.mode === 'wipe' ? [key === 'a' ? wipeA : wipeB] : []);
      const fade = S.compare?.mode === 'fade' ? (key === 'a' ? 1 - S.compare.mix : S.compare.mix) : 1;
      const see = key === 'part' ? (S.see[S.parts[o.userData.part]?.name] ?? 1) : 1;      // see-through in a study
      const opacity = key === 'part' ? (xray ? 0.25 : 1) * (m.userData.opacity ?? 1) * see : fade;      // a clear material keeps its own
      m.transparent = opacity < 1 || !!m.userData.clear; m.opacity = opacity; m.depthWrite = opacity >= 1 && !m.userData.clear;      // clear: its shader says how much
      m.side = key === 'part' && sectionOn && !xray ? THREE.FrontSide : THREE.DoubleSide;   // the inside is the cap's to draw
      m.needsUpdate = true;
    });
  }
}

function setSection() {
  const axis = 'XYZ'.indexOf($('#sectionAxis').value), t = Number($('#sectionAt').value);
  cut.normal.set(0, 0, 0).setComponent(axis, sectionFlip ? 1 : -1);      // flipped: the other side is kept
  // the ends reach a little past the part: a cut lying on its top or bottom face would flicker
  const lo = box.min.getComponent(axis), hi = box.max.getComponent(axis), past = 0.002 * (hi - lo) + 0.01;
  const at = lo - past + (hi - lo + 2 * past) * t;
  cut.constant = sectionFlip ? -at : at;
  const mix = S.compare?.mix ?? 0.5, x = box.min.x + (box.max.x - box.min.x) * mix;
  wipeA.constant = x; wipeB.constant = -x;
  neonDirty = true;
}

// colour the faces: the parts of an assembly, tagged faces on hover, what is selected
function paint() {
  wake();
  if (!shared) return;
  const colour = shared.colour, index = shared.index;
  const bare = look.base();
  for (let i = 0; i < colour.count; i++) bare.toArray(colour.array, i * 3);
  const range = (start, count, c) => { for (let k = start * 3; k < (start + count) * 3; k++) c.toArray(colour.array, index[k] * 3); };
  const fill = (ids, c) => { for (const id of ids) { const f = S.faces[id]; if (f) range(f.tris[0], f.tris[1], c); } };
  const many = S.parts.length > 1, coloured = many && partColours && look.style === 'shaded';
  S.parts.forEach((part, i) => {
    const picked = S.sel.part.has(i), lit = picked || i === S.hotPart;
    if (coloured) range(part.tris[0], part.tris[1], new THREE.Color(PARTS[i % PARTS.length]).lerp(picked ? PICK : new THREE.Color('#ffffff'), lit ? 0.5 : 0));
    else if (lit) range(part.tris[0], part.tris[1], bare.clone().lerp(PICK, picked ? 0.6 : 0.3));
  });
  if (S.room === 'motion') {      // what the pose runs into: both parts of every clash
    const hit = new Set(S.clash.flatMap(([a, b]) => [a, b]));
    S.parts.forEach((part, i) => { if (hit.has(part.name)) range(part.tris[0], part.tris[1], CLASHED); });
  }
  const tags = Object.keys(S.data?.tags ?? {});
  tags.forEach((name, n) => { if (S.hot === name || S.tagSel === name) fill(S.data.tag_hits?.[name]?.faces ?? [], new THREE.Color(PALETTE[n % PALETTE.length])); });
  fill(S.sel.face, PICK);
  colour.needsUpdate = true;
}

function faceOfTriangle(t) {
  let lo = 0, hi = S.faces.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (S.faces[mid].tris[0] <= t) lo = mid; else hi = mid - 1; }
  return S.faces[lo];
}
const partOfFace = (i) => S.parts.findIndex((p) => i >= p.faces[0] && i < p.faces[0] + p.faces[1]);

// ---- selecting: points, lines, faces, objects ----------------------------------------------------------------
// A click picks one; Shift adds, Ctrl (or Cmd) takes away. A drag with Shift or Ctrl held, or any drag while the
// Box tool is on, draws a box: left to right it takes whatever it touches, right to left only what is wholly inside.

// from where a thing is to where it is on the screen (canvas pixels) and how deep in mm (smaller is nearer)
function projector() {
  camera.updateMatrixWorld();
  const e = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
  const r = canvas.getBoundingClientRect();
  const deep = camera.isOrthographicCamera ? (camera.far - camera.near) / 2 : 0;
  return (x, y, z) => {
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];     // 1 when orthographic; when perspective, how far in front
    return [((e[0] * x + e[4] * y + e[8] * z + e[12]) / w + 1) / 2 * r.width, (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w) / 2 * r.height,
      deep ? (e[2] * x + e[6] * y + e[10] * z + e[14]) * deep : w];       // how deep, in mm
  };
}

function toSegment(px, py, ax, ay, bx, by) {   // how far, and how far along
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return [Math.hypot(px - ax - t * dx, py - ay - t * dy), t];
}

function pick(x, y, mode = S.mode) {
  const r = canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2((x / r.width) * 2 - 1, -(y / r.height) * 2 + 1), camera);
  const hit = ray.intersectObjects(meshes.filter((m) => m.parent.visible), false).find((h) => !sectionOn || cut.distanceToPoint(h.point) >= 0);
  // where on the part, not where on the screen: an exploded part has been moved
  S.point = hit ? hit.object.parent.worldToLocal(hit.point.clone()).toArray().map((v) => Math.round(v * 100) / 100) : null;
  if (mode === 'face') return hit ? { kind: 'face', i: faceOfTriangle(hit.faceIndex).i } : null;
  if (mode === 'part') return hit ? { kind: 'part', i: hit.object.userData.part } : null;
  // points and lines are too thin to hit: take the nearest one within reach of the cursor that is not behind the surface
  const to = projector(), front = hit ? to(hit.point.x, hit.point.y, hit.point.z)[2] : Infinity;
  const slack = 1;   // a millimetre of depth: an edge lies on the faces it bounds
  let best = null;
  if (mode === 'vertex') {
    for (const v of S.points) {
      if (S.hidden.has(v.p)) continue;
      const o = offsetOf(v.p), [px, py, pz] = to(v.at[0] + o.x, v.at[1] + o.y, v.at[2] + o.z), d = Math.hypot(px - x, py - y);
      if (d < 10 && pz <= front + slack && (!best || d < best.d)) best = { kind: 'vertex', i: v.i, d };
    }
  } else {
    const s = shared.segs;
    for (const e of S.edges) {
      if (S.hidden.has(e.p)) continue;
      const o = offsetOf(e.p);
      for (let k = e.segs[0] * 6; k < (e.segs[0] + e.segs[1]) * 6; k += 6) {
        const a = to(s[k] + o.x, s[k + 1] + o.y, s[k + 2] + o.z), b = to(s[k + 3] + o.x, s[k + 4] + o.y, s[k + 5] + o.z);
        const [d, t] = toSegment(x, y, a[0], a[1], b[0], b[1]);
        if (d < 8 && a[2] + (b[2] - a[2]) * t <= front + slack && (!best || d < best.d)) best = { kind: 'edge', i: e.i, d };
      }
    }
    // what was drawn on the part is drawn over it: nothing hides it
    for (const [name, tag] of Object.entries(S.data?.tags ?? {})) {
      if (tag.kind !== 'sketch') continue;
      (tag.curves ?? []).forEach((_, index) => {
        const pts = curveOf(`${name}:${index}`).points.map((q) => to(q[0], q[1], q[2]));
        for (let k = 0; k + 1 < pts.length; k++) {
          const [d] = toSegment(x, y, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]);
          if (d < 8 && (!best || d <= best.d)) best = { kind: 'curve', i: `${name}:${index}`, d };
        }
      });
    }
  }
  return best;
}

function hitsBox(ax, ay, bx, by, x0, y0, x1, y1) {   // does any of the segment lie inside the box (Liang–Barsky)
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  for (const [p, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

function boxPick(x0, y0, x1, y1, touching) {
  const to = projector(), inside = (p) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1, out = [];
  if (S.mode === 'vertex') {
    for (const v of S.points) {
      const o = offsetOf(v.p);
      if (!S.hidden.has(v.p) && inside(to(v.at[0] + o.x, v.at[1] + o.y, v.at[2] + o.z))) out.push({ kind: 'vertex', i: v.i });
    }
  } else if (S.mode === 'edge') {
    const s = shared.segs;
    for (const e of S.edges) {
      if (S.hidden.has(e.p)) continue;
      const o = offsetOf(e.p);
      let any = false, all = true;
      for (let k = e.segs[0] * 6; k < (e.segs[0] + e.segs[1]) * 6 && (touching ? !any : all); k += 6) {
        const a = to(s[k] + o.x, s[k + 1] + o.y, s[k + 2] + o.z), b = to(s[k + 3] + o.x, s[k + 4] + o.y, s[k + 5] + o.z);
        if (inside(a) && inside(b)) any = true; else { all = false; if (hitsBox(a[0], a[1], b[0], b[1], x0, y0, x1, y1)) any = true; }
      }
      if (touching ? any : all) out.push({ kind: 'edge', i: e.i });
    }
    for (const [name, tag] of Object.entries(S.data?.tags ?? {})) {
      if (tag.kind !== 'sketch') continue;
      (tag.curves ?? []).forEach((_, index) => {
        const ins = curveOf(`${name}:${index}`).points.map((q) => inside(to(q[0], q[1], q[2])));
        if (touching ? ins.some(Boolean) : ins.every(Boolean)) out.push({ kind: 'curve', i: `${name}:${index}` });
      });
    }
  } else {
    // faces and objects: by the corners of their triangles
    const pos = shared.position, index = shared.index;
    const test = (start, count, p) => {
      let any = false, all = true;
      for (let k = start * 3; k < (start + count) * 3 && (touching ? !any : all); k++) {
        const v = index[k] * 3;
        if (inside(to(...placed(p, pos[v], pos[v + 1], pos[v + 2])))) any = true; else all = false;
      }
      return touching ? any : all;
    };
    S.parts.forEach((part, p) => {
      if (S.hidden.has(p) || isKeepout(p)) return;
      if (S.mode === 'part') { if (test(part.tris[0], part.tris[1], p)) out.push({ kind: 'part', i: p }); return; }
      for (let i = part.faces[0]; i < part.faces[0] + part.faces[1]; i++) if (test(S.faces[i].tris[0], S.faces[i].tris[1], p)) out.push({ kind: 'face', i });
    });
    // a box drawn wholly inside one big face touches it without holding any of its corners
    const under = touching && pick((x0 + x1) / 2, (y0 + y1) / 2);
    if (under) out.push(under);
  }
  return out;
}

function select(items, how) {
  if (!how.add && !how.remove) S.sel = nothing();
  for (const { kind, i } of items) (how.remove ? S.sel[kind].delete(i) : S.sel[kind].add(i));
  selectionChanged();
}

function showSelection() {
  paint();
  const lines = [], dots = [];
  if (shared) {
    for (const i of S.sel.edge) {
      const e = S.edges[i]; if (!e) continue;
      const o = offsetOf(e.p), s = shared.segs;
      for (let k = e.segs[0] * 6; k < (e.segs[0] + e.segs[1]) * 6; k += 3) lines.push(s[k] + o.x, s[k + 1] + o.y, s[k + 2] + o.z);
    }
    for (const i of S.sel.vertex) { const v = S.points[i]; if (v) { const o = offsetOf(v.p); dots.push(v.at[0] + o.x, v.at[1] + o.y, v.at[2] + o.z); } }
    for (const id of S.sel.curve) { const c = curveOf(id); if (c) for (let k = 0; k + 1 < c.points.length; k++) lines.push(...c.points[k], ...c.points[k + 1]); }
  }
  selLines.visible = lines.length > 0 && !S.compare;
  if (lines.length) { selLines.geometry.dispose(); selLines.geometry = new LineSegmentsGeometry().setPositions(lines); }
  selDots.visible = dots.length > 0 && !S.compare;
  selDots.geometry.dispose();
  selDots.geometry = new THREE.BufferGeometry();
  selDots.geometry.setAttribute('position', new THREE.Float32BufferAttribute(dots, 3));
  showMeasure(); showTag();
}

const count = () => S.sel.vertex.size + S.sel.edge.size + S.sel.face.size + S.sel.part.size + S.sel.curve.size;
// the one face, when a single face is all that is selected
const theFace = () => (S.sel.face.size === 1 && count() === 1 ? S.faces[[...S.sel.face][0]] : null);
const partName = (p) => (S.parts.length > 1 ? S.parts[p]?.name ?? null : null);
const r2 = (v) => Math.round(v * 100) / 100, r3 = (v) => Math.round(v * 1000) / 1000;
const at3 = (arr, k) => [arr[k], arr[k + 1], arr[k + 2]];
const axisOf = (n) => { const i = n.findIndex((v) => Math.abs(v) > 0.9999); return i < 0 ? null : `${n[i] > 0 ? '+' : '−'}${'XYZ'[i]}`; };

// A selected thing as what it is made of (points, segments, triangles: what measure.js works on), which way it
// points if it has a way, and the facts about it alone. In the part's own millimetres, not where it was exploded to.
function thing(kind, i) {
  if (kind === 'vertex') { const v = S.points[i]; return v && { kind, part: v.p, points: [v.at], facts: [['x, y, z', v.at.map(r3).join(', ')]] }; }
  if (kind === 'edge') {
    const e = S.edges[i]; if (!e) return null;
    const segments = [], g = shared.segs;
    for (let k = e.segs[0] * 6; k < (e.segs[0] + e.segs[1]) * 6; k += 6) segments.push([at3(g, k), at3(g, k + 3)]);
    const facts = [['length', `${r3(e.len)} mm`]];
    if (e.type === 'circle') facts.push(['diameter', `${r3(2 * e.r)} mm`], ['radius', `${r3(e.r)} mm`], ['centre', e.c.map(r3).join(', ')]);
    else facts.push(['from', e.a.map(r3).join(', ')], ['to', e.b.map(r3).join(', ')]);
    return { kind, part: e.p, segments, facts, dir: e.type === 'line' ? { line: e.b.map((v, k) => v - e.a[k]) } : null };
  }
  const triangles = (start, n) => {
    const out = [], pos = shared.position, ix = shared.index;
    for (let k = start * 3; k < (start + n) * 3; k += 3) out.push([at3(pos, ix[k] * 3), at3(pos, ix[k + 1] * 3), at3(pos, ix[k + 2] * 3)]);
    return out;
  };
  if (kind === 'face') {
    const f = S.faces[i]; if (!f) return null;
    const facts = [['area', `${r3(f.area)} mm²`]];
    if (f.type === 'plane') {
      const ax = axisOf(f.normal);
      facts.push(['faces', ax ?? f.normal.map(r3).join(', ')]);
      if (ax) facts.push(['at', `${ax[1].toLowerCase()} = ${r3(f.center['XYZ'.indexOf(ax[1])])}`]);
    }
    if (f.type === 'cylinder') facts.push([f.concave ? 'hole diameter' : 'diameter', `${r3(2 * f.radius)} mm`], ['axis', axisOf(f.axis)?.[1] ?? f.axis.map(r3).join(', ')]);
    return { kind, part: partOfFace(i), triangles: triangles(f.tris[0], f.tris[1]), facts,
      dir: f.type === 'plane' ? { normal: f.normal } : f.type === 'cylinder' ? { line: f.axis } : null };
  }
  if (kind === 'curve') {
    const c = curveOf(i); if (!c) return null;
    const segments = c.points.slice(1).map((q, k) => [c.points[k], q]);
    return { kind, part: 0, segments, facts: [['length', `${r3(lengthOf(c.curve))} mm`]],
      dir: c.points.length === 2 ? { line: c.points[1].map((v, k) => v - c.points[0][k]) } : null };
  }
  const q = S.parts[i];
  return q && { kind, part: i, triangles: triangles(q.tris[0], q.tris[1]),
    facts: [['size', `${[0, 1, 2].map((k) => r3(q.bbox[k + 3] - q.bbox[k])).join(' × ')} mm`], ['volume', `${r3(q.volume / 1000)} cm³`]] };
}

// What the selection says, as Inspect does in Fusion: one thing, its own facts; two things, the shortest distance
// between them, how that splits along the axes, and the angle; more, what they add up to.
function inspect() {
  const things = Object.keys(NAMES).flatMap((kind) => [...S.sel[kind]].map((i) => thing(kind, i))).filter(Boolean);
  const out = { rows: [], dim: null };
  if (things.length === 1) out.rows = things[0].facts;
  else if (things.length === 2) {
    const [A, B] = things, c = closest(A, B), ang = angle(A.dir, B.dir);
    const flat = A.dir?.normal && B.dir?.normal && ang < 0.01;
    out.rows.push([c.d < 1e-9 ? 'they touch' : flat ? 'distance' : 'shortest distance', `${c.about ? '≈ ' : ''}${r3(c.d)} mm`, true]);
    if (c.d >= 1e-9) out.rows.push(['along x, y, z', c.b.map((v, k) => r3(Math.abs(v - c.a[k]))).join(', ')]);
    if (ang != null) out.rows.push(['angle', `${r3(ang)}°`]);
    if (c.about) out.rows.push(['', 'large things: measured between their corners, so about']);
    if (c.d >= 1e-9) out.dim = { a: c.a, b: c.b, pa: A.part, pb: B.part, text: `${c.about ? '≈ ' : ''}${r3(c.d)}` };
  } else if (things.length > 2) {
    const E = [...S.sel.edge].map((i) => S.edges[i]).filter(Boolean), F = [...S.sel.face].map((i) => S.faces[i]).filter(Boolean);
    if (E.length) out.rows.push(['total length', `${r3(E.reduce((a, e) => a + e.len, 0))} mm`, true]);
    if (F.length) out.rows.push(['total area', `${r3(F.reduce((a, f) => a + f.area, 0))} mm²`, true]);
  }
  return out;
}
const measures = () => Object.fromEntries((S.inspect?.rows ?? []).filter(([k]) => k).map(([k, v]) => [k, v]));

function showMeasure() {
  const d = !S.compare && S.inspect?.dim;
  dimLine.visible = dimDots.visible = !!d;
  $('#dim').hidden = !d;
  if (!d) return;
  const a = offsetOf(d.pa).clone().add(new THREE.Vector3(...d.a)), b = offsetOf(d.pb).clone().add(new THREE.Vector3(...d.b));
  dimLine.geometry.dispose();
  dimLine.geometry = new LineSegmentsGeometry().setPositions([...a.toArray(), ...b.toArray()]);
  dimDots.geometry.dispose();
  dimDots.geometry = new THREE.BufferGeometry();
  dimDots.geometry.setAttribute('position', new THREE.Float32BufferAttribute([...a.toArray(), ...b.toArray()], 3));
  d.mid = a.add(b).multiplyScalar(0.5);
  $('#dim').textContent = `${d.text} mm`;
}

function showSketches() {
  for (const o of drawn.children) { o.geometry.dispose(); o.material.dispose(); }
  drawn.clear();
  if (!S.data?.tags || S.compare) return;
  Object.entries(S.data.tags).forEach(([name, t], n) => {
    if (t.kind === 'plane' && t.plane && (name === S.hot || name === S.tagSel) && !(S.room === 'sketch')) {
      // a plane held in the panel: its outline, around the middle of the part
      const pb = basis(t.plane), box3 = new THREE.Box3();
      for (const v of S.points) box3.expandByPoint(new THREE.Vector3(...v.at));
      const mid = box3.getCenter(new THREE.Vector3()), h = Math.max(...box3.getSize(new THREE.Vector3()).toArray()) * 0.62 + 8;
      const c = mid.addScaledVector(pb.normal, -pb.normal.dot(mid.clone().sub(pb.origin)));
      const k = (u, v) => c.clone().addScaledVector(pb.x, u * h).addScaledVector(pb.y, v * h).toArray();
      const l = strokes([[k(-1, -1), k(1, -1), k(1, 1), k(-1, 1), k(-1, -1)]], PALETTE[n % PALETTE.length], 3, 0.95);
      l.material.resolution.set(view.clientWidth, view.clientHeight);
      drawn.add(l);
      return;
    }
    if (t.kind !== 'sketch' || !t.plane || (sketch.state.active && sketch.state.editing === name)) return;
    const b = basis(t.plane), lit = name === S.hot || name === S.tagSel;
    const l = strokes((t.curves ?? []).map((c) => outline(c, b)), PALETTE[n % PALETTE.length], lit ? 4 : 2, sketch.state.active ? 0.35 : 0.9);
    l.material.resolution.set(view.clientWidth, view.clientHeight);
    drawn.add(l);
  });
}

// a tag, seen through the part: its faces as a glow, its lines and points on top of everything
function showTag() {
  showSketches();
  for (const o of holo.children) { o.geometry.dispose(); o.material.dispose(); }
  holo.clear();
  const name = S.hot ?? S.tagSel, hits = S.data?.tag_hits?.[name];
  if (!hits || !shared || S.compare) return;
  const colour = new THREE.Color(PALETTE[Object.keys(S.data.tags).indexOf(name) % PALETTE.length]);
  const pos = shared.position, ix = shared.index, tris = [];
  const add = (start, n, p) => { for (let k = start * 3; k < (start + n) * 3; k++) { const v = ix[k] * 3; tris.push(...placed(p, pos[v], pos[v + 1], pos[v + 2])); } };
  for (const i of hits.faces) { const f = S.faces[i]; if (f) add(f.tris[0], f.tris[1], partOfFace(i)); }
  for (const i of hits.parts) { const q = S.parts[i]; if (q) add(q.tris[0], q.tris[1], i); }
  if (tris.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(tris, 3));
    holo.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 0.4, depthTest: false, depthWrite: false, side: THREE.DoubleSide })));
  }
  const lines = [], dots = [];
  for (const i of hits.edges) {
    const e = S.edges[i]; if (!e) continue;
    const g = shared.segs;
    for (let k = e.segs[0] * 6; k < (e.segs[0] + e.segs[1]) * 6; k += 3) lines.push(...placed(e.p, g[k], g[k + 1], g[k + 2]));
  }
  for (const i of hits.points) { const v = S.points[i]; if (v) dots.push(...placed(v.p, ...v.at)); }
  for (const id of hits.curves ?? []) { const c = curveOf(id); if (c) for (let k = 0; k + 1 < c.points.length; k++) lines.push(...c.points[k], ...c.points[k + 1]); }
  if (lines.length) {
    const l = new LineSegments2(new LineSegmentsGeometry().setPositions(lines), new LineMaterial({ color: colour, linewidth: 4, depthTest: false, transparent: true }));
    l.material.resolution.set(view.clientWidth, view.clientHeight);
    holo.add(l);
  }
  if (dots.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(dots, 3));
    holo.add(new THREE.Points(g, new THREE.PointsMaterial({ color: colour, size: 13, sizeAttenuation: false, depthTest: false, transparent: true })));
  }
  for (const o of holo.children) { o.renderOrder = 8; o.frustumCulled = false; o.material.toneMapped = false; }
}

function selectedItems() {
  const out = [];
  for (const i of S.sel.part) { const p = S.parts[i]; if (p) out.push({ kind: 'part', name: p.name, volume: p.volume, bbox: p.bbox }); }
  for (const i of S.sel.face) { const f = S.faces[i]; if (f) { const { tris, ...rest } = f; out.push({ kind: 'face', ...rest, part: partName(partOfFace(i)) }); } }
  for (const i of S.sel.edge) { const e = S.edges[i]; if (e) { const { segs, p, ...rest } = e; out.push({ kind: 'edge', ...rest, part: partName(p) }); } }
  for (const i of S.sel.vertex) { const v = S.points[i]; if (v) out.push({ kind: 'vertex', at: v.at, part: partName(v.p) }); }
  for (const id of S.sel.curve) { const c = curveOf(id); if (c) out.push({ kind: 'curve', sketch: c.sketch, index: c.index, curve: c.curve, plane: c.tag.plane, role: c.tag.role ?? '' }); }
  return out;
}

function selectionChanged() {
  S.inspect = shared ? inspect() : null;
  showSelection(); showMeasure(); renderPanel(true); refillEditor();
  if (!S.project || !S.note) return;
  const items = selectedItems(), face = theFace();
  const tags = Object.entries(S.data?.tag_faces ?? {}).filter(([, ids]) => face && ids.includes(face.i)).map(([k]) => k);
  // the agent is told what is pointed at: selection() on its side
  api(`/p/${S.project}/selection`, 'POST', items.length ? { note: S.note, mode: S.mode, count: items.length, items: items.slice(0, 100), measure: measures(),
    face, point: face ? S.point : null, tags, part: face ? partName(partOfFace(face.i)) : null } : {}).catch(() => {});
}

// the navigation cube, in the top right corner of the view: a click looks from that side, a drag turns the view like
// a ball (half a turn across the cube), as in Adam Designer. Under it the camera (home, Fit, Sel, the projection),
// and under that the right toolbar: one column along the right edge (Kaspar, 2026-11-14)
const cube = createNavCube();
function placeCube() {
  const rail = $('#railRight'), tools = $('#viewTools');
  cube.rightInset = 0;
  const below = cube.top + cube.size + 6;
  Object.assign(tools.style, { right: `${cube.margin}px`, top: `${below}px`, width: `${Math.max(cube.size, rail.offsetWidth)}px` });
  const seen = !tools.hidden && tools.offsetHeight > 0;
  rail.style.top = `${seen ? below + tools.offsetHeight + 10 : below}px`;
}
new ResizeObserver(() => placeCube()).observe($('#viewTools'));      // the lens appears with perspective: what is under it moves down
// the rails can be sized, after Adam Designer: wide they show their labels, narrow only icons
railWidth([...document.querySelectorAll('.view .rail')], placeCube);
function lookAlong(dir) {
  const d = dir.clone(), far = camera.position.distanceTo(controls.target);
  if (Math.abs(d.z) > 0.999) d.y -= 0.0001;      // straight down or up is the pole the orbit turns about
  camera.position.copy(controls.target).addScaledVector(d.normalize(), far);
  controls.update();
}
let spin = null, onCube = false;
const inView = (e) => { const r = view.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
view.addEventListener('pointerdown', (e) => {
  if (e.target !== canvas || e.button !== 0 || sketch.state.active || !cube.contains(view.clientWidth, ...inView(e))) return;
  e.stopImmediatePropagation(); e.preventDefault();        // neither the orbit nor a selection: the cube's
  spin = { x: e.clientX, y: e.clientY, last: [e.clientX, e.clientY], moved: false };
}, true);
window.addEventListener('pointermove', (e) => {
  if (spin) {
    const dx = e.clientX - spin.last[0], dy = e.clientY - spin.last[1];
    spin.last = [e.clientX, e.clientY];
    if (Math.hypot(e.clientX - spin.x, e.clientY - spin.y) > 4) spin.moved = true;
    if (!spin.moved || (!dx && !dy)) return;
    cube.hover(null);
    // the camera's offset from the target, in the frame where its own up is +Y (as OrbitControls turns it)
    const q = new THREE.Quaternion().setFromUnitVectors(camera.up.clone().normalize(), new THREE.Vector3(0, 1, 0));
    const offset = camera.position.clone().sub(controls.target).applyQuaternion(q), sph = new THREE.Spherical().setFromVector3(offset);
    sph.theta -= (dx / cube.size) * Math.PI;
    sph.phi = Math.max(1e-4, Math.min(Math.PI - 1e-4, sph.phi - (dy / cube.size) * Math.PI));
    camera.position.copy(controls.target).add(offset.setFromSpherical(sph).applyQuaternion(q.invert()));
    controls.update();
    return;
  }
  const zone = e.target === canvas && !sketch.state.active && !press ? cube.zoneAt(view.clientWidth, ...inView(e)) : null;
  cube.hover(zone);
  if (!!zone !== onCube) { onCube = !!zone; canvas.style.cursor = zone ? 'pointer' : S.boxTool ? 'crosshair' : ''; }
});
window.addEventListener('pointerup', (e) => {
  if (!spin) return;
  const s = spin;
  spin = null;
  const zone = !s.moved ? cube.zoneAt(view.clientWidth, ...inView(e)) : null;
  if (zone) lookAlong(zone.dir);
});

// In Motion a part dragged in the view moves as its joint lets it: round its axis, along it, or (a free part)
// anywhere in the plane of the view. A drag that starts beside the parts turns the view as ever.
let drag = null;
// Place: a click on a snap point chooses where; anywhere else the view turns and selects as ever
view.addEventListener('pointerdown', (e) => {
  if (!S.placing || S.room !== 'assembly' || e.target !== canvas || e.button !== 0) return;
  const r = canvas.getBoundingClientRect(), name = snapUnder(e.clientX - r.left, e.clientY - r.top);
  if (!name) return;
  e.stopImmediatePropagation(); e.preventDefault();
  S.placeAt = name; showSnaps(); renderPanel(true);
}, true);
view.addEventListener('pointerdown', (e) => {
  if (!moving() || e.target !== canvas || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || S.boxTool) return;
  if (cube.contains(view.clientWidth, ...inView(e))) return;
  const r = canvas.getBoundingClientRect(), tip = tipUnder(e.clientX - r.left, e.clientY - r.top);
  if (tip) {      // the nose: led through the plane facing us, the joints solved to follow it
    e.stopImmediatePropagation(); e.preventDefault();
    stopPlaying();
    const at = new THREE.Vector3(...tipAt(model(), tip, S.pose));
    drag = { tip, x: e.clientX, y: e.clientY, moved: false, plane: new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), at) };
    return;
  }
  const one = pick(e.clientX - r.left, e.clientY - r.top, 'part');
  if (!one) return;
  const mo = model(), h = handle(mo, bodyOf(mo)[S.parts[one.i]?.name]);
  if (!h) return;          // held by the ground: a click selects it, a drag turns the view
  if (h.joint && mo.joints[h.joint].locked) { notice(`${h.joint} is locked: unlock it in the panel to move it`); return; }
  e.stopImmediatePropagation(); e.preventDefault();
  stopPlaying();
  drag = { ...h, part: one.i, x: e.clientX, y: e.clientY, moved: false, turned: 0, start: h.joint ? (S.pose[h.joint] ?? 0) : 0,
    free0: h.free ? [...(S.freePose[h.body] ?? IDENTITY())] : null, ...(h.joint ? screenAxis(h.joint) : {}) };
  if (drag.c) drag.a0 = Math.atan2(-(e.clientY - r.top - drag.c[1]), e.clientX - r.left - drag.c[0]);      // where the pointer starts, round the axis
  S.hotJoint = h.joint ?? null; showAxes();
}, true);
window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) <= 3) return;
  drag.moved = true;
  if (drag.tip) {
    const r = canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const to = ray.ray.intersectPlane(drag.plane, new THREE.Vector3());
    if (to) reach(drag.tip, to.toArray());
    return;
  }
  const mm = seenHalf() * 2 / view.clientHeight;      // millimetres to a pixel, about where the part is
  if (drag.joint && drag.kind === 'revolute') {
    if (Math.abs(drag.facing) > 0.25) {      // the axis looks at us: the turn of the pointer about it
      const r = canvas.getBoundingClientRect(), a = Math.atan2(-(e.clientY - r.top - drag.c[1]), e.clientX - r.left - drag.c[0]);
      let d = a - (drag.last ?? drag.a0);
      d = Math.atan2(Math.sin(d), Math.cos(d));
      drag.turned += d; drag.last = a;
      setJoint(drag.joint, drag.start + drag.turned * 180 / Math.PI * Math.sign(drag.facing));
    } else setJoint(drag.joint, drag.start - dy * 0.5);      // it lies across the view: up turns it one way, down the other
  } else if (drag.joint) {
    const [sx, sy] = drag.s, len2 = sx * sx + sy * sy;      // the axis on the screen: pixels for 10 mm
    setJoint(drag.joint, drag.start + (len2 > 4 ? (dx * sx + dy * sy) / len2 * 10 : -dy * mm));
  } else {
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(dx * mm);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(-dy * mm);
    const m = [...drag.free0];
    m[3] += right.x + up.x; m[7] += right.y + up.y; m[11] += right.z + up.z;
    S.freePose[drag.body] = m;
    spread(); checkPose();
  }
});
window.addEventListener('pointerup', () => {
  if (!drag) return;
  const d = drag;
  drag = null;
  S.hotJoint = null; showAxes();
  if (!d.moved && !d.tip) select([{ kind: 'part', i: d.part }], {});
});
// a joint's axis where it is now, on the screen: its middle, which way 10 mm along it goes, and whether it looks at us
function screenAxis(name) {
  const mo = model(), row = mo.joints[name], f = poseFrames(mo, S.pose, S.freePose)[row.on];
  const o = apply(f, row.origin), d = turn(f, row.dir), to = projector(), c = to(...o), tip = to(...o.map((v, k) => v + d[k] * 10));
  const facing = camera.position.clone().sub(new THREE.Vector3(...o)).normalize().dot(new THREE.Vector3(...d));
  return { kind: row.kind, c, s: [tip[0] - c[0], tip[1] - c[1]], facing };
}

let press = null;
const marquee = $('#marquee');
view.addEventListener('pointerdown', (e) => {   // before the orbit controls see it: a drag that draws a box must not turn the view
  if (sketch.state.active) { if (e.target === canvas) sketch.down(e); return; }      // drawing: a click places a point
  if (e.target !== canvas || e.button !== 0) return;
  const boxing = !S.compare && meshes.length > 0 && (S.boxTool || e.shiftKey || e.ctrlKey || e.metaKey);
  press = { x: e.clientX, y: e.clientY, boxing, add: e.shiftKey, remove: e.ctrlKey || e.metaKey, moved: false };
  if (boxing) controls.enabled = false;
}, true);
window.addEventListener('pointermove', (e) => {
  if (!press?.boxing) return;
  if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press.moved = true;
  if (!press.moved) return;
  const r = view.getBoundingClientRect();
  Object.assign(marquee.style, { left: `${Math.min(e.clientX, press.x) - r.left}px`, top: `${Math.min(e.clientY, press.y) - r.top}px`,
    width: `${Math.abs(e.clientX - press.x)}px`, height: `${Math.abs(e.clientY - press.y)}px` });
  marquee.classList.toggle('touching', e.clientX >= press.x);
  marquee.hidden = false;
});
window.addEventListener('pointerup', (e) => {
  if (!press) return;
  const p = press, r = canvas.getBoundingClientRect();
  press = null; controls.enabled = true; marquee.hidden = true;
  if (!meshes.length || S.compare) return;
  if (p.boxing && p.moved) {
    select(boxPick(Math.min(e.clientX, p.x) - r.left, Math.min(e.clientY, p.y) - r.top, Math.max(e.clientX, p.x) - r.left, Math.max(e.clientY, p.y) - r.top, e.clientX >= p.x), p);
  } else if (Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 4 && e.target === canvas) {
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (S.room === 'sketch') {      // no sketch under way: a click on a flat face starts one there
      const one = pick(x, y, 'face'), sheet = one ? null : planeUnder(x, y);
      if (one && S.faces[one.i].type === 'plane') startSketch({ face: S.faces[one.i] });
      else if (sheet) startSketch({ plane: sheet.plane, planeName: sheet.name, on: sheet.on });
    } else if (S.measuring && !p.add && !p.remove) {
      // measuring: a point if one is near, else a line, else the face (or the object, when objects are being picked)
      const one = pick(x, y, 'vertex') ?? pick(x, y, 'edge') ?? pick(x, y, S.mode === 'part' ? 'part' : 'face');
      select(one ? [one] : [], { add: !!one && count() < 2 });      // two at a time: a third click starts again
    } else {
      const one = pick(x, y);
      select(one ? [one] : [], p);
    }
  }
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());   // Ctrl-click on a Mac is a selection, not a menu
canvas.addEventListener('pointermove', (e) => { if (sketch.state.active) sketch.move(e); });
canvas.addEventListener('pointerleave', () => { if (sketch.state.active) sketch.leave(); });
window.addEventListener('keydown', (e) => {
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName ?? '')) return;
  if (sketch.state.active && sketch.key(e)) e.preventDefault();
});

function setMode(mode) {
  S.mode = mode;
  document.querySelectorAll('[data-sel]').forEach((b) => b.classList.toggle('on', b.dataset.sel === mode));
  styleAll(); renderPanel();
}
document.querySelectorAll('[data-sel]').forEach((b) => { b.onclick = () => setMode(b.dataset.sel); });
$('#boxTool').onclick = (e) => { S.boxTool = !S.boxTool; e.currentTarget.classList.toggle('on', S.boxTool); canvas.style.cursor = S.boxTool ? 'crosshair' : ''; };
// points, lines and faces are chosen between only while measuring; otherwise a click takes a face (an object in an assembly)
function measureBar() {
  document.querySelectorAll('[data-sel]:not([data-sel="part"])').forEach((b) => { b.hidden = !S.measuring; });
  if (!S.measuring && (S.mode === 'vertex' || S.mode === 'edge')) setMode(S.room === 'assembly' || S.room === 'motion' ? 'part' : 'face');
}
$('#measure').onclick = (e) => { S.measuring = !S.measuring; e.currentTarget.classList.toggle('on', S.measuring); measureBar(); styleAll(); renderPanel(); };
measureBar();

const label = $('#dim'), spot = new THREE.Vector3();
// ---- four places to work: Sketch (a drawing on a face), Part (one object), Assembly (objects put together), Motion
// (how they move: joints) -----------------------------------------------------------------------------------------
const kindOf = (name) => S.proj?.notes.find((n) => n.name === name)?.kind;
function roomBar() {
  const shown = S.over ?? S.room;      // Docs and Materials lie over the room they were opened from, which stays as it was
  document.body.dataset.room = shown;
  syncCamera();
  document.querySelectorAll('[data-room]').forEach((b) => b.classList.toggle('on', b.dataset.room === shown));
  document.querySelectorAll('[data-rooms]').forEach((el) => el.classList.toggle('away', !el.dataset.rooms.split(' ').includes(shown)));
  terminal?.place(S.over ? $(`#${S.over}`) : view);      // the terminal lies along the bottom of what is shown: Docs and Materials hide the view
  document.querySelectorAll('[data-sketching]').forEach((el) => el.classList.toggle('away', S.room !== 'sketch' || !sketch.state.active));
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === sketch.state.tool));
  const sized = sketch.state.tool === 'offset' || sketch.state.tool === 'fillet';
  $('#sketchValue').hidden = $('#sketchValueLabel').hidden = !sized;
  $('#sketchValueLabel').textContent = sketch.state.tool === 'fillet' ? 'radius' : 'by';
  renderSketchSide();
  $('#sketchSnap').classList.toggle('on', sketch.state.snap);
  placeCube();
  $('.hint').innerHTML = S.room === 'sketch' ? (sketch.state.active
    ? 'click: place a point · click the first point: close · Enter: end the line · Esc: drop it · Backspace: step back · Ctrl+Z: undo<br>lines up with corners (pink) and the 1 mm grid · Shift: free · right-drag: move the page · wheel: zoom'
    : 'click a plane, or a flat face of the part, to draw on it<br>drag: orbit · right-drag: pan · wheel: zoom')
    : S.room === 'motion' ? 'drag a part: it moves as its joint lets it · drag a tip (◎): the joints follow it · drag beside: orbit · right-drag: pan · wheel: zoom<br>click: select · Shift: add · Ctrl: take away'
    : 'drag: orbit · right-drag: pan · wheel: zoom<br>click: select · Shift: add · Ctrl: take away · Shift- or Ctrl-drag: box';
  canvas.style.cursor = S.room === 'sketch' ? 'crosshair' : S.boxTool ? 'crosshair' : '';
  if (S.room !== 'motion') $('#filmPlayer')?.remove();      // a video plays over Motion's view, not over another room's
  remote.say();
  showPlanes();
  syncLights();
}
function startSketch(what) {
  S.room = 'sketch';
  syncCamera();
  S.sketchName = what.name ?? ''; S.sketchRole = what.tag?.role ?? '';
  S.sel = nothing(); S.inspect = null; showSelection();
  sketch.begin(what);
}
function leaveSketch() {
  sketch.end();
  S.room = kindOf(S.note) === 'assembly' ? 'assembly' : 'part';
  roomBar(); showSketches(); renderPanel(true);
}
const notice = (text) => { busy(text); setTimeout(() => { if (B.text === text && !B.clocked) busy(); }, 3500); };
async function goRoom(room) {
  if (!S.proj) return;
  // Docs: the project's words and scripts (docs.js). It lies over the room it was opened from: the poll's open() of a
  // Note changed meanwhile goes on under it, and leaving it goes back there
  // Materials lies over it the same way (materials.js)
  if (room === 'docs' || room === 'materials') { S.over = room; stopPlaying(); roomBar(); return room === 'docs' ? docs.show() : mats.show(); }
  // Electronics: the circuit and the board of a Note (schematic.js, pcb.js) lie over it too; the Note that is open comes first
  if (room === 'schematic' || room === 'pcb') { S.over = room; stopPlaying(); roomBar(); return room === 'schematic' ? sch.show(S.note) : pcb.show(S.note); }
  if (S.over) { S.over = null; roomBar(); if (room === S.room) return; }
  if (room === 'sketch') {
    if (S.room === 'sketch') return;
    if (kindOf(S.note) !== 'note') {      // a sketch is drawn on a part: go to one first
      const part = S.proj.notes.find((n) => n.kind === 'note' && n.name === S.lastPart) ?? S.proj.notes.find((n) => n.kind === 'note');
      if (!part) return notice('there is no part in this project to draw on');
      await open(S.project, part.name);
    }
    const face = theFace();
    if (face?.type === 'plane') startSketch({ face });
    else { S.room = 'sketch'; roomBar(); renderPanel(true); }
    return;
  }
  if (S.room === 'sketch') sketch.end();
  if (room === 'assembly' || room === 'motion') {
    // the same assembly, in the other room: nothing to load (unless a load is under way: then this click takes over from it)
    if (kindOf(S.note) === 'assembly' && S.data?.report?.built && !opens) {
      stopPlaying(); S.room = room; setMode('part'); roomBar(); renderSide(); assemblyBar(); spread(); paint(); renderPanel(true); showGhosts();
      if (room === 'motion') checkPose();
      return;
    }
    const a = S.proj.notes.find((n) => n.kind === 'assembly' && n.name === S.lastAssembly) ?? S.proj.notes.find((n) => n.kind === 'assembly' && n.name === S.proj.main?.note)
      ?? S.proj.notes.find((n) => n.kind === 'assembly');
    if (!a) { S.room = kindOf(S.note) === 'assembly' ? 'assembly' : 'part'; roomBar(); renderPanel(true); return notice('no assembly in this project yet: ask your agent to put the parts together in a Note'); }
    S.room = room;      // open() keeps an assembly in Motion when it is asked for there
    return open(S.project, a.name);
  }
  stopPlaying();
  // to a part: the object selected in the assembly if it has a Note, else the part that was open last
  const picked = S.sel.part.size === 1 ? S.parts[[...S.sel.part][0]]?.name : null;
  const part = S.proj.notes.find((n) => n.kind === 'note' && n.name === picked) ?? S.proj.notes.find((n) => n.kind === 'note' && n.name === (kindOf(S.note) === 'note' ? S.note : S.lastPart))
    ?? S.proj.notes.find((n) => n.kind === 'note');
  if (!part) { S.room = 'assembly'; roomBar(); return notice('there is no part in this project yet'); }
  if (part.name === S.note && !opens) { S.room = 'part'; roomBar(); showSketches(); renderPanel(true); return; }
  return open(S.project, part.name);
}
document.querySelectorAll('[data-room]').forEach((b) => { b.onclick = () => goRoom(b.dataset.room); });
document.querySelectorAll('[data-tool]').forEach((b) => { b.onclick = () => sketch.setTool(b.dataset.tool); });
$('#sketchSnap').onclick = () => { sketch.state.snap = !sketch.state.snap; roomBar(); };
$('#sketchValue').oninput = (e) => sketch.setValue(Number(e.target.value.replace(',', '.')));
$('#sketchUndo').onclick = () => sketch.undo();

// the view is drawn while it is used (a pointer, a key, a timeline or a joint playing, a pose changing) and for two
// seconds after; left alone, twice a second, and the smoke of the lights stands still: a laptop stays cool.
// A pointer moving over the panel, a toolbar or the terminal is no use of the view (what a hover there changes wakes it
// itself: paint, showAxes, showPlanes), nor are keys typed into the terminal; a drag anywhere is
window.addEventListener('pointerdown', wake, { passive: true });
window.addEventListener('pointermove', (e) => { if (e.buttons || e.target === canvas) wake(); }, { passive: true });
window.addEventListener('wheel', (e) => { if (e.target === canvas) wake(); }, { passive: true });
window.addEventListener('keydown', (e) => { if (!e.target.closest?.('.term')) wake(); }, { passive: true });
controls.addEventListener('change', wake);
(function loop() {
  requestAnimationFrame(loop);
  const now = performance.now(), shooting = !!film && !film.done, awake = now - lastUse < 2000 || timeline.playing || !!playing || shooting || !!drag || !!blink
    || (lamps.on && Object.values(previews).some((p) => p.kind !== 'solid' && p.kind !== 'off'));      // pixels playing a pattern
  if (!awake && now - lastDraw < 500) return;
  if (awake && !shooting && now - lastDraw < 12) return;      // at most 60 a second: a 120 Hz screen would draw twice as many for nothing
  if (awake) smokeTime += Math.min(100, now - lastTick);
  lastTick = now; lastDraw = now; pictures++;
  if (ready) slowness(now);
  if (shooting) shoot();      // frames of the video, drawn between the pictures of the view: never seen here
  controls.update();
  if (sectionOn) {      // a slow glow; in 2077 a neon red, hatched
    const now = performance.now(), neon = cyber();
    if (neon) capMaterial.color.setRGB(1, 0.1 + 0.08 * Math.sin(now / 400), 0.24 + 0.06 * Math.sin(now / 400), THREE.SRGBColorSpace);
    else capMaterial.color.setRGB(1, 0.13 + 0.07 * Math.sin(now / 400), 0.08, THREE.SRGBColorSpace);
    capLight.uHatch.value = neon ? 1 : 0;
    capLight.uTime.value = now / 4000;
    capLight.uPitch.value = 12 * renderer.getPixelRatio();
  }
  if (neonDirty || neonOn !== (sectionOn && cyber())) traceCut();
  ground.visible = groundOn && !sharing && !lamps.on && S.room !== 'sketch' && !!S.data?.report?.built;
  if (lamps.on) { lamps.update(smokeTime / 1000); lamps.render(camera); } else renderer.render(scene, camera);
  if (!(S.room === 'sketch' && sketch.state.active)) cube.draw(renderer, camera, controls.target, view.clientWidth, view.clientHeight);
  for (const el of $('#planeLabels').children) {      // the name of each plane, at a corner of its sheet
    spot.copy(shown[Number(el.dataset.i)].at).project(camera);
    el.style.transform = `translate(${(spot.x + 1) / 2 * view.clientWidth + 4}px, ${(1 - spot.y) / 2 * view.clientHeight + 2}px)`;
  }
  if (S.inspect?.dim?.mid && !label.hidden) {     // the length of the measured line, beside its middle
    spot.copy(S.inspect.dim.mid).project(camera);
    label.style.transform = `translate(${(spot.x + 1) / 2 * view.clientWidth + 10}px, ${(1 - spot.y) / 2 * view.clientHeight - 12}px)`;
  }
})();

// ---- toolbar ---------------------------------------------------------------------------------------------
document.querySelectorAll('[data-cam]').forEach((b) => { b.onclick = () => lookFrom(b.dataset.cam); });
$('#zoomSel').onclick = () => zoomToSelection();

// ---- a picture of the view (issue #11): as it is, bigger than the screen, saved as a PNG --------------------------
// Drawn here, like the video: the view's own camera, style, section, pose and lights, with the drawing buffer made
// bigger for one frame. What is there only to work with is left out: the selection, the measurement, the cube.
// the time on this computer's clock, for a file's name: 2026-11-14-20-15
const stamp = (d = new Date()) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, '0')).join('-');
async function renderImage(width) {
  const pad = await drawPicture(width);
  if (!pad) return;
  const blob = await new Promise((r) => pad.toBlob(r, 'image/png'));
  busy();
  if (!blob) { tell('The picture was not made: it is too big for this browser. Try a smaller one.'); return; }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${S.note}-${stamp()}.png` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  notice(`the picture is saved: ${pad.width} × ${pad.height} px`);
}
/** The view as it is, `width` pixels wide (selection and measurement left out), on a canvas of its own. */
async function drawPicture(width) {
  const w = view.clientWidth, h = view.clientHeight;
  if (!S.data?.report?.built || !w || !h) { notice('open a Note that builds first'); return null; }
  const gl = renderer.getContext(), most = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE), 8192);
  const k = Math.min(width / w, most / w, most / h), ratio = renderer.getPixelRatio();
  const sel = S.sel, hot = [S.hot, S.hotPart], seen = [selLines, selDots, dimLine, dimDots].map((o) => o.visible);
  busy('drawing the picture…');
  await new Promise((r) => requestAnimationFrame(r));
  let pad;
  try {
    S.sel = nothing(); S.hot = null; S.hotPart = null; paint();
    for (const o of [selLines, selDots, dimLine, dimDots]) o.visible = false;
    renderer.setPixelRatio(k); renderer.setSize(w, h, false);
    lamps.quality(true);
    ground.visible = false;      // a picture is of what is built, not of the floor it is drawn on
    if (lamps.on) { lamps.update(smokeTime / 1000); lamps.render(camera); } else renderer.render(scene, camera);
    // read at once, before the next frame of the view clears it
    pad = Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height });
    const g = pad.getContext('2d'), bg = getComputedStyle(view).backgroundColor;
    g.fillStyle = /rgba\(.*, 0\)$|transparent/.test(bg) ? getComputedStyle(document.body).backgroundColor : bg;
    g.fillRect(0, 0, pad.width, pad.height);
    g.drawImage(canvas, 0, 0);
  } finally {
    S.sel = sel; [S.hot, S.hotPart] = hot; paint();
    [selLines, selDots, dimLine, dimDots].forEach((o, i) => { o.visible = seen[i]; });
    renderer.setPixelRatio(ratio); lamps.quality(false); resize(); wake(); busy();
  }
  return pad;
}
$('#shot').onclick = (e) => { const pop = $('#shotPop'); pop.hidden = !pop.hidden; e.currentTarget.classList.toggle('on', !pop.hidden); };
$('#shotGo').onclick = () => renderImage(Number($('#shotSize').value));
window.addEventListener('keydown', (e) => {      // F: frame what is selected (not while typing or drawing)
  if (e.key !== 'f' || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName ?? '') || (S.room === 'sketch' && sketch.state.active)) return;
  e.preventDefault();
  zoomToSelection();
});
$('#edges').onclick = (e) => { edgesOn = !edgesOn; e.currentTarget.classList.toggle('on', edgesOn); styleAll(); };
$('#ground').classList.toggle('on', groundOn);
$('#ground').onclick = (e) => { groundOn = !groundOn; e.currentTarget.classList.toggle('on', groundOn); try { localStorage.setItem('monet.ground', groundOn ? '1' : '0'); } catch { /* not kept */ } };
$('#style').innerHTML = Object.entries(STYLES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
$('#style').value = look.style;
$('#style').onchange = (e) => {
  look.set(e.target.value);
  saveView();
  dress(); renderPanel();
};
function saveView() {
  try { localStorage.setItem('monet.view', JSON.stringify({ style: look.style, projection: perspective ? 'perspective' : 'ortho', lens: persp.fov })); } catch { /* not remembered */ }
}
$('#projection').value = perspective ? 'perspective' : 'ortho';
$('#lens').value = String(persp.fov);
$('#lens').hidden = !perspective;
$('#projection').onchange = (e) => { perspective = e.target.value === 'perspective'; $('#lens').hidden = !perspective; syncCamera(); saveView(); };
// a wider or narrower lens, the part kept the same size in view: the camera walks in or back
$('#lens').onchange = (e) => {
  const half = seenHalf();
  persp.fov = Number(e.target.value);
  if (camera === persp) {
    persp.position.sub(controls.target).setLength(half * persp.zoom / Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2)).add(controls.target);
    persp.updateProjectionMatrix(); controls.update();
  }
  saveView();
};
$('#xray').onclick = (e) => { xray = !xray; e.currentTarget.classList.toggle('on', xray); styleAll(); };
$('#section').onclick = (e) => {
  sectionOn = !sectionOn; e.currentTarget.classList.toggle('on', sectionOn);
  $('#sectionPop').hidden = !sectionOn; setSection(); styleAll();
};
$('#sectionAxis').onchange = $('#sectionAt').oninput = () => { setSection(); };
$('#explode').oninput = (e) => {
  explode = Number(e.target.value);
  spread();
  camera.zoom = 1 / (1 + explode * 0.85);   // step back as it grows, so it stays in view
  camera.updateProjectionMatrix();
};
$('#partColours').onclick = (e) => { partColours = !partColours; e.currentTarget.classList.toggle('on', partColours); paint(); };
function assemblyBar() {
  const on = S.parts.length > 1 && !S.compare && S.room !== 'motion';
  for (const id of ['#explodeLabel', '#explode']) $(id).hidden = !on;
  $('#partColours').hidden = !(on && look.style === 'shaded');
  $('#explode').value = explode;
  const snaps = S.room === 'assembly' && !S.compare && Object.keys(S.data?.snaps ?? {}).length > 0;
  $('#placeMode').hidden = !snaps;
  if (!snaps && S.placing) { S.placing = false; S.placeAt = null; }
  $('#placeMode').classList.toggle('on', !!S.placing);
}
$('#placeMode').onclick = () => { S.placing = !S.placing; S.placeAt = null; assemblyBar(); showSnaps(); renderPanel(true); };

// ---- Motion: how the parts of an assembly move, and what moving them hits --------------------------------------
// The build carries the model (report.motion: bodies, joints and their axes as built, sweeps, what overlaps). The
// page poses the parts itself (motion.js, as monet/joints.py does); what a pose hits it asks of the server.
const model = () => (S.data?.report?.built ? S.data.report.motion ?? null : null);
const moving = () => S.room === 'motion' && !S.compare && !!model();
const turn = (f, [x, y, z]) => [f[0] * x + f[1] * y + f[2] * z, f[4] * x + f[5] * y + f[6] * z, f[8] * x + f[9] * y + f[10] * z];
function partPose() {
  const mo = model(), f = poseFrames(mo, S.pose, S.freePose), out = {};
  for (const [p, b] of Object.entries(bodyOf(mo))) out[p] = f[b];
  return out;
}
const atHome = () => !Object.values(S.pose).some((v) => v) && !Object.keys(S.freePose).length;
/** After a rebuild: the values of the joints still there are kept. */
function keepPose() {
  const mo = model();
  if (!mo) { Object.assign(S, { pose: {}, freePose: {}, clash: [] }); return; }
  const live = new Set(drivers(mo));
  S.pose = Object.fromEntries(Object.entries(S.pose).filter(([k]) => live.has(k)));
  S.freePose = Object.fromEntries(Object.entries(S.freePose).filter(([k]) => mo.free.includes(k)));
  spread();
  if (moving()) checkPose();
}

// what the pose hits, asked of the server (it reads the build's own mesh): at most one question at a time, and
// one more after the last change
let poseBusy = false, poseAgain = false;
function checkPose() {
  if (poseBusy) { poseAgain = true; return; }
  poseBusy = true;
  setTimeout(async () => {
    try {
      if (!moving() || sharing) return;      // (a shared study is watched: the server answers no pose there)
      if (atHome()) { S.clash = []; return; }
      const free = Object.fromEntries(Object.entries(S.freePose).map(([b, m]) => [b, [0, 1, 2, 3].map((r) => m.slice(r * 4, r * 4 + 4))]));
      S.clash = (await api(`/p/${S.project}/n/${S.note}/pose`, 'POST', { values: S.pose, free })).clashes;
    } catch { /* the server is away: nothing to show */ } finally {
      paint(); showClashes();
      poseBusy = false;
      if (poseAgain) { poseAgain = false; checkPose(); }
    }
  }, 90);
}
const clashWords = () => (S.clash.length ? S.clash.map(([a, b, v]) => `<div class="why err"><b>${esc(a)}</b> runs into <b>${esc(b)}</b>: ${fmt(v)} mm³</div>`).join('')
  : `<p class="ok" style="margin:0">${atHome() ? 'As built.' : 'Nothing is hit here.'}</p>`);
function showClashes() { const el = $('#poseClashes'); if (el) el.innerHTML = clashWords(); }

/** A joint moved to a value, kept within its range: the view and the panel follow. By hand, the timeline hears of it. */
function setJoint(name, value, hand = true) {
  const row = model()?.joints[name];
  if (!row || !Number.isFinite(value)) return;
  const [lo, hi] = span(row);
  S.pose[name] = Math.min(hi, Math.max(lo, Math.round(value * 100) / 100));
  spread(); syncSliders(); checkPose();
  if (hand) timeline.touched([name]);
}
function syncSliders() {
  const mo = model();
  if (!mo) return;
  const v = jointValues(mo, S.pose);
  document.querySelectorAll('[data-pose]').forEach((el) => { if (document.activeElement !== el) el.value = S.pose[el.dataset.pose] ?? 0; });
  document.querySelectorAll('[data-posenum]').forEach((el) => { if (document.activeElement !== el) el.value = fmt(S.pose[el.dataset.posenum] ?? 0); });
  document.querySelectorAll('[data-follow]').forEach((el) => { el.textContent = `${fmt(Math.round((v[el.dataset.follow] ?? 0) * 100) / 100)}${mo.joints[el.dataset.follow]?.unit ?? ''}`; });
  document.querySelectorAll('[data-posename]').forEach((el) => el.classList.toggle('on', atPose(el.dataset.posename)));
  timeline.values();
}
function goHome() { stopPlaying(); timeline.pause(); Object.assign(S, { pose: {}, freePose: {}, clash: [] }); spread(); syncSliders(); paint(); showClashes(); }
/** The joints moved by hand put at these values, each kept within its range; the locked ones and those that follow stay. */
function poseTo(values) {
  const mo = model();
  if (!mo) return [];
  stopPlaying();
  const set = [];
  for (const [k, v] of Object.entries(values)) {
    const row = mo.joints[k];
    if (row && !row.locked && !row.follows && row.kind !== 'rigid') { const [lo, hi] = span(row); S.pose[k] = Math.min(hi, Math.max(lo, v)); set.push(k); }
  }
  spread(); syncSliders(); checkPose();
  return set;
}
/** A named pose of the Note (POSES): every joint moved by hand to where it has it (0 where it says nothing). */
function goPose(name) {
  const p = model()?.poses?.[name];
  if (!p?.resolved) return;
  timeline.pause();
  S.pose = {};
  timeline.touched(poseTo(p.values));      // as a hand would: with auto key on, it is keyed
}
const atPose = (name) => {
  const mo = model(), p = mo?.poses?.[name];
  return !!p?.resolved && drivers(mo).every((k) => Math.abs((S.pose[k] ?? 0) - (p.values[k] ?? 0)) < 1e-6);
};

// ---- the view as a video, rendered in the background --------------------------------------------------------------
// Playing keeps time: a slow computer skips frames (the timeline moves by the clock). Render video draws every frame
// of the timeline (played(), in timeline.js) from the camera as it stood when it began, a few between
// each picture of the view, so the person goes on working and never sees them; H.264 (canvas/video.js). Done, the video
// plays over the view, smooth however slow this computer is. It starts by itself when playing runs under 25 fps.
const filmKey = () => JSON.stringify([S.project, S.note, studyName(), S.rev, timeline.anim.fps, timeline.anim.tracks, timeline.anim.actions, timeline.anim.section, lamps.on]);
const filmed = () => film?.key === filmKey() ? film : null;
function slowness(now) {      // how many pictures a second playing gets here: under 25, the video is rendered
  if (!timeline.playing || film) { slow = { from: 0, count: 0 }; return; }
  if (!slow.from) { slow = { from: now, count: 0 }; return; }
  slow.count++;
  if (now - slow.from < 2500) return;
  const fps = slow.count / ((now - slow.from) / 1000);
  slow = { from: 0, count: 0 };
  const key = filmKey();
  if (fps < SMOOTH && !filmSeen.has(key) && canWrite()) {
    filmSeen.add(key);
    startFilm(`This computer plays it at ${Math.round(fps)} fps, so frames are skipped: the smooth video is being rendered in the background`);
  }
}
async function startFilm(why = '') {
  if (!moving()) return notice('a video is rendered in Motion');
  if (film && !film.done) return;
  const anim = timeline.anim, frames = played(anim, anim.fps).slice(0, 7200);      // at most four minutes at 30 fps
  let w = canvas.width, h = canvas.height;
  const k = Math.min(1, 1920 / w, 1920 / h);
  w = Math.max(2, Math.round(w * k / 2) * 2); h = Math.max(2, Math.round(h * k / 2) * 2);
  const writer = await videoWriter({ width: w, height: h, fps: anim.fps });
  if (!writer) { tell('This browser cannot write H.264 video: try Chrome.'); return; }
  if (film?.url) URL.revokeObjectURL(film.url);
  const pad = Object.assign(document.createElement('canvas'), { width: w, height: h });
  // the study's camera keys, if it has any, move the video's camera: it starts as the projection their first key has
  const keyed = anim.tracks['@camera']?.[0]?.[1], cam = keyed ? (keyed.proj === 'ortho' ? ortho : persp).clone() : camera.clone();
  film = { key: filmKey(), note: S.note, frames, fps: anim.fps, i: 0, writer, w, h, pad, ctx: pad.getContext('2d'),
    cam, cw: canvas.width, ch: canvas.height, anim: structuredClone(anim), done: false, why };
  busy(`${why ? why + ': ' : ''}rendering the video… 0/${frames.length}`);
  renderPanel(true);
}
function stopFilm(why) {
  if (!film || film.done) return;
  film.writer.cancel();
  film = null;
  busy(); renderPanel(true);
  if (why) notice(why);
}
// a few frames of the video: each posed and lit as the timeline has it there, drawn from the film's camera, then the
// view put back as it was before the picture the person sees is drawn
function shoot() {
  const f = film;
  if (!moving() || S.note !== f.note) return stopFilm('the video stopped: the view left the animation');
  if (canvas.width !== f.cw || canvas.height !== f.ch) return stopFilm('the video stopped: the view changed size (render it again)');
  const budget = timeline.playing ? 12 : 40, t0 = performance.now(), mo = model();
  const pose = S.pose, levels = { ...lamps.levels }, hidden = new Set(S.hidden), see = { ...S.see }, cutAt = $('#sectionAt').value;
  const back = () => {      // the view as the person had it: the study's lines at the frame they stand at
    S.pose = pose; filmClock = null; lamps.lightly(levels); S.hidden = hidden; S.see = see;
    $('#sectionAt').value = cutAt; setSection(); placeParts();
    for (const one of groups.part.children) one.visible = !S.hidden.has(one.userData.part) && !(lamps.on && isKeepout(one.userData.part));
    styleAll();
  };
  let n = 0;
  try {
    while (f.i < f.frames.length && f.writer.backlog < 8 && (n === 0 || performance.now() - t0 < budget)) {
      const at = poseAt(f.anim, f.frames[f.i]), joints = {}, lit = {};
      for (const [k, v] of Object.entries(at)) {
        if (k.startsWith('~')) lit[k.slice(1)] = v;
        else if (mo.joints[k] && !mo.joints[k].follows) { const [lo, hi] = span(mo.joints[k]); joints[k] = Math.min(hi, Math.max(lo, v)); }
      }
      S.pose = { ...pose, ...joints };
      filmClock = { anim: f.anim, frame: f.frames[f.i] };
      lamps.lightly(lit);
      viewTo(at, f.cam);      // the study's camera onto the video's, where the section cuts, what is shown and see-through
      ground.visible = false;
      placeParts();
      if (lamps.on) { lamps.update(f.i / f.fps, f.cam); lamps.render(f.cam); } else renderer.render(scene, f.cam);
      f.ctx.drawImage(canvas, 0, 0, f.w, f.h);
      f.writer.add(f.pad, f.i);
      f.i++; n++;
    }
  } catch (e) { back(); return stopFilm(`the video failed: ${e.message}`); }
  back();
  if (n) busy(`${f.why ? f.why + ': ' : ''}rendering the video… ${f.i}/${f.frames.length}`);
  if (f.i >= f.frames.length && !f.finishing) {
    f.finishing = true;
    f.writer.finish().then((blob) => {
      f.done = true; f.url = URL.createObjectURL(blob); f.bytes = blob.size;
      busy(); renderPanel(true);
      notice('the video is ready: Watch it under Animation');
      if (f.why && film === f && moving() && S.note === f.note) watchFilm();      // started because playing was slow: shown at once, if the view is still there
    }).catch((e) => { film = null; busy(); tell(`The video was not made: ${e.message}`); });
  }
}
// the parts where S.pose puts them, and nothing else (no selection, axes or clash check): for a picture of a video
function placeParts() {
  const at = partPose();
  for (const one of groups.part.children) {
    const q = S.parts[one.userData.part];
    if (!at[q?.name]) continue;
    posed.set(...at[q.name]).decompose(one.position, one.quaternion, one.scale);
    one.updateMatrix();
  }
  groups.part.updateMatrixWorld(true);
  lamps.moved();
}
function watchFilm() {
  const f = film;
  if (!f?.url) return;
  $('#filmPlayer')?.remove();
  const box = Object.assign(document.createElement('div'), { id: 'filmPlayer', className: 'film-player' });
  box.innerHTML = `<video src="${f.url}" autoplay loop controls playsinline></video>
    <div class="film-bar"><span>${S.note} · ${f.frames.length} frames at ${fmt(f.fps)} fps · ${(f.bytes / 1e6).toFixed(1)} MB${filmed() ? '' : ' · <b>older than the timeline</b>'}</span>
    <a download="${S.note}.mp4" href="${f.url}">Download MP4</a><button data-film="close" title="back to the view (Esc)">✕</button></div>`;
  box.onclick = (e) => { if (e.target.closest('[data-film="close"]')) box.remove(); };
  view.append(box);
}
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#filmPlayer')?.remove(); });

// a joint driven back and forth through its range, the whole way in four seconds
let playing = 0;
function stopPlaying() {
  cancelAnimationFrame(playing); playing = 0;
  if (S.playing) { S.playing = null; document.querySelectorAll('[data-act="play"]').forEach((b) => { b.textContent = '▶'; }); }
}
function play(name) {
  if (S.playing === name) { stopPlaying(); return; }
  stopPlaying(); timeline.pause();
  const [lo, hi] = span(model().joints[name]), speed = (hi - lo) / 4;
  let dir = 1, last = performance.now();
  S.playing = name;
  document.querySelectorAll(`[data-act="play"][data-name="${name}"]`).forEach((b) => { b.textContent = '■'; });
  const step = (now) => {
    if (!moving() || S.playing !== name) { stopPlaying(); return; }
    let v = (S.pose[name] ?? 0) + dir * speed * Math.min(0.1, (now - last) / 1000);
    last = now;
    if (v >= hi) { v = hi; dir = -1; } else if (v <= lo) { v = lo; dir = 1; }
    setJoint(name, v, false);
    playing = requestAnimationFrame(step);
  };
  playing = requestAnimationFrame(step);
}

// the timeline along the bottom of the view in Motion (timeline.js): keys of the joints over frames, kept in the project
const timeline = createTimeline($('#timeline'), {
  readOnly: sharing,      // a shared study is played, not keyed
  pose: () => ({ ...S.pose, ...Object.fromEntries(Object.entries(lamps.levels).map(([k, v]) => [`~${k}`, v])), ...viewNow() }),
  first: (line) => (line[0] === '^' || line[0] === '%' ? 1 : undefined),      // a part was shown and solid before its first key
  setPose(values) {
    poseTo(values);
    for (const [k, v] of Object.entries(values)) if (k.startsWith('~')) setLevel(k.slice(1), v, false);
    viewTo(values);
  },
  async save(animation, key) {
    const [project, note, name] = key.split('/');
    try {
      const studies = (await api(`/p/${project}/studies/${encodeURIComponent(name)}`, 'PUT', { study: { ...animation, of: note } })).studies;
      if (S.project !== project) return;
      S.proj.studies = studies;
      S.rev = (await api(`/p/${project}/rev`)).rev;      // our own change: nothing to load again
      const keyed = [studies[name]?.tracks, studies[name]?.lights].some((t) => Object.values(t ?? {}).some((k) => k.length));
      if (!$('#panel [data-card="gif"]') !== !keyed) renderPanel();      // the Animation card comes or goes
    } catch (e) { notice(`the keyframes were not kept: ${e.message}`); }
  },
  height(px) { view.style.setProperty('--tl-h', `${px}px`); view.classList.toggle('timed', px > 0); if (under.timeline !== px) { under.timeline = px; if (ready) resize(); } },
});
function showTimeline() {
  const mo = moving() ? model() : null;
  if (!mo) { timeline.show(false); return; }
  const lit = S.data?.report?.lights ?? [], name = studyName(), study = theStudy(), key = `${S.project}/${S.note}/${name}`;
  // the parts the study shows or hides, or makes see-through, each a line: those it has keys for, and any keyed just now
  const live = key === shownStudy ? timeline.anim : null;      // keyed just now, not kept yet; another study's are not this one's
  const lines = new Set([...Object.keys(live?.tracks ?? {}), ...Object.keys(study?.visible ?? {}).map((p) => `^${p}`), ...Object.keys(study?.clear ?? {}).map((p) => `%${p}`)]);
  const parts = [...lines].filter((k) => /^[\^%]/.test(k)).sort((a, b) => a.slice(1).localeCompare(b.slice(1)) || a.localeCompare(b));
  const joints = [...drivers(mo).map((n) => ({ name: n, ...mo.joints[n] })),
    ...(lit.length ? [...lit.map((L) => ({ name: `~${L.name}`, label: L.name, kind: 'light', unit: '%', scale: 100 })),
      { name: '~room', label: 'room', kind: 'room', unit: '%', scale: 100 }, { name: '~haze', label: 'haze', kind: 'haze', unit: '%', scale: 100 }] : []),
    { name: '@camera', label: 'camera', kind: 'camera' },
    ...(study?.section || live?.section ? [{ name: '@section', label: 'section', kind: 'section', unit: '%', scale: 100 }] : []),
    ...parts.map((k) => (k[0] === '^' ? { name: k, label: `${k.slice(1)} shown`, kind: 'visible' } : { name: k, label: `${k.slice(1)} see-through`, kind: 'clear', unit: '%', scale: 100 }))];
  const entered = key !== shownStudy;
  timeline.show(true, key, study, joints);
  if (entered) { shownStudy = key; enterStudy(study); timeline.go(0); }
}

// ---- motion studies: named timelines of a project, each of an assembly, with its own camera, section, parts shown
// and see-through (monet.json studies, Project.set_study). The one open is kept per project in this browser; with
// none chosen, the assembly's own (named after it), which is what its timeline was before there were studies.
let shownStudy = null;
const studyKept = () => `monet.study.${S.project}`;
function studyName() {
  if (sharing) return S.state?.share?.study ?? S.note;      // the one shared, and only that
  let n = null;
  try { n = localStorage.getItem(studyKept()); } catch { /* none */ }
  const all = S.proj?.studies ?? {};
  return n && all[n] && (all[n].of ?? n) === S.note ? n : S.note;
}
const theStudy = () => S.proj?.studies?.[studyName()] ?? null;
function chooseStudy(name) {
  try { localStorage.setItem(studyKept(), name); } catch { /* this visit only */ }
  const of = S.proj?.studies?.[name]?.of ?? name;
  if (of !== S.note) { S.room = 'motion'; open(S.project, of); return; }      // a study of another assembly: that one, in Motion
  renderPanel(true);
}
/** A study opened: nothing hidden or see-through but what it keys, its section and its look. */
function enterStudy(study) {
  S.hidden.clear(); S.see = {};
  const cut = study?.section;
  sectionOn = !!cut; sectionFlip = !!cut?.flip;
  $('#section').classList.toggle('on', sectionOn); $('#sectionPop').hidden = !sectionOn;
  if (cut) { $('#sectionAxis').value = cut.axis ?? 'Z'; $('#sectionAt').value = valueAt(cut.keys, 0) ?? 0.5; }
  if (study?.view?.style && study.view.style !== look.style) { $('#style').value = study.view.style; $('#style').dispatchEvent(new Event('change')); }
  if (study?.view && typeof study.view.edges === 'boolean' && study.view.edges !== edgesOn) $('#edges').click();
  setSection(); spread(); styleAll();
}
const r4 = (x) => Math.round(x * 1e4) / 1e4;
/** The view as a study keys it. */
function cameraNow(cam = camera) {
  return { proj: cam.isPerspectiveCamera ? 'persp' : 'ortho', p: cam.position.toArray().map(r4), t: controls.target.toArray().map(r4),
    u: cam.up.toArray().map(r4), z: r4(cam.zoom), fov: r4(persp.fov) };
}
/** The view put where a study's key has it: the page's own camera (the controls follow), or a video's. */
function applyCamera(v, cam = camera) {
  if (cam === camera) {
    const want = v.proj === 'ortho' ? ortho : persp;
    if (want !== camera) { perspective = want === persp; useCamera(want); cam = camera; }
  }
  cam.up.set(...v.u); cam.position.set(...v.p); cam.zoom = v.z;
  if (cam.isPerspectiveCamera && v.fov) cam.fov = v.fov;
  cam.lookAt(...v.t); cam.updateProjectionMatrix();
  if (cam === camera) { controls.target.set(...v.t); controls.update(); wake(); }
}
/** What a study's lines are now: the camera, where the section cuts, and each part shown and how see-through. */
function viewNow() {
  const out = { '@camera': cameraNow(), '@section': Number($('#sectionAt').value) };
  S.parts.forEach((q, i) => { out[`^${q.name}`] = S.hidden.has(i) ? 0 : 1; out[`%${q.name}`] = S.see[q.name] ?? 1; });
  return out;
}
/** The Study and Parts cards as the frame shown has it (they are not drawn again for every frame). */
function syncStudyCard() {
  const f = document.querySelector('[data-studyframe]');
  if (!f) return;
  f.textContent = Math.round(timeline.frame);
  const cut = $('#studyCut');
  if (cut && document.activeElement !== cut) cut.value = $('#sectionAt').value;
  S.parts.forEach((q, i) => {
    const see = document.querySelector(`[data-see="${CSS.escape(q.name)}"]`), eye = document.querySelector(`[data-act="studyeye"][data-i="${i}"]`);
    if (see && document.activeElement !== see) see.value = S.see[q.name] ?? 1;
    if (eye) { eye.textContent = S.hidden.has(i) ? '○' : '●'; eye.closest('.row')?.querySelector('b')?.classList.toggle('muted', S.hidden.has(i)); }
  });
}
/** A study's lines at a frame, put into the view (`cam`: a video's camera, the page's own left alone). */
function viewTo(values, cam = camera) {
  let restyle = false, hid = false;
  if (values['@camera']) applyCamera(values['@camera'], cam);
  if (values['@section'] != null && sectionOn) { $('#sectionAt').value = values['@section']; setSection(); }
  for (const [k, v] of Object.entries(values)) {
    if (k[0] === '^') {
      const i = S.parts.findIndex((q) => q.name === k.slice(1)), gone = v === 0;
      if (i >= 0 && gone !== S.hidden.has(i)) { if (gone) S.hidden.add(i); else S.hidden.delete(i); hid = true; }
    } else if (k[0] === '%' && (S.see[k.slice(1)] ?? 1) !== v) { S.see[k.slice(1)] = v; restyle = true; }
  }
  if (hid) for (const one of groups.part.children) one.visible = !S.hidden.has(one.userData.part) && !(lamps.on && isKeepout(one.userData.part));
  if (restyle) styleAll();
  if (hid || restyle) wake();
  if (cam === camera) syncStudyCard();
}

// the axis of the joint pointed at in the panel, being dragged or being made
function axisNow() {
  const mo = model(), e = S.edit;
  if (!mo) return null;
  if (e && (e.kind === 'revolute' || e.kind === 'slider') && e.axisSel !== 'keep') {
    if (e.axisSel === 'face') {
      const f = theFace();
      if (!f || !(f.type === 'plane' || f.type === 'cylinder')) return null;
      const p = partOfFace(f.i), d = new THREE.Vector3(...(f.type === 'plane' ? f.normal : f.axis)).applyQuaternion(groups.part.children[p].quaternion);
      return { origin: placed(p, ...(f.type === 'plane' ? f.center : f.origin)), dir: d.toArray(), kind: e.kind };
    }
    if (e.axisSel === 'num') {
      const o = [e.ox, e.oy, e.oz].map((x) => Number(String(x ?? '').replace(',', '.'))), d = parseDir(e.dir);
      if (!o.every(Number.isFinite) || !d) return null;
      const v = typeof d === 'string' ? [0, 1, 2].map((i) => (i === 'XYZ'.indexOf(d.slice(-1)) ? (d[0] === '-' ? -1 : 1) : 0)) : d;
      const n = Math.hypot(...v), f = poseFrames(mo, S.pose, S.freePose)[e.on];
      return { origin: f ? apply(f, o) : o, dir: f ? turn(f, v.map((x) => x / n)) : v.map((x) => x / n), kind: e.kind };
    }
    const k = 'XYZ'.indexOf(e.axisSel);
    return k < 0 ? null : { origin: [0, 0, 0], dir: [0, 1, 2].map((i) => (i === k ? 1 : 0)), kind: e.kind };
  }
  const name = S.hotJoint ?? (e && !e.isNew ? e.name : null), row = name ? mo.joints[name] : null;
  if (!row?.origin) return null;
  const f = poseFrames(mo, S.pose, S.freePose)[row.on];
  return { origin: apply(f, row.origin), dir: turn(f, row.dir), kind: row.kind };
}
function showAxes() {
  wake();
  for (const o of axes.children) { o.geometry.dispose(); o.material.dispose(); }
  axes.clear();
  const a = moving() ? axisNow() : null;
  if (!a) return;
  const colour = a.kind === 'slider' ? 0x2fd0ff : 0xff9f1c, L = radius * 0.6;
  const ends = [...a.origin.map((v, k) => v - a.dir[k] * L), ...a.origin.map((v, k) => v + a.dir[k] * L)];
  const line = new LineSegments2(new LineSegmentsGeometry().setPositions(ends), new LineMaterial({ color: colour, linewidth: 3, depthTest: false, transparent: true }));
  line.material.resolution.set(view.clientWidth, view.clientHeight);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(ends.slice(3), 3));
  const tip = new THREE.Points(g, new THREE.PointsMaterial({ color: colour, size: 12, sizeAttenuation: false, depthTest: false, transparent: true }));
  for (const o of [line, tip]) { o.renderOrder = 9; o.frustumCulled = false; o.material.toneMapped = false; axes.add(o); }
}

// the tips: where each is now, on the screen and in the panel
function showTips() {
  for (const o of tipDots.children) { o.geometry.dispose(); o.material.dispose(); }
  tipDots.clear();
  const mo = model();
  if (!moving() || !mo?.tips) return;
  for (const [name, t] of Object.entries(mo.tips)) {
    if (!t.resolved) continue;
    const at = tipAt(mo, name, S.pose), g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
    for (const [size, colour] of [[22, 0x10131b], [16, 0xff2fb9], [7, 0xffffff]]) {      // a ring that shows on any part, any skin
      const dot = new THREE.Points(g.clone(), new THREE.PointsMaterial({ color: colour, size, sizeAttenuation: false, depthTest: false, transparent: true, toneMapped: false }));
      dot.renderOrder = 11; dot.frustumCulled = false;
      tipDots.add(dot);
    }
    g.dispose();
    const el = document.querySelector(`[data-tippos="${name}"]`);
    if (el) el.textContent = at.map((v) => fmt(Math.round(v * 100) / 100)).join(', ');
  }
}
function tipUnder(x, y) {
  const mo = model();
  if (!mo?.tips) return null;
  const to = projector();
  let best = null;
  for (const [name, t] of Object.entries(mo.tips)) {
    if (!t.resolved) continue;
    const [px, py] = to(...tipAt(mo, name, S.pose)), d = Math.hypot(px - x, py - y);
    if (d < 14 && (!best || d < best.d)) best = { name, d };
  }
  return best?.name ?? null;
}
// ---- snap points and what is put at them (SNAPS, PLACED) ------------------------------------------------------------
/** Where a snap point is in the view: on its part, so it goes with it when the assembly is pulled apart. */
function snapAt(name) {
  const s = S.data?.snaps?.[name], i = S.parts.findIndex((q) => q.name === s?.on);
  return !s ? null : i >= 0 && groups.part.children[i] ? placed(i, ...s.at) : [...s.at];
}
function showSnaps() {
  for (const o of snapDots.children) { o.geometry.dispose(); o.material.dispose(); }
  snapDots.clear();
  if (!S.placing || S.room !== 'assembly' || !S.data?.snaps) return;
  const all = [], chosen = [];
  for (const name of Object.keys(S.data.snaps)) (name === S.placeAt ? chosen : all).push(...snapAt(name));
  for (const [pts, size, colour] of [[all, 11, 0x10131b], [all, 7, 0x5ef6ff], [chosen, 18, 0x10131b], [chosen, 13, 0xfcee0a]]) {
    if (!pts.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const dot = new THREE.Points(g, new THREE.PointsMaterial({ color: colour, size, sizeAttenuation: false, depthTest: false, transparent: true, toneMapped: false }));
    dot.renderOrder = 11; dot.frustumCulled = false;
    snapDots.add(dot);
  }
}
function snapUnder(x, y) {
  if (!S.data?.snaps) return null;
  const to = projector();
  let best = null;
  for (const name of Object.keys(S.data.snaps)) {
    const [px, py] = to(...snapAt(name)), d = Math.hypot(px - x, py - y);
    if (d < 12 && (!best || d < best.d)) best = { name, d };
  }
  return best?.name ?? null;
}
const builtAs = (name) => S.parts.some((q) => q.name === name || q.name.startsWith(name + '/'));
function placeName(note) {
  let k = 1;
  while (S.data?.placed?.[`${note}_${k}`] || builtAs(`${note}_${k}`)) k++;
  return `${note}_${k}`;
}
function placeCard() {
  const snaps = S.data.snaps ?? {}, placedNow = S.data.placed ?? {}, s = S.placeAt && snaps[S.placeAt];
  const notes = (S.proj?.notes ?? []).filter((n) => n.kind !== 'module' && n.name !== S.note).map((n) => n.name);
  const which = notes.includes(S.placeNote) ? S.placeNote : notes[0];
  const here = !s ? `<p class="muted">Click a point in the view: one of the ${Object.keys(snaps).length} places ${esc(S.note)} has for other Notes.</p>`
    : `<p>At <b>${esc(S.placeAt)}</b>${s.on ? ` on ${esc(s.on)}` : ''}: ${fmt(s.at)} mm</p>
      <div class="line"><select id="placeNote" title="the Note to put there">${notes.map((n) => `<option ${n === which ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
        <select id="placeTurn" title="turned about Z">${[0, 90, 180, 270].map((t) => `<option value="${t}">${t}°</option>`).join('')}</select></div>
      <div class="line"><input id="placeName" value="${esc(which ? placeName(which) : '')}" spellcheck="false" title="the name of this instance">
        <button class="primary" data-act="place" ${which ? '' : 'disabled'}>Place</button></div>`;
  const rows = Object.entries(placedNow).map(([k, v]) => `<div class="check"><div class="row"><span><b>${esc(k)}</b> ${esc(v.note)} at ${esc(v.at)}${v.turn ? `, ${v.turn}°` : ''}</span>
      <button class="x" data-act="unplace" data-name="${esc(k)}" title="take it away">×</button></div>
      ${builtAs(k) ? '' : '<div class="why warn">waiting for your agent to build it: shown see-through</div>'}</div>`).join('');
  return card('place', 'Place', `${here}${rows ? `<h3>Placed</h3>${rows}` : ''}
    <p class="muted">Placing writes it into ${esc(S.note)}'s PLACED; your agent builds the assembly again with it.</p>`);
}
/** The instances not built yet, from their own Notes' last builds, see-through at their snap points. */
const ghostModels = new Map();
async function showGhosts() {
  ghosts.clear();
  const placedNow = S.data?.placed ?? {}, snaps = S.data?.snaps ?? {};
  if (!['assembly', 'motion'].includes(S.room) || S.compare) return;
  for (const [name, p] of Object.entries(placedNow)) {
    const s = snaps[p.at];
    if (!s || builtAs(name)) continue;      // in the build on show (the last one, while it waits): there already
    const url = `${root}/p/${S.project}/n/${p.note}/model.glb?last=1&r=${S.rev}`;
    let model = ghostModels.get(url);
    if (!model) {
      model = new THREE.Group();
      try { await loadInto(model, url, true); } catch { continue; }
      model.traverse((o) => {
        if (o.isMesh) o.material = new THREE.MeshBasicMaterial({ color: 0x5ef6ff, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
        else if (o.userData.edges) o.material = new THREE.LineBasicMaterial({ color: 0x5ef6ff, transparent: true, opacity: 0.7 });
      });
      ghostModels.set(url, model);
    }
    const one = model.clone();
    one.position.set(...s.at);
    one.rotation.set(0, 0, THREE.MathUtils.degToRad((s.turn ?? 0) + (p.turn ?? 0)));
    ghosts.add(one);
  }
}

/** Lead a tip to a point: the joints moved by hand are solved for it, from the pose they are in. */
function reach(name, target) {
  const mo = model(), r = reachFor(mo, name, target, S.pose);
  for (const [k, v] of Object.entries(r.values)) if (mo.joints[k] && !mo.joints[k].locked) S.pose[k] = Math.round(v * 1e4) / 1e4;      // to where the solver put it, not a slider's step
  spread(); syncSliders(); checkPose();
  timeline.touched(Object.keys(r.values));
  const el = document.querySelector(`[data-tipstatus="${name}"]`);
  if (el) { el.className = `why ${r.reached ? 'ok' : 'warn'}`; el.textContent = r.reached ? 'there' : `out of reach: it comes within ${fmt(Math.round(r.off * 10) / 10)} mm`; }
  return r;
}

const KIND = { revolute: '⟳', slider: '⇄', rigid: '⛓' };
const UNITS = { revolute: '°', slider: 'mm' };
function sweepWords(s, unit) {
  if (!s) return '';
  if (s.skipped) return esc(s.skipped);
  const hits = [s.stop_min != null ? `hits at ${fmt(s.stop_min)}${unit} going down` : '', s.stop_max != null ? `at ${fmt(s.stop_max)}${unit} going up` : ''].filter(Boolean);
  const first = (s.clashes ?? []).map((c) => `${fmt(c[0])} … ${fmt(c[1])}${unit}: ${c[2].slice(0, 2).map(([a, b]) => `${esc(a)} × ${esc(b)}`).join(', ')}`);
  return (hits.length ? `moved alone it ${hits.join(', ')}` : `moved alone it hits nothing from ${fmt(s.searched?.[0])} to ${fmt(s.searched?.[1])}${unit}`)
    + (s.clash_mm3 > 1 ? ` · <span class="err">clashes within its range</span>` : '')
    + (first.length ? `<div class="mono">${first.slice(0, 3).join('<br>')}</div>` : '');
}

function motionCards() {
  const mo = model(), spec = S.data.joints ?? {};
  if (!mo) return [card('motion', 'Motion', '<p class="muted">Motion is for an assembly that builds: open one.</p>')];
  const bodies = Object.keys(mo.bodies), v = jointValues(mo, S.pose), n = Object.keys(spec).length;
  const head = (name, kind, what, right) => `<div class="row"><span><span class="kind">${KIND[kind] ?? '?'}</span><b>${esc(name)}</b> <span class="muted">${what}</span></span>${right}
    <button class="x" data-act="jointedit" data-name="${esc(name)}" title="change this joint">✎</button></div>`;
  const groupRows = Object.entries(spec).filter(([, j]) => j.kind === 'rigid' && j.parts).map(([name, j]) => `<div class="check joint" data-joint="${esc(name)}">
    ${head(name, 'rigid', `${(j.parts ?? []).length} parts move as one`, '')}<div class="why mono">${(j.parts ?? []).map(esc).join(', ')}</div></div>`);
  const rows = Object.entries(mo.joints).map(([name, row]) => {
    const what = `${esc(row.moves)} on ${esc(row.on)}`;
    const lock = row.kind !== 'rigid' && !row.follows && row.resolved
      ? `<button class="x lock ${row.locked ? 'on' : ''}" data-act="lock" data-name="${esc(name)}" title="${row.locked ? 'locked: it stays where it is; click to free it' : 'lock it: it stays where it is'}">${row.locked ? 'locked' : 'lock'}</button>` : '';
    const top = head(name, row.kind, what + (row.resolved ? '' : ' <span class="err">not found</span>'), lock);
    if (!row.resolved) return `<div class="check joint" data-joint="${esc(name)}">${top}<div class="why err">${esc(row.why)}</div></div>`;
    if (row.kind === 'rigid') return `<div class="check joint" data-joint="${esc(name)}">${top}<div class="why">held fast</div></div>`;
    if (row.follows) return `<div class="check joint" data-joint="${esc(name)}">${top}<div class="row"><span class="why">follows ${Object.entries(row.follows).map(([k, f]) => `${esc(k)} × ${fmt(f)}`).join(' + ')}</span>
      <span class="v mono" data-follow="${esc(name)}">${fmt(Math.round(v[name] * 100) / 100)}${row.unit}</span></div>${fact(torqueWords(mo.torque?.[name], row.unit))}</div>`;
    const [lo, hi] = span(row), off = row.locked ? 'disabled' : '';
    return `<div class="check joint" data-joint="${esc(name)}">${top}
      <div class="line"><input type="range" data-pose="${esc(name)}" name="pose:${esc(name)}" min="${lo}" max="${hi}" step="${row.kind === 'revolute' ? 0.5 : 0.1}" value="${S.pose[name] ?? 0}" ${off}
        data-icon="${KIND[row.kind] ?? '◈'}" data-label="${esc(name)}" data-unit="${esc(row.unit)}" data-key="joint:${row.kind}" data-default="0" title="where ${esc(name)} is">
        <input class="num" data-posenum="${esc(name)}" value="${fmt(S.pose[name] ?? 0)}" inputmode="decimal" ${off}><span class="muted unit">${row.unit}</span>
        <button class="x" data-act="play" data-name="${esc(name)}" title="move it back and forth through its range" ${off}>${S.playing === name ? '■' : '▶'}</button></div>
      <div class="why"><button class="inline" data-act="rangeedit" data-name="${esc(name)}" title="type its range">${row.range ? `${fmt(lo)} … ${fmt(hi)}${row.unit}` : 'no range'}</button> · ${sweepWords(mo.sweeps?.[name], row.unit)}</div>
      ${fact(torqueWords(mo.torque?.[name], row.unit))}</div>`;
  });
  const picked = [...S.sel.part].map((i) => S.parts[i]?.name).filter(Boolean);
  const cards = [...studyCards(), card('motion', `Motion · ${n} joint${n === 1 ? '' : 's'}`, `
    ${mo.problems.map((t) => `<div class="why err">${esc(t)}</div>`).join('')}
    <div class="row"><span class="k">ground</span><span class="v"><select id="groundSel" title="what stays put: the parts the others move on">
      ${(mo.ground.length ? [] : ['']).concat(bodies).map((b) => `<option value="${esc(b)}" ${mo.ground[0] === b ? 'selected' : ''}>${b ? esc(b) : '(nothing yet)'}</option>`).join('')}</select></span></div>
    ${groupRows.join('')}${rows.join('') || (groupRows.length ? '' : '<p class="muted">No joints yet: every part is free. Make one with New joint, or ask your agent.</p>')}
    ${mo.free.length ? `<p class="muted">Free, no joint holds them: ${mo.free.map(esc).join(', ')}. Drag them anywhere.</p>` : ''}
    ${Object.entries(mo.tips ?? {}).map(([name, t]) => `<div class="check joint tip" data-tip="${esc(name)}">
      <div class="row"><span><span class="kind">◎</span><b>${esc(name)}</b> <span class="muted">a point on ${esc(t.on)}: drag it in the view</span></span></div>
      ${t.resolved ? `<div class="row"><span class="k">now at</span><span class="v mono" data-tippos="${esc(name)}">${tipAt(mo, name, S.pose).map((v) => fmt(Math.round(v * 100) / 100)).join(', ')}</span></div>
      <div class="line"><input class="num" data-tipto="${esc(name)}" data-k="0" placeholder="x"><input class="num" data-tipto="${esc(name)}" data-k="1" placeholder="y">
        <input class="num" data-tipto="${esc(name)}" data-k="2" placeholder="z"><button data-act="tipgo" data-name="${esc(name)}" title="solve the joints to put it there">Go</button></div>
      <div class="why" data-tipstatus="${esc(name)}">mm, in the assembly's frame</div>` : `<div class="why err">${esc(t.why)}</div>`}</div>`).join('')}
    <div class="line"><button data-act="posehome" title="every joint back to 0">As built</button><span style="flex:1"></span>
      <button data-act="groupmake" ${picked.length > 1 ? '' : 'disabled'} title="select two or more objects first: they move as one">Group${picked.length > 1 ? ` ${picked.length}` : ''}</button>
      <button class="primary" data-act="jointnew">New joint</button></div>
    <p class="muted">Drag a part in the view: it moves as its joint lets it. A joint that follows others moves with them.</p>`)];
  const poses = Object.entries(mo.poses ?? {});
  // the keep-outs a check holds clear in a pose: only there is something in one an error
  const heldClear = (name) => new Set((S.data?.report?.checks ?? []).filter((c) => c.what.startsWith(`pose.${name}.clear.`)).map((c) => c.what.slice(`pose.${name}.clear.`.length)));
  if (poses.length) cards.push(card('poses', `Poses · ${poses.length}`, `${poses.map(([name, p]) => `<div class="check pose ${atPose(name) ? 'on' : ''}" data-posename="${esc(name)}">
      <div class="row"><span><b>${esc(name)}</b> <span class="muted">${p.resolved ? esc(poseValues(p.values, mo.joints)) : ''}</span></span>
        <button data-act="posego" data-name="${esc(name)}" ${p.resolved ? '' : 'disabled'} title="put the joints where this pose has them">Go</button></div>
      ${poseLines(p, heldClear(name)).map(fact).join('')}</div>`).join('')}
    <p class="muted">The Note's POSES, worked out from the build. A check can hold pose.NAME.clear.KEEPOUT, interference_mm3 and clash_mm3.</p>`));
  const inter = mo.interference ?? { pairs: [] };
  cards.push(card('clash', `Clashes${S.clash.length ? ` · ${S.clash.length}` : ''}`, `<div id="poseClashes">${clashWords()}</div>
    <div class="row" style="margin-top:8px"><span class="k">as built</span><span class="v">${inter.pairs.length ? `${fmt(inter.total_mm3)} mm³ overlap` : 'nothing overlaps'}</span></div>
    ${inter.pairs.map(([a, b, vol]) => `<div class="why warn"><b>${esc(a)}</b> and <b>${esc(b)}</b>: ${fmt(vol)} mm³</div>`).join('')}
    ${mo.unchecked?.length ? `<p class="muted">Not checked, their mesh is not closed: ${mo.unchecked.map(esc).join(', ')}</p>` : ''}
    <p class="muted">A clash is new overlap as parts move; what overlaps as built is listed apart. A check can hold joint.NAME.stop_min, stop_max and clash_mm3.</p>`));
  const lit = S.data.report?.lights ?? [];
  const pixelWords = (L) => {      // what the build found of a pixels light: how many, their LEDs, the current at full white
    const p = S.data.report?.pixels?.[L.name];
    if (!p || p.waiting) return `${esc(L.glow)} as pixels · ${p?.waiting ? 'build again to find them' : ''}`;
    return `${p.count} pixels${p.leds ? ` · ${p.leds_total} LEDs, ${fmt(p.leds.min)}–${fmt(p.leds.max)} a pixel · densest/sparsest ${fmt(p.density_ratio)} · ${fmt(p.current_a)} A at full white${p.unlit ? ` · ${p.unlit} unlit` : ''}` : ' · no LEDs given (leds)'}`;
  };
  if (lit.length) {
    const ICON = { spot: '◭', projector: '▣', laser: '⟋', point: '✦', glow: '◌', room: '⌂', haze: '≋' };
    const slider = (name, kind, what) => `<div class="check light" data-lightrow="${esc(name)}"><div class="row"><span><span class="kind">${ICON[kind] ?? '✦'}</span><b>${esc(name)}</b> <span class="muted">${what}</span></span></div>
      <div class="line"><input type="range" data-light="${esc(name)}" min="0" max="1" step="0.01" value="${lamps.levels[name] ?? 1}" data-icon="${ICON[kind] ?? '✦'}" data-label="${esc(name)}"
        data-scale="100" data-unit="%" data-key="light:${kind}" data-default="${kind === 'room' ? 0.12 : kind === 'haze' ? 0.6 : 1}" title="how bright ${esc(name)} is"></div></div>`;
    const about = (L) => L.kind === 'spot' ? `${fmt(L.angle)}° beam, ${fmt(L.lumens)} lm, ${fmt(Math.round(L.candela))} cd`
      : L.kind === 'projector' ? `throw ${fmt(L.throw)}, ${fmt(L.picture.width_at_1m)} × ${fmt(L.picture.height_at_1m)} mm at 1 m, ${fmt(L.lumens)} lm`
      : L.kind === 'laser' ? `${fmt(L.mw)} mW${L.fan ? `, a ${fmt(L.fan)}° fan` : ''}` : L.kind === 'glow' ? `${esc(L.glow)} glows`
      : L.kind === 'pixels' ? pixelWords(L) : `${fmt(L.lumens)} lm`;
    const timed = (name) => !!theStudy()?.patterns?.[name]?.length;
    const picker = (L) => L.kind !== 'pixels' ? '' : `<div class="line"><span class="muted">pattern</span><select data-pattern="${esc(L.name)}" title="${timed(L.name) ? 'the timeline sets it: this shows one while it is not playing a pattern' : 'what the pixels play here (the agent puts patterns on the timeline: animate)'}">
      ${['solid', 'chase', 'wave', 'scan', 'rainbow', 'sparkle', 'off'].map((k) => `<option ${(previews[L.name]?.kind ?? 'solid') === k ? 'selected' : ''}>${k}</option>`).join('')}</select>${timed(L.name) ? '<span class="muted">· on the timeline</span>' : ''}</div>`;
    cards.push(card('lights', `Lights · ${lit.length}`, `<div class="line"><button data-act="lights" class="${lamps.on ? 'on' : ''}" title="the lights, the beams in smoke, the room dimmed">${lamps.on ? '● Lights on' : '○ Lights off'}</button>
      <span style="flex:1"></span><span class="muted">${lamps.on ? 'the floor and a wall to land on' : ''}</span></div>
      ${lit.map((L) => slider(L.name, L.kind, `${L.kind}${L.on ? ` on ${esc(L.on)}` : ''} · ${about(L)}`) + picker(L)).join('')}
      ${slider('room', 'room', 'the room\'s own light')}${slider('haze', 'haze', 'smoke in the air: how much the beams show')}
      <p class="muted">The Note's LIGHTS. Their levels, the room's and the haze are lines on the timeline: key them to time an animation by its light.</p>`));
  }
  const anim = theStudy();
  if (Object.values(anim?.tracks ?? {}).some((k) => k.length) || Object.values(anim?.lights ?? {}).some((k) => k.length)) {
    const f = film?.note === S.note ? film : null, rendering = f && !f.done;
    cards.push(card('gif', 'Animation', `<p class="muted" style="margin-top:0">The timeline, ${fmt(anim.length)} frames at ${fmt(anim.fps)} fps. <b>Render video</b> draws every frame from this view, lights and all, in the background while you work: smooth however slow this computer is (it starts by itself when playing runs under ${SMOOTH} fps). When it is done: Watch, and Download MP4 there.</p>
      <div class="line"><button class="primary" data-act="film" title="${rendering ? 'stop rendering the video' : 'draw every frame of the timeline from this view, in the background, as an H.264 video'}">${rendering ? '■ Stop' : '● Render video'}</button>${f?.done ? `<button data-act="watch" title="the video over the view${filmed() ? '' : ' (made before the timeline changed)'}">▶ Watch</button>` : ''}<span style="flex:1"></span></div>`));
  }
  return cards;
}

// A joint's every property, in a sheet beside the panel (pop.js): the ✎ of its row, New joint and Group open it.
// The open study, at the top of Motion: which one (of this project's), its section, its camera; and its parts, each
// shown or hidden and how see-through, keyed at the frame the timeline stands at.
function studyCards() {
  const name = studyName(), study = theStudy(), all = Object.entries(S.proj?.studies ?? {});
  if (!all.some(([n]) => n === name)) all.push([name, { of: S.note }]);
  const frame = Math.round(timeline.frame), on = sectionOn, axis = $('#sectionAxis').value;
  const keys = (field) => (study?.[field] ? Object.keys(study[field]).length : 0), cams = study?.camera?.length ?? 0;
  const list = all.sort(([a], [b]) => a.localeCompare(b)).map(([n, st]) => `<option value="${esc(n)}" ${n === name ? 'selected' : ''}>${esc(n)}${(st.of ?? n) !== S.note ? ` · of ${esc(st.of ?? n)}` : ''}</option>`).join('');
  const head = card('study', `Study · ${esc(name)}`, `
    <div class="line"><select id="studySel" title="the project's motion studies: a timeline each, with its own camera, section and parts">${list}</select></div>
    <div class="line even"><button data-act="studynew" title="a new study of ${esc(S.note)}">New</button><button data-act="studyrename" title="rename this study">Rename</button>
      <button data-act="studyshare" title="a link to watch this study, for anyone who has it; notes on it, signed in with GitHub, become issues of the project's repository" ${study ? '' : 'disabled'}>Share…</button>
      <button class="danger" data-act="studydel" title="remove this study" ${name === S.note && !study ? 'disabled' : ''}>Remove</button></div>
    <div class="line"><label><input type="checkbox" id="studySection" ${on ? 'checked' : ''}> section</label>
      <select id="studyAxis" ${on ? '' : 'disabled'}>${['X', 'Y', 'Z'].map((a) => `<option ${a === axis ? 'selected' : ''}>${a}</option>`).join('')}</select>
      <label><input type="checkbox" id="studyFlip" ${sectionFlip ? 'checked' : ''} ${on ? '' : 'disabled'}> the other side</label></div>
    ${on ? `<div class="line"><input type="range" id="studyCut" min="0" max="1" step="0.002" value="${esc($('#sectionAt').value)}" data-icon="◧" data-label="section"
      data-scale="100" data-unit="%" data-key="study:section" title="where it cuts: keyed at this frame"></div>` : ''}
    <div class="line even"><button data-act="studycam" title="the view as it is now, keyed at this frame: between keys the camera moves">◉ Key the camera</button>
      <button data-act="studylook" title="this study is seen in ${esc(STYLES[look.style] ?? look.style)}${edgesOn ? ', with edges' : ''}, as now">Keep this look</button></div>
    <p class="muted" style="margin:4px 0 0">${cams ? `${cams} camera key${cams === 1 ? '' : 's'}` : 'The camera is free: no key yet.'}</p>
    <p class="muted">What is shown, see-through, where the section cuts and the camera are keyed at the frame shown (<b data-studyframe>${frame}</b>), on the timeline as lines of their own. ${keys('visible') + keys('clear') ? '' : 'Parts: below.'}</p>`);
  // the controls first, in columns of their own, so they run in line whatever the names' lengths
  const rows = S.parts.map((q, i) => `<div class="check" data-studypart="${i}"><div class="row lead seen">
      <button class="x" data-act="studyeye" data-i="${i}" title="${S.hidden.has(i) ? 'show it' : 'hide it'} from this frame on (keyed)">${S.hidden.has(i) ? '○' : '●'}</button>
      <input type="range" data-see="${esc(q.name)}" min="0.05" max="1" step="0.01" value="${S.see[q.name] ?? 1}" title="how solid ${esc(q.name)} is: 100 % solid, less is see-through (keyed at this frame)"
        data-icon="◌" data-label="${esc(q.name)} solid" data-scale="100" data-unit="%" data-key="study:see" data-default="1">
      <b class="${S.hidden.has(i) ? 'muted' : ''}" title="${esc(q.name)}">${esc(q.name)}</b></div></div>`).join('');
  return [head, card('studyparts', `Parts · ${S.parts.length}`, `${rows}<p class="muted">A part hidden or made see-through here is keyed at this frame: it stays so until its next key.</p>`)];
}
/** A study's name typed: in a sheet under the button (pop.js), Enter or the button makes it. */
function nameStudy(anchor, title, start, then) {
  const el = pop(anchor, `<div class="pop-head"><b>${esc(title)}</b><button class="x" data-act="close">×</button></div>
    <div class="line"><input data-r="name" value="${esc(start)}" maxlength="48" placeholder="tool lock, unlocking in section …"><button class="primary" data-act="ok">OK</button></div>
    <p class="muted">Letters, digits, spaces, _ . -</p>`, { key: 'study' });
  const go = () => {
    const v = el.querySelector('[data-r="name"]').value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,47}$/.test(v)) { tell('A study is named with letters, digits, spaces, _ . -, beginning with a letter or a digit.'); return; }
    if (v !== start && S.proj?.studies?.[v]) { tell(`There is a study ${v} already.`); return; }
    closePop(); then(v);
  };
  el.addEventListener('click', (e) => { const a = e.target.closest('[data-act]')?.dataset.act; if (a === 'close') closePop(); if (a === 'ok') go(); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
}
/** Sharing the open study: a link to watch it (the share door), the repository its notes go to as issues. The link is
 *  answered once, when it is made: the server keeps only its fingerprint. */
async function shareStudy(anchor) {
  const name = studyName(), base = `/p/${S.project}/studies/${encodeURIComponent(name)}/share`;
  let got;
  try { got = await api(base); } catch (e) { tell(e.message); return; }
  const html = () => { const link = got.link ?? ''; return `<div class="pop-head"><b>Share ${esc(name)}</b><button class="x" data-act="close">×</button></div>
    ${got.github ? '' : '<p class="err">Signing in with GitHub is not set up on this server (MONET_GITHUB_ID, MONET_GITHUB_SECRET): a link can be watched, but nobody can leave a note.</p>'}
    <p class="muted">Anyone who has the link can watch this study as built, and nothing else of the project: no source, no check, no other Note. To leave a note they sign in with GitHub; it becomes an issue of the repository, written by them on GitHub, and Monet keeps none of it.</p>
    <div class="line"><span class="muted">Repository</span><input data-r="repo" value="${esc(got.repository ?? '')}" placeholder="owner/name" spellcheck="false"><button data-act="repo">Set</button></div>
    ${link ? `<div class="line"><input readonly data-r="link" value="${esc(link)}"><button data-act="copy" data-what="link">Copy</button></div>
      <div class="line"><input readonly data-r="md" value="${esc(`[▶ ${name}](${link})`)}"><button data-act="copy" data-what="md">Copy for a README</button></div>
      <p class="muted">Shared since ${esc(new Date(got.shared.made).toLocaleString())}. It is here whenever you open Share; a new link closes this one.</p>`
      : got.shared ? `<p>Shared since ${esc(new Date(got.shared.made).toLocaleString())}. This link was made before Monet kept links, so it cannot be shown again: make a new one to see it here (the old one stops working).</p>` : '<p class="muted">Not shared.</p>'}
    <div class="line"><button class="primary" data-act="make">${got.shared ? 'New link' : 'Make a link'}</button>${got.shared ? '<button class="danger" data-act="unshare">Close the link</button>' : ''}</div>`; };
  const el = pop(anchor, html(), { key: 'share', wide: true });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'), a = b?.dataset.act;
    if (!a) return;
    try {
      if (a === 'close') { closePop(); return; }
      if (a === 'copy') { await navigator.clipboard.writeText(el.querySelector(`[data-r="${b.dataset.what}"]`).value); notice('copied'); return; }
      if (a === 'repo') { got.repository = (await api(`/p/${S.project}/repository`, 'PUT', { repository: el.querySelector('[data-r="repo"]').value })).repository; notice(got.repository ? `notes go to ${got.repository}` : 'no repository'); }
      if (a === 'make') {
        if (got.shared && !(await ask(`A new link to ${name}? The one you shared stops working.`, { yes: 'New link', danger: true }))) return;
        got = await api(base, 'POST');
      }
      if (a === 'unshare') { if (!(await ask(`Close the link to ${name}? Whoever has it can no longer watch it.`, { yes: 'Close it', danger: true }))) return; got = await api(base, 'DELETE'); }
      refill(html());
    } catch (err) { tell(err.message); }
  });
}
const putStudy = async (name, study) => { S.proj.studies = (await api(`/p/${S.project}/studies/${encodeURIComponent(name)}`, study ? 'PUT' : 'DELETE', study ? { study } : undefined)).studies; };

function editorHtml(mo) {
  const e = S.edit, bodies = Object.keys(mo.bodies), face = theFace();
  const card = (_key, title, body) => `<div class="pop-head"><b>${title}</b><button class="x" data-act="jointcancel" title="close (Esc)">×</button></div>${body}`;
  const opts = (list, cur) => list.map(([v, label]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(label)}</option>`).join('');
  const name = `<div class="line"><input data-edit="name" value="${esc(e.name)}" placeholder="name: hinge, slide, j1…" maxlength="40" ${e.isNew ? '' : 'readonly'}></div>`;
  const buttons = `<div class="line">${e.isNew ? '' : '<button class="danger" data-act="jointdelete">Remove</button>'}<span style="flex:1"></span>
    <button data-act="jointcancel">Cancel</button><button class="primary" data-act="jointsave">Save</button></div>`;
  if (e.kind === 'group') {
    return card('jointedit', e.isNew ? 'New rigid group' : `Group · ${esc(e.name)}`, `${name}
      <p class="muted">These move as one: ${(e.parts ?? []).map(esc).join(', ')}. Name the group and give it joints like a part.</p>${buttons}`);
  }
  const usable = face && (face.type === 'plane' || face.type === 'cylinder');
  const axisTags = Object.entries(S.data.tags ?? {}).filter(([, t]) => ['round_hole', 'square_hole', 'boss', 'planar_face'].includes(t.kind)
    || (t.kind === 'group' && (t.of ?? []).length === 2 && t.of.every((x) => x.kind === 'point')));
  const keep = e.original?.axis;
  const axisList = [...(keep ? [['keep', `as it is: ${typeof keep === 'string' ? `the tag ${keep}` : `${keep.dir} through ${(keep.origin ?? [0, 0, 0]).map((x) => Math.round(x * 10) / 10).join(', ')}`}`]] : []),
    ...(usable ? [['face', `the selected face: ${words(face)}`]] : []), ...axisTags.map(([k, t]) => [`tag:${k}`, `the tag ${k} (${t.kind})`]),
    ['X', 'X, through the origin'], ['Y', 'Y, through the origin'], ['Z', 'Z, through the origin'], ['num', 'typed: a point and a direction']];
  if (!axisList.some(([v]) => v === e.axisSel)) e.axisSel = axisList[0][0];
  const unit = UNITS[e.kind] ?? '';
  const turns = e.kind === 'revolute' || e.kind === 'slider';
  return card('jointedit', e.isNew ? 'New joint' : `Joint · ${esc(e.name)}`, `${name}
    <div class="line"><select data-edit="kind">${opts([['revolute', '⟳ revolute: turns about an axis'], ['slider', '⇄ slider: moves along an axis'], ['rigid', '⛓ rigid: held fast']], e.kind)}</select></div>
    ${row('moves', `<select data-edit="moves">${opts(bodies.map((b) => [b, b]), e.moves)}</select>`)}
    ${row('on', `<select data-edit="on">${opts(bodies.map((b) => [b, b]), e.on)}</select>`)}
    ${turns ? `${row('axis', `<select data-edit="axisSel">${opts(axisList, e.axisSel)}</select>`)}
      ${e.axisSel === 'num' ? `<div class="line"><span class="muted" style="flex:1">through, mm</span>${['ox', 'oy', 'oz'].map((k, i) => `<input data-edit="${k}" value="${esc(e[k] ?? 0)}" placeholder="${'xyz'[i]}" inputmode="decimal" style="flex:0 0 64px">`).join('')}</div>
        <div class="line"><span class="muted" style="flex:1">direction</span><input data-edit="dir" value="${esc(e.dir ?? 'Z')}" placeholder="X, -Z or 0, 0.7, 0.7" style="flex:0 0 200px"></div>
        <p class="muted">In the assembly's frame as built, on what it moves on.</p>` : ''}
      ${!usable && !['keep', 'num'].includes(e.axisSel) ? '<p class="muted">Or select a round hole, a boss or a flat face (Faces, on the right) and choose it here.</p>' : ''}
      <div class="line"><span class="muted" style="flex:1">range, ${unit}</span><input data-edit="lo" value="${esc(e.lo)}" placeholder="from" inputmode="decimal" style="flex:0 0 70px">
        <input data-edit="hi" value="${esc(e.hi)}" placeholder="to" inputmode="decimal" style="flex:0 0 70px"></div>
      <div class="line"><input data-edit="follows" value="${esc(e.follows)}" placeholder="follows: j2: 1, j3: -1 (or empty: moved by hand)"></div>
      <div class="line"><label><input type="checkbox" data-edit="flip" ${e.flip ? 'checked' : ''}> the other way positive</label><span style="flex:1"></span>
        <label><input type="checkbox" data-edit="locked" ${e.locked ? 'checked' : ''}> locked</label></div>` : ''}
    ${buttons}
    <p class="muted">0 is where the parts are as built. The axis drawn in the view is the one chosen; its dot is the positive way.</p>`);
}

const typed = (axis) => (axis && typeof axis === 'object'      // an axis as numbers, for the sheet's fields
  ? { ox: axis.origin?.[0] ?? 0, oy: axis.origin?.[1] ?? 0, oz: axis.origin?.[2] ?? 0, dir: Array.isArray(axis.dir) ? axis.dir.join(', ') : axis.dir ?? 'Z' }
  : { ox: 0, oy: 0, oz: 0, dir: 'Z' });
function editJoint(name, anchor) {
  const spec = S.data.joints?.[name];
  if (!spec) return;
  if (opened('joint') && S.edit?.name === name) { closePop(); return; }      // its ✎ again: put away
  closePop();
  S.edit = { isNew: false, name, original: spec, kind: spec.kind === 'rigid' && spec.parts ? 'group' : spec.kind, moves: spec.moves, on: spec.on, parts: spec.parts,
    // typed: from the axis as it is, where it was found (a tag's too), so "typed" starts from where it is now
    axisSel: 'keep', ...typed(spec.axis && typeof spec.axis === 'object' ? spec.axis : model()?.joints?.[name]?.origin
      ? { origin: model().joints[name].origin.map((x) => Math.round(x * 1e4) / 1e4), dir: model().joints[name].dir.map((x) => Math.round(x * 1e6) / 1e6) } : null),
    lo: spec.range?.[0] ?? '', hi: spec.range?.[1] ?? '', flip: !!spec.flip, locked: !!spec.locked,
    follows: spec.follows ? Object.entries(spec.follows).map(([k, f]) => `${k}: ${f}`).join(', ') : '' };
  openEditor(anchor);
}
function openEditor(anchor) {
  const mo = model();
  if (!mo || !S.edit) return;
  const el = pop(anchor?.isConnected ? anchor : $('#panel'), editorHtml(mo), { key: 'joint', sticky: true, wide: true, onclose: () => { S.edit = null; showAxes(); } });
  el.addEventListener('input', (e) => {
    const k = e.target.dataset.edit;
    if (k && S.edit) { S.edit[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; if (['ox', 'oy', 'oz', 'dir'].includes(k)) showAxes(); }
  });
  el.addEventListener('change', (e) => { if (e.target.dataset.edit && e.target.tagName === 'SELECT') refillEditor(); });
  el.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'jointcancel') closePop();
    if (a === 'jointsave') saveJoint();
    if (a === 'jointdelete') removeJoint();
  });
  showAxes();
}
/** The sheet drawn again: a choice in it, or a face picked in the view, changes what it offers. */
function refillEditor() {
  const mo = model();
  if (opened('joint') && S.edit && mo) { refill(editorHtml(mo)); showAxes(); }
}
function removeJoint() {
  const name = S.edit.name;
  ask(`Remove the joint "${name}" from the Note? Checks about it will fail.`, { yes: 'Remove', danger: true })
    .then((yes) => yes && act(async () => { building([S.note]); await api(`/p/${S.project}/n/${S.note}/joints/${name}`, 'DELETE'); closePop(); }));
}
/** A joint's range, typed: a small sheet under its words in the row. */
function editRange(name, anchor) {
  const spec = S.data.joints?.[name], row = model()?.joints?.[name];
  if (!spec || !row) return;
  const [lo, hi] = spec.range ?? ['', ''];
  const el = pop(anchor, `<div class="pop-head"><b>${esc(name)} · range</b><button class="x" data-act="close" title="close (Esc)">×</button></div>
    <div class="line"><input data-r="lo" value="${esc(lo)}" placeholder="from" inputmode="decimal"><span class="muted">…</span>
      <input data-r="hi" value="${esc(hi)}" placeholder="to" inputmode="decimal"><span class="muted unit">${esc(row.unit)}</span></div>
    <div class="line"><span style="flex:1"></span><button data-act="close">Cancel</button><button class="primary" data-act="save">Save</button></div>
    <p class="muted">Where it may go${row.kind === 'revolute' ? ', in degrees' : ', in mm'}; 0 is as built. Empty: no range.</p>`, { key: 'range' });
  const save = () => {
    const [a, b] = ['lo', 'hi'].map((k) => el.querySelector(`[data-r="${k}"]`).value.trim().replace(',', '.'));
    const body = { ...spec };
    if (a === '' && b === '') delete body.range;
    else {
      const range = [Number(a), Number(b)];
      if (a === '' || b === '' || !range.every(Number.isFinite) || range[0] > range[1]) { tell('A range is two numbers, the first not above the second.'); return; }
      body.range = range;
    }
    closePop();
    changeJoint(name, body);
  };
  el.addEventListener('click', (e) => { const a = e.target.closest('[data-act]')?.dataset.act; if (a === 'close') closePop(); if (a === 'save') save(); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
}
function newJoint(kind = 'revolute', anchor = null) {
  const mo = model();
  if (!mo) { notice('open an assembly that builds first'); return; }
  const bodies = Object.keys(mo.bodies), of = bodyOf(mo), face = theFace();
  const picked = [...S.sel.part].map((i) => of[S.parts[i]?.name]).filter(Boolean);
  const moves = picked[0] ?? (face ? of[S.parts[partOfFace(face.i)]?.name] : null) ?? bodies.find((b) => !mo.ground.includes(b)) ?? bodies[0];
  const unique = (stem) => { let k = 1; while (S.data.joints?.[`${stem}_${k}`] || mo.bodies[`${stem}_${k}`]) k++; return `${stem}_${k}`; };
  if (kind === 'group') {
    const parts = [...S.sel.part].map((i) => S.parts[i]?.name).filter(Boolean);
    if (parts.length < 2) { notice('select two or more objects first (Objects, on the right)'); return; }
    closePop();
    S.edit = { isNew: true, kind: 'group', name: unique('group'), parts };
  } else {
    closePop();
    S.edit = { isNew: true, kind, name: unique('joint'), moves, on: picked[1] ?? mo.ground[0] ?? bodies.find((b) => b !== moves),
      axisSel: face && (face.type === 'plane' || face.type === 'cylinder') ? 'face' : 'Z', ...typed(null), lo: '', hi: '', follows: '', flip: false, locked: false };
  }
  openEditor(anchor);
}
function saveJoint() {
  const e = S.edit, name = String(e.name ?? '').trim(), number = (x) => (String(x ?? '').trim() === '' ? null : Number(String(x).replace(',', '.')));
  if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name)) { tell('A joint is named with letters, digits and underscores, beginning with a letter.'); return; }
  let body;
  if (e.kind === 'group') body = { kind: 'rigid', parts: e.parts };
  else {
    body = { kind: e.kind, moves: e.moves, on: e.on };
    if (e.kind !== 'rigid') {
      if (e.axisSel === 'keep') body.axis = e.original.axis;
      else if (e.axisSel === 'face') {
        const f = theFace();
        if (!f) { tell('Select the face to turn about or slide along, in the view.'); return; }
        const { tris, ...rest } = f;
        body.face = rest;
      } else if (e.axisSel === 'num') {
        const origin = [e.ox, e.oy, e.oz].map(number), dir = parseDir(e.dir);
        if (!origin.every((x) => x != null && Number.isFinite(x))) { tell('The axis goes through a point: three numbers, x, y and z.'); return; }
        if (!dir) { tell('A direction is X, Y, Z, -X, -Y, -Z or three numbers, as 0, 0.7, 0.7.'); return; }
        body.axis = { origin, dir };
      } else if (e.axisSel.startsWith('tag:')) body.axis = e.axisSel.slice(4);
      else body.axis = { origin: [0, 0, 0], dir: e.axisSel };
      const lo = number(e.lo), hi = number(e.hi);
      if ([lo, hi].some((x) => x != null && !Number.isFinite(x))) { tell('A range is two numbers.'); return; }
      if (lo != null || hi != null) body.range = [lo ?? (e.kind === 'revolute' ? -180 : -100), hi ?? (e.kind === 'revolute' ? 180 : 100)];
      if (String(e.follows ?? '').trim()) {
        body.follows = {};
        for (const bit of String(e.follows).split(/[,;]/)) {
          const [k, f = '1'] = bit.split(/[:=×*]/).map((x) => x.trim());
          if (!k) continue;
          if (!Number.isFinite(Number(f))) { tell(`follows: "${bit.trim()}" is a joint and a factor, as j2: 1`); return; }
          body.follows[k] = Number(f);
        }
      }
      if (e.flip) body.flip = true;
      if (e.locked) body.locked = true;
    }
  }
  changeJoint(name, body, { sheet: true });
}
/** A joint changed in the canvas (its range, its lock, the sheet of all of it). What the page can show by itself
(the range: how far the slider goes; the lock) it shows at once; the server takes the joint in a moment, and then
works out again where it hits (a sweep: seconds of a big assembly, a minute on a slow server), a bar showing how far.
Refused: put back as it is kept, and said. From the sheet nothing is shown before it is taken: refused, the sheet
stays as it was typed. */
async function changeJoint(name, body, { sheet = false } = {}) {
  const project = S.project, note = S.note, mo = model(), row = mo?.joints?.[name];
  const show = () => {
    S.data.joints = { ...S.data.joints, [name]: body };
    if (row) {
      const ranged = JSON.stringify(row.range ?? null) !== JSON.stringify(body.range ?? null);
      mo.joints[name] = { ...row, range: body.range ?? null, locked: !!body.locked };
      if (ranged && mo.sweeps?.[name]) mo.sweeps[name] = { skipped: 'looking where it hits in this range…' };
    }
    renderPanel(true);
  };
  if (!sheet) show();
  try {
    await api(`/p/${project}/n/${note}/joints/${name}?answer=saved`, 'PUT', body);
  } catch (e) {
    tell(e.message);
    if (!sheet) await open(project, note);      // back to what is kept
    return;
  }
  if (sheet) { closePop(); show(); }
  await checking(project, note, name);
}
/** The Note loaded again after a change of its joints, a bar meanwhile of how far the server has got with them. */
async function checking(project, note, name) {
  let on = true;
  (async () => {
    while (on) {
      try {
        const c = await api(`/p/${project}/n/${note}/checking`);
        if (on && c.done != null) progress(`looking where ${name} hits…`, c.done);
      } catch { /* asked again */ }
      await new Promise((r) => setTimeout(r, 400));
    }
  })();
  try { await open(project, note); } finally { on = false; busy(); }
}
/** The bar under the view's corner at a known fraction (busy's own clock guesses one from the time last time). */
function progress(text, f) {
  clearInterval(B.timer);
  Object.assign(B, { text, clocked: false, timer: 0, eta: null });
  $('#busy').hidden = false;
  $('#busyText').textContent = `${text} ${Math.round(100 * f)} %`;
  const track = $('#busyTrack');
  track.hidden = false; track.classList.remove('unknown', 'over');
  $('#busyBar').style.width = `${(100 * f).toFixed(1)}%`;
}
/** A direction as the sheet takes it: X, -Z … or three numbers. Null where it is neither. */
function parseDir(text) {
  const t = String(text ?? '').trim().toUpperCase();
  if (/^-?[XYZ]$/.test(t)) return t;
  const v = t.split(/[\s,;]+/).filter(Boolean).map(Number);
  return v.length === 3 && v.every(Number.isFinite) && v.some((x) => x !== 0) ? v : null;
}

// ---- compare: the diff as the thing you trust --------------------------------------------------------------
let blink = null;
async function compare(a, b = 'draft') {
  busy(`comparing v${a} with ${b === 'draft' ? 'the draft' : 'v' + b}…`);
  try {
    const q = `a=${a}&b=${b}`;
    const summary = await api(`/p/${S.project}/n/${S.note}/diff?${q}`);
    await Promise.all([loadInto(groups.a, `${root}/p/${S.project}/n/${S.note}/diff.glb?${q}&side=a&r=${summary.stamp.slice(0, 12)}`),
      loadInto(groups.b, `${root}/p/${S.project}/n/${S.note}/diff.glb?${q}&side=b&r=${summary.stamp.slice(0, 12)}`)]);
    S.compare = { a, b, summary, mode: 'added', mix: 0.5 };
    S.sel = nothing(); S.inspect = null;
    showSelection();
    assemblyBar();
    $('#compare').hidden = false;
    $('#compareLabel').textContent = `v${a} → ${b === 'draft' ? 'draft' : 'v' + b}`;
    frame(groups.b, true);
    compareMode('added');
  } catch (e) { tell(e.message); }
  busy();
  renderPanel(true);
}
function compareMode(mode) {
  clearInterval(blink);
  S.compare.mode = mode;
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  $('#mix').hidden = !(mode === 'fade' || mode === 'wipe');
  groups.part.visible = false;
  groups.a.visible = mode !== 'added'; groups.b.visible = mode !== 'removed';
  if (mode === 'blink') { let on = false; blink = setInterval(() => { on = !on; groups.a.visible = on; groups.b.visible = !on; }, 450); }
  setSection(); styleAll();
}
function compareOff() {
  clearInterval(blink);
  S.compare = null; $('#compare').hidden = true;
  groups.a.clear(); groups.b.clear(); groups.part.visible = true;
  frame(groups.part, true); spread(); assemblyBar(); styleAll(); renderPanel(true);
}
document.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => compareMode(b.dataset.mode); });
$('#mix').oninput = (e) => { S.compare.mix = Number(e.target.value); setSection(); styleAll(); };
$('#compareOff').onclick = compareOff;

// ---- folding: every panel on the side can be shut, and stays as it was left -----------------------------------
const FOLDED_AT_FIRST = { source: true, partmore: true };
let folds = {};
try { folds = JSON.parse(localStorage.getItem('monet.folds') || '{}'); } catch { /* no storage: nothing is remembered */ }
const folded = (key) => folds[key] ?? !!FOLDED_AT_FIRST[key];
function fold(key) {
  folds[key] = !folded(key);
  try { localStorage.setItem('monet.folds', JSON.stringify(folds)); } catch { /* as above */ }
  // (a card Find opened or shut goes back to being folded or not by hand)
  document.querySelectorAll(`[data-card="${key}"]`).forEach((c) => { c.classList.toggle('folded', folds[key]); c.classList.remove('found', 'missed'); });
}
// a card of the panel: a head that folds it (with something to its right) and a body
const card = (key, head, body, right = '') => `<div class="card ${folded(key) ? 'folded' : ''}" data-card="${key}">
  <div class="fold" data-fold="${key}"><span class="chev"></span><span class="head">${head}</span><span class="r">${right}</span></div><div class="body">${body}</div></div>`;
document.querySelectorAll('aside [data-card]').forEach((c) => c.classList.toggle('folded', folded(c.dataset.card)));
$('aside').addEventListener('click', (e) => { const f = e.target.closest('[data-fold]'); if (f) fold(f.dataset.fold); });

// ---- loading -----------------------------------------------------------------------------------------------
// What the view is waiting for. A plain busy(text) is a word in passing. A build is clocked: it shows how long it
// has run and, when the Note was built before, how far along that is by how long it took last time. Said again
// while it runs (a tag is written, then the Note is opened) it is still the one wait, and the clock runs on.
const B = { text: '', clocked: false, mine: true, start: 0, eta: null, timer: 0 };
const secs = (s) => (s < 9.95 ? `${s.toFixed(1)} s` : s < 90 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
const waiting = () => !!B.text && B.mine;
function busy(text, clock) {
  if (!text) { clearInterval(B.timer); Object.assign(B, { text: '', clocked: false, mine: true, timer: 0, eta: null }); $('#busy').hidden = true; return; }
  const mine = clock?.mine ?? true;
  if (clock && B.clocked) { B.mine = B.mine || mine; return; }
  clearInterval(B.timer);
  Object.assign(B, { text, clocked: !!clock, mine, start: performance.now() - (clock?.since ?? 0) * 1000, eta: clock?.eta > 0 ? clock.eta : null, timer: clock ? setInterval(tick, 100) : 0 });
  tick();
}
function tick() {
  const t = (performance.now() - B.start) / 1000, track = $('#busyTrack');
  track.hidden = !B.clocked;
  if (!B.clocked) { $('#busy').hidden = false; $('#busyText').textContent = B.text; return; }
  $('#busy').hidden = t < 0.3;      // what is back at once (a build that was kept) never shows at all
  const left = B.eta ? B.eta - t : null;
  $('#busyText').textContent = `${B.text} ${secs(t)}` + (left == null ? '' : left > 0.25 ? ` · about ${secs(left)} left` : ` · longer than the ${secs(B.eta)} of last time`);
  track.classList.toggle('unknown', left == null);
  track.classList.toggle('over', left != null && left <= 0);
  $('#busyBar').style.width = left == null ? '' : `${Math.min(100, 100 * t / B.eta).toFixed(1)}%`;
}
/** A change the server works into the last build (a tag, a joint, the ground). Nothing is built on the server: the
agent builds on its own computer and uploads, and this page reloads when that lands (the /rev poll). */
function building(_names, text) { busy(text ?? 'updating…'); }
const stale = () => (S.proj?.notes ?? []).filter((n) => n.kind !== 'module' && n.state !== 'built').map((n) => n.name);
const notBuilt = (r) => r && (r.state === 'stale' || r.state === 'unbuilt');
/** How long the build on show took: it stays, so the next wait can be judged by it. */
function showLast() {
  const r = S.data?.note === S.note ? S.data.report : null, el = $('#last');
  const before = (S.proj?.notes ?? []).find((n) => n.name === S.note)?.seconds;      // not on show yet, but built before
  el.hidden = !(S.note && (r?.seconds != null || before));
  if (el.hidden) return;
  if (notBuilt(r)) { el.classList.add('failed'); el.innerHTML = `${esc(S.note)} · <b>waiting for your agent</b> to build it`; el.title = r.waiting || ''; return; }
  if (!r || r.seconds == null) { el.classList.remove('failed'); el.innerHTML = `${esc(S.note)} · last built in <b>${secs(before)}</b>`; el.title = ''; return; }
  const k = r.took, at = k?.at ? new Date(k.at) : null, who = r.by === 'agent' ? ' by your agent' : '';
  el.classList.toggle('failed', !r.built);
  el.innerHTML = r.built ? `${esc(S.note)} · built${who} in <b>${secs(r.seconds)}</b>${at ? ` · ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`
    : `${esc(S.note)} · <b>did not build</b> (${secs(r.seconds)})`;
  el.title = !k ? '' : [`the last build of ${S.note}, on ${r.by === 'agent' ? "your agent's computer" : 'the computer that made it'}: ${secs(k.seconds)}`,
    k.build != null ? `the Note's own build(): ${secs(k.build)}` : '',
    at ? `uploaded ${at.toLocaleString()}` : ''].filter(Boolean).join('\n');
}
const state = (n) => (n.kind === 'module' ? '' : n.state === 'error' ? 'red' : n.state === 'unbuilt' ? '' : n.state === 'stale' ? 'wait' : n.changed ? 'yellow' : 'green');
const order = { assembly: 0, note: 1, module: 2 };

function renderSketchSide() {
  const hex = (c) => `#${c.toString(16).padStart(6, '0')}`, sk = sketch.state;
  const built = S.data?.is_note && S.data.report?.built;
  $('#planesList').innerHTML = !built ? '<div class="item muted">open a part that builds</div>' : planes().map((q) => `<div class="item plane ${sk.active && sk.planeName === q.name ? 'sel' : ''}" data-plane="${esc(q.name)}" title="draw on this plane">
      <span class="dot" style="background:${hex(q.colour)}"></span><span class="grow">${esc(q.label)}</span>
      ${q.ready ? `<button class="x" data-act="planecopy" data-name="${esc(q.name)}" title="a new plane like this one, a distance off it">+</button>`
        : `<input class="off" data-offset="${esc(q.name)}" value="${fmt(q.offset ?? 0)}" inputmode="decimal" title="how far off ${q.base ? esc(q.base) : 'its face'} this plane lies, mm: change it and what is drawn on it moves with it" ${sk.active ? 'disabled' : ''}>
           <button class="x" data-act="untag" data-name="${esc(q.name)}" title="remove this plane">×</button>`}</div>`).join('');
  const sketches = Object.entries(S.data?.tags ?? {}).filter(([, t]) => t.kind === 'sketch');
  $('#sketchList').innerHTML = sketches.map(([name, t]) => `<div class="item ${sk.active && sk.editing === name ? 'sel' : ''}" data-sketch="${esc(name)}" title="${esc(t.role ?? '')}\nclick: open it to draw on">
      <span class="dot"></span><span class="grow">${esc(name)} <small>${(t.curves ?? []).length} · ${esc(t.plane_name ?? 'on a face')}</small></span>
      <button class="x" data-act="untag" data-name="${esc(name)}" title="remove this sketch">×</button></div>`).join('') || '<div class="item muted">none yet</div>';
}

// which branches of the Notes' tree are open, per project (the main's own is, to begin with)
let twigs = new Set(), twigsOf = null, twigNote = null;
function keepTwigs() { try { localStorage.setItem(`monet.tree.${S.project}`, JSON.stringify([...twigs])); } catch { /* not remembered */ } }
function loadTwigs() {
  if (twigsOf === S.project) return;
  twigsOf = S.project;
  let got = null;
  try { got = JSON.parse(localStorage.getItem(`monet.tree.${S.project}`) || 'null'); } catch { /* no storage */ }
  twigs = new Set(got ?? (S.proj?.main?.note ? [S.proj.main.note] : []));
}

function renderSide() {
  loadTwigs();
  renderSketchSide();
  const q = query(S.find);
  if (q.on) keptChecks();
  // the project as a tree, the same in every room: its main assembly open, the other top designs below, the modules apart;
  // while something is to be found, only the Notes that match (by name or by a check) and the branches to them, open
  const whole = noteTree(S.proj?.notes, S.proj?.main), tree = prune(whole, q, kept.checks);
  if (twigNote !== `${S.project}/${S.note}`) { twigNote = `${S.project}/${S.note}`; for (const p of pathsTo(whole, S.note)) twigs.add(p); }      // a Note opened: its branch opens
  const row = (t, depth) => {
    const n = t.row, kids = t.children.length, open = q.on || twigs.has(t.path);
    const tip = n.state === 'stale' || n.state === 'unbuilt' ? 'waiting for your agent to build it' : n.state === 'error' ? 'does not build'
      : n.kind === 'assembly' ? 'an assembly: Notes put together' : n.changed ? 'changed since the last save' : 'saved';
    const apart = depth === 0 && t !== tree.main && tree.main;      // another design: it can be a project of its own
    return `<div class="item twig ${n.name === S.note ? 'sel' : ''} ${q.on && !t.hit ? 'way' : ''}" data-note="${esc(n.name)}" style="padding-left:${8 + depth * 14}px" title="${q.on && !t.hit ? 'on the way to what is found' : tip}">
      <span class="twist" ${kids && !q.on ? `data-twig="${esc(t.path)}"` : ''}>${kids ? (open ? '▾' : '▸') : ''}</span><span class="dot ${state(n)}"></span><span class="grow">${esc(n.name)}${n.kind === 'assembly' ? ' <small>assembly</small>' : ''}${depth === 0 && t === tree.main ? ` <small class="main">${tree.named ? 'main' : 'main?'}</small>` : ''}${t.hits ? ` <small class="hits" title="checks of this Note that match">${t.hits} check${t.hits === 1 ? '' : 's'}</small>` : ''}</span>${apart && !q.on ? `<button class="x" data-letgo="${esc(n.name)}" title="let go of ${esc(n.name)}: out of the way, not built, not in the versions saved after this (the ones before keep it)">⤓</button><button class="x" data-apart="${esc(n.name)}" title="make a project of ${esc(n.name)}: it, what it uses, their checks and builds (this project stays as it is)">⇱</button>` : ''}</div>`
      + (open ? t.children.map((c) => row(c, depth + 1)).join('') : '');
  };
  const parts = [];
  if (tree.main) {
    parts.push(row(tree.main, 0));
    if (!tree.named && !q.on) parts.push(`<div class="item muted guess"><span>no Note named <b>${esc(S.project.replace(/-/g, '_'))}</b>, as the project is: this is the biggest design. Make each design a project of its own (⇱)</span></div>`);
  }
  if (tree.others.length) parts.push(`<div class="twig-head">${tree.main ? 'Other designs' : 'Notes'}${tree.main && !q.on ? `<button class="x" data-letgo="${esc(tree.others.map((t) => t.name).join(' '))}" title="let go of every other design: only ${esc(tree.main.name)} and what it uses stay">let go of all</button>` : ''}</div>`, ...tree.others.map((t) => row(t, 0)));
  if (tree.shared.length) parts.push('<div class="twig-head">Shared</div>', `<div class="item muted shared" title="helper modules: imported by Notes, never built on their own">${tree.shared.map(esc).join(' · ')}</div>`);
  // the designs let go of: folded away, each with what brings it back
  if (tree.gone.length) {
    const open = q.on || twigs.has('@gone');
    parts.push(`<div class="twig-head gone" ${q.on ? '' : 'data-twig="@gone"'} title="designs you went through and let go of: not built, not saved; the versions from before keep them">${open ? '▾' : '▸'} Let go <small>${tree.gone.length}</small></div>`);
    if (open) parts.push(...tree.gone.map((name) => `<div class="item twig gone ${name === S.note ? 'sel' : ''}" data-note="${esc(name)}" title="let go of: not built, not in the versions saved after it">
      <span class="twist"></span><span class="dot"></span><span class="grow">${esc(name)}</span><button class="x" data-bringback="${esc(name)}" title="bring ${esc(name)} back, with what it uses: built and saved again">↺</button></div>`));
  }
  $('#notes').innerHTML = parts.join('') || `<div class="item muted">${!S.proj ? 'no project open' : q.on ? (kept.key ? `no Note and no check matches “${esc(q.text)}”` : 'looking through the checks…') : 'no parts yet: ask your agent for one'}</div>`;
  $('#versions').innerHTML = [...(S.proj?.versions ?? [])].reverse().map((v) => {
    const mine = v.notes[S.note]?.v === v.n;
    return `<div class="item" data-version="${v.n}" title="${esc(v.message)}\n${new Date(v.at).toLocaleString()}${v.commit ? '\ngit ' + esc(v.commit) : ''}\nclick: compare with the draft">
      <span class="dot ${mine ? 'green' : ''}"></span>v${v.n} <small>${esc(v.message || '')}</small></div>`;
  }).join('') || '<div class="item muted">nothing saved yet</div>';
  // versions, planes and sketches by their words
  for (const el of document.querySelectorAll('#versions [data-version], #planesList [data-plane], #sketchList [data-sketch]')) el.hidden = q.on && !q.test(`${el.textContent} ${el.title}`);
  const n = q.on ? foundNotes(tree) : 0;
  $('#findCount').textContent = q.on ? `${n} Note${n === 1 ? '' : 's'}` : '';
}

// ---- Find (find.js): one box, every list ---------------------------------------------------------------------
// Every Note's checks as kept, for finding a Note by one of its checks and for changing one: fetched once a revision,
// and only while something is being found or changed.
const kept = { key: '', asking: '', checks: {} };
function keptChecks() {
  const key = `${S.project}/${S.rev}`;
  if (!S.project || kept.key === key || kept.asking === key) return;
  kept.asking = key;
  api(`/p/${S.project}/checks`).then((r) => {
    if (kept.asking !== key) return;
    Object.assign(kept, { key, asking: '', checks: r.checks ?? {} });
    renderSide();
    if (S.editCheck) renderPanel();
  }, () => { kept.asking = ''; });
}
/** The words to find, from the box or from the agent (goto with find): every list follows at once. */
function setFind(text) {
  S.find = String(text ?? '').slice(0, 200);
  if ($('#find').value !== S.find) $('#find').value = S.find;
  renderSide();
  sift($('#panel'), query(S.find));
}
let findSoon = 0;
$('#find').addEventListener('input', (e) => { clearTimeout(findSoon); findSoon = setTimeout(() => setFind(e.target.value), 120); });
$('#find').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.target.value = ''; setFind(''); e.target.blur(); }
  if (e.key === 'Enter') {      // the first Note found opens
    const first = document.querySelector('#notes .item.twig:not(.way)');
    if (first) open(S.project, first.dataset.note);
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName ?? '') || document.activeElement?.closest?.('.term')) return;
  e.preventDefault();
  $('#find').focus();
  $('#find').select();
});
$('#notes').onclick = async (e) => {
  const go = e.target.closest('[data-letgo]'), back = e.target.closest('[data-bringback]');
  if (go) {
    const names = go.dataset.letgo.split(' '), all = letGoWith(S.proj?.notes, names, S.proj?.main?.note), more = all.filter((n) => !names.includes(n));
    const what = names.length === 1 ? names[0] : `${names.length} designs`;
    if (!(await ask(`Let go of ${what}${more.length ? `, with what only ${names.length === 1 ? 'it uses' : 'they use'} (${more.join(', ')})` : ''}? ${all.length === 1 ? 'It is' : 'They are'} put out of the way: not built, and not in the versions saved after this. The versions before keep ${all.length === 1 ? 'it' : 'them'}, the files stay in the folder, and ↺ under Let go brings ${all.length === 1 ? 'it' : 'one'} back.`, { yes: 'Let go' }))) return;
    act(() => api(`/p/${S.project}/let-go`, 'PUT', { notes: all, let_go: true }));
    return;
  }
  if (back) { act(() => api(`/p/${S.project}/let-go`, 'PUT', { notes: [back.dataset.bringback], let_go: false })); return; }
  const ap = e.target.closest('[data-apart]');
  if (ap) {
    const note = ap.dataset.apart;
    if (!(await ask(`Make a project of ${note}? It takes ${note} as its main, with every Note and module it uses, their checks and builds. ${S.project} stays as it is.`, { yes: 'Make the project' }))) return;
    try { const r = await api(`/p/${S.project}/project-of`, 'POST', { note }); location.hash = `${r.project}/${note}`; }
    catch (err) { tell(err.message); }
    return;
  }
  const tw = e.target.closest('[data-twig]');
  if (tw) { const p = tw.dataset.twig; if (twigs.has(p)) twigs.delete(p); else twigs.add(p); keepTwigs(); renderSide(); return; }
  const el = e.target.closest('[data-note]');
  if (el) open(S.project, el.dataset.note);
};
const tagsUrl = () => `/p/${S.project}/n/${S.note}`;
async function redo(fn) { try { building([S.note]); await fn(); await open(S.project, S.note); } catch (e) { tell(e.message); busy(); } }
$('aside').addEventListener('click', (e) => {
  if (e.target.closest('input')) return;
  const b = e.target.closest('[data-act]');
  if (b?.dataset.act === 'untag') { ask(`Remove "${b.dataset.name}" from the Note?`, { yes: 'Remove', danger: true }).then((yes) => yes && redo(() => api(`${tagsUrl()}/tags/${b.dataset.name}`, 'DELETE'))); return; }
  if (b?.dataset.act === 'planecopy') {      // a plane like Front, Top or Left, off it: 10 mm to begin with, the number is there to change
    const base = planes().find((q) => q.name === b.dataset.name), n = base.plane.normal;
    let k = 1; while (S.data.tags[`${base.name}_${k}`]) k++;
    const plane = { ...base.plane, origin: base.plane.origin.map((v, i) => v + n[i] * 10) };
    redo(() => api(`${tagsUrl()}/tags`, 'POST', { name: `${base.name}_${k}`, plane: { plane, offset: 10, base: base.name } }));
    return;
  }
  const busyDrawing = sketch.state.active && (sketch.state.curves.length || sketch.state.draft);
  const pl = e.target.closest('[data-plane]'), sk = e.target.closest('[data-sketch]');
  if ((pl || sk) && busyDrawing) return notice('save or cancel this sketch first');
  if (pl) { const q = planes().find((x) => x.name === pl.dataset.plane); if (q) { sketch.end(); startSketch({ plane: q.plane, planeName: q.name, on: q.on }); } }
  else if (sk) { sketch.end(); startSketch({ tag: S.data.tags[sk.dataset.sketch], name: sk.dataset.sketch }); }
});
$('aside').addEventListener('change', (e) => {      // a plane's distance off its face, changed afterwards
  const name = e.target.dataset.offset;
  if (!name) return;
  const offset = Number(e.target.value.replace(',', '.'));
  if (!Number.isFinite(offset)) { tell('the offset is a number of millimetres'); return; }
  redo(() => api(`${tagsUrl()}/planes/${name}`, 'PUT', { offset }));
});
$('aside').addEventListener('mouseover', (e) => { const pl = e.target.closest('[data-plane]')?.dataset.plane ?? null; if (pl !== S.hotPlane) { S.hotPlane = pl; showPlanes(pl); } });
$('#versions').onclick = (e) => { const el = e.target.closest('[data-version]'); if (el && S.data?.is_note) compare(el.dataset.version); };

// One open() rules at a time: a later one (a click on another Note or room) takes over, and the one before it stops
// where it is, so two loads never paint over each other; the page's own look every two seconds waits while one runs.
let opening = 0, opens = 0, held = '';      // held: the project/Note whose build the frame holds
// …and which build of it: a joint, tag or lock changed in the canvas leaves the build as it was, so its model (megabytes
// of an assembly) is not fetched again: only what the server worked out from it is new
const buildOf = (data) => JSON.stringify([data?.report?.state, data?.report?.took, data?.report?.measure]);
let heldBuild = '';
async function open(project, note) {
  const turn = ++opening, late = () => turn !== opening;
  opens++;
  try { return await openNow(project, note, late); } finally {
    opens--;
    // however it ended (an answer that never came, too): nothing is left saying "loading" with nobody loading
    if (!late()) { arriving(); if (B.text === 'loading…') busy(); }
  }
}
/** While another Note is fetched the frame says so: the one before it fades, with what is coming written over it. */
function arriving(name) {
  view.classList.toggle('fetching', !!name);
  $('#arriving').hidden = !name;
  if (name) $('#arriving b').textContent = name;
}
async function openNow(project, note, late) {
  if (S.compare) compareOff();
  const changedNote = project !== S.project || note !== S.note;
  arriving(note && held !== `${project}/${note}` ? note : null);      // said at once: the first answer may be seconds away
  S.project = project;
  const proj = await api(`/p/${project}`);
  if (late()) return;
  S.proj = proj;
  S.rev = S.proj.rev;
  const names = S.proj.notes.map((n) => n.name);
  // a project opens on its main (the Note named as the project, or the biggest design), where there is one
  S.note = names.includes(note) ? note : (S.proj.main?.note ?? S.proj.notes.find((n) => n.kind === 'assembly' && !n.let_go)?.name ?? S.proj.notes.find((n) => n.kind === 'note' && !n.let_go)?.name ?? names[0] ?? null);
  if (!sharing) history.replaceState(null, '', `#${project}${S.note ? '/' + S.note : ''}`);
  $('#projectName').textContent = project;
  if (changedNote) {
    S.sel = nothing(); S.inspect = null; S.tagSel = null; S.saveResult = null; S.hotPart = null; S.hidden = new Set(); explode = 0; sketch.end();
    S.editCheck = null; S.checkDraft = {};
    stopPlaying(); closePop(); Object.assign(S, { pose: {}, freePose: {}, clash: [], edit: null, hotJoint: null });
    $('#filmPlayer')?.remove();      // a video of the Note that was
  }
  // the room follows the Note: an assembly is worked on in Assembly (or Motion), a part in Part (or in Sketch, while one is drawn)
  const kind = kindOf(S.note);
  if (changedNote || S.room !== 'sketch') {
    const room = kind === 'assembly' ? (S.room === 'motion' ? 'motion' : 'assembly') : 'part';
    if (room !== S.room || changedNote) S.mode = room !== 'part' ? 'part' : (S.mode === 'part' ? 'face' : S.mode);
    S.room = room;
  }
  if (kind === 'assembly') S.lastAssembly = S.note; else if (kind === 'note') S.lastPart = S.note;
  document.querySelectorAll('[data-sel]').forEach((b) => b.classList.toggle('on', b.dataset.sel === S.mode));
  roomBar();
  renderSide();
  if (!S.note) { arriving(); held = ''; heldBuild = ''; S.data = null; S.parts = []; assemble({}); assemblyBar(); showSelection(); renderPanel(true); showLast(); return; }
  busy('loading…', {});
  // (not changedNote: an open() that took over from one that had already named the Note still brings another build in)
  const other = held !== `${project}/${S.note}`;
  if (other) arriving(S.note);
  showLast();
  try {
    const data = await api(`/p/${project}/n/${S.note}`);
    if (late()) return;
    S.data = data;
    const { rev } = await api(`/p/${project}/rev`);   // working out a tag moved the revision
    if (late()) return;
    S.rev = rev;
    // stale: the agent has not built it since its source changed; its last build is shown meanwhile
    const last = S.data.report?.state === 'stale';
    if ((S.data.report?.built || last) && !other && heldBuild === buildOf(S.data)) {
      // the same build: faces, parts, the model and the pixels as they are; the joints and tags in S.data are new
    } else if (S.data.report?.built || last) {
      const stamp = `r=${S.rev}${last ? '&last=1' : ''}`;
      const [loaded, described] = await Promise.all([loadInto(new THREE.Group(), `${root}/p/${project}/n/${S.note}/model.glb?${stamp}`, true),
        fetch(`${root}/p/${project}/n/${S.note}/faces.json?${stamp}`).then((r) => r.json())]);
      if (late()) return;
      // numbers of faces, lines and points only mean something within one build: a rebuilt part starts unselected
      const same = !other && described.faces.length === S.faces.length && (described.edges ?? []).length === S.edges.length && (described.points ?? []).length === S.points.length;
      if (!same) { S.sel = nothing(); S.inspect = null; }
      for (const id of [...S.sel.curve]) if (!curveOf(id)) S.sel.curve.delete(id);
      S.faces = described.faces; S.parts = described.parts ?? []; S.edges = described.edges ?? []; S.points = described.points ?? [];
      lamps.described(described);      // a pixels light's pixels and LEDs, as the build found them
      assemble(loaded);
      held = `${project}/${S.note}`; heldBuild = buildOf(S.data);
      frame(groups.part, !other);
      spread();
    } else { held = ''; heldBuild = ''; S.faces = []; S.parts = []; S.edges = []; S.points = []; S.sel = nothing(); assemble({}); showSelection(); }
    assemblyBar();
    const after = await api(`/p/${project}`);
    if (late()) return;
    S.proj = after;
    if (S.room !== 'sketch') S.room = kindOf(S.note) === 'assembly' ? (S.room === 'motion' ? 'motion' : 'assembly') : 'part';      // now that it is built, it is known for what it is
    keepPose();
    lamps.set(S.data.report?.built || last ? S.data.report?.lights ?? [] : []);
    if (lamps.on) lamps.rebuilt();
    roomBar(); renderSide();
  } catch (e) {
    if (late()) return;
    S.data = { error: e.message }; lamps.set([]);
    // the Note asked for did not come: the one before it does not stay in the frame under this one's name
    if (other) { held = ''; heldBuild = ''; S.faces = []; S.parts = []; S.edges = []; S.points = []; S.sel = nothing(); assemble({}); showSelection(); }
  }
  busy(); arriving();
  styleAll(); paint(); showTag(); renderPanel(true); showLast(); assemblyBar(); showSnaps(); showGhosts(); syncLights(); showTimeline();
  if (S.over === 'docs') docs.poll();      // the Docs room over it: the list, and the open file if it changed and nothing is unsaved
  if (S.over === 'materials') mats.poll();      // the Materials room: the same
  if (S.over === 'schematic') sch.poll();      // the circuit, if the agent changed it
  if (S.over === 'pcb') pcb.poll();      // the board, and its parts once they are built
  if (other && moving()) timeline.settle();      // back in Motion: posed and lit as the timeline stands, not as built
}

/** No project is open: the one that was is gone, or there is none yet. */
function shut() {
  if (S.compare) compareOff();
  sketch.end();
  Object.assign(S, { project: null, proj: null, note: null, data: null, rev: null, faces: [], parts: [], edges: [], points: [], sel: nothing(), inspect: null,
    tagSel: null, saveResult: null, hotPart: null, hidden: new Set(), room: 'part' });
  history.replaceState(null, '', location.pathname);
  $('#projectName').textContent = 'no project';
  busy(); assemble({}); assemblyBar(); showSelection(); roomBar(); renderSide(); renderPanel(true); showLast();
}

// ---- the panel -----------------------------------------------------------------------------------------------
const AX = ['X', 'Y', 'Z'];
function words(f) {
  if (f.type === 'plane') {
    const i = f.normal.findIndex((v) => Math.abs(v) > 0.9999);
    return i < 0 ? `flat face, slanted (normal ${f.normal.map(r2).join(', ')}), ${r2(f.area)} mm²`
      : `flat face, facing ${f.normal[i] > 0 ? '+' : '−'}${AX[i]}, at ${AX[i].toLowerCase()} = ${r2(f.center[i])}, ${r2(f.area)} mm²`;
  }
  if (f.type === 'cylinder') return `${f.concave ? 'round hole' : 'round boss'}, ⌀ ${r2(2 * f.radius)} mm, axis ${f.axis.map(r2).join(', ')}`;
  return `curved face, ${r2(f.area)} mm², around ${f.center.map(r2).join(', ')}`;
}
function edgeWords(e) {
  if (e.type === 'line') return `straight line, ${r2(e.len)} mm, from ${e.a.map(r2).join(', ')} to ${e.b.map(r2).join(', ')}`;
  if (e.type === 'circle') return `${Math.abs(e.len - 2 * Math.PI * e.r) < 0.01 ? 'circle' : 'arc'}, ⌀ ${r2(2 * e.r)} mm, ${r2(e.len)} mm long, centre ${e.c.map(r2).join(', ')}`;
  return `curve, ${r2(e.len)} mm long`;
}
const row = (k, v) => `<div class="row"><span class="k">${esc(k)}</span><span class="v">${v}</span></div>`;
const fmt = (v) => (typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : Array.isArray(v) ? v.map(fmt).join(', ') : esc(v));

function selectionCard() {
  const n = count();
  const lines = [];
  const named = (p) => (partName(p) ? `<b>${esc(partName(p))}</b>: ` : '');
  for (const i of S.sel.part) if (S.parts[i]) lines.push(`object <b>${esc(S.parts[i].name)}</b>, ${[0, 1, 2].map((k) => r2(S.parts[i].bbox[k + 3] - S.parts[i].bbox[k])).join(' × ')} mm`);
  for (const i of S.sel.face) if (S.faces[i]) lines.push(named(partOfFace(i)) + esc(words(S.faces[i])));
  for (const i of S.sel.edge) if (S.edges[i]) lines.push(named(S.edges[i].p) + esc(edgeWords(S.edges[i])));
  for (const i of S.sel.vertex) if (S.points[i]) lines.push(`${named(S.points[i].p)}point at ${S.points[i].at.map(r2).join(', ')}`);
  for (const id of S.sel.curve) { const c = curveOf(id); if (c) lines.push(`sketch <b>${esc(c.sketch)}</b>: ${esc(curveWords(c.curve))}`); }
  const kinds = Object.keys(NAMES).filter((k) => S.sel[k].size).map((k) => `${S.sel[k].size} ${NAMES[k][S.sel[k].size > 1 ? 1 : 0]}`).join(', ');
  const what = S.measuring ? 'point, line or face' : NAMES[S.mode][0];
  const body = n ? `${lines.slice(0, 8).map((l) => `<div class="check">${l}</div>`).join('')}
      ${lines.length > 8 ? `<p class="muted">and ${lines.length - 8} more</p>` : ''}
      <div class="measured">${(S.inspect?.rows ?? []).map(([k, v, big]) => (k ? row(k, big ? `<b class="big">${esc(v)}</b>` : esc(v)) : `<p class="muted">${esc(v)}</p>`)).join('')}</div>
      <div class="line"><input id="tagName" placeholder="name ${n > 1 ? 'them' : 'it'}: base, rod_bore, width…" maxlength="40"><button class="primary" data-act="tag">Tag ${n > 1 ? 'them' : 'it'}</button></div>
      <div class="line"><input id="tagRole" placeholder="what it is for: sits on the plywood" maxlength="200"></div>
      ${S.room === 'part' && theFace()?.type === 'plane' ? `<div class="line"><span class="muted" style="flex:1">Or draw here:</span>
        <input id="planeOffset" placeholder="off it, mm" inputmode="decimal" style="flex:0 0 86px" title="how far off the face the new plane lies (empty: on it)">
        <button data-act="planehere" title="a plane on this face that stays with the part: draw on it now and again later">New plane</button>
        <button data-act="sketchhere" title="draw straight on this face">Sketch on it</button></div>` : ''}
      <p class="muted">${n > 1 ? 'Several things under one name: the tag holds as long as every one of them is still there.' : 'A tag is written into the Note and must survive every rebuild.'}
        ${n === 2 && S.inspect?.dim ? ' Two points or two parallel faces also give the tag their distance, which a check can hold.' : ''} Your agent sees this selection.</p>`
    : `<p class="muted">Click a ${what}: your agent can then be told "this ${NAMES[S.mode][0]}". Shift-click adds, Ctrl-click takes away.
        Drag with Shift or Ctrl held (or with Box on) to select with a box: left to right takes what it touches, right to left only what is wholly inside.
        ${S.measuring ? '<br><b>Measuring</b>: click one thing, then another. The shortest distance between them is drawn in the view.' : ''}</p>`;
  return card('selection', n ? `Selected · ${kinds}` : S.measuring ? 'Measure' : `Select · ${NAMES[S.mode][1]}`, body, n ? '<button data-act="clear">Clear</button>' : '');
}

// ---- what the server works out from a build: material and mass, pieces, the project's printer and material, the BOM
const fact = ([text, level]) => (text ? `<div class="fact ${level}">${esc(text)}</div>` : '');
/** The Part card (and Assembly, as a whole), issue 14: what is looked for first open (size, mass, material, and why a
 *  mass is missing), the rest under Details, a fold inside the card kept in this browser as the cards' own are. */
function wholeCard(r, d, mats) {
  const m = r.measure, first = [row('size', `${fmt(m.size_x)} × ${fmt(m.size_y)} × ${fmt(m.size_z)} mm`)];
  if (r.mass) {      // an assembly: the whole, and by material; what is bought is the rest
    const by = Object.entries(r.mass.by_material ?? {}), made = by.reduce((a, [, g]) => a + g, 0), bought = r.mass.mass_g - made;
    first.push(row('mass', esc(grams(r.mass.mass_g))));
    if (r.mass.unknown?.length) first.push(fact([`no mass for ${r.mass.unknown.join(', ')}: give ${r.mass.unknown.length > 1 ? 'them' : 'it'} MASS`, 'warn']));
    // by material, a row each, the heaviest first: the name on the left, its mass on the right
    const each = [...by.map(([k, g]) => [materialName(k, mats), g]), ...(bought > 0.5 ? [['bought', bought]] : [])].sort((a, b) => b[1] - a[1]);
    if (each.length) {
      first.push(`<div class="mats"><div class="row"><span class="k">material</span></div>${each.map(([k, g]) =>
        `<div class="row"><span class="k" title="${esc(k)}">${esc(k)}</span><span class="v">${esc(grams(g))}</span></div>`).join('')}</div>`);
    }
  } else if (m.mass_g != null) first.push(row('mass', esc(grams(m.mass_g))));
  else if (r.material?.name && r.material.density == null) first.push(row('mass', 'none'), fact(['its material has no density yet: give the Note MASS for one', 'warn']));
  if (r.material && !r.mass) first.push(row('material', `${esc(materialName(r.material.name, mats))} <span class="muted">(${esc(howWords(r.material.how))})</span>`), fact([materialWords(r.material, mats), '']));
  const more = [row('volume', `${fmt(m.volume_cm3)} cm³`), row('surface', `${fmt(m.area_cm2)} cm²`), row('z', `${fmt(m.min_z)} … ${fmt(m.max_z)}`), row('solids', m.solids)];
  if (r.pieces?.length) {
    more.push(row('printed in', `${r.pieces.length} pieces`));
    for (const q of r.pieces) more.push(fact([`${q.name}: ${q.size.map((v) => Math.round(v * 10) / 10).join(' × ')} mm · ${Math.round(q.volume_cm3 * 10) / 10} cm³`, '']));
  }
  more.push(...Object.entries(d.params).map(([k, v]) => row(k, fmt(v))));
  const n = Object.keys(d.params).length;
  return card('part', S.room === 'assembly' ? 'Assembly, as a whole' : 'Part', `${first.join('')}
    <div class="details ${folded('partmore') ? 'folded' : ''}" data-card="partmore"><div class="fold" data-fold="partmore"><span class="chev"></span><span class="head">Details</span>
      <span class="r muted">volume, surface${r.pieces?.length ? ', pieces' : ''}${n ? `, ${n} param${n === 1 ? '' : 's'}` : ''}</span></div><div class="body">${more.join('')}</div></div>`);
}

/** The project's printer and the material its parts are made of unless a Note says otherwise. */
function profileCard() {
  const pr = S.proj?.profiles;
  if (!pr) return '';
  const mat = pr.materials?.[S.proj.material], printer = pr.printers?.[S.proj.printer];
  const options = (all, cur) => (cur && all[cur] ? '' : '<option value="">(none)</option>') + Object.entries(all ?? {})
    .map(([k, p]) => `<option value="${esc(k)}" ${k === cur ? 'selected' : ''}>${esc(p.name ?? k)}</option>`).join('');
  return card('profile', 'Printer and material', `
    ${row('printer', `<select id="projPrinter" title="the printer this project is made on: its bed and tolerance">${options(pr.printers, S.proj.printer)}</select>`)}
    ${printer?.bed ? fact([`bed ${printer.bed.join(' × ')} mm${printer.tolerance != null ? ` · tolerance ${printer.tolerance} mm` : ''}`, '']) : ''}
    ${row('material', `<select id="projMaterial" title="what the parts are made of, unless a Note says otherwise (MATERIAL, MATERIALS)">${options(pr.materials, S.proj.material)}</select>`)}
    ${mat ? fact([materialWords({ name: S.proj.material }, pr.materials), '']) : ''}
    <p class="muted">For the whole project: a Note says otherwise with MATERIAL, an assembly part by part with MATERIALS.</p>`,
  `<span class="muted">${esc([printer?.name, mat?.name].filter(Boolean).join(' · '))}</span>`);
}

function sketchCards() {
  const sk = sketch.state;
  if (!sk.active) {
    return card('sketch', 'Sketch', `<p class="muted" style="margin-top:0">A drawing on <b>${esc(S.note)}</b>: lines, rectangles, circles and ovals, in millimetres.
        It is kept as a tag, and your agent makes the shape of it: "cut the pocket sketch 3 deep", "raise a boss from this circle".</p>
      <p><b>Choose where to draw</b>: a plane on the left (or its sheet in the view), or click a flat face of the part.</p>
      <p class="muted">Front, Top and Left go through the part's origin. <b>+</b> beside one makes a plane a distance off it; in Part, a flat face
        and New plane puts one on that face. The distance of such a plane can be changed at any time, and what is drawn on it moves with it.</p>`);
  }
  const n = sk.plane.normal, ax = axisOf(n), at = ax ? `${ax[1].toLowerCase()} = ${r3(basis(sk.plane).normal.dot(basis(sk.plane).origin))}` : '';
  const how = { line: 'click point after point; the first point again closes it, Enter ends it open', rect: 'click two opposite corners', circle: 'click the centre, then a point on the circle',
    oval: 'click the two ends of one axis, then how far the other reaches', offset: 'point beside a curve, on the side the copy should lie, and click', trim: 'click the stretch to take away: it goes up to where other curves cross it',
    fillet: 'click a corner between two straight lines' }[sk.tool];
  return card('sketch', sk.editing ? `Sketch · ${esc(sk.editing)}` : 'New sketch', `
    ${sk.planeName ? row('on the plane', `<b>${esc(sk.planeName)}</b>`) : ''}
    ${row(sk.planeName ? 'which is' : 'on the face', ax ? `facing ${ax}, at ${at}` : `normal ${n.map(r2).join(', ')}`)}
    <p class="muted"><b>${esc(sk.tool[0].toUpperCase() + sk.tool.slice(1))}</b>: ${how}.</p>
    ${sk.message ? `<p class="err">${esc(sk.message)}</p>` : ''}
    ${sk.curves.map((c, i) => `<div class="check"><div class="row"><span>${esc(sketch.describe(c))}</span><button class="x" data-act="uncurve" data-i="${i}" title="remove">×</button></div></div>`).join('')
      || '<p class="muted">Nothing drawn yet.</p>'}
    ${sk.draft ? `<p class="warn">Drawing: ${sk.draft.points.length} point${sk.draft.points.length > 1 ? 's' : ''} placed. Esc drops it.</p>` : ''}
    <div class="line"><input id="sketchName" placeholder="name it: pocket, slot, boss…" maxlength="40" value="${esc(S.sketchName)}" ${sk.editing ? 'readonly' : ''}></div>
    <div class="line"><input id="sketchRole" placeholder="what to do with it: cut 3 deep, raise 5…" maxlength="200" value="${esc(S.sketchRole)}"></div>
    <div class="line"><button data-act="sketchundo" ${sk.history.length || sk.draft ? '' : 'disabled'} title="Ctrl+Z">Undo</button><span style="flex:1"></span><button data-act="sketchcancel">Cancel</button><button class="primary" data-act="sketchsave" ${sk.curves.length ? '' : 'disabled'}>Save sketch</button></div>
    <p class="muted">Saved as a tag in the Note. In Part its lines can be selected one by one (Lines) and named, to tell your agent what to do with each.</p>`);
}

/** A check being changed, in its own row: from the check as it is kept (not as the report words it), so what is
 *  not changed stays exactly as it was. The person's door only: the agent has no way to change a check. */
function checkEditor(c) {
  const k = (kept.checks[S.note] ?? []).find((x) => x.id === c.id);
  if (!k) { keptChecks(); return `<div class="check editing"><p class="muted">reading the check ${esc(c.id)}…</p></div>`; }
  const d = S.checkDraft, v = (f, from) => esc(d[f] ?? (from == null ? '' : String(from)));
  return `<div class="check editing" data-is="check ${c.ok ? 'ok' : 'red'} ${esc(c.by)}"><div class="row"><span class="mono">✎ ${esc(c.id)}</span><span class="v muted">now ${fmt(c.value)} (${esc(c.expect)})</span></div>
    <div class="line"><input id="ceWhat" list="measures" value="${v('what', k.what)}" placeholder="what: size_x, tag.bore.width…" title="what it measures"></div>
    ${k.what === 'fits_bed' && (d.what ?? k.what) === 'fits_bed' ? '<p class="muted">Every piece fits the bed of the project\'s printer.</p>'
      : `<div class="line"><input id="ceMin" placeholder="min" inputmode="decimal" value="${v('min', k.min)}"><input id="ceMax" placeholder="max" inputmode="decimal" value="${v('max', k.max)}"><input id="ceEq" placeholder="or equals" value="${v('equals', k.equals)}"></div>`}
    <div class="line"><input id="ceWhy" placeholder="why: the rule in your words" value="${v('why', k.why)}"></div>
    <div class="line"><span class="muted" style="flex:1">${k.by === 'agent' ? 'An agent added it: changed, it is yours.' : ''}</span><button data-act="checkcancel">Cancel</button><button class="primary" data-act="checkput" data-id="${esc(c.id)}">Save</button></div></div>`;
}

/** The Note card's status, in place of its description (issue 13: the Docs room has the text): drawn (built for its
 *  source as it is) and completed (green and saved in a version), from the report and the project's status row. */
function noteStatus(r) {
  const n = S.proj?.notes.find((x) => x.name === S.note), v = S.proj?.version;
  const say = (text, level) => `<span class="${level}">${text}</span>`;
  const drawn = r?.state === 'unbuilt' ? say('not yet', 'warn') : r?.state === 'stale' ? say('an older build', 'warn')
    : !r?.built ? say('does not build', 'err') : say('yes', 'ok');
  const since = v ? `changed since v${v}` : 'never saved';
  const failing = (r?.checks ?? []).filter((c) => !c.ok).length;
  const done = notBuilt(r) ? say(`not known${n?.changed ? ` · ${since}` : ''}`, 'muted')
    : !r?.built ? say('no: it does not build', 'err')
      : !r.green ? say(`no: ${failing ? `${failing} check${failing === 1 ? '' : 's'} failing` : 'red'}`, 'err')
        : n?.changed ? say(`not yet: ${since}`, 'warn') : say(`yes, saved in v${v}`, 'ok');
  return `<div title="drawn: built by your agent for the Note's source as it is now">${row('drawn', drawn)}</div>`
    + `<div title="completed: every check green and the Note as a saved version has it (the tree's yellow: changed since)">${row('completed', done)}</div>`;
}

function renderPanel(force) {
  showTimeline();
  if (sharing) { share?.render(); return; }      // beside a shared study: its notes (share.js), nothing to change
  const panel = $('#panel'), putPanel = (html) => { panel.innerHTML = html; sift(panel, query(S.find)); };
  if (!force && panel.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { S.stale = true; return; }
  S.stale = false;
  const d = S.data;
  if (!d) { panel.innerHTML = S.project ? '<div class="card"><h2>No Note open</h2><p class="muted">Open the Terminal, start your agent there and ask it for a part. It appears here as soon as it is written.</p></div>'
    : '<div class="card"><h2>No project open</h2><p class="muted">Start one, or upload an archive of one, under the name at the top left.</p></div>'; return; }
  if (d.error) { putPanel(`<div class="card"><h2>${esc(S.note)}</h2><p class="err">${esc(d.error)}</p></div>`); return; }
  const r = d.report, cards = [], mats = S.proj?.profiles?.materials;
  const pill = !d.is_note ? '<span class="pill muted">module</span>' : notBuilt(r) ? '<span class="pill warn">waiting for your agent</span>'
    : !r.built ? '<span class="pill err">does not build</span>' : r.green ? '<span class="pill ok">green</span>' : '<span class="pill err">red</span>';
  const why = notBuilt(r) ? `<p class="warn">${r.state === 'stale' ? 'This is its last build: the Note changed since.' : 'Not built yet.'} Your agent builds Notes on its own computer and uploads them: ask it to build ${esc(S.note)} (<code>monet.py build ${esc(S.project)} ${esc(S.note)}</code>).</p>`
    : r && !r.built ? `<p class="err mono">${esc(r.error)}</p>` : '';
  cards.push(card('note', `<h2>${esc(S.note)}</h2>`, `${why}${d.is_note ? noteStatus(r) : ''}
    <div class="line"><button data-act="opendoc" title="its Python in the Docs room: the description at the top, to read and change">Open in Docs</button>
      <span class="muted">${d.is_note ? 'its description and source' : 'a module: its source'}</span></div>`, pill));
  if (S.room === 'sketch') { putPanel(cards.join('') + (d.is_note && r.built ? sketchCards() : `<div class="card"><p class="muted">${notBuilt(r) ? 'Your agent has not built this Note for its source yet' : 'This Note does not build'}: there is nothing to draw on.</p></div>`)); return; }

  if (S.compare) {
    const s = S.compare.summary;
    cards.push(card('compare', `Compare v${S.compare.a} → ${S.compare.b === 'draft' ? 'draft' : 'v' + S.compare.b}`, `
      ${s.same ? `<p class="ok">The same within ${s.tolerance} mm (the printer's tolerance).</p>` : ''}
      ${row('removed, at most', `<span style="color:#e23d2d">${s.removed.max_mm} mm</span>`)}${row('added, at most', `<span style="color:#28a85c">${s.added.max_mm} mm</span>`)}
      ${row('volume', `${s.numbers.volume_cm3[0]} → ${s.numbers.volume_cm3[1]} cm³`)}${row('size', `${fmt(s.numbers.size[0])} → ${fmt(s.numbers.size[1])}`)}
      ${s.tags.map((t) => `<div class="check"><b>${esc(t.tag)}</b><div class="why">${esc(t.change)}</div></div>`).join('') || '<p class="muted">No tagged feature changed.</p>'}
      <p class="muted">Grey is unchanged; colour starts at ${s.tolerance} mm.</p>`));
  }

  if (moving()) cards.push(...motionCards());
  if (d.is_note && S.placing && S.room === 'assembly') cards.push(placeCard());      // above the parts: it is what is being done
  if (d.is_note && r.built && S.parts.length > 1 && !S.compare && S.room !== 'motion') {
    const known = new Set(S.proj.notes.filter((n) => n.kind !== 'module').map((n) => n.name));
    cards.push(card('assembly', `Assembly · ${S.parts.length} parts`, `
      ${S.parts.map((q, i) => `<div class="check part ${S.sel.part.has(i) ? 'sel' : ''}" data-part="${i}"><div class="row lead parts">
        <button class="x" data-act="eye" data-i="${i}" title="${S.hidden.has(i) ? 'show' : 'hide'}">${S.hidden.has(i) ? '○' : '●'}</button>
        <button class="x" data-act="solo" data-i="${i}" title="show only this part">◎</button>
        <button class="x" data-act="zoompart" data-i="${i}" title="select this part and zoom to it (F zooms to whatever is selected)">⌖</button>
        ${known.has(q.name) ? `<button class="x" data-act="opennote" data-name="${esc(q.name)}" title="open this part's Note">↗</button>` : '<span></span>'}
        <b class="${S.hidden.has(i) ? 'muted' : ''}" title="${esc(q.name)}"><span class="swatch" style="background:${PARTS[i % PARTS.length]}"></span>${esc(q.name)}</b>
        <span class="v muted">${isKeepout(i) ? 'keep-out' : `${fmt(q.volume / 1000)} cm³`}</span></div>
        <div class="why mono lead-under">${[0, 1, 2].map((k) => fmt(q.bbox[k + 3] - q.bbox[k])).join(' × ')} mm${partFact(q.name) ? ` · ${esc(partWords(partFact(q.name), mats))}` : ''}</div></div>`).join('')}
      <p class="muted">Click a part here or in the view. Explode (above the view) pulls them apart.</p>`,
    `${S.hidden.size ? '<button data-act="showall">Show all</button>' : ''}${r.bom ? '<button data-act="openbom" title="the bill of materials, in the Docs room: what to print, cut and buy">BOM</button>' : ''}`));
  }

  if (d.is_note && r.built) {
    const m = r.measure;
    if (!S.compare) cards.push(selectionCard());
    if (S.room !== 'motion') cards.push(wholeCard(r, d, mats));

    const targets = S.parts.length > 1 ? [...S.sel.part].map((i) => S.parts[i].name) : [S.note];
    const first = lookOf(S.parts.length > 1 ? ([...S.sel.part][0] ?? 0) : 0);
    if (S.room !== 'motion') cards.push(card('look', 'Look', S.parts.length > 1 && !targets.length
      ? `<p class="muted">Select objects (the Objects selector, or the parts list) to give them a material and a colour.</p>
         ${S.parts.map((q, i) => { const l = lookOf(i); return `<div class="row"><span class="k"><span class="swatch" style="background:${l.color}"></span>${esc(q.name)}</span><span class="v muted">${esc(l.label)}</span></div>`; }).join('')}`
      : `<p class="muted" style="margin-top:0">${S.parts.length > 1 ? `For ${targets.map(esc).join(', ')}` : 'What this part is made of'}${look.style === 'rendered' ? '' : ' (shown in the Rendered style)'}.</p>
         <div class="line"><select id="lookMaterial" title="the part's one material: how it looks, and what it weighs (a material of the project's own weighs nothing yet: give it MASS)">${materialOptions(first.material)}</select>
           <input type="color" id="lookColor" value="${esc(first.color)}" title="colour"><button data-act="lookreset" title="the material's own colour">Reset</button>
           <button data-act="lookmaterial" data-name="${esc(first.material)}" title="this material's files, in the Materials room">Open</button></div>
         ${firstComment(first.shader) ? `<p class="muted">${esc(firstComment(first.shader))}</p>` : ''}`,
    `<span class="muted">${esc(first.label)}</span>`));

    const tags = Object.entries(d.tags);
    cards.push(card('tags', `Tags · ${tags.length}`, tags.map(([name, t], n) => {
      const res = r.tags[name];
      return `<div class="check tag ${S.tagSel === name ? 'sel' : ''}" data-tag="${esc(name)}" data-is="tag ${res?.resolved ? 'ok' : 'red'}"><div class="row"><span><span class="swatch" style="background:${PALETTE[n % PALETTE.length]}"></span><b>${esc(name)}</b>
        ${res?.resolved ? '' : '<span class="err"> not found</span>'}</span><span class="v muted">${esc(t.kind)}</span>
        ${t.kind === 'sketch' ? `<button class="x" data-act="editsketch" data-name="${esc(name)}" title="open this sketch">✎</button>` : ''}<button class="x" data-act="untag" data-name="${esc(name)}" title="remove this tag">×</button></div>
        <div class="why">${esc(t.role ?? '')}${res?.why ? ` · ${esc(res.why)}` : ''}</div>
        <div class="why mono">${Object.entries(res?.measure ?? {}).map(([k, v]) => `${k} ${fmt(v)}`).join(' · ')}</div></div>`;
    }).join('') || '<p class="muted">No tags yet. Select something and name it.</p>'));

    const names = [...Object.keys(m), 'fits_bed', ...Object.entries(r.tags).flatMap(([k, t]) => Object.keys(t.measure).map((x) => `tag.${k}.${x}`)),
      ...(r.motion ? ['interference_mm3', ...Object.keys(r.motion.joints).flatMap((k) => ['resolved', 'stop_min', 'stop_max', 'clash_mm3'].map((x) => `joint.${k}.${x}`))] : [])];
    const failing = r.checks.filter((c) => !c.ok).length;
    cards.push(card('checks', `Checks · ${r.checks.length}`, `<p class="muted" style="margin-top:0">Yours: the agent can add one, never change or remove one.</p>
      ${r.checks.map((c) => (S.editCheck === c.id && c.by !== 'monet' ? checkEditor(c) : `<div class="check" data-is="check ${c.ok ? 'ok' : 'red'} ${esc(c.by)}"><div class="row"><span class="${c.ok ? 'ok' : 'err'}">${c.ok ? '✓' : '✗'} <span class="mono">${esc(c.what)}</span></span>
        <span class="v">${fmt(c.value)} <span class="muted">(${esc(c.expect)})</span></span>${c.by === 'monet' ? '' : `<button class="x" data-act="editcheck" data-id="${esc(c.id)}" title="change this check: what it measures, its limits, why">✎</button><button class="x" data-act="uncheck" data-id="${esc(c.id)}" title="remove this check">×</button>`}</div>
        <div class="why">${esc(c.why || '')}${c.by === 'agent' ? ' · added by the agent' : ''}${c.note ? ` · ${esc(c.note)}` : ''} <span class="muted mono">${esc(c.id)}</span></div></div>`)).join('')}
      <div class="line"><input id="ckWhat" list="measures" placeholder="what: size_x, tag.bore.width…"><datalist id="measures">${names.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>
      <div class="line"><input id="ckMin" placeholder="min" inputmode="decimal"><input id="ckMax" placeholder="max" inputmode="decimal"><input id="ckEq" placeholder="or equals"></div>
      <div class="line"><input id="ckWhy" placeholder="why: the rule in your words"><button data-act="check">Add</button></div>`,
    failing ? `<span class="pill err">${failing} failing</span>` : '<span class="pill ok">all pass</span>'));

    const lc = d.load_check, colour = { green: 'ok', yellow: 'warn', red: 'err', new: 'muted' }[lc.status];
    cards.push(card('load', 'Load check', `
      ${lc.status === 'new' ? '<p class="muted">Nothing saved yet to compare with.</p>' : `<p class="muted">The saved Note, rebuilt just now, compared with what was saved${lc.version ? ` (v${lc.version})` : ''}.</p>`}
      ${(lc.changes ?? []).map((c) => `<div class="why ${c.level === 'red' ? 'err' : 'warn'}">${esc(c.what)}${c.delta != null ? ` ${c.delta > 0 ? '+' : ''}${c.delta}` : ''}${c.why ? ` · ${esc(c.why)}` : ''}</div>`).join('')}
      ${lc.status === 'red' || lc.status === 'yellow' ? (lc.acknowledged ? `<p class="muted">You looked at this on ${new Date(lc.acknowledged).toLocaleString()}.</p>`
        : `<div class="line"><span class="muted" style="flex:1">${lc.status === 'red' ? 'The agent may not edit this Note until you have looked.' : 'Within print tolerance; probably a library update.'}</span><button data-act="ack">I have looked</button></div>`) : ''}`,
    `<span class="pill ${colour}">${esc(lc.status === 'new' ? 'never saved' : lc.status)}</span>`));
  }

  cards.push(profileCard());
  const red = S.saveResult && !S.saveResult.saved ? Object.entries(S.saveResult.red ?? S.saveResult.waiting ?? {}).map(([k, v]) => `<div class="why err"><b>${esc(k)}</b>: ${esc(Array.isArray(v) ? v.join('; ') : v)}</div>`).join('') : '';
  cards.push(card('save', 'Save the project as a version', `
    <div class="line" style="margin-top:0"><input id="saveMsg" placeholder="what changed, and why" value="${esc(S.message)}"><button class="primary" data-act="save">Save</button></div>
    ${S.saveResult?.saved ? `<p class="ok">Saved as v${S.saveResult.version}.</p>` : red ? `<p class="err">${S.saveResult.waiting ? 'Nothing is saved before your agent has built every Note:' : 'Nothing is saved on red.'}</p>${red}` : ''}
    <p class="muted">Every Note must build and pass its checks. History is your own git folder: your agent commits there after each save.</p>`));

  if (d.is_note && r.built) {
    const v = S.compare && S.compare.b !== 'draft' ? `?v=${S.compare.b}` : '';
    cards.push(card('export', `Export ${v ? 'v' + S.compare.b : 'the draft'}`, `<div class="line" style="margin-top:0">
      ${['3mf', 'stl', 'step', 'glb'].map((f) => `<a href="${root}/p/${S.project}/n/${S.note}/export.${f}${v}" download><button>${f.toUpperCase()}</button></a>`).join('')}</div>`));
  }
  cards.push(card('source', `The Note: ${esc(S.note)}.py`, `<pre class="src mono">${esc(d.source)}</pre>`));
  putPanel(cards.join(''));
}

// every slider is a number and an icon (dial.js): those of the page now, those of the panel as it is drawn
dials();
new MutationObserver(() => dials($('#panel'))).observe($('#panel'), { childList: true, subtree: true });
const act = async (fn) => { try { await fn(); await open(S.project, S.note); } catch (e) { tell(e.message); busy(); } };
$('#panel').addEventListener('focusout', () => { if (S.stale) setTimeout(() => renderPanel(), 50); });
$('#panel').addEventListener('input', (e) => {
  if (e.target.id === 'saveMsg') S.message = e.target.value;
  const ce = { ceWhat: 'what', ceMin: 'min', ceMax: 'max', ceEq: 'equals', ceWhy: 'why' }[e.target.id];      // a check being changed: kept through a redraw
  if (ce) S.checkDraft[ce] = e.target.value;
  if (e.target.id === 'sketchName') S.sketchName = e.target.value;
  if (e.target.id === 'sketchRole') S.sketchRole = e.target.value;
});
// material and colour: saved in the project, shown at once
async function setLook(change) {
  const names = S.parts.length > 1 ? [...S.sel.part].map((i) => S.parts[i].name) : [S.note];
  try {
    S.proj.looks = (await api(`/p/${S.project}/looks`, 'PUT', { names, ...change })).looks;
    S.rev = (await api(`/p/${S.project}/rev`)).rev;      // our own change: nothing to load again
    dress(); renderPanel(true);
    if (change.material) await open(S.project, S.note);      // the part's one material: its mass follows
  } catch (e) { tell(e.message); }
}
/** The materials a part can be, Monet's and the project's own, as the Look card's options. */
function materialOptions(cur) {
  const all = Object.entries(S.proj?.materials ?? {}), opt = ([k, m]) => `<option value="${esc(k)}" ${k === cur ? 'selected' : ''}>${esc(m.name ?? k)}</option>`;
  const own = all.filter(([, m]) => m.own), monet = all.filter(([, m]) => !m.own);
  return (own.length ? `<optgroup label="This project's">${own.map(opt).join('')}</optgroup>` : '') + `<optgroup label="Monet's">${monet.map(opt).join('')}</optgroup>`;
}
/** A shader's first comment line: what the material is, in its own words. */
const firstComment = (code) => /^\s*\/\/\s*(.+)$/m.exec(code ?? '')?.[1] ?? '';
$('#panel').addEventListener('change', (e) => {
  if (e.target.id === 'lookMaterial') setLook({ material: e.target.value, color: null });
  if (e.target.id === 'lookColor') setLook({ color: e.target.value });
  if ((e.target.id === 'projPrinter' || e.target.id === 'projMaterial') && e.target.value) {      // the masses and the looks follow
    act(async () => { busy('changing the project…'); await api(`/p/${S.project}/profile`, 'PUT', { [e.target.id === 'projPrinter' ? 'printer' : 'material']: e.target.value }); });
  }
  if (e.target.id === 'studySel') { chooseStudy(e.target.value); return; }
  if (e.target.id === 'studySection' || e.target.id === 'studyAxis' || e.target.id === 'studyFlip') {
    sectionOn = $('#studySection').checked; sectionFlip = $('#studyFlip').checked;
    $('#sectionAxis').value = $('#studyAxis').value;
    $('#section').classList.toggle('on', sectionOn); $('#sectionPop').hidden = !sectionOn;
    setSection(); styleAll(); wake();
    timeline.extra({ section: sectionOn ? { axis: $('#sectionAxis').value, flip: sectionFlip } : undefined });
    showTimeline(); renderPanel(true);
    return;
  }
  if (e.target.dataset.see) { timeline.key([`%${e.target.dataset.see}`]); showTimeline(); }
  if (e.target.id === 'studyCut') timeline.key(['@section']);
  if (e.target.id === 'placeNote') { S.placeNote = e.target.value; $('#placeName').value = placeName(e.target.value); }
  if (e.target.id === 'groundSel' && e.target.value) act(async () => { building([S.note]); await api(`/p/${S.project}/n/${S.note}/ground`, 'PUT', { ground: e.target.value }); });
  if (e.target.dataset.posenum) {
    // kept within its range: the box (which keeps the focus, so syncSliders leaves it) shows where the joint went
    const name = e.target.dataset.posenum, typed = Number(e.target.value.replace(',', '.')), row = model()?.joints[name];
    setJoint(name, typed);
    e.target.value = fmt(S.pose[name] ?? 0);
    if (row && Number.isFinite(typed) && Math.abs((S.pose[name] ?? 0) - typed) > 0.01) {
      const [lo, hi] = span(row);
      notice(`${name} goes from ${fmt(lo)} to ${fmt(hi)}${row.unit}: its range, under the slider, is where to widen it`);
    }
  }
});
// Motion: a joint's slider moves it as it is dragged; what is typed into the joint being made is kept as it is typed
$('#panel').addEventListener('input', (e) => {
  if (e.target.dataset.see) { S.see[e.target.dataset.see] = Number(e.target.value); styleAll(); wake(); }
  if (e.target.id === 'studyCut') { $('#sectionAt').value = e.target.value; setSection(); wake(); }
  if (e.target.dataset.pose) { stopPlaying(); setJoint(e.target.dataset.pose, Number(e.target.value)); }
  if (e.target.dataset.light) setLevel(e.target.dataset.light, Number(e.target.value), true);
  if (e.target.dataset.pattern) { previews[e.target.dataset.pattern] = { kind: e.target.value }; wake(); }
});
$('#panel').addEventListener('mouseover', (e) => {
  const j = e.target.closest('[data-joint]')?.dataset.joint ?? null;
  if (j !== S.hotJoint && !drag && moving()) { S.hotJoint = j; showAxes(); }
});
$('#poseHome').onclick = () => goHome();
$('#jointNew').onclick = (e) => newJoint('revolute', e.currentTarget);
$('#groupMake').onclick = (e) => newJoint('group', e.currentTarget);
$('#panel').addEventListener('mouseover', (e) => {
  const t = e.target.closest('[data-tag]'), q = e.target.closest('[data-part]');
  const hot = t ? t.dataset.tag : null, hotPart = q ? Number(q.dataset.part) : null;
  if (hot !== S.hot || hotPart !== S.hotPart) { S.hot = hot; S.hotPart = hotPart; paint(); showTag(); }
});
$('#panel').addEventListener('mouseleave', () => { if (S.hot || S.hotPart != null) { S.hot = S.hotPart = null; paint(); showTag(); } });
$('#panel').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) {
    const f = e.target.closest('[data-fold]');
    if (f) { fold(f.dataset.fold); return; }
    const t = e.target.closest('[data-tag]');     // a click on a tag holds it: it stays lit, through the part, until clicked again
    if (t) { S.tagSel = S.tagSel === t.dataset.tag ? null : t.dataset.tag; paint(); showTag(); renderPanel(true); return; }
    const q = e.target.closest('[data-part]');   // a click on a part's row selects that part, with Shift and Ctrl as in the view
    if (q) select([{ kind: 'part', i: Number(q.dataset.part) }], { add: e.shiftKey, remove: e.ctrlKey || e.metaKey || (!e.shiftKey && S.sel.part.has(Number(q.dataset.part)) && count() === 1) });
    return;
  }
  const a = b.dataset.act;
  if (a === 'place') {
    const note = $('#placeNote').value, turn = Number($('#placeTurn').value), name = $('#placeName').value.trim(), at = S.placeAt;
    act(async () => { busy('placing…'); await api(`/p/${S.project}/n/${S.note}/placed/${encodeURIComponent(name)}`, 'PUT', { note, at, turn }); S.placeAt = null; });
    return;
  }
  if (a === 'unplace') { act(async () => { await api(`/p/${S.project}/n/${S.note}/placed/${encodeURIComponent(b.dataset.name)}`, 'DELETE'); }); return; }
  if (a === 'clear') { select([], {}); return; }
  if (a === 'posehome') { goHome(); return; }
  if (a === 'posego') { goPose(b.dataset.name); return; }
  if (a === 'film') { if (film && !film.done) stopFilm('the video stopped'); else startFilm(); return; }
  if (a === 'watch') { watchFilm(); return; }
  if (a === 'lights') {
    lightsWanted = !lamps.on;
    try { localStorage.setItem('monet.lights', lightsWanted ? '1' : '0'); } catch { /* not kept */ }
    syncLights(); renderPanel(true); return;
  }
  if (a === 'tipgo') {
    const now = tipAt(model(), b.dataset.name, S.pose);
    const to = [...document.querySelectorAll(`[data-tipto="${b.dataset.name}"]`)].map((el) => { const v = el.value.trim().replace(',', '.'); return v === '' ? now[Number(el.dataset.k)] : Number(v); });
    if (to.some((v) => !Number.isFinite(v))) { tell('x, y and z are numbers of millimetres (an empty one stays where it is)'); return; }
    stopPlaying(); reach(b.dataset.name, to);
    return;
  }
  if (a === 'play') { play(b.dataset.name); return; }
  if (a === 'jointnew') { newJoint('revolute', b); return; }
  if (a === 'groupmake') { newJoint('group', b); return; }
  if (a === 'jointedit') { editJoint(b.dataset.name, b); return; }
  if (a === 'rangeedit') { editRange(b.dataset.name, b); return; }
  if (a === 'studynew') {
    nameStudy(b, `A new study of ${S.note}`, '', (name) => act(async () => {
      await putStudy(name, { of: S.note, fps: timeline.anim.fps, length: timeline.anim.length, tracks: {} });
      try { localStorage.setItem(studyKept(), name); } catch { /* this visit only */ }
    }));
    return;
  }
  if (a === 'studyshare') { shareStudy(b); return; }
  if (a === 'studyrename') {
    const old = studyName();
    nameStudy(b, `Rename ${old}`, old, (name) => name !== old && act(async () => {
      timeline.settle();
      await putStudy(name, { ...(S.proj.studies?.[old] ?? {}), of: S.note });
      await putStudy(old, null);
      try { localStorage.setItem(studyKept(), name); } catch { /* this visit only */ }
    }));
    return;
  }
  if (a === 'studydel') {
    const name = studyName();
    ask(`Remove the study "${name}": its timeline, camera keys and what it shows?`, { yes: 'Remove', danger: true })
      .then((yes) => yes && act(async () => { await putStudy(name, null); try { localStorage.removeItem(studyKept()); } catch { /* */ } }));
    return;
  }
  if (a === 'studycam') { timeline.key(['@camera']); showTimeline(); renderPanel(true); return; }
  if (a === 'studylook') { timeline.extra({ view: { style: look.style, edges: edgesOn } }); notice(`this study is seen ${STYLES[look.style] ?? look.style}${edgesOn ? ', with edges' : ''}`); return; }
  if (a === 'studyeye') {
    const i = Number(b.dataset.i), q = S.parts[i];
    if (S.hidden.has(i)) S.hidden.delete(i); else S.hidden.add(i);
    spread(); timeline.key([`^${q.name}`]); showTimeline(); renderPanel(true);
    return;
  }
  if (a === 'lock') {      // locked is written into the Note: the joint holds where it is
    const spec = S.data.joints?.[b.dataset.name];
    if (spec) changeJoint(b.dataset.name, { ...spec, locked: !spec.locked });
    return;
  }
  if (a === 'lookreset') { setLook({ color: null }); return; }
  if (a === 'lookmaterial') { goRoom('materials').then(() => mats.open(b.dataset.name)); return; }
  if (a === 'sketchhere') { startSketch({ face: theFace() }); return; }
  if (a === 'planehere') {      // a plane on the selected face (or off it), kept with the part as a tag; then draw on it
    const face = theFace(), off = Number(($('#planeOffset').value || '0').replace(',', '.'));
    if (!Number.isFinite(off)) { tell('the offset is a number of millimetres'); return; }
    const plane = frameOf(face.normal, face.center.map((v, k) => v + face.normal[k] * off));
    let name = $('#tagName').value.trim();
    if (!name) { let k = 1; while (S.data.tags[`plane_${k}`]) k++; name = `plane_${k}`; }
    const role = $('#tagRole').value;
    (async () => {
      try {
        building([S.note]);
        await api(`/p/${S.project}/n/${S.note}/tags`, 'POST', { name, role, plane: { plane, offset: off }, face });
        await open(S.project, S.note);
        const made = S.data.tags[name];
        startSketch({ plane: made.plane, planeName: name, on: made.on });
      } catch (err) { tell(err.message); busy(); }
    })();
    return;
  }
  if (a === 'editsketch') { startSketch({ tag: S.data.tags[b.dataset.name], name: b.dataset.name }); return; }
  if (a === 'uncurve') { sketch.remove(Number(b.dataset.i)); return; }
  if (a === 'sketchundo') { sketch.undo(); return; }
  if (a === 'sketchcancel') { leaveSketch(); return; }
  if (a === 'sketchsave') {
    const name = S.sketchName.trim(), drawing = sketch.drawing(), face = sketch.state.face;
    act(async () => {
      building([S.note]);
      await api(`/p/${S.project}/n/${S.note}/tags`, 'POST', { name, role: S.sketchRole, sketch: drawing, face });
      sketch.end(); S.room = 'part'; S.tagSel = name;
    });
    return;
  }
  // the parts of an assembly: nothing here goes to the server
  if (['eye', 'solo', 'showall'].includes(a)) {
    const i = Number(b.dataset.i);
    if (a === 'showall') S.hidden = new Set();
    else if (a === 'eye') (S.hidden.has(i) ? S.hidden.delete(i) : S.hidden.add(i));
    else S.hidden = new Set(S.parts.map((_, k) => k).filter((k) => k !== i));
    spread(); renderPanel(true);
    return;
  }
  if (a === 'opennote') { open(S.project, b.dataset.name); return; }
  if (a === 'openbom') { const name = S.note; goRoom('docs').then(() => docs.openFile('bom', name)); return; }
  if (a === 'opendoc') { const name = S.note; goRoom('docs').then(() => docs.openFile('note', name)); return; }
  if (a === 'zoompart') { const i = Number(b.dataset.i); if (S.hidden.has(i)) { S.hidden.delete(i); spread(); } select([{ kind: 'part', i }], {}); zoomToSelection(); return; }
  const n = `/p/${S.project}/n/${S.note}`, num = (id) => ($(id).value.trim() === '' ? null : Number($(id).value.replace(',', '.')));
  if (a === 'tag') act(async () => {
    const name = $('#tagName').value.trim();
    building([S.note]);
    await api(`${n}/tags`, 'POST', { name, role: $('#tagRole').value, items: selectedItems() });
    S.tagSel = name;      // show what was just named
  });
  if (a === 'untag') ask(`Remove the tag "${b.dataset.name}" from the Note? Checks about it will fail.`, { yes: 'Remove', danger: true }).then((yes) => yes && act(() => api(`${n}/tags/${b.dataset.name}`, 'DELETE')));
  if (a === 'editcheck') { S.editCheck = b.dataset.id; S.checkDraft = {}; renderPanel(true); $('#ceMin')?.focus() ?? $('#ceWhat')?.focus(); return; }
  if (a === 'checkcancel') { S.editCheck = null; S.checkDraft = {}; renderPanel(true); return; }
  if (a === 'checkput') {
    const k = (kept.checks[S.note] ?? []).find((x) => x.id === b.dataset.id) ?? {}, eq = ($('#ceEq')?.value ?? '').trim().toLowerCase();
    const body = { what: $('#ceWhat').value.trim(), why: $('#ceWhy').value, ...(k.bed ? { bed: k.bed } : {}) };
    if ($('#ceMin')) Object.assign(body, { min: num('#ceMin'), max: num('#ceMax'), equals: eq === '' ? null : eq === 'true' ? true : eq === 'false' ? false : Number(eq) });
    act(async () => { await api(`${n}/checks/${b.dataset.id}`, 'PUT', body); S.editCheck = null; S.checkDraft = {}; kept.key = ''; });
    return;
  }
  if (a === 'uncheck') ask(`Remove the check "${b.dataset.id}"?`, { yes: 'Remove', danger: true }).then((yes) => yes && act(() => api(`${n}/checks/${b.dataset.id}`, 'DELETE')));
  if (a === 'check') act(() => {
    const eq = $('#ckEq').value.trim().toLowerCase();
    return api(`${n}/checks`, 'POST', { what: $('#ckWhat').value.trim(), min: num('#ckMin'), max: num('#ckMax'), why: $('#ckWhy').value,
      equals: eq === '' ? null : eq === 'true' ? true : eq === 'false' ? false : Number(eq) });
  });
  if (a === 'ack') act(() => api(`${n}/ack`, 'POST', {}));
  if (a === 'save') act(async () => { busy('saving…'); S.saveResult = await api(`/p/${S.project}/save`, 'POST', { message: S.message }); if (S.saveResult.saved) S.message = ''; });
});

// ---- projects, the agent, the start ------------------------------------------------------------------------
// The projects of the workspace, in a sheet of their own: open one, start one, and a project as an archive, out and
// in. Deleting asks first, in the row itself: what is deleted is gone from the server, with its saved versions.
const P = { rows: [], asking: null, file: null, name: '' }, sheet = $('#projectsDialog');
const NAMED = 'required pattern="[a-z0-9][a-z0-9_\\-]*" maxlength="48"';
function renderProjects() {
  const zip = (p) => `${root}/p/${p.name}/archive.zip`, plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  sheet.innerHTML = `<h2>Projects</h2>
    <div class="projects">${P.rows.map((p) => (p.name === P.asking
    ? `<div class="item asking"><span class="grow">Delete <b>${esc(p.name)}</b>, with its ${plural(p.notes, 'Note')}${p.version ? ` and ${plural(p.version, 'saved version')}` : ''}? It cannot be brought back.</span>
        <a href="${zip(p)}" download><button>Download first</button></a><button class="danger" data-act="delete" data-name="${esc(p.name)}">Delete</button><button data-act="keep">Keep</button></div>`
    : `<div class="item ${p.name === S.project ? 'sel' : ''}" data-open="${esc(p.name)}" title="open ${esc(p.name)}">
        <span class="grow">${esc(p.name)} <small>${plural(p.notes, 'Note')} · ${p.version ? `v${p.version}, saved ${new Date(p.saved).toLocaleDateString()}` : 'never saved'}</small></span>
        <a href="${zip(p)}" download title="the Notes, their checks and every saved version, as a zip"><button>Download</button></a>
        <button data-act="ask" data-name="${esc(p.name)}" title="delete this project from the server">Delete</button></div>`)).join('') || '<div class="item muted">no projects yet</div>'}</div>
    <h3>A new one</h3>
    <form id="npForm" class="line"><input id="npName" placeholder="name: lowercase, digits, dashes" ${NAMED}>
      <select id="npTemplate"><option value="">empty</option>${S.state.templates.map((t) => `<option value="${esc(t)}">copy of ${esc(t)}</option>`).join('')}</select>
      <button class="primary">Create</button></form>
    <h3>From an archive</h3>
    ${P.file ? `<form id="upForm" class="line"><span class="muted">${esc(P.file.name)}, as</span><input id="upName" value="${esc(P.name)}" ${NAMED}>
      <button class="primary">Upload</button><button type="button" data-act="nofile">Cancel</button></form>`
    : `<div class="line"><span class="muted" style="flex:1">A zip that Download made, here or on another Monet. It comes in as a project of its own.</span>
      <button data-act="pick">Upload an archive…</button></div>`}
    <input type="file" id="upFile" accept=".zip,application/zip" hidden>
    <p class="err" id="projectsError"></p>
    <form method="dialog"><div class="line"><span style="flex:1"></span><button>Close</button></div></form>`;
}
async function showProjects() {
  Object.assign(P, { rows: (await api('/projects')).projects, asking: null, file: null });
  S.state.projects = P.rows.map((p) => p.name);
  renderProjects();
  if (!sheet.open) sheet.showModal();
}
$('#project').onclick = () => showProjects().catch((e) => tell(e.message));
const projectsFailed = (e) => { $('#projectsError').textContent = e.message; };
sheet.addEventListener('click', async (e) => {
  const r = sheet.getBoundingClientRect();
  if (e.target === sheet && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) { sheet.close(); return; }      // beside it
  const b = e.target.closest('[data-act]'), a = b?.dataset.act;
  if (!b) {
    const row = e.target.closest('[data-open]');
    if (row && !e.target.closest('a, button')) { sheet.close(); open(row.dataset.open, null); }
    return;
  }
  if (a === 'ask' || a === 'keep') { P.asking = a === 'ask' ? b.dataset.name : null; renderProjects(); }
  if (a === 'pick') $('#upFile').click();
  if (a === 'nofile') { P.file = null; renderProjects(); }
  if (a === 'delete') {
    b.disabled = true;
    try {
      await api(`/p/${b.dataset.name}`, 'DELETE');
      await showProjects();
      if (b.dataset.name === S.project) await start();      // the one that was open: on to another, where there is one
    } catch (err) { P.asking = null; renderProjects(); projectsFailed(err); }
  }
});
sheet.addEventListener('change', (e) => {
  if (e.target.id !== 'upFile' || !e.target.files[0]) return;
  // named after the file, as far as a project may be named so, and not as one that is there already
  const stem = e.target.files[0].name.replace(/\.zip$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z0-9]+|-+$/g, '').slice(0, 44) || 'project';
  let name = stem;
  for (let k = 2; S.state.projects.includes(name); k++) name = `${stem}-${k}`;
  Object.assign(P, { file: e.target.files[0], name });
  renderProjects();
  $('#upName').select();
});
sheet.addEventListener('submit', async (e) => {
  if (e.target.id !== 'npForm' && e.target.id !== 'upForm') return;      // Close is the dialog's own
  e.preventDefault();
  const go = e.target.querySelector('button.primary');
  go.disabled = true;
  try {
    const made = e.target.id === 'npForm' ? await api('/projects', 'POST', { name: $('#npName').value.trim(), template: $('#npTemplate').value })
      : await api(`/projects/upload?name=${encodeURIComponent($('#upName').value.trim())}`, 'POST', P.file);
    sheet.close();
    await start(made.project);
    if (made.left_out) notice(`${made.left_out} file${made.left_out === 1 ? '' : 's'} in the archive ${made.left_out === 1 ? 'is' : 'are'} not of a project and ${made.left_out === 1 ? 'was' : 'were'} left out`);
  } catch (err) { go.disabled = false; projectsFailed(err); }
});
// what the page answers the agent with, through remote.js: where it is, its words, a picture, and going somewhere
const hands = {
  where: () => ({ project: S.project, note: S.note, room: S.over ?? S.room, kind: kindOf(S.note) ?? null, ...(S.find ? { find: S.find } : {}) }),
  screen() {
    const words = (el) => (el?.innerText ?? '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    const panel = words(S.over === 'schematic' ? $('#schInfo') : S.over === 'pcb' ? $('#pcbInfo') : $('#panel'));
    return { ...hands.where(), notes: S.proj?.notes.map((n) => ({ name: n.name, kind: n.kind, state: n.state })) ?? [],
      selected: Object.fromEntries(Object.entries(S.sel).filter(([, set]) => set.size).map(([k, set]) => [NAMES[k][1], set.size])),
      hidden: [...S.hidden], ...(S.room === 'motion' ? { pose: S.pose } : {}), busy: B.text || null, compare: S.compare ? true : undefined,
      ...(S.over === 'schematic' ? { electronics: sch.words() } : S.over === 'pcb' ? { electronics: pcb.words() } : {}),
      panel: panel.slice(0, 8000), ...(panel.length > 8000 ? { cut: true } : {}) };
  },
  async goto({ project = '', note = '', room = '', find, doc = '' } = {}) {
    if (typeof find === 'string') setFind(find);      // Find, filled for the person: words, never code
    const other = project && project !== S.project;
    if (other || (note && note !== S.note)) await open(project || S.project, note || null);
    if (note && S.note !== note) throw new Error(`there is no Note "${note}" in ${S.project}: the canvas shows ${S.note ?? 'nothing'}`);
    const mat = MATERIAL_RE.exec(doc);
    if (mat) { await goRoom('materials'); if (!mats.open(mat[1])) throw new Error(`there is no material ${mat[1]} in ${S.project}`); }
    else if (doc) { await goRoom('docs'); if (!(await docs.openFile(/\.md$/.test(doc) ? 'doc' : 'note', doc.replace(/\.py$/, '')))) throw new Error(`there is no ${doc} in ${S.project}`); }
    else if (room && room !== (S.over ?? S.room)) await goRoom(room);
    return hands.where();
  },
  view() {
    if (S.over === 'schematic' || S.over === 'pcb') {      // the circuit or the board, as its room shows it
      const png = S.over === 'schematic' ? sch.picture() : pcb.picture();
      if (png) return { ...hands.where(), png };
    }
    renderer.render(scene, camera);      // drawn now and read at once: the drawing buffer holds until the frame is shown
    if (!(S.room === 'sketch' && sketch.state.active)) cube.draw(renderer, camera, controls.target, view.clientWidth, view.clientHeight);
    const src = renderer.domElement, k = Math.min(1, 1280 / src.width);
    const out = Object.assign(document.createElement('canvas'), { width: Math.round(src.width * k), height: Math.round(src.height * k) });
    const g = out.getContext('2d'), bg = getComputedStyle(document.body).backgroundColor;
    g.fillStyle = /rgba\(.*, 0\)$|transparent/.test(bg) ? '#121620' : bg;
    g.fillRect(0, 0, out.width, out.height);
    g.drawImage(src, 0, 0, out.width, out.height);
    return { ...hands.where(), png: out.toDataURL('image/png') };
  },
};
// what the Docs and Materials rooms ask the server: {status, data}, the answer whatever it is
async function roomCall(path, method = 'GET', body) {
  const r = await fetch(root + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && data.login) { location.href = `/login?next=${encodeURIComponent(location.pathname + location.hash)}`; }
  if (method !== 'GET' && r.ok) terminal?.poke();      // Monet local brings it into the folder at once
  return { status: r.status, data };
}
// Docs: the project's words and scripts, and Monet's own (docs.js; PROJECT.md is the brief)
docs = createDocs($('#docs'), $('#docsList'), { project: () => S.project, ask, tell, notice, call: roomCall,
  profiles: () => S.proj?.profiles?.materials, csv: (note) => `${root}/p/${S.project}/n/${note}/bom.csv`,
  help: () => (/^https:\/\/github\.com\//.test(S.state?.version?.source ?? '') ? `${S.state.version.source}/blob/main/docs/REPOSITORY.md` : '') });
// Materials: what the parts are made of, Monet's and the project's own, each a folder of files (materials.js)
mats = createMaterials($('#materials'), $('#materialsList'), { project: () => S.project, ask, tell, notice, call: roomCall,
  materials: () => S.proj?.materials ?? {},
  uses: (name) => Object.entries(S.proj?.looks ?? {}).filter(([, l]) => l.material === name).map(([k]) => k),
  async saved() {      // a material written: the project again (its materials with it), and every part dressed in it
    const proj = await api(`/p/${S.project}`);
    if (proj.project !== S.project) return;
    S.proj = proj; S.rev = proj.rev;
    dress(); renderPanel(true);
  } });
// Electronics: a Note's circuit drawn and run (schematic.js), and its board layer by layer with its parts on it (pcb.js)
const elec = { project: () => S.project, notes: () => S.proj?.notes ?? [], ask, tell, notice, call: roomCall,
  async saved() {      // a circuit or a board written: the project again (which Notes have one, which wait for a build)
    const proj = await api(`/p/${S.project}`);
    if (proj.project !== S.project) return;
    S.proj = proj; S.rev = proj.rev;
    renderSide();
  } };
sch = createSchematic($('#schematic'), $('#schematicList'), { ...elec, pcb: (name) => goRoom('pcb').then(() => pcb.note === name || pcb.open(name)) });
pcb = createPcb($('#pcb'), $('#pcbList'), { ...elec, schematic: (name) => goRoom('schematic').then(() => sch.note === name || sch.open(name)),
  shader: (name) => S.proj?.materials?.[name]?.files?.['shader.glsl'] || null,      // the board's metal and solder are materials as the parts' are
  built(name) {      // the Note's build as it is now, for the parts on the board: none while it waits for one
    const n = S.proj?.notes.find((x) => x.name === name);
    return n?.state === 'built' ? { glb: `${root}/p/${S.project}/n/${name}/model.glb?r=${S.rev}`, faces: `${root}/p/${S.project}/n/${name}/faces.json?r=${S.rev}`, key: `${n.seconds}` } : null;
  } });
// beside a shared study: a note on it, for GitHub (share.js)
if (sharing) share = createShare($('#panel'), view, { share: () => S.state?.share, frame: () => timeline.frame, fps: () => timeline.anim.fps, length: () => timeline.anim.length,
  camera: () => cameraNow(), picture: (w) => drawPicture(w), pause: () => { stopPlaying(); timeline.pause(); }, notice, tell,
  goTo(f, cam) { stopPlaying(); timeline.pause(); timeline.go(f); if (cam) viewTo({ '@camera': cam }); } });
// the terminal: this page to Monet local on this computer, never through the server (terminal.js); not beside a shared study
if (!sharing) terminal = createTerminal(view, $('#termBtn'), { project: () => S.project, link: () => S.state?.agent ?? '',
  mine: () => !!S.state && S.state.me.username === S.state.workspace.username,
  height(px) { if (under.terminal !== px) { under.terminal = px; resize(); wake(); } },      // it lies over the view: the picture is drawn for what is left
  // the one thing that closes the agent's door: another key (the line with the old one in it stops working at once)
  async newKey() {
    if (!(await ask('Make a new agent key? The line you started Monet local with stops working at once: stop it (Ctrl+C) and start it again with the new line. Anyone else who had the old line is shut out.', { yes: 'New key', danger: true }))) return false;
    try { S.state.agent = (await api('/key', 'POST', {})).agent; return true; } catch (err) { tell(err.message); return false; }
  } });
$('#logout').onclick = async (e) => { e.preventDefault(); await fetch('/api/logout', { method: 'POST' }); location.href = '/login'; };

let dialled = false;
async function start(project) {
  S.state = await api('/state');
  if (sharing) return startShared();
  if (!dialled) { dialled = true; remote.start(root, hands, S.state.mine); }
  const mine = S.state.me.username === S.state.workspace.username;
  $('#wsName').textContent = mine ? S.state.me.name : `${S.state.workspace.name} (you are looking in as ${S.state.me.username})`;
  $('#usersLink').hidden = S.state.me.role !== 'admin';
  const [hp, hn] = decodeURIComponent(location.hash.slice(1)).split('/');
  const want = project || (S.state.projects.includes(hp) ? hp : S.state.projects[0]);
  if (want) await open(want, project ? null : hn);
  else shut();
}

/** A shared study: its assembly, in Motion, at the moment the address names (#f=<frame>&c=<camera>), else its start. */
async function startShared() {
  const s = S.state.share, hash = new URLSearchParams(location.hash.slice(1));
  $('#wsName').textContent = `${s.viewer ? `${s.viewer} · ` : ''}a study of ${S.state.workspace.name}'s`;
  let cam = null;
  try { cam = hash.get('c') ? JSON.parse(hash.get('c')) : null; } catch { /* not a camera */ }
  S.room = 'motion';
  await open(s.project, s.note);
  const f = Number(hash.get('f'));
  if (Number.isFinite(f) && f > 0) timeline.go(f);
  if (cam?.p && cam?.t) viewTo({ '@camera': cam });
}

// follow the agent: when the project moves, look again
let beat = 0;
setInterval(async () => {
  if (beat++ % 4) return;      // every two seconds
  if (!S.project || document.hidden || waiting() || press || opens) return;
  try {
    const { rev } = await api(`/p/${S.project}/rev`);
    if (waiting() || opens) return;
    // the agent wrote a Note or uploaded a build: look again
    if (rev !== S.rev && !S.compare) await open(S.project, S.note);
  } catch { /* the server is away; try again */ }
}, 500);
if (!sharing) window.addEventListener('hashchange', () => { const [p, n] = decodeURIComponent(location.hash.slice(1)).split('/'); if (p && (p !== S.project || (n && n !== S.note))) open(p, n); });

// a page left open over a deploy runs the build it was loaded with. While the next one is being built, the server says
// so with how long it should take, and a note counts down to it; once it answers, the note becomes the button that
// loads it (as Adam Designer does)
let loadedCommit = null, coming = null;
const versionNow = async () => { try { return await (await fetch('/api/version', { cache: 'no-store' })).json(); } catch { return null; } };
const newer = () => document.querySelector('.newer') ?? document.body.appendChild(Object.assign(document.createElement('div'), { className: 'newer' }));
async function lookForNewer() {
  if (document.hidden || !loadedCommit || document.querySelector('.newer.ready')) return;
  const v = await versionNow();
  if (!v) return;      // away: most likely the restart itself
  if (v.commit && v.commit !== loadedCommit) {
    coming = null;
    const bar = newer();
    bar.className = 'newer ready';
    bar.innerHTML = `<span>A newer version of Monet is online (${esc(v.commit)}): this page is still ${esc(loadedCommit)}.</span>`;
    const go = document.createElement('button');
    go.textContent = 'Update'; go.onclick = () => location.reload();
    bar.append(go);
    return;
  }
  // its times are the server's clock: only the difference is used, so this page's clock may be off
  const c = v.coming;
  coming = c ? { commit: c.commit, stage: c.stage, start: Date.now() - (c.now - c.since) * 1000, ready: Date.now() + (c.since + c.expect - c.now) * 1000 } : null;
  if (!coming) document.querySelector('.newer')?.remove();
  showComing();
}
function showComing() {
  if (!coming) return;
  const left = Math.round((coming.ready - Date.now()) / 1000), done = Math.min(1, (Date.now() - coming.start) / (coming.ready - coming.start));
  const at = new Date(coming.ready).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const when = left > 90 ? `ready in about ${Math.round(left / 60)} min, around ${at}` : left > 0 ? `ready in about ${left} s` : 'ready any moment now';
  const bar = newer();
  bar.className = 'newer coming';
  bar.innerHTML = `<span>A new version of Monet is on its way (${esc(coming.commit)}), ${coming.stage === 'testing' ? 'being tested' : 'being built'}: ${when}.</span><span class="track"><i style="width:${(done * 100).toFixed(1)}%"></i></span>`;
}
setInterval(showComing, 1000);
// the build this page runs, beside the name, as in Adam Designer: a link to its source
versionNow().then((v) => {
  if (!v) return;
  loadedCommit = v.commit;
  $('#chip').innerHTML = `${esc(v.version)} · <a href="${esc(v.source)}" target="_blank" rel="noopener" title="the source: ${esc(v.license)}">${esc(v.commit)}</a>`;
  // then every twenty seconds, so the note is there soon after a push started its run; every ten while a build is on
  // its way, so the button comes soon after it does
  (function watch() { lookForNewer().finally(() => setTimeout(watch, coming ? 10_000 : 20_000)); })();
});
document.addEventListener('visibilitychange', lookForNewer);

window.monet = { S, terminal, docs, get mats() { return mats; }, get sch() { return sch; }, get pcb() { return pcb; }, get share() { return share; }, groups, cube, lookAlong, controls, get camera() { return camera; }, scene, holo, drawn, sheets, look, sketch, planes, select, pick, boxPick, goRoom,
  axes, setJoint, goHome, play, stopPlaying, timeline, partPose, lamps, setLevel, startFilm, watchFilm, get film() { return film; }, get pictures() { return pictures; }, reach, tipAt: (name) => tipAt(model(), name, S.pose),
  ghosts, snapAt, placeAt: (name) => { S.placeAt = name; showSnaps(); renderPanel(true); } };   // for looking in from the console, and from scripts/shot.mjs
resize();
ready = true;
start().catch((e) => { $('#panel').innerHTML = `<div class="card"><p class="err">${esc(e.message)}</p></div>`; });
