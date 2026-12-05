// The Docs room's editor: CodeMirror 6, from the CDN by the import map (index.html), loaded only when the room is first
// opened. Markdown is drawn as it reads, as a word processor does, the one view of a doc (there is no Read beside it):
// headings large, bold bold, `- ` a bullet, `- [ ] ` a box to tick, code in a box, a table as a table (markdown.js
// draws it), an https picture as the picture, and the marks themselves (#, **, `, [](…), >, ```) hidden except where
// the cursor is on them in the focused editor, so typing proper Markdown turns into its format at once and what is
// saved is still plain Markdown, mark for mark. The toolbar's commands (format()) write those same marks. Python and a material's GLSL (as C, which it nearly is) are coloured.
// The letters' size is the CSS variable --docs-font on a parent (docs.js keeps it, A−/A+).
import { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine, highlightActiveLineGutter, placeholder, Decoration, ViewPlugin, WidgetType } from '@codemirror/view';
import { EditorState, EditorSelection, Prec, StateField, StateEffect } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from '@codemirror/commands';
import { syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, syntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { cpp } from '@codemirror/lang-cpp';
import { tags as t } from '@lezer/highlight';
import { markdown as html } from './markdown.js';

const MONO = "'Share Tech Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const SIZE = 'var(--docs-font, 14px)';

// Markdown as it reads: the marks (#, **, `, list bullets) are processingInstruction, dimmed where they show
const prose = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.9em', fontWeight: '700', color: 'var(--text-bright)' },
  { tag: t.heading2, fontSize: '1.5em', fontWeight: '700', color: 'var(--text-bright)' },
  { tag: t.heading3, fontSize: '1.25em', fontWeight: '700', color: 'var(--text-bright)' },
  { tag: [t.heading4, t.heading5, t.heading6], fontSize: '1.08em', fontWeight: '700', color: 'var(--text-bright)' },
  { tag: t.strong, fontWeight: '700', color: 'var(--text-bright)' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--accent)' },
  { tag: t.monospace, fontFamily: MONO, color: 'var(--yellow, #ffd23f)' },
  { tag: t.quote, color: 'var(--text-muted)' },
  { tag: [t.processingInstruction, t.contentSeparator, t.labelName], color: 'var(--text-muted)', opacity: '0.7' },
  { tag: t.atom, color: 'var(--accent)' },
]);
// Python, in the skin's colours
const code = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword], color: 'var(--accent)' },
  { tag: [t.string, t.special(t.string)], color: '#9cc7a4' },
  { tag: [t.number, t.bool, t.null], color: 'var(--yellow, #ffd23f)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--text-muted)', fontStyle: 'italic' },
  { tag: [t.function(t.definition(t.variableName)), t.definition(t.className)], color: 'var(--text-bright)', fontWeight: '700' },
  { tag: [t.className, t.typeName], color: '#c9a3d0' },
  { tag: t.docString, color: '#b8cf94' },
]);

const skin = EditorView.theme({
  '&': { height: '100%', color: 'var(--text)', backgroundColor: 'transparent', fontSize: SIZE },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.6', overflow: 'auto' },
  '.cm-content': { caretColor: 'var(--accent)', padding: '14px 0 40vh' },
  '.cm-line': { padding: '0 22px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'rgba(94, 246, 255, .22) !important' },
  '.cm-activeLine': { backgroundColor: 'rgba(94, 246, 255, .045)' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--text-muted)', border: 'none', fontFamily: MONO },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--accent)' },
  '.cm-matchingBracket': { outline: '1px solid var(--border-strong)', backgroundColor: 'transparent' },
  '.cm-placeholder': { color: 'var(--text-muted)' },
}, { dark: true });

/** The backgrounds that draw a code block's frame on one of its lines: the fill and the sides, and the top or bottom edge. */
function frame(...edges) {
  const line = 'linear-gradient(var(--border), var(--border))', at = { top: '40px 0', bottom: '40px 100%' };
  const layers = [...edges.map((e) => [line, 'calc(100% - 80px) 1px', at[e]]), [line, '1px 100%', '40px 0'], [line, '1px 100%', 'calc(100% - 40px) 0'],
    ['linear-gradient(var(--bg-surface), var(--bg-surface))', 'calc(100% - 80px) 100%', '40px 0']];
  return { backgroundImage: layers.map((l) => l[0]).join(', '), backgroundSize: layers.map((l) => l[1]).join(', '), backgroundPosition: layers.map((l) => l[2]).join(', '), backgroundRepeat: 'no-repeat' };
}

// A page of prose: one column in the middle, as a word processor's page is, and what the live marks draw
const page = EditorView.theme({
  '.cm-content': { maxWidth: '880px', margin: '0 auto', padding: '28px 0 40vh' },
  '.cm-content > .cm-line': { padding: '0 40px' },
  '.cm-line.cm-md-h1, .cm-line.cm-md-h2': { paddingTop: '.55em' },
  '.cm-line.cm-md-h3, .cm-line.cm-md-h4, .cm-line.cm-md-h5, .cm-line.cm-md-h6': { paddingTop: '.3em' },
  '.cm-md-bullet': { color: 'var(--accent)', fontWeight: '700' },
  '.cm-md-box': { margin: '0 .45em 0 .05em', verticalAlign: '-.12em', width: '1em', height: '1em', accentColor: 'var(--accent)', cursor: 'pointer' },
  '.cm-md-done': { textDecoration: 'line-through', color: 'var(--text-muted)' },
  '.cm-line.cm-md-quote': { paddingLeft: '57px', backgroundImage: 'linear-gradient(var(--border-strong), var(--border-strong))', backgroundSize: '3px 100%', backgroundPosition: '40px 0', backgroundRepeat: 'no-repeat', color: 'var(--text-muted)' },
  '.cm-line.cm-md-gap': { fontSize: '.45em' },
  // a code block is a box: each line paints its part of the frame (frame()), the top on the first, the bottom on the last
  '.cm-line.cm-md-code': { fontFamily: MONO, fontSize: '.93em', color: 'var(--text)', padding: '0 52px', ...frame() },
  '.cm-line.cm-md-code.cm-md-code-top': frame('top'),
  '.cm-line.cm-md-code.cm-md-code-bottom': frame('bottom'),
  '.cm-line.cm-md-code.cm-md-code-top.cm-md-code-bottom': frame('top', 'bottom'),
  '.cm-line.cm-md-fence': { fontSize: '6px' },
  '.cm-md-tablew.brief-doc': { maxHeight: 'none', minHeight: '0', margin: '0', padding: '2px 40px', border: '0', borderRadius: '0', background: 'transparent', overflowX: 'auto', fontSize: 'inherit', cursor: 'text' },
  '.cm-md-img': { maxWidth: '100%', verticalAlign: 'bottom' },
  '.cm-line.cm-md-table': { fontFamily: MONO, fontSize: '.93em' },
  '.cm-md-rule': { display: 'inline-block', width: '100%', verticalAlign: 'middle', borderTop: '1px solid var(--border-strong)' },
  '.cm-md-link': { textDecoration: 'underline', textDecorationColor: 'rgba(94, 246, 255, .45)', textUnderlineOffset: '2px' },
});

// ---- live: the marks hidden where the cursor is not ----
class Bullet extends WidgetType {
  constructor(depth) { super(); this.depth = depth; }
  eq(o) { return o.depth === this.depth; }
  toDOM() { return Object.assign(document.createElement('span'), { className: 'cm-md-bullet', textContent: ['•', '◦', '▪'][this.depth % 3] }); }
}
class Box extends WidgetType {
  constructor(checked, at) { super(); this.checked = checked; this.at = at; }
  eq(o) { return o.checked === this.checked && o.at === this.at; }
  toDOM(view) {
    const b = Object.assign(document.createElement('input'), { type: 'checkbox', className: 'cm-md-box', checked: this.checked });
    b.onmousedown = (e) => {
      e.preventDefault();
      if (!view.state.readOnly) view.dispatch({ changes: { from: this.at + 1, to: this.at + 2, insert: this.checked ? ' ' : 'x' } });
    };
    return b;
  }
  ignoreEvent() { return true; }
}
class Picture extends WidgetType {
  constructor(src, alt) { super(); this.src = src; this.alt = alt; }
  eq(o) { return o.src === this.src && o.alt === this.alt; }
  toDOM() { return Object.assign(document.createElement('img'), { className: 'cm-md-img', src: this.src, alt: this.alt, loading: 'lazy' }); }
}
/** A table drawn as Read drew it (markdown.js), until the cursor goes into it: a click puts it there. */
class Table extends WidgetType {
  constructor(text, at, hooks) { super(); this.text = text; this.at = at; this.hooks = hooks; }
  eq(o) { return o.text === this.text && o.at === this.at; }
  toDOM(view) {
    const d = Object.assign(document.createElement('div'), { className: 'cm-md-tablew brief-doc', innerHTML: html(this.text, this.hooks.path?.() ?? '') });
    d.onmousedown = (e) => {
      const a = e.target.closest('a');
      if (a && (e.metaKey || e.ctrlKey || view.state.readOnly)) { e.preventDefault(); this.hooks.follow?.(a.dataset.doc != null ? { doc: a.dataset.doc } : a.href); return; }
      if (view.state.readOnly) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.at } });
      view.focus();
    };
    return d;
  }
  ignoreEvent() { return true; }
}
class Rule extends WidgetType {
  eq() { return true; }
  toDOM() { return Object.assign(document.createElement('span'), { className: 'cm-md-rule' }); }
}
const INLINE = { Emphasis: 'EmphasisMark', StrongEmphasis: 'EmphasisMark', Strikethrough: 'StrikethroughMark', InlineCode: 'CodeMark' };
const LISTS = new Set(['BulletList', 'OrderedList']);

/** Where the cursor shows the marks: only in an editor that has the focus and may be written (a doc only read is drawn whole). */
const shown = (view) => (view.hasFocus && !view.state.readOnly ? view.state.selection.ranges : []);

function live(view) {
  const { state } = view, out = [], sel = shown(view), doc = state.doc;
  const touches = (from, to) => sel.some((r) => r.from <= to && r.to >= from);
  const onLine = (pos) => { const l = doc.lineAt(pos); return touches(l.from, l.to); };
  const hide = (from, to) => { if (to > from) out.push(Decoration.replace({}).range(from, to)); };
  const space = (to) => (state.sliceDoc(to, to + 1) === ' ' ? to + 1 : to);
  const lines = (from, to, cls) => {
    for (let p = from; p <= to;) { const l = doc.lineAt(p); out.push(Decoration.line({ class: cls }).range(l.from)); p = l.to + 1; }
  };
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from, to,
      enter(n) {
        const name = n.name, node = n.node;
        const h = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
        if (h) {
          lines(n.from, n.from, `cm-md-h cm-md-h${h[1]}`);
          if (name.startsWith('ATX')) {
            for (const m of node.getChildren('HeaderMark')) {
              if (touches(m.from, m.to)) continue;
              if (m.from === n.from) hide(m.from, space(m.to));
              else hide(state.sliceDoc(m.from - 1, m.from) === ' ' ? m.from - 1 : m.from, m.to);
            }
          }
        } else if (INLINE[name]) {
          if (!touches(n.from, n.to)) for (const m of node.getChildren(INLINE[name])) hide(m.from, m.to);
        } else if (name === 'Link') {
          const marks = node.getChildren('LinkMark'), url = node.getChild('URL');
          if (marks.length >= 2 && url && !touches(n.from, n.to)) {
            hide(marks[0].from, marks[0].to);
            hide(marks[1].from, n.to);
            out.push(Decoration.mark({ class: 'cm-md-link', attributes: { 'data-url': state.sliceDoc(url.from, url.to), title: `${state.sliceDoc(url.from, url.to)}${state.readOnly ? '' : '  (⌘/Ctrl-click opens it)'}` } }).range(marks[0].to, marks[1].from));
          }
        } else if (name === 'ListMark') {
          const item = node.parent, task = item?.getChild('Task'), marker = task?.getChild('TaskMarker');
          if (marker) {
            if (touches(n.from, marker.to)) return;
            const checked = /x/i.test(state.sliceDoc(marker.from, marker.to));
            out.push(Decoration.replace({ widget: new Box(checked, marker.from) }).range(n.from, space(marker.to)));
            if (checked && task.to > space(marker.to)) out.push(Decoration.mark({ class: 'cm-md-done' }).range(space(marker.to), task.to));
          } else if (item?.parent?.name === 'BulletList' && !touches(n.from, n.to)) {
            let depth = -1;
            for (let p = item.parent; p; p = p.parent) if (LISTS.has(p.name)) depth++;
            out.push(Decoration.replace({ widget: new Bullet(depth) }).range(n.from, n.to));
          }
        } else if (name === 'Blockquote') {
          lines(n.from, n.to, 'cm-md-quote');
        } else if (name === 'QuoteMark') {
          if (!touches(n.from, n.to)) hide(n.from, space(n.to));
        } else if (name === 'HorizontalRule') {
          if (!onLine(n.from)) out.push(Decoration.replace({ widget: new Rule() }).range(n.from, n.to));
        } else if (name === 'Image') {
          const url = node.getChild('URL'), src = url && state.sliceDoc(url.from, url.to);
          if (src && /^https:\/\/\S+$/.test(src) && !touches(n.from, n.to)) {
            const alt = state.sliceDoc(n.from + 2, node.getChildren('LinkMark')[1]?.from ?? n.from + 2);
            out.push(Decoration.replace({ widget: new Picture(src, alt) }).range(n.from, n.to));
          }
          return false;
        } else if (name === 'FencedCode' || name === 'CodeBlock') {
          const first = doc.lineAt(n.from).number, last = doc.lineAt(n.to).number, inside = touches(n.from, n.to);
          for (let i = first; i <= last; i++) {
            const l = doc.line(i), fence = name === 'FencedCode' && (i === first || (i === last && /^\s*(```|~~~)/.test(l.text)));
            out.push(Decoration.line({ class: `cm-md-code${i === first ? ' cm-md-code-top' : ''}${i === last ? ' cm-md-code-bottom' : ''}${fence && !inside ? ' cm-md-fence' : ''}` }).range(l.from));
            if (fence && !inside) hide(l.from, l.to);
          }
          return false;
        } else if (name === 'Table') {
          lines(n.from, n.to, 'cm-md-table');
          return false;
        }
        return undefined;
      },
    });
    // a blank line between blocks is a small gap, as Read's margins were (full height where the cursor is, to write in)
    for (let p = from; p <= to;) {
      const l = doc.lineAt(p);
      if (!l.text.trim() && !touches(l.from, l.to) && !/^(FencedCode|CodeBlock|CodeText)$/.test(syntaxTree(state).resolveInner(l.from, 1).name)) out.push(Decoration.line({ class: 'cm-md-gap' }).range(l.from));
      p = l.to + 1;
    }
  }
  return Decoration.set(out, true);
}

/** Tables, drawn whole where the cursor is not in them: a block over lines, so a state field (a view plugin may not
 *  make one). Whether the editor has the focus comes in as an effect (focusChangeEffect), since a state cannot ask. */
const focused = StateEffect.define();
function tables(hooks) {
  const draw = (state, on) => {
    const out = [], sel = on && !state.readOnly ? state.selection.ranges : [];
    syntaxTree(state).iterate({
      enter(n) {
        if (n.name === 'Table') {
          const a = state.doc.lineAt(n.from).from, b = state.doc.lineAt(n.to).to;
          if (!sel.some((r) => r.from <= b && r.to >= a)) out.push(Decoration.replace({ widget: new Table(state.sliceDoc(a, b), a, hooks), block: true }).range(a, b));
          return false;
        }
        return n.name === 'Document' || n.name === 'Blockquote' || n.name === 'ListItem' || LISTS.has(n.name) ? undefined : false;
      },
    });
    return Decoration.set(out);
  };
  const field = StateField.define({
    create: (state) => ({ on: false, deco: draw(state, false) }),
    update(v, tr) {
      const fx = tr.effects.find((e) => e.is(focused)), on = fx ? fx.value : v.on;
      return fx || tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state) ? { on, deco: draw(tr.state, on) } : v;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });
  return [field, EditorView.focusChangeEffect.of((_state, on) => focused.of(on))];
}

const livePlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = live(view); }
  update(u) {
    if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = live(u.view);
  }
}, { decorations: (v) => v.decorations });

// ---- the toolbar's commands: they write Markdown's own marks ----
const MARKS = { strong: ['**', 'StrongEmphasis'], em: ['*', 'Emphasis'], strike: ['~~', 'Strikethrough'], code: ['`', 'InlineCode'] };
/** A line's block mark: indentation, then a heading's #s, a task's `- [ ] `, a bullet, a number or a quote's `>`. */
const PREFIX = /^(\s*)(#{1,6}[ \t]+|[-*+][ \t]+\[[ xX]\][ \t]+|[-*+][ \t]+|\d+[.)][ \t]+|>[ \t]?)?/;
const blockOf = (text) => {
  const m = PREFIX.exec(text)[2] ?? '';
  return m.startsWith('#') ? `h${m.trim().length}` : /\[[ xX]\]/.test(m) ? 'task' : /^[-*+]/.test(m) ? 'ul' : /^\d/.test(m) ? 'ol' : m.startsWith('>') ? 'quote' : 'p';
};
/** The node of `type` the position is in (or at the edge of), else null. */
function around(state, pos, type) {
  for (const side of [-1, 1]) for (let n = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) if (n.name === type) return n;
  return null;
}

/** **bold**, *italic*, ~~struck~~ or `code` on the selection (the word at the cursor), or off where it already is. */
function toggle(view, kind) {
  const [mark, type] = MARKS[kind], { state } = view;
  view.dispatch(state.changeByRange((r) => {
    const n = around(state, r.from, type);
    if (n && n.to >= r.to && n.firstChild && n.lastChild && n.firstChild.from !== n.lastChild.from) {
      const changes = state.changes([{ from: n.firstChild.from, to: n.firstChild.to }, { from: n.lastChild.from, to: n.lastChild.to }]);
      return { changes, range: r.map(changes) };
    }
    let { from, to } = r;
    if (r.empty) { const w = state.wordAt(r.head); if (w) ({ from, to } = w); }
    while (from < to && /\s/.test(state.sliceDoc(from, from + 1))) from++;
    while (to > from && /\s/.test(state.sliceDoc(to - 1, to))) to--;
    if (from === to) return { changes: { from, insert: mark + mark }, range: EditorSelection.cursor(from + mark.length) };
    return {
      changes: [{ from, insert: mark }, { from: to, insert: mark }],
      range: r.empty ? EditorSelection.cursor(r.head + mark.length) : EditorSelection.range(from + mark.length, to + mark.length),
    };
  }));
  return true;
}

/** The selected lines made one kind of block (p, h1…h6, ul, ol, task, quote); the same again makes them plain text. */
function setBlock(view, kind) {
  const { state } = view, seen = new Set(), all = [];
  for (const r of state.selection.ranges) {
    for (let i = state.doc.lineAt(r.from).number; i <= state.doc.lineAt(r.to).number; i++) if (!seen.has(i)) { seen.add(i); all.push(state.doc.line(i)); }
  }
  const lines = all.length > 1 ? all.filter((l) => l.text.trim()) : all;
  if (!lines.length) return true;
  const want = kind !== 'p' && lines.every((l) => blockOf(l.text) === kind) ? 'p' : kind;
  const changes = state.changes(lines.map((l, i) => {
    const m = PREFIX.exec(l.text), ind = want[0] === 'h' ? 0 : m[1].length, had = (m[2] ?? '').length + (want[0] === 'h' ? m[1].length : 0);
    const pre = want === 'p' ? '' : want === 'ul' ? '- ' : want === 'ol' ? `${i + 1}. ` : want === 'task' ? '- [ ] ' : want === 'quote' ? '> '
      : `${'#'.repeat(Number(want.slice(1)))} `;
    return { from: l.from + ind, to: l.from + ind + had, insert: pre };
  }));
  view.dispatch({ changes, selection: state.selection.map(changes, 1) });
  return true;
}

/** A fenced code block round the selected lines, or the fences taken away when the cursor is in one. */
function codeBlock(view) {
  const { state } = view, r = state.selection.main, n = around(state, r.from, 'FencedCode');
  if (n) {
    const first = state.doc.lineAt(n.from), last = state.doc.lineAt(n.to);
    const changes = [{ from: first.from, to: Math.min(first.to + 1, state.doc.length) }];
    if (last.number > first.number && /^\s*(```|~~~)/.test(last.text)) changes.push({ from: last.from - 1, to: last.to });
    view.dispatch({ changes });
    return true;
  }
  const a = state.doc.lineAt(r.from), b = state.doc.lineAt(r.to);
  view.dispatch({ changes: [{ from: a.from, insert: '```\n' }, { from: b.to, insert: '\n```' }], selection: EditorSelection.cursor(b.to + 4) });
  return true;
}

/** A link: the selected words become [words](https://), the address selected to type or paste over. In a link, its address. */
function link(view) {
  const { state } = view, r = state.selection.main, n = around(state, r.from, 'Link'), url = n?.getChild('URL');
  if (url) { view.dispatch({ selection: EditorSelection.range(url.from, url.to) }); return true; }
  const words = state.sliceDoc(r.from, r.to) || 'link', ins = `[${words}](https://)`;
  view.dispatch({ changes: { from: r.from, to: r.to, insert: ins }, selection: EditorSelection.range(r.from + words.length + 3, r.from + ins.length - 1) });
  return true;
}

/** A line across the page, under the line the cursor is on. */
function rule(view) {
  const { state } = view, line = state.doc.lineAt(state.selection.main.head);
  const ins = line.text.trim() ? '\n\n---\n\n' : '---\n\n', at = line.text.trim() ? line.to : line.from;
  view.dispatch({ changes: { from: at, to: line.text.trim() ? at : line.to, insert: ins }, selection: EditorSelection.cursor(at + ins.length) });
  return true;
}

/** Backspace just after a hidden block mark takes the mark away (a heading, bullet, box or quote back to plain text),
 *  as a word processor does, instead of eating the one space that made it. */
function unmark(view) {
  const { state } = view, r = state.selection.main;
  if (!r.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(r.head), m = PREFIX.exec(line.text);
  if (!m[2]) return false;
  const start = line.from + m[1].length, end = start + m[2].length;
  if (r.head !== end) return false;
  view.dispatch({ changes: { from: start, to: end }, selection: EditorSelection.cursor(start) });
  return true;
}

const COMMANDS = {
  undo, redo, link, rule, code_block: codeBlock,
  strong: (v) => toggle(v, 'strong'), em: (v) => toggle(v, 'em'), strike: (v) => toggle(v, 'strike'), code: (v) => toggle(v, 'code'),
  p: (v) => setBlock(v, 'p'), ul: (v) => setBlock(v, 'ul'), ol: (v) => setBlock(v, 'ol'), task: (v) => setBlock(v, 'task'), quote: (v) => setBlock(v, 'quote'),
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`h${i}`, (v) => setBlock(v, `h${i}`)])),
};

/** What is on at the cursor, for the toolbar: the block's kind and the inline formats. */
function formats(state) {
  const r = state.selection.main, has = (type) => !!around(state, r.head, type);
  return { block: has('FencedCode') ? 'code_block' : blockOf(state.doc.lineAt(r.head).text), strong: has('StrongEmphasis'), em: has('Emphasis'), strike: has('Strikethrough'), code: has('InlineCode'), link: has('Link') };
}

/** An editor in `parent`. hooks: { changed(text), save(), moved(formats), follow(url or {doc}), path(): the doc's own }. set(text, kind: 'md'|'py'|'glsl',
 *  readonly) puts a file in it, with a history of its own (undo does not go back into the file before). */
export function makeEditor(parent, hooks) {
  const prosy = (readonly) => [
    markdown({ base: markdownLanguage }), syntaxHighlighting(prose), EditorView.lineWrapping, page, livePlugin, tables(hooks),
    Prec.highest(keymap.of(readonly ? [] : [
      { key: 'Mod-b', run: COMMANDS.strong }, { key: 'Mod-i', run: COMMANDS.em }, { key: 'Mod-Shift-x', run: COMMANDS.strike },
      { key: 'Mod-e', run: COMMANDS.code }, { key: 'Mod-k', run: link },
      { key: 'Mod-Alt-0', run: COMMANDS.p }, ...[1, 2, 3, 4, 5, 6].map((i) => ({ key: `Mod-Alt-${i}`, run: COMMANDS[`h${i}`] })),
      { key: 'Mod-Shift-7', run: COMMANDS.ol }, { key: 'Mod-Shift-8', run: COMMANDS.ul }, { key: 'Mod-Shift-9', run: COMMANDS.task },
      { key: 'Backspace', run: unmark },
    ])),
    EditorView.domEventHandlers({
      mousedown(e, view) {      // a link opens with ⌘/Ctrl-click, or a plain click where nothing may be written
        const a = (e.metaKey || e.ctrlKey || view.state.readOnly) && e.target.closest?.('.cm-md-link');
        if (!a) return false;
        e.preventDefault();
        hooks.follow?.(a.dataset.url);
        return true;
      },
      paste(e, view) {      // an address pasted over selected words makes them a link
        const url = e.clipboardData?.getData('text/plain')?.trim(), r = view.state.selection.main;
        if (view.state.readOnly || r.empty || !url || !/^https?:\/\/\S+$/.test(url) || view.state.sliceDoc(r.from, r.to).includes('\n')) return false;
        e.preventDefault();
        view.dispatch(view.state.replaceSelection(`[${view.state.sliceDoc(r.from, r.to)}](${url})`));
        return true;
      },
    }),
  ];
  const modeOf = (k, readonly) => (k === 'py' || k === 'glsl'
    ? [k === 'py' ? python() : cpp(), syntaxHighlighting(code), lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), EditorView.contentAttributes.of({ style: `font-family:${MONO};font-size:calc(${SIZE} - 1px)` })]
    : prosy(readonly));
  const stateOf = (doc, k, readonly) => EditorState.create({
    doc,
    extensions: [
      history(), drawSelection(), indentOnInput(), bracketMatching(),
      keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { hooks.save?.(); return true; } }, indentWithTab, ...defaultKeymap, ...historyKeymap]),
      placeholder(readonly ? '' : 'Empty. Write as you would anywhere: # a heading, **bold**, - a list, - [ ] a box to tick… or use the toolbar.'),
      skin, modeOf(k, readonly), EditorState.readOnly.of(readonly), EditorView.editable.of(!readonly),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) hooks.changed?.(u.state.doc.toString());
        if (u.docChanged || u.selectionSet) hooks.moved?.(formats(u.state));
      }),
    ],
  });
  const view = new EditorView({ parent, state: stateOf('', 'md', true) });
  return {
    view,
    get text() { return view.state.doc.toString(); },
    set(text, k = 'md', readonly = false) { view.setState(stateOf(text, k, readonly)); view.scrollDOM.scrollTop = 0; hooks.moved?.(formats(view.state)); },
    focus() { view.focus(); },
    /** A toolbar command by name (COMMANDS), on what is selected. */
    format(what) { if (view.state.readOnly || !COMMANDS[what]) return; COMMANDS[what](view); view.focus(); },
    /** The letters' size changed (the CSS variable): measure again. */
    resized() { view.requestMeasure(); },
  };
}
