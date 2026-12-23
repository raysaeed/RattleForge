// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// A program inside a link. All of it is after the `#`, the part that a browser keeps to itself and never sends to
// the website (https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment).
//
// The part is `#share1=`, then [name, text, input, files] as JSON, compressed, in base64, then a `z`:
// - `-` stands for `/`, and there is no `_`: Reddit's editor puts a backslash before each one, which breaks the link.
// - The `z` keeps `-` and `+` off the end, where an app may take them for the sentence around the link.
// - The compression is gzip's, whose checksum (CRC-32) tells a link that was cut off or changed. zlib's own is weaker:
//   one wrong letter in some 250,000 gave another program that it took for right.

import type { Program } from './store.ts';

export type Shared = Omit<Program, 'id'>;

/**
 * The longest link that is made or opened. Chrome shows no address past 32 kB
 * (https://chromium.googlesource.com/chromium/src/+/main/docs/security/url_display_guidelines/url_display_guidelines.md).
 */
export const LONGEST = 32_000;
/** Past about this, Windows may not pass a link from an app to the browser (https://devblogs.microsoft.com/oldnewthing/20031210-00/?p=41553). */
export const LONGEST_IN_APPS = 2000;
/** What a link may unpack to, in bytes, so that a small one can't fill the memory. */
const LARGEST = 1 << 20;
const LONGEST_NAME = 60;
const FILES = ['specs/Lib.antt', 'proofs/Invariants.antt', 'proofs/Lib.antt'];

const START = /^#share(\d+)=/;
const END = 'z';

/** Why a link can't be opened: damaged, too large, or made by a newer RattleForge. */
export class LinkError extends Error {
  readonly kind: 'damaged' | 'large' | 'newer';
  constructor(kind: LinkError['kind']) {
    super(kind);
    this.kind = kind;
  }
}

async function through(bytes: Uint8Array<ArrayBuffer>, change: CompressionStream | DecompressionStream, limit = Infinity) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (const reader = new Blob([bytes]).stream().pipeThrough(change).getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      void reader.cancel().catch(() => {});
      throw new LinkError('large');
    }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

/** The part of a link from its `#` on, or null if the program is too long for one. */
export async function toLink({ name, text, stdin, files }: Shared, longest = LONGEST): Promise<string | null> {
  const bytes = new TextEncoder().encode(JSON.stringify([name, text, stdin, files]));
  if (bytes.length > LARGEST) return null;
  const packed = await through(bytes, new CompressionStream('gzip'));
  // One at a time, as a call with this many arguments could run out of stack.
  const letters = Array.from(packed, (byte) => String.fromCharCode(byte)).join('');
  const link = `#share1=${btoa(letters).replaceAll('/', '-').replace(/=+$/, '')}${END}`;
  return link.length > longest ? null : link;
}

export const isLink = (hash: string) => START.test(hash);

/** Reads what `toLink` made. Anyone can write a link, so nothing in it is taken as it comes. */
export async function fromLink(hash: string): Promise<Shared> {
  const [start, version] = START.exec(hash) ?? [];
  if (start === undefined) throw new LinkError('damaged');
  if (version !== '1') throw new LinkError('newer');
  if (hash.length > 2 * LONGEST) throw new LinkError('large');
  // Some apps write `+` as %2B, and some take the end of a sentence for a part of the link.
  const body = /^[A-Za-z0-9+-]*/.exec(hash.slice(start.length).replace(/%2B/gi, '+'))![0];
  if (!body.endsWith(END)) throw new LinkError('damaged');
  let found: unknown;
  try {
    const letters = atob(body.slice(0, -END.length).replaceAll('-', '/'));
    const bytes = await through(Uint8Array.from(letters, (letter) => letter.charCodeAt(0)), new DecompressionStream('gzip'), LARGEST);
    found = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    throw error instanceof LinkError ? error : new LinkError('damaged');
  }
  const [name, text, stdin, files] = Array.isArray(found) ? found : [];
  return checked(name, text, stdin, files);
}

/** A program from outside, in a link or a file. It throws if this isn't one. */
export function checked(name: unknown, text: unknown, stdin: unknown, files: unknown): Shared {
  if (typeof name !== 'string' || typeof text !== 'string' || typeof stdin !== 'string' || !files || typeof files !== 'object') throw new LinkError('damaged');
  const known = Object.entries(files).filter((file): file is [string, string] => typeof file[1] === 'string' && FILES.includes(file[0]));
  // A program that lost a file on the way might not prove, and nobody would know why.
  if (known.length !== Object.keys(files).length) throw new LinkError('damaged');
  return { name: plainName(name), text, stdin, files: Object.fromEntries(known.filter(([, content]) => content.trim())) };
}

/** One line, with nothing in it that turns the letters around it. */
function plainName(name: string) {
  const line = name.replace(/[\p{Cc}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim();
  return Array.from(line).slice(0, LONGEST_NAME).join('').trim() || 'Shared program';
}
