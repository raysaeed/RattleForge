// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Finds the habits of Rust that a contract doesn't take, such as `a <= b && c == d`, and what to write instead. A contract
// is AnTT, which has signs of its own, and only the prover reads it, so without this the reader hears of them only after a proof.
//
// It says something only where the text is surely wrong, and offers a change only where every sign in it is one that the
// prover takes for that type (each change in tests/signs.test.mjs was proved). What it doesn't know, it leaves alone.

import { readContracts } from './contracts.ts';

export interface Edit { from: number; to: number; insert: string }

/** What is wrong in one `requires` or `ensures`. */
export interface Hint {
  /** The place of the first thing that is wrong. */
  from: number;
  to: number;
  /** One line, with code between backticks. */
  message: string;
  /** Why, a sentence for each. */
  why: string[];
  /** Turns the clause into one that the prover reads, or nothing where only the reader knows what was meant. */
  edits: Edit[] | null;
}

type Kind = 'signed' | 'unsigned' | 'bool' | 'list' | 'number' | 'negative' | 'other';
interface Name { kind: Kind; type: string; by: '' | '&' | '&mut' }
interface Atom { text: string; from: number; to: number; before: string; after: string }
interface Group { items: Item[]; from: number; to: number }
type Item = Atom | Group;

const isGroup = (item: Item | undefined): item is Group => !!item && 'items' in item;

const EQUAL: Record<string, string> = { '==': '≡', '!=': '≢', '=': '≡' };
const ORDER: Record<string, string> = { '<=': '≤', '>=': '≥' };
const JOIN: Record<string, string> = { '&&': '×', '||': '⊎' };
const AND_OR: Record<string, string> = { '∧': '×', '∨': '⊎' };
const IMPLIES: Record<string, string> = { '=>': '→', '==>': '→' };
const COMPARES = new Set(['<', '≤', '>', '≥', '≡', '≢', '<ℤ', '≤ℤ', '>ℤ', '≥ℤ', ...Object.keys(EQUAL), ...Object.keys(ORDER)]);
const SAME = new Set(['≡', '≢', ...Object.keys(EQUAL)]);
const JOINS = new Set(['×', '⊎', '→', '↔', ...Object.keys(JOIN), ...Object.keys(AND_OR), ...Object.keys(IMPLIES)]);
const SUMS = new Set(['+', '-', '*', '+ℤ', '-ℤ', '*ℤ']);
const OTHERS = new Set(['/', '%', '^', '++', '∷', '∘']);
const eitherOf = (sign: string) => `Write \`${ORDER[sign]}\` for \`${sign}\`, or \`${ORDER[sign]}ℤ\` for \`i32\` and the like`;
const EQUAL_SIGNS = new Set(Object.keys(EQUAL));
const isSign = (item: Item | undefined, signs: { has(text: string): boolean }) => !!item && !isGroup(item) && signs.has(item.text);

const NUMBER = /^\d[\d_]*$/;
/** A name with what may follow it in a contract, such as `a.now`. */
const WORD = /^[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}\p{N}_]+)*$/u;
/** Without spaces, `a<=b` is one name, as names may hold most signs. */
const GLUED = /(==>|<=|>=|==|!=|=>|&&|\|\||[<>≤≥≡≢+*×⊎]ℤ?|(?<=.)-)/;

/** The types of a function's parameters, and of its result, as far as they're plain ones. */
function namesOf(head: string): Map<string, Name> {
  const names = new Map<string, Name>();
  const add = (name: string, written: string) => {
    let type = written.trim().replace(/\s+/g, ' ');
    const by = /^&(?:'[\p{L}_]+ )?(mut )?/u.exec(type);
    if (by) type = type.slice(by[0].length);
    const kind: Kind = /^i(8|16|32|64|128|size)$/.test(type) ? 'signed' : /^u(8|16|32|64|128|size)$/.test(type) ? 'unsigned'
      : type === 'bool' ? 'bool' : /^Vec ?</.test(type) || (by && (type === 'str' || /^\[[^;]*\]$/.test(type))) ? 'list' : 'other';
    names.set(name, { kind, type, by: by ? (by[1] ? '&mut' : '&') : '' });
  };
  const text = head.replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, ' ');
  // Past the generics, `(a: T, b: U) -> V`.
  let at = 0;
  for (let depth = 0; at < text.length && (depth || text[at] !== '('); at++) {
    if (text[at] === '<') depth++;
    else if (text[at] === '>' && text[at - 1] !== '-') depth--;
  }
  const parts: string[] = [];
  let start = ++at;
  for (let depth = 0; at < text.length; at++) {
    const char = text[at];
    if (depth === 0 && (char === ',' || char === ')')) {
      parts.push(text.slice(start, at));
      start = at + 1;
      if (char === ')') break;
    } else if ('([{<'.includes(char)) depth++;
    else if (')]}'.includes(char) || (char === '>' && text[at - 1] !== '-')) depth--;
  }
  for (const part of parts) {
    const [, name, type] = /^\s*(?:#\[[^\]]*\]\s*)*(?:mut\s+)?([\p{L}_][\p{L}\p{N}_]*)\s*:(?!:)([^]*)$/u.exec(part) ?? [];
    if (name) add(name, type);
  }
  const result = /^\s*->([^]*?)(?:\bwhere\b|\b(?:requires|ensures|always|panics_only_if|total_if)\b|$)/.exec(text.slice(at + 1));
  if (result) add('result', result[1]);
  return names;
}

/** The clause as groups within groups, or nothing if there is more in it than names, signs and parentheses. */
function readClause(source: string, from: number, to: number): { items: Item[]; simple: boolean } | null {
  // (comments go, and every other letter keeps its place)
  const text = source.slice(from, to).replace(/\{-[^]*?-\}|(?<=^|[\s(){};,])--(?=[\s-])[^\n]*/g, (it) => ' '.repeat(it.length));
  if (/["«»']/.test(text)) return null;
  const root: Group = { items: [], from, to };
  const open = [root];
  let simple = true;
  for (const { 0: token, index } of text.matchAll(/[()]|[{}[\],;⦃⦄]|[^\s(){}[\],;⦃⦄]+/gu)) {
    const place = from + index;
    if (token === '(') {
      const group = { items: [], from: place, to: place };
      open.at(-1)!.items.push(group);
      open.push(group);
    } else if (token === ')') {
      if (open.length === 1) return null;
      open.pop()!.to = place + 1;
    } else {
      if (/^[{}[\],;⦃⦄:λ∀∃↦|]$|^λ|^(let|in|match|elim|case|if|then|else|record|by|where|forall|exists)$/u.test(token)) simple = false;
      open.at(-1)!.items.push({ text: token, from: place, to: place + token.length, before: '', after: '' });
    }
  }
  return open.length === 1 ? { items: root.items, simple } : null;
}

function readOne(source: string, from: number, to: number, names: Map<string, Name>, own: (sign: string) => boolean, before: boolean): Hint | null {
  const clause = readClause(source, from, to);
  if (!clause) return null;
  /** What each place gets instead, and the pairs of old and new to tell of. */
  const edits = new Map<number, Edit>();
  const pairs: { from: number; to: number; old: string; better: string | null }[] = [];
  const why = new Set<string>();
  const wrong: Atom[] = [];
  /** What only the reader can choose, in a few words. */
  const asks: string[] = [];
  let whole = true;
  // A sign that the program gives a meaning of its own, such as a `==` for values, is one of its functions here.
  const comparing = new Set([...COMPARES].filter((sign) => !own(sign)));
  const joining = new Set([...JOINS].filter((sign) => !own(sign)));

  const change = (atom: Atom, insert: string, reason: string, show: [string, string] | null = [atom.text, insert]) => {
    wrong.push(atom);
    edits.set(atom.from, { from: atom.from, to: atom.to, insert: `${atom.before}${insert}${atom.after}` });
    if (show) pairs.push({ from: atom.from, to: atom.to, old: show[0], better: show[1] });
    why.add(reason);
  };
  const ask = (atom: Atom, short: string, reason: string) => {
    wrong.push(atom);
    asks.push(short);
    why.add(reason);
    whole = false;
  };
  const changed = (atom: Atom) => edits.has(atom.from);

  /** The type that an operand stands for. */
  const nameOf = (item: Item | undefined): Name | undefined => {
    if (!item || isGroup(item)) return undefined;
    const [name, field] = item.text.split('.');
    const found = names.get(name);
    if (!found || item.text.split('.').length > 2) return undefined;
    if (field === undefined) return found;
    return (found.by === '&' && field === 'now') || (found.by === '&mut' && (field === 'old' || field === 'new')) ? { ...found, by: '' } : undefined;
  };

  /** Takes `a<=b` apart, and `a.len()` together. */
  function tidy(all: Item[]): Item[] {
    const found: Item[] = [];
    const items = [...all];
    for (let at = 0; at < items.length; at++) {
      const item = items[at];
      if (isGroup(item)) {
        found.push({ ...item, items: tidy(item.items) });
        continue;
      }
      const next = items[at + 1];
      // `i<a.len()` ends in a list that is looked at next, and `a>-1` in a number below zero.
      const [, start, end] = /^(.*(?:<=|>=|==|!=|[<>≤≥≡≢+*]))([\p{L}_][\p{L}\p{N}_]*\.len|-\d[\d_]*)$/u.exec(item.text) ?? [];
      if (start && (end[0] === '-' || (names.has(end.slice(0, -4)) && isGroup(next) && !next.items.length && next.from === item.to))) {
        const middle = item.from + start.length;
        items.splice(at--, 1, { ...item, text: start, to: middle, after: ' ' }, { ...item, text: end, from: middle });
        continue;
      }
      const base = item.text.endsWith('.len') ? { ...item, text: item.text.slice(0, -4) } : null;
      const list = names.get(base?.text ?? '');
      if (base && list && isGroup(next) && !next.items.length && next.from === item.to) {
        const atom: Atom = { ...item, text: 'length', to: next.to };
        if (list.kind === 'list' && list.by !== '&mut') {
          const words = `length ${base.text}${list.by ? '.now' : ''}`;
          const argument = found.length > 0 && (isGroup(found.at(-1)!) || WORD.test((found.at(-1) as Atom).text));
          change(atom, argument ? `(${words})` : words, 'A promise writes the length of a list as `length`, before its name.', [`${item.text}()`, words]);
        } else ask(atom, 'Write `length` for `.len()`', '`.len()` isn’t known here. A promise writes `length`, before the name of the list.');
        found.push(atom);
        at++;
        continue;
      }
      // (a sign that touches a parenthesis, as in `a.len()>0` or `(a)<b`)
      const touches = item.after || (isGroup(items[at - 1]) && items[at - 1].to === item.from) || (isGroup(next) && next.from === item.to && /^(<=|>=|==|!=|[<>≤≥≡≢+*])$/.test(item.text));
      const parts = item.text.split(GLUED);
      // (only values that are plain, as `it.field-0` is a name that Rattle makes itself)
      const known = (text: string) => NUMBER.test(text) || ['signed', 'unsigned', 'bool'].includes(nameOf({ ...item, text })?.kind ?? '');
      const glued = parts.length > 1 && (touches || !COMPARES.has(item.text) && !JOINS.has(item.text) && !SUMS.has(item.text))
        && parts.every((part, index) => index % 2 === 1 || known(part) || (part === '' && (index === 0 || index === parts.length - 1)));
      // A sign at one end only, as in `-5` or `a.`, says nothing yet.
      if (!glued || (!touches && !parts.some((part, index) => index % 2 === 0 && part))) { found.push(item); continue; }
      let place = item.from;
      const pieces: Atom[] = [];
      for (const [index, part] of parts.entries()) {
        if (part) {
          pieces.push({ text: part, from: place, to: place + part.length, before: index % 2 && (parts[index - 1] || source[place - 1] === ')') ? ' ' : '', after: index % 2 && (parts[index + 1] || /[^\s)]/.test(source[place + part.length])) ? ' ' : '' });
          place += part.length;
        }
      }
      for (const piece of pieces) if (piece.before || piece.after) change(piece, piece.text, 'Put a space on each side of a sign. Without them, it’s read as one long name.', null);
      if (pieces.length > 1) pairs.push({ from: item.from, to: item.to, old: item.text, better: null });
      found.push(...pieces);
    }
    return found;
  }

  const split = (items: Item[], signs: Set<string>) => {
    const parts: Item[][] = [[]];
    const between: Atom[] = [];
    for (const item of items) {
      if (isSign(item, signs)) { between.push(item as Atom); parts.push([]); } else parts.at(-1)!.push(item);
    }
    return { parts, between };
  };
  const compares = (items: Item[]) => items.some((item) => isSign(item, comparing));
  /** Whether it can be true or not only in the way of a promise, such as `a ≤ b`, and isn't a `Bool`. */
  const states = (items: Item[]): boolean => {
    if (compares(items)) return true;
    if (items.length === 1 && isGroup(items[0])) return states(items[0].items);
    const { parts, between } = split(items, joining);
    return between.length > 0 && (between.some(({ text }) => !(text in JOIN)) || parts.some(states));
  };
  const flag = (items: Item[]): { atom: Atom; name: string; is: boolean } | null => {
    if (items.length !== 1 || isGroup(items[0])) return null;
    const atom = items[0];
    const name = atom.text.replace(/^!/, '');
    const found = nameOf({ ...atom, text: name });
    return found?.kind === 'bool' && !found.by ? { atom, name, is: name === atom.text } : null;
  };
  const toStatement = ({ atom, name, is }: NonNullable<ReturnType<typeof flag>>) =>
    change(atom, `${name} ≡ ${is}`, `\`${name}\` is a value. A promise says what it is: \`${name} ≡ true\`.`);

  /** What numbers an operand has, and the changes that it needs if they may go below zero. */
  function sum(items: Item[]): { kind: Kind; signed: (() => void)[] } {
    const { parts, between } = split(items, SUMS);
    const signed: (() => void)[] = between.filter(({ text }) => !text.endsWith('ℤ')).map((sign) => () => change(sign, `${sign.text}ℤ`, 'Numbers that can go below zero, such as `i32`, have signs of their own, which end in `ℤ`.'));
    const kinds = parts.map((part): Kind => {
      if (part.length === 1 && isGroup(part[0])) {
        const inner = sum(part[0].items);
        signed.push(...inner.signed);
        return inner.kind;
      }
      const [first] = part;
      if (part.length === 2 && isSign(first, new Set(['pos']))) return 'signed';
      if (part.length === 2 && isSign(first, new Set(['length']))) return 'unsigned';
      if (part.length !== 1 || isGroup(first)) return 'other';
      if (first.text === 'length') return 'unsigned';
      if (NUMBER.test(first.text)) {
        signed.push(() => change(first, `pos ${first.text}`, `Beside such a number, \`${first.text}\` is written \`pos ${first.text}\`.`));
        return 'number';
      }
      if (/^-\d[\d_]*$/.test(first.text)) {
        signed.push(() => change(first, `(pos 0 -ℤ pos ${first.text.slice(1)})`, `There is no \`${first.text}\` in a promise. It’s written \`pos 0 -ℤ pos ${first.text.slice(1)}\`.`));
        return 'negative';
      }
      return nameOf(first)?.kind ?? 'other';
    });
    const kind = kinds.length === 1 ? kinds[0] : kinds.includes('other') || kinds.includes('bool') || kinds.includes('list') ? 'other'
      : kinds.includes('signed') || kinds.includes('negative') ? 'signed' : kinds.includes('unsigned') ? 'unsigned' : 'number';
    return { kind, signed };
  }

  /** A `&` parameter is written with `.now`, and what a `&mut` one was and is have a name each. */
  function references(items: Item[]) {
    if (items.some((item) => isSign(item, OTHERS))) { /* those take numbers too */ }
    else if (split(items, SUMS).parts.some((part) => part.length > 1 && !(part.length === 2 && isSign(part[0], new Set(['length', 'pos']))))) return;
    for (const item of items) {
      if (isGroup(item)) { references(item.items); continue; }
      const found = nameOf(item);
      if (!found?.by || found.kind === 'other' || changed(item)) continue;
      if (found.by === '&') change(item, `${item.text}.now`, `\`${item.text}\` is a reference. \`${item.text}.now\` is the value behind it.`);
      else if (before) change(item, `${item.text}.old`, `\`${item.text}\` is a \`&mut\`. \`${item.text}.old\` is what it is before the call.`);
      else ask(item, `Write \`${item.text}.old\` or \`${item.text}.new\` for \`${item.text}\``, `\`${item.text}\` is a \`&mut\`. Write \`${item.text}.old\` for what it was, or \`${item.text}.new\` for what it is at the end.`);
    }
  }

  function compare(items: Item[]) {
    const { parts, between } = split(items, comparing);
    const [sign] = between;
    if (between.length !== 1) {
      ask(between[1], 'Compare two things at a time, joined by `×`', 'Compare two things at a time: `0 ≤ a × a < 10` in place of `0 ≤ a < 10`.');
      return;
    }
    const [left, right] = parts;
    if (!left.length || !right.length) { whole = false; return; }
    // `result == (a < 3)`, where one side is a `bool` and the other a statement
    for (const [one, other] of [[left, right], [right, left]]) {
      const value = flag(one);
      if (!value || !SAME.has(sign.text) || sign.text === '≢' || sign.text === '!=' || other.length !== 1 || !isGroup(other[0]) || !states(other)) continue;
      change(value.atom, `(${value.name} ≡ ${value.is})`, 'One side is a value and the other a statement. `↔` says that they go together.');
      change(sign, '↔', 'One side is a value and the other a statement. `↔` says that they go together.');
      statement(other[0].items, false);
      return;
    }
    // Two references can be compared as such, so only a plain value beside one shows that its value is meant.
    const plainly = !SAME.has(sign.text) || parts.some((side) => split(side, SUMS).parts.every((part) => part.length === 1 && !isGroup(part[0])
      && (NUMBER.test(part[0].text) || /^(true|false)$/.test(part[0].text) || (nameOf(part[0])?.by === '' && ['signed', 'unsigned', 'bool'].includes(nameOf(part[0])!.kind)))));
    for (const side of parts) {
      if (plainly) references(side);
      const value = flag(side);
      if (value && !value.is) change(value.atom, `not ${value.name}`, 'For a value, `!` is written `not`.');
    }
    const sides = parts.map(sum);
    const below = sides.some(({ kind }) => kind === 'signed') || (sides.some(({ kind }) => kind === 'negative') && sides.every(({ kind }) => kind === 'negative' || kind === 'number'));
    if (below) {
      // (a `/`, a `%` or a call beside it isn't something to guess at)
      if (sides.every(({ kind }) => ['signed', 'number', 'negative'].includes(kind))) for (const { signed } of sides) signed.forEach((it) => it());
      else if (sign.text in EQUAL || !sign.text.endsWith('ℤ')) whole = false;
    }
    if (sign.text in EQUAL && !own(sign.text)) change(sign, EQUAL[sign.text], `Rust’s \`${sign.text}\` is written \`${EQUAL[sign.text]}\` in a promise.`);
    if (SAME.has(sign.text) || sign.text.endsWith('ℤ') || own(sign.text)) return;
    const plain = ORDER[sign.text] ?? sign.text;
    if (below) change(sign, `${plain}ℤ`, 'Numbers that can go below zero, such as `i32`, have signs of their own, which end in `ℤ`.');
    else if (plain !== sign.text) {
      if (sides.every(({ kind }) => kind === 'unsigned' || kind === 'number')) change(sign, plain, `Rust’s \`${sign.text}\` is written \`${plain}\` in a promise.`);
      else ask(sign, eitherOf(sign.text), `Rust’s \`${sign.text}\` is written \`${plain}\` in a promise, or \`${plain}ℤ\` for numbers that can go below zero, such as \`i32\`.`);
    }
  }

  /** Reads something that has to be a statement. `root` is the clause itself. */
  function statement(items: Item[], root: boolean) {
    const { parts, between } = split(items, joining);
    if (parts.some((part) => !part.length)) { whole = false; return; } // it's still being typed
    const values = parts.map(flag);
    const areStatements = parts.map((part, index) => !values[index] && states(part));
    const known = parts.every((_, index) => values[index] || areStatements[index]);
    // `result ≡ a && b` is right for a `bool`: the sign takes both.
    const unsure = between.some(({ text }, index) => text in JOIN && [[index, index + 1], [index + 1, index]].some(([one, other]) =>
      areStatements[one] && !areStatements[other] && parts[one].some((item) => isSign(item, SAME)) && !parts[one].some((item) => isSign(item, EQUAL_SIGNS))));
    if (unsure) return;
    const joined = between.some(({ text }) => !(text in JOIN)) || areStatements.some(Boolean) || root;
    for (const [index, sign] of between.entries()) {
      if (own(sign.text)) continue;
      if (sign.text in AND_OR) change(sign, AND_OR[sign.text], sign.text === '∧' ? '“And” is written `×` in a promise.' : '“Or” is written `⊎` in a promise.');
      else if (sign.text in IMPLIES) change(sign, IMPLIES[sign.text], `“If this, then that” is written \`→\` in a promise.`);
      else if (sign.text in JOIN && joined && known) {
        change(sign, JOIN[sign.text], sign.text === '&&' ? 'Between two promises, “and” is written `×`. `&&` is only for values.' : 'Between two promises, “or” is written `⊎`. `||` is only for values.');
      } else if (sign.text in JOIN && areStatements[index] && areStatements[index + 1]) {
        change(sign, JOIN[sign.text], sign.text === '&&' ? 'Between two promises, “and” is written `×`. `&&` is only for values.' : 'Between two promises, “or” is written `⊎`. `||` is only for values.');
      }
    }
    for (const [index, part] of parts.entries()) {
      const value = values[index];
      if (value && joined) toStatement(value);
      else if (compares(part)) compare(part);
      else if (part.length === 1 && isGroup(part[0]) && states(part)) statement(part[0].items, false);
      else if (part.length === 2 && isSign(part[0], new Set(['!'])) && isGroup(part[1]) && states([part[1]])) {
        change(part[0] as Atom, '¬ ', '“Not” is written `¬` in a promise.', ['!', '¬']);
        statement(part[1].items, false);
      }
    }
  }

  /** What is wrong wherever it stands. */
  function sweep(items: Item[]) {
    for (const item of items) {
      if (isGroup(item)) { sweep(item.items); continue; }
      if (changed(item) || wrong.includes(item) || own(item.text)) continue;
      if (item.text in EQUAL && (item.text !== '=' || clause!.simple)) change(item, EQUAL[item.text], `Rust’s \`${item.text}\` is written \`${EQUAL[item.text]}\` in a promise.`);
      else if (item.text in ORDER) ask(item, eitherOf(item.text), `Rust’s \`${item.text}\` is written \`${ORDER[item.text]}\` in a promise, or \`${ORDER[item.text]}ℤ\` for numbers that can go below zero, such as \`i32\`.`);
      else if (item.text in IMPLIES) change(item, IMPLIES[item.text], '“If this, then that” is written `→` in a promise.');
    }
  }

  if (clause.simple) {
    const items = tidy(clause.items);
    statement(items, true);
    sweep(items);
  } else sweep(clause.items);
  if (!wrong.length) return null;
  const first = wrong.reduce((one, other) => (other.from < one.from ? other : one));
  const reasons = [...why];
  // In the order of the text, each once. What was one long word is shown whole.
  const told = new Map<string, string>();
  for (const { from, to, old, better } of pairs.sort((one, other) => one.from - other.from || other.to - one.to)) {
    if (better !== null && pairs.some((it) => it.better === null && it.from <= from && to <= it.to)) continue;
    const inside = [...edits.values()].filter((edit) => from <= edit.from && edit.to <= to).map((edit) => ({ ...edit, from: edit.from - from, to: edit.to - from }));
    if (!told.has(old.trim())) told.set(old.trim(), (better ?? applyEdits(old, inside)).trim());
  }
  const shown = [...told].slice(0, 3).map(([old, better]) => `\`${better}\` for \`${old}\``);
  // (what the reader has to choose comes first, as no button does it)
  const better = applyEdits(source.slice(from, to), [...edits.values()].map((edit) => ({ ...edit, from: edit.from - from, to: edit.to - from }))).trim().replace(/\s+/g, ' ');
  const message = !whole ? asks[0] ?? reasons[0].replace(/\.$/, '')
    : told.size > 1 && better.length <= 54 && !better.includes('{-') ? `Write it as \`${better}\``
    : `Write ${shown.join(', ')}${told.size > 3 ? ', and more' : ''}`;
  return { from: first.from, to: first.to, message, why: reasons, edits: whole ? [...edits.values()].sort((one, other) => one.from - other.from) : null };
}

/** A place in the text as the editor takes it, from 1, in whole letters. */
export function placeOf(source: string, { from, to }: { from: number; to: number }) {
  const start = source.lastIndexOf('\n', from - 1) + 1;
  return { line: source.slice(0, from).split('\n').length, column: Array.from(source.slice(start, from)).length + 1, length: Array.from(source.slice(from, to)).length };
}

/** `files` are the program's specs and proofs, by path: a program can give a sign like `==` a meaning of its own. */
export function readSigns(source: string, files: Record<string, string> = {}): Hint[] {
  const all = [source, ...Object.values(files)].join('\n');
  const own = (sign: string) => all.includes(`◌${sign}◌`);
  return readContracts(source).clauses.flatMap(({ from, to, head }) => {
    const names = namesOf(source.slice(head, from - 1));
    // A name that the clause gives to something else is no parameter in it.
    const clause = source.slice(from, to);
    for (const name of names.keys()) if (new RegExp(`(?:[(λ,{⦃]|\\blet)\\s*(?:[\\p{L}_][\\p{L}\\p{N}_]*\\s+)*${name}\\s*(?:[:.=}⦄])\\s`, 'u').test(clause)) names.delete(name);
    const before = /\brequires\b[^{}]*$/.test(source.slice(head, from - 1));
    const hint = readOne(source, from, to, names, own, before);
    return hint ? [hint] : [];
  });
}

export function applyEdits(source: string, edits: Edit[]): string {
  let text = source;
  for (const { from, to, insert } of [...edits].sort((one, other) => other.from - one.from)) text = text.slice(0, from) + insert + text.slice(to);
  return text;
}
