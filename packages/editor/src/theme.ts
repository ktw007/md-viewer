import { HighlightStyle } from '@codemirror/language';
import { tags } from '@md-viewer/markdown';

/**
 * Editorial highlight theme wired directly to @md-viewer/theme CSS tokens.
 * Replaces CodeMirror's defaultHighlightStyle (which adds underlines to headings
 * and uses jarring legacy blue/purple colors).
 */
export const editorialHighlightStyle = HighlightStyle.define([
  { tag: tags.heading, color: 'var(--text-primary)', fontWeight: '600', textDecoration: 'none' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through', color: 'var(--text-secondary)' },
  { tag: tags.link, color: 'var(--accent)', textDecoration: 'none' },
  { tag: tags.url, color: 'var(--text-tertiary)' },
  { tag: tags.quote, color: 'var(--text-secondary)' },
  {
    tag: [tags.processingInstruction, tags.meta, tags.contentSeparator],
    color: 'var(--text-tertiary)',
  },
  { tag: tags.monospace, fontFamily: 'var(--font-code)' },
  { tag: tags.keyword, color: 'var(--syntax-keyword)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--syntax-string)' },
  { tag: tags.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--syntax-number)' },
  { tag: [tags.function(tags.variableName), tags.labelName], color: 'var(--syntax-function)' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--syntax-type)' },
  { tag: tags.operator, color: 'var(--syntax-operator)' },
  { tag: tags.punctuation, color: 'var(--syntax-punctuation)' },
]);
