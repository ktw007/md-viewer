import type { EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import type { RevealContext, Span } from './reveal';
import { intersects, isRevealed, wholeLines } from './reveal';
import { previewContext } from './context';
import { FormulaWidget, BulletWidget } from './widgets';
import { createCopyButton, extractBlockquoteText, extractCodeBlockText } from './copy';
import type { MarkdownSyntaxNode } from './copy';
import { toggleTaskCheckboxAt } from '../keymap';

function findEnclosingNode(
  state: EditorState,
  pos: number,
  names: readonly string[],
  outermost = false,
): MarkdownSyntaxNode | null {
  for (const side of [-1, 1] as const) {
    let cur: MarkdownSyntaxNode | null = syntaxTree(state).resolveInner(pos, side);
    let found: MarkdownSyntaxNode | null = null;
    while (cur) {
      if (names.includes(cur.name)) {
        found = cur;
        if (!outermost) return found;
      }
      cur = cur.parent;
    }
    if (found) return found;
  }
  return null;
}

class CodeLangWidget extends WidgetType {
  constructor(readonly lang: string) {
    super();
  }
  eq(other: CodeLangWidget) {
    return other.lang === this.lang;
  }
  toDOM(view: EditorView) {
    const header = document.createElement('span');
    header.className = 'cm-codeblock-header';
    const badge = document.createElement('span');
    badge.className = 'cm-codeblock-lang';
    badge.textContent = this.lang || 'text';
    const button = createCopyButton(() => {
      const pos = view.posAtDOM(header);
      const node = findEnclosingNode(view.state, pos, ['FencedCode', 'CodeBlock']);
      return node ? extractCodeBlockText(view.state, node) : '';
    });
    header.append(badge, button);
    return header;
  }
  ignoreEvent(event: Event) {
    return event.target instanceof Element && Boolean(event.target.closest('.copy-block-button'));
  }
}

class BlockCopyWidget extends WidgetType {
  constructor(readonly blockKind: 'code' | 'blockquote') {
    super();
  }
  eq(other: BlockCopyWidget) {
    return other.blockKind === this.blockKind;
  }
  toDOM(view: EditorView) {
    const anchor = document.createElement('span');
    anchor.className = `cm-block-copy-anchor cm-block-copy-${this.blockKind}`;
    const button = createCopyButton(() => {
      const pos = view.posAtDOM(anchor);
      if (this.blockKind === 'code') {
        const node = findEnclosingNode(view.state, pos, ['FencedCode', 'CodeBlock']);
        return node ? extractCodeBlockText(view.state, node) : '';
      }
      const node = findEnclosingNode(view.state, pos, ['Blockquote'], true);
      return node ? extractBlockquoteText(view.state, node) : '';
    });
    anchor.appendChild(button);
    return anchor;
  }
  ignoreEvent() {
    return true;
  }
}

class TaskCheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: TaskCheckboxWidget) {
    return other.checked === this.checked;
  }
  toDOM(view: EditorView) {
    const box = document.createElement('span');
    box.className = this.checked ? 'cm-task-box cm-task-checked' : 'cm-task-box';
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(this.checked));
    box.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const pos = view.posAtDOM(box);
      toggleTaskCheckboxAt(view, pos + 1);
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

const CALLOUT_LABELS: Record<string, string> = {
  note: '说明',
  tip: '提示',
  important: '重要',
  warning: '注意',
  caution: '警告',
};

class CalloutBadgeWidget extends WidgetType {
  constructor(readonly calloutKind: string) {
    super();
  }
  eq(other: CalloutBadgeWidget) {
    return other.calloutKind === this.calloutKind;
  }
  toDOM() {
    const badge = document.createElement('span');
    badge.className = `cm-callout-badge cm-callout-badge-${this.calloutKind}`;
    badge.textContent = CALLOUT_LABELS[this.calloutKind] ?? this.calloutKind.toUpperCase();
    return badge;
  }
  ignoreEvent() {
    return false;
  }
}

export interface InlineDecoration extends Span {
  kind:
    | 'mark'
    | 'hide'
    | 'line'
    | 'formula'
    | 'bullet'
    | 'code-lang'
    | 'task'
    | 'copy'
    | 'callout-badge';
  className?: string;
  source?: string;
  checked?: boolean;
  copyKind?: 'code' | 'blockquote';
}
const styles: Record<string, string> = {
  StrongEmphasis: 'cm-strong',
  Emphasis: 'cm-emphasis',
  InlineCode: 'cm-inline-code',
  Strikethrough: 'cm-strikethrough',
  Highlight: 'cm-highlight',
};

export function buildInline(
  state: EditorState,
  ranges: readonly Span[],
  context: RevealContext,
): InlineDecoration[] {
  const output: InlineDecoration[] = [];
  const seen = new Set<string>();
  const text = (from: number, to: number) => state.doc.sliceString(from, to);
  for (const range of ranges)
    syntaxTree(state).iterate({
      from: range.from,
      to: range.to,
      enter(ref) {
        const key = `${ref.name}:${ref.from}:${ref.to}`;
        if (seen.has(key)) return false;
        seen.add(key);
        if (context.frozen && intersects(ref, context.frozen) && ref.name !== 'Document')
          return false;
        const node = ref.node;
        const revealed = isRevealed(ref, context);
        const hide = (from: number, to: number) => {
          if (from < to && state.doc.lineAt(from).number === state.doc.lineAt(to).number)
            output.push({
              kind: revealed ? 'mark' : 'hide',
              className: 'cm-format-marker',
              from,
              to,
            });
        };
        if (/^ATXHeading[1-6]$/.test(ref.name)) {
          output.push({
            kind: 'line',
            from: state.doc.lineAt(ref.from).from,
            to: state.doc.lineAt(ref.from).from,
            className: `cm-h${ref.name.at(-1)}`,
          });
          for (const mark of node.getChildren('HeaderMark')) {
            let end = mark.to;
            while (text(end, end + 1) === ' ') end++;
            hide(mark.from, Math.min(end, ref.to));
          }
        } else if (styles[ref.name]) {
          output.push({ kind: 'mark', from: ref.from, to: ref.to, className: styles[ref.name] });
          const markName =
            ref.name === 'InlineCode'
              ? 'CodeMark'
              : ref.name === 'Strikethrough'
                ? 'StrikethroughMark'
                : ref.name === 'Highlight'
                  ? 'HighlightMark'
                  : 'EmphasisMark';
          for (const mark of node.getChildren(markName)) hide(mark.from, mark.to);
        } else if (ref.name === 'Link') {
          if (/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i.test(text(ref.from, ref.to))) {
            return false;
          }
          const close = node
            .getChildren('LinkMark')
            .find((mark) => text(mark.from, mark.to) === ']');
          if (close) {
            output.push({ kind: 'mark', className: 'cm-link', from: ref.from + 1, to: close.from });
            hide(ref.from, ref.from + 1);
            hide(close.from, ref.to);
          }
          return false;
        } else if (ref.name === 'InlineMath') {
          if (!revealed)
            output.push({
              kind: 'formula',
              from: ref.from,
              to: ref.to,
              source: text(ref.from + 1, ref.to - 1),
            });
          else for (const mark of node.getChildren('MathMark')) hide(mark.from, mark.to);
          return false;
        } else if (ref.name === 'ListMark' && /^[*+-]$/.test(text(ref.from, ref.to))) {
          output.push({ kind: 'bullet', from: ref.from, to: ref.to });
        } else if (ref.name === 'TaskMarker') {
          if (!revealed) {
            output.push({
              kind: 'task',
              from: ref.from,
              to: ref.to,
              checked: /[xX]/.test(text(ref.from, ref.to)),
            });
          } else {
            hide(ref.from, ref.to);
          }
          return false;
        } else if (ref.name === 'Blockquote') {
          const firstLine = state.doc.lineAt(ref.from).number;
          const lastLine = state.doc.lineAt(ref.to).number;
          const beginLine = state.doc.line(firstLine);
          const calloutMatch =
            /^[ \t]*>[ \t]*(\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\])[ \t]*$/i.exec(
              beginLine.text,
            );
          const calloutKind = calloutMatch?.[2]?.toLowerCase();
          for (let n = firstLine; n <= lastLine; n++) {
            const line = state.doc.line(n);
            const classes = ['cm-blockquote-line'];
            if (calloutKind) classes.push('cm-callout-line', `cm-callout-${calloutKind}`);
            if (n === firstLine) classes.push('cm-blockquote-begin');
            if (n === lastLine) classes.push('cm-blockquote-end');
            output.push({
              kind: 'line',
              from: line.from,
              to: line.from,
              className: classes.join(' '),
            });
          }
          if (calloutKind && calloutMatch?.[1]) {
            const markerOffset = beginLine.text.indexOf(calloutMatch[1]);
            const markerFrom = beginLine.from + markerOffset;
            const markerTo = markerFrom + calloutMatch[1].length;
            const lineRevealed = isRevealed({ from: beginLine.from, to: beginLine.to }, context);
            if (!lineRevealed && markerOffset >= 0) {
              output.push({
                kind: 'callout-badge',
                from: markerFrom,
                to: markerTo,
                source: calloutKind,
              });
            }
          }
          if (node.parent?.name !== 'Blockquote') {
            output.push({
              kind: 'copy',
              from: beginLine.to,
              to: beginLine.to,
              copyKind: 'blockquote',
            });
          }
        } else if (ref.name === 'QuoteMark') {
          const line = state.doc.lineAt(ref.from);
          const lineRevealed = isRevealed({ from: line.from, to: line.to }, context);
          let end = ref.to;
          if (text(end, end + 1) === ' ') end++;
          if (ref.from < end) {
            output.push({
              kind: lineRevealed ? 'mark' : 'hide',
              className: 'cm-format-marker',
              from: ref.from,
              to: end,
            });
          }
          return false;
        } else if (ref.name === 'FencedCode' || ref.name === 'CodeBlock') {
          const firstLine = state.doc.lineAt(ref.from).number;
          const lastLine = state.doc.lineAt(ref.to).number;
          const blockRevealed = isRevealed(wholeLines(state, ref), context);
          for (let n = firstLine; n <= lastLine; n++) {
            const line = state.doc.line(n);
            const classes = ['cm-codeblock-line'];
            if (n === firstLine) classes.push('cm-codeblock-begin');
            if (n === lastLine) classes.push('cm-codeblock-end');
            if (ref.name === 'FencedCode' && (n === firstLine || n === lastLine))
              classes.push(blockRevealed ? 'cm-codeblock-fence-revealed' : 'cm-codeblock-fence');
            output.push({
              kind: 'line',
              from: line.from,
              to: line.from,
              className: classes.join(' '),
            });
          }
          const openLine = state.doc.line(firstLine);
          if (ref.name === 'FencedCode' && !blockRevealed) {
            const infoNode = node.getChild('CodeInfo');
            const lang = infoNode
              ? (text(infoNode.from, infoNode.to).trim().split(/\s/)[0] ?? '')
              : '';
            if (openLine.from < openLine.to) {
              output.push({
                kind: 'code-lang',
                from: openLine.from,
                to: openLine.to,
                source: lang,
              });
            }
            const isClosingFence = (lineText: string) => /^\s*(?:`{3,}|~{3,})\s*$/.test(lineText);
            if (lastLine > firstLine) {
              const closeLine = state.doc.line(lastLine);
              if (closeLine.from < closeLine.to && isClosingFence(closeLine.text)) {
                output.push({
                  kind: 'hide',
                  from: closeLine.from,
                  to: closeLine.to,
                });
              }
            }
          } else {
            output.push({
              kind: 'copy',
              from: openLine.to,
              to: openLine.to,
              copyKind: 'code',
            });
          }
          return false;
        }
        if (['Table', 'BlockMath', 'Image', 'HTMLBlock'].includes(ref.name)) return false;
      },
    });
  return output;
}

function decorations(items: InlineDecoration[]): DecorationSet {
  return Decoration.set(
    items
      .filter((item) => item.kind === 'line' || item.kind === 'copy' || item.from < item.to)
      .map((item) => {
        switch (item.kind) {
          case 'line':
            return Decoration.line({ class: item.className }).range(item.from);
          case 'copy':
            return Decoration.widget({
              widget: new BlockCopyWidget(item.copyKind ?? 'code'),
              side: 1,
            }).range(item.from);
          case 'hide':
            return Decoration.replace({}).range(item.from, item.to);
          case 'formula':
            return Decoration.replace({
              widget: new FormulaWidget(item.source ?? '', false),
            }).range(item.from, item.to);
          case 'bullet':
            return Decoration.replace({ widget: new BulletWidget() }).range(item.from, item.to);
          case 'code-lang':
            return Decoration.replace({ widget: new CodeLangWidget(item.source ?? '') }).range(
              item.from,
              item.to,
            );
          case 'task':
            return Decoration.replace({
              widget: new TaskCheckboxWidget(Boolean(item.checked)),
            }).range(item.from, item.to);
          case 'callout-badge':
            return Decoration.replace({
              widget: new CalloutBadgeWidget(item.source ?? 'note'),
            }).range(item.from, item.to);
          default:
            return Decoration.mark({ class: item.className }).range(item.from, item.to);
        }
      }),
    true,
  );
}

export const inlinePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    build(view: EditorView) {
      const context = view.state.field(previewContext);
      return decorations(
        buildInline(view.state, view.visibleRanges, {
          focused: view.hasFocus,
          selections: view.state.selection.ranges,
          frozen: context.composing
            ? {
                from: view.state.doc.lineAt(context.position).from,
                to: view.state.doc.lineAt(context.position).to,
              }
            : undefined,
        }),
      );
    }
    update(update: ViewUpdate) {
      if (!(
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        update.focusChanged ||
        update.startState.field(previewContext) !== update.state.field(previewContext) ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ))
        return;
      const context = update.state.field(previewContext);
      if (context.composing || update.view.compositionStarted) {
        const line = update.state.doc.lineAt(context.position);
        const frozen = { from: line.from, to: line.to };
        const kept = this.decorations
          .map(update.changes)
          .update({ filter: (from, to) => intersects({ from, to }, frozen) });
        const next = this.build(update.view);
        const add: ReturnType<Decoration['range']>[] = [];
        next.between(0, update.state.doc.length, (from, to, value) => {
          add.push(value.range(from, to));
        });
        this.decorations = kept.update({ add, sort: true });
      } else this.decorations = this.build(update.view);
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of(
        (view) =>
          view.plugin(plugin)?.decorations.update({
            filter: (from, to, value) =>
              from < to && (Boolean(value.spec.widget) || Boolean(value.spec.replace)),
          }) ?? Decoration.none,
      ),
  },
);
