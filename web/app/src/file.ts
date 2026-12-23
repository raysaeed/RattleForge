// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// A program in a file, for a backup, another device or code that is too long for a link. The page writes and reads it
// itself, so it goes to no website. The file is JSON that a person can read:
//
//   { "rattleforge": 1, "name": …, "program": …, "input": …, "files": { "proofs/Invariants.antt": … } }
//
// A plain Rattle file, whose name ends in .rt, opens too.

import { LinkError, checked, type Shared } from './link.ts';

/** What is opened, in bytes. A browser keeps some 5 million letters for a website, so no saved program is larger. */
export const LARGEST_FILE = 10_000_000;
const VERSION = 1;
const ENDING = '.rattleforge.json';

/** Why a file can't be opened. `other` is one that isn't RattleForge's. */
export type FileTrouble = LinkError['kind'] | 'other';
export class FileError extends Error {
  readonly kind: FileTrouble;
  constructor(kind: FileTrouble) {
    super(kind);
    this.kind = kind;
  }
}

export function toFile({ name, text, stdin, files }: Shared): string {
  return `${JSON.stringify({ rattleforge: VERSION, name, program: text, input: stdin, files }, null, 2)}\n`;
}

/** The program's name, without what Windows, Mac or Android won't have in a file's name. */
export function fileName(name: string): string {
  const plain = name.replace(/[\\/:*?"<>|~%\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  return (plain || 'program') + ENDING;
}

/** Reads what `toFile` made. Anyone can write a file, so nothing in it is taken as it comes. */
export async function fromFile(file: File): Promise<Shared> {
  if (file.size > LARGEST_FILE) throw new FileError('large');
  const bytes = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new FileError(file.name.endsWith(ENDING) ? 'damaged' : 'other');
  }
  const source = /^(.*)\.rt$/is.exec(file.name);
  if (source) return checked(source[1], text.replaceAll('\r\n', '\n'), '', {});
  let found: unknown;
  try {
    found = JSON.parse(text);
  } catch {
    // It starts as ours do, so a part of it was lost.
    throw new FileError(/^\s*\{\s*"rattleforge"/.test(text) || file.name.endsWith(ENDING) ? 'damaged' : 'other');
  }
  const { rattleforge: version, name, program, input, files } = (found ?? {}) as Record<string, unknown>;
  if (typeof version !== 'number') throw new FileError('other');
  if (version !== VERSION) throw new FileError(version > VERSION ? 'newer' : 'damaged');
  try {
    return checked(name, program, input, files);
  } catch (error) {
    throw new FileError((error as LinkError).kind);
  }
}

/** The buttons that save and open files. `open` gets the program, and `trouble` what to say of a file that won't open. */
export function createFiles(options: { current: () => Shared; open: (program: Shared) => void; trouble: (title: string, detail: string) => void }) {
  const picker = document.getElementById('file-picker') as HTMLInputElement;

  for (const button of document.querySelectorAll<HTMLButtonElement>('.save-file')) button.onclick = () => {
    const program = options.current();
    const file = new Blob([toFile(program)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = fileName(program.name);
    link.click();
    // (some browsers read it only once the reader has said where it goes)
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    button.closest<HTMLElement>('[popover]')?.hidePopover();
    if (file.size > LARGEST_FILE) options.trouble('This file is very large', 'It’s saved, but RattleForge doesn’t open files over 10 MB.');
  };

  document.getElementById('open-file')!.onclick = () => picker.click();
  picker.onchange = async () => {
    const [file] = picker.files ?? [];
    // (so that the same file can be picked again)
    if (!file) return;
    try {
      const program = await fromFile(file);
      picker.closest<HTMLElement>('[popover]')?.hidePopover();
      options.open(program);
    } catch (error) {
      picker.closest<HTMLElement>('[popover]')?.hidePopover();
      const [title, detail] = {
        damaged: ['This file isn’t complete', 'A part of it is missing or changed. If you have another copy, try that.'],
        large: ['This file is too large', 'RattleForge opens files of up to 10 MB.'],
        newer: ['This file needs a newer RattleForge', 'Reload the page to get the newest version, then open the file again.'],
        other: ['This isn’t a RattleForge file', 'Pick one that you made with Save to a file, or a Rattle file that ends in .rt.'],
        // (it went away, or the browser may not read it)
        unread: ['This file couldn’t be read', 'Check that it’s still there, then try again.'],
      }[error instanceof FileError ? error.kind : 'unread'];
      options.trouble(title, `${detail} Your own programs are as you left them.`);
    } finally {
      picker.value = '';
    }
  };
}
