export interface RecentFile {
  path: string;
  name: string;
}

const RECENT_KEY = 'mdv:recent:v1';
const SIDEBAR_KEY = 'mdv:sidebar-width:v1';

export function loadRecentFiles(): RecentFile[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RecentFile =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as RecentFile).path === 'string' &&
          typeof (item as RecentFile).name === 'string',
      )
      .slice(0, 10);
  } catch {
    return [];
  }
}

export function pushRecentFile(path: string): RecentFile[] {
  const name = path.split(/[\\/]/).at(-1) ?? path;
  const next = [{ path, name }, ...loadRecentFiles().filter((item) => item.path !== path)].slice(
    0,
    10,
  );
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors in private contexts.
  }
  return next;
}

export function loadSidebarWidth(): number {
  try {
    const raw = Number(localStorage.getItem(SIDEBAR_KEY));
    if (Number.isFinite(raw) && raw >= 180 && raw <= 420) return raw;
  } catch {
    // Ignore storage errors.
  }
  return 256;
}

export function persistSidebarWidth(width: number) {
  try {
    localStorage.setItem(SIDEBAR_KEY, String(Math.round(width)));
  } catch {
    // Ignore storage errors.
  }
}

export function exportStandaloneHtml(filename: string, bodyHtml: string) {
  const rootStyle = getComputedStyle(document.documentElement);
  const tokenNames = [
    '--bg-app',
    '--bg-sidebar',
    '--bg-elevated',
    '--bg-code',
    '--text-primary',
    '--text-secondary',
    '--text-tertiary',
    '--border-subtle',
    '--border-strong',
    '--accent',
    '--accent-soft',
    '--success',
    '--warning',
    '--danger',
    '--syntax-keyword',
    '--syntax-string',
    '--syntax-comment',
    '--syntax-number',
    '--syntax-function',
    '--syntax-type',
    '--syntax-operator',
    '--syntax-punctuation',
    '--font-content',
    '--font-code',
    '--font-ui',
    '--content-size',
    '--content-leading',
    '--content-measure',
  ];
  const cssVars = tokenNames
    .map((name) => `  ${name}: ${rootStyle.getPropertyValue(name).trim()};`)
    .join('\n');
  const title = filename.replace(/\.[^.]+$/, '');
  const escapedTitle = title.replace(
    /[<>&"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!,
  );
  const doc = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapedTitle}</title>
<style>
:root {
${cssVars}
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg-app);
  color: var(--text-primary);
  font-family: var(--font-content);
  font-size: var(--content-size);
  line-height: var(--content-leading);
  -webkit-font-smoothing: antialiased;
}
article {
  max-width: var(--content-measure);
  margin: 0 auto;
  padding: 56px 24px 96px;
}
h1, h2, h3, h4, h5, h6 { font-weight: 600; color: var(--text-primary); letter-spacing: -0.018em; }
h1 { font-size: 1.92em; padding-bottom: 0.4em; border-bottom: 1px solid var(--border-subtle); margin-top: 0; }
h2 { font-size: 1.44em; margin: 2em 0 0.8em; }
h3 { font-size: 1.18em; margin: 1.5em 0 0.5em; }
a { color: var(--accent); }
code { background: var(--bg-code); border: 1px solid var(--border-subtle); border-radius: 5px; font-family: var(--font-code); font-size: 0.85em; padding: 0.1em 0.35em; }
pre { background: var(--bg-code); border: 1px solid var(--border-subtle); border-radius: 10px; padding: 16px 20px; overflow: auto; font-family: var(--font-code); font-size: 0.86em; line-height: 1.68; }
pre code { background: transparent; border: 0; padding: 0; font-size: inherit; }
blockquote { border-left: 3px solid var(--accent); background: color-mix(in srgb, var(--bg-sidebar) 55%, transparent); border-radius: 0 6px 6px 0; color: var(--text-secondary); margin: 1.25em 0; padding: 10px 16px; }
table { border-collapse: collapse; width: 100%; margin: 1.25em 0; font-size: 0.93em; }
th, td { padding: 8px 14px; border-bottom: 1px solid var(--border-subtle); text-align: left; }
th { font-weight: 600; background: var(--bg-sidebar); }
img { max-width: 100%; height: auto; border-radius: 10px; display: block; margin: 1.2em auto; }
hr { border: 0; border-top: 1px solid var(--border-subtle); margin: 2em 0; }
mark { background: var(--accent-soft); padding: 0.04em 0.18em; border-radius: 4px; }
.tok-keyword { color: var(--syntax-keyword); }
.tok-string { color: var(--syntax-string); }
.tok-comment { color: var(--syntax-comment); font-style: italic; }
.tok-number { color: var(--syntax-number); }
.tok-function { color: var(--syntax-function); }
.tok-type { color: var(--syntax-type); }
.tok-operator { color: var(--syntax-operator); }
.tok-punctuation { color: var(--syntax-punctuation); }
</style>
</head>
<body>
<article>
${bodyHtml}
</article>
</body>
</html>`;
  const blob = new Blob([doc], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${title || 'document'}.html`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
