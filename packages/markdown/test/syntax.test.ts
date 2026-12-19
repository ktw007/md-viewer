import { describe, expect, it } from 'vitest';
import {
  getDocumentStats,
  highlightCodeToHtml,
  markdownParser,
  parseFrontmatter,
  tokenizeCode,
} from '../src';

function nodes(text: string, name: string) {
  const result: { from: number; to: number; text: string }[] = [];
  markdownParser.parse(text).iterate({
    enter(node) {
      if (node.name === name)
        result.push({ from: node.from, to: node.to, text: text.slice(node.from, node.to) });
    },
  });
  return result;
}

describe('math is parsed as source ranges, never a text rewrite', () => {
  it('parses an inline formula with exact UTF-16 offsets', () => {
    expect(nodes('中文 $x^2$ 后文', 'InlineMath')).toEqual([{ from: 3, to: 8, text: '$x^2$' }]);
  });
  it.each(['$5 and $10', '$ x$', '$x $', '$x$2', '`$x$`', '\\$x$', '```\n$x$\n```'])(
    'does not parse currency, whitespace, escapes or code: %s',
    (text) => {
      expect(nodes(text, 'InlineMath')).toEqual([]);
    },
  );
  it('allows escaped dollars inside math', () => {
    expect(nodes('$x\\$y$', 'InlineMath')).toHaveLength(1);
  });
  it('parses a display block without consuming the following paragraph', () => {
    const text = '$$\nx^2 + y^2\n$$\n\n结束';
    expect(nodes(text, 'BlockMath')).toEqual([{ from: 0, to: 15, text: '$$\nx^2 + y^2\n$$' }]);
    expect(nodes(text, 'Paragraph').at(-1)?.text).toBe('结束');
  });
});

it('highlight retains nested emphasis and exact delimiter nodes', () => {
  const text = '==重要 **文字**==';
  expect(nodes(text, 'Highlight')).toHaveLength(1);
  expect(nodes(text, 'StrongEmphasis')).toHaveLength(1);
  expect(nodes(text, 'HighlightMark').map((node) => node.text)).toEqual(['==', '==']);
});
it('uses GFM table and task syntax in the shared parser', () => {
  expect(nodes('| 列 | 值 |\n| --- | --- |\n| 一 | 二 |', 'Table')).toHaveLength(1);
  expect(nodes('- [ ] 任务', 'TaskMarker')[0]?.text).toBe('[ ]');
});

describe('code syntax highlighting, frontmatter and document stats', () => {
  it('tokenizes TypeScript and Python and escapes HTML safely', () => {
    const tsHtml = highlightCodeToHtml('const x = "<tag>"; // hi', 'ts');
    expect(tsHtml).toContain('<span class="tok-keyword">const</span>');
    expect(tsHtml).toContain('<span class="tok-string">&quot;&lt;tag&gt;&quot;</span>');
    expect(tsHtml).toContain('<span class="tok-comment">// hi</span>');

    const pyTokens = tokenizeCode('def greet(name: str):\n    return 42', 'python');
    expect(pyTokens.some((token) => token.type === 'keyword')).toBe(true);
    expect(pyTokens.some((token) => token.type === 'function')).toBe(true);
    expect(pyTokens.some((token) => token.type === 'number')).toBe(true);
  });

  it('parses YAML frontmatter without affecting regular thematic breaks', () => {
    const doc = '---\ntitle: 测试文档\ntags:\n  - rust\n  - tauri\n---\n\n# 正文';
    const fm = parseFrontmatter(doc);
    expect(fm).not.toBeNull();
    expect(fm?.entries).toEqual([
      { key: 'title', value: '测试文档' },
      { key: 'tags', value: 'rust, tauri' },
    ]);
    expect(doc.slice(fm!.bodyFrom)).toBe('\n# 正文');
    expect(parseFrontmatter('---\n\n# 正文')).toBeNull();
  });

  it('counts CJK characters, Latin words and estimated reading minutes', () => {
    const stats = getDocumentStats('# 标题\n\n这是中文与 English words 混排。');
    expect(stats.cjk).toBe(9);
    expect(stats.latinWords).toBe(2);
    expect(stats.words).toBe(11);
    expect(stats.minutes).toBe(1);
  });
});
