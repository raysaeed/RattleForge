// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Runs one command of the front end in Web Workers, with the hosts that tools/rattle-wasm gives any page.
// run.mjs calls these functions and serves the files.

import { attend } from '/host/threads.mjs';

const makeWorker = () => new Worker('/host/worker.mjs', { type: 'module' });
const kept = new Map();
let module = null;

async function bytesOf(path) {
  if (kept.has(path)) return kept.get(path);
  const response = await fetch(`/input?${new URLSearchParams({ path })}`);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (path.includes('/inputs/deps/')) kept.set(path, bytes);
  return bytes;
}

function joined(chunks) {
  const whole = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return whole;
}

// Fetches and compiles the module, and says how long each took.
globalThis.load = async () => {
  if (!globalThis.crossOriginIsolated) throw new Error('the page is not cross-origin isolated');
  const start = performance.now();
  const bytes = await (await fetch('/frontend.wasm')).arrayBuffer();
  const fetched = performance.now();
  module = await WebAssembly.compile(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return {
    bytes: bytes.byteLength,
    sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    fetchMs: fetched - start,
    compileMs: performance.now() - fetched,
    agent: navigator.userAgent,
    memoryGiB: navigator.deviceMemory,
    processors: navigator.hardwareConcurrency,
  };
};

globalThis.runCase = async (index, args, inputs, limitMs) => {
  const files = {};
  for (const [name, path] of Object.entries(inputs)) files[name] = await bytesOf(path);
  const texts = { stdout: [], stderr: [] };
  const written = new Map();
  let memory = null;
  let startedAt = null;
  let timer = null;

  const start = { control: new SharedArrayBuffer(8), data: new SharedArrayBuffer(4096), size: { rows: 24, columns: 80 }, stdin: 'nowait' };
  const worker = makeWorker();
  const begun = performance.now();
  const outcome = await new Promise((resolve) => {
    const handle = (message) => {
      if (message.type === 'stdout' || message.type === 'stderr') texts[message.type].push(message.chunk);
      else if (message.type === 'started') startedAt = performance.now();
      else if (message.type === 'file') written.set(message.name, message.bytes);
      else if (message.type === 'exit') resolve({ status: message.status, reason: message.reason });
    };
    const crew = attend(makeWorker, start, handle, 0, files);
    worker.onmessage = (event) => {
      if (event.data.type === 'threads') memory = event.data.memory;
      if (!crew.take(event.data)) handle(event.data);
    };
    worker.onerror = (event) => resolve({ status: null, reason: `worker error: ${event.message}` });
    timer = setTimeout(() => resolve({ status: null, reason: `stopped after ${limitMs} ms` }), limitMs);
    worker.postMessage({ type: 'start', module, args: ['rattle', ...args], env: [], ...start });
    runCase.stop = () => { crew.stop(); worker.terminate(); };
  });
  const ended = performance.now();
  clearTimeout(timer);
  const wasmBytes = memory ? memory.buffer.byteLength : null;
  runCase.stop();

  const send = async (name, bytes) => {
    const answer = await fetch(`/result?${new URLSearchParams({ index, name })}`, { method: 'POST', body: bytes });
    if (!answer.ok) throw new Error(`could not send ${name}`);
  };
  await send('stdout', joined(texts.stdout));
  await send('stderr', joined(texts.stderr));
  const output = written.get('output.bin');
  if (output) await send('output', output);
  return { ...outcome, startMs: startedAt === null ? null : startedAt - begun, runMs: startedAt === null ? null : ended - startedAt, wasmBytes };
};

globalThis.ready = true;
