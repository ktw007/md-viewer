import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { t } from '../../i18n/zh-CN';
import { IconButton } from '../../shell/IconButton';

export type Theme = 'paper' | 'ink' | 'mist' | 'system';
export type ContentFont = 'sans' | 'serif' | 'mono';
export interface Appearance {
  theme: Theme;
  size: number;
  leading: number;
  measure: number;
  font: ContentFont;
  autoSave: boolean;
  focusMode: boolean;
  typewriter: boolean;
}
export const defaultAppearance: Appearance = {
  theme: 'paper',
  size: 16,
  leading: 1.78,
  measure: 740,
  font: 'sans',
  autoSave: false,
  focusMode: false,
  typewriter: false,
};

const STORAGE_KEY = 'mdv:appearance:v2';

export function loadAppearance(): Appearance {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultAppearance;
    const parsed = JSON.parse(raw) as Partial<Appearance> & { serif?: boolean };
    const theme: Theme =
      parsed.theme === 'paper' ||
      parsed.theme === 'ink' ||
      parsed.theme === 'mist' ||
      parsed.theme === 'system'
        ? parsed.theme
        : defaultAppearance.theme;
    const size =
      typeof parsed.size === 'number' && parsed.size >= 14 && parsed.size <= 22
        ? parsed.size
        : defaultAppearance.size;
    const leading =
      typeof parsed.leading === 'number' && parsed.leading >= 1.4 && parsed.leading <= 2.3
        ? parsed.leading
        : defaultAppearance.leading;
    const measure =
      typeof parsed.measure === 'number' && parsed.measure >= 560 && parsed.measure <= 960
        ? parsed.measure
        : defaultAppearance.measure;
    const font: ContentFont =
      parsed.font === 'sans' || parsed.font === 'serif' || parsed.font === 'mono'
        ? parsed.font
        : parsed.serif === true
          ? 'serif'
          : defaultAppearance.font;
    return {
      theme,
      size,
      leading,
      measure,
      font,
      autoSave: typeof parsed.autoSave === 'boolean' ? parsed.autoSave : defaultAppearance.autoSave,
      focusMode:
        typeof parsed.focusMode === 'boolean' ? parsed.focusMode : defaultAppearance.focusMode,
      typewriter:
        typeof parsed.typewriter === 'boolean' ? parsed.typewriter : defaultAppearance.typewriter,
    };
  } catch {
    return defaultAppearance;
  }
}

export function persistAppearance(value: Appearance) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Ignore storage errors in private or restricted environments.
  }
}

type SettingsTab = 'appearance' | 'editor' | 'shortcuts';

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
  const [section, setSection] = useState<SettingsTab>('appearance');
  const patch = (change: Partial<Appearance>) => onChange({ ...value, ...change });

  const shortcutRows = [
    { label: t('shortcutEdit'), keys: 'Ctrl+E' },
    { label: t('shortcutExitEdit'), keys: 'Esc' },
    { label: t('shortcutSource'), keys: 'Ctrl+/' },
    { label: t('shortcutSave'), keys: 'Ctrl+S' },
    { label: t('shortcutSaveAs'), keys: 'Ctrl+Shift+S' },
    { label: t('shortcutBold'), keys: 'Ctrl+B / Ctrl+I / Ctrl+`' },
    { label: t('shortcutHeading'), keys: 'Ctrl+1…6 / Ctrl+0' },
    { label: t('shortcutLink'), keys: 'Ctrl+K' },
    { label: t('shortcutFind'), keys: 'Ctrl+F' },
    { label: t('shortcutPalette'), keys: 'Ctrl+Shift+P / Ctrl+P' },
    { label: t('shortcutSidebar'), keys: 'Ctrl+\\' },
  ];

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
              <button
                className={section === 'appearance' ? 'selected' : ''}
                onClick={() => setSection('appearance')}
              >
                {t('appearance')}
              </button>
              <button
                className={section === 'editor' ? 'selected' : ''}
                onClick={() => setSection('editor')}
              >
                {t('editorSection')}
              </button>
              <button
                className={section === 'shortcuts' ? 'selected' : ''}
                onClick={() => setSection('shortcuts')}
              >
                {t('shortcuts')}
              </button>
            </nav>
            <div className="settings-content">
              {section === 'appearance' && (
                <>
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
                    <label>{t('contentFont')}</label>
                    <div className="segmented">
                      {(['sans', 'serif', 'mono'] as const).map((font) => (
                        <button
                          key={font}
                          aria-pressed={value.font === font}
                          onClick={() => patch({ font })}
                        >
                          {t(font)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="setting-row">
                    <label htmlFor="content-size">{t('fontSize')}</label>
                    <div className="range-row">
                      <input
                        id="content-size"
                        type="range"
                        min={14}
                        max={22}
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
                          { label: 'compact', leading: 1.6 },
                          { label: 'standard', leading: 1.78 },
                          { label: 'relaxed', leading: 1.96 },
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
                          { label: 'narrow', measure: 640 },
                          { label: 'medium', measure: 740 },
                          { label: 'wide', measure: 880 },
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
                </>
              )}
              {section === 'editor' && (
                <>
                  <h2>{t('editorSection')}</h2>
                  <div className="setting-toggle-row">
                    <div>
                      <strong>{t('autoSave')}</strong>
                      <p>{t('autoSaveDesc')}</p>
                    </div>
                    <button
                      role="switch"
                      aria-checked={value.autoSave}
                      className="toggle-switch"
                      onClick={() => patch({ autoSave: !value.autoSave })}
                    >
                      <span />
                    </button>
                  </div>
                  <div className="setting-toggle-row">
                    <div>
                      <strong>{t('focusMode')}</strong>
                      <p>{t('focusModeDesc')}</p>
                    </div>
                    <button
                      role="switch"
                      aria-checked={value.focusMode}
                      className="toggle-switch"
                      onClick={() => patch({ focusMode: !value.focusMode })}
                    >
                      <span />
                    </button>
                  </div>
                  <div className="setting-toggle-row">
                    <div>
                      <strong>{t('typewriterMode')}</strong>
                      <p>{t('typewriterModeDesc')}</p>
                    </div>
                    <button
                      role="switch"
                      aria-checked={value.typewriter}
                      className="toggle-switch"
                      onClick={() => patch({ typewriter: !value.typewriter })}
                    >
                      <span />
                    </button>
                  </div>
                </>
              )}
              {section === 'shortcuts' && (
                <>
                  <h2>{t('shortcuts')}</h2>
                  <div className="shortcut-list">
                    {shortcutRows.map((row) => (
                      <div key={row.label} className="shortcut-row">
                        <span>{row.label}</span>
                        <kbd>{row.keys}</kbd>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
