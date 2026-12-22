// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

import { autocompletion, closeBrackets, closeBracketsKeymap, completeAnyWord } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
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
import { rattle, rattleTags as tags } from './rattle-language.ts';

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

class MistakeNote extends WidgetType {
  readonly text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
  override eq(other: MistakeNote) {
    return other.text === this.text;
  }
  toDOM() {
    // The space around a note is this box's padding: the editor doesn't count margins in its heights, and
    // the line numbers would then drift from their lines.
    const box = document.createElement('div');
    box.className = 'mistake-box';
    const note = document.createElement('div');
    note.className = 'mistake-note';
    note.append(...withCode(this.text));
    box.append(note);
    return box;
  }
}

const setMistakes = StateEffect.define<Mistake[]>();

const mistakeMarks = StateField.define<DecorationSet>({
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
      if (!effect.is(setMistakes)) continue;
      const { doc } = transaction.state;
      const ranges = effect.value.flatMap((mistake) => {
        const { line, from, to } = place(doc, mistake);
        return [
          Decoration.line({ class: 'mistake-line' }).range(line.from),
          ...(to > from ? [Decoration.mark({ class: 'mistake-text' }).range(from, to)] : []),
          Decoration.widget({ widget: new MistakeNote(mistake.message), block: true, side: 1 }).range(line.to),
        ];
      });
      marks = Decoration.set(ranges, true);
    }
    return marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export interface EditorOptions {
  parent: HTMLElement;
  onChange: (text: string) => void;
  onCursor: (line: number, column: number) => void;
  onRun: () => void;
  onStop: () => void;
}

export function createEditor(options: EditorOptions) {
  const extensions: Extension = [
    Prec.highest(keymap.of([
      { key: 'Mod-Enter', run: () => (options.onRun(), true) },
      { key: 'Mod-Shift-Enter', run: () => (options.onStop(), true) },
    ])),
    lineNumbers(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    indentUnit.of('    '),
    EditorState.tabSize.of(4),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    // Words already in the text. Rattle's own completion would need the compiler.
    autocompletion({ override: [completeAnyWord], icons: false }),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    highlightSelectionMatches(),
    search({ top: true }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
    rattle,
    syntaxHighlighting(colors),
    mistakeMarks,
    matchMedia('(max-width: 760px)').matches ? EditorView.lineWrapping : [],
    EditorView.contentAttributes.of({
      'aria-label': 'Rattle code. Press Escape, then Tab, to leave the editor.',
      autocapitalize: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) options.onChange(update.state.doc.toString());
      if (update.docChanged || update.selectionSet) cursor(update.state);
    }),
  ];

  function cursor(state: EditorState) {
    const { head } = state.selection.main;
    const line = state.doc.lineAt(head);
    options.onCursor(line.number, Array.from(line.text.slice(0, head - line.from)).length + 1);
  }

  const view = new EditorView({ parent: options.parent });

  return {
    view,
    /** Opens another program, with an undo history of its own. */
    open(text: string) {
      view.setState(EditorState.create({ doc: text, extensions }));
      cursor(view.state);
    },
    text: () => view.state.doc.toString(),
    showMistakes(mistakes: Mistake[]) {
      view.dispatch({ effects: setMistakes.of(mistakes) });
    },
    goTo(mistake: Mistake) {
      const { from } = place(view.state.doc, mistake);
      view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
      view.focus();
    },
  };
}
