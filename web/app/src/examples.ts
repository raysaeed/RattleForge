// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// All but the first two are Rattle's own test programs, taken unchanged from rattle/ when the page is built.

import { proofs } from './example-proofs.ts';
import contracts from './examples/contracts.rt?raw';
import halfway from './examples/halfway.rt?raw';
import hello from '../../../rattle/tests/programs/hello/src/main.rt?raw';
import maze from '../../../rattle/tests/first_programs/maze/src/main.rt?raw';
import life from '../../../rattle/tests/first_programs/life/src/main.rt?raw';
import words from '../../../rattle/tests/first_programs/word_frequency/src/main.rt?raw';
import lander from '../../../rattle/tests/first_programs/lunar_lander/src/main.rt?raw';
import bank from '../../../rattle/tests/first_programs/bank/src/main.rt?raw';
import games from '../../../rattle/tests/first_programs/tic_tac_toe/src/main.rt?raw';
import primes from '../../../rattle/tests/first_programs/prime_explorer/src/main.rt?raw';
import head from '../../../rattle/tests/programs/head/src/main.rt?raw';
import matrix from '../../../rattle/tests/first_programs/matrix_product/src/main.rt?raw';
import macros from '../../../rattle/tests/programs/macros/src/main.rt?raw';

export interface Example {
  id: string;
  name: string;
  about: string;
  source: string;
  /** Has `requires` and `ensures`, so Prove has something to check. */
  contracts?: true;
  /** Its specs and proofs, by path. Without any, the prover still tries the library's tactic. */
  files?: Record<string, string>;
  stdin?: string;
}

export const examples: Example[] = [
  // The first one is what a new reader sees.
  { id: 'halfway', name: 'Halfway', about: 'Runs fine. Prove finds the bug', source: halfway, contracts: true },
  { id: 'contracts', name: 'Split the bill', about: 'What functions need and promise', source: contracts, contracts: true, files: proofs.contracts },
  { id: 'maze', name: 'Maze', about: 'Finds the shortest way out', source: maze },
  { id: 'hello', name: 'Hello', about: 'Prints one line', source: hello },
  { id: 'life', name: 'Game of Life', about: 'A glider that comes back around', source: life },
  { id: 'words', name: 'Word count', about: 'The most common words in a text', source: words },
  { id: 'lander', name: 'Lunar lander', about: 'Five pilots try to land softly', source: lander },
  { id: 'bank', name: 'Bank', about: 'Moves money, refuses bad transfers', source: bank },
  { id: 'games', name: 'Tic-tac-toe', about: 'Plays out recorded games', source: games },
  { id: 'primes', name: 'Primes', about: 'Primes, twins and factors', source: primes },
  { id: 'matrix', name: 'Matrix product', about: 'Ends in a panic, on purpose', source: matrix },
  {
    id: 'head',
    name: 'First line',
    about: 'Reads input, prints its first line',
    source: head,
    contracts: true,
    files: proofs.head,
    stdin: 'This line gets printed.\nThis one doesn’t.\n',
  },
  { id: 'macros', name: 'Contracts and macros', about: 'Prints nothing, exits with 20', source: macros, contracts: true, files: proofs.macros },
];

/** The function of Halfway, as it is and as it should be. */
const broken = /#\[never_panics\][^]*?\n\}/.exec(halfway)![0];
const fixed = broken.replace(/( {4}).*\/ 2\n[^]*\n\}$/, '$1low + (high - low) / 2\n}');

/** Halfway with its bug fixed, or with it back. Null if the reader has written something else there. */
export const fixHalfway = (text: string, back = false): string | null => {
  const [from, to] = back ? [fixed, broken] : [broken, fixed];
  return text.includes(from) ? text.replace(from, () => to) : null;
};

export const starter = `#![dialect(Rust)]

fn main() {
    println!("Hello from Rattle");
}
`;
