// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Writes dist/licenses.html from the license files themselves, after each build: those in this
// repository for Rattle, AnTT and rattle-wasm, and those of the npm packages that Vite put in the page.
// The build fails if a part has no license file, so a new part can't slip in without one.

import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(app, '../..');
const dist = join(app, 'dist');

const tracked = execFileSync('git', ['ls-files', '-z', 'LICENSE', 'NOTICE', 'rattle', 'antt', 'tools/rattle-wasm', 'tools/prover-wasm/licenses'], {
  cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28,
}).split('\0');
const isLicense = (path) => /(^|\/)(LICEN[CS]E|NOTICE|COPYING|COPYRIGHT|UNLICENSE)[^/]*$/i.test(path);
/** License files in the repository whose path matches, as { name, text }. */
const files = (pattern) =>
  tracked.filter((path) => isLicense(path) && pattern.test(path)).map((path) => ({ name: path, text: readFileSync(join(repo, path), 'utf8') }));

function npm() {
  const list = join(dist, 'npm-licenses.json');
  const parts = JSON.parse(readFileSync(list, 'utf8')).map(({ name, version, text }) => ({ name: `${name} ${version}`, text }));
  rmSync(list);
  // Vite's list has only packages with code. A font is a package too.
  const { dependencies } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  for (const name of Object.keys(dependencies)) {
    if (parts.some((part) => part.name.startsWith(`${name} `))) continue;
    const folder = join(app, 'node_modules', name);
    const { version } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    parts.push({ name: `${name} ${version}`, text: readFileSync(join(folder, 'LICENSE'), 'utf8') });
  }
  // Vite adds a few lines of its own that load the page's parts.
  const vite = join(app, 'node_modules/vite');
  parts.push({
    name: `vite ${JSON.parse(readFileSync(join(vite, 'package.json'), 'utf8')).version}`,
    text: readFileSync(join(vite, 'LICENSE.md'), 'utf8').split('# Licenses of bundled dependencies')[0],
  });
  return parts;
}

const sections = [
  { title: 'RattleForge', about: 'This page. It is built from a copy of Rattle’s repository, so it carries that license and notice.', parts: files(/^(LICENSE|NOTICE)$/) },
  { title: 'Rattle', about: 'The compiler, its standard library and the example programs.', parts: files(/^rattle\/(LICENSE|NOTICE)$/) },
  { title: 'rattle-wasm', about: 'Turns compiled programs into WebAssembly, and runs them. RattleForge changed it.', parts: [
    ...files(/^tools\/rattle-wasm\/(LICENSE|NOTICE)$/),
    { name: 'tools/rattle-wasm/RATTLEFORGE-CHANGES.md', text: readFileSync(join(repo, 'tools/rattle-wasm/RATTLEFORGE-CHANGES.md'), 'utf8') },
  ] },
  { title: 'AnTT', about: 'The language of Rattle’s contracts and proofs, and the prover that checks them. RattleForge changed it to run in a browser.', parts: files(/^antt\/(LICENSE|NOTICE\.md)$/) },
  { title: 'Inside the prover', about: 'Rust’s standard library, and the packages that AnTT is built with.', parts: files(/^tools\/prover-wasm\/licenses\//) },
  { title: 'The editor, the lettering and the page’s own tools', about: 'Packages from npm.', parts: npm() },
  { title: 'Work that Rattle adapts', about: 'Rattle’s notice says what it took from each.', parts: files(/^rattle\/(compiler|library|logic|third_party)\//) },
  { title: 'Work that AnTT adapts', about: 'AnTT’s notice says what it took from each.', parts: files(/^antt\/third_party\//) },
];

const escape = (text) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
let count = 0;
const body = sections.map(({ title, about, parts }) => {
  if (!parts.length) throw new Error(`no license files for ${title}`);
  // The same text often lies in many folders. It is shown once, under every name.
  const texts = new Map();
  for (const { name, text } of parts) {
    if (!text?.trim()) throw new Error(`${name} has no license text`);
    texts.set(text, [...(texts.get(text) ?? []), name]);
  }
  count += parts.length;
  return `<section><h2>${escape(title)}</h2><p>${escape(about)}</p>${[...texts].map(([text, names]) =>
    `<details><summary>${names.map((name) => `<span>${escape(name)}</span>`).join('')}</summary><pre>${escape(text)}</pre></details>`).join('\n')}</section>`;
}).join('\n');

writeFileSync(join(dist, 'licenses.html'), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'">
<title>Licenses · RattleForge</title>
<meta name="color-scheme" content="dark light">
<link rel="icon" href="./icon.svg" type="image/svg+xml">
<script src="./theme.js"></script>
<style>
:root { color-scheme: light dark; }
:root[data-theme=light] { color-scheme: light; }
:root[data-theme=dark] { color-scheme: dark; }
body { margin: 0; padding: 32px max(16px, 6vw) 80px; background: light-dark(#f7f4ff, #120d24); color: light-dark(#1d1535, #f6f3ff); font: 16px/1.55 system-ui, 'Segoe UI', sans-serif; }
main { max-width: 900px; }
h1 { font-size: 34px; line-height: 1.1; margin: 20px 0 12px; }
h2 { font-size: 21px; margin: 40px 0 4px; }
p { margin: 0 0 12px; max-width: 68ch; }
a { color: light-dark(#d61f78, #ff6fb3); }
details { border-top: 1px solid light-dark(#ddd3f3, #372c57); }
summary { padding: 10px 0; cursor: pointer; font-weight: 550; overflow-wrap: anywhere; }
summary span:not(:last-child)::after { content: ', '; }
pre { margin: 0 0 16px; padding: 14px; overflow-x: auto; border-radius: 16px; white-space: pre-wrap; background: light-dark(#fff, #1b1433); font: 13px/1.5 ui-monospace, Consolas, monospace; }
:focus-visible { outline: 3px solid light-dark(#d61f78, #ff6fb3); outline-offset: 2px; }
</style>
</head>
<body><main>
<p><a href="./">Back to the editor</a></p>
<h1>Licenses</h1>
<p>RattleForge is an independent project, not made or endorsed by Anthropic. It is made of the work below, and these are the full texts of each license and notice.</p>
${body}
</main></body>
</html>
`);
console.log(`dist/licenses.html: ${count} license files`);
