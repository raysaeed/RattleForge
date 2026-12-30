// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Makes the folder of the real site, https://rattleforge.raysaeed.com, from dist/. It puts nothing online. Beside
// the preview's, it lets search engines in, and has what a post shows of a link to it (launch/link-preview.png).
// Run `npm run build` first.
//
//   node scripts/launch.mjs FOLDER             a folder that doesn't exist yet
//   node scripts/launch.mjs FOLDER --github    with links to the code and to report a bug, for when anyone can open them
//
// `npx wrangler deploy` in the folder puts the site online, and gives it its address.

import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, siteFolder } from './site-folder.mjs';

const HOST = 'rattleforge.raysaeed.com';
const SITE = `https://${HOST}/`;
const CODE = 'https://github.com/raysaeed/RattleForge';
const TITLE = 'RattleForge: write, run and prove Rattle code in your browser';
const ABOUT = 'Free, and your code stays on your device. An independent project, in beta.';
const PICTURE = 'link-preview.png';
const ALT = 'The words “Write, run and prove Rattle code in your browser” beside a short function marked “Your code is proved”.';

const options = process.argv.slice(2);
const [out] = options.filter((one) => !one.startsWith('--'));
if (!out) throw new Error('which folder?');
const site = siteFolder(out, { name: 'rattleforge', workers_dev: false, routes: [{ pattern: HOST, custom_domain: true }] }, `# RattleForge's site

Built from web/app on the branch rattle-c by scripts/launch.mjs. Change it there, not here.
`);
const dist = join(site.folder, 'dist');
if (/noindex/i.test(readFileSync(join(dist, '_headers'), 'utf8'))) throw new Error('dist/ keeps search engines away');
cpSync(join(app, 'launch', PICTURE), join(dist, PICTURE));

// Open Graph's tags (https://ogp.me). X reads them too, but for the shape of its card.
const tag = (kind, name, content) => `<meta ${kind}="${name}" content="${content}">\n`;
const canonical = (path) => `<link rel="canonical" href="${SITE}${path}">\n`;
site.edit('dist/index.html', '</head>', (end) => canonical('')
  + tag('property', 'og:type', 'website') + tag('property', 'og:site_name', 'RattleForge') + tag('property', 'og:url', SITE)
  + tag('property', 'og:title', TITLE) + tag('property', 'og:description', ABOUT)
  + tag('property', 'og:image', SITE + PICTURE) + tag('property', 'og:image:type', 'image/png') + tag('property', 'og:image:width', 1200) + tag('property', 'og:image:height', 630)
  + tag('property', 'og:image:alt', ALT) + tag('name', 'twitter:card', 'summary_large_image') + end);
// (Cloudflare serves these two without .html)
const others = ['privacy', 'licenses'];
for (const name of others) site.edit(`dist/${name}.html`, '</head>', (end) => canonical(name) + end);

// For search engines: every page by its address (https://www.sitemaps.org/protocol.html), and where that list is.
writeFileSync(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${['', ...others].map((path) => `  <url><loc>${SITE}${path}</loc></url>\n`).join('')}</urlset>
`);
writeFileSync(join(dist, 'robots.txt'), `User-agent: *
Allow: /

Sitemap: ${SITE}sitemap.xml
`);

if (options.includes('--github')) {
  const link = (look = '') => `<a${look} href="${CODE}" target="_blank" rel="noopener noreferrer">GitHub</a>`;
  const licenses = '<a href="./licenses.html">Licenses</a>';
  site.edit('dist/index.html', `${licenses}</span>\n</footer>`, (it) => it.replace(licenses, `${licenses} ${link()}`));
  site.edit('dist/index.html', `${licenses}</p>`, (it) => it.replace(licenses, `${licenses} ${link()}`));
  // (src/report.ts fills the issue in)
  site.edit('dist/index.html', '<p id="reach"><a ', (it) => it.replace('>', ' class="links">'));
  site.edit('dist/index.html', 'Follow me on X</a></p>', (it) => it.replace('</p>', ` <a id="report-bug" href="${CODE}/issues/new" target="_blank" rel="noopener noreferrer">Report a bug</a></p>`));
  site.edit('dist/index.html', '<a class="ghost" href="./privacy.html">', (it) => `${link(' class="ghost"')}\n      ${it}`);
}
// Straight to the addresses that Cloudflare gives them, as NAME.html only forwards to /NAME. Other servers know no
// address but the file's own, so dist/ keeps that. The offline worker answers both.
site.edit('dist/index.html', /href="\.\/(privacy|licenses)\.html"/g, 'href="./$1"');
// The list of what works offline has the hash of each page, and these have changed.
execFileSync(process.execPath, [join(app, 'scripts/offline.mjs'), dist], { stdio: 'inherit' });
console.log(site.folder);
