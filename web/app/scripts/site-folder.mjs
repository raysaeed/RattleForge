// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What preview.mjs and launch.mjs share: a folder with a copy of dist/ and what wrangler needs to send it.

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WRANGLER = '4.177.0';
const NODE = '24';
const DATE = '2026-12-22'; // of the Workers runtime; no code of ours runs in it

export const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Makes the folder, which mustn't exist yet. `worker` is what is special about its wrangler.jsonc. */
export function siteFolder(out, { name, ...worker }, readme) {
  const folder = resolve(out);
  if (existsSync(folder)) throw new Error(`${folder} exists`);
  mkdirSync(folder, { recursive: true });
  cpSync(join(app, 'dist'), join(folder, 'dist'), { recursive: true });
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const write = (path, text) => writeFileSync(join(folder, path), text);
  write('wrangler.jsonc', json({ $schema: './node_modules/wrangler/config-schema.json', name, compatibility_date: DATE, ...worker, preview_urls: false, assets: { directory: './dist' } }));
  write('package.json', json({ name, private: true, scripts: { deploy: 'wrangler deploy' }, devDependencies: { wrangler: WRANGLER } }));
  write('.node-version', `${NODE}\n`);
  write('.gitignore', 'node_modules/\n.wrangler/\n');
  write('.gitattributes', '* -text\n');
  write('README.md', readme);
  execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: folder, stdio: 'inherit' });
  /** Changes a file of the folder in one place, and never by half: a place that isn't there is an error. */
  function edit(path, place, change) {
    const text = readFileSync(join(folder, path), 'utf8');
    const changed = text.replace(place, change);
    if (changed === text) throw new Error(`${path} has no ${place}`);
    write(path, changed);
  }
  return { folder, edit };
}
