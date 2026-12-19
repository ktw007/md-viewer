import {
  Bold,
  Italic,
  Strikethrough,
  Code,
  Highlighter,
  Link,
  Quote,
  Heading2,
} from 'lucide-react';
import type { FormatAction, SelectionInfo } from '@md-viewer/editor';
import { t } from '../i18n/zh-CN';

export function FormatToolbar({
  selection,
  onFormat,
}: {
  selection: SelectionInfo;
  onFormat: (action: FormatAction) => void;
}) {
  if (selection.empty || !selection.rect) return null;
  const clampedLeft = Math.max(150, Math.min(window.innerWidth - 150, selection.rect.left));
  const top = Math.max(54, selection.rect.top);
  const items: Array<{ action: FormatAction; icon: typeof Bold; label: string } | 'sep'> = [
    { action: 'bold', icon: Bold, label: `${t('bold')} (Ctrl+B)` },
    { action: 'italic', icon: Italic, label: `${t('italic')} (Ctrl+I)` },
    { action: 'strikethrough', icon: Strikethrough, label: `${t('strikethrough')} (Ctrl+Shift+X)` },
    { action: 'code', icon: Code, label: `${t('inlineCode')} (Ctrl+\`)` },
    { action: 'highlight', icon: Highlighter, label: `${t('highlight')} (Ctrl+Shift+H)` },
    'sep',
    { action: 'link', icon: Link, label: `${t('link')} (Ctrl+K)` },
    { action: 'quote', icon: Quote, label: t('quote') },
    { action: 'h2', icon: Heading2, label: `${t('heading')} (Ctrl+2)` },
  ];
  return (
    <div
      className="floating-format-bar"
      role="toolbar"
      aria-label={t('editorSection')}
      style={{ left: `${clampedLeft}px`, top: `${top}px` }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.map((item, idx) =>
        item === 'sep' ? (
          <span key={`sep-${idx}`} className="floating-format-sep" />
        ) : (
          <button
            key={item.action}
            type="button"
            title={item.label}
            aria-label={item.label}
            onClick={() => onFormat(item.action)}
          >
            <item.icon size={14} strokeWidth={1.75} />
          </button>
        ),
      )}
    </div>
  );
}
