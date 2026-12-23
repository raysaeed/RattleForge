// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Makes the folder that Cloudflare's build servers put online as a preview: dist/ as it is, what wrangler needs to
// send it, and a header that keeps search engines away. The header is only in the copy, never in dist/ itself.
// Run `npm run build` first.
//
//   node scripts/preview.mjs FOLDER [NAME]     a folder that doesn't exist yet; the Worker is rattleforge-preview if no name is given
//
// Cloudflare's builds install what package-lock.json names by themselves, so they need no build command. The deploy
// command is `npx wrangler deploy`.

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WRANGLER = '4.177.0';
const NODE = '24';
const DATE = '2026-12-22'; // of the Workers runtime; no code of ours runs in it

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [out, name = 'rattleforge-preview'] = process.argv.slice(2);
if (!out) throw new Error('which folder?');
const folder = resolve(out);
if (existsSync(folder)) throw new Error(`${folder} exists`);
mkdirSync(folder, { recursive: true });
cpSync(join(app, 'dist'), join(folder, 'dist'), { recursive: true });

const headers = readFileSync(join(app, 'dist/_headers'), 'utf8');
const marked = headers.replace(/^\/\*\r?\n/m, (rule) => `${rule}  X-Robots-Tag: noindex, nofollow\n`);
if (marked === headers) throw new Error('_headers has no rule for every file');
writeFileSync(join(folder, 'dist/_headers'), marked);

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
writeFileSync(join(folder, 'wrangler.jsonc'), json({ $schema: './node_modules/wrangler/config-schema.json', name, compatibility_date: DATE, workers_dev: true, preview_urls: false, assets: { directory: './dist' } }));
writeFileSync(join(folder, 'package.json'), json({ name, private: true, scripts: { deploy: 'wrangler deploy' }, devDependencies: { wrangler: WRANGLER } }));
writeFileSync(join(folder, '.node-version'), `${NODE}\n`);
writeFileSync(join(folder, '.gitignore'), 'node_modules/\n.wrangler/\n');
writeFileSync(join(folder, '.gitattributes'), '* -text\n');
writeFileSync(join(folder, 'README.md'), `# RattleForge's preview

Built from web/app on the branch rattle-c by scripts/preview.mjs. Change it there, not here.
`);
execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: folder, stdio: 'inherit' });
console.log(folder);
