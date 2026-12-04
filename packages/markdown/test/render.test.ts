import { expect, it } from 'vitest';
import { getHeadings, markdownParser, renderToHtml, safeUrl } from '../src';

const render = (text: string) => renderToHtml(text, markdownParser.parse(text));
it('renders emphasis, code, entities and escapes without changing the source', () => {
  expect(render('**粗** *斜* `a<b` &amp; \\*').html).toBe(
    '<p><strong>粗</strong> <em>斜</em> <code>a&lt;b</code> &amp; *</p>\n',
  );
});
it('renders links and escapes their attributes', () => {
  expect(render('[文字](https://example.com)').html).toContain(
    '<a href="https://example.com">文字</a>',
  );
});
it('renders GFM cells and column alignment from the syntax tree', () => {
  const html = render('| 甲 | 乙 |\n| :--- | ---: |\n| **粗** | 值 |').html;
  expect(html).toContain('<th align="left">甲</th>');
  expect(html).toContain('<td align="right">值</td>');
  expect(html).toContain('<strong>粗</strong>');
});
it('renders formula source placeholders for lazy trusted KaTeX enhancement', () => {
  const result = render('公式 $a<b$');
  expect(result.needs.math).toBe(true);
  expect(result.html).toContain('data-math-source="a&lt;b"');
});
it('uses unique Chinese heading anchors and source positions', () => {
  const text = '# 中文标题\n\n## 中文标题';
  const tree = markdownParser.parse(text);
  expect(getHeadings(text, tree).map((heading) => heading.id)).toEqual(['中文标题', '中文标题-1']);
  expect(renderToHtml(text, tree, { positions: true }).html).toContain('data-pos="0-6"');
});
it.each([
  'javascript:alert(1)',
  'JaVaScRiPt:alert(1)',
  'java\nscript:alert(1)',
  'javascript&#58;alert(1)',
  'file:///C:/secret',
  'data:text/html,test',
  'vbscript:test',
])('rejects an unsafe URL %s', (url) => {
  expect(safeUrl(url)).toBe(false);
});
it('keeps untrusted HTML escaped in the pure Node renderer', () => {
  expect(render('<script>alert(1)</script>').html).not.toContain('<script>');
});
it('disables remote image loading without resolving its URL', () => {
  const text = '![外链](https://example.com/a.png)';
  expect(
    renderToHtml(text, markdownParser.parse(text), { allowRemoteImages: false }).html,
  ).not.toContain('<img');
});
it('does not consume HTML markup as a second document model', () => {
  const text = '# 文档\n\n原样';
  const tree = markdownParser.parse(text);
  renderToHtml(text, tree);
  expect(tree.length).toBe(text.length);
});
it('renders reference links, reference images and titles while keeping first definition', () => {
  const text = [
    '[文档][Ref One] 与 [缩写][] 与 ![图示][pic]',
    '',
    '[ref  one]: https://example.com/first "标题一"',
    '[ref one]: https://example.com/second',
    '[缩写]: https://example.com/short',
    '[pic]: assets/demo.png "图注"',
  ].join('\n');
  const html = render(text).html;
  expect(html).toContain('<a href="https://example.com/first" title="标题一">文档</a>');
  expect(html).toContain('<a href="https://example.com/short">缩写</a>');
  expect(html).toContain('<img src="assets/demo.png" alt="图示" title="图注" loading="lazy" />');
});
it('rejects unsafe URLs in reference link definitions', () => {
  const html = render('[点击][bad]\n\n[bad]: javascript:alert(1)').html;
  expect(html).not.toContain('<a ');
  expect(html).toContain('点击');
});
it('preserves ordered list start attribute when not starting at 1', () => {
  expect(render('3. 第三项\n4. 第四项').html).toContain('<ol start="3">');
  expect(render('1. 第一项\n2. 第二项').html).toContain('<ol><li>');
});
