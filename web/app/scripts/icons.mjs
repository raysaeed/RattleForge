// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Draws public/icons from public/icon.svg. Only needed when the icon changes: the pictures are in the repository.
//
//   CHROME=path/to/chrome node scripts/icons.mjs

import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const folder = fileURLToPath(new URL('../public/', import.meta.url));
const icon = readFileSync(`${folder}icon.svg`, 'utf8');
// Phones cut a maskable icon to their own shape and keep only a circle of 80% for sure. So its color fills the
// square, and the rattle is smaller.
const full = icon.replace(' rx="9"', '').replace('translate(7.500 4.200) scale(.85 .8)', 'translate(9.200 6.400) scale(.68 .64)');
if (full === icon) throw new Error('icon.svg changed, so this script has to as well');
mkdirSync(`${folder}icons`, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: process.getuid?.() === 0 ? ['--no-sandbox'] : [] });
for (const [name, size, svg] of [['192', 192, icon], ['512', 512, icon], ['maskable-512', 512, full], ['apple-180', 180, full]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body { margin: 0 } svg { display: block; width: 100vw; height: 100vh }</style>${svg}`);
  await page.screenshot({ path: `${folder}icons/${name}.png`, omitBackground: true });
  await page.close();
}
await browser.close();
