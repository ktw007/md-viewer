import { createRoot } from 'react-dom/client';
import { createPlatform } from '@md-viewer/platform';
import '@md-viewer/theme/tokens.css';
import '@md-viewer/theme/fonts.css';
import '@md-viewer/theme/content.css';
import './shell/app.css';
import './security';
import { App } from './App';
import { samples } from './fixtures';
import { t } from './i18n/zh-CN';

const root = createRoot(document.getElementById('root')!);
void createPlatform(samples)
  .then((platform) => root.render(<App platform={platform} />))
  .catch(() => root.render(<p>{t('saveFailed')}</p>));
