import type { MarkdownConfig } from '@lezer/markdown';
import { tags } from '@lezer/highlight';

const whitespace = (code: number) => code < 0 || /\s/.test(String.fromCharCode(code));

export const math: MarkdownConfig = {
  defineNodes: [
    { name: 'InlineMath', style: tags.special(tags.string) },
    { name: 'BlockMath', block: true },
    { name: 'MathMark', style: tags.processingInstruction },
    { name: 'MathText', style: tags.special(tags.string) },
  ],
  parseInline: [
    {
      name: 'InlineMath',
      after: 'InlineCode',
      parse(cx, next, from) {
        if (next !== 36 || cx.char(from + 1) === 36 || whitespace(cx.char(from + 1))) return -1;
        for (let at = from + 1; at < cx.end; at++) {
          if (cx.char(at) === 10) return -1;
          if (cx.char(at) === 92) {
            at++;
            continue;
          }
          if (
            cx.char(at) !== 36 ||
            whitespace(cx.char(at - 1)) ||
            /[0-9]/.test(cx.slice(at + 1, at + 2))
          )
            continue;
          return cx.addElement(
            cx.elt('InlineMath', from, at + 1, [
              cx.elt('MathMark', from, from + 1),
              cx.elt('MathText', from + 1, at),
              cx.elt('MathMark', at, at + 1),
            ]),
          );
        }
        return -1;
      },
    },
  ],
  parseBlock: [
    {
      name: 'BlockMath',
      before: 'HorizontalRule',
      parse(cx, line) {
        if (cx.parentType().name !== 'Document' || line.text.slice(line.pos).trim() !== '$$')
          return false;
        const from = cx.lineStart + line.pos;
        const contentFrom = cx.lineStart + line.text.length + 1;
        const marks = [cx.elt('MathMark', from, from + 2)];
        let end = from + 2;
        while (cx.nextLine()) {
          end = cx.lineStart + line.text.length;
          if (line.text.slice(line.pos).trim() === '$$') {
            marks.push(cx.elt('MathText', contentFrom, Math.max(contentFrom, cx.lineStart - 1)));
            marks.push(cx.elt('MathMark', cx.lineStart + line.pos, end));
            cx.nextLine();
            cx.addElement(cx.elt('BlockMath', from, end, marks));
            return true;
          }
        }
        marks.push(cx.elt('MathText', Math.min(contentFrom, end), end));
        cx.addElement(cx.elt('BlockMath', from, end, marks));
        return true;
      },
      endLeaf(_cx, line) {
        return line.text.slice(line.pos).trim() === '$$';
      },
    },
  ],
};
