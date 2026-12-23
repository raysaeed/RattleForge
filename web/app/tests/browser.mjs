// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What the browser tests share: a server that sends the page as windows/serve.ps1 does, and the use of its editor.

import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2',
};

/** Serves PAGE, or dist/. `log` gets the path of each request. */
export async function serve(log = () => {}) {
  const dist = process.env.PAGE ?? fileURLToPath(new URL('../dist/', import.meta.url));
  const server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
    log(path);
    const file = join(dist, path === '/' ? 'index.html' : path);
    const headers = {
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache',
    };
    try {
      response.writeHead(200, { ...headers, 'Content-Length': statSync(file).size });
      createReadStream(file).pipe(response);
    } catch {
      response.writeHead(404, headers).end();
    }
  });
  await new Promise((resolve) => server.listen(Number(process.env.PORT ?? 0), '127.0.0.1', resolve));
  return { server, home: `http://localhost:${server.address().port}/` };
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
  await page.locator('#examples button, #own-programs button, #lessons-row button').filter({ has: page.locator(`strong:text-is("${name}")`) }).click();
}
export async function write(page, text) {
  await page.click('.cm-content');
  await page.keyboard.press('Control+A');
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press('Control+V');
}
