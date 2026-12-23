// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Shows the lessons above the code. Each lesson has a program of its own, kept beside the reader's programs and never in
// place of one, so a reader can leave at any step and come back to it. The panel follows the open program: whoever opens
// another one has left the lesson.

import { readContracts } from './contracts.ts';
import { withCode } from './editor.ts';
import { hint, isDone, lessons, type Lesson, type Seen, type Step } from './lessons.ts';
import type { ProofReport } from './proof-report.ts';
import { ENOUGH_MEMORY } from './proof.ts';
import { downloadSize, isDownloaded, missing } from './prover.ts';
import * as store from './store.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const KEY = 'rattleforge.lessons';

interface Progress {
  /** The step that each lesson is at. One past the last means that its end is showing. */
  at: Record<string, number>;
  done: string[];
  /** The program to go back to. */
  from: string;
}

export interface LessonOptions {
  open: (id: string) => void;
  text: () => string;
  /** Puts another text in the editor, as an edit that can be undone. */
  write: (text: string) => void;
  report: () => ProofReport;
}

function readProgress(): Progress {
  try {
    const { at, done, from } = JSON.parse(store.read(KEY) ?? '{}');
    return { at: { ...at }, done: Array.isArray(done) ? done.filter((id) => lessons.some((one) => one.id === id)) : [], from: String(from ?? '') };
  } catch {
    return { at: {}, done: [], from: '' };
  }
}

export function createLessons(options: LessonOptions) {
  const progress = readProgress();
  let lesson: Lesson | null = null;
  /** The program that is open, lesson or not. */
  let current = '';
  /** Why this device can't prove, or may not. */
  let cannot = '';
  /** What the prover still has to download, in bytes. */
  let download = 0;
  /** An answer that a reader without Prove asked for. */
  let told = '';

  const save = () => store.write(KEY, JSON.stringify(progress));
  const step = (): Step | undefined => lesson?.steps[progress.at[lesson.id] ?? 0];
  const proveName = () => $('prove-name').textContent ?? 'Prove';
  const words = (text: string) => withCode(text.replaceAll('{Prove}', proveName()));

  function put(id: string, text: string) {
    const place = $(id);
    const next = words(text);
    // (left alone while it stays the same, or a screen reader would say it again)
    const said = document.createElement('p');
    said.append(...next);
    if (place.innerHTML !== said.innerHTML) place.replaceChildren(...said.childNodes);
    place.hidden = !text;
  }

  function seen(): Seen {
    const { own, stale } = options.report();
    const text = options.text();
    return {
      text,
      fn: readContracts(text).functions.find(({ name }) => name === 'to_pay'),
      ran: document.body.dataset.state === 'finished',
      proof: stale ? 'stale' : own.state,
      reasons: own.reasons.map(({ title }) => title),
    };
  }

  /** Called at each edit, run and proof. */
  function update() {
    if (!lesson) return;
    const now = seen();
    for (let next = step(); next && isDone(next, now); next = step()) {
      advance();
      told = '';
    }
    render(now);
  }

  function advance() {
    const { id, steps } = lesson!;
    progress.at[id] = (progress.at[id] ?? 0) + 1;
    if (progress.at[id] >= steps.length && !progress.done.includes(id)) progress.done.push(id);
    save();
  }

  function render(now = seen()) {
    const { id, end } = lesson!;
    const one = step();
    const number = lessons.indexOf(lesson!);
    const proves = one?.wants === 'proved' || one?.wants === 'open';
    put('lesson-text', one ? one.say : end);
    const code = one?.code && !(one.write?.there(now)) ? one.code : '';
    $('lesson-code').textContent = code;
    $('lesson-code').hidden = !code;
    put('lesson-note', note(one, now, proves, !!code));
    $('lesson-write').hidden = !code;
    $('lesson-read').hidden = !(proves && one.answer && (cannot || now.proof === 'failed'));
    $('lesson-next').hidden = !!one;
    $('lesson-next-name').textContent = number + 1 < lessons.length ? 'Next lesson' : 'Open Halfway';
    $('lesson-again').hidden = !(progress.at[id] || store.isEdited(id));
    for (const [index, button] of [...$('lesson-list').children].entries()) {
      const { name, id: its } = lessons[index];
      const done = progress.done.includes(its);
      button.toggleAttribute('data-done', done);
      if (its === id) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      button.setAttribute('aria-label', `Lesson ${index + 1}, ${name}${done ? ', done' : ''}`);
    }
    $('lesson').style.setProperty('--loaded', String(progress.done.length / lessons.length));
  }

  function note(one: Step | undefined, now: Seen, proves: boolean, writing: boolean): string {
    const { whole } = options.report();
    if (told) return told;
    const stuck = one ? hint(one, now) : '';
    if (stuck) return stuck;
    if (now.proof === 'load') return 'The prover is on its way. Meanwhile, you can press Run. Leave the code as it is, so that the answer fits it.';
    if (cannot) return cannot;
    if (proves && download && now.proof !== 'work') return `The first time, {Prove} downloads up to ${Math.round(download / 1e6)} MB and keeps it on this device. You can read and Run meanwhile.`;
    if (!one && (whole.state === 'load' || whole.state === 'work')) return 'The final check is still going. It covers the whole program, and you don’t have to wait for it.';
    return (writing && one?.note) || '';
  }

  /** Asks what this device can do, without starting a download. */
  async function look() {
    try {
      const lacks = await missing();
      const { deviceMemory: memory } = navigator as { deviceMemory?: number };
      cannot = lacks.length ? 'Prove doesn’t work in this browser. You can still do the lessons here and read what it would say. To prove for real, use a current Chrome or Edge on a computer.'
        : memory !== undefined && memory < ENOUGH_MEMORY ? `Prove may not work on this device, which has about ${memory} GB of memory. You can still do the lessons here and read what it would say.` : '';
      download = lacks.length || await isDownloaded() ? 0 : await downloadSize();
    } catch {
      return; // no connection: Prove itself says so
    }
    if (lesson) render();
  }

  function begin(id: string) {
    if (!store.isLesson(current)) progress.from = current;
    save();
    options.open(id);
    $('lesson').focus();
  }

  function leave() {
    const back = store.load(progress.from) ? progress.from : store.exampleIds()[0].id;
    options.open(back);
    $($('lessons-start').hidden ? 'programs-button' : 'lessons-start').focus();
  }

  function again() {
    const { id } = lesson!;
    store.forget(id);
    delete progress.at[id];
    save();
    options.open(id);
    $('lesson').focus();
  }

  const nextOne = () => (lessons.find(({ id }) => !progress.done.includes(id)) ?? lessons[0]).id;

  $('lesson-write').onclick = () => {
    const { write } = step()!;
    options.write(write!.edit(options.text()));
    // The button may be gone now.
    if (matchMedia('(hover: hover)').matches && $('lesson-write').hidden) $(step()?.wants === 'proved' || step()?.wants === 'open' ? 'prove' : 'lesson-next').focus();
  };
  $('lesson-read').onclick = () => {
    const said = `Prove would say: ${step()!.answer}`;
    advance();
    told = said;
    render();
    $('lesson').focus();
  };
  $('lesson-next').onclick = () => {
    const next = lessons[lessons.indexOf(lesson!) + 1];
    if (next) begin(next.id);
    else options.open(store.exampleIds()[0].id);
  };
  $('lesson-again').onclick = again;
  $('lesson-leave').onclick = leave;
  const start = () => begin(nextOne());
  $('lessons-start').onclick = start;
  $('lesson-list').replaceChildren(...lessons.map(({ id }, index) => {
    const button = document.createElement('button');
    button.textContent = String(index + 1);
    button.onclick = () => begin(id);
    return button;
  }));

  return {
    update,
    /** Opens the first lesson that isn't done. */
    start,
    /** Another program was opened. */
    opened(id: string, text: string) {
      current = id;
      told = '';
      lesson = lessons.find((one) => one.id === id) ?? null;
      $('lesson').hidden = !lesson;
      // The invitation stands beside the examples, until all is done.
      const count = progress.done.length;
      $('lessons-start').hidden = !!lesson || !store.isExample(id) || count === lessons.length;
      $('lessons-start').textContent = count || Object.keys(progress.at).length ? 'Go on with the lessons' : 'New here? Five lessons';
      if (!lesson) return;
      // Where the last thing written is gone, as after "Put this example back", the lesson starts over too.
      const at = progress.at[id] ?? 0;
      const written = lesson.steps.slice(0, at).findLast((one) => one.write);
      if (text === lesson.start && written && !written.write!.there(seen())) delete progress.at[id];
      render();
      void look();
    },
    /** What stands under a lesson's name. */
    about: (id: string) => (lessons.some((one) => one.id === id) ? `Lesson ${lessons.findIndex((one) => one.id === id) + 1} of ${lessons.length}` : null),
    /** The row in the list of programs. */
    row: () => ({ name: 'Lessons', about: progress.done.length ? `${progress.done.length} of ${lessons.length} done` : 'Make a promise, prove it, break it, fix it', open: start }),
  };
}
