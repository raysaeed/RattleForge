#!/usr/bin/env node
// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Runs the cases of prepare.py in Node or in Chrome, and compares each with the native compiler.
//
//   run.mjs node|chrome WASM WORK [--group NAME]... [--only TEXT] [--fresh] [--jobs COUNT] [--repeat COUNT] [--out NAME]
//
// `--fresh` gives each case a browser of its own, so that nothing is compiled or cached before it. It also
// measures the peak memory of the page's process. `--repeat` runs each case so often in the same page, as an
// editor would, and compares each time. CHROME names the browser, and PLAYWRIGHT the folder of
// the playwright package, if Node doesn't find it.
//
// compare.mjs says what counts as a match. The process ends with 0 only if every case matches.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compare, sha } from './compare.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const host = join(here, '../rattle-wasm/host');
const [engine, wasmPath, workPath, ...rest] = process.argv.slice(2);
const wasm = resolve(wasmPath);
const work = resolve(workPath);
const chosen = { groups: [], only: null, fresh: false, jobs: null, repeat: 1, out: null };
while (rest.length > 0) {
  const word = rest.shift();
  if (word === '--fresh') chosen.fresh = true;
  else if (word === '--group') chosen.groups.push(rest.shift());
  else if (word === '--only') chosen.only = rest.shift();
  else if (word === '--jobs') chosen.jobs = Number(rest.shift());
  else if (word === '--repeat') chosen.repeat = Number(rest.shift());
  else if (word === '--out') chosen.out = rest.shift();
  else throw new Error(`unknown option ${word}`);
}
const jobs = chosen.jobs ?? (chosen.fresh ? 1 : Math.max(1, availableParallelism() - 1));
const cases = JSON.parse(readFileSync(join(work, 'cases.json')))
  .filter((it) => (chosen.groups.length === 0 || chosen.groups.includes(it.group)) && (!chosen.only || it.name.includes(chosen.only)));
if (cases.length === 0) throw new Error('no case has that name');
const out = join(work, chosen.out ?? engine);
const LIMIT_MS = Number(process.env.LIMIT_MS ?? 180000);

// What an earlier run left must not count for this one.
for (const it of cases) {
  rmSync(join(out, it.name), { recursive: true, force: true });
  mkdirSync(join(out, it.name), { recursive: true });
}

// Node: the runner of tools/rattle-wasm, as anybody would call it.
function runInNode(it) {
  const mine = join(out, it.name);
  const words = [join(here, 'node-run.mjs'), wasm, mine, ...Object.entries(it.files).flatMap(([name, path]) => ['--file', name, path]), '--', ...it.args];
  return new Promise((done) => {
    const child = spawn(process.execPath, words, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = { stdout: [], stderr: [] };
    child.stdout.on('data', (chunk) => chunks.stdout.push(chunk));
    child.stderr.on('data', (chunk) => chunks.stderr.push(chunk));
    const timer = setTimeout(() => child.kill('SIGKILL'), LIMIT_MS);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      writeFileSync(join(mine, 'stdout'), Buffer.concat(chunks.stdout));
      const report = existsSync(join(mine, 'report.json')) && readFileSync(join(mine, 'report.json'));
      writeFileSync(join(mine, 'stderr'), Buffer.concat(chunks.stderr));
      done(report ? JSON.parse(report) : { status: code, reason: signal ? `killed by ${signal}` : 'the runner failed' });
    });
  });
}

function serve() {
  const allowed = new Set(cases.flatMap((it) => Object.values(it.files)));
  const module = readFileSync(wasm);
  const TYPES = { html: 'text/html; charset=utf-8', mjs: 'text/javascript; charset=utf-8' };
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const answer = (status, body, type = 'application/octet-stream') => {
      response.writeHead(status, {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-store',
        'Content-Type': type,
      });
      response.end(body);
    };
    if (request.method === 'POST' && url.pathname === '/result') {
      const chunks = [];
      request.on('data', (chunk) => chunks.push(chunk));
      request.on('end', () => {
        const name = url.searchParams.get('name');
        if (!['stdout', 'stderr', 'output'].includes(name)) return answer(400, 'no');
        writeFileSync(join(out, cases[Number(url.searchParams.get('index'))].name, name), Buffer.concat(chunks));
        return answer(200, 'ok');
      });
      return;
    }
    const path = url.pathname;
    if (path === '/frontend.wasm') answer(200, module, 'application/wasm');
    else if (path === '/input' && allowed.has(url.searchParams.get('path'))) answer(200, readFileSync(url.searchParams.get('path')));
    else if (/^\/(page\.html|page\.mjs)$/.test(path)) answer(200, readFileSync(join(here, path)), TYPES[path.split('.').pop()]);
    else if (/^\/host\/[a-z-]+\.mjs$/.test(path) && existsSync(join(host, path.slice(6)))) answer(200, readFileSync(join(host, path.slice(6))), TYPES.mjs);
    else answer(404, 'not found');
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

// The peak memory of the page's process, from Linux: the renderer that has grown the most.
function peakOfPage(browserPid) {
  const parents = new Map();
  for (const pid of readdirSync('/proc').filter((it) => /^\d+$/.test(it))) {
    try {
      const status = readFileSync(`/proc/${pid}/status`, 'utf8');
      const field = (name) => status.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm'))?.[1];
      parents.set(Number(pid), { parent: Number(field('PPid')), peak: Number(field('VmHWM') ?? 0), line: readFileSync(`/proc/${pid}/cmdline`, 'utf8') });
    } catch { /* it has ended */ }
  }
  const below = (pid) => { for (let at = pid; at > 1; at = parents.get(at)?.parent ?? 0) if (at === browserPid) return true; return false; };
  return Math.max(0, ...[...parents].filter(([pid, it]) => it.line.includes('--type=renderer') && below(pid)).map(([, it]) => it.peak)) * 1024;
}

let chrome = null;
async function openPage(port) {
  chrome ??= (await import(process.env.PLAYWRIGHT ? pathToFileURL(join(resolve(process.env.PLAYWRIGHT), 'index.mjs')).href : 'playwright')).chromium;
  const server = await chrome.launchServer({ executablePath: process.env.CHROME, channel: process.env.CHROME ? undefined : 'chrome', headless: true });
  const browser = await chrome.connect(server.wsEndpoint());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/page.html`);
  await page.waitForFunction(() => globalThis.ready === true);
  const loaded = await page.evaluate(() => load());
  if (loaded.sha256 !== sha(readFileSync(wasm))) throw new Error('the page loaded another module');
  return { page, loaded, version: browser.version(), pid: server.process().pid, close: async () => { await browser.close(); await server.close(); } };
}

async function runInChrome(opened, it) {
  try {
    const result = await opened.page.evaluate(([index, args, files, limit]) => runCase(index, args, files, limit), [cases.indexOf(it), it.args, it.files, LIMIT_MS]);
    return { ...result, ...(chosen.fresh ? { load: opened.loaded, pagePeakBytes: peakOfPage(opened.pid) } : {}) };
  } catch (error) {
    return { status: null, reason: `the page failed: ${String(error.message).split('\n')[0]}`, pageFailed: true };
  }
}

const results = {};
let version = `Node ${process.versions.node}`;
const queue = [...cases];
const note = (it, result) => {
  results[it.name] = { group: it.group, ...(it.shape ? { shape: it.shape, depth: it.depth } : {}), ...compare(join(work, 'native', it.name), join(out, it.name), result) };
  const mine = results[it.name];
  if (!mine.match || chosen.fresh) {
    const times = mine.runMs === undefined || mine.runMs === null ? '' : ` run=${(mine.runMs / 1000).toFixed(2)}s wasm=${(mine.wasmBytes / 2 ** 20).toFixed(0)}MiB${mine.pagePeakBytes ? ` page=${(mine.pagePeakBytes / 2 ** 20).toFixed(0)}MiB` : ''}`;
    console.log(`${mine.match ? 'MATCH' : 'DIFFERS'} ${it.name} native=${mine.native} got=${mine.status} (${mine.reason})${mine.match ? '' : ` [${mine.differences}]`}${times} bytes=${mine.bytes ?? 'none'}/${mine.nativeBytes ?? 'none'}`);
  }
};

if (engine === 'node') {
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (let it = queue.shift(); it; it = queue.shift()) note(it, await runInNode(it));
  }));
} else if (engine === 'chrome') {
  const server = await serve();
  const { port } = server.address();
  await Promise.all(Array.from({ length: jobs }, async () => {
    let opened = null;
    let used = 0;
    for (let it = queue.shift(); it; it = queue.shift()) {
      opened ??= await openPage(port);
      version = `Chrome ${opened.version}`;
      const runsMs = [];
      let result;
      for (let count = 0; count < chosen.repeat; count += 1) {
        rmSync(join(out, it.name), { recursive: true });
        mkdirSync(join(out, it.name));
        result = await runInChrome(opened, it);
        runsMs.push(result.runMs);
        if (chosen.repeat > 1) result.runsMs = runsMs;
        note(it, result);
        if (!results[it.name].match) break;
      }
      used += 1;
      // A page that failed says nothing of the next case, and a new one now and then gives memory back.
      if (chosen.fresh || result.pageFailed || used % 50 === 0) {
        await opened.close().catch(() => {});
        opened = null;
      }
    }
    if (opened) await opened.close();
  }));
  server.close();
} else {
  throw new Error('the engine is node or chrome');
}

const summary = {};
for (const result of Object.values(results)) {
  const group = (summary[result.group] ??= { cases: 0, match: 0, refused: 0, crash: 0 });
  group.cases += 1;
  if (result.match) group.match += 1;
  if (result.native !== 0) group.refused += 1;
  if (result.differences.includes('crash')) group.crash += 1;
}
writeFileSync(`${out}.json`, JSON.stringify({ engine: version, module: sha(readFileSync(wasm)), fresh: chosen.fresh, summary, results }, null, 1));
console.log(version);
console.table(summary);
process.exitCode = Object.values(results).every((it) => it.match) ? 0 : 1;
