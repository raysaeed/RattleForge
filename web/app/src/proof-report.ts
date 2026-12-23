// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What Prove found, for other parts of the page. `proof.report()` in main.ts gives it at any time, and `onReport` of
// createProof gets it whenever it changes. Only proof.ts makes one.

import type { Contracts } from './contracts.ts';
import type { Reason } from './refusal.ts';

export interface ProofReport {
  /** Exactly the text that this is about. Null while nothing was found, or while the first part still runs. */
  about: { text: string; files: Record<string, string> } | null;
  /** The editor has another text by now, so none of this is about what the reader sees. */
  stale: boolean;
  /**
   * The program's own code, which comes first.
   *
   *   proved   every contract and proof in the code was accepted, for every input. It takes the library's as true.
   *            The page says "Your code is proved"
   *   nothing  the code promises nothing, so there is nothing to call proved, even if `whole` passed
   *   open     something isn't proved, or a contract has a mistake: `reasons` says what, and on which line
   *   failed   the prover couldn't say: no memory, too slow, too old a browser. `status` and `detail` say why
   */
  own: { state: 'idle' | 'load' | 'work' | 'proved' | 'open' | 'nothing' | 'stopped' | 'failed'; status: string; detail: string; contracts: Contracts | null; reasons: Reason[]; seconds: number | null };
  /**
   * The library code that the program uses, which is checked only if the reader asks, and after `own` was accepted.
   *
   *   none     it didn't run: it wasn't asked for, or `own` wasn't accepted
   *   passed   the code and all of the library that it uses are proved together, with no axiom. It still isn't about the
   *            WebAssembly that Run uses, so say "the library code is proved too" and not "verified"
   *   refused  the library code that it uses isn't proved. `own` still stands
   *   failed   it didn't finish, which says nothing of the program. `own` still stands
   *   stopped  the reader canceled it. `own` still stands
   */
  whole: { state: 'none' | 'load' | 'work' | 'passed' | 'refused' | 'stopped' | 'failed'; status: string; detail: string; seconds: number | null };
}
