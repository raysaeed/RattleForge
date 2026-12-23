// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Packs dist/ for a Windows PC, as release/RattleForge-windows.zip. Run `npm run build` first.

import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const release = join(app, 'release');
const folder = join(release, 'RattleForge');
rmSync(release, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
for (const name of readdirSync(join(app, 'windows'))) {
  // Windows needs its own line endings in a .cmd, whatever git did to them here.
  writeFileSync(join(folder, name), readFileSync(join(app, 'windows', name), 'utf8').replace(/\r?\n/g, '\r\n'));
}
cpSync(join(app, 'dist'), join(folder, 'page'), { recursive: true });
execFileSync('zip', ['-q', '-r', '-X', '-n', '.zst:.gz:.woff2', 'RattleForge-windows.zip', 'RattleForge'], { cwd: release });
console.log('release/RattleForge-windows.zip');
