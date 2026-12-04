import { GFM, parser as commonmark } from '@lezer/markdown';
import { math } from './syntax/math';
import { highlight } from './syntax/highlight';

export const markdownExtensions = [GFM, math, highlight];
export const markdownParser = commonmark.configure(markdownExtensions);
export { renderToHtml, escapeHtml, safeUrl, getHeadings } from './render/html';
export type { Heading, RenderOptions, RenderResult } from './render/html';
