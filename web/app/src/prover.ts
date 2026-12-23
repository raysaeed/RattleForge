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

export async function removeProver(): Promise<void> {
  await (await load()).removeProver();
  prover = null;
}
