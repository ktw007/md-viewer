import DOMPurify from 'dompurify';
import { safeUrl } from './render/html';

export function sanitizeRawHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      'br',
      'kbd',
      'sub',
      'sup',
      'mark',
      'details',
      'summary',
      'img',
      'span',
      'div',
      'center',
      'u',
      's',
      'small',
      'abbr',
      'figure',
      'figcaption',
      'video',
      'audio',
      'source',
      'table',
      'thead',
      'tbody',
      'tr',
      'th',
      'td',
    ],
    ALLOWED_ATTR: [
      'src',
      'href',
      'alt',
      'title',
      'width',
      'height',
      'align',
      'class',
      'id',
      'open',
      'controls',
    ],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'link', 'meta', 'base', 'style'],
    FORBID_ATTR: ['style'],
  });
}

DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
  if (
    (data.attrName === 'src' || data.attrName === 'href') &&
    !safeUrl(data.attrValue, data.attrName === 'src' ? 'image' : 'link')
  ) {
    data.keepAttr = false;
    return;
  }
  if (data.attrName === 'id') {
    const clean = data.attrValue.trim();
    if (!clean) data.keepAttr = false;
    else if (!clean.startsWith('user-content-')) data.attrValue = `user-content-${clean}`;
  } else if (data.attrName === 'class') {
    const safeClasses = data.attrValue
      .split(/\s+/)
      .filter((token) => /^(?:language-[\w-]+|align-(?:left|center|right))$/.test(token));
    if (safeClasses.length) data.attrValue = safeClasses.join(' ');
    else data.keepAttr = false;
  }
});
