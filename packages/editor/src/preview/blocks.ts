import { Facet, StateField } from '@codemirror/state';
import type { EditorState, Range, Transaction } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { Decoration, EditorView } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { BlockWidget, resolveImageUrl } from './widgets';
import type { BlockKind } from './widgets';
import { previewContext } from './context';
import { intersects, isRevealed, wholeLines } from './reveal';
import type { RevealContext, Span } from './reveal';

export const assetResolver = Facet.define<(url: string) => string, (url: string) => string>({
  combine: (values) => values[0] ?? ((url) => url),
});
export interface BlockDecoration extends Span {
  kind: BlockKind;
  source: string;
  reveal: boolean;
  url?: string;
}
export function buildBlocks(
  state: EditorState,
  windows: readonly Span[],
  context: RevealContext,
): BlockDecoration[] {
  const output: BlockDecoration[] = [];
  const seen = new Set<number>();
  for (const window of windows)
    syntaxTree(state).iterate({
      from: window.from,
      to: window.to,
      enter(ref) {
        if (ref.node.parent?.name !== 'Document') return;
        if (seen.has(ref.from)) return false;
        seen.add(ref.from);
        if (context.frozen && intersects(ref, context.frozen)) return false;
        let kind: BlockKind | undefined;
        let source = state.doc.sliceString(ref.from, ref.to);
        let url: string | undefined;
        if (ref.name === 'Table') kind = 'table';
        else if (ref.name === 'BlockMath') {
          kind = 'formula';
          const body = ref.node.getChild('MathText');
          source = body ? state.doc.sliceString(body.from, body.to) : source;
        } else if (ref.name === 'HorizontalRule') kind = 'rule';
        else if (ref.name === 'Paragraph') {
          const image = ref.node.getChild('Image');
          if (
            image &&
            state.doc.sliceString(ref.from, image.from).trim() === '' &&
            state.doc.sliceString(image.to, ref.to).trim() === ''
          ) {
            kind = 'image';
            const target = image.getChild('URL');
            url = target
              ? resolveImageUrl(
                  state.doc.sliceString(target.from, target.to).replace(/^<|>$/g, ''),
                  state.facet(assetResolver),
                )
              : '';
          }
        }
        if (kind)
          output.push({
            kind,
            from: ref.from,
            to: ref.to,
            source,
            reveal: isRevealed(wholeLines(state, ref), context),
            url,
          });
        return false;
      },
    });
  return output;
}

function contextFor(state: EditorState): RevealContext {
  const context = state.field(previewContext);
  let frozen: Span | undefined;
  if (context.composing) frozen = blockWindow(state, context.position, context.position);
  return { focused: context.focused, selections: state.selection.ranges, frozen };
}

function ranges(items: BlockDecoration[]): Range<Decoration>[] {
  return items.flatMap((item) => {
    if (item.reveal && (item.kind === 'table' || item.kind === 'rule')) return [];
    // A preview below revealed formula source needs the full Markdown range length,
    // not the formula body's length, to map its click back into the document.
    const widget = new BlockWidget(
      item.kind,
      item.source,
      item.url ?? '',
      item.reveal,
      item.to - item.from,
    );
    return item.reveal
      ? [Decoration.widget({ widget, block: true, side: 1 }).range(item.to)]
      : [Decoration.replace({ widget, block: true }).range(item.from, item.to)];
  });
}

function blockWindow(state: EditorState, from: number, to: number): Span {
  const topBlock = (position: number, side: -1 | 1) => {
    let node = syntaxTree(state).resolveInner(position, side);
    while (node.parent && node.parent.name !== 'Document') node = node.parent;
    return node;
  };
  const first = topBlock(from, -1);
  const last = topBlock(to, 1);
  const start = first.name === 'Document' ? state.doc.lineAt(from).from : first.from;
  const end = last.name === 'Document' ? state.doc.lineAt(to).to : last.to;
  const firstLine = state.doc.lineAt(Math.min(from, start));
  const lastLine = state.doc.lineAt(Math.max(to, end));
  return {
    from: state.doc.line(Math.max(1, firstLine.number - 1)).from,
    to: state.doc.line(Math.min(state.doc.lines, lastLine.number + 1)).to,
  };
}

function dirtyWindows(transaction: Transaction): Span[] {
  const windows: Span[] = [];
  transaction.changes.iterChangedRanges((_oldFrom, _oldTo, from, to) =>
    windows.push(blockWindow(transaction.state, from, to)),
  );
  if (
    transaction.selection ||
    transaction.startState.field(previewContext) !== transaction.state.field(previewContext)
  ) {
    for (const range of transaction.startState.selection.ranges)
      windows.push(
        blockWindow(
          transaction.state,
          transaction.changes.mapPos(range.from),
          transaction.changes.mapPos(range.to),
        ),
      );
    for (const range of transaction.state.selection.ranges)
      windows.push(blockWindow(transaction.state, range.from, range.to));
  }
  const before = syntaxTree(transaction.startState);
  const after = syntaxTree(transaction.state);
  if (before !== after && !transaction.docChanged)
    windows.push({ from: Math.min(before.length, after.length), to: after.length });
  windows.sort((a, b) => a.from - b.from);
  const merged: Span[] = [];
  for (const window of windows) {
    const previous = merged.at(-1);
    if (previous && previous.to >= window.from) previous.to = Math.max(previous.to, window.to);
    else merged.push({ ...window });
  }
  return merged;
}

export const blockPreview = StateField.define<DecorationSet>({
  create(state) {
    return Decoration.set(
      ranges(buildBlocks(state, [{ from: 0, to: state.doc.length }], contextFor(state))),
      true,
    );
  },
  update(decorations, transaction) {
    const mapped = decorations.map(transaction.changes);
    const context = contextFor(transaction.state);
    const windows = dirtyWindows(transaction);
    if (!windows.length) return mapped;
    return mapped.update({
      filter(from, to) {
        const span = { from, to };
        return (
          Boolean(context.frozen && intersects(span, context.frozen)) ||
          !windows.some((window) => intersects(span, window))
        );
      },
      add: ranges(buildBlocks(transaction.state, windows, context)),
      sort: true,
    });
  },
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) =>
      view.state.field(field).update({ filter: (from, to) => from < to }),
    ),
  ],
});
