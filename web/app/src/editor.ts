// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

import {
  autocompletion, closeBrackets, closeBracketsKeymap, completeAnyWord, type CompletionContext, type CompletionResult,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands';
import {
  HighlightStyle, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting,
} from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { EditorState, Prec, StateEffect, StateField, type Extension, type Text } from '@codemirror/state';
import {
  Decoration, EditorView, WidgetType, drawSelection, highlightActiveLine, highlightActiveLineGutter,
  highlightSpecialChars, keymap, lineNumbers, type DecorationSet,
} from '@codemirror/view';
import type { Mistake } from './engine.ts';
import { antt, rattle, rattleTags as tags } from './rattle-language.ts';

const colors = HighlightStyle.define(
  Object.entries(tags).map(([name, tag]) => ({ tag, class: `rt-${name}` })),
);

/** Where a mistake is, in the editor's own offsets. A place past the end of the text moves to its end. */
export function place(doc: Text, mistake: Pick<Mistake, 'line' | 'column' | 'length'>) {
  const line = doc.line(Math.min(Math.max(mistake.line, 1), doc.lines));
  const offset = (points: number) => Array.from(line.text).slice(0, points).join('').length;
  const from = line.from + offset(Math.max(mistake.column - 1, 0));
  const to = Math.min(line.to, line.from + offset(Math.max(mistake.column - 1, 0) + Math.max(mistake.length, 1)));
  return { line, from, to };
}

/** The compiler puts code between backticks. Here it gets the code's own lettering instead. */
export function withCode(text: string): (string | HTMLElement)[] {
  return text.split(/`([^`\n]+)`/).map((part, index) => {
    if (index % 2 === 0) return part;
    const code = document.createElement('code');
    code.textContent = part;
    return code;
  });
}

/** Signs that contracts are written with and no keyboard has. */
export const SYMBOLS: Record<string, string> = {
  le: '≤', ge: '≥', eq: '≡', ne: '≢', and: '×', or: '⊎', to: '→', iff: '↔', not: '¬', fun: 'λ',
  nat: 'ℕ', int: 'ℤ', true: '⊤', false: '⊥', hole: '◌', level: '𝓁', cons: '∷', open: '⦃', close: '⦄', mapsto: '↦',
};

function symbols(context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/\\\w*/);
  if (!typed) return null;
  return {
    from: typed.from,
    options: Object.entries(SYMBOLS).map(([name, sign]) => ({ label: `\\${name}`, detail: sign, apply: sign })),
    validFor: /^\\\w*$/,
  };
}

/** Sits at the end of the line, so that no line moves while mistakes come and go during typing. */
class LineNote extends WidgetType {
  readonly text: string;
  readonly kind: string;
  /** Does what the note says, for those that come with a button. */
  readonly fix?: () => void;
  constructor(text: string, kind: string, fix?: () => void) {
    super();
    this.text = text;
    this.kind = kind;
    this.fix = fix;
  }
  override eq(other: LineNote) {
    return other.text === this.text && other.kind === this.kind && other.fix === this.fix;
  }
  /** A click on a note puts the cursor in its line, as a click beside it does. Only its button is its own. */
  override ignoreEvent(event: Event) {
    return event.target instanceof Element && !!event.target.closest('button');
  }
  toDOM() {
    const note = document.createElement('span');
    note.className = `${this.kind}-note`;
    note.append(...withCode(this.text.split('\n')[0]));
    if (this.fix) {
      const button = document.createElement('button');
      button.textContent = 'Fix';
      button.setAttribute('aria-label', 'Fix this promise');
      button.onclick = this.fix;
      note.append(button);
    }
    return note;
  }
}

type Mark = Pick<Mistake, 'message' | 'line' | 'column' | 'length'> & { fix?: () => void };

/** Marks on lines, each with a note: for mistakes, for what the prover couldn't show, and for Rust's signs in a promise. */
function lineMarks(kind: 'mistake' | 'unproved' | 'hint') {
  const set = StateEffect.define<Mark[]>();
  const field = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(marks, transaction) {
      marks = marks.map(transaction.changes);
      if (transaction.docChanged && marks.size) {
        // What was said of a line no longer holds once the line is edited.
        const { doc } = transaction.state;
        const edited = new Set<number>();
        transaction.changes.iterChangedRanges((_a, _b, from, to) => {
          for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) edited.add(n);
        });
        marks = marks.update({ filter: (from) => !edited.has(doc.lineAt(from).number) });
      }
      for (const effect of transaction.effects) {
        if (!effect.is(set)) continue;
        const { doc } = transaction.state;
        const ranges = effect.value.flatMap((mark) => {
          const { line, from, to } = place(doc, mark);
          return [
            Decoration.line({ class: `${kind}-line` }).range(line.from),
            ...(mark.length && to > from ? [Decoration.mark({ class: `${kind}-text` }).range(from, to)] : []),
            Decoration.widget({ widget: new LineNote(mark.message, kind, mark.fix), side: 1 }).range(line.to),
          ];
        });
        marks = Decoration.set(ranges, true);
      }
      return marks;
    },
    provide: (own) => EditorView.decorations.from(own),
  });
  return { set, field };
}
const mistakeMarks = lineMarks('mistake');
const unprovedMarks = lineMarks('unproved');
const hintMarks = lineMarks('hint');

/** The path of the program itself. Its specs and proofs are other files. */
export const MAIN = 'src/main.rt';

export interface EditorOptions {
  parent: HTMLElement;
  onChange: (file: string, text: string) => void;
  onCursor: (line: number, column: number) => void;
  onRun: () => void;
  onStop: () => void;
  onProve: () => void;
}

export function createEditor(options: EditorOptions) {
  const extensions: Extension = [
    Prec.highest(keymap.of([
      { key: 'Mod-Enter', run: () => (options.onRun(), true) },
      { key: 'Mod-Shift-Enter', run: () => (options.onStop(), true) },
      { key: 'Alt-Enter', run: () => (options.onProve(), true) },
    ])),
    lineNumbers(),
    // The first ones it knows. These also change the order of the letters around them, and code may come in a link.
    highlightSpecialChars({ addSpecialChars: /[\u202a-\u202c\u2068]/ }),
    history(),
    drawSelection(),
    indentUnit.of('    '),
    EditorState.tabSize.of(4),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    // Signs, and words already in the text. Rattle's own completion would need the compiler.
    autocompletion({ override: [symbols, completeAnyWord], icons: false }),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    highlightSelectionMatches(),
    search({ top: true }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
    syntaxHighlighting(colors),
    mistakeMarks.field,
    unprovedMarks.field,
    hintMarks.field,
    matchMedia('(max-width: 760px)').matches ? EditorView.lineWrapping : [],
    EditorView.contentAttributes.of({
      autocapitalize: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) options.onChange(shown, update.state.doc.toString());
      if (update.docChanged || update.selectionSet) cursor(update.state);
    }),
  ];

  function cursor(state: EditorState) {
    const { head } = state.selection.main;
    const line = state.doc.lineAt(head);
    options.onCursor(line.number, Array.from(line.text.slice(0, head - line.from)).length + 1);
  }

  const language = (file: string) => [
    file === MAIN ? rattle : antt,
    EditorView.contentAttributes.of({ 'aria-label': `${file === MAIN ? 'Rattle code' : 'AnTT proofs'}. Press Escape, then Tab, to leave the editor.` }),
  ];
  const create = (file: string, text: string) => EditorState.create({ doc: text, extensions: [extensions, language(file)] });

  const view = new EditorView({ parent: options.parent });
  /** The files of the open program that aren't on screen, each with its undo history. */
  const others = new Map<string, EditorState>();
  let shown = MAIN;

  function show(file: string) {
    if (file === shown) return;
    others.set(shown, view.state);
    shown = file;
    view.setState(others.get(file) ?? create(file, ''));
    others.delete(file);
    cursor(view.state);
  }
  function mark(file: string, effect: StateEffect<Mark[]>) {
    if (file === shown) view.dispatch({ effects: effect });
    else if (others.has(file)) others.set(file, others.get(file)!.update({ effects: effect }).state);
  }

  return {
    view,
    /** Opens another program, with an undo history of its own. */
    open(text: string, files: Record<string, string> = {}) {
      others.clear();
      for (const [file, content] of Object.entries(files)) others.set(file, create(file, content));
      shown = MAIN;
      view.setState(create(MAIN, text));
      cursor(view.state);
    },
    show,
    shown: () => shown,
    /** Adds a file, or gives one other text that can be undone. */
    write(file: string, text: string) {
      show(file);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    },
    /** Takes a file away, with its undo history. */
    remove(file: string) {
      if (file === shown) show(MAIN);
      others.delete(file);
    },
    /** Changes the program to another text, only where they differ, so that the reader sees what changed. One undo takes it back, and nothing else. */
    change(text: string) {
      show(MAIN);
      const old = view.state.doc.toString();
      let from = 0;
      while (from < old.length && old[from] === text[from]) from++;
      let same = 0;
      while (same < Math.min(old.length, text.length) - from && old.at(-1 - same) === text.at(-1 - same)) same++;
      const to = text.length - same;
      view.dispatch({ changes: { from, to: old.length - same, insert: text.slice(from, to) }, selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'center' }), annotations: isolateHistory.of('full') });
    },
    /** Makes some small changes in the program that is on screen. One undo takes them all back. */
    edit(changes: { from: number; to: number; insert: string }[]) {
      show(MAIN);
      view.dispatch({ changes, effects: EditorView.scrollIntoView(changes[0].from), annotations: isolateHistory.of('full') });
    },
    /** The program itself, whichever file is on screen. */
    text: () => (shown === MAIN ? view.state : others.get(MAIN)!).doc.toString(),
    showMistakes: (mistakes: Mistake[]) => mark(MAIN, mistakeMarks.set.of(mistakes)),
    /** Marks what a promise would need written another way. */
    showHints: (hints: Mark[]) => mark(MAIN, hintMarks.set.of(hints)),
    /** Marks what a proof lacks, by file. */
    showUnproved(marks: (Mark & { file: string })[]) {
      for (const file of [shown, ...others.keys()]) mark(file, unprovedMarks.set.of(marks.filter((one) => one.file === file)));
    },
    goTo(mistake: Pick<Mistake, 'line' | 'column' | 'length'>, file = MAIN) {
      show(file);
      const { from } = place(view.state.doc, mistake);
      view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
      view.focus();
    },
  };
}
