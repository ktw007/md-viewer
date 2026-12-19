import { Compartment, EditorState, Transaction } from '@codemirror/state';
import type { ChangeSpec, Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, drawSelection, keymap } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { syntaxHighlighting, syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { searchKeymap, openSearchPanel } from '@codemirror/search';
import { markdownExtensions, markdownParser, getHeadings, safeUrl } from '@md-viewer/markdown';
import type { Heading } from '@md-viewer/markdown';
import { inlinePreview } from './preview/inline';
import { assetResolver, blockPreview } from './preview/blocks';
import { codeBlockHighlight } from './preview/codeHighlight';
import { compositionEffect, focusEffect, focusTracking, previewContext } from './preview/context';
import { applyFormat, markdownEditKeymap, toggleTaskCheckboxAt } from './keymap';
import type { FormatAction } from './keymap';
import { editorialHighlightStyle } from './theme';

export type EditorMode = 'live' | 'source';
export { renderFormula } from './preview/widgets';
export { copyText, createCopyButton, extractTableText } from './preview/copy';
export type { CopyLabels } from './preview/copy';
export type { FormatAction } from './keymap';

export interface SelectionInfo {
  empty: boolean;
  length: number;
  rect: { left: number; top: number; bottom: number } | null;
}

export interface EditorOptions {
  text: string;
  resolveAsset?: (url: string) => string;
  openLink?: (url: string) => void;
  onChange?: (info: { length: number; lines: number }) => void;
  onCursor?: (line: number, column: number, position: number) => void;
  onSelection?: (selection: SelectionInfo) => void;
  onOutline?: (headings: Heading[]) => void;
  onCompositionChange?: (active: boolean) => void;
}
export interface EditorHandle {
  view: EditorView;
  setText(text: string): void;
  getText(): string;
  getTree(): ReturnType<typeof markdownParser.parse>;
  applyExternal(changes: ChangeSpec): boolean;
  setMode(mode: EditorMode): void;
  setReadonly(readonly: boolean): void;
  setFocusMode(enabled: boolean): void;
  setTypewriter(enabled: boolean): void;
  format(action: FormatAction): void;
  toggleTaskAt(markPos: number): boolean;
  focus(): void;
  scrollToPos(position: number, options?: { offsetY?: number }): void;
  selectRange(from: number, to: number): void;
  getScrollTop(): number;
  setScrollTop(top: number): void;
  getCursorPos(): number;
  setCursorPos(position: number): void;
  search(): void;
  isComposing(): boolean;
  destroy(): void;
}

const zhPhrases = EditorState.phrases.of({
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  'by word': '全字匹配',
  regexp: '正则',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'replaced $ matches': '已替换 $ 处',
  'replaced match on line $': '已替换第 $ 行匹配',
  'on line': '位于第',
});

const activeFocusLine = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    build(view: EditorView): DecorationSet {
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      let start = line.number;
      let end = line.number;
      while (start > 1 && view.state.doc.line(start - 1).text.trim() !== '') start--;
      while (end < view.state.doc.lines && view.state.doc.line(end + 1).text.trim() !== '') end++;
      const ranges = [];
      for (let n = start; n <= end; n++) {
        ranges.push(
          Decoration.line({ class: 'cm-focus-active' }).range(view.state.doc.line(n).from),
        );
      }
      return Decoration.set(ranges, true);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = this.build(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

export function createEditor(parent: HTMLElement, options: EditorOptions): EditorHandle {
  const mode = new Compartment();
  const editable = new Compartment();
  const focusComp = new Compartment();
  let currentMode: EditorMode = 'live';
  let focusModeEnabled = false;
  let typewriterEnabled = false;
  let destroyed = false;
  let compositionFrame = 0;
  let outlineTimer: ReturnType<typeof setTimeout> | undefined;
  const live: Extension[] = [inlinePreview, blockPreview];
  const language = markdown({ extensions: markdownExtensions, completeHTMLTags: false });

  const emitSelection = (view: EditorView) => {
    if (!options.onSelection) return;
    const sel = view.state.selection.main;
    if (sel.empty || !view.hasFocus || view.compositionStarted) {
      options.onSelection({ empty: true, length: 0, rect: null });
      return;
    }
    const startCoords = view.coordsAtPos(sel.from);
    const endCoords = view.coordsAtPos(sel.to);
    if (!startCoords || !endCoords) {
      options.onSelection({ empty: false, length: sel.to - sel.from, rect: null });
      return;
    }
    options.onSelection({
      empty: false,
      length: sel.to - sel.from,
      rect: {
        left: (startCoords.left + endCoords.left) / 2,
        top: Math.min(startCoords.top, endCoords.top),
        bottom: Math.max(startCoords.bottom, endCoords.bottom),
      },
    });
  };

  const extensions: Extension[] = [
    language,
    history(),
    closeBrackets(),
    drawSelection(),
    EditorView.lineWrapping,
    syntaxHighlighting(editorialHighlightStyle),
    codeBlockHighlight,
    zhPhrases,
    keymap.of([
      ...markdownEditKeymap,
      ...closeBracketsKeymap,
      ...searchKeymap,
      ...defaultKeymap,
      ...historyKeymap,
    ]),
    previewContext,
    focusTracking,
    assetResolver.of(options.resolveAsset ?? ((url) => url)),
    mode.of(live),
    editable.of(EditorView.editable.of(true)),
    focusComp.of([]),
    EditorView.contentAttributes.of({ spellcheck: 'false', 'aria-label': 'Markdown' }),
    EditorView.domEventObservers({
      compositionstart(_event, view) {
        cancelAnimationFrame(compositionFrame);
        view.dispatch({
          effects: compositionEffect.of({ active: true, position: view.state.selection.main.head }),
        });
        options.onCompositionChange?.(true);
      },
      compositionend(_event, view) {
        compositionFrame = requestAnimationFrame(() => {
          if (destroyed) return;
          view.dispatch({
            effects: compositionEffect.of({
              active: false,
              position: view.state.selection.main.head,
            }),
          });
          options.onCompositionChange?.(false);
        });
      },
      mousedown(event, view) {
        if (!(event.ctrlKey || event.metaKey)) return;
        const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (position === null) return;
        let node = syntaxTree(view.state).resolveInner(position, -1);
        while (node.parent && node.name !== 'Link') node = node.parent;
        const url = node.name === 'Link' ? node.getChild('URL') : null;
        if (url) {
          const target = view.state.doc.sliceString(url.from, url.to);
          if (safeUrl(target)) options.openLink?.(target);
        }
      },
    }),
    EditorView.updateListener.of((update) => {
      if (
        update.docChanged &&
        !update.transactions.every(
          (transaction) =>
            transaction.annotation(Transaction.userEvent) === 'input.external' ||
            transaction.annotation(Transaction.userEvent) === 'input.load',
        )
      )
        options.onChange?.({ length: update.state.doc.length, lines: update.state.doc.lines });
      if (update.docChanged || update.selectionSet) {
        const position = update.state.selection.main.head;
        const line = update.state.doc.lineAt(position);
        options.onCursor?.(line.number, position - line.from + 1, position);
        if (typewriterEnabled && update.view.hasFocus && !update.view.compositionStarted) {
          update.view.requestMeasure({
            read() {
              const coords = update.view.coordsAtPos(position);
              const scroller = update.view.scrollDOM.getBoundingClientRect();
              if (!coords || scroller.height === 0) return null;
              return coords.top - (scroller.top + scroller.height * 0.42);
            },
            write(delta) {
              if (delta !== null && Math.abs(delta) > 6) {
                update.view.scrollDOM.scrollTop += delta;
              }
            },
          });
        }
      }
      if (
        update.docChanged ||
        update.selectionSet ||
        update.focusChanged ||
        update.viewportChanged
      ) {
        emitSelection(update.view);
      }
      if (
        options.onOutline &&
        (update.docChanged || syntaxTree(update.startState) !== syntaxTree(update.state))
      ) {
        clearTimeout(outlineTimer);
        outlineTimer = setTimeout(() => {
          if (!destroyed)
            options.onOutline?.(getHeadings(view.state.doc.toString(), syntaxTree(view.state)));
        }, 80);
      }
    }),
  ];
  const view = new EditorView({
    state: EditorState.create({ doc: options.text, extensions }),
    parent,
  });
  parent.classList.add('editor-live');
  options.onOutline?.(getHeadings(view.state.doc.toString(), syntaxTree(view.state)));
  return {
    view,
    setText(text) {
      if (view.compositionStarted || view.state.field(previewContext).composing)
        throw new Error('Cannot load a document during IME composition.');
      view.setState(EditorState.create({ doc: text, extensions }));
      view.dispatch({
        effects: [
          focusEffect.of(view.hasFocus),
          mode.reconfigure(currentMode === 'live' ? live : []),
          focusComp.reconfigure(focusModeEnabled ? [activeFocusLine] : []),
        ],
      });
    },
    getText: () => view.state.doc.toString(),
    getTree: () =>
      syntaxTreeAvailable(view.state, view.state.doc.length)
        ? syntaxTree(view.state)
        : markdownParser.parse(view.state.doc.toString()),
    applyExternal(changes) {
      if (view.compositionStarted || view.state.field(previewContext).composing) return false;
      view.dispatch({
        changes,
        annotations: [
          Transaction.addToHistory.of(false),
          Transaction.userEvent.of('input.external'),
        ],
      });
      return true;
    },
    setMode(next) {
      currentMode = next;
      parent.classList.toggle('editor-live', next === 'live');
      parent.classList.toggle('editor-source', next === 'source');
      view.dispatch({ effects: mode.reconfigure(next === 'live' ? live : []) });
      view.requestMeasure();
    },
    setReadonly(readonly) {
      view.dispatch({
        effects: editable.reconfigure([
          EditorView.editable.of(!readonly),
          EditorState.readOnly.of(readonly),
        ]),
      });
    },
    setFocusMode(enabled) {
      focusModeEnabled = enabled;
      parent.classList.toggle('editor-focus-mode', enabled);
      view.dispatch({ effects: focusComp.reconfigure(enabled ? [activeFocusLine] : []) });
    },
    setTypewriter(enabled) {
      typewriterEnabled = enabled;
      parent.classList.toggle('editor-typewriter', enabled);
      view.requestMeasure();
    },
    format(action) {
      applyFormat(view, action);
      view.focus();
    },
    toggleTaskAt(markPos) {
      return toggleTaskCheckboxAt(view, markPos);
    },
    focus: () => view.focus(),
    scrollToPos(position, scrollOptions) {
      const clamped = Math.min(view.state.doc.length, Math.max(0, position));
      const offsetY = scrollOptions?.offsetY;
      view.dispatch({
        selection: { anchor: clamped },
        effects: EditorView.scrollIntoView(clamped, {
          y: offsetY === undefined ? 'start' : 'center',
        }),
      });
      view.focus();
      const align = (retries: number) => {
        if (destroyed) return;
        view.requestMeasure({
          read() {
            const coords = view.coordsAtPos(clamped);
            const scroller = view.scrollDOM.getBoundingClientRect();
            if (!coords || scroller.height === 0) return null;
            const target =
              offsetY === undefined
                ? Math.min(32, scroller.height * 0.15)
                : Math.max(24, Math.min(scroller.height - 48, offsetY));
            return coords.top - (scroller.top + target);
          },
          write(delta) {
            if (delta === null) {
              if (retries > 0) {
                view.dispatch({
                  effects: EditorView.scrollIntoView(clamped, {
                    y: offsetY === undefined ? 'start' : 'center',
                  }),
                });
                align(retries - 1);
              }
              return;
            }
            if (Math.abs(delta) > 1) {
              view.scrollDOM.scrollTop += delta;
            }
          },
        });
      };
      align(1);
    },
    selectRange(from, to) {
      const anchor = Math.min(view.state.doc.length, Math.max(0, from));
      const head = Math.min(view.state.doc.length, Math.max(anchor, to));
      view.dispatch({
        selection: { anchor, head },
        effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
      });
      view.focus();
    },
    getScrollTop: () => view.scrollDOM.scrollTop,
    setScrollTop(top) {
      view.scrollDOM.scrollTop = top;
    },
    getCursorPos: () => view.state.selection.main.head,
    setCursorPos(position) {
      const clamped = Math.min(view.state.doc.length, Math.max(0, position));
      view.dispatch({ selection: { anchor: clamped } });
    },
    search: () => {
      openSearchPanel(view);
    },
    isComposing: () => view.compositionStarted || view.state.field(previewContext).composing,
    destroy() {
      destroyed = true;
      cancelAnimationFrame(compositionFrame);
      clearTimeout(outlineTimer);
      view.destroy();
    },
  };
}
