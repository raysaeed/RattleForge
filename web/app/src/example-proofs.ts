// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The specs and proofs of the examples that have any. Those of Rattle's own test programs are taken from rattle/
// when the page is built. They name their program's crate, and here every program's crate is called `program`.

import invariants from './examples/contracts-invariants.antt?raw';
import headInvariants from '../../../rattle/tests/programs/head/proofs/Invariants.antt?raw';
import headProofs from '../../../rattle/tests/programs/head/proofs/Lib.antt?raw';
import headSpecs from '../../../rattle/tests/programs/head/specs/Lib.antt?raw';
import macrosProofs from '../../../rattle/tests/programs/macros/proofs/Lib.antt?raw';

const CHANGED = '-- Changed for RattleForge: ';

function renamed(text: string, name: string): string {
  const out = text.replaceAll(`Rattle.${name}.`, 'Rattle.program.');
  return out === text ? text : `${CHANGED}the crate is called "program".\n${out}`;
}

export const proofs = {
  contracts: { 'proofs/Invariants.antt': invariants },
  head: {
    'specs/Lib.antt': renamed(headSpecs, 'head'),
    'proofs/Invariants.antt': renamed(headInvariants, 'head'),
    'proofs/Lib.antt': renamed(headProofs, 'head'),
  },
  // (Guarantee.antt is a test of the verdict, which this page doesn't give)
  macros: { 'proofs/Lib.antt': renamed(macrosProofs.replace('mod Guarantee\n', ''), 'macros') },
};
