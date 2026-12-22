// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Compares what the front end left in one folder with what the native compiler left in another.
//
// A case matches only if the exit code, stdout, stderr and the output file are all the same bytes. If
// the native compiler accepts the program, both have to write an output that isn't empty. If it refuses
// the program, both have to print why and write no output. A crash or a trap never matches.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

function read(folder, name) {
  const path = join(folder, name);
  return existsSync(path) ? readFileSync(path) : null;
}

export function compare(native, mine, result) {
  const exit = read(native, 'exit')?.toString() ?? '';
  const wanted = /^\d+$/.test(exit) ? Number(exit) : null;
  const differences = [];
  if (wanted !== 0 && wanted !== 1) differences.push('native did not end as a compiler should');
  if (result.reason !== 'exit' && result.reason !== 'returned') differences.push('crash');
  if (result.status !== wanted) differences.push('exit');
  for (const name of ['stdout', 'stderr']) {
    const [a, b] = [read(native, name), read(mine, name)];
    if (a === null || b === null || !a.equals(b)) differences.push(name);
  }
  const errors = read(native, 'stderr')?.length ?? 0;
  const [a, b] = [read(native, 'output'), read(mine, 'output')];
  if (wanted === 0) {
    if (a === null || a.length === 0) differences.push('native wrote no output');
    if (b === null || b.length === 0) differences.push('no output');
    if (a !== null && b !== null && !a.equals(b)) differences.push('output');
  } else {
    if (errors === 0) differences.push('native printed no error');
    if (a !== null || b !== null) differences.push('output of a refused program');
  }
  return {
    ...result,
    native: wanted,
    bytes: b?.length ?? null,
    sha256: b && sha(b),
    nativeBytes: a?.length ?? null,
    nativeSha256: a && sha(a),
    errorBytes: errors,
    differences,
    match: differences.length === 0,
  };
}
