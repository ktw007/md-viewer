import type { EditorState } from '@codemirror/state';

export interface Span {
  from: number;
  to: number;
}
export interface RevealContext {
  focused: boolean;
  selections: readonly Span[];
  frozen?: Span;
}

export const intersects = (a: Span, b: Span) => a.from <= b.to && b.from <= a.to;
export function isRevealed(range: Span, context: RevealContext): boolean {
  return context.focused && context.selections.some((selection) => intersects(range, selection));
}
export function wholeLines(state: EditorState, range: Span): Span {
  return { from: state.doc.lineAt(range.from).from, to: state.doc.lineAt(range.to).to };
}
