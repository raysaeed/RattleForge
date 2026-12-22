// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Runs the front end once in Node: node-run.mjs WASM FOLDER [--file NAME PATH]... -- ARGUMENT...
// It is tools/rattle-wasm/host/node.mjs, except that it writes output.bin itself to FOLDER/output, and to
// report.json how the program ended and what it took. Like that, it gives the engine 64 MiB of stack.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { makeIo } from '../rattle-wasm/host/node-io.mjs';
import { keeper, newControl, newMemory } from '../rattle-wasm/host/threads.mjs';

const [wasm, folder, ...words] = process.argv.slice(2);
const files = {};
while (words[0] === '--file') {
  const [, name, path] = words.splice(0, 3);
  files[name] = readFileSync(path);
}
if (words.shift() !== '--') throw new Error('-- is missing');

const start = performance.now();
const module = new WebAssembly.Module(readFileSync(wasm));
const compileMs = performance.now() - start;
const terminal = { input: false, size: null };
const options = { args: ['rattle', ...words], env: [], stdin: 'nowait', folders: [], files };
const shared = { module, memory: newMemory([16384, 4096, 1024, 1]), control: newControl(), options, terminal, processors: 1, wantsListing: false };
const kept = keeper(shared.memory, shared.control, makeIo(terminal), options);

const begun = performance.now();
const worker = new Worker(new URL('../rattle-wasm/host/node-thread.mjs', import.meta.url), {
  workerData: { ...shared, role: 'main' },
  resourceLimits: { stackSizeMb: Number(process.env.STACK_MB ?? 64) },
});
function leave(outcome) {
  const output = kept.host.files.files.get('output.bin');
  if (output) writeFileSync(join(folder, 'output'), output);
  writeFileSync(join(folder, 'report.json'), JSON.stringify({ ...outcome, compileMs, runMs: performance.now() - begun, wasmBytes: shared.memory.buffer.byteLength }));
  process.exit(0);
}
worker.on('message', (message) => {
  if (message.type === 'call') kept.call(message);
  else if (message.type === 'spawn') throw new Error('the front end started a thread');
  else if (message.type === 'exit') leave({ status: message.status, reason: message.reason, stack: message.stack });
});
worker.on('error', (error) => leave({ status: 134, reason: `host: ${error.stack ?? error}` }));
