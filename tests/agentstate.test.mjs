// The words over the terminal (canvas/agentstate.js): the band and what the Terminal button shows. Run by tests/test_local.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ago, bandOf, clock, urgent } from '../canvas/agentstate.js';

test('the band: how long it works or waits, when it was done, what still runs behind', () => {
  assert.equal(bandOf(undefined, 0), null);
  assert.equal(bandOf({ state: 'off', since: 0 }, 0), null);
  assert.deepEqual(bandOf({ state: 'works', since: 100 }, 234), { state: 'works', mark: '', words: 'WORKING', small: '2:14' });
  assert.equal(bandOf({ state: 'asks', since: 100 }, 140).words, 'NEEDS YOUR ANSWER');
  assert.equal(bandOf({ state: 'asks', since: 100 }, 140).small, '0:40');
  assert.equal(bandOf({ state: 'done', since: 100, behind: 2 }, 170).small, '1 min ago · 2 commands still running in the background');
  assert.equal(bandOf({ state: 'done', since: 100 }, 170).words, 'DONE, YOUR TURN');
  assert.deepEqual(bandOf({ state: 'ready', since: 100 }, 170), { state: 'ready', mark: '', words: 'Ready', small: '' });
  assert.equal(clock(3734), '1:02:14');
  assert.deepEqual([ago(5), ago(7200), ago(400_000)], ['just now', '2 h ago', '5 days ago']);
});

test('the Terminal button: what waits on the person first', () => {
  assert.equal(urgent({}), null);
  assert.equal(urgent({ claude: { state: 'ready', since: 0 } }), null);
  assert.equal(urgent({ claude: { state: 'works', since: 0 }, codex: { state: 'done', since: 0 } }), 'done');
  assert.equal(urgent({ claude: { state: 'done', since: 0 }, codex: { state: 'asks', since: 0 } }), 'asks');
});
