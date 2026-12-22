#!/usr/bin/env node
// Serves page-test.html, which runs test.mjs's cases in a browser, and prints what the page found.
//
//   CHROME=path/to/chrome node tools/browser-run/page-test.mjs WORK_DIR
//
// Run test.mjs first: it writes the native answers. Without CHROME, open the address in any browser.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tools = fileURLToPath(new URL('../', import.meta.url));
const work = resolve(process.argv[2] ?? join(tools, '../build/browser-run'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json' };
// Threads and input need shared memory, which a page gets only with the first two of these.
const HEADERS = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' };
let browser = null;
let sampler = null;
let peak = 0;
let finished = false;

function finish(code) {
  if (finished) return;
  finished = true;
  clearInterval(sampler);
  if (peak) console.log(`peak memory of all of the browser's processes: ${Math.round(peak / 1024)} MB`);
  browser?.process.kill();
  setTimeout(() => {
    if (browser) rmSync(browser.profile, { recursive: true, force: true, maxRetries: 5 });
    process.exit(code);
  }, 500);
}

const server = createServer((request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
  if (request.method === 'POST' && path === '/report') {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk)).on('end', () => {
      response.writeHead(204, HEADERS).end();
      const { ok, lines } = JSON.parse(Buffer.concat(chunks));
      console.log(lines.join('\n'));
      finish(ok ? 0 : 1);
    });
    return;
  }
  const file = path === '/answers.json' || path.startsWith('/dist/') ? join(work, path) : join(tools, path);
  try {
    const body = readFileSync(file);
    response.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    response.writeHead(404, HEADERS).end();
  }
});

/** Shared pages are counted once, as each process's part of them. */
function memory(executable) {
  let total = 0;
  for (const id of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      if (readlinkSync(`/proc/${id}/exe`) !== executable) continue;
      total += Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${id}/smaps_rollup`, 'utf8'))[1]);
    } catch { /* it has ended */ }
  }
  return total;
}

server.listen(Number(process.env.PORT ?? 8378), '127.0.0.1', () => {
  const address = `http://127.0.0.1:${server.address().port}/browser-run/page-test.html`;
  if (!process.env.CHROME) { console.log(`open ${address}`); return; }
  const profile = mkdtempSync(join(tmpdir(), 'browser-run-'));
  const executable = realpathSync(process.env.CHROME);
  const options = ['--headless=new', '--no-first-run', '--disable-gpu', `--user-data-dir=${profile}`];
  if (process.getuid?.() === 0) options.push('--no-sandbox'); // Chrome refuses to start as root with it
  browser = { profile, process: spawn(executable, [...options, address], { stdio: 'ignore' }) };
  browser.process.on('error', (error) => { console.error(`can't start ${executable}: ${error.message}`); finish(1); });
  browser.process.on('exit', (code) => { if (!finished) { console.error(`the browser ended with ${code}, with no report`); finish(1); } });
  if (process.platform === 'linux') sampler = setInterval(() => { peak = Math.max(peak, memory(executable)); }, 250);
  setTimeout(() => { console.error('no report after 10 minutes'); finish(1); }, 600000);
});
