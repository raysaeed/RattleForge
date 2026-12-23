// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The one place that knows the prover, tools/prover-wasm. Nothing of it loads before the first proof.

export interface ProofResult {
  outcome: 'accepted' | 'refused' | 'stopped' | 'broke';
  /** The prover's own words, where it refused. */
  text: string;
  message: string;
  kind: 'disk' | 'memory' | 'network' | 'axioms' | '';
  /** What `verify` needs, if `prove` accepted the program. */
  theorem: Uint8Array | null;
  times: { load?: number; theorem?: number; typing?: number; verdict?: number; total?: number };
  memory: Record<string, { compiler: number; antt: number }>;
}

export type ProofStage = 'load' | 'theorem' | 'typing' | 'verdict';

interface Options {
  signal: AbortSignal;
  onStage: (stage: ProofStage) => void;
  onDownload: (done: number, total: number) => void;
}

export interface Prover {
  /** All that it may download, in bytes. */
  download: number;
  /** The contracts and proofs of the program's own code. */
  prove(sources: Record<string, string>, options: Options): Promise<ProofResult>;
  /** The final verdict on the whole program. */
  verify(theorem: Uint8Array, options: Options): Promise<ProofResult>;
}

interface Module {
  DEFAULT_PROOFS: string;
  missing(whole?: 'whole'): string[];
  loadProver(options: { base: string }): Promise<Prover>;
  removeProver(): Promise<void>;
}

const home = new URL('./engine/prover-wasm/', document.baseURI);
let module: Promise<Module> | null = null;
let prover: Promise<Prover> | null = null;

function load(): Promise<Module> {
  module ??= import(/* @vite-ignore */ new URL('page.mjs', home).href);
  module.catch(() => (module = null));
  return module;
}

/** What this browser lacks for a program's own proofs, or for the final check. */
export const missing = async (whole?: 'whole') => (await load()).missing(whole);

export async function getProver(): Promise<Prover> {
  const { loadProver } = await load();
  prover ??= loadProver({ base: new URL('dist/', home).href });
  prover.catch(() => (prover = null));
  return prover;
}

/** Whether any of it is on this device already. */
export async function isDownloaded(): Promise<boolean> {
  const root = await navigator.storage.getDirectory() as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };
  for await (const name of root.keys()) if (name.startsWith('prover-')) return true;
  return false;
}

export const downloadSize = async () => (await getProver()).download;

export async function removeProver(): Promise<void> {
  await (await load()).removeProver();
  prover = null;
}
