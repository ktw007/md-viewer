import { syntaxTree } from '@codemirror/language';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { tokenizeCode } from '@md-viewer/markdown';

const TOKEN_MARKS = {
  comment: Decoration.mark({ class: 'tok-comment' }),
  string: Decoration.mark({ class: 'tok-string' }),
  keyword: Decoration.mark({ class: 'tok-keyword' }),
  number: Decoration.mark({ class: 'tok-number' }),
  function: Decoration.mark({ class: 'tok-function' }),
  type: Decoration.mark({ class: 'tok-type' }),
  operator: Decoration.mark({ class: 'tok-operator' }),
  punctuation: Decoration.mark({ class: 'tok-punctuation' }),
} as const;

function buildCodeHighlights(view: EditorView): DecorationSet {
  const ranges: ReturnType<Decoration['range']>[] = [];
  const seen = new Set<number>();
  const tree = syntaxTree(view.state);
  const doc = view.state.doc;

  for (const visible of view.visibleRanges) {
    tree.iterate({
      from: visible.from,
      to: visible.to,
      enter(ref) {
        if (ref.name !== 'FencedCode') return;
        if (seen.has(ref.from)) return false;
        seen.add(ref.from);
        const infoNode = ref.node.getChild('CodeInfo');
        if (!infoNode) return false;
        const lang = doc.sliceString(infoNode.from, infoNode.to).trim().split(/\s/)[0] ?? '';
        if (!lang) return false;
        for (const textNode of ref.node.getChildren('CodeText')) {
          const code = doc.sliceString(textNode.from, textNode.to);
          const tokens = tokenizeCode(code, lang);
          for (const token of tokens) {
            const from = textNode.from + token.from;
            const to = textNode.from + token.to;
            if (from < to) ranges.push(TOKEN_MARKS[token.type].range(from, to));
          }
        }
        return false;
      },
    });
  }

  return Decoration.set(ranges, true);
}

export const codeBlockHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildCodeHighlights(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = buildCodeHighlights(update.view);
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
  },
);
