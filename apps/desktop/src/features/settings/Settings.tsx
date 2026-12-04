import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { t } from '../../i18n/zh-CN';
import { IconButton } from '../../shell/IconButton';

export type Theme = 'paper' | 'ink' | 'mist' | 'system';
export interface Appearance {
  theme: Theme;
  size: number;
  leading: number;
  measure: number;
  serif: boolean;
}
export const defaultAppearance: Appearance = {
  theme: 'paper',
  size: 17,
  leading: 1.85,
  measure: 720,
  serif: true,
};
export function Settings({
  open,
  onOpenChange,
  value,
  onChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: Appearance;
  onChange: (value: Appearance) => void;
}) {
  const patch = (change: Partial<Appearance>) => onChange({ ...value, ...change });
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="settings-dialog">
          <div className="dialog-header">
            <Dialog.Title>{t('settings')}</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton icon={X} label={t('close')} />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">{t('appearance')}</Dialog.Description>
          <div className="settings-body">
            <nav className="settings-nav">
              <button className="selected">{t('appearance')}</button>
            </nav>
            <div className="settings-content">
              <h2>{t('appearance')}</h2>
              <div className="setting-row">
                <label>{t('theme')}</label>
                <div className="theme-grid">
                  {(['paper', 'ink', 'mist', 'system'] as const).map((theme) => (
                    <button
                      key={theme}
                      aria-pressed={value.theme === theme}
                      className={`theme-choice theme-choice-${theme}`}
                      onClick={() => patch({ theme })}
                    >
                      <span className="theme-preview">
                        <i />
                        <i />
                        <i />
                      </span>
                      {t(theme)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="setting-row">
                <label htmlFor="font-choice">{t('contentFont')}</label>
                <select
                  id="font-choice"
                  value={value.serif ? 'serif' : 'sans'}
                  onChange={(event) => patch({ serif: event.target.value === 'serif' })}
                >
                  <option value="serif">{t('serif')}</option>
                  <option value="sans">{t('sans')}</option>
                </select>
              </div>
              <div className="setting-row">
                <label htmlFor="content-size">{t('fontSize')}</label>
                <div className="range-row">
                  <input
                    id="content-size"
                    type="range"
                    min={15}
                    max={21}
                    value={value.size}
                    onChange={(event) => patch({ size: Number(event.target.value) })}
                  />
                  <span>{value.size}px</span>
                </div>
              </div>
              <div className="setting-row">
                <label>{t('lineHeight')}</label>
                <div className="segmented">
                  {(
                    [
                      { label: 'compact', leading: 1.65 },
                      { label: 'standard', leading: 1.85 },
                      { label: 'relaxed', leading: 2.05 },
                    ] as const
                  ).map((option) => (
                    <button
                      key={option.label}
                      aria-pressed={value.leading === option.leading}
                      onClick={() => patch({ leading: option.leading })}
                    >
                      {t(option.label)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="setting-row">
                <label>{t('measure')}</label>
                <div className="segmented">
                  {(
                    [
                      { label: 'narrow', measure: 600 },
                      { label: 'medium', measure: 720 },
                      { label: 'wide', measure: 860 },
                    ] as const
                  ).map((option) => (
                    <button
                      key={option.label}
                      aria-pressed={value.measure === option.measure}
                      onClick={() => patch({ measure: option.measure })}
                    >
                      {t(option.label)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
