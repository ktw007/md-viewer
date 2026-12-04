import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Search, ArrowRight } from 'lucide-react';
import { t } from '../../i18n/zh-CN';

export interface PaletteItem {
  id: string;
  title: string;
  shortcut?: string;
  run: () => void;
}
export function Palette({
  mode,
  items,
  onClose,
}: {
  mode: 'commands' | 'files' | null;
  items: PaletteItem[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setQuery('');
    setSelected(0);
  }, [mode]);
  const filtered = items.filter((item) => item.title.toLowerCase().includes(query.toLowerCase()));
  const execute = (item?: PaletteItem) => {
    if (item) {
      onClose();
      item.run();
    }
  };
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  return (
    <Dialog.Root
      open={mode !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className="command-dialog"
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setSelected((index) => Math.min(index + 1, filtered.length - 1));
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setSelected((index) => Math.max(index - 1, 0));
            }
            if (event.key === 'Enter') {
              event.preventDefault();
              execute(filtered[selected]);
            }
          }}
        >
          <Dialog.Title className="sr-only">
            {t(mode === 'files' ? 'quickOpen' : 'commandPalette')}
          </Dialog.Title>
          <Dialog.Description className="sr-only">{t('keyboardHint')}</Dialog.Description>
          <div className="command-input">
            <Search size={18} strokeWidth={1.5} />
            <input
              aria-label={t(mode === 'files' ? 'filePlaceholder' : 'commandPlaceholder')}
              autoFocus
              value={query}
              placeholder={t(mode === 'files' ? 'filePlaceholder' : 'commandPlaceholder')}
              onChange={(event) => {
                setQuery(event.target.value);
                setSelected(0);
              }}
            />
            <kbd>Esc</kbd>
          </div>
          <div className="command-list" role="listbox" ref={list}>
            {filtered.length ? (
              filtered.map((item, index) => (
                <button
                  role="option"
                  aria-selected={index === selected}
                  key={item.id}
                  onMouseMove={() => setSelected(index)}
                  onClick={() => execute(item)}
                >
                  <ArrowRight size={15} strokeWidth={1.5} />
                  <span>{item.title}</span>
                  {item.shortcut && <kbd>{item.shortcut}</kbd>}
                </button>
              ))
            ) : (
              <p className="empty-state">{t('noResults')}</p>
            )}
          </div>
          <div className="command-footer">{t('keyboardHint')}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
