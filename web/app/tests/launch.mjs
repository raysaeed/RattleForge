// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Makes the folders of the preview and of the real site from dist/, checks what differs, and opens the real one in a real
// Chrome or Chromium. Nothing goes online.
//
//   CHROME=path/to/chrome node tests/launch.mjs [SCREENSHOT_DIR]

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { serve } from './browser.mjs';

const app = fileURLToPath(new URL('../', import.meta.url));
const shots = process.argv[2] && resolve(process.argv[2]);
if (shots) mkdirSync(shots, { recursive: true });
const place = mkdtempSync(join(tmpdir(), 'rattleforge-'));
const script = (name, args, env = {}) => execFileSync(process.execPath, [join(app, 'scripts', name), ...args], { cwd: app, env: { ...process.env, ...env }, stdio: 'pipe' });
const SITE = 'https://rattleforge.raysaeed.com/';
const CODE = 'https://github.com/raysaeed/RattleForge';
let passed = 0;
let failed = 0;
async function check(name, job) {
  try {
    const more = await job();
    passed++;
    console.log(`ok    ${name}${more ? `: ${more}` : ''}`);
  } catch (error) {
    failed++;
    console.log(`WRONG ${name}: ${error.message}`);
  }
}

const folders = { preview: join(place, 'preview'), plain: join(place, 'plain'), launch: join(place, 'launch') };
script('preview.mjs', [folders.preview]);
script('launch.mjs', [folders.plain]);
script('launch.mjs', [folders.launch, '--github']);
const read = (which, path) => readFileSync(join(folders[which], path), 'utf8');

await check('only the preview keeps search engines away', () => {
  assert.match(read('preview', 'dist/_headers'), /^\/\*\r?\n {2}X-Robots-Tag: noindex, nofollow$/m);
  for (const one of ['plain', 'launch']) for (const path of ['_headers', 'index.html', 'privacy.html', 'licenses.html']) assert.doesNotMatch(read(one, `dist/${path}`), /noindex/i);
});
await check('Cloudflare may add nothing to a page', () => {
  // (https://developers.cloudflare.com/web-analytics/faq/: no-transform keeps its script out)
  for (const one of Object.keys(folders)) for (const path of ['/', '/privacy', '/licenses']) {
    const rule = read(one, 'dist/_headers').split(/\r?\n(?=\S)/).find((it) => it.split(/\r?\n/)[0] === path);
    assert.match(rule ?? '', /Cache-Control: public,.*no-transform/, path);
  }
  assert.match(read('launch', 'dist/index.html'), /script-src 'self' 'wasm-unsafe-eval' 'sha256-[\w+/]{43}=';/);
});
await check('the privacy and licenses links of the real site go straight to the page', () => {
  for (const name of ['privacy', 'licenses']) {
    const links = (which) => read(which, 'dist/index.html').match(new RegExp(`href="[^"]*${name}[^"]*"`, 'g'));
    for (const one of ['plain', 'launch']) assert.deepEqual(links(one), Array(3).fill(`href="./${name}"`));
    assert.deepEqual(links('preview'), Array(3).fill(`href="./${name}.html"`));
  }
});
await check('search engines may read everything, and find a list of the pages', () => {
  const pages = readdirSync(join(folders.launch, 'dist')).filter((name) => name.endsWith('.html')).sort();
  const canonical = pages.map((name) => read('launch', `dist/${name}`).match(/<link rel="canonical" href="([^"]+)">/)[1]);
  assert.deepEqual([...read('launch', 'dist/sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(([, url]) => url).sort(), canonical.sort());
  assert.equal(read('launch', 'dist/robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}sitemap.xml\n`);
  assert.doesNotMatch(read('launch', 'dist/sw.js'), /robots\.txt|sitemap\.xml/);
  for (const name of ['robots.txt', 'sitemap.xml']) assert(!existsSync(join(folders.preview, 'dist', name)), name);
});
await check('only the real site has an address, and only it says so', () => {
  const worker = (which) => JSON.parse(read(which, 'wrangler.jsonc'));
  assert.deepEqual([worker('launch').name, worker('launch').routes, worker('launch').workers_dev], ['rattleforge', [{ pattern: 'rattleforge.raysaeed.com', custom_domain: true }], false]);
  assert.deepEqual([worker('preview').name, worker('preview').routes, worker('preview').workers_dev], ['rattleforge-preview', undefined, true]);
  assert(!read('preview', 'dist/index.html').includes(SITE));
});
await check('the code is linked only where that was asked for', () => {
  assert.equal(read('launch', 'dist/index.html').split(`href="${CODE}"`).length - 1, 3);
  for (const one of ['preview', 'plain']) assert(!read(one, 'dist/index.html').includes(CODE), one);
});
await check('so is a new issue, beside the link to X', () => {
  assert.match(read('launch', 'dist/index.html'), /<p id="reach" class="links"><a [^>]*x\.com[^>]*>Follow me on X<\/a> <a id="report-bug" [^>]*>Report a bug<\/a><\/p>/);
  for (const one of ['preview', 'plain']) assert.doesNotMatch(read(one, 'dist/index.html'), /report-bug|Report a bug/, one);
});
await check('the picture for posts is small enough, and no visitor downloads it', () => {
  const file = join(folders.launch, 'dist/link-preview.png');
  const bytes = readFileSync(file);
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1200, 630]);
  assert(statSync(file).size < 600_000);
  assert(!read('launch', 'dist/sw.js').includes('link-preview'));
  return `${Math.round(statSync(file).size / 1000)} kB`;
});
await check('its code is that of Halfway, once it is fixed', () => {
  const letters = readFileSync(join(app, 'launch/link-preview.html'), 'utf8').match(/<pre>(.*?)<\/pre>/s)[1].replace(/<[^>]+>/g, '');
  const source = readFileSync(join(app, 'src/examples/halfway.rt'), 'utf8').replace('(low + high) / 2', 'low + (high - low) / 2').replace(/^ {4}\/\/.*\n/gm, '');
  assert(source.includes(letters), letters);
});

const { server, home } = await serve(() => {}, () => join(folders.launch, 'dist'));
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: process.getuid?.() === 0 ? ['--no-sandbox'] : [] });
await check('the tags, as a browser reads them', async () => {
  const page = await browser.newPage();
  for (const [path, canonical] of [['', ''], ['privacy.html', 'privacy'], ['licenses.html', 'licenses']]) {
    await page.goto(home + path);
    assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), SITE + canonical);
  }
  await page.goto(home);
  const tags = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('meta[property], meta[name="twitter:card"]')].map((one) => [one.getAttribute('property') ?? one.name, one.content])));
  assert.deepEqual([tags['og:type'], tags['og:url'], tags['og:image'], tags['twitter:card']], ['website', SITE, `${SITE}link-preview.png`, 'summary_large_image']);
  for (const name of ['og:title', 'og:description', 'og:image:alt']) assert(tags[name].length > 20 && tags[name].length < 200, name);
  assert.doesNotMatch(tags['og:title'] + tags['og:description'], /Anthropic|Claude/);
  // The title stays once the app runs, as search engines run it too.
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  assert.equal(await page.title(), 'RattleForge: write, run and prove Rattle in your browser');
  await page.close();
  return tags['og:title'];
});
for (const [width, height] of [[1440, 860], [1024, 768], [720, 900], [390, 844], [320, 640]]) await check(`the links to the code, ${width} pixels wide`, async () => {
  const small = width < 720;
  const userAgent = `Mozilla/5.0 (${small ? 'Linux; Android 10; K' : 'Windows NT 10.0; Win64; x64'}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 ${small ? 'Mobile ' : ''}Safari/537.36`;
  const context = await browser.newContext({ viewport: { width, height }, userAgent, ...(small ? { hasTouch: true, isMobile: true } : {}) });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) problems.push(message.text()); });
  await page.goto(home);
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  const inside = (box) => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
  const link = (where) => page.locator(`${where} a[href="${CODE}"]`);
  if (await page.locator('footer').isVisible()) assert(inside(await link('footer').boundingBox()), 'the bottom line');
  else {
    await page.click('#more-button');
    assert(inside(await link('#site').boundingBox()), 'the menu');
    if (shots) await page.screenshot({ path: join(shots, `launch-${width}-menu.png`) });
    await page.keyboard.press('Escape');
  }
  await page.evaluate(() => document.getElementById('about-page').showPopover());
  await link('#about-page').scrollIntoViewIfNeeded();
  assert(inside(await link('#about-page').boundingBox()), 'About');
  assert.deepEqual(await link('#about-page').evaluate((it) => [it.target, it.rel]), ['_blank', 'noopener noreferrer']);
  // The issue is filled in, with nothing of the reader's.
  const report = page.locator('#report-bug');
  assert(inside(await report.boundingBox()) && inside(await page.locator('#reach a', { hasText: 'Follow me on X' }).boundingBox()), 'Report a bug');
  const issue = new URL(await report.evaluate((it) => it.href));
  assert.equal(issue.origin + issue.pathname, `${CODE}/issues/new`);
  assert.deepEqual([...issue.searchParams.keys()], ['body']);
  const [asks, says] = issue.searchParams.get('body').split(/(?=^RattleForge )/m);
  assert.match(asks, /^\*\*What happened\?\*\*\s+\*\*How can we see it again\?\*\*\s+<!-- To show the code, you can add a share link\. -->\s+$/);
  assert.match(says, small ? /^RattleForge \d+\.\d+\.\d+ \(beta\), build [0-9a-f]{7,}\+? \d{4}-\d\d-\d\d\nBrowser: Chrome 160\nSystem: Android\n$/ : /^RattleForge \d+\.\d+\.\d+ \(beta\), build [0-9a-f]{7,}\+? \d{4}-\d\d-\d\d\nBrowser: Chrome 160\nSystem: Windows\n$/);
  assert.deepEqual(await report.evaluate((it) => [it.target, it.rel]), ['_blank', 'noopener noreferrer']);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (shots) await page.screenshot({ path: join(shots, `launch-${width}.png`) });
  await page.keyboard.press('Escape');
  await page.click('#run');
  await page.waitForFunction(() => document.getElementById('output').textContent.includes('Halfway from 10 to 20 is 15'));
  if (width === 1440) {
    await page.click('.cm-content');
    await page.keyboard.type('// my secret plan');
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.match(await page.locator('.cm-content').innerText(), /my secret plan/);
    assert.equal(await report.evaluate((it) => it.href), issue.href, 'the same with a program of the reader’s');
  }
  assert.deepEqual(problems, []);
  await context.close();
});
await browser.close();
server.close();
rmSync(place, { recursive: true, force: true });
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
