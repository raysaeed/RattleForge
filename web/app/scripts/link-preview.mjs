// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Takes launch/link-preview.png from launch/link-preview.html. Only needed when that or the page's look changes: the
// picture is in the repository. It takes the style, the letters and the drawings from dist/, so build first.
//
//   CHROME=path/to/chrome node scripts/link-preview.mjs

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { serve } from '../tests/browser.mjs';

const launch = fileURLToPath(new URL('../launch/', import.meta.url));
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const { server, home } = await serve();
const index = readFileSync(`${dist}index.html`, 'utf8');
const symbol = (id) => {
  const [, box, inside] = new RegExp(`<symbol id="${id}" viewBox="([^"]+)">(.*?)</symbol>`, 's').exec(index);
  return `<svg viewBox="${box}">${inside}</svg>`;
};
const styles = readdirSync(`${dist}assets`).filter((name) => name.endsWith('.css')).map((name) => `<link rel="stylesheet" href="${home}assets/${name}">`).join('');
const html = readFileSync(`${launch}link-preview.html`, 'utf8').replace('<style>', `${styles}<style>`).replace('<!--rattle-->', symbol('rattle')).replace('<!--proved-->', symbol('i-proved'));

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: process.getuid?.() === 0 ? ['--no-sandbox'] : [] });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.route(home, (route) => route.fulfill({ contentType: 'text/html', body: html }));
await page.goto(home);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: `${launch}link-preview.png` });
await browser.close();
server.close();
