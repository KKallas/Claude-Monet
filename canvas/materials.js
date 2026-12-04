// The Materials room: what the parts are made of. Every part has one material (the Look card chooses it, else its
// Note's MATERIAL or MATERIALS, else the project's), and a material is a folder of files: Monet's own, read only
// (profiles/materials/<name>/, with the profile that says what it weighs), and the project's (materials/<name>/,
// kept, carried and given to the agent as the docs are). Its files now: shader.glsl, its look (surface.js says what a
// shader writes); physical properties for simulations come later, as more files in the folder.
//
// One pane of code, one of the material drawn on a ball and a block as the view draws a part (the same look.js and
// surface.js), drawn again as it is typed; what the compiler says of a line is shown under the code. What is typed
// and not saved is kept in this browser with the version it was typed over, as in the Docs room.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createLook, PLAIN } from './look.js';
import { PRELUDE, hashOf, watchErrors } from './surface.js';
import { esc } from './markdown.js';

/** A material's file as the server takes it (monet/workspace.py MATERIAL_RE). */
export const MATERIAL_RE = /^materials\/([a-z][a-z0-9_]{0,31})\/(shader\.glsl)$/;
const NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
const EMPTY = 'e3b0c44298fc1c14';      // the sha of nothing: a file that is not there yet
const SHADER = 'shader.glsl';
const START = `// What this material is, in a line: the Look card shows it.
void surface(inout Surface s) {
  s.color = base(hex(0xc9ced8));      // the colour chosen for the part in the canvas, else this one
  s.roughness = 0.5;
}
`;

/** The colour a shader gives its material (its first hex()), for a swatch; grey where it says none. */
export const ownColour = (code) => { const m = /hex\(\s*0x([0-9a-fA-F]{6})\s*\)/.exec(code ?? ''); return m ? `#${m[1].toLowerCase()}` : '#c9ced8'; };

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) ?? 'null'); } catch { return null; } },
  set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } },
};

/** The material drawn on a ball and a rounded block, as the view draws a part. */
function createPreview(canvas, onError) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor('#121620');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 5000);
  camera.up.set(0, 0, 1);
  const LOOK = new THREE.Vector3(0.5, -0.8, 0.45).normalize();      // from the front, a little to the right and above
  const hemi = new THREE.HemisphereLight(0xffffff, 0x556070, 1.1), head = new THREE.DirectionalLight(0xffffff, 1.6);
  scene.add(hemi, camera); camera.add(head);
  const look = createLook(renderer, scene, { hemi, head });
  watchErrors(renderer, onError);
  const white = (g) => { g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3)); return g; };
  const ball = new THREE.Mesh(white(new THREE.SphereGeometry(19, 96, 64)));
  ball.geometry.rotateX(Math.PI / 2);
  ball.position.set(-24, 0, 19);
  const block = new THREE.Mesh(white(new RoundedBoxGeometry(34, 34, 34, 4, 3)));
  block.position.set(24, 0, 17);
  scene.add(ball, block);
  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 0, 14);
  controls.minDistance = 15; controls.maxDistance = 600;
  let shown = null, frame = 0, sized = '';
  const draw = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { fit(); renderer.render(scene, camera); }); };
  function fit() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (sized === `${w}x${h}`) return;
    const first = !sized;
    sized = `${w}x${h}`;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (first) {      // the ball and the block fill the picture, either way round (then the person's to turn and zoom)
      const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      camera.position.copy(controls.target).addScaledVector(LOOK, Math.max(36 / half, 62 / (half * camera.aspect)));
      controls.update();
    }
  }
  controls.addEventListener('change', draw);
  new ResizeObserver(draw).observe(canvas);
  return {
    /** Draw this shader (the colour chosen in the canvas, or none). Answers the key its errors are told by. */
    show(code, color = null) {
      const key = hashOf(String(code));
      if (shown === `${key}|${color}`) { draw(); return key; }
      shown = `${key}|${color}`;
      for (const m of [ball, block]) { m.material?.dispose?.(); m.material = look.material({ shader: code, color }); }
      draw();
      return key;
    },
    draw,
  };
}

/** hooks: { project(), materials() → {name: {name, own, files, profile}}, uses(name) → part names chosen as it,
 *  call(path, method, body) → {status, data}, ask(text, opts), tell(text), notice(text), saved(): the project again } */
export function createMaterials(room, list, hooks) {
  room.innerHTML = `<div class="docs-bar">
      <span class="docs-path" id="matPath"></span><span class="docs-dirty" id="matDirty" title="changed and not saved: kept in this browser until it is" hidden>●</span>
      <input id="matNewName" placeholder="its name: brushed_steel   (Enter to start it, Esc to leave it)" spellcheck="false" hidden>
      <span class="docs-what muted" id="matWhat"></span><span class="sp"></span>
      <button id="matPrelude" title="what Monet gives every material's shader: Surface, hex(), base(), seen(), noise(), printed()">What a shader has</button>
      <button id="matNew" title="a material of the project's own, starting from this one's shader">New from this</button>
      <button id="matDelete" title="take this material out of the project (Monet local takes it out of the folder too)">Delete</button>
      <button class="primary" id="matSave" title="save (Ctrl/⌘-S)">Save</button>
    </div>
    <div class="docs-body mats-body">
      <div class="mats-code"><div class="docs-edit" id="matEdit"></div><div class="mats-errors" id="matErrors" hidden></div></div>
      <div class="mats-preview"><canvas id="matView"></canvas><div class="mats-uses muted" id="matUses"></div></div>
    </div>`;
  const $ = (s) => room.querySelector(s);
  let editor = null, loading = null, preview = null, project = null, cur = null, dirty = false, elsewhere = false, timer = 0, drawTimer = 0;
  const errors = new Map();      // key (hashOf the code) → what the compiler said
  const draftKey = (c = cur) => `monet.draft.${project}.material.${c.name}/${c.file}`;
  const path = (c = cur) => `materials/${c.name}/${c.file}`;

  async function ready() {
    if (editor) return editor;
    preview ??= createPreview($('#matView'), (key, lines) => { errors.set(key, lines); setTimeout(draw, 0); });
    loading ??= import('./editor.js').then((m) => m.makeEditor($('#matEdit'), { changed, save }))
      .catch(() => { hooks.notice('the editor could not be fetched: a plain one meanwhile'); return plainEditor($('#matEdit'), { changed, save }); });
    editor = await loading;
    return editor;
  }

  function changed(text) {
    if (!cur || cur.readonly) return;
    dirty = text !== cur.text;
    clearTimeout(timer);
    timer = setTimeout(() => store.set(draftKey(), dirty ? { text, base: cur.sha } : null), 300);
    clearTimeout(drawTimer);
    drawTimer = setTimeout(draw, 250);      // drawn again as it is typed, a moment after the last key
    bar(); drawList();
  }

  /** The open file on the ball and the block: a shader as it is in the editor, else (its profile) the material's. */
  function draw() {
    if (!cur || !preview) return;
    let code = cur.file === SHADER ? editor.text : cur.shader ?? PLAIN;
    if (!code.trim()) code = PLAIN;
    cur.key = hashOf(code);
    preview.show(errors.has(cur.key) ? PLAIN : code);      // what does not compile is drawn plain, as in the view
    showErrors();
  }

  function showErrors() {
    const lines = cur?.file === SHADER ? errors.get(cur.key) : null;
    $('#matErrors').hidden = !lines;
    $('#matErrors').innerHTML = lines ? `<b>Does not compile: the parts made of it are drawn plain until it does.</b>${lines.map((l) => `<div>${l.line ? `<span class="mono">line ${l.line}</span> ` : ''}${esc(l.text)}</div>`).join('')}` : '';
  }

  function bar() {
    $('#matPath').textContent = !cur ? '' : cur.prelude ? 'What a shader has' : cur.own ? path() : `${cur.name}/${cur.file}`;
    $('#matDirty').hidden = !dirty;
    $('#matWhat').textContent = !cur ? '' : cur.prelude ? '🔒 Monet\'s own: put before every material\'s shader'
      : !cur.own ? '🔒 Monet\'s own material: read only (New from this makes one of the project\'s from it)'
      : cur.missing ? 'not saved yet' : elsewhere ? 'changed elsewhere meanwhile: Save asks which to keep'
      : 'the project\'s own: carried with it, and in the folder';
    $('#matSave').disabled = !cur || cur.readonly || !dirty;
    $('#matDelete').hidden = !cur || !cur.own || cur.missing;
    $('#matNew').hidden = !cur || cur.prelude;
    const uses = cur && !cur.prelude ? hooks.uses(cur.name) : [];
    $('#matUses').textContent = !cur || cur.prelude ? '' : uses.length ? `chosen for ${uses.join(', ')}` : 'chosen for no part yet (the Look card beside a part chooses)';
  }

  function drawList() {
    if (!project) { list.innerHTML = '<p class="muted">no project open</p>'; return; }
    const all = Object.entries(hooks.materials());
    const row = ([name, m]) => {
      const on = cur && !cur.prelude && cur.name === name;
      const unsaved = (on && dirty) || (!on && m.own && store.get(`monet.draft.${project}.material.${name}/${SHADER}`));
      const files = on ? [SHADER, ...(m.profile ? ['profile.json'] : [])].map((f) => `<button class="docs-file mats-file${cur.file === f ? ' on' : ''}" data-name="${esc(name)}" data-file="${f}">${esc(f)}</button>`).join('') : '';
      return `<button class="docs-file${on ? ' on' : ''}" data-name="${esc(name)}" title="${esc(m.own ? `materials/${name}/` : `Monet's ${name}`)}"><span class="swatch" style="background:${ownColour(m.files?.[SHADER])}"></span>${esc(m.name ?? name)}${m.own || m.name === name ? '' : ` <span class="muted">${esc(name)}</span>`}${unsaved ? ' <span class="docs-dirty">●</span>' : ''}</button>${files}`;
    };
    const own = all.filter(([, m]) => m.own), monet = all.filter(([, m]) => !m.own);
    const fresh = cur?.missing && !own.some(([n]) => n === cur.name) ? row([cur.name, { name: cur.name, own: true, files: { [SHADER]: editor?.text } }]) : '';
    list.innerHTML = `<div class="docs-group">This project</div>${own.map(row).join('')}${fresh}${own.length || fresh ? '' : '<p class="muted mats-none">none of its own yet: New from this, beside any material</p>'}
      <div class="docs-group">🔒 Monet</div>${monet.map(row).join('')}`;
    list.querySelectorAll('.docs-file').forEach((b) => { b.onclick = () => openFile(b.dataset.name, b.dataset.file ?? SHADER); });
  }

  /** A material's file: {text, sha, readonly, own, shader}. Monet's come with the project; the project's are read
   *  again (with the sha a save is sent with). */
  async function fetchFile(name, file) {
    const m = hooks.materials()[name];
    if (!m) throw new Error(`there is no material ${name}`);
    if (file === 'profile.json') return { text: `${JSON.stringify(m.profile ?? {}, null, 1)}\n`, sha: '', readonly: true, own: false, shader: m.files?.[SHADER] };
    if (!m.own) return { text: m.files?.[SHADER] ?? '', sha: '', readonly: true, own: false };
    const r = await hooks.call(`/p/${project}/doc/${path({ name, file })}`);
    if (r.status === 404) return { text: '', sha: EMPTY, own: true, missing: true };
    if (r.status !== 200) throw new Error(r.data.error);
    return { text: r.data.text, sha: r.data.sha, own: true };
  }

  async function openFile(name, file = SHADER) {
    await ready();
    if (cur?.missing && cur.name === name) return true;      // a new one, not saved yet: it is the one open
    if (hooks.project() !== project) project = hooks.project();
    let got;
    try { got = await fetchFile(name, file); } catch (e) { hooks.tell(e.message); return false; }
    put({ name, file, ...got });
    return true;
  }

  /** Put a file in the editor, with what this browser kept of it unsaved. */
  function put(next, startText = null) {
    cur = next;
    elsewhere = false;
    const draft = cur.readonly ? null : store.get(draftKey());
    const text = startText ?? (draft && draft.text !== cur.text ? draft.text : cur.text);
    if (draft && !startText && draft.base !== cur.sha) { elsewhere = true; cur.sha = draft.base; }
    dirty = text !== cur.text;
    editor.set(text, cur.file === SHADER || cur.prelude ? 'glsl' : 'py', !!cur.readonly);
    bar(); drawList(); draw();
    if (draft && !startText && draft.text !== cur.text) hooks.notice('what you typed and did not save is back');
  }

  async function save() {
    if (!cur || cur.readonly || !dirty) return;
    const text = editor.text, at = { ...cur };
    const send = (was) => hooks.call(`/p/${project}/doc/${path(at)}`, 'PUT', { text, was });
    let r = await send(at.sha);
    if (r.status === 409 && r.data.current) {
      const keep = await hooks.ask(`${path(at)} was changed meanwhile (by your agent, or in another window). Keep yours and write over that, or take that one and drop yours?`,
        { yes: 'Keep mine', no: 'Take that one', danger: true });
      if (!keep) {
        store.set(draftKey(at), null);
        put({ ...at, text: r.data.current.text, sha: r.data.current.sha, missing: false });
        return;
      }
      r = await send(r.data.current.sha);
    }
    if (r.status !== 200) { hooks.tell(r.data.error ?? `not saved (${r.status})`); return; }
    store.set(draftKey(at), null);
    if (cur?.name === at.name && cur.file === at.file) {
      cur = { ...cur, text, sha: r.data.sha ?? cur.sha, missing: false };
      dirty = editor.text !== text; elsewhere = false;
    }
    hooks.notice(`${path(at)} saved: the parts made of it are drawn by it now`);
    await hooks.saved();
    bar(); drawList();
  }

  async function remove() {
    if (!cur || !cur.own || cur.missing) return;
    const uses = hooks.uses(cur.name);
    if (!(await hooks.ask(`Take the material ${cur.name} out of the project?${uses.length ? ` ${uses.join(', ')} ${uses.length > 1 ? 'are' : 'is'} chosen as it: they go back to what their Note says they are made of.` : ''} Monet local takes it out of the folder too.`, { yes: 'Delete', danger: true }))) return;
    const r = await hooks.call(`/p/${project}/doc/${path()}`, 'PUT', { text: '', was: cur.sha });
    if (r.status !== 200) { hooks.tell(r.data.error ?? `not deleted (${r.status})`); return; }
    store.set(draftKey(), null);
    hooks.notice(`the material ${cur.name} deleted`);
    cur = null; dirty = false;
    await hooks.saved();
    await openFile('pla');
  }

  function startNew() {
    if (!cur || cur.prelude) return;
    const input = $('#matNewName'), from = cur.file === SHADER ? editor.text : cur.shader ?? START;
    input.hidden = false; $('#matPath').hidden = true;
    input.value = '';
    input.focus();
    const done = () => { input.hidden = true; $('#matPath').hidden = false; };
    input.onkeydown = async (e) => {
      if (e.key === 'Escape') return done();
      if (e.key !== 'Enter') return;
      const name = input.value.trim().toLowerCase().replace(/[\s-]+/g, '_');
      if (!NAME_RE.test(name)) { hooks.notice('a name of lowercase letters, digits and _, starting with a letter (brushed_steel)'); return; }
      if (hooks.materials()[name]) { hooks.notice(`there is a material ${name} already`); return; }
      done();
      put({ name, file: SHADER, text: '', sha: EMPTY, own: true, missing: true }, from.trim() ? from : START);
      hooks.notice(`${name}: a start from what was open. Save makes it the project's`);
    };
    input.onblur = done;
  }

  $('#matSave').onclick = save;
  $('#matDelete').onclick = remove;
  $('#matNew').onclick = startNew;
  $('#matPrelude').onclick = async () => { await ready(); cur = { prelude: true, file: 'prelude', readonly: true, name: '' }; dirty = false; editor.set(PRELUDE, 'glsl', true); bar(); drawList(); showErrors(); };

  return {
    /** The room is shown: the list, and the material open before (else the project's own first, else PLA). */
    async show() {
      await ready();
      const was = project;
      project = hooks.project();
      if (!cur || was !== project) {
        cur = null; dirty = false;
        const all = hooks.materials(), first = Object.keys(all).find((k) => all[k].own) ?? (all.pla ? 'pla' : Object.keys(all)[0]);
        if (first) await openFile(first);
      } else { bar(); drawList(); draw(); }
      editor.focus();
    },
    /** Open a material by name (the Look card's Open, the agent's goto): false when there is none. */
    open(name) {
      if (!hooks.materials()[name]) return false;
      openFile(name);
      return true;
    },
    /** The project changed on the server: the list again, and the open file if nothing of it is unsaved here. */
    async poll() {
      if (room.classList.contains('away')) return;
      if (hooks.project() !== project) { cur = null; dirty = false; return this.show(); }
      drawList();
      if (!cur || cur.readonly || cur.prelude) return;
      let got;
      try { got = await fetchFile(cur.name, cur.file); } catch { return; }
      if (got.sha === cur.sha || (cur.missing && got.missing)) return;
      if (dirty) { elsewhere = true; bar(); return; }
      put({ ...cur, ...got });
      hooks.notice(`${path()} changed (by your agent, or in another window): shown as it is now`);
    },
    /** What the view's compiler said of a shader (by hashOf its code). */
    broken(key, lines) { errors.set(key, lines); showErrors(); },
    get dirty() { return dirty; },
    get editor() { return editor; },
  };
}

/** A plain textarea with the editor's face, for when the editor cannot be fetched (offline, the CDN away). */
function plainEditor(parent, hooks) {
  const ta = parent.appendChild(Object.assign(document.createElement('textarea'), { className: 'docs-plain', spellcheck: false }));
  ta.oninput = () => hooks.changed?.(ta.value);
  ta.onkeydown = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); hooks.save?.(); } };
  return { get text() { return ta.value; }, set(text, _k, readonly) { ta.value = text; ta.readOnly = !!readonly; ta.scrollTop = 0; }, focus() { ta.focus(); } };
}
