import type { DelimiterType, MarkdownConfig } from '@lezer/markdown';
import { tags } from '@lezer/highlight';

const delimiter: DelimiterType = { resolve: 'Highlight', mark: 'HighlightMark' };
export const highlight: MarkdownConfig = {
  defineNodes: [
    { name: 'Highlight', style: tags.special(tags.emphasis) },
    { name: 'HighlightMark', style: tags.processingInstruction },
  ],
  parseInline: [
    {
      name: 'Highlight',
      after: 'Emphasis',
      parse(cx, next, pos) {
        if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1;
        return cx.addDelimiter(
          delimiter,
          pos,
          pos + 2,
          /\S/.test(cx.slice(pos + 2, pos + 3)),
          /\S/.test(cx.slice(pos - 1, pos)),
        );
      },
    },
  ],
};
