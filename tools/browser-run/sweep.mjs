#!/usr/bin/env node
// Compiles every program of one file in upstream's tests with WebAssembly only, and compares the module,
// or the errors, with what the native tools write, byte for byte. It runs none of them.
//
//   RATTLE=path/to/rattle node tools/browser-run/sweep.mjs WORK_DIR [PART/PARTS]
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { differences } from './check.mjs';
import { native } from './native.mjs';
import { nodeWorker } from './node-worker.mjs';
import { loadRattle } from './rattle.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const [given, share = '1/1'] = process.argv.slice(2);
if (!given || !process.env.RATTLE) {
  console.error('usage: RATTLE=path/to/rattle node sweep.mjs WORK_DIR [PART/PARTS]');
  process.exit(2);
}
const work = resolve(given);
const tree = resolve(process.env.TREE ?? join(here, '../../rattle'));
const [part, parts] = share.split('/').map(Number);
const roots = [];
(function walk(folder) {
  const entries = readdirSync(folder, { withFileTypes: true });
  for (const entry of entries) if (entry.isDirectory()) walk(join(folder, entry.name));
  const files = entries.filter((entry) => entry.name.endsWith('.rt')).map((entry) => entry.name);
  if (files.length === 1 && files[0] === 'main.rt' && !entries.some((entry) => entry.isDirectory())) roots.push(join(folder, 'main.rt'));
})(join(tree, 'tests'));
roots.sort();

const rattle = await loadRattle({ load: async (name) => new Uint8Array(readFileSync(join(work, 'dist', name))), makeWorker: nodeWorker() });
const counts = { modules: 0, errors: 0, different: 0 };
const mine = roots.filter((_, index) => index % parts === part - 1);
for (const [index, root] of mine.entries()) {
  const name = relative(tree, root);
  const source = readFileSync(root, 'utf8');
  const answer = await native(resolve(process.env.RATTLE), work, join(work, `sweep-${part}`), { source, runs: false });
  // The program itself is stopped as soon as it starts: only what was compiled is compared.
  const controller = new AbortController();
  const result = await rattle.run(source, { signal: controller.signal, onStage: (stage) => { if (stage === 'run') controller.abort(); } });
  if (answer.built) {
    const equal = result.wasm?.length > 0 && Buffer.from(result.wasm).equals(answer.wasm);
    if (equal) counts.modules += 1;
    else { counts.different += 1; console.log(`DIFFERS | ${name} | ${result.outcome}: ${(result.message || result.errors).slice(0, 200)}`); }
  } else {
    const wrong = answer.errors.startsWith('error: program::main is not') ? (result.outcome === 'errors' ? [] : ['no error']) : differences({}, answer, result);
    if (wrong.length === 0) counts.errors += 1;
    else { counts.different += 1; console.log(`DIFFERS | ${name} | ${wrong.join('; ').slice(0, 300)}`); }
  }
}
console.log(`part ${part}/${parts}: ${mine.length} programs, the same module ${counts.modules}, the same errors ${counts.errors}, different ${counts.different}`);
process.exit(counts.different === 0 ? 0 : 1);
