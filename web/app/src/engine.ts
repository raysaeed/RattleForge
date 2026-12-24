// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The shape of the compile-and-run function, as tools/browser-run documents it. The page knows the
// compiler only through this file.

import { patiently, unwell, type Patience } from './patient.ts';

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
export async function loadEngine(onProgress: Progress, onLost?: Patience['onLost']): Promise<Engine> {
  const home = new URL('./engine/browser-run/', document.baseURI);
  const { guarded, loadRattle }: Module = await patiently((n) => import(/* @vite-ignore */ new URL(`rattle.mjs${n ? `?${n}` : ''}`, home).href), { onLost });
  let done = 0;
  let total = 0;
  const { run } = await loadRattle({
    load: (name) => patiently(async () => {
      const isManifest = name === 'manifest.json';
      // The names stay the same from one version to the next, so the browser has to ask whether its copy is still
      // right. Once sw.js has the page's files, it answers, and nothing is asked. It asks for the same addresses,
      // so a first visit downloads each file once.
      const response = await fetch(new URL(`dist/${name}`, home), { cache: 'no-cache' });
      if (!response.ok || !response.body) throw unwell(response.status, `can't load ${name}: ${response.status}`);
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let came = 0;
      const count = (bytes: number) => {
        if (isManifest) return;
        came += bytes;
        done += bytes;
        onProgress(Math.min(done, total), total);
      };
      try {
        for (const reader = response.body.getReader(); ; ) {
          const part = await reader.read();
          if (part.done) break;
          chunks.push(part.value);
          count(part.value.length);
        }
      } catch (error) {
        count(-came); // (it comes again as a whole)
        throw error;
      }
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      if (isManifest) ({ download: total } = JSON.parse(new TextDecoder().decode(bytes)));
      return bytes;
    }, { onLost }),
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
