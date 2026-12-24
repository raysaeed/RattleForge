// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The reader's programs, kept in this browser's own storage and nowhere else. Each program has a key of
// its own, so two open tabs overwrite each other only where they edit the same program.

import { examples, starter } from './examples.ts';
import { lessons } from './lessons.ts';

export interface Program {
  id: string;
  name: string;
  text: string;
  stdin: string;
  /** Its specs and proofs, by path, such as proofs/Invariants.antt. None of them is empty. */
  files: Record<string, string>;
}

const PREFIX = 'rattleforge.program.';
const OPEN = 'rattleforge.open';
const WELCOME = 'rattleforge.welcome';
const EXAMPLE = 'example-';
const LESSON = 'lesson-';

/** Used where the browser refuses storage, so the page still works until it is closed. */
const memory = new Map<string, string>();
export let canSave = true;

export function read(key: string): string | null {
  try {
    return localStorage.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    canSave = false;
    return memory.get(key) ?? null;
  }
}

export function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
    memory.delete(key);
    canSave = true;
  } catch {
    memory.set(key, value);
    canSave = false;
  }
}

export function drop(key: string): void {
  memory.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    canSave = false;
  }
}

function parse(id: string, saved: string | null): Program | null {
  if (saved === null) return null;
  try {
    const { name, text, stdin, files } = JSON.parse(saved);
    if (typeof text !== 'string') return null;
    // Before Prove, no program had files of its own. An example that was changed then gets those that it has now.
    const own = files && typeof files === 'object' ? withText(files) : original(id)?.files ?? {};
    return { id, name: String(name || 'Untitled'), text, stdin: typeof stdin === 'string' ? stdin : '', files: own };
  } catch {
    return null;
  }
}

const withText = (files: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(files).filter((file): file is [string, string] => typeof file[1] === 'string' && file[1].trim() !== ''));

export const isLesson = (id: string) => id.startsWith(LESSON);
/** A program that came with the page, whose changed copy is kept beside it. The lessons' programs are such ones too. */
export const isExample = (id: string) => id.startsWith(EXAMPLE) || isLesson(id);

export function original(id: string): Program | null {
  const lesson = lessons.find((one) => one.id === id);
  if (lesson) return { id, name: lesson.name, text: lesson.start, stdin: '', files: {} };
  const example = examples.find((one) => EXAMPLE + one.id === id);
  return example ? { id, name: example.name, text: example.source, stdin: example.stdin ?? '', files: { ...example.files } } : null;
}

/** The reader's copy, or else the example as it came. */
export function load(id: string): Program | null {
  return parse(id, read(PREFIX + id)) ?? original(id);
}

export function sameFiles(a: Record<string, string>, b: Record<string, string>): boolean {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => a[name] === b[name]);
}

export function save(program: Program): void {
  const { id, name, text, stdin } = program;
  const files = withText(program.files);
  const first = original(id);
  if (first && first.text === text && first.stdin === stdin && sameFiles(first.files, files)) drop(PREFIX + id);
  else write(PREFIX + id, JSON.stringify({ name, text, stdin, files }));
}

export const isEdited = (id: string) => isExample(id) && read(PREFIX + id) !== null;

export function forget(id: string): void {
  drop(PREFIX + id);
}

/** The reader's own programs, by name. */
export function own(): Program[] {
  const ids = new Set<string>();
  try {
    for (let i = 0; i < localStorage.length; i++) ids.add(localStorage.key(i)!);
  } catch {
    canSave = false;
  }
  for (const key of memory.keys()) ids.add(key);
  return [...ids]
    .filter((key) => key.startsWith(PREFIX))
    .map((key) => key.slice(PREFIX.length))
    .filter((id) => !isExample(id))
    .map(load)
    .filter((program) => program !== null)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** The name, with a number after it if one of the reader's programs has it already, but for the one with this `id`. */
export function freeName(name: string, id?: string): string {
  const names = new Set(own().filter((program) => program.id !== id).map((program) => program.name));
  let free = name;
  for (let n = 2; names.has(free); n++) free = `${name} ${n}`;
  return free;
}

export function create(): Program {
  const program = { id: crypto.randomUUID(), name: freeName('My program'), text: starter, stdin: '', files: {} };
  save(program);
  return program;
}

export const lastOpen = () => load(read(OPEN) ?? '') ?? original(EXAMPLE + examples[0].id)!;
/** Nobody opened a program in this browser yet, or the welcome is still open, which a reload doesn't change. */
export const isFirstVisit = () => read(OPEN) === null || read(WELCOME) !== null;
/** Who was here before there was this mark has no welcome open. */
export const setWelcome = (open: boolean) => (open ? write(WELCOME, 'open') : drop(WELCOME));
export const setLastOpen = (id: string) => write(OPEN, id);
export const exampleIds = () => examples.map((example) => ({ ...example, id: EXAMPLE + example.id }));
