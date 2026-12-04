import type { SyntaxNode, Tree } from '@lezer/common';
import { decodeHTMLStrict } from 'entities';

export interface Heading {
  from: number;
  to: number;
  level: number;
  text: string;
  id: string;
}
export interface RenderOptions {
  resolveUrl?: (url: string, kind: 'image' | 'link') => string;
  positions?: boolean;
  allowRemoteImages?: boolean;
  sanitizeRawHtml?: (html: string) => string;
}
export interface RenderResult {
  html: string;
  headings: Heading[];
  title: string | null;
  needs: { math: boolean; mermaid: boolean };
}

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  );
}

export function safeUrl(value: string, kind: 'image' | 'link' = 'link'): boolean {
  const url = decodeHTMLStrict(value).trim();
  if (/[\u0000-\u0020\u007f\\]/.test(url)) return false;
  const protocol = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  if (!protocol) return true;
  return kind === 'link'
    ? ['http', 'https', 'mailto'].includes(protocol)
    : ['http', 'https'].includes(protocol);
}

export function getHeadings(text: string, tree: Tree): Heading[] {
  const counts = new Map<string, number>();
  const headings: Heading[] = [];
  tree.iterate({
    enter(node) {
      const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
      if (!match) return;
      const headingNode = node.node;
      const markRanges = headingNode.getChildren('HeaderMark');
      let label = text.slice(node.from, node.to);
      for (const mark of markRanges.slice().reverse()) {
        label = label.slice(0, mark.from - node.from) + label.slice(mark.to - node.from);
      }
      label = decodeHTMLStrict(label.trim().replace(/[*_`]/g, ''));
      const slug =
        label
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s-]/gu, '')
          .trim()
          .replace(/\s+/g, '-') || 'section';
      const count = counts.get(slug) ?? 0;
      counts.set(slug, count + 1);
      headings.push({
        from: node.from,
        to: node.to,
        level: Number(match[1]),
        text: label,
        id: count ? `${slug}-${count}` : slug,
      });
    },
  });
  return headings;
}

const skipped = new Set([
  'HeaderMark',
  'EmphasisMark',
  'CodeMark',
  'LinkMark',
  'LinkLabel',
  'LinkTitle',
  'URL',
  'QuoteMark',
  'ListMark',
  'TaskMarker',
  'StrikethroughMark',
  'HighlightMark',
  'MathMark',
  'TableDelimiter',
  'CodeInfo',
]);
const blockNames = new Set([
  'Paragraph',
  'Blockquote',
  'BulletList',
  'OrderedList',
  'ListItem',
  'FencedCode',
  'CodeBlock',
  'HorizontalRule',
  'Table',
  'BlockMath',
  'HTMLBlock',
  'CommentBlock',
  'ProcessingInstructionBlock',
]);

export function renderToHtml(text: string, tree: Tree, options: RenderOptions = {}): RenderResult {
  if (tree.length !== text.length)
    throw new Error('The syntax tree must describe the current document.');
  const headings = getHeadings(text, tree);
  const byPosition = new Map(headings.map((heading) => [heading.from, heading]));
  const needs = { math: false, mermaid: false };
  const source = (node: SyntaxNode) => text.slice(node.from, node.to);
  const position = (node: SyntaxNode) =>
    options.positions ? ` data-pos="${node.from}-${node.to}"` : '';
  const unescapeMarkdown = (raw: string) =>
    decodeHTMLStrict(raw).replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1');
  const normalizeLabel = (raw: string) =>
    raw
      .replace(/^\[|\]$/g, '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  const extractTitle = (node: SyntaxNode): string | null => {
    const titleNode = node.getChild('LinkTitle');
    if (!titleNode) return null;
    const raw = source(titleNode);
    if (raw.length < 2) return null;
    return unescapeMarkdown(raw.slice(1, -1));
  };
  const references = new Map<string, { rawUrl: string; title: string | null }>();
  tree.iterate({
    enter(ref) {
      if (ref.name !== 'LinkReference') return;
      const labelNode = ref.node.getChild('LinkLabel');
      const urlNode = ref.node.getChild('URL');
      if (!labelNode || !urlNode) return false;
      const key = normalizeLabel(source(labelNode));
      if (key && !references.has(key)) {
        references.set(key, {
          rawUrl: source(urlNode),
          title: extractTitle(ref.node),
        });
      }
      return false;
    },
  });
  const resolveTargetUrl = (rawUrl: string, kind: 'image' | 'link'): string | null => {
    const trimmed = rawUrl.trim();
    const angle = trimmed.startsWith('<') && trimmed.endsWith('>');
    let value = unescapeMarkdown(angle ? trimmed.slice(1, -1) : trimmed);
    if (angle) value = value.replace(/ /g, '%20');
    if (!safeUrl(value, kind)) return null;
    if (kind === 'image' && options.allowRemoteImages === false && /^(?:https?:)?\/\//i.test(value))
      return null;
    return options.resolveUrl?.(value, kind) ?? value;
  };
  const resolveLinkTarget = (
    node: SyntaxNode,
    kind: 'image' | 'link',
    fallbackLabel: string,
  ): { url: string | null; title: string | null } => {
    const inlineUrl = node.getChild('URL');
    if (inlineUrl) {
      return {
        url: resolveTargetUrl(source(inlineUrl), kind),
        title: extractTitle(node),
      };
    }
    const refLabel = node.getChild('LinkLabel');
    const explicitKey = refLabel ? normalizeLabel(source(refLabel)) : '';
    const key = explicitKey || normalizeLabel(fallbackLabel);
    const definition = key ? references.get(key) : undefined;
    if (!definition) return { url: null, title: null };
    return {
      url: resolveTargetUrl(definition.rawUrl, kind),
      title: definition.title,
    };
  };
  function inline(node: SyntaxNode, start = node.from, end = node.to): string {
    let output = '';
    let at = start;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.to <= start || child.from >= end) continue;
      if (child.from > at) output += escapeHtml(text.slice(at, Math.min(child.from, end)));
      if (!skipped.has(child.name)) output += render(child);
      let next = child.to;
      if (child.name === 'QuoteMark' && text[next] === ' ') next++;
      at = Math.max(at, next);
    }
    if (at < end) output += escapeHtml(text.slice(at, end));
    return output;
  }
  function blocks(node: SyntaxNode, tight = false): string {
    let output = '';
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (skipped.has(child.name) || child.name === 'LinkReference') continue;
      output += tight && child.name === 'Paragraph' ? inline(child) : render(child);
    }
    return output;
  }
  function render(node: SyntaxNode): string {
    const heading = byPosition.get(node.from);
    if (/^(ATX|Setext)Heading/.test(node.name) && heading)
      return `<h${heading.level} id="${escapeHtml(heading.id)}"${position(node)}>${inline(node).trim()}</h${heading.level}>\n`;
    switch (node.name) {
      case 'Document':
        return blocks(node);
      case 'Paragraph':
        return `<p${position(node)}>${inline(node)}</p>\n`;
      case 'StrongEmphasis':
        return `<strong>${inline(node)}</strong>`;
      case 'Emphasis':
        return `<em>${inline(node)}</em>`;
      case 'Strikethrough':
        return `<del>${inline(node)}</del>`;
      case 'Highlight':
        return `<mark>${inline(node)}</mark>`;
      case 'InlineCode': {
        const marks = node.getChildren('CodeMark');
        let code = text
          .slice(marks[0]?.to ?? node.from, marks[1]?.from ?? node.to)
          .replace(/\n/g, ' ');
        if (code.startsWith(' ') && code.endsWith(' ') && /\S/.test(code)) code = code.slice(1, -1);
        return `<code>${escapeHtml(code)}</code>`;
      }
      case 'Escape':
        return escapeHtml(source(node).slice(1));
      case 'Entity':
        return escapeHtml(decodeHTMLStrict(source(node)));
      case 'HardBreak':
        return '<br />\n';
      case 'Link':
      case 'Image': {
        const close = node.getChildren('LinkMark').find((mark) => source(mark) === ']');
        const start = node.from + (node.name === 'Image' ? 2 : 1);
        const end = close?.from ?? node.to;
        const label = inline(node, start, end);
        const rawLabel = text.slice(start, end);
        const { url: target, title } = resolveLinkTarget(
          node,
          node.name === 'Image' ? 'image' : 'link',
          rawLabel,
        );
        if (!target)
          return node.name === 'Image' ? `<span class="image-placeholder">${label}</span>` : label;
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
        if (node.name === 'Image')
          return `<img src="${escapeHtml(target)}" alt="${escapeHtml(rawLabel)}"${titleAttr} loading="lazy" />`;
        return `<a href="${escapeHtml(target)}"${titleAttr}>${label}</a>`;
      }
      case 'Autolink': {
        const label = source(node).replace(/^<|>$/g, '');
        const target = label.includes('@') && !label.includes('://') ? `mailto:${label}` : label;
        return safeUrl(target)
          ? `<a href="${escapeHtml(target)}">${escapeHtml(label)}</a>`
          : escapeHtml(label);
      }
      case 'BulletList':
      case 'OrderedList': {
        const tag = node.name === 'BulletList' ? 'ul' : 'ol';
        let startAttr = '';
        if (node.name === 'OrderedList') {
          const mark = node.getChild('ListItem')?.getChild('ListMark');
          const match = mark ? /^(\d+)[.)]$/.exec(source(mark).trim()) : null;
          const start = match ? Number(match[1]) : 1;
          if (start !== 1) startAttr = ` start="${start}"`;
        }
        return `<${tag}${startAttr}${position(node)}>${blocks(node)}</${tag}>\n`;
      }
      case 'ListItem': {
        const loose = /\n[ \t]*\n/.test(source(node));
        return `<li${position(node)}>${blocks(node, !loose)}</li>\n`;
      }
      case 'Task': {
        const mark = node.getChild('TaskMarker');
        const checked = mark && /[xX]/.test(source(mark));
        return `<input type="checkbox" disabled${checked ? ' checked' : ''}${options.positions && mark ? ` data-mark-pos="${mark.from + 1}"` : ''} /> ${inline(node).trimStart()}`;
      }
      case 'Blockquote':
        return `<blockquote${position(node)}>${blocks(node)}</blockquote>\n`;
      case 'HorizontalRule':
        return `<hr${position(node)} />\n`;
      case 'FencedCode':
      case 'CodeBlock': {
        const language = node.getChild('CodeInfo');
        const info = language ? (source(language).trim().split(/\s/)[0] ?? '') : '';
        if (info === 'mermaid') needs.mermaid = true;
        const code = node.getChildren('CodeText').map(source).join('');
        const langAttr = info ? ` data-lang="${escapeHtml(info)}"` : '';
        return `<pre${langAttr}${position(node)}><code${info ? ` class="language-${escapeHtml(info)}"` : ''}>${escapeHtml(code)}${code.endsWith('\n') ? '' : '\n'}</code></pre>\n`;
      }
      case 'Table': {
        const header = node.getChild('TableHeader');
        const delimiter = node.getChild('TableDelimiter');
        const alignments = delimiter
          ? source(delimiter)
              .trim()
              .replace(/^\||\|$/g, '')
              .split('|')
              .map((cell) => {
                const part = cell.trim();
                return part.startsWith(':') && part.endsWith(':')
                  ? 'center'
                  : part.endsWith(':')
                    ? 'right'
                    : part.startsWith(':')
                      ? 'left'
                      : '';
              })
          : [];
        const row = (row: SyntaxNode, tag: 'th' | 'td') =>
          `<tr>${row
            .getChildren('TableCell')
            .map(
              (cell, index) =>
                `<${tag}${alignments[index] ? ` align="${alignments[index]}"` : ''}${options.positions ? ` data-cell-pos="${cell.from}"` : ''}>${inline(cell).trim()}</${tag}>`,
            )
            .join('')}</tr>`;
        return `<div class="table-scroll"${position(node)}><table>${header ? `<thead>${row(header, 'th')}</thead>` : ''}<tbody>${node
          .getChildren('TableRow')
          .map((child) => row(child, 'td'))
          .join('')}</tbody></table></div>\n`;
      }
      case 'InlineMath':
      case 'BlockMath': {
        needs.math = true;
        const body = node.getChild('MathText');
        const content = body ? source(body) : source(node);
        const tag = node.name === 'BlockMath' ? 'div' : 'span';
        return `<${tag} class="math-source" data-math-display="${node.name === 'BlockMath'}" data-math-source="${escapeHtml(content)}"${position(node)}>${escapeHtml(content)}</${tag}>`;
      }
      case 'HTMLTag':
      case 'HTMLBlock':
      case 'CommentBlock':
      case 'ProcessingInstructionBlock':
        return options.sanitizeRawHtml
          ? options.sanitizeRawHtml(source(node))
          : escapeHtml(source(node));
      default:
        return blockNames.has(node.name) ? blocks(node) : inline(node);
    }
  }
  return {
    html: render(tree.topNode),
    headings,
    title: headings.find((heading) => heading.level === 1)?.text ?? null,
    needs,
  };
}
