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

import { basename } from 'node:path';
import { siteFolder } from './site-folder.mjs';

const [out, name = 'rattleforge-preview'] = process.argv.slice(2);
if (!out) throw new Error('which folder?');
const site = siteFolder(out, { name, workers_dev: true }, `# RattleForge's preview

Built from web/app on the branch rattle-c by scripts/${basename(import.meta.url)}. Change it there, not here.
`);
site.edit('dist/_headers', /^\/\*\r?\n/m, (rule) => `${rule}  X-Robots-Tag: noindex, nofollow\n`);
console.log(site.folder);
