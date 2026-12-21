import assert from 'node:assert/strict';
import test from 'node:test';
import { NpcRoster } from '../src/components/spire/atlas/npc-live.js';
import { filterNpcs } from '../src/components/spire/atlas/npc-search.js';

const first = Object.freeze({ id: 84, npc: 1200, name: '##Guard_Valon003', key: Symbol() });
const other = Object.freeze({ id: 12, npc: 84, name: 'an_orc_scout12', race: 54, level: 23, x: 65 });
const last = Object.freeze({ id: 7, npc: 1200, name: 'Guard_Valon004', key: Symbol() });
const dots = Object.freeze([first, other, last]);

test('clearing the search returns the original array', () => {
  for (const query of ['', '  \t\n ', undefined, null]) assert.equal(filterNpcs(dots, query), dots);
  assert.deepEqual(filterNpcs([], 'guard'), []);
});

test('partial words match in any order and preserve wire order and dot identity', () => {
  for (const query of ['Guard Valon', '  VAL\t  guar ', '#guard_val', 'ard', 'GUARD-VALON']) {
    const matches = filterNpcs(dots, query);
    assert.equal(matches.length, 2);
    assert.equal(matches[0], first);
    assert.equal(matches[1], last);
  }
  assert.deepEqual(filterNpcs(dots, 'guard scout'), []);
});

test('pasted EQ names retain spawn digits and unnamed dots match the displayed fallback', () => {
  assert.deepEqual(filterNpcs(dots, '##GUARD_Valon003'), [first]);
  assert.deepEqual(filterNpcs(dots, 'valon004'), [last]);
  const unnamed = { id: 44, npc: 822, name: '' };
  assert.deepEqual(filterNpcs([unnamed], 'NPC #822'), [unnamed]);
});

test('apostrophes, backticks and hyphens can be omitted', () => {
  const scout = { id: 15, npc: 203, name: '#D`Vinn_the_Sharp-Eyed01' };
  for (const query of ["D'Vinn", 'd’vinn', 'D`Vinn', 'dvinn sharp eyed', 'Sharp-Eyed', 'sharpeyed']) {
    assert.deepEqual(filterNpcs([...dots, scout], query), [scout]);
  }
});

test('numeric searches match exact entity or type IDs only', () => {
  for (const query of ['12', ' #12 ', '0012']) assert.deepEqual(filterNpcs(dots, query), [other]);
  assert.deepEqual(filterNpcs(dots, '84'), [first, other]);
  assert.deepEqual(filterNpcs(dots, '#1200'), [first, last]);
  for (const query of ['1', '003', '54', '23', '65', 'race:54', 'guard 84']) {
    assert.deepEqual(filterNpcs(dots, query), []);
  }
});

test('symbol-only input and excessive pasted terms do not match everything', () => {
  for (const query of ['#', '_-`’', '.*', '[', 'guard|orc', 'guard '.repeat(1000)]) {
    assert.deepEqual(filterNpcs(dots, query), []);
  }
});

test('a reused entity ID matches only its current live dot', () => {
  const roster = new NpcRoster();
  roster.show(true);
  const update = (name, token) => {
    const row = [84, 1, 0, 0, 0, 0, name, 1200, 1, 2, 0, 0, 0, 0, 27, token];
    roster.apply({ full: true, removed: [], changes: [row] });
    return Array.from(roster.dots.values());
  };
  const old = update('Guard_Valon003', 1);
  assert.equal(filterNpcs(old, 'guard')[0], old[0]);
  const current = update('an_orc_scout', 2);
  assert.notEqual(current[0].key, old[0].key);
  assert.deepEqual(filterNpcs(current, 'guard'), []);
  assert.equal(filterNpcs(current, 'scout')[0], current[0]);
  assert.equal(filterNpcs(current, '#84')[0], current[0]);
});
