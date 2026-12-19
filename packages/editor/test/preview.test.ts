import { EditorState, EditorSelection } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { markdownExtensions } from '@md-viewer/markdown';
import { expect, it } from 'vitest';
import { buildInline } from '../src/preview/inline';
import { buildBlocks, assetResolver, blockPreview } from '../src/preview/blocks';
import { focusEffect, previewContext } from '../src/preview/context';
import { isRevealed } from '../src/preview/reveal';
import { extractBlockquoteText, extractCodeBlockText } from '../src/preview/copy';
import { syntaxTree } from '@codemirror/language';

const stateFor = (doc: string) =>
  EditorState.create({
    doc,
    extensions: [markdown({ extensions: markdownExtensions }), assetResolver.of((url) => url)],
  });
const context = (position: number) => ({
  focused: true,
  selections: [{ from: position, to: position }],
});
it.each([0, 1, 4, 5, 6])(
  'reveals strong markers when the cursor intersects inclusive endpoints at %d',
  (position) => {
    const state = stateFor('**加粗** 后文');
    expect(
      buildInline(state, [{ from: 0, to: state.doc.length }], context(position)).filter(
        (item) => item.kind === 'hide',
      ),
    ).toHaveLength(0);
  },
);
it('hides markers outside the element and keeps the Markdown text unchanged', () => {
  const state = stateFor('**加粗** 后文');
  expect(
    buildInline(state, [{ from: 0, to: state.doc.length }], context(8)).filter(
      (item) => item.kind === 'hide',
    ),
  ).toHaveLength(2);
  expect(state.doc.toString()).toBe('**加粗** 后文');
});
it('renders everything after blur regardless of selection', () => {
  expect(isRevealed({ from: 0, to: 4 }, { focused: false, selections: [{ from: 1, to: 2 }] })).toBe(
    false,
  );
});
it('reveals an element intersected by any selection', () => {
  expect(
    isRevealed(
      { from: 10, to: 15 },
      {
        focused: true,
        selections: EditorSelection.create([
          EditorSelection.cursor(0),
          EditorSelection.range(12, 18),
        ]).ranges,
      },
    ),
  ).toBe(true);
});
it('keeps a formula adjacent to the caret as source', () => {
  const state = stateFor('$x$ 后文');
  expect(
    buildInline(state, [{ from: 0, to: state.doc.length }], context(3)).some(
      (item) => item.kind === 'formula',
    ),
  ).toBe(false);
  expect(
    buildInline(state, [{ from: 0, to: state.doc.length }], context(4)).some(
      (item) => item.kind === 'formula',
    ),
  ).toBe(true);
});
it('reveals an entire table when a multiline selection touches its lines', () => {
  const state = stateFor('前文\n\n| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |\n\n后文');
  expect(
    buildBlocks(state, [{ from: 0, to: state.doc.length }], {
      focused: true,
      selections: [{ from: 0, to: 15 }],
    })[0]?.reveal,
  ).toBe(true);
});
it('does not regenerate decorations inside a composition line', () => {
  const state = stateFor('**输入中**\n\n*x*');
  const items = buildInline(state, [{ from: 0, to: state.doc.length }], {
    ...context(3),
    frozen: { from: 0, to: 7 },
  });
  expect(items.every((item) => item.from > 7)).toBe(true);
});
it('does not replace unsafe image source with a loadable widget', () => {
  const state = stateFor('![alt](javascript:alert)\n\n后文');
  expect(
    buildBlocks(state, [{ from: 0, to: state.doc.length }], context(state.doc.length))[0]?.url,
  ).toBe('');
});

const decoratedState = (doc: string) =>
  EditorState.create({
    doc,
    extensions: [markdown({ extensions: markdownExtensions }), previewContext, blockPreview],
  });
const blockRanges = (state: EditorState) => {
  const ranges: [number, number][] = [];
  state.field(blockPreview).between(0, state.doc.length, (from, to) => {
    ranges.push([from, to]);
  });
  return ranges;
};
it('a local paragraph edit preserves remote table and formula previews at their mapped positions', () => {
  const state = decoratedState(
    '前文\n\n| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |\n\n后文\n\n$$\nx^2\n$$',
  );
  const before = blockRanges(state);
  const after = state.update({ changes: { from: 0, insert: '新增' } }).state;
  expect(before).toHaveLength(2);
  expect(blockRanges(after)).toEqual(before.map(([from, to]) => [from + 2, to + 2]));
});
it('a table stops being a widget when its separator becomes ordinary text', () => {
  const text = '前文\n\n| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |\n\n后文';
  const state = decoratedState(text);
  const start = text.indexOf('| ---');
  const after = state.update({
    changes: { from: start, to: text.indexOf('\n', start), insert: '普通段落' },
  }).state;
  expect(blockRanges(state)).toHaveLength(1);
  expect(blockRanges(after)).toEqual([]);
});
it('focus and blur toggle only the selected block without disturbing remote blocks', () => {
  const text = '前文\n\n| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |\n\n后文\n\n$$\nx^2\n$$';
  const tablePos = text.indexOf('| 甲');
  const state = decoratedState(text).update({
    selection: { anchor: tablePos },
    effects: focusEffect.of(true),
  }).state;
  expect(blockRanges(state)).toHaveLength(1); // table revealed, remote formula still replaced
  const blurred = state.update({ effects: focusEffect.of(false) }).state;
  expect(blockRanges(blurred)).toHaveLength(2); // both table and formula replaced
});
it('styles fenced code blocks as cards with language badge and reveals fences when focused', () => {
  const doc = '前文\n\n```cpp\nint x = 1;\n```\n\n后文';
  const state = stateFor(doc);
  const outside = buildInline(state, [{ from: 0, to: state.doc.length }], context(0));
  expect(
    outside.filter((item) => item.kind === 'line' && item.className?.includes('cm-codeblock-line')),
  ).toHaveLength(3);
  expect(outside.some((item) => item.kind === 'code-lang' && item.source === 'cpp')).toBe(true);
  expect(outside.some((item) => item.kind === 'hide')).toBe(true);
  const inside = buildInline(
    state,
    [{ from: 0, to: state.doc.length }],
    context(doc.indexOf('int x')),
  );
  expect(inside.some((item) => item.kind === 'code-lang')).toBe(false);
  expect(inside.some((item) => item.kind === 'copy' && item.copyKind === 'code')).toBe(true);
});

it('attaches copy decorations to top-level blockquotes and indented code blocks without duplicating nested quotes', () => {
  const doc = '> 外层引用\n> > 内层引用\n\n    indented line 1\n    indented line 2';
  const state = stateFor(doc);
  const items = buildInline(state, [{ from: 0, to: state.doc.length }], context(0));
  expect(
    items.filter((item) => item.kind === 'copy' && item.copyKind === 'blockquote'),
  ).toHaveLength(1);
  expect(items.filter((item) => item.kind === 'copy' && item.copyKind === 'code')).toHaveLength(1);
});

it('extracts clean text from fenced code blocks, indented code blocks, and blockquotes', () => {
  const fencedDoc = '```ts\nconst x = 1;\nconst y = 2;\n```';
  const fencedState = stateFor(fencedDoc);
  const fencedNode = syntaxTree(fencedState).topNode.firstChild!;
  expect(extractCodeBlockText(fencedState, fencedNode)).toBe('const x = 1;\nconst y = 2;');

  const indentedDoc = '    alpha\n    beta\n';
  const indentedState = stateFor(indentedDoc);
  const indentedNode = syntaxTree(indentedState).topNode.firstChild!;
  expect(extractCodeBlockText(indentedState, indentedNode)).toBe('alpha\nbeta');

  const quoteDoc = '> 第一行\n> 第二行';
  const quoteState = stateFor(quoteDoc);
  const quoteNode = syntaxTree(quoteState).topNode.firstChild!;
  expect(extractBlockquoteText(quoteState, quoteNode)).toBe('第一行\n第二行');
});

it('decorates GitHub callout blockquotes with semantic classes and badge when unrevealed', () => {
  const doc = '前文\n\n> [!WARNING]\n> 小心操作';
  const state = stateFor(doc);
  const items = buildInline(state, [{ from: 0, to: state.doc.length }], context(0));
  expect(
    items.some((item) => item.kind === 'line' && item.className?.includes('cm-callout-warning')),
  ).toBe(true);
  expect(items.some((item) => item.kind === 'callout-badge' && item.source === 'warning')).toBe(
    true,
  );
});
