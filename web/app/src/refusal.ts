// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Turns what the prover says of a program that it refused into plain words with a line, for the reader to press.
// The prover's own text is always shown too, so nothing here has to be complete.

export interface Reason {
  /** The path of a file, and a place in it, from 1. No line if the prover names none. */
  file: string;
  line?: number;
  column?: number;
  length?: number;
  title: string;
  /** The same as `detail`, in plain words. Only where those say exactly the same. */
  plain?: string;
  /** AnTT, or the prover's words. */
  detail?: string;
  /** Numbers for which the prover couldn't rule out a failure. */
  example?: string;
  /** The numbers that the code itself has there. */
  here?: string;
}

export interface Refusal {
  /** open: goals without a proof. mistake: something in a contract or proof isn't right AnTT or Rattle.
   *  limit: the prover gave up, which says nothing of the program. */
  kind: 'open' | 'mistake' | 'limit';
  reasons: Reason[];
  /** What proofs/Invariants.antt has to give before anything can be known after a loop, as the prover words it. */
  invariants?: string;
}

/** Each part of a goal's name that says what it is about. See Goals in compiler/proving/derivation/README.md. */
const OPERATORS: Record<string, string> = { add: 'addition', sub: 'subtraction', mul: 'multiplication', neg: 'negation', shl: 'shift', shr: 'shift', div: 'division', rem: 'remainder', index: 'index' };

function titleOf(goal: string, fn: string): string {
  // (a step that a macro wrote starts with the macro's name, as in println!half-requires)
  const parts = goal.replace(/^[\p{L}\p{N}_]+!/u, '').split('-');
  const [first] = parts;
  const last = parts.at(-1)!;
  if (/^loop$|^for$/.test(first) || /(^|-)loop-/.test(goal)) {
    if (last === 'init') return `This loop’s invariant isn’t shown to hold when the loop starts`;
    if (last === 'preserved') return `This loop’s invariant isn’t shown to still hold after a turn`;
    if (['smaller', 'finite', 'bounded'].includes(last)) return `This loop isn’t shown to end`;
  }
  if (first === 'returns') return `The promise of \`${fn}\` isn’t proved`;
  if (/^prove/.test(first)) return `The fact in \`prove!\` isn’t proved`;
  if (/^overflow_/.test(first)) return `This ${OPERATORS[first.slice(9)] ?? 'calculation'} could overflow`;
  if (/^nonzero_/.test(first)) return 'This could divide by zero';
  if (/^cast/.test(first)) return 'This number may not fit its new type';
  if (/^in_bounds/.test(first)) return 'This index could be out of range';
  if (/^not_nan/.test(first)) return 'This could give NaN';
  if (/^invariant_of/.test(first)) return `The invariant of \`${goal.replace(/^invariant_of-/, '')}\` isn’t proved here`;
  const requires = parts.indexOf('requires');
  if (requires > 0) return `This call of \`${first}\` isn’t shown to give what \`${first}\` needs`;
  if (last === 'allowed' && first === 'check_bound') return `This index could be out of range, but \`${fn}\` promises that it never crashes`;
  if (last === 'allowed') return OPERATORS[first] ? `This ${OPERATORS[first]} could crash, but \`${fn}\` promises that it never does` : `\`${first}\` could panic or do something here that \`${fn}\` promises not to do`;
  if (last === 'ends') return `\`${first}\` isn’t shown to end, and \`${fn}\` promises that it ends`;
  return `One fact about \`${fn}\` isn’t proved`;
}

/** The statement between ⟦ ⟧ is as the reader wrote it. What follows it says which value each name has. */
function statement(text: string): string {
  const own = /⟦([^]*?)⟧/.exec(text);
  if (own) return own[1].trim();
  const panics = /^\(?(.+?)\)? → \(?[^ ]*-panics_only_if /.exec(text);
  return (panics ? `It panics if ${panics[1]}` : text).replace(/\bargs\./g, '').trim();
}

const NAME = String.raw`\(*(?:[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*|\d+)\)*`;
const SUM = new RegExp(`^${NAME}(?: [-+*/] ${NAME})*$`, 'u');

/** A sum as the program has it, such as `low + high`, or nothing if more than that is in it. */
function sum(text: string): string | undefined {
  // (the prover marks what works on numbers below zero)
  let own = text.replace(/ ([-+*])ℤ /g, ' $1 ').replace(/\(pos (\d+)\)/g, '$1');
  // The outer pair goes, if it is one: (a + b) * (c + d) has none.
  let depth = 0;
  const pair = own.startsWith('(') && [...own].findIndex((it) => (depth += it === '(' ? 1 : it === ')' ? -1 : 0) === 0) === own.length - 1;
  if (pair) own = own.slice(1, -1);
  return /^\d+$/.test(own) ? own : SUM.test(own) ? `\`${own}\`` : undefined;
}
const most = (bits: string | number) => (2n ** BigInt(bits) - 1n).toLocaleString('en-US');

/** When something is so, in words that say exactly what the prover's own do. */
function when(condition: string): string | undefined {
  const [, bits, large] = /^\(2 \^ (\d+)\) ≤ (.+)$/.exec(condition) ?? [];
  if (bits) return sum(large) && `${sum(large)} goes over ${most(bits)}`;
  const [, address] = /^\(address_space target\) ≤ (.+)$/.exec(condition) ?? [];
  if (address) return sum(address) && `${sum(address)} goes over the largest \`usize\``;
  const [, width, signed] = /^Not \(FitsBits (\d+) (.+)\)$/.exec(condition) ?? [];
  if (width) return sum(signed) && `${sum(signed)} goes over ${most(+width - 1)}, or below −${(2n ** BigInt(+width - 1)).toLocaleString('en-US')}`;
  const [, left, sign, right] = /^(.+) (≡|<|≤) (.+)$/.exec(condition) ?? [];
  const [a, b] = [sum(left ?? '#'), sum(right ?? '#')];
  if (!a || !b) return undefined;
  if (sign === '≡') return `${a} is ${b}`;
  if (sign === '<') return `${a} is less than ${b}`;
  return `${b} is ${a} or more`;
}

/** What a goal of the compiler's own says, in plain words, or nothing where they wouldn't say exactly that. */
function plainly(goal: string, text: string): string | undefined {
  const whole = text.replace(/\bargs\./g, '');
  const [, panics] = /^\((.+)\) → \(?[^ ]*-panics_only_if /.exec(whole) ?? [];
  if (/^check_bound\b/.test(goal) && panics?.startsWith('⟦len ≤ index⟧')) return 'It crashes when the index isn’t less than the length.';
  if (panics && !panics.includes('⟦')) return `It crashes when ${when(panics) ?? `\`${panics}\``}.`;
  if (!goal.startsWith('overflow_')) return undefined;
  const [, small, bits] = /^(.+) < \(2 \^ (\d+)\)$/.exec(whole) ?? [];
  if (bits) return sum(small) && `${sum(small)} must not go over ${most(bits)}.`;
  const [, less, more] = /^(.+) ≤ (.+)$/.exec(whole) ?? [];
  return less && sum(less) && sum(more) ? `${sum(less)} must not be more than ${sum(more)}.` : undefined;
}

/** What `grind_qf` prints: at `known.args.n` = `0`, `known.args.m` = `1`. */
function values(comment: string): string | undefined {
  const found = [...comment.matchAll(/`known\.args\.([\p{L}\p{N}_]+)`\s*=\s*`(\d+)`/gu)].map(([, name, value]) => `${name} = ${value}`);
  return found.length ? [...new Set(found)].join(', ') : undefined;
}

/** Of ⟦10 ≤ n⟧ where n = 7, m = args.m, only the numbers. */
function numbers(goal: string): string | undefined {
  const names = goal.split('⟧ where ')[1]?.split(', ').filter((it) => /^[\p{L}\p{N}_]+ = \d+$/u.test(it));
  return names?.length ? names.join(', ') : undefined;
}

/** What some of the prover's words for a contract come down to. Only those that a newcomer from Rust meets most, each tried with the prover. */
const PLAIN: [RegExp, string][] = [
  [/^expected type ℕ, but this has type ℤ|^computed as far as they go, the two types are ℕ \(expected\) and ℤ|^the numeral \d+ is checked against ℤ/, 'Numbers that can go below zero, such as `i32`, need signs of their own: `≤ℤ`, `+ℤ`, and `pos 5` for `5`'],
  [/ has type RattleOwnership\.References\.RefValue /, 'This is a reference. Write `.now` after its name for the value behind it'],
  [/ has type RattleOwnership\.References\.MutValue /, 'This is a `&mut`. Write `.old` after its name for what it was, or `.new` for what it is at the end'],
  [/^expected type Bool, but this has type Type 0/, 'A statement stands here in place of a value. Join statements with `×` for “and” or `⊎` for “or”, not with `&&` or `||`'],
  [/^expected type Type \S+, but this has type Bool/, 'This is a value, true or false. Say which one it is, as in `result ≡ true`'],
  [/^non-associative operators of one level side by side/, 'Put parentheses around each part, and compare two things at a time'],
  [/^expected the end of the term, found as\b/, 'A promise has no `as`'],
];

const LIMIT = /step limit|memory limit|step or memory limit|MiB of stack|too deep|deeper than|could not allocate|no proof can be generated yet|compiler bug/;

export function readRefusal(text: string): Refusal {
  const refusal: Refusal = { kind: 'mistake', reasons: [] };
  const templates: string[] = [];
  const blocks = text.split(/^(?=error: )/m).filter((block) => block.startsWith('error: '));
  let limits = 0;
  let open = 0;
  for (const block of blocks) {
    const lines = block.trimEnd().split('\n');
    const message = lines[0].slice(7);
    const at = lines.findIndex((line) => /^ *--> /.test(line));
    const place = at < 0 ? null : /^ *--> (?:src\/program\/)?(.+?):(\d+):(\d+)$/.exec(lines[at]);
    const file = place?.[1] ?? 'src/main.rt';
    const where = { file, line: place ? Number(place[2]) : undefined, column: place ? Number(place[3]) : undefined };
    if (LIMIT.test(block)) {
      limits++;
      refusal.reasons.push({ ...where, title: message.replace(/^compiler bug: /, ''), detail: lines.slice(1, at < 0 ? undefined : at).join('\n').trim() || undefined });
      continue;
    }
    const subject = /^`(.+?)` has goals that /.exec(message);
    if (!subject) {
      const carets = /^ *\| *(\^+)/m.exec(block);
      const more = lines.slice(at < 0 ? 1 : at + 1).filter((line) => !/^ *\d* *\|/.test(line) && !/^found \d+ error/.test(line)).map((line) => line.trim()).filter(Boolean);
      const plain = PLAIN.find(([words]) => words.test(message))?.[1];
      const reason = { ...where, length: carets?.[1].length, title: plain ?? message, detail: (plain ? message : more.join('\n')) || undefined };
      // (a clause is read twice where it is stated and proved, and then said twice)
      if (!refusal.reasons.some((it) => it.title === reason.title && it.file === file && it.line === reason.line && (plain || it.column === reason.column))) refusal.reasons.push(reason);
      continue;
    }
    open++;
    const fn = subject[1];
    let given: string[] | null = null;
    let goals = 0;
    for (let index = Math.max(at, 0); index < lines.length; index++) {
      const line = lines[index];
      const goal = /^ +goal (\S+?)(?:, line (\d+))? : (.*)$/.exec(line);
      if (goal) {
        const comment: string[] = [];
        while (/^ +-- /.test(lines[index + 1] ?? '')) comment.push(lines[++index].trim().slice(3));
        goals++;
        refusal.reasons.push({ file: 'src/main.rt', line: goal[2] ? Number(goal[2]) : where.line, title: titleOf(goal[1], fn), plain: plainly(goal[1], goal[3]), detail: statement(goal[3]), example: values(comment.join(' ')), here: numbers(goal[3]) });
      } else if (/^ +give those in proofs\/Invariants\.antt, like this:$/.test(line)) given = [];
      else if (given && /^ {6}/.test(line)) given.push(line.slice(6));
      else if (given?.length) { templates.push(given.join('\n')); given = null; }
    }
    if (given?.length) templates.push(given.join('\n'));
    if (!goals) refusal.reasons.push({ ...where, title: `\`${fn}\` isn’t proved` });
  }
  if (templates.length) refusal.invariants = joinTemplates(templates);
  if (blocks.length && blocks.length === limits) refusal.kind = 'limit';
  else if (open && blocks.length === open + limits) refusal.kind = 'open';
  if (!refusal.reasons.length) refusal.reasons.push({ file: 'src/main.rt', title: 'The prover refused this program', detail: text.trim().slice(0, 600) });
  return refusal;
}

/** Each function's text starts with the same two lines. One file has them once. */
function joinTemplates(all: string[]): string {
  const head = all[0].split('\n').slice(0, 2);
  const rest = all.map((it) => it.split('\n').slice(2));
  const uses = rest.flatMap((lines) => lines.filter((line) => line.startsWith('from ')));
  const own = rest.map((lines) => lines.filter((line) => !line.startsWith('from ')).join('\n'));
  return [...head, ...new Set(uses), '', own.join('\n\n')].join('\n');
}

/** A start for proofs/Invariants.antt: the prover's own text, with the names that an invariant most often needs. */
export function startInvariants(template: string): string {
  const imports = 'from RattleGenerated.Prelude use\n    List, [], length, true, false, ℕ, ⊤,\n    ◌*◌, ◌+◌, ◌-◌, ◌/◌, ◌<◌, ◌≡◌, ◌≢◌, ◌≤◌, ◌⊎◌';
  const lines = template.split('\n');
  const body = lines.slice(2).join('\n').replace(/= \.\./g, '= λ now. ⊤');
  return `${lines[0]}\n${lines[1]}\n\n${imports}\n${body.trim()}\n\n-- ⊤ says nothing yet. Write what holds each time the loop starts a turn,\n-- such as 2 ≤ now.count. The variables of the loop come after "now.".\n-- A measure is a number that gets smaller each turn.\n`;
}
