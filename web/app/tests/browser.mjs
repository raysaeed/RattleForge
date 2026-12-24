// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What the browser tests share: a server that sends the page as windows/serve.ps1 does, and the use of its editor.

import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};

export const PAGE = process.env.PAGE ?? fileURLToPath(new URL('../dist/', import.meta.url));

/**
 * Serves PAGE. `log` gets the path of each request, the status of its answer, and the request. `root` can name another folder
 * at any time. `off` and `on` take the whole site away and bring it back at the same address. `line` slows the prover's pieces
 * down to `speed` bytes a second for all of them together, and `line.answer` can give a request an answer of its own.
 */
export async function serve(log = () => {}, root = () => PAGE) {
  // SITE is the address of a page that something else serves, such as `npx wrangler dev`. A test of what is asked for can't use it.
  if (process.env.SITE) return { server: { close() {} }, home: process.env.SITE, off: () => { throw new Error('SITE is not ours to stop'); }, on: () => {} };
  const line = { speed: 0, answer: null, free: 0 };
  const slowly = async (file, response) => {
    for await (const part of createReadStream(file, { highWaterMark: 16384 })) {
      line.free = Math.max(line.free, performance.now()) + (line.speed ? part.length / line.speed : 0) * 1000;
      if (line.speed) await new Promise((resolve) => setTimeout(resolve, line.free - performance.now()));
      if (response.destroyed) return;
      response.write(part);
    }
    response.end();
  };
  const server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
    if (line.answer?.(path, response)) return log(path, response.statusCode, request);
    const file = join(root(), path === '/' ? 'index.html' : path);
    const headers = {
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': line.speed && path.endsWith('.zst') ? 'no-store' : 'no-cache',
    };
    try {
      const { size, mtimeMs } = statSync(file);
      const tag = `"${size}-${mtimeMs}"`;
      const same = request.headers['if-none-match'] === tag;
      log(path, same ? 304 : 200, request);
      response.writeHead(same ? 304 : 200, { ...headers, ETag: tag, ...(same ? {} : { 'Content-Length': size }) });
      if (same) response.end();
      else if (line.speed && path.endsWith('.zst')) void slowly(file, response);
      else createReadStream(file).pipe(response);
    } catch {
      log(path, 404, request);
      response.writeHead(404, headers).end();
    }
  });
  const on = (port) => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  await on(Number(process.env.PORT ?? 0));
  const { port } = server.address();
  const off = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  return { server, line, home: `http://localhost:${port}/`, off, on: () => on(port) };
}

/** What all processes of a browser take, in bytes. Shared memory is split among those that share it. Linux only. */
export function memoryOf(executable) {
  let total = 0;
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      if (!readFileSync(`/proc/${pid}/cmdline`, 'utf8').startsWith(executable)) continue;
      total += 1024 * Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))[1]);
    } catch { /* it ended */ }
  }
  return total;
}

export async function open(page, name) {
  await page.click('#programs-button');
  await page.locator('#to-prove button, #examples button, #own-programs button, #lessons-row button').filter({ has: page.locator(`strong:text-is("${name}")`) }).click();
}
export async function write(page, text) {
  await page.click('.cm-content');
  await page.keyboard.press('Control+A');
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press('Control+V');
}
