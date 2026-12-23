// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The one place that knows the prover, tools/prover-wasm. Nothing of it loads before the first proof.

export interface ProofResult {
  outcome: 'accepted' | 'refused' | 'stopped' | 'broke';
  /** The prover's own words, where it refused. */
  text: string;
  message: string;
  kind: 'disk' | 'memory' | 'network' | '';
  times: { load?: number; theorem?: number; typing?: number; total?: number };
  memory: Record<string, { compiler: number; antt: number }>;
}

export type ProofStage = 'load' | 'theorem' | 'typing';

export interface Prover {
  /** In bytes, what is downloaded once, and what it takes on the disk. */
  download: number;
  disk: number;
  prove(sources: Record<string, string>, options: {
    signal: AbortSignal;
    onStage: (stage: ProofStage) => void;
    onDownload: (done: number, total: number) => void;
  }): Promise<ProofResult>;
}

interface Module {
  DEFAULT_PROOFS: string;
  missing(): string[];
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

export const missing = async () => (await load()).missing();

export async function getProver(): Promise<Prover> {
  const { loadProver } = await load();
  prover ??= loadProver({ base: new URL('dist/', home).href });
  prover.catch(() => (prover = null));
  return prover;
}

export async function removeProver(): Promise<void> {
  await (await load()).removeProver();
  prover = null;
}
