// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The examples are Rattle's own test programs, taken unchanged from rattle/ when the page is built.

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
  stdin?: string;
}

export const examples: Example[] = [
  { id: 'maze', name: 'Maze', about: 'Finds the shortest way out', source: maze },
  { id: 'hello', name: 'Hello', about: 'Prints one line', source: hello },
  { id: 'life', name: 'Game of Life', about: 'A glider that comes back to where it began', source: life },
  { id: 'words', name: 'Word count', about: 'The most common words in a text', source: words },
  { id: 'lander', name: 'Lunar lander', about: 'Five pilots try to land softly', source: lander },
  { id: 'bank', name: 'Bank', about: 'Moves money, and refuses bad transfers', source: bank },
  { id: 'games', name: 'Tic-tac-toe', about: 'Plays out recorded games', source: games },
  { id: 'primes', name: 'Primes', about: 'Primes, twins and factors', source: primes },
  {
    id: 'head',
    name: 'First line',
    about: 'Reads the input and prints its first line',
    source: head,
    stdin: 'This line gets printed.\nThis one doesn’t.\n',
  },
  { id: 'matrix', name: 'Matrix product', about: 'Ends in a panic: an index is out of bounds', source: matrix },
  { id: 'macros', name: 'Contracts and macros', about: 'Prints nothing, ends with exit code 20', source: macros },
];

export const starter = `#![dialect(Rust)]

fn main() {
    println!("Hello from Rattle");
}
`;
