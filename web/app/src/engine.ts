// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The shape of the compile-and-run function, as tools/browser-run documents it. The page knows the
// compiler only through this file.

export interface Mistake {
  message: string;
  /** Lines and columns start at 1. Columns and lengths count code points. */
  line: number;
  column: number;
  length: number;
  notes: Omit<Mistake, 'notes'>[];
}

export type Stage = 'compile' | 'run';

export interface Result {
  outcome: 'errors' | 'finished' | 'crashed' | 'stopped' | 'failed';
  stage: Stage;
  mistakes: Mistake[];
  errors: string;
  message: string;
  status: number | null;
  stdout: Uint8Array;
  stderr: Uint8Array;
  warnings: string[];
  times: { compile?: number; run?: number; firstOutput?: number; total?: number };
}

export interface RunOptions {
  stdin?: string;
  args?: string[];
  timeLimit?: number;
  outputLimit?: number;
  signal?: AbortSignal;
  onStage?: (stage: Stage) => void;
  onOutput?: (stream: 'stdout' | 'stderr', bytes: Uint8Array) => void;
}

export interface Engine {
  /**
   * Whether overflows and bad indexes are noticed while the program runs. They aren't in plain Rattle, whose
   * proofs rule them out. Nothing here checks those proofs, so such a program can go on with a wrong value.
   */
  guarded(source: string): boolean;
  run(source: string, options?: RunOptions): Promise<Result>;
}

export type Progress = (done: number, total: number) => void;

interface Module {
  guarded: Engine['guarded'];
  loadRattle(options: { load: (name: string) => Promise<Uint8Array> }): Promise<Pick<Engine, 'run'>>;
}

/** Loads the compiler from the page's own files, and counts the bytes as they come. */
export async function loadEngine(onProgress: Progress): Promise<Engine> {
  const home = new URL('./engine/browser-run/', document.baseURI);
  const { guarded, loadRattle }: Module = await import(/* @vite-ignore */ new URL('rattle.mjs', home).href);
  let done = 0;
  let total = 0;
  let files: Record<string, { sha256: string }> = {};
  const { run } = await loadRattle({
    async load(name) {
      const isManifest = name === 'manifest.json';
      const address = new URL(`dist/${name}`, home);
      // The names stay the same from one version to the next. With its hash in the address, a file that the
      // browser kept from an older version is never taken for the new one.
      if (!isManifest) address.search = files[name].sha256.slice(0, 16);
      const response = await fetch(address, { cache: isManifest ? 'no-cache' : 'default' });
      if (!response.ok || !response.body) throw new Error(`can't load ${name}: ${response.status}`);
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      for (const reader = response.body.getReader(); ; ) {
        const part = await reader.read();
        if (part.done) break;
        chunks.push(part.value);
        if (isManifest) continue;
        done += part.value.length;
        onProgress(Math.min(done, total), total);
      }
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      if (isManifest) ({ download: total, files } = JSON.parse(new TextDecoder().decode(bytes)));
      return bytes;
    },
  });
  return { guarded, run };
}

/** What this browser lacks, in words for the reader, or null if it can run programs. */
export function missingFeature(): string | null {
  if (typeof WebAssembly !== 'object' || typeof Worker !== 'function') {
    return 'This browser can’t run WebAssembly, which RattleForge is made of.';
  }
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer !== 'function') {
    return 'This page was opened in a way that blocks running programs.';
  }
  return null;
}
