import { WidgetType, EditorView } from '@codemirror/view';
import { markdownParser, renderToHtml, safeUrl } from '@md-viewer/markdown';
import { createCopyButton, extractTableText } from './copy';

let katexPromise: Promise<typeof import('katex')> | undefined;
const formulas = new Map<string, string>();
const heights = new Map<string, number>();

export async function renderFormula(
  element: HTMLElement,
  source: string,
  display: boolean,
  view?: EditorView,
) {
  const key = `${display}:${source}`;
  try {
    const katex = await (katexPromise ??= Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([module]) => module));
    let html = formulas.get(key);
    if (!html) {
      html = katex.renderToString(source, {
        displayMode: display,
        throwOnError: true,
        trust: false,
        strict: 'warn',
        output: 'htmlAndMathml',
      });
      if (formulas.size >= 500) formulas.delete(formulas.keys().next().value!);
      formulas.set(key, html);
    }
    if (!element.isConnected) return;
    element.innerHTML = html;
    view?.requestMeasure();
  } catch (error) {
    element.textContent = source;
    element.classList.add('cm-math-error');
    element.title = error instanceof Error ? error.message : String(error);
  }
}

export class FormulaWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly display: boolean,
  ) {
    super();
  }
  eq(other: FormulaWidget) {
    return other.source === this.source && other.display === this.display;
  }
  toDOM(view: EditorView) {
    const element = document.createElement('span');
    element.className = 'cm-inline-formula';
    element.textContent = this.source;
    void renderFormula(element, this.source, this.display, view);
    element.addEventListener('mousedown', (event) => {
      event.preventDefault();
      const from = view.posAtDOM(element);
      view.dispatch({ selection: { anchor: from }, scrollIntoView: true });
      view.focus();
    });
    return element;
  }
  ignoreEvent() {
    return true;
  }
}

export class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const element = document.createElement('span');
    element.className = 'cm-bullet';
    element.textContent = '•';
    return element;
  }
  ignoreEvent() {
    return false;
  }
}

export type BlockKind = 'table' | 'formula' | 'image' | 'rule';
export class BlockWidget extends WidgetType {
  constructor(
    readonly kind: BlockKind,
    readonly source: string,
    readonly imageUrl = '',
    readonly afterSource = false,
    readonly sourceLength = source.length,
  ) {
    super();
  }
  get key() {
    return `${this.kind}:${this.source}`;
  }
  eq(other: BlockWidget) {
    return (
      this.kind === other.kind &&
      this.source === other.source &&
      this.imageUrl === other.imageUrl &&
      this.afterSource === other.afterSource &&
      this.sourceLength === other.sourceLength
    );
  }
  get estimatedHeight() {
    return heights.get(this.key) ?? (this.kind === 'table' ? 140 : this.kind === 'rule' ? 70 : 100);
  }
  toDOM(view: EditorView) {
    const element = document.createElement('div');
    element.className = `cm-preview-widget cm-widget-${this.kind}`;
    element.tabIndex = 0;
    if (this.kind === 'table') {
      element.innerHTML = renderToHtml(this.source, markdownParser.parse(this.source), {
        positions: true,
      }).html;
      element.appendChild(
        createCopyButton(() => extractTableText(element.querySelector('table')) || this.source),
      );
    } else if (this.kind === 'rule') element.appendChild(document.createElement('hr'));
    else if (this.kind === 'formula') {
      const body = document.createElement('div');
      body.className = 'cm-formula-body';
      body.textContent = this.source;
      element.appendChild(body);
      element.appendChild(createCopyButton(() => this.source));
      void renderFormula(body, this.source, true, view);
    } else {
      const image = document.createElement('img');
      image.alt = this.source;
      image.loading = 'lazy';
      if (this.imageUrl) image.src = this.imageUrl;
      else {
        element.classList.add('image-placeholder');
        element.textContent = this.source;
      }
      image.addEventListener('load', () => view.requestMeasure());
      image.addEventListener('error', () => {
        image.replaceWith(document.createTextNode(this.source));
        element.classList.add('image-placeholder');
        view.requestMeasure();
      });
      if (this.imageUrl) element.appendChild(image);
    }
    const reveal = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.copy-block-button')) return;
      event.preventDefault();
      let from = view.posAtDOM(element);
      if (this.afterSource) from -= this.sourceLength;
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('[data-cell-pos]')
          : null;
      const anchor = Math.max(
        0,
        Math.min(view.state.doc.length, from + Number(target?.dataset.cellPos ?? 0)),
      );
      view.dispatch({ selection: { anchor }, scrollIntoView: true });
      view.focus();
    };
    element.addEventListener('mousedown', reveal);
    element.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') reveal(event);
    });
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        if (heights.size >= 500) heights.delete(heights.keys().next().value!);
        const measured =
          entry.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height;
        heights.set(this.key, measured);
        view.requestMeasure();
      }
    });
    observer.observe(element);
    widgetObservers.set(element, observer);
    return element;
  }
  destroy(dom: HTMLElement) {
    widgetObservers.get(dom)?.disconnect();
    widgetObservers.delete(dom);
  }
  ignoreEvent() {
    return true;
  }
}
const widgetObservers = new WeakMap<HTMLElement, ResizeObserver>();

export function resolveImageUrl(url: string, resolve: (url: string) => string): string {
  return safeUrl(url, 'image') ? resolve(url) : '';
}
