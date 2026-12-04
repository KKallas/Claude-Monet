// Whether the agent in the Terminal panel works, asks the person something, or is done and waits for them: the words
// of the band over the terminal and what the Terminal button shows (terminal.js). Monet local says the state
// ({ t: agents } on its watch line, local.py Agent); here it becomes words. No DOM. Ported from Adam Designer's
// terminal-state.ts (its docs/21 §3a).

export const AGENTS = ['claude', 'codex'];

/** 2:14, and 1:02:14 from an hour on */
export function clock(s) {
  const t = Math.max(0, Math.floor(s)), two = (n) => String(n).padStart(2, '0');
  return t < 3600 ? `${Math.floor(t / 60)}:${two(t % 60)}` : `${Math.floor(t / 3600)}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}`;
}

export function ago(s) {
  const m = Math.floor(Math.max(0, s) / 60);
  return m < 1 ? 'just now' : m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}

/** The band's words for one agent ({ state, since (epoch s), behind? }); null when it does not run. `now` in epoch s. */
export function bandOf(a, now) {
  if (!a || a.state === 'off') return null;
  const t = now - a.since;
  const behind = a.behind ? `${a.behind} command${a.behind === 1 ? '' : 's'} still running in the background` : '';
  if (a.state === 'works') return { state: 'works', mark: '', words: 'WORKING', small: clock(t) };
  if (a.state === 'asks') return { state: 'asks', mark: '!', words: 'NEEDS YOUR ANSWER', small: clock(t) };
  if (a.state === 'done') return { state: 'done', mark: '✓', words: 'DONE, YOUR TURN', small: [ago(t), behind].filter(Boolean).join(' · ') };
  return { state: 'ready', mark: '', words: 'Ready', small: behind };
}

/** What the Terminal button shows for all of them: what waits on the person first (asks, then done, then working). */
export function urgent(agents) {
  const states = AGENTS.map((n) => agents?.[n]?.state);
  return ['asks', 'done', 'works'].find((s) => states.includes(s)) ?? null;
}
