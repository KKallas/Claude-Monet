// The terminal of the canvas: a panel along the bottom of the view that talks to Monet local on this very computer
// (skill/monet/scripts/local.py), which runs the person's own agent (claude, codex) or a shell in the project's folder.
//
// The line goes from this page straight to 127.0.0.1: the server is not in between and never sees a byte of it. Monet
// local answers only a page of the Monet it is linked to, and only with a token it knows. This page makes one, keeps it
// in this browser and puts it in the one line it gives the person to start Monet local with (--pair: it goes from the
// page to the person's own terminal by their hand, never to the server). The page picks what runs by name, from Monet
// local's own list; it sends keys, never a command line. Monet local also says how much of the Claude plan is used (the
// bars at the top: session, week, a model's week), from what Claude Code knows on that computer. A file given here
// (dropped on the panel, a picture pasted, or picked with Attach) goes the same way to Monet local, which keeps it in the
// project's folder (attachments/) and pastes its path into what runs, as a terminal does with a file dropped on it. What is typed here is the person; the agent it starts reaches Monet through the agent's door,
// like any other.
//
// Whether the agent works, asks the person something, or is done and waits for them (Kaspar, 2026-12-04, as Adam
// Designer has it): a band over the terminal, the panel's frame and the tabs' lamps in its colour, and the Terminal
// button in the header, the panel open or not. Monet local says it on a line of its own that only listens (run: watch),
// dialled once this browser has reached Monet local; the words are agentstate.js.

import { AGENTS, bandOf, urgent } from './agentstate.js';

const KEEP = 'monet.local', PORTS = [47821, 47822, 47823, 47824],      // where Monet local listens: the first that was free (local.py)
   NAMES = { log: 'Activity', claude: 'Claude Code', codex: 'Codex', shell: 'Shell' };
const LINK = /#local=(\d{2,5})\.([A-Za-z0-9_-]{16,})\s*$/;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function paired(text) {
  const m = LINK.exec(text);
  if (!m) return null;
  const pair = { port: Number(m[1]), token: m[2] };
  try { localStorage.setItem(KEEP, JSON.stringify(pair)); } catch { /* kept for this visit only */ }
  return pair;
}
let pair = null;
try { pair = JSON.parse(localStorage.getItem(KEEP)); } catch { /* none */ }
if (!pair?.token) {      // this browser's own, made once: it is in the line the person starts Monet local with
  pair = { port: PORTS[0], token: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') };
  try { localStorage.setItem(KEEP, JSON.stringify(pair)); } catch { /* kept for this visit only */ }
}
// the link Monet local printed, opened: taken before the canvas reads the fragment as a project, and gone from the address
const came = paired(location.hash);
if (came) { pair = came; history.replaceState(null, '', location.pathname + location.search); }

/** hooks: { mine(): is this my own workspace, project(): the one the canvas shows, link(): my agent link,
 *  newKey(): make another agent key (asks first), true when it was made, height(px): how much of the view the
 *  open panel covers (0 when shut) } */
export function createTerminal(view, button, hooks) {
  const root = document.createElement('div');
  root.className = 'term';
  root.hidden = true;
  root.innerHTML = `<div class="term-grip" title="drag: how tall the terminal is"></div>
    <div class="term-bar"><span class="term-tabs"></span><span class="term-where"></span><span class="sp"></span><span class="term-usage"></span>
      <span class="term-size" title="how big the terminal's letters are (kept in this browser)"><button data-term="smaller">A−</button><b></b><button data-term="bigger">A+</button></span>
      <button data-term="attach" title="give the agent a file: a screenshot, a drawing, a PDF. It is kept in the project's folder (attachments/) and its path is put where you type. Or drop files here, or paste a picture" hidden>📎 Attach</button>
      <input type="file" class="term-file" multiple hidden>
      <button data-term="key" title="another agent key: the line with the old one in it stops working, for you and for anyone who got hold of it" hidden>New key</button>
      <button data-term="end" title="end what runs here (it keeps running when this panel is only closed)" hidden>End</button>
      <button data-term="close" title="close the panel: what runs in it runs on">×</button></div>
    <div class="term-band" role="status" hidden><b></b><span></span></div>
    <div class="term-body"><div class="term-x"></div><div class="term-help" hidden></div></div>`;
  let at = view;      // where the panel lies: along the bottom of the view, or of the Docs or Materials room over it (place())
  view.append(root);
  const $ = (q) => root.querySelector(q);
  const enc = new TextEncoder();
  let term = null, fit = null, ws = null, run = 'log', about = null, greeted = false, over = false, h = 320, again = 0, font = 14;
  let settling = 0;      // the letters' size changing: the panel is fitted to them once they settle (redraw)
  let told = null, oldLocal = false, ear = null, earAgain = 0, earTries = 0;      // the watch line: what Monet local says of the agents
  let met = false;      // this browser has reached Monet local: only then is it listened to with the panel closed
  try { h = Number(localStorage.getItem('monet.term.h')) || h; run = localStorage.getItem('monet.term.run') || run; font = Number(localStorage.getItem('monet.term.font')) || font; met = !!localStorage.getItem('monet.term.met'); } catch { /* defaults */ }
  let agent = AGENTS.includes(run) ? run : 'claude';      // whose state the band shows: the agent's tab in view, else the one seen last
  const FONTS = [10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28];
  /** The letters a size bigger or smaller (or as kept): what fits in the panel follows, and what runs is told. */
  function letters(step = 0) {
    const i = FONTS.findIndex((f) => f >= font);
    font = FONTS[Math.max(0, Math.min(FONTS.length - 1, (i < 0 ? FONTS.length - 1 : i) + step))];
    try { localStorage.setItem('monet.term.font', String(font)); } catch { /* not kept */ }
    $('.term-size b').textContent = font;
    if (!term) return;
    term.options.fontSize = font;
    clearTimeout(settling);
    settling = setTimeout(redraw, 300);
  }
  /** The letters settled: a program draws what it shows again at the new width when it is told the new size (Claude
   *  Code redraws its whole screen), but what it wrote before stays broken at the old width, and xterm can only wrap
   *  it again, which breaks boxes and drawings. So what it wrote is cleared first and the program draws it anew (as
   *  Ctrl+L would). Monet local's own lines (the log) are plain lines that wrap well: they are kept. */
  function redraw() {
    const d = root.hidden ? null : fit.proposeDimensions();
    if (!d || (d.cols === term.cols && d.rows === term.rows)) return;      // hidden, or the same size: nothing is drawn again
    if (run !== 'log' && greeted) {      // cleared, then the size told (in fit): what the program draws comes after
      term.clear();
      term.write('\x1b[2J\x1b[H');
    }
    try { fit.fit(); } catch { /* not laid out */ }
  }

  async function xterm() {
    if (term) return;
    document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'https://cdn.jsdelivr.net/npm/@xterm/xterm@6.0.0/css/xterm.css' }));
    const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
    term = new Terminal({ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: font, cursorBlink: true, scrollback: 5000,
      allowProposedApi: true, theme: { background: '#00000000', foreground: '#b6ffd0', cursor: '#5ef6ff', cursorAccent: '#06110c', selectionBackground: '#1f5a48', green: '#5dff9b', brightGreen: '#8dffb8', yellow: '#ffd75e', brightYellow: '#ffe58a', red: '#ff6b81', brightRed: '#ff8fa0', cyan: '#5ef6ff', brightCyan: '#9dfaff', blue: '#6fb1ff', magenta: '#ff7ad9', brightBlack: '#5b8a72' },
      allowTransparency: true });
    fit = new FitAddon();
    term.loadAddon(fit);
    term.open($('.term-x'));
    const send = (text) => { if (ws?.readyState === WebSocket.OPEN && greeted && run !== 'log') ws.send(enc.encode(text)); };
    term.onData(send);
    term.onBinary((d) => { if (ws?.readyState === WebSocket.OPEN && greeted && run !== 'log') ws.send(Uint8Array.from(d, (c) => c.charCodeAt(0))); });
    term.onResize(({ cols, rows }) => { if (ws?.readyState === WebSocket.OPEN && greeted) ws.send(JSON.stringify({ t: 'resize', cols, rows })); });
    new ResizeObserver(() => { if (!root.hidden) try { fit.fit(); } catch { /* not laid out yet */ } }).observe($('.term-body'));
  }

  function tabs() {
    const agents = told?.agents ?? {};
    const can = about?.runs ?? ['claude', 'codex', 'shell'], live = new Set([...(about?.running ?? []), ...AGENTS.filter((n) => (agents[n]?.state ?? 'off') !== 'off')]);
    const lamp = (n) => (agents[n]?.state && agents[n].state !== 'off' ? ` data-state="${agents[n].state}"` : '');
    $('.term-tabs').innerHTML = ['log', ...can].map((n) => `<button data-run="${n}" class="${n === run ? 'on' : ''}" title="${n === 'log' ? 'what Monet local is doing on your computer: the same lines it says in your own terminal' : `${NAMES[n]} in the project's folder on this computer`}">${NAMES[n]}${live.has(n) ? ` <i${lamp(n)}>●</i>` : ''}</button>`).join('');
    $('.term-where').textContent = about ? `${about.project} · ${about.folder}` : '';
    $('.term-where').classList.toggle('warn', !!about && !!hooks.project() && about.project !== hooks.project());
    $('.term-where').title = about && hooks.project() && about.project !== hooks.project() ? `Monet local works on ${about.project}; the canvas shows ${hooks.project()}` : '';
    $('[data-term="end"]').hidden = !(greeted && run !== 'log');
    $('[data-term="attach"]').hidden = !(greeted && run !== 'log');
    $('[data-term="key"]').hidden = !hooks.mine();
  }

  /** The one line that starts everything on the person's computer: this server's script, their agent link, the project
   *  on screen, and this browser's token. */
  function line() {
    const link = hooks.link();
    return link ? `uv run ${location.origin}/start.py ${link} ${hooks.project() || '<project>'} --pair=${pair.token}` : '';
  }

  function help(why) {
    const box = $('.term-help');
    box.hidden = !why;
    $('.term-x').style.visibility = why ? 'hidden' : '';
    if (!why) return;
    if (why === 'none') { box.innerHTML = `<h3>${NAMES[run]} is not installed on this computer.</h3><p>Choose another above.</p>`; return; }
    const cmd = line();
    box.innerHTML = `<h3>${hooks.project() ? `Work on ${esc(hooks.project())} on this computer` : 'Open a project first'}</h3>
      ${!hooks.mine() ? '<p>Only the person whose workspace this is can start their agent here.</p>' : `
      <p>Paste this one line into a terminal on this computer and leave it running:</p>
      <div class="term-cmd"><pre>${esc(cmd)}</pre><button data-term="copy">Copy</button></div>
      <p class="term-wait"><i></i>looking for it on this computer… this panel comes alive by itself when it runs.</p>
      <p class="muted">It keeps the project's files in <code>~/monet/${esc(hooks.project() || '…')}</code>, builds them there as they change, and shows here what it does.
        It needs <a href="https://docs.astral.sh/uv/getting-started/installation/" target="_blank" rel="noopener">uv</a>.
        The line holds your agent key: it is a password, and whoever has it can work in your workspace as your agent until you press <b>New key</b> above.
        It cannot change or remove a check, acknowledge a load check, or delete. This page talks to your computer directly; nothing of the terminal goes through ${esc(location.host)}.
        ${why === 'token' ? '<br><b>Monet local runs here but was started for another browser: stop it (Ctrl+C) and start it with this line.</b>' : ''}
        ${why === 'key' ? '<br><b>The key is new: stop Monet local (Ctrl+C) and start it with this line.</b>' : ''}</p>`}`;
  }

  /** The Claude plan's usage, as Monet local reads it from what Claude Code knows on this computer (usage.py): the
   *  session, the week, a model's own week. A figure older than half an hour is shown faded, with how old it is. */
  function plan(bars) {
    const box = $('.term-usage'), now = Date.now() / 1000;
    const when = (t) => { const d = new Date(t * 1000); return d.toLocaleString([], { weekday: d.toDateString() === new Date().toDateString() ? undefined : 'short', hour: '2-digit', minute: '2-digit' }); };
    const ago = (t) => { const m = Math.round((now - t) / 60); return m < 2 ? 'just now' : m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
    box.innerHTML = Object.values(bars ?? {}).map((b) => {
      const pct = Math.min(100, Math.max(0, b.pct)), level = pct >= 90 ? 'hot' : pct >= 70 ? 'warm' : '';
      const old = now - b.at > 1800;
      return `<span class="use ${level} ${old ? 'old' : ''}" title="${esc(b.label)}: ${Math.round(pct)} % used, resets ${esc(when(b.resets))}
as of ${esc(ago(b.at))}${old ? ' (it is new after a reply of Claude Code in this panel, or /usage in any Claude Code)' : ''}"><b>${esc(b.label)}</b><i><s style="width:${pct.toFixed(1)}%"></s></i>${Math.round(pct)}%</span>`;
    }).join('');
  }

  // -- whether the agent works, asks or is done: Monet local's watch line, the band, the frame, the button --
  function listen() {
    clearTimeout(earAgain);
    if (!met || ear) return;
    const ports = [...new Set([pair.port, ...PORTS])], port = ports[earTries % ports.length];
    const s = new WebSocket(`ws://127.0.0.1:${port}`);
    ear = s;
    let greeted = false;
    s.onopen = () => s.send(JSON.stringify({ token: pair.token, run: 'watch' }));
    s.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'hello') { greeted = true; earTries = 0; oldLocal = m.run !== 'watch'; }
      else if (m.t === 'agents') { told = { agents: m.agents ?? {} }; drawState(); }
    };
    s.onclose = () => {
      if (ear !== s) return;
      ear = null;
      if (told) { told = null; drawState(); }      // what it said last is not so for ever
      if (!greeted) earTries++;
      // a Monet local from before this says nothing here: asked again now and then, in case a newer one is started
      earAgain = setTimeout(listen, oldLocal ? 30_000 : greeted ? 1500 : earTries % PORTS.length ? 300 : 10_000);
    };
  }
  /** The main line has just reached Monet local on this port: listen there now, if not already. */
  function found(port) {
    if (!met) { met = true; try { localStorage.setItem('monet.term.met', '1'); } catch { /* this visit only */ } }
    if (told || ear?.readyState === WebSocket.OPEN) return;
    const s = ear; ear = null; s?.close();
    pair.port = port; earTries = 0; oldLocal = false;
    listen();
  }

  let drawn = '', lamps = '';
  /** Drawn when Monet local says something new, and once a second for the time that runs. */
  function drawState() {
    const now = Date.now() / 1000, agents = told?.agents ?? {};
    const most = urgent(agents);
    if (most) button.dataset.state = most; else delete button.dataset.state;
    button.title = BUTTON + (most ? ` · ${most === 'asks' ? 'your agent needs your answer' : most === 'done' ? 'your agent is done: your turn' : 'your agent is working'}` : '');
    const lit = AGENTS.map((n) => agents[n]?.state ?? '').join();
    if (lit !== lamps) { lamps = lit; tabs(); }
    const band = bandOf(agents[agent], now), el = $('.term-band');
    el.hidden = !told;
    root.dataset.state = band?.state ?? '';
    const next = `${agent} ${band?.state} ${!!told}`;
    if (next !== drawn) {
      drawn = next;
      el.className = `term-band ${band?.state ?? ''}`;
      el.firstElementChild.textContent = band ? `${band.mark ? `${band.mark} ` : ''}${band.words}` : `${NAMES[agent]} is not running`;
      el.title = band?.state === 'done' ? 'a key typed in it, and it is Ready again' : '';
    }
    const small = band?.small ?? '';
    if (el.lastElementChild.textContent !== small) el.lastElementChild.textContent = small;
  }
  const BUTTON = button.title;
  setInterval(drawState, 1000);
  listen();

  function hangUp() {
    clearTimeout(again);
    const old = ws;
    ws = null; greeted = false; over = false;
    if (old) { old.onclose = null; old.close(); }
  }

  let tryPort = 0;      // which of the ports is asked next, while none has answered
  function dial() {
    hangUp();
    tabs();
    const ports = [...new Set([pair.port, ...PORTS])], port = ports[tryPort % ports.length];
    const s = new WebSocket(`ws://127.0.0.1:${port}`);
    s.binaryType = 'arraybuffer';
    ws = s;
    s.onopen = () => s.send(JSON.stringify({ token: pair.token, run, cols: term.cols, rows: term.rows }));
    s.onmessage = (e) => {
      if (typeof e.data !== 'string') return term.write(new Uint8Array(e.data));
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'hello') {
        about = m;
        if (m.run === null) { tabs(); return help('none'); }
        greeted = true;
        if (pair.port !== port) { pair.port = port; try { localStorage.setItem(KEEP, JSON.stringify(pair)); } catch { /* not kept */ } }
        found(port);
        tryPort = 0;
        help(null);
        term.reset();
        try { fit.fit(); } catch { /* hidden */ }
        s.send(JSON.stringify({ t: 'resize', cols: term.cols, rows: term.rows }));
        if (m.run !== 'log') about.running = [...new Set([...(about.running ?? []), m.run])];
        tabs();
        term.focus();
      } else if (m.t === 'attached') {      // kept in the folder, its path pasted where one types
        if (m.error) term.write(`\r\n\x1b[31m${m.error}\x1b[0m\r\n`);
        term.focus();
      } else if (m.t === 'usage') {
        plan(m.bars);
      } else if (m.t === 'exit') {
        term.write(`\r\n\x1b[2m${NAMES[run]} ended${m.code ? ` (${m.code})` : ''}. Press Enter to start it again.\x1b[0m\r\n`);
        about.running = (about.running ?? []).filter((n) => n !== run);
        greeted = false; over = true;      // it ended, and said so: the line closing after it is no news
        tabs();
        const once = term.onKey(({ domEvent }) => { if (domEvent.key === 'Enter') { once.dispose(); dial(); } });
      }
    };
    s.onclose = (e) => {
      if (ws !== s) return;
      ws = null;
      if (over) return;
      if (!greeted && about?.run !== null) { help(e.code === 4003 ? 'token' : 'away'); tryPort++; if (!root.hidden) again = setTimeout(dial, tryPort % 4 ? 300 : 2500); }      // not there yet: look again
      else if (e.code !== 1000) { term.write('\r\n\x1b[2mMonet local went away: looking for it…\x1b[0m\r\n'); again = setTimeout(dial, 2500); }
      greeted = false;
      tabs();
    };
  }

  const MAX = 30_000_000;      // bytes of one file: as Monet local takes (local.py MAX_ATTACH)
  /** Files given to what runs: sent to Monet local on this computer, which keeps them and pastes their paths. */
  async function attach(files) {
    files = [...(files ?? [])].filter((f) => f.size || f.type);
    if (!files.length) return;
    if (!(ws?.readyState === WebSocket.OPEN && greeted && run !== 'log')) {
      term?.write(`\r\n\x1b[33mOpen Claude Code (or another tab above) to give it files.\x1b[0m\r\n`);
      return;
    }
    for (const f of files) {
      if (f.size > MAX) { term.write(`\r\n\x1b[31m${f.name}: a file given here is at most ${MAX / 1e6} MB\x1b[0m\r\n`); continue; }
      const bytes = new Uint8Array(await f.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      // a picture pasted has no name of its own: when it was taken is one
      const name = f.name && f.name !== 'image.png' ? f.name : `screenshot-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
      ws.send(JSON.stringify({ t: 'file', name, data: btoa(bin) }));
    }
  }
  root.addEventListener('dragover', (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    e.preventDefault();
    root.classList.add('dropping');
  });
  root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) root.classList.remove('dropping'); });
  root.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    root.classList.remove('dropping');
    attach(e.dataTransfer.files);
  });
  // a picture on the clipboard (a screenshot) pasted into the terminal: given as a file; text is typed as ever
  root.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return;
    e.preventDefault(); e.stopPropagation();
    attach(files);
  }, true);
  $('.term-file').addEventListener('change', (e) => { attach(e.target.files); e.target.value = ''; });

  function poke() { if (ws?.readyState === WebSocket.OPEN && greeted) ws.send(JSON.stringify({ t: 'poke' })); }

  function size(next) {
    h = Math.round(Math.max(120, Math.min((at.clientHeight || view.clientHeight || innerHeight) - 80, next)));
    root.style.height = `${h}px`;
    at.style.setProperty('--term-h', root.hidden ? '0px' : `${h}px`);
    hooks.height?.(root.hidden || at !== view ? 0 : h);      // the view draws its picture for what the panel leaves of it
  }

  async function show(on) {
    root.hidden = !on;
    button.classList.toggle('on', on);
    at.classList.toggle('termed', on);
    size(h);
    if (!on) return;      // closed: the line stays, so what runs is still heard; opening again shows it at once
    await xterm();
    try { fit.fit(); } catch { /* not laid out yet */ }
    if (!ws || !greeted) dial(); else term.focus();
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.run) { run = b.dataset.run; if (AGENTS.includes(run)) { agent = run; drawState(); } try { localStorage.setItem('monet.term.run', run); } catch { /* not kept */ } about = about && { ...about, run: undefined }; dial(); }
    else if (b.dataset.term === 'close') show(false);
    else if (b.dataset.term === 'end' && ws && greeted) ws.send(JSON.stringify({ t: 'end' }));
    else if (b.dataset.term === 'attach') $('.term-file').click();
    else if (b.dataset.term === 'smaller' || b.dataset.term === 'bigger') letters(b.dataset.term === 'bigger' ? 1 : -1);
    else if (b.dataset.term === 'key') hooks.newKey().then((made) => { if (made) { hangUp(); about = null; tabs(); help('key'); } });
    else if (b.dataset.term === 'copy') navigator.clipboard?.writeText(line()).then(() => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); });
  });
  $('.term-grip').addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const y0 = e.clientY, h0 = h, g = e.currentTarget;
    g.setPointerCapture(e.pointerId);
    document.body.classList.add('row-resizing');
    g.onpointermove = (m) => size(h0 + y0 - m.clientY);
    g.onpointerup = g.onpointercancel = () => {
      g.onpointermove = g.onpointerup = g.onpointercancel = null;
      document.body.classList.remove('row-resizing');
      try { localStorage.setItem('monet.term.h', String(h)); } catch { /* not kept */ }
    };
  });
  letters();
  button.onclick = () => show(root.hidden);
  if (came) show(true);      // the link was just opened: here is what it is for

  /** The panel along the bottom of another place (the Docs or Materials room lies over the view and hides it), or back
   *  in the view: the same panel, what runs in it running on. */
  function place(host = view) {
    if (host === at) return;
    at.classList.remove('termed'); at.style.removeProperty('--term-h');
    if (at === view) hooks.height?.(0);
    at = host;
    at.append(root);
    at.classList.toggle('termed', !root.hidden);
    size(h);
    if (!root.hidden && fit) try { fit.fit(); } catch { /* not laid out yet */ }
  }

  return { show, poke, place, open: () => !root.hidden, state: () => ({ open: !root.hidden, paired: !!pair, connected: greeted, run, about }) };
}
