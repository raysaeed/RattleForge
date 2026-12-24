// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Reads from a program's text what it promises, so that the page can say exactly what was proved, and never
// "proved" of a program that promises nothing. The prover itself reads the program with the compiler. This
// only makes the list, so where it isn't sure, it leaves something out: what macros write, and what `cfg` may drop.

export interface FunctionContract {
  name: string;
  line: number;
  /** The text of each `requires`, and of each `ensures`. */
  needs: string[];
  keeps: string[];
  /** Marked `#[total]`, which also means that it never panics. */
  ends: boolean;
  neverPanics: boolean;
  /** Where its text is, from its first attribute to the end, and where its body starts. Without a body all are the same. */
  from: number;
  body: number;
  to: number;
  /** What it's a part of, such as `impl Stack`, or nothing. */
  within: string;
}

export interface Fact {
  /** The type, for an invariant. */
  type?: string;
  line: number;
  text: string;
}

export interface Contracts {
  functions: FunctionContract[];
  /** What each `prove!` states, and each `ghost` field of a struct. */
  facts: Fact[];
  invariants: Fact[];
  /** Macros in this program write contracts, which aren't listed. */
  hidden: boolean;
  /** It declares or gives functions of other languages. The prover takes the contracts of those as true. */
  outside: boolean;
  /** Where the text of each `requires` and `ensures` of a function is, and where that function's parameters start. */
  clauses: { from: number; to: number; head: number }[];
}

export const promisesNothing = ({ functions, facts, invariants }: Contracts) => !functions.length && !facts.length && !invariants.length;

const CLAUSES = new Set(['requires', 'ensures', 'ghost', 'always', 'canceled', 'panics_only_if', 'spec', 'total_if']);
const CLOSES = new Map([['(', ')'], ['[', ']'], ['{', '}']]);

interface Token { text: string; from: number; to: number }

const SKIP = /(?:\s+|\/\/[^\n]*)+/y;
const TOKENS = [
  /[bc]?r(#*)"[^]*?"\1/y, // a raw string
  /[bc]?"(?:[^"\\]|\\[^])*"/y,
  /b?'(?:[^'\\\n]|\\(?:x..|u\{[^}]*\}|[^]))'/uy,
  /'?[\p{L}_][\p{L}\p{N}_]*/uy, // a word or a lifetime
  /[^]/uy,
];

/** The place after a block comment, which may hold others. */
function afterComment(source: string, at: number): number {
  let depth = 0;
  do {
    if (source.startsWith('/*', at)) { depth++; at += 2; }
    else if (source.startsWith('*/', at)) { depth--; at += 2; }
    else at++;
  } while (depth && at < source.length);
  return at;
}

/** The place after the `}` that closes a clause. Its text is AnTT, which has comments and strings of its own. */
function afterClause(source: string, open: number): number {
  let depth = 0;
  for (let at = open; at < source.length;) {
    if (source.startsWith('{-', at)) {
      let comments = 0;
      do {
        if (source.startsWith('{-', at)) { comments++; at += 2; }
        else if (source.startsWith('-}', at)) { comments--; at += 2; }
        else at++;
      } while (comments && at < source.length);
      continue;
    }
    const char = source[at];
    if (char === '-' && /^--(?![^\s-])/.test(source.slice(at, at + 3)) && /[\s(){};,]/.test(source[at - 1])) {
      while (at < source.length && source[at] !== '\n') at++;
    } else if (char === '"') {
      for (at++; at < source.length && source[at] !== '"'; at++) if (source[at] === '\\') at++;
      at++;
    } else if (char === '«') {
      while (at < source.length && source[at] !== '»') at++;
    } else {
      if (char === '{') depth++;
      else if (char === '}' && --depth === 0) return at + 1;
      at++;
    }
  }
  return source.length;
}

export function readContracts(source: string): Contracts {
  const found: Contracts = { functions: [], facts: [], invariants: [], hidden: false, outside: false, clauses: [] };
  let place = 0;

  function next(from = place): Token | null {
    let at = from;
    for (;;) {
      SKIP.lastIndex = at;
      if (SKIP.test(source)) at = SKIP.lastIndex;
      if (!source.startsWith('/*', at)) break;
      at = afterComment(source, at);
    }
    for (const kind of TOKENS) {
      kind.lastIndex = at;
      const match = kind.exec(source);
      if (match) return { text: match[0], from: at, to: at + match[0].length };
    }
    return null;
  }
  const take = () => {
    const token = next();
    place = token?.to ?? source.length;
    return token;
  };
  const lineAt = (at: number) => source.slice(0, at).split('\n').length;
  const clauseText = (open: number, end: number) => source.slice(open + 1, end - 1).trim().replace(/\s+/g, ' ');
  const isWord = (token: Token | null) => !!token && /^[\p{L}_]/u.test(token.text);

  /** Goes past a group whose opening token is next, and says whether a macro may write contracts with it. */
  function passGroup() {
    const waiting: string[] = [];
    do {
      const token = take();
      if (!token) return;
      if (CLOSES.has(token.text)) waiting.push(CLOSES.get(token.text)!);
      else if (token.text === waiting.at(-1)) waiting.pop();
      else if (token.text === 'requires' || token.text === 'ensures') found.hidden = true;
      else if (token.text === 'extern') found.outside = true;
    } while (waiting.length);
  }

  /** The rest of a function's signature, up to its body or its `;`. */
  function signature(name: string, line: number, marks: Set<string>, whole: Set<string>, counts: boolean, from: number) {
    const within = blocks.findLast((block) => block.head)?.head ?? '';
    const it: FunctionContract = { name, line, needs: [], keeps: [], ends: false, neverPanics: false, from, body: from, to: from, within };
    // A `panics_only_if` or a `total_if` takes the place of a mark, so with one of them nothing is said of it.
    let limited = false;
    let depth = 0;
    const head = place;
    for (;;) {
      const token = next();
      if (!token || (depth === 0 && token.text === '{')) break;
      place = token.to;
      if (depth === 0 && token.text === ';') break;
      if (token.text === '(' || token.text === '[' || token.text === '{') depth++;
      else if (token.text === ')' || token.text === ']' || token.text === '}') depth--;
      else if (depth === 0 && token.text === 'for' && next()?.text.startsWith('"')) {
        // An `asm fn` names its proof for a processor: `for "x86-64" { body }`.
        take();
        if (next()?.text === '{') place = afterClause(source, next()!.from);
      } else if (depth === 0 && CLAUSES.has(token.text)) {
        let after = next();
        while (after && after.text !== '{' && (after.text === '*' || after.text === ':' || isWord(after))) after = next(after.to);
        if (after?.text !== '{') continue;
        place = afterClause(source, after.from);
        const text = clauseText(after.from, place);
        if (token.text === 'requires') it.needs.push(text);
        if (token.text === 'ensures') it.keeps.push(text);
        if (counts && (token.text === 'requires' || token.text === 'ensures') && source[place - 1] === '}') found.clauses.push({ from: after.from + 1, to: place - 1, head });
        if (token.text === 'panics_only_if' || token.text === 'total_if') limited = true;
      }
    }
    const partial = marks.has('partial');
    it.ends = !partial && !limited && (marks.has('total') || whole.has('total'));
    it.neverPanics = !limited && (it.ends || marks.has('never_panics') || (!partial && whole.has('never_panics')));
    if (counts && (it.needs.length || it.keeps.length || it.neverPanics)) {
      found.functions.push(it);
      const open = next();
      if (open?.text === '{' && source[place - 1] !== ';') {
        it.body = open.from;
        opening = { head: '', it };
      }
    }
  }

  /** The braces that are open where the loop below is, and what the next one opens. */
  const blocks: { head: string; it?: FunctionContract }[] = [];
  let opening: (typeof blocks)[number] = { head: '' };
  let headEnd = 0;
  /** Where the thing that is being read starts, with its attributes and words like `pub`. */
  let start = -1;

  const whole = new Set<string>();
  let marks = new Set<string>();
  for (let token = take(); token; token = take()) {
    const { text } = token;
    if (start < 0) start = token.from;
    if (text === '{') {
      blocks.push(opening);
      opening = { head: '' };
    } else if (text === '}') {
      const it = blocks.pop()?.it;
      if (it) it.to = token.to;
    } else if (text === ';' && token.from >= headEnd) opening = { head: '' };
    if (text === '#') {
      const inner = next()?.text === '!';
      if (inner) take();
      if (next()?.text !== '[') continue;
      const from = place;
      passGroup();
      const attribute = source.slice(from, place).replace(/\s+/g, '').slice(1, -1);
      if (inner) {
        whole.add(attribute);
        start = -1;
      } else marks.add(attribute.replace(/\(.*$/, ''));
      continue;
    }
    // (visibility and the words before `fn` keep the marks)
    if (['pub', 'const', 'unsafe', 'async', 'safe'].includes(text) || (text === 'asm' && next()?.text === 'fn')) {
      if (next()?.text === '(' && text === 'pub') passGroup();
      continue;
    }
    if (text === 'extern') { found.outside = true; continue; }
    const mayBeLeftOut = marks.has('cfg') || marks.has('cfg_attr') || marks.has('test');
    const after = next();
    if (text === 'macro_rules' && after?.text === '!') {
      take(); take(); // the `!` and the name
      passGroup();
    } else if (text === 'fn' && isWord(after)) {
      take();
      signature(after!.text, lineAt(token.from), marks, whole, !mayBeLeftOut, start);
      if (mayBeLeftOut && next()?.text === '{') passGroup();
    } else if (mayBeLeftOut && isWord(token)) {
      for (let part = next(); part && part.text !== ';' && part.text !== '{'; part = next()) take();
      if (next()?.text === '{') passGroup();
    } else if ((text === 'impl' || text === 'trait') && blocks.every((block) => !block.it)) {
      let end = after;
      for (let depth = 0; end && (depth || (end.text !== '{' && end.text !== ';')); end = next(end.to)) {
        if (end.text === '(' || end.text === '[') depth++;
        else if (end.text === ')' || end.text === ']') depth--;
      }
      headEnd = end?.from ?? source.length;
      opening = { head: source.slice(token.from, headEnd).trim().replace(/\s+/g, ' ') };
    } else if (text === 'ghost') {
      let open = after;
      while (open && open.text !== '{' && (isWord(open) || /^[:=(),&]$/.test(open.text))) open = next(open.to);
      if (open?.text === '{') place = afterClause(source, open.from);
    } else if (text === 'struct' && isWord(after)) {
      const type = take()!.text;
      let part = take();
      while (part && !['{', ';', '('].includes(part.text)) part = take();
      if (part?.text === '{') {
        for (let depth = 1; depth;) {
          const field = take();
          if (!field) break;
          if (CLOSES.has(field.text)) depth++;
          else if (field.text === '}' || field.text === ')' || field.text === ']') depth--;
          else if (field.text === 'ghost') {
            let open = next();
            while (open && open.text !== '{' && (isWord(open) || open.text === ':')) open = next(open.to);
            if (open?.text !== '{') continue;
            place = afterClause(source, open.from);
            found.invariants.push({ type, line: lineAt(field.from), text: clauseText(open.from, place) });
          }
        }
      }
    } else if (isWord(token) && after?.text === '!' && next(after.to)?.text !== '=') {
      take();
      const group = next();
      if (text === 'prove' && group?.text === '{') {
        place = afterClause(source, group.from);
        found.facts.push({ line: lineAt(token.from), text: clauseText(group.from, place) });
      } else if (group && CLOSES.has(group.text)) passGroup();
    } else if (CLAUSES.has(text) && (after?.text === '{' || isWord(after))) {
      // A closure's or a block's clause. The program keeps it, but it has no name to list it under.
      const open = after!.text === '{' ? after! : next(after!.to);
      if (open?.text === '{') place = afterClause(source, open.from);
    }
    marks = new Set();
    start = -1;
  }
  return found;
}
