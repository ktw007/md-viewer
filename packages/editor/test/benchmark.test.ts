import { expect, it } from 'vitest';
import { markdownParser } from '@md-viewer/markdown';
import { createBenchmarkDocument } from '../src/benchmark';

it('generates one MiB with 50 tables, 100 formulas and 30 images', () => {
  const text = createBenchmarkDocument(
    '这是一段真实阅读与写作场景下的中文段落，包含足够多的汉字，用来测量长篇文档中的编辑与滚动表现。',
  );
  expect(new TextEncoder().encode(text).length).toBe(1024 * 1024);
  const counts: Record<string, number> = {};
  markdownParser.parse(text).iterate({
    enter(node) {
      counts[node.name] = (counts[node.name] ?? 0) + 1;
    },
  });
  expect(counts.Table).toBe(50);
  expect((counts.InlineMath ?? 0) + (counts.BlockMath ?? 0)).toBe(100);
  expect(counts.Image).toBe(30);
});
