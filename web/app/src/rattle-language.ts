// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Colors for Rattle source. The keywords are those of rattle/compiler/syntax/src/keyword.rt, and the
// clause words those of glance.rt beside it. Text inside a contract's braces is AnTT, which only Prove
// reads, so all of it gets tags of its own and the page can show what isn't proved yet.

import { StreamLanguage, type StreamParser } from '@codemirror/language';
import { Tag } from '@lezer/highlight';

export const rattleTags = {
  keyword: Tag.define(),
  type: Tag.define(),
  function: Tag.define(),
  macro: Tag.define(),
  string: Tag.define(),
  escape: Tag.define(),
  number: Tag.define(),
  comment: Tag.define(),
  docComment: Tag.define(),
  attribute: Tag.define(),
  lifetime: Tag.define(),
  operator: Tag.define(),
  clause: Tag.define(),
  contract: Tag.define(),
};

const KEYWORDS = new Set(
  ('as break continue else false fn if let loop mut pub return true use while Self async await const crate do dyn ' +
    'enum extern final for impl in match mod move ref self static struct super trait type unsafe where').split(' '),
);
const PRIMITIVES = new Set(
  'bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64'.split(' '),
);
/** Ordinary identifiers unless a clause follows: `total_if { .. }`, `always io { .. }`. */
const CLAUSE_WORDS = /^(?:always|canceled|panics_only_if|spec|total_if)(?=(?:\s+[A-Za-z_]\w*){0,2}\s*(?:\{|$))/;

interface State {
  /** How many block comments are open, as they nest. */
  comment: number;
  /** What ends the open string, or null. Raw strings end with `"` and their hashes. */
  string: { end: string; raw: boolean } | null;
  /** `[` still open in the attribute being read. */
  attribute: number;
  /** A clause's head was read, so the next `{` starts AnTT. */
  awaiting: boolean;
  /** Braces open inside AnTT. */
  contract: number;
  /** Open brackets, for indentation: the indentation of the line that each was opened on. */
  open: { char: string; indent: number }[];
  /** A name is next, after `fn` or `struct`. */
  naming: 'function' | 'type' | null;
  lineIndent: number;
}

const PREFIX = 'rattle-';
const CLOSES: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

export const rattleParser: StreamParser<State> = {
  name: 'rattle',

  startState: () => ({
    comment: 0,
    string: null,
    attribute: 0,
    awaiting: false,
    contract: 0,
    open: [],
    naming: null,
    lineIndent: 0,
  }),

  copyState: (state) => ({ ...state, open: state.open.slice() }),

  token(stream, state) {
    if (stream.sol()) state.lineIndent = stream.indentation();

    if (state.comment) return blockComment(stream, state);
    if (state.string) return string(stream, state);
    if (state.contract) return contract(stream, state);
    if (stream.eatSpace()) return null;

    if (stream.match('//')) {
      const doc = /^(?:\/(?!\/)|!)/.test(stream.string.slice(stream.pos));
      stream.skipToEnd();
      return doc ? 'docComment' : 'comment';
    }
    if (stream.match('/*')) {
      state.comment = 1;
      return blockComment(stream, state);
    }

    if (state.attribute) return attribute(stream, state);
    if (stream.match(/^#!?(?=\[)/)) {
      state.attribute = 1;
      stream.next();
      return 'attribute';
    }

    const raw = stream.match(/^[bc]?r(#*)"/) as RegExpMatchArray | null;
    if (raw) {
      state.string = { end: '"' + raw[1], raw: true };
      return string(stream, state);
    }
    if (stream.match(/^[bc]?"/)) {
      state.string = { end: '"', raw: false };
      return string(stream, state);
    }
    if (stream.match(/^b?'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]*\}|.)|[^\\'])'/u)) return 'string';
    if (stream.match(/^'[A-Za-z_]\w*/)) return 'lifetime';

    if (stream.match(/^0(?:x[0-9a-fA-F_]+|b[01_]+|o[0-7_]+)(?:[iu]\w+)?/)) return 'number';
    if (stream.match(/^\d[\d_]*(?:\.(?![.\w])|(?:\.\d[\d_]*)?(?:[eE][+-]?[\d_]+)?(?:[iuf]\w+)?)/)) return 'number';

    if (stream.match(CLAUSE_WORDS)) {
      state.awaiting = true;
      return 'clause';
    }
    const word = stream.match(/^(?:r#)?[\p{L}_][\p{L}\p{N}_]*/u) as RegExpMatchArray | null;
    if (word) return name(word[0], stream, state);

    const char = stream.next()!;
    if (char === '{' && state.awaiting) {
      state.awaiting = false;
      state.contract = 1;
      return 'clause';
    }
    if ('([{'.includes(char)) {
      state.open.push({ char, indent: state.lineIndent });
      return 'bracket';
    }
    if (')]}'.includes(char)) {
      const at = state.open.findLastIndex((bracket) => bracket.char === CLOSES[char]);
      if (at >= 0) state.open.length = at;
      state.awaiting = false;
      return 'bracket';
    }
    if (char === ';') state.awaiting = false;
    if (/[-+*/%=<>!&|^?@.:]/.test(char)) return 'operator';
    return null;
  },

  indent(state, textAfter, context) {
    if (state.comment || state.string) return null;
    const closing = /^\s*([)\]}])/.exec(textAfter);
    const open = state.open;
    if (!open.length) return state.contract ? state.lineIndent : 0;
    if (closing) {
      const match = open.findLast((bracket) => bracket.char === CLOSES[closing[1]]);
      return match ? match.indent : 0;
    }
    return open[open.length - 1].indent + context.unit;
  },

  languageData: {
    commentTokens: { line: '//', block: { open: '/*', close: '*/' } },
    closeBrackets: { brackets: ['(', '[', '{', '"'] },
    indentOnInput: /^\s*[)\]}]$/,
  },

  tokenTable: Object.fromEntries(Object.entries(rattleTags).map(([name, tag]) => [PREFIX + name, tag])),
};

// CodeMirror gives some plain names, `type` and `attribute` among them, a meaning that no table can change.
// So every name gets a prefix on its way out.
const plainToken = rattleParser.token;
rattleParser.token = (stream, state) => {
  const name = plainToken(stream, state);
  return name && name in rattleTags ? PREFIX + name : null;
};

type Stream = Parameters<StreamParser<State>['token']>[0];

function blockComment(stream: Stream, state: State): string {
  while (!stream.eol()) {
    if (stream.match('/*')) state.comment++;
    else if (stream.match('*/')) {
      if (--state.comment === 0) break;
    } else stream.next();
  }
  return 'comment';
}

function string(stream: Stream, state: State): string {
  const { end, raw } = state.string!;
  if (!raw && stream.match(/^\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]*\}|.|$)/)) return 'escape';
  while (!stream.eol()) {
    if (stream.match(end)) {
      state.string = null;
      break;
    }
    if (!raw && stream.peek() === '\\') break;
    stream.next();
  }
  return 'string';
}

function attribute(stream: Stream, state: State): string {
  if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return 'string';
  const char = stream.next();
  if (char === '[') state.attribute++;
  if (char === ']') state.attribute--;
  else stream.match(/^[^\]["/]+/);
  // The bracket that opens the attribute was counted when it began.
  return 'attribute';
}

function contract(stream: Stream, state: State): string {
  while (!stream.eol()) {
    const char = stream.next();
    if (char === '{') state.contract++;
    else if (char === '}' && --state.contract === 0) {
      if (stream.pos - stream.start > 1) {
        // The text first, then its closing brace as a token of its own.
        stream.backUp(1);
        state.contract = 1;
        return 'contract';
      }
      return 'clause';
    }
  }
  return 'contract';
}

function name(word: string, stream: Stream, state: State): string | null {
  const naming = state.naming;
  state.naming = null;
  if (word === 'requires' || word === 'ensures' || word === 'ghost') {
    state.awaiting = true;
    return 'clause';
  }
  if (KEYWORDS.has(word)) {
    if (word === 'fn') state.naming = 'function';
    if (word === 'struct' || word === 'enum' || word === 'trait' || word === 'type') state.naming = 'type';
    return 'keyword';
  }
  if (naming) return naming;
  if (state.awaiting) return 'clause';
  if (stream.match(/^!(?!=)/)) {
    if (word === 'prove') state.awaiting = true;
    return word === 'prove' ? 'clause' : 'macro';
  }
  if (PRIMITIVES.has(word) || /^\p{Lu}(?:.*\p{Ll}|$)/u.test(word)) return 'type';
  if (/^\s*(?:::<[^>()]*>)?\(/.test(stream.string.slice(stream.pos))) return 'function';
  return null;
}

export const rattle = StreamLanguage.define(rattleParser);

/** Colors for the files of proofs/ and specs/. AnTT's own words are those of antt/docs/primer.md. */
const ANTT_WORDS = /^(?:abbrev|absurd|as|by|coe|data|elim|from|in|infix[lr]?|let|mod|mutual|open|package|pub|record|ruleset|unfold(?:able|ing)?|use|where)(?![\p{L}\p{N}_'-])/u;

export const anttParser: StreamParser<{ comment: number }> = {
  name: 'antt',
  startState: () => ({ comment: 0 }),
  copyState: (state) => ({ ...state }),
  token(stream, state) {
    if (state.comment || stream.match('{-')) {
      state.comment ||= 1;
      while (!stream.eol() && state.comment) {
        if (stream.match('{-')) state.comment++;
        else if (stream.match('-}')) state.comment--;
        else stream.next();
      }
      return `${PREFIX}comment`;
    }
    if (stream.eatSpace()) return null;
    if (stream.match(/^--(?=\s|$)/)) {
      stream.skipToEnd();
      return `${PREFIX}comment`;
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return `${PREFIX}string`;
    if (stream.match(ANTT_WORDS)) return `${PREFIX}keyword`;
    if (stream.match(/^\d+(?![\p{L}_])/u)) return `${PREFIX}number`;
    const word = stream.match(/^[^\s(){}⦃⦄;,"]+/u) as RegExpMatchArray | null;
    if (!word) {
      stream.next();
      return null;
    }
    if (/^\p{Lu}[\p{L}\p{N}_.-]*$/u.test(word[0]) || /^[ℕℤ⊤⊥]$/.test(word[0])) return `${PREFIX}type`;
    // A name that starts its line is being declared or defined.
    return stream.column() === 0 && /^\p{L}/u.test(word[0]) ? `${PREFIX}function` : null;
  },
  languageData: { commentTokens: { line: '--', block: { open: '{-', close: '-}' } }, closeBrackets: { brackets: ['(', '[', '{', '"'] } },
  tokenTable: rattleParser.tokenTable,
};

export const antt = StreamLanguage.define(anttParser);
