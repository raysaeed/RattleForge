// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The one place that knows the prover, tools/prover-wasm. Nothing of it loads before the first proof.

import { patiently, type Patience } from './patient.ts';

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
  /** Counts what is kept, so a break takes nothing back. While `lost`, the line is cut and it tries again by itself. */
  onDownload: (done: number, total: number, lost?: boolean) => void;
  onLost?: Patience['onLost'];
}

export interface Held { done: number; total: number }

/** An event of the document: the prover came to this device, or was removed. */
export const PROVER_CHANGED = 'prover-changed';

export interface Prover {
  /** All that it may download, in bytes. */
  download: number;
  /**
   * Gets all that a program's own proofs need, and with `whole` what the check of the library does too. Proves nothing.
   * Later ones then need no network. A proof that starts meanwhile ends it, and it goes on from there next time.
   */
  prepare(options: { whole: boolean; signal: AbortSignal; onDownload: Options['onDownload']; onLost?: Options['onLost'] }): Promise<Omit<ProofResult, 'outcome'> & { outcome: 'ready' | 'stopped' | 'broke' }>;
  /** How much of the download is on this device already, in bytes. */
  held(): Promise<{ own: Held; whole: Held }>;
  /** The contracts and proofs of the program's own code. */
  prove(sources: Record<string, string>, options: Options): Promise<ProofResult>;
  /** Upstream's verdict on the whole program: its own code, and the library code that it uses. */
  verify(theorem: Uint8Array, options: Options): Promise<ProofResult>;
}

interface Module {
  DEFAULT_PROOFS: string;
  missing(whole?: 'whole'): string[];
  loadProver(options: { base: string; again: typeof patiently }): Promise<Prover>;
  removeProver(): Promise<void>;
}

const home = new URL('./engine/prover-wasm/', document.baseURI);
let module: Promise<Module> | null = null;
let prover: Promise<Prover> | null = null;
let preparing: AbortController | null = null;
let proofs = 0;
/** Whether a proof or a check of the library is on its way. */
export const isProving = () => proofs > 0;

type Told = (lost: boolean) => void;
/** Whoever waits for the prover's own code, which may have been asked for by someone else before. */
const waiting = new Set<Told>();
let lost = false;
const tell: Told = (now) => {
  lost = now;
  for (const it of waiting) it(now);
};
/** Tells `it` when the line is cut while the prover's own code comes, and when it's back, until the answer is called. */
export function watchLine(it: Told): () => void {
  waiting.add(it);
  if (lost) it(true);
  return () => { waiting.delete(it); };
}

function load(): Promise<Module> {
  // (a browser may remember that an address gave nothing, so each try has one of its own)
  module ??= patiently((n) => import(/* @vite-ignore */ new URL(`page.mjs${n ? `?${n}` : ''}`, home).href), { onLost: tell });
  module.catch(() => { module = null; lost = false; });
  return module;
}

/** What this browser lacks for a program's own proofs, or for the check of the library too. */
export const missing = async (whole?: 'whole') => (await load()).missing(whole);

export async function getProver(): Promise<Prover> {
  const { loadProver } = await load();
  prover ??= loadProver({ base: new URL('dist/', home).href, again: (job, how) => patiently(job, { onLost: tell, ...how }) }).then((made) => ({
    ...made,
    prove: (sources, options) => alone(() => made.prove(sources, options)),
    verify: (theorem, options) => alone(() => made.verify(theorem, options)),
    async prepare(options) {
      const own = (preparing = new AbortController());
      try { return await made.prepare({ ...options, signal: AbortSignal.any([options.signal, own.signal]) }); } finally {
        if (preparing === own) preparing = null;
      }
    },
  }));
  prover.catch(() => { prover = null; lost = false; });
  return prover;
}

/** What Prove still has to download, in bytes, or what the check of the library adds to that. */
export async function toDownload(part: 'own' | 'library'): Promise<number> {
  const { own, library } = await heldParts();
  const { done, total } = part === 'own' ? own : library;
  return total - done;
}

/** How much of each part is on this device: what Prove needs, and what the check of the library needs on top of that. */
export async function heldParts(): Promise<{ own: Held; library: Held }> {
  const { own, whole } = await (await getProver()).held();
  return { own, library: { done: whole.done - own.done, total: whole.total - own.total } };
}

/** What each part takes on the disk, in bytes: 1.28 GB measured, and 3.10 GB with both. */
const DISK = { own: 1.3e9, library: 1.83e9 };
const gigabytes = (bytes: number) => (bytes < 0.95e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

const ROOM = 'prover-room';
/**
 * Whether the browser would take a file of that size. It isn't written, only asked for, so that takes no time. This
 * goes by the browser's own limit, which `estimate` keeps from pages: Chrome says 10 GB there, also in a private window.
 */
async function takes(size: number): Promise<boolean> {
  try {
    const root = await navigator.storage.getDirectory();
    try {
      const file = await (await root.getFileHandle(ROOM, { create: true })).createWritable();
      try { await file.truncate(size); } finally { await file.abort(); }
    } finally { await root.removeEntry(ROOM); }
  } catch (error) {
    return (error as Error).name !== 'QuotaExceededError';
  }
  return true;
}

/**
 * Says so if this browser hasn't the room for what a part would still download, or gives an empty text. All that it
 * tells is rough, as its limits go by the size of the disk and not by what is free on it. So whoever wants to can go
 * on, and a disk that is full all the same still ends the download.
 */
export async function lacksRoom(part: 'own' | 'library'): Promise<string> {
  const { done, total } = (await heldParts())[part];
  const needs = total ? Math.ceil(DISK[part] * (1 - done / total)) : 0;
  if (!needs) return '';
  const { quota = Infinity, usage = 0 } = await navigator.storage?.estimate?.().catch(() => ({} as StorageEstimate)) ?? {};
  const room = Math.max(0, quota - usage);
  if (room >= needs && await takes(needs)) return '';
  return `${part === 'own' ? 'Prove' : 'The library check'} needs ${gigabytes(needs)}${done || part === 'library' ? ' more' : ''} of disk space, and this browser has ${room < needs ? `room for about ${gigabytes(room)}` : 'less than that'}. ${PRIVATE}`;
}
/** The same for the reader. Wherever the size of a download stands, this comes right after it. */
export const SPACE = { own: gigabytes(DISK.own), library: gigabytes(DISK.library) };
/** Such a window gets far less room than a normal one, and that's the likeliest reason. */
export const PRIVATE = 'If this is a private or incognito window, open the page in a normal one, or try another browser.';

/** A proof reads the file that a download writes, so only one of them can have it. */
async function alone(work: () => Promise<ProofResult>): Promise<ProofResult> {
  proofs++;
  try {
    preparing?.abort();
    await navigator.locks.request('rattleforge-prover', () => {}); // (which page-worker.mjs holds while it writes)
    const result = await work();
    // The next proof looks again at what is on the disk, in case something cleared it.
    if (result.outcome === 'broke' && result.kind !== 'axioms') prover = null;
    if (result.times.load !== undefined) document.dispatchEvent(new Event(PROVER_CHANGED));
    return result;
  } finally { proofs--; }
}

/** Whether any file of the prover is on this device: all of it, a part, or what a download left when it broke off. */
export async function isHere(): Promise<boolean> {
  try {
    for await (const name of (await navigator.storage.getDirectory()).keys()) if (name.startsWith('prover-') && name !== ROOM) return true;
  } catch { /* a browser that keeps no files for pages */ }
  return false;
}

export async function removeProver(): Promise<void> {
  await (await load()).removeProver();
  prover = null;
  document.dispatchEvent(new Event(PROVER_CHANGED));
}
