import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

const show = StateEffect.define<{ from: number; to: number } | null>();

const field = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    let next = marks.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(show)) continue;
      if (!effect.value) {
        next = Decoration.none;
        continue;
      }
      const { from, to } = effect.value;
      const line = transaction.state.doc.lineAt(from);
      const ranges = [
        Decoration.line({ class: "cm-jump-line" }).range(line.from),
      ];
      if (to > from)
        ranges.push(Decoration.mark({ class: "cm-jump-word" }).range(from, to));
      next = Decoration.set(ranges, true);
    }
    return next;
  },
  provide: (self) => EditorView.decorations.from(self),
});

/** Marks where a jump landed for a moment, so the eye finds the line. */
export const jumpHighlight: Extension = field;

const timers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

export function jumpTo(view: EditorView, position: number, end = position) {
  const from = Math.min(position, view.state.doc.length);
  const to = Math.max(from, Math.min(end, view.state.doc.length));
  view.dispatch({
    selection: { anchor: from },
    effects: [
      EditorView.scrollIntoView(from, { y: "center" }),
      show.of({ from, to }),
    ],
  });
  view.focus();
  clearTimeout(timers.get(view));
  timers.set(
    view,
    setTimeout(() => {
      if (view.dom.isConnected) view.dispatch({ effects: show.of(null) });
    }, 1800),
  );
}
