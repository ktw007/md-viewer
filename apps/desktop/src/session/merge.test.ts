import { expect, it } from 'vitest';
import { mergeDocument, minimalChanges } from './merge';

it('updates a clean document without a merge', () => {
  expect(mergeDocument('base', 'base', 'disk')).toEqual({ kind: 'external', text: 'disk' });
});
it('recognizes identical local and external changes', () => {
  expect(mergeDocument('base', 'same', 'same')).toEqual({ kind: 'synced', text: 'same' });
});
it('merges changes to separate lines', () => {
  expect(mergeDocument('a\nb\nc\n', 'mine\nb\nc\n', 'a\nb\ndisk\n')).toEqual({
    kind: 'merged',
    text: 'mine\nb\ndisk\n',
  });
});
it('does not replace local content when both sides edit the same line', () => {
  expect(mergeDocument('base', 'mine', 'disk')).toEqual({ kind: 'conflict' });
});
it('preserves unchanged regions between separate edits', () => {
  const before = 'a\nunchanged\nz';
  const after = 'b\nunchanged\ny';
  expect(minimalChanges(before, after)).toEqual([
    { from: 0, to: 1, insert: 'b' },
    { from: 12, to: 13, insert: 'y' },
  ]);
});
it('preserves trailing newlines and UTF-16 positions', () => {
  const before = '😀第一行\n第二行\n';
  const after = '😀第一行\n第二列\n';
  const changes = minimalChanges(before, after);
  let result = before;
  for (const change of changes.slice().reverse())
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  expect(result).toBe(after);
});
it('never splits surrogate pairs when refining same-line emoji edits', () => {
  const before = '前缀 😀 中间 🚀 后缀\n';
  const after = '前缀 😁 中间 🛰️ 后缀\n';
  const changes = minimalChanges(before, after);
  let result = before;
  for (const change of changes.slice().reverse()) {
    expect(/[\uDC00-\uDFFF]/.test(before[change.from] ?? '')).toBe(false);
    expect(/[\uDC00-\uDFFF]/.test(before[change.to] ?? '')).toBe(false);
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  }
  expect(result).toBe(after);
});
it('falls back to line-level change for very long modified lines', () => {
  const before = `a${'x'.repeat(5000)}b\nkeep`;
  const after = `a${'y'.repeat(5000)}b\nkeep`;
  const changes = minimalChanges(before, after);
  expect(changes).toHaveLength(1);
  let result = before;
  for (const change of changes.slice().reverse())
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  expect(result).toBe(after);
});
