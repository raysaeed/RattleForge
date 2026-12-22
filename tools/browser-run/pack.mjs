// build.sh runs this: WORK_DIR's files into DIST_DIR, compressed, with a manifest.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const [work, dist] = process.argv.slice(2);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const files = {};
let total = 0;

function put(name, bytes) {
  if (bytes.length === 0) throw new Error(`${name} is empty`);
  const packed = gzipSync(bytes, { level: 9 });
  writeFileSync(join(dist, `${name}.gz`), packed);
  files[`${name}.gz`] = { bytes: bytes.length, compressed: packed.length, sha256: sha256(bytes) };
  total += packed.length;
  console.log(`${sha256(bytes)}  ${name}: ${bytes.length} bytes, ${packed.length} compressed`);
}

const library = [];
const chunks = [];
let offset = 0;
for (const crate of ['core', 'os', 'access', 'global', 'alloc', 'heap', 'std']) {
  for (const [folder, kind] of [['stage', 'interface'], ['stage', 'codegen-interface'], ['mir', 'rtm']]) {
    const bytes = readFileSync(join(work, folder, `${crate}.${kind}`));
    if (bytes.length === 0) throw new Error(`${crate}.${kind} is empty`);
    library.push({ name: `${crate}.${kind}`, offset, bytes: bytes.length });
    chunks.push(bytes);
    offset += bytes.length;
  }
}
put('rattle-frontend.wasm', readFileSync(join(work, 'modules/rattle-frontend.wasm')));
put('rattle-wasm.wasm', readFileSync(join(work, 'modules/rattle-wasm.wasm')));
put('library.pack', Buffer.concat(chunks));
writeFileSync(join(dist, 'manifest.json'), `${JSON.stringify({ upstream: '3237c1496bb7566637d2bacf51c67d8c984d4e56', download: total, files, library }, null, 1)}\n`);
console.log(`download: ${total} bytes`);
