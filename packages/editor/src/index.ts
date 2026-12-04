import { Compartment, EditorState, Transaction } from '@codemirror/state';
import type { ChangeSpec, Extension } from '@codemirror/state';
import { EditorView, drawSelection, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { syntaxHighlighting, syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { searchKeymap, openSearchPanel } from '@codemirror/search';
import { markdownExtensions, markdownParser, getHeadings, safeUrl } from '@md-viewer/markdown';
import type { Heading } from '@md-viewer/markdown';
import { inlinePreview } from './preview/inline';
import { assetResolver, blockPreview } from './preview/blocks';
import { compositionEffect, focusEffect, focusTracking, previewContext } from './preview/context';
import { editorialHighlightStyle } from './theme';

export type EditorMode = 'live' | 'source';
export { renderFormula } from './preview/widgets';
export interface EditorOptions {
  text: string;
  resolveAsset?: (url: string) => string;
  openLink?: (url: string) => void;
  onChange?: (info: { length: number; lines: number }) => void;
  onCursor?: (line: number, column: number, position: number) => void;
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
  focus(): void;
  scrollToPos(position: number): void;
  search(): void;
  isComposing(): boolean;
  destroy(): void;
}

export function createEditor(parent: HTMLElement, options: EditorOptions): EditorHandle {
  const mode = new Compartment();
  const editable = new Compartment();
  let currentMode: EditorMode = 'live';
  let destroyed = false;
  let compositionFrame = 0;
  let outlineTimer: ReturnType<typeof setTimeout> | undefined;
  const live: Extension[] = [inlinePreview, blockPreview];
  const language = markdown({ extensions: markdownExtensions, completeHTMLTags: false });
  const extensions: Extension[] = [
    language,
    history(),
    drawSelection(),
    EditorView.lineWrapping,
    syntaxHighlighting(editorialHighlightStyle),
    keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap]),
    previewContext,
    focusTracking,
    assetResolver.of(options.resolveAsset ?? ((url) => url)),
    mode.of(live),
    editable.of(EditorView.editable.of(true)),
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
    },
    setReadonly(readonly) {
      view.dispatch({
        effects: editable.reconfigure([
          EditorView.editable.of(!readonly),
          EditorState.readOnly.of(readonly),
        ]),
      });
    },
    focus: () => view.focus(),
    scrollToPos(position) {
      view.dispatch({
        selection: { anchor: Math.min(view.state.doc.length, Math.max(0, position)) },
        effects: EditorView.scrollIntoView(position, { y: 'start' }),
      });
      view.focus();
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
