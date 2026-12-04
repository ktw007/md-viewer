import { diff3Merge, diffIndices } from 'node-diff3';

export type MergeDecision =
  { kind: 'synced' | 'external' | 'merged'; text: string } | { kind: 'conflict' };
export function mergeDocument(base: string, mine: string, disk: string): MergeDecision {
  if (mine === disk) return { kind: 'synced', text: mine };
  if (mine === base) return { kind: 'external', text: disk };
  if (disk === base) return { kind: 'merged', text: mine };
  const regions = diff3Merge(mine.split('\n'), base.split('\n'), disk.split('\n'));
  if (regions.some((region) => region.conflict)) return { kind: 'conflict' };
  return { kind: 'merged', text: regions.flatMap((region) => region.ok ?? []).join('\n') };
}

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}
export function minimalChanges(before: string, after: string): TextChange[] {
  if (before === after) return [];
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix])
    prefix++;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  )
    suffix++;
  // Never split a surrogate pair at the edge of a change.
  if (prefix && /[\uDC00-\uDFFF]/.test(before[prefix] ?? '')) prefix--;
  if (suffix && /[\uDC00-\uDFFF]/.test(before[before.length - suffix] ?? '')) suffix--;
  const oldMiddle = before.slice(prefix, before.length - suffix);
  const newMiddle = after.slice(prefix, after.length - suffix);
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const oldLines = lines(oldMiddle);
  const newLines = lines(newMiddle);
  const offsets = [0];
  for (const line of oldLines) offsets.push(offsets.at(-1)! + line.length);
  const result: TextChange[] = [];
  const MAX_CHAR_DIFF_LENGTH = 4096;
  for (const chunk of diffIndices(oldLines, newLines)) {
    const start = offsets[chunk.buffer1[0]] ?? oldMiddle.length;
    const oldText = chunk.buffer1Content.join('');
    const newText = chunk.buffer2Content.join('');
    if (oldText.length > MAX_CHAR_DIFF_LENGTH || newText.length > MAX_CHAR_DIFF_LENGTH) {
      result.push({
        from: prefix + start,
        to: prefix + start + oldText.length,
        insert: newText,
      });
      continue;
    }
    // Refine only changed lines using Unicode code points so surrogate pairs are never split.
    const oldChars = Array.from(oldText);
    const newChars = Array.from(newText);
    const charOffsets = [0];
    for (const ch of oldChars) charOffsets.push(charOffsets.at(-1)! + ch.length);
    for (const part of diffIndices(oldChars, newChars)) {
      const from = charOffsets[part.buffer1[0]] ?? oldText.length;
      const to = charOffsets[part.buffer1[0] + part.buffer1[1]] ?? oldText.length;
      result.push({
        from: prefix + start + from,
        to: prefix + start + to,
        insert: part.buffer2Content.join(''),
      });
    }
  }
  return result;
}
