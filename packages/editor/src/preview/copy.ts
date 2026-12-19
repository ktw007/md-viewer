import type { EditorState } from '@codemirror/state';
import type { syntaxTree } from '@codemirror/language';

export type MarkdownSyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

export interface CopyLabels {
  copy: string;
  copied: string;
}

const DEFAULT_LABELS: CopyLabels = {
  copy: '复制',
  copied: '已复制',
};

const COPY_ICON =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"/></svg>';

const CHECK_ICON =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>';

export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below when clipboard API is unavailable or denied.
    }
  }
  if (typeof document === 'undefined') return false;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const selection = document.getSelection();
  const ranges: Range[] = [];
  if (selection) {
    for (let i = 0; i < selection.rangeCount; i++) {
      ranges.push(selection.getRangeAt(i).cloneRange());
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  try {
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (selection) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
    active?.focus({ preventScroll: true });
  }
}

export function createCopyButton(
  getText: () => string,
  labels?: Partial<CopyLabels>,
): HTMLButtonElement {
  const copyLabel = labels?.copy ?? DEFAULT_LABELS.copy;
  const copiedLabel = labels?.copied ?? DEFAULT_LABELS.copied;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'copy-block-button';
  button.setAttribute('aria-label', copyLabel);
  button.title = copyLabel;

  const icon = document.createElement('span');
  icon.className = 'copy-block-icon';
  icon.innerHTML = COPY_ICON;

  const label = document.createElement('span');
  label.className = 'copy-block-label';
  label.textContent = copyLabel;

  button.append(icon, label);

  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  button.addEventListener('mousedown', stop);
  button.addEventListener('dblclick', stop);
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    void copyText(getText()).then((ok) => {
      if (!ok || !button.isConnected) return;
      clearTimeout(resetTimer);
      button.dataset.copied = 'true';
      button.setAttribute('aria-label', copiedLabel);
      button.title = copiedLabel;
      icon.innerHTML = CHECK_ICON;
      label.textContent = copiedLabel;
      resetTimer = setTimeout(() => {
        if (!button.isConnected) return;
        delete button.dataset.copied;
        button.setAttribute('aria-label', copyLabel);
        button.title = copyLabel;
        icon.innerHTML = COPY_ICON;
        label.textContent = copyLabel;
      }, 1600);
    });
  });

  return button;
}

export function extractCodeBlockText(state: EditorState, node: MarkdownSyntaxNode): string {
  const parts = node
    .getChildren('CodeText')
    .map((child) => state.doc.sliceString(child.from, child.to));
  if (parts.length > 0) return parts.join('').replace(/\n$/, '');
  const raw = state.doc.sliceString(node.from, node.to);
  if (node.name === 'FencedCode') {
    const lines = raw.split('\n');
    const body = lines.slice(
      1,
      lines.length > 1 && /^\s*(?:`{3,}|~{3,})\s*$/.test(lines.at(-1)!) ? -1 : undefined,
    );
    return body.join('\n');
  }
  return raw.replace(/\n$/, '');
}

export function extractBlockquoteText(state: EditorState, node: MarkdownSyntaxNode): string {
  const raw = state.doc.sliceString(node.from, node.to);
  return raw
    .split('\n')
    .map((line) => line.replace(/^(?:[ \t]*>[ \t]?)+/, ''))
    .join('\n')
    .trim();
}

export function extractTableText(table: HTMLTableElement | null): string {
  if (!table) return '';
  return Array.from(table.querySelectorAll('tr'))
    .map((row) =>
      Array.from(row.querySelectorAll('th, td'))
        .map((cell) => cell.textContent?.trim() ?? '')
        .join('\t'),
    )
    .join('\n');
}
