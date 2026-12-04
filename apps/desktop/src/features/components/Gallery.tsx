import { useState } from 'react';
import { Check, FileText, Search } from 'lucide-react';
import { t } from '../../i18n/zh-CN';

export function ComponentGallery() {
  const [selected, setSelected] = useState('paper');
  const [enabled, setEnabled] = useState(true);
  return (
    <div className="component-gallery">
      <h1>{t('components')}</h1>
      <section>
        <h2>Button</h2>
        <div className="component-row">
          <button className="button primary">{t('openFile')}</button>
          <button className="button">{t('save')}</button>
          <button className="button" disabled>
            {t('readonly')}
          </button>
          <button className="icon-button" aria-label={t('search')}>
            <Search size={16} />
          </button>
        </div>
      </section>
      <section>
        <h2>Input</h2>
        <div className="component-row">
          <input aria-label={t('filePlaceholder')} placeholder={t('filePlaceholder')} />
          <input disabled placeholder={t('readonly')} />
        </div>
      </section>
      <section>
        <h2>SegmentedControl</h2>
        <div className="segmented">
          {(['paper', 'ink', 'mist'] as const).map((theme) => (
            <button
              key={theme}
              aria-pressed={selected === theme}
              onClick={() => setSelected(theme)}
            >
              {t(theme)}
            </button>
          ))}
        </div>
      </section>
      <section>
        <h2>Switch / Slider / Select</h2>
        <div className="component-row">
          <button
            role="switch"
            aria-checked={enabled}
            aria-label={t('sidebar')}
            className="switch"
            onClick={() => setEnabled(!enabled)}
          >
            <i />
          </button>
          <input type="range" aria-label={t('fontSize')} />
          <select aria-label={t('theme')}>
            <option>{t('paper')}</option>
            <option>{t('ink')}</option>
          </select>
        </div>
      </section>
      <section>
        <h2>Tree / StatusItem / Kbd</h2>
        <button className="tree-item selected">
          <FileText size={16} />
          {t('notes')}
        </button>
        <div className="component-row">
          <Check size={15} />
          <span>{t('saved')}</span>
          <kbd>Ctrl+S</kbd>
        </div>
      </section>
      <section>
        <h2>Banner / Toast</h2>
        <div className="banner">
          <span>{t('externalMerged')}</span>
          <button>{t('close')}</button>
        </div>
        <div className="sample-toast">{t('saved')}</div>
      </section>
    </div>
  );
}
