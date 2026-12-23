// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What the lessons say, and what counts as having done each step. src/lesson-panel.ts shows them. Nothing here is taken
// on trust: a step ends only when the page's own Run or Prove gave that answer for the text in the editor, and
// tests/lessons.mjs does every step in a real browser, the wrong programs too.

import type { FunctionContract } from './contracts.ts';

/** What the page shows right now. */
export interface Seen {
  text: string;
  /** What `to_pay` promises, or undefined if it isn't there. */
  fn: FunctionContract | undefined;
  /** The program ran to its end, since it was opened. */
  ran: boolean;
  /** What Prove found of exactly this text, or 'stale'. */
  proof: string;
  /** The titles of what isn't proved. */
  reasons: string[];
}

export interface Step {
  say: string;
  /** What to write, on a line of its own. */
  code?: string;
  note?: string;
  /** Writes that for the reader. `there` is whether it's there already. */
  write?: { edit: (text: string) => string; there: (seen: Seen) => boolean };
  /** What ends the step. Prove has to find the promise that the lesson is about, so that nobody passes without it. */
  wants: 'run' | 'write' | 'proved' | 'open';
  /** The clause of `to_pay` that a proof is about. */
  promise?: string;
  /** For `open`: what has to be refused. For devices that can't prove, `answer` is what Prove says here. */
  refused?: RegExp;
  answer?: string;
}

export interface Lesson {
  id: string;
  name: string;
  start: string;
  steps: Step[];
  /** Said once all steps are done. */
  end: string;
}

const tight = (text: string) => text.replace(/\s+/g, '');
const says = (clauses: string[] | undefined, wanted: string) => !!clauses?.some((clause) => tight(clause) === tight(wanted));

/** Whether the page shows what the step asks for. */
export function isDone(step: Step, seen: Seen): boolean {
  if (step.wants === 'run') return seen.ran;
  if (step.wants === 'write') return step.write!.there(seen) || passed(seen, step.promise);
  if (step.wants === 'proved') return passed(seen, step.promise);
  return seen.proof === 'open' && says(seen.fn?.keeps, step.promise!) && seen.reasons.some((title) => step.refused!.test(title));
}
const passed = (seen: Seen, promise?: string) => !!promise && seen.proof === 'proved' && says(seen.fn?.keeps, promise);

/** What to say if the reader took another way, and is stuck there. */
export function hint(step: Step, seen: Seen): string {
  if (step.wants === 'run') return '';
  if (/\b(ensures|requires)\s*\{[^}]*<=/.test(seen.text)) return 'Contracts write `≤`, not `<=`. Type `\\le` and press Enter.';
  if (/\b(ensures|requires)\s*\{[^}]*==/.test(seen.text)) return 'Contracts write `≡`, not `==`. Type `\\eq` and press Enter.';
  if (step.wants === 'write') return '';
  if (seen.proof === 'failed') return 'Prove couldn’t finish. That says nothing about your code. The Proof tab says what to do.';
  const missing = !says(seen.fn?.keeps, step.promise!);
  if (missing && ['proved', 'nothing', 'open'].includes(seen.proof)) return `This lesson is about the promise \`${step.promise}\`, and \`to_pay\` doesn’t have it now. Write it back, or start this lesson again.`;
  if (step.wants === 'proved' && seen.proof === 'open') return 'Not proved yet. The Proof tab says which line, and why.';
  if (step.wants === 'open' && seen.proof === 'proved') return 'This one keeps its promise. Start the lesson again to see what gets refused.';
  return '';
}

const MOST = 'result ≤ price';
const EXACT = 'result ≡ price - coupon';
const NEED = 'coupon ≤ price';

function program({ keeps = '', needs = '', body = 'price - coupon', safe = false }): string {
  return `#![dialect(Rust)]

/// What a customer pays, once the coupon comes off the price.
${safe ? '#[never_panics]\n' : ''}fn to_pay(price: u32, coupon: u32) -> u32
${needs && `    requires { ${needs} }\n`}${keeps && `    ensures { ${keeps} }\n`}{
    ${body}
}

fn main() {
    println!("A 100 dollar lamp, 30 dollars off: {}", to_pay(100, 30));
}
`;
}

/** Changes only what the step is about, or else gives the whole program as it should be. */
const change = (from: RegExp, to: string, whole: string) => (text: string) => (from.test(text) ? text.replace(from, to) : whole);
const BODY = (code: string) => new RegExp(`(fn to_pay[^]*?\\n\\{\\s*)${code}(?=\\s*\\})`);

export const lessons: Lesson[] = [
  {
    id: 'lesson-promise',
    name: 'Write a promise',
    start: program({}),
    steps: [
      { say: '`to_pay` takes a coupon off a price. Press Run to try it with one price and one coupon.', wants: 'run' },
      {
        say: 'Right for 100 and 30. And for every other price? Nobody should ever pay more than the price. Write that as a promise, on a new line under `fn to_pay`:',
        code: `ensures { ${MOST} }`,
        note: 'For `≤`, type `\\le` and press Enter.',
        write: {
          edit: change(/(fn to_pay\([^)]*\)\s*->\s*u32)\s*?(\n| ?(?=\{))/, `$1\n    ensures { ${MOST} }\n`, program({ keeps: MOST })),
          there: ({ fn }) => says(fn?.keeps, MOST),
        },
        wants: 'write',
        promise: MOST,
      },
    ],
    end: 'It reads: whatever goes in, the result is at most the price. Rattle calls a promise like this a contract. It’s yellow because nothing has checked it yet. Run doesn’t look at it.',
  },
  {
    id: 'lesson-prove',
    name: 'Prove it',
    start: program({ keeps: MOST }),
    steps: [
      {
        say: 'Run tried one price and one coupon. Prove checks the promise for every price and every coupon there is. Press Prove.',
        wants: 'proved',
        promise: MOST,
        answer: 'Your code is proved. It keeps each of these promises for every input, not only for the ones you tried.',
      },
    ],
    end: 'Proved: no price and no coupon can make anyone pay more than the price. Run could never try them all. If you change the code, the green turns yellow until you prove it again. Below the proof, a button checks Rattle’s library code too, and you can skip that.',
  },
  {
    id: 'lesson-break',
    name: 'Break it',
    start: program({ keeps: MOST }),
    steps: [
      {
        say: 'Would Prove notice a mistake? Make one on purpose, and change the minus in `to_pay` to a plus:',
        code: 'price + coupon',
        write: { edit: change(BODY('price\\s*-\\s*coupon'), '$1price + coupon', program({ keeps: MOST, body: 'price + coupon' })), there: ({ text }) => BODY('price\\s*\\+\\s*coupon').test(text) },
        wants: 'write',
      },
      {
        say: 'Now a coupon makes things cost more, and the promise still says that they don’t. Press Prove.',
        wants: 'open',
        promise: MOST,
        refused: /^The promise of `to_pay`/,
        answer: 'Line 7: The promise of `to_pay` isn’t proved.',
      },
      {
        say: 'Refused, and it names the line. Put the minus back, then press Prove again.',
        code: 'price - coupon',
        write: { edit: change(BODY('price\\s*\\+\\s*coupon'), '$1price - coupon', program({ keeps: MOST })), there: ({ text }) => BODY('price\\s*-\\s*coupon').test(text) },
        wants: 'proved',
        promise: MOST,
        answer: 'Your code is proved.',
      },
    ],
    end: 'Refused while it was wrong, proved once it was right. You didn’t have to think of a test that shows the mistake.',
  },
  {
    id: 'lesson-forgotten',
    name: 'The forgotten input',
    start: program({ keeps: MOST, safe: true }),
    steps: [
      {
        say: 'The promise holds whenever `to_pay` gives an answer. Does it always give one? `#[never_panics]` promises that it never panics, which means that it never crashes. Run looks fine. Press Prove.',
        wants: 'open',
        promise: MOST,
        refused: /could crash/,
        answer: 'Line 8: This subtraction could crash, but `to_pay` promises that it never does. It crashes when `price` is less than `coupon`.',
      },
      {
        say: 'A coupon bigger than the price! Then the subtraction stops the program, and Run never tried that. So say what `to_pay` needs, on a new line above `ensures`:',
        code: `requires { ${NEED} }`,
        write: { edit: change(/\n[ \t]*ensures\b/, `\n    requires { ${NEED} }\n    ensures`, program({ keeps: MOST, needs: NEED, safe: true })), there: ({ fn }) => says(fn?.needs, NEED) },
        wants: 'write',
        promise: MOST,
      },
      {
        say: 'Press Prove. From now on, it also checks that every call gives `to_pay` what it needs.',
        wants: 'proved',
        promise: MOST,
        answer: 'Your code is proved. `to_pay` is always free of panics, as long as coupon ≤ price.',
      },
    ],
    end: 'Proved, and the function says what it needs. To see a caller get it wrong, write `to_pay(20, 50)` in `main` and press Prove.',
  },
  {
    id: 'lesson-enough',
    name: 'Promise enough',
    start: program({ keeps: MOST, body: '0', safe: true }),
    steps: [
      {
        say: 'This shop gives everything away, and Prove would accept it, since 0 is never more than the price. The promise is true, but it says too little. Put an exact one in its place:',
        code: `ensures { ${EXACT} }`,
        note: '`≡` means equals. Type `\\eq` for it.',
        write: { edit: change(/\bensures\s*\{[^}]*\}/, `ensures { ${EXACT} }`, program({ keeps: EXACT, body: '0', safe: true })), there: ({ fn }) => says(fn?.keeps, EXACT) },
        wants: 'write',
        promise: EXACT,
      },
      {
        say: 'Press Prove. Giving everything away should be refused now.',
        wants: 'open',
        promise: EXACT,
        refused: /^The promise of `to_pay`/,
        answer: 'Line 8: The promise of `to_pay` isn’t proved. For example, price = 1, coupon = 0.',
      },
      {
        say: 'Refused, with an example that shows why. Write this in place of the `0`, then press Prove:',
        code: 'price.saturating_sub(coupon)',
        note: 'It subtracts, but stops at 0 if the coupon is bigger. In a contract, minus stops at 0 too.',
        write: { edit: change(BODY('0'), '$1price.saturating_sub(coupon)', program({ keeps: EXACT, body: 'price.saturating_sub(coupon)', safe: true })), there: ({ text }) => !BODY('0').test(text) },
        wants: 'proved',
        promise: EXACT,
        answer: 'Your code is proved.',
      },
    ],
    end: 'Proved, and now the promise says what you meant. Prove can’t tell when a promise says too little, so read yours twice. Next, try Halfway: its bug hid in Java for years.',
  },
];
