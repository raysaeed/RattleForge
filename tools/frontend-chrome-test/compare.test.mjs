// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// node --test compare.test.mjs: a comparison that can't fail would prove nothing.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compare } from './compare.mjs';

const accepted = { exit: '0', stdout: '', stderr: '', output: 'code' };
const refused = { exit: '1', stdout: '', stderr: 'error: no\n' };

function differences(native, mine, result) {
  const base = mkdtempSync(join(tmpdir(), 'compare-'));
  for (const [name, files] of Object.entries({ native, mine })) {
    mkdirSync(join(base, name));
    for (const [file, text] of Object.entries(files)) if (text !== undefined) writeFileSync(join(base, name, file), text);
  }
  const found = compare(join(base, 'native'), join(base, 'mine'), result);
  assert.equal(found.match, found.differences.length === 0);
  return found.differences;
}

const ok = { status: 0, reason: 'returned' };
const no = { status: 1, reason: 'returned' };

test('the same files match', () => {
  assert.deepEqual(differences(accepted, accepted, ok), []);
  assert.deepEqual(differences(refused, refused, no), []);
});

test('each difference is found', () => {
  assert.deepEqual(differences(accepted, { ...accepted, output: 'cod3' }, ok), ['output']);
  assert.deepEqual(differences(accepted, { ...accepted, stdout: 'x' }, ok), ['stdout']);
  assert.deepEqual(differences(accepted, accepted, no), ['exit']);
  assert.deepEqual(differences(refused, { ...refused, stderr: 'error: not\n' }, no), ['stderr']);
  assert.deepEqual(differences(refused, { ...refused, stderr: undefined }, no), ['stderr']);
});

test('empty and missing outputs never match', () => {
  const empty = { ...accepted, output: '' };
  const missing = { ...accepted, output: undefined };
  assert.deepEqual(differences(empty, empty, ok), ['native wrote no output', 'no output']);
  assert.deepEqual(differences(missing, missing, ok), ['native wrote no output', 'no output']);
  assert.deepEqual(differences(accepted, missing, ok), ['no output']);
  assert.deepEqual(differences({ ...refused, stderr: '' }, { ...refused, stderr: '' }, no), ['native printed no error']);
  assert.deepEqual(differences(refused, accepted, no), ['stderr', 'output of a refused program']);
});

test('a crash never matches, whatever the files say', () => {
  assert.deepEqual(differences(accepted, accepted, { status: 0, reason: 'trap: unreachable' }), ['crash']);
  assert.deepEqual(differences(refused, refused, { status: 1, reason: 'aborted: stack overflow' }), ['crash']);
  const crashed = { ...refused, exit: '133' };
  assert.deepEqual(differences(crashed, crashed, { status: 133, reason: 'returned' }), ['native did not end as a compiler should']);
  assert.deepEqual(differences({}, {}, { status: null, reason: 'returned' }).includes('native did not end as a compiler should'), true);
});
