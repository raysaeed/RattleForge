// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Runs every example with the compiler that the build copied, in Node, and compares what it prints with
// the answers that Rattle's own tests keep. Run `npm run build` first.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { nodeWorker } from '../../../tools/browser-run/node-worker.mjs';
import { loadRattle } from '../public/engine/browser-run/rattle.mjs';

const at = (path) => new URL(path, import.meta.url);
const list = readFileSync(at('../src/examples.ts'), 'utf8');
const sources = Object.fromEntries([...list.matchAll(/^import (\w+) from '(.*)\?raw';$/gm)].map(([, name, path]) => [name, at(`../src/${path}`)]));
const text = (bytes) => new TextDecoder().decode(bytes);

const rattle = await loadRattle({
  load: async (name) => new Uint8Array(readFileSync(at(`../public/engine/browser-run/dist/${name}`))),
  makeWorker: nodeWorker({ stackSizeMb: 1 }),
});

const endings = { matrix: ['crashed', 132], macros: ['finished', 20] };
for (const [name, path] of Object.entries(sources)) {
  test(`example ${name}`, async () => {
    const result = await rattle.run(readFileSync(path, 'utf8'), { stdin: 'one\ntwo\n' });
    const [outcome, status] = endings[name] ?? ['finished', 0];
    assert.equal(result.outcome, outcome, result.message + result.errors);
    assert.equal(result.status, status);
    assert.deepEqual(result.warnings, []);
    if (name === 'head') {
      assert.equal(text(result.stdout), 'one\n');
      return;
    }
    if (name === 'contracts') {
      assert.equal(text(result.stdout), '2 people pay 42.25 each, 0 cents left\n3 people pay 28.16 each, 2 cents left\n4 people pay 21.12 each, 2 cents left\n5 people pay 16.90 each, 0 cents left\n6 people pay 14.08 each, 2 cents left\nThe larger of 12 and 30 is 30\n');
      return;
    }
    if (name === 'halfway') {
      assert.equal(text(result.stdout), 'Halfway from 10 to 20 is 15\nHalfway from 0 to 999 is 499\n');
      return;
    }
    const expected = ['../../expected.txt', '../expected.txt', '../output'].map((file) => new URL(file, path)).find((file) => existsSync(file));
    if (expected) assert.equal(text(result.stdout), readFileSync(expected, 'utf8'));
    else assert.equal(name, 'macros', `no answer to compare ${name} with`);
  });
}
