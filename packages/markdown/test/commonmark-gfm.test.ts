import { describe, expect, it } from 'vitest';
import { markdownParser, renderToHtml } from '../src';

const render = (text: string) => renderToHtml(text, markdownParser.parse(text)).html;

describe('CommonMark & GFM spec regression suite', () => {
  it('renders ATX and Setext headings with normalized anchors', () => {
    expect(render('# One\n\n## Two ##\n\nSub\n---')).toBe(
      '<h1 id="one">One</h1>\n<h2 id="two">Two</h2>\n<h2 id="sub">Sub</h2>\n',
    );
  });

  it('renders thematic breaks and blockquotes', () => {
    expect(render('---\n\n> Quoted\n> line')).toBe(
      '<hr />\n<blockquote><p>Quoted\nline</p>\n</blockquote>\n',
    );
  });

  it('renders fenced code blocks with info strings and HTML escaping', () => {
    expect(render('```ts\nconst x = 1 < 2;\n```')).toBe(
      '<pre data-lang="ts"><code class="language-ts">const x = 1 &lt; 2;\n</code></pre>\n',
    );
    expect(render('    indented <tag>\n')).toBe('<pre><code>indented &lt;tag&gt;\n</code></pre>\n');
  });

  it('distinguishes tight and loose bullet lists and supports nested lists', () => {
    expect(render('- a\n- b')).toBe('<ul><li>a</li>\n<li>b</li>\n</ul>\n');
    expect(render('- a\n\n  b')).toBe('<ul><li><p>a</p>\n<p>b</p>\n</li>\n</ul>\n');
    expect(render('- parent\n  - child')).toContain('<ul><li>parent<ul><li>child</li>\n</ul>\n');
  });

  it('supports ordered lists with custom start numbers', () => {
    expect(render('5. five\n6. six')).toBe('<ol start="5"><li>five</li>\n<li>six</li>\n</ol>\n');
  });

  it('renders inline code stripping a single pair of surrounding spaces', () => {
    expect(render('`` `code` ``')).toBe('<p><code>`code`</code></p>\n');
  });

  it('renders strikethrough, highlight, autolinks and hard line breaks', () => {
    expect(render('~~del~~ ==mark== <https://example.com> <a@b.com>')).toBe(
      '<p><del>del</del> <mark>mark</mark> <a href="https://example.com">https://example.com</a> <a href="mailto:a@b.com">a@b.com</a></p>\n',
    );
    expect(render('line1  \nline2')).toBe('<p>line1<br />\nline2</p>\n');
  });

  it('renders inline links and images with escaped titles and angle-bracket URLs', () => {
    expect(render('[go](<https://example.com/a b> "hi \\"there\\"")')).toBe(
      '<p><a href="https://example.com/a%20b" title="hi &quot;there&quot;">go</a></p>\n',
    );
    expect(render("![alt](assets/pic.png 'caption')")).toBe(
      '<p><img src="assets/pic.png" alt="alt" title="caption" loading="lazy" /></p>\n',
    );
  });

  it('renders shortcut, collapsed, and full reference links', () => {
    const md =
      '[full][id] [col][] [short]\n\n[id]: https://a.test\n[col]: https://b.test\n[short]: https://c.test';
    const html = render(md);
    expect(html).toContain('<a href="https://a.test">full</a>');
    expect(html).toContain('<a href="https://b.test">col</a>');
    expect(html).toContain('<a href="https://c.test">short</a>');
  });

  it('renders GFM task lists and aligned tables', () => {
    const taskHtml = render('- [x] done\n- [ ] todo');
    expect(taskHtml).toContain('<input type="checkbox" disabled checked /> done');
    expect(taskHtml).toContain('<input type="checkbox" disabled /> todo');

    const tableHtml = render('| A | B | C |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |');
    expect(tableHtml).toContain('<th align="left">A</th>');
    expect(tableHtml).toContain('<th align="center">B</th>');
    expect(tableHtml).toContain('<th align="right">C</th>');
  });
});
