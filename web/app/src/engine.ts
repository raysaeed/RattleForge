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
  /** Whether overflows and bad indexes are noticed while the program runs. Older builds leave it out. */
  guarded?: boolean;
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
  run(source: string, options?: RunOptions): Promise<Result>;
}

export type Progress = (done: number, total: number) => void;

interface Module {
  loadRattle(options: { load: (name: string) => Promise<Uint8Array> }): Promise<Engine>;
}

/** Loads the compiler from the page's own files, and counts the bytes as they come. */
export async function loadEngine(onProgress: Progress): Promise<Engine> {
  const home = new URL('./engine/browser-run/', document.baseURI);
  const { loadRattle }: Module = await import(/* @vite-ignore */ new URL('rattle.mjs', home).href);
  let done = 0;
  let total = 0;
  return loadRattle({
    async load(name) {
      const isManifest = name === 'manifest.json';
      const response = await fetch(new URL(`dist/${name}`, home));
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
      if (isManifest) total = JSON.parse(new TextDecoder().decode(bytes)).download;
      return bytes;
    },
  });
}

/**
 * Whether the source starts in the Rust dialect, after any comments and other attributes. Plain Rattle has
 * no checks for overflows and bad indexes at run time, because its proofs rule them out. Nothing here checks
 * those proofs, so such a program can go on with a wrong value.
 */
export function isGuarded(source: string): boolean {
  const skip = /\s+|\/\/[^\n]*|\/\*[^]*?\*\/|#!\[(?!\s*dialect\b)[^\]]*\]/y;
  let start = 0;
  while (skip.test(source)) start = skip.lastIndex;
  return /^#!\[\s*dialect\s*\(\s*Rust\s*\)\s*\]/.test(source.slice(start, start + 200));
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
