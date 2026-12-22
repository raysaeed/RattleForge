#!/usr/bin/env node
// Compiles and runs every case with WebAssembly only, in Node, and compares it with the native compiler,
// rattle-wasm and program: the module's bytes, output, messages, exit code and compile errors.
//
//   RATTLE=path/to/rattle node tools/browser-run/test.mjs WORK_DIR [NAME...]
//
// WORK_DIR is what build.sh made. The workers get 1 MB of engine stack, about what a browser gives them.
// It also writes WORK_DIR/answers.json, the native answers, for page-test.html.
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cases } from './cases.mjs';
import { differences, row, runCase } from './check.mjs';
import { native } from './native.mjs';
import { nodeWorker } from './node-worker.mjs';
import { guarded, loadRattle } from './rattle.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const [given, ...names] = process.argv.slice(2);
if (!given || !process.env.RATTLE) {
  console.error('usage: RATTLE=path/to/rattle node test.mjs WORK_DIR [NAME...]');
  process.exit(2);
}
const work = resolve(given);
const rattleBinary = resolve(process.env.RATTLE);
const tree = resolve(process.env.TREE ?? join(here, '../../rattle'));
const tests = cases(join(here, 'programs'), tree).filter((test) => names.length === 0 || names.includes(test.name));
if (tests.length === 0) throw new Error('no such case');

async function pool(items, count, job) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: count }, async () => {
    while (next < items.length) { const at = next; next += 1; results[at] = await job(items[at], at); }
  }));
  return results;
}
const answers = await pool(tests, availableParallelism(), (test, at) => (test.name === 'error_no_main'
  ? null : native(rattleBinary, work, join(work, 'native', String(at)), { ...test, runs: !test.wanted })));

for (const [source, wanted] of [
  ['#![dialect(Rust)]\nfn main() {}', true], ['// a\n/* b */\n#![no_std]\n #![dialect( Rust )]\n', true],
  ['fn main() {}', false], ['// #![dialect(Rust)]\nfn main() {}', false], ['/* #![dialect(Rust)] */ fn main() {}', false], ['', false],
]) if (guarded(source) !== wanted) throw new Error(`guarded() is wrong about ${JSON.stringify(source)}`);

const began = performance.now();
const rattle = await loadRattle({
  load: async (name) => new Uint8Array(readFileSync(join(work, 'dist', name))),
  makeWorker: nodeWorker({ stackSizeMb: Number(process.env.STACK_MB ?? 1) }),
});
console.log(`loaded in ${Math.round(performance.now() - began)} ms`);
let matched = 0;
await pool(tests, Math.max(1, Math.min(3, availableParallelism() - 1)), async (test, index) => {
  const result = await runCase(rattle, test);
  const wrong = differences(test, answers[index], result);
  if (wrong.length === 0) matched += 1;
  console.log(row(test, result, wrong));
});
// The times above are of several at once. These are of one at a time.
const alone = [];
for (let count = 0; count < 5; count += 1) alone.push(Math.round((await runCase(rattle, tests[0])).times.total));
console.log(`${tests[0].name} alone, source to end, five times: ${alone.join(', ')} ms`);
if (names.length === 0) {
  const plain = (bytes) => bytes && Buffer.from(bytes).toString('base64');
  writeFileSync(join(work, 'answers.json'), JSON.stringify(tests.map((test, index) => ({
    test: { ...test, wanted: test.wanted && { ...test.wanted, message: test.wanted.message?.source } },
    native: answers[index] && { ...answers[index], wasm: plain(answers[index].wasm), stdout: plain(answers[index].stdout), stderr: plain(answers[index].stderr) },
  }))));
}
console.log(`${matched} of ${tests.length} as they should be; peak memory ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
process.exit(matched === tests.length ? 0 : 1);
