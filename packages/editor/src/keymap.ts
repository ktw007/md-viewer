import { EditorSelection } from '@codemirror/state';
import type { ChangeSpec } from '@codemirror/state';
import type { EditorView, KeyBinding } from '@codemirror/view';

export type FormatAction =
  | 'bold'
  | 'italic'
  | 'strikethrough'
  | 'code'
  | 'highlight'
  | 'link'
  | 'quote'
  | 'codeblock'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bullet'
  | 'task';

export function toggleInlineWrap(view: EditorView, marker: string): boolean {
  const { state } = view;
  const len = marker.length;
  const transaction = state.changeByRange((range) => {
    const selected = state.doc.sliceString(range.from, range.to);
    const before = range.from >= len ? state.doc.sliceString(range.from - len, range.from) : '';
    const after =
      range.to + len <= state.doc.length ? state.doc.sliceString(range.to, range.to + len) : '';

    if (before === marker && after === marker) {
      return {
        changes: [
          { from: range.from - len, to: range.from, insert: '' },
          { from: range.to, to: range.to + len, insert: '' },
        ],
        range: EditorSelection.range(range.from - len, range.to - len),
      };
    }
    if (selected.startsWith(marker) && selected.endsWith(marker) && selected.length >= len * 2) {
      const inner = selected.slice(len, -len);
      return {
        changes: { from: range.from, to: range.to, insert: inner },
        range: EditorSelection.range(range.from, range.from + inner.length),
      };
    }
    const inserted = `${marker}${selected}${marker}`;
    return {
      changes: { from: range.from, to: range.to, insert: inserted },
      range: EditorSelection.range(range.from + len, range.from + len + selected.length),
    };
  });
  view.dispatch(
    view.state.update(transaction, { scrollIntoView: true, userEvent: 'input.format' }),
  );
  return true;
}

export function setHeadingLevel(view: EditorView, level: number): boolean {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const match = /^(#{1,6})\s+/.exec(line.text);
  const currentLevel = match ? match[1]!.length : 0;
  const nextPrefix = level === 0 || currentLevel === level ? '' : `${'#'.repeat(level)} `;
  const replaceTo = match ? line.from + match[0].length : line.from;
  const delta = nextPrefix.length - (replaceTo - line.from);
  view.dispatch({
    changes: { from: line.from, to: replaceTo, insert: nextPrefix },
    selection: { anchor: Math.max(line.from, state.selection.main.head + delta) },
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  return true;
}

export function insertMarkdownLink(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const selected = state.doc.sliceString(range.from, range.to);
  if (/^https?:\/\//i.test(selected.trim())) {
    const url = selected.trim();
    const insert = `[](${url})`;
    view.dispatch({
      changes: { from: range.from, to: range.to, insert },
      selection: { anchor: range.from + 1 },
      scrollIntoView: true,
      userEvent: 'input.format',
    });
    return true;
  }
  const label = selected || 'link';
  const insert = `[${label}](https://)`;
  const urlStart = range.from + label.length + 3;
  view.dispatch({
    changes: { from: range.from, to: range.to, insert },
    selection: { anchor: urlStart, head: urlStart + 8 },
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  return true;
}

export function toggleLinePrefix(view: EditorView, prefix: string, pattern: RegExp): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from).number;
  const last = state.doc.lineAt(to).number;
  const lines = [];
  for (let n = first; n <= last; n++) lines.push(state.doc.line(n));
  const allHave = lines.every((line) => pattern.test(line.text));
  const changes: ChangeSpec[] = lines.map((line) => {
    if (allHave) {
      const m = pattern.exec(line.text);
      return { from: line.from, to: line.from + (m?.[0].length ?? 0), insert: '' };
    }
    return { from: line.from, to: line.from, insert: prefix };
  });
  view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.format' });
  return true;
}

export function insertCodeBlock(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const selected = state.doc.sliceString(range.from, range.to);
  const insert = `\`\`\`\n${selected}\n\`\`\``;
  const cursor = range.from + 3;
  view.dispatch({
    changes: { from: range.from, to: range.to, insert },
    selection: { anchor: cursor },
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  return true;
}

export function continueMarkdownListOrQuote(view: EditorView): boolean {
  const { state } = view;
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  if (pos !== line.to) return false;

  // Task list item: "- [ ] text" or "- [x] text"
  const taskMatch = /^([ \t]*)([-*+])[ \t]+\[[ xX]\][ \t]+(.*)$/.exec(line.text);
  if (taskMatch) {
    const [, indent, marker, body] = taskMatch;
    if (!body?.trim()) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
      return true;
    }
    const next = `\n${indent}${marker} [ ] `;
    view.dispatch({
      changes: { from: pos, to: pos, insert: next },
      selection: { anchor: pos + next.length },
      scrollIntoView: true,
    });
    return true;
  }

  // Unordered list item: "- text", "* text", "+ text"
  const bulletMatch = /^([ \t]*)([-*+])[ \t]+(.*)$/.exec(line.text);
  if (bulletMatch) {
    const [, indent, marker, body] = bulletMatch;
    if (!body?.trim()) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
      return true;
    }
    const next = `\n${indent}${marker} `;
    view.dispatch({
      changes: { from: pos, to: pos, insert: next },
      selection: { anchor: pos + next.length },
      scrollIntoView: true,
    });
    return true;
  }

  // Ordered list item: "1. text"
  const orderedMatch = /^([ \t]*)(\d+)([.)])[ \t]+(.*)$/.exec(line.text);
  if (orderedMatch) {
    const [, indent, num, delim, body] = orderedMatch;
    if (!body?.trim()) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
      return true;
    }
    const next = `\n${indent}${Number(num) + 1}${delim} `;
    view.dispatch({
      changes: { from: pos, to: pos, insert: next },
      selection: { anchor: pos + next.length },
      scrollIntoView: true,
    });
    return true;
  }

  // Blockquote line: "> text"
  const quoteMatch = /^([ \t]*(?:>[ \t]?)+)(.*)$/.exec(line.text);
  if (quoteMatch) {
    const [, prefix, body] = quoteMatch;
    if (!body?.trim()) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
      return true;
    }
    const next = `\n${prefix}`;
    view.dispatch({
      changes: { from: pos, to: pos, insert: next },
      selection: { anchor: pos + next.length },
      scrollIntoView: true,
    });
    return true;
  }

  return false;
}

export function indentLines(view: EditorView, outdent = false): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from).number;
  const last = state.doc.lineAt(to).number;
  const changes: ChangeSpec[] = [];
  let changed = false;
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    if (outdent) {
      const m = /^(?: {1,2}|\t)/.exec(line.text);
      if (m) {
        changes.push({ from: line.from, to: line.from + m[0].length, insert: '' });
        changed = true;
      }
    } else {
      changes.push({ from: line.from, to: line.from, insert: '  ' });
      changed = true;
    }
  }
  if (!changed) return false;
  view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.indent' });
  return true;
}

export function applyFormat(view: EditorView, action: FormatAction): boolean {
  switch (action) {
    case 'bold':
      return toggleInlineWrap(view, '**');
    case 'italic':
      return toggleInlineWrap(view, '*');
    case 'strikethrough':
      return toggleInlineWrap(view, '~~');
    case 'code':
      return toggleInlineWrap(view, '`');
    case 'highlight':
      return toggleInlineWrap(view, '==');
    case 'link':
      return insertMarkdownLink(view);
    case 'quote':
      return toggleLinePrefix(view, '> ', /^[ \t]*>[ \t]?/);
    case 'codeblock':
      return insertCodeBlock(view);
    case 'h1':
      return setHeadingLevel(view, 1);
    case 'h2':
      return setHeadingLevel(view, 2);
    case 'h3':
      return setHeadingLevel(view, 3);
    case 'bullet':
      return toggleLinePrefix(view, '- ', /^[ \t]*[-*+][ \t]+/);
    case 'task':
      return toggleLinePrefix(view, '- [ ] ', /^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/);
  }
}

export function toggleTaskCheckboxAt(view: EditorView, markPos: number): boolean {
  const { state } = view;
  if (markPos < 0 || markPos >= state.doc.length) return false;
  const current = state.doc.sliceString(markPos, markPos + 1);
  if (current !== ' ' && current !== 'x' && current !== 'X') return false;
  view.dispatch({
    changes: { from: markPos, to: markPos + 1, insert: current === ' ' ? 'x' : ' ' },
    userEvent: 'input.task',
  });
  return true;
}

export const markdownEditKeymap: KeyBinding[] = [
  { key: 'Mod-b', run: (view) => toggleInlineWrap(view, '**') },
  { key: 'Mod-i', run: (view) => toggleInlineWrap(view, '*') },
  { key: 'Mod-Shift-x', run: (view) => toggleInlineWrap(view, '~~') },
  { key: 'Mod-`', run: (view) => toggleInlineWrap(view, '`') },
  { key: 'Mod-Shift-h', run: (view) => toggleInlineWrap(view, '==') },
  { key: 'Mod-k', run: insertMarkdownLink },
  { key: 'Mod-Shift-k', run: insertCodeBlock },
  { key: 'Mod-0', run: (view) => setHeadingLevel(view, 0) },
  { key: 'Mod-1', run: (view) => setHeadingLevel(view, 1) },
  { key: 'Mod-2', run: (view) => setHeadingLevel(view, 2) },
  { key: 'Mod-3', run: (view) => setHeadingLevel(view, 3) },
  { key: 'Mod-4', run: (view) => setHeadingLevel(view, 4) },
  { key: 'Mod-5', run: (view) => setHeadingLevel(view, 5) },
  { key: 'Mod-6', run: (view) => setHeadingLevel(view, 6) },
  { key: 'Enter', run: continueMarkdownListOrQuote },
  { key: 'Tab', run: (view) => indentLines(view, false) },
  { key: 'Shift-Tab', run: (view) => indentLines(view, true) },
];
