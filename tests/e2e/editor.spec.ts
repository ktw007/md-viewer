import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

test('default read mode enters live edit on double click and preserves undo across views', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('.reading-pane')).toBeVisible();
  await expect(page.getByRole('combobox', { name: '视图' })).toHaveValue('read');
  await page.locator('.reading-pane p').first().dblclick();
  await expect(page.locator('.cm-editor')).toBeVisible();
  await expect(page.getByRole('combobox', { name: '视图' })).toHaveValue('live');
  await page.keyboard.press('Escape');
  await expect(page.locator('.reading-pane')).toBeVisible();
  await expect(page.getByRole('combobox', { name: '视图' })).toHaveValue('read');
  await page.locator('.reading-pane p').first().dblclick();
  await expect(page.locator('.cm-editor')).toBeVisible();
  await page.locator('.cm-editor').evaluate((element) => {
    element.setAttribute('data-instance', 'original');
  });
  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await page.getByRole('textbox', { name: 'Markdown' }).click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('输入验证');
  await expect(page.locator('.cm-line').first()).toContainText('输入验证');
  await page.getByRole('combobox', { name: '视图' }).selectOption('live');
  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await page.getByRole('textbox', { name: 'Markdown' }).focus();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.cm-line').first()).not.toContainText('输入验证');
  await expect(page.locator('.cm-editor')).toHaveAttribute('data-instance', 'original');
  expect(errors).toEqual([]);
});

test('browser platform saves edited Markdown and reloads the persisted text', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '欢迎.md', exact: true }).click();
  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await page.getByRole('textbox', { name: 'Markdown' }).click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('已保存测试');
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-status')).toHaveText('已保存');
  await page.getByRole('button', { name: '输入法验证.md', exact: true }).click();
  await page.getByRole('button', { name: '欢迎.md', exact: true }).click();
  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await expect(page.locator('.cm-line').first()).toContainText('已保存测试');
});

test('command palette responds to keyboard navigation and changes view', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Control+Shift+p');
  await expect(page.getByRole('dialog', { name: '命令面板' })).toBeVisible();
  await page.getByRole('textbox', { name: '输入命令或操作…' }).fill('源码');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: '视图' })).toHaveValue('source');
});

test('closing and creating a document keeps an attached editor', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '关闭文档', exact: true }).click();
  await expect(page.getByRole('heading', { name: '把想法，写成文字。' })).toBeVisible();
  await page.getByRole('button', { name: '新建文档', exact: true }).last().click();
  await expect(page.locator('.cm-editor')).toBeVisible();
  await page.getByRole('textbox', { name: 'Markdown' }).click();
  await page.keyboard.insertText('新文档');
  await expect(page.locator('.cm-content')).toContainText('新文档');
});

test('dirty document close can be cancelled without losing text', async ({ page }) => {
  await page.goto('/');
  await page.locator('.reading-pane p').first().dblclick();
  await page.getByRole('textbox', { name: 'Markdown' }).click();
  await page.keyboard.insertText('保留文字');
  await page.getByRole('button', { name: '关闭文档', exact: true }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('保留文字');
});

test('reading HTML strips scripts, handlers and unsafe link protocols', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await page.getByRole('textbox', { name: 'Markdown' }).focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(
    '# 安全测试\n\n<script>window.__mdvInjection = 1</script>\n\n<img src="x" onerror="window.__mdvInjection = 2" style="position:fixed">\n\n[unsafe](javascript:alert)',
  );
  await page.getByRole('combobox', { name: '视图' }).selectOption('read');
  await expect(page.locator('.content script')).toHaveCount(0);
  await expect(
    page.locator('.content [onerror], .content [style], .content a[href^="javascript:"]'),
  ).toHaveCount(0);
  expect(await page.evaluate(() => '__mdvInjection' in window)).toBe(false);
  expect(errors).toEqual([]);
});

test('reading links open through the platform and preserve an unsaved editor buffer', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.open = (url) => {
      document.documentElement.dataset.external = String(url);
      return null;
    };
  });
  await page.route('https://example.com/**', (route) =>
    route.fulfill({ body: '<p>external</p>', contentType: 'text/html' }),
  );
  await page.goto('/');
  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await page.getByRole('textbox', { name: 'Markdown' }).focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('# 草稿\n\n[打开参考](https://example.com)\n\n保留未保存文字');
  await page.getByRole('combobox', { name: '视图' }).selectOption('read');
  await page.getByRole('link', { name: '打开参考', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-external', 'https://example.com');
  expect(new URL(page.url()).pathname).toBe('/');
  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await expect(page.locator('.cm-content')).toContainText('保留未保存文字');
  await expect(page.getByTestId('save-status')).toHaveText('有未保存改动');
});

test('synthetic composition does not lose or duplicate inserted Chinese text', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.locator('.reading-pane p').first().dblclick();
  await page.getByRole('textbox', { name: 'Markdown' }).focus();
  await page.keyboard.press('Control+Home');
  await page.locator('.cm-content').dispatchEvent('compositionstart', { data: '' });
  await page.keyboard.insertText('中文上屏');
  await page.locator('.cm-content').dispatchEvent('compositionend', { data: '中文上屏' });
  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await expect(page.locator('.cm-line').first()).toContainText('中文上屏');
  expect((await page.locator('.cm-line').first().textContent())?.match(/中文上屏/g)).toHaveLength(
    1,
  );
  expect(errors).toEqual([]);
});

test('prototype sidebar, settings and all three themes are clickable', async ({ page }) => {
  await mkdir('artifacts/screenshots', { recursive: true });
  await page.goto('/?prototype=1');
  await page.getByRole('tab', { name: '大纲', exact: true }).click();
  await expect(page.getByRole('button', { name: '给想法一点秩序', exact: true })).toBeVisible();
  for (const [theme, label] of [
    ['paper', '纸'],
    ['ink', '墨'],
    ['mist', '雾'],
  ] as const) {
    await page.getByRole('button', { name: '设置', exact: true }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.screenshot({ path: `artifacts/screenshots/prototype-${theme}.png` });
  }
  await page.goto('/?components=1');
  await page.getByRole('switch').click();
  await expect(page.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
});

test('code blocks, plain text blocks, blockquotes, tables and formulas support one-click copy in read and live modes', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  const doc = [
    '# 复制验证',
    '',
    '> 引用第一行',
    '> 引用第二行',
    '',
    '```ts',
    'const answer = 42;',
    'console.log(answer);',
    '```',
    '',
    '```',
    '纯文本块一',
    '纯文本块二',
    '```',
    '',
    '| 列一 | 列二 |',
    '| --- | --- |',
    '| A | B |',
    '',
    '$$',
    'E = mc^2',
    '$$',
  ].join('\n');

  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await page.getByRole('textbox', { name: 'Markdown' }).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(doc);
  await page.getByRole('combobox', { name: '视图' }).selectOption('read');

  const expected = [
    '引用第一行\n引用第二行',
    'const answer = 42;\nconsole.log(answer);',
    '纯文本块一\n纯文本块二',
    '列一\t列二\nA\tB',
    'E = mc^2',
  ];

  const readButtons = page.locator('.reading-pane .copy-block-button');
  await expect(readButtons).toHaveCount(expected.length);
  for (let i = 0; i < expected.length; i++) {
    const button = readButtons.nth(i);
    await button.scrollIntoViewIfNeeded();
    await button.click({ force: true });
    await expect(button).toHaveAttribute('data-copied', 'true');
    const copied = (await page.evaluate(() => navigator.clipboard.readText())).replace(
      /\r\n/g,
      '\n',
    );
    expect(copied).toBe(expected[i]);
  }

  // Double-clicking a copy button in read mode must not enter edit mode.
  await readButtons.first().dblclick({ force: true });
  await expect(page.getByRole('combobox', { name: '视图' })).toHaveValue('read');

  // Verify copy buttons also work in live edit mode.
  await page.getByRole('combobox', { name: '视图' }).selectOption('live');
  const liveButtons = page.locator('.editor-host .copy-block-button');
  await expect(liveButtons).toHaveCount(expected.length);
  for (let i = 0; i < expected.length; i++) {
    const button = liveButtons.nth(i);
    await button.scrollIntoViewIfNeeded();
    await button.click({ force: true });
    await expect(button).toHaveAttribute('data-copied', 'true');
    const copied = (await page.evaluate(() => navigator.clipboard.readText())).replace(
      /\r\n/g,
      '\n',
    );
    expect(copied).toBe(expected[i]);
  }
});

test('live edit keeps editor-live styling, lands accurately on double-click, and lets any line be clicked and edited', async ({
  page,
}) => {
  await page.goto('/');
  const doc = [
    '# 主标题',
    '',
    '第一段文字用于测试。',
    '',
    '```python',
    'def greet(name: str) -> str:',
    '    text = f"Hi, {name}"',
    '    return text',
    '```',
    '',
    '代码块后面的普通行。',
    '',
    '```cpp',
    'int main() {',
    '    return 0;',
    '}',
    '```',
    '',
    '---',
    '',
    '底部的可编辑段落。',
  ].join('\n');

  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await page.getByRole('textbox', { name: 'Markdown' }).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(doc);
  await page.getByRole('combobox', { name: '视图' }).selectOption('read');

  // Double-click the middle line of the Python code block and verify exact line & class preservation.
  const pyCode = page.locator('.reading-pane pre[data-lang="python"] code');
  await pyCode.scrollIntoViewIfNeeded();
  const pyBox = await pyCode.boundingBox();
  expect(pyBox).not.toBeNull();
  await page.mouse.dblclick(pyBox!.x + 70, pyBox!.y + pyBox!.height * 0.52);

  await expect(page.getByRole('combobox', { name: '视图' })).toHaveValue('live');
  await expect(page.locator('.editor-host')).toHaveClass(/editor-live/);
  await expect(page.locator('.status-left')).toContainText('7:');

  // Click an arbitrary line after multiple code blocks and a horizontal rule, then type to edit it.
  const bottomLine = page.locator('.cm-line', { hasText: '底部的可编辑段落。' });
  await bottomLine.scrollIntoViewIfNeeded();
  const bottomBox = await bottomLine.boundingBox();
  expect(bottomBox).not.toBeNull();
  const clickY = bottomBox!.y + bottomBox!.height / 2;
  await page.mouse.click(bottomBox!.x + 40, clickY);

  await expect(page.locator('.status-left')).toContainText('21:');
  const cursorBox = await page.locator('.cm-cursor-primary').boundingBox();
  expect(cursorBox).not.toBeNull();
  expect(Math.abs(cursorBox!.y + cursorBox!.height / 2 - clickY)).toBeLessThan(18);

  await page.keyboard.insertText('已编辑');
  await expect(page.locator('.cm-line', { hasText: '已编辑' })).toContainText('可编辑段落');
});

test('syntax highlighting, frontmatter, callouts and clickable task checkboxes work in read and live modes', async ({
  page,
}) => {
  await page.goto('/');
  const doc = [
    '---',
    'title: 架构笔记',
    'author: md-viewer',
    '---',
    '',
    '# 特性验证',
    '',
    '> [!TIP]',
    '> 这是一条提示卡片。',
    '',
    '```ts',
    'const answer = 42;',
    '```',
    '',
    '- [ ] 待办事项',
  ].join('\n');

  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await page.getByRole('textbox', { name: 'Markdown' }).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(doc);
  await page.getByRole('combobox', { name: '视图' }).selectOption('read');

  await expect(page.locator('.frontmatter-card')).toContainText('架构笔记');
  await expect(page.locator('.callout-block.callout-tip')).toContainText('提示');
  await expect(page.locator('.reading-pane pre .tok-keyword')).toHaveText('const');
  await expect(page.locator('.reading-pane pre .tok-number')).toHaveText('42');

  // Toggle task checkbox directly in read mode and verify source updated.
  const checkbox = page.locator('.reading-pane input[type="checkbox"]').first();
  await expect(checkbox).not.toBeChecked();
  await checkbox.click();
  await expect(checkbox).toBeChecked();

  await page.getByRole('combobox', { name: '视图' }).selectOption('live');
  await expect(page.locator('.editor-host .tok-keyword')).toHaveText('const');
  await expect(page.locator('.editor-host .cm-callout-tip')).toHaveCount(2);

  await page.getByRole('combobox', { name: '视图' }).selectOption('source');
  await expect(page.locator('.cm-content')).toContainText('- [x] 待办事项');
});

test('multi-tab switching, save-as for new documents, settings persistence and editing shortcuts work', async ({
  page,
}) => {
  await page.goto('/');

  // Open two files into separate tabs and switch between them.
  await page.getByRole('button', { name: '欢迎.md', exact: true }).click();
  await page.getByRole('button', { name: '输入法验证.md', exact: true }).click();
  await expect(page.locator('.document-tab')).toHaveCount(2);
  await page.locator('.document-tab', { hasText: '欢迎.md' }).click();
  await expect(page.locator('.reading-pane')).toContainText('让文字，回到纸面');

  // Create a new document, use titlebar switcher, Markdown shortcuts (Ctrl+B & list Enter) and Save As (Ctrl+S).
  await page.getByRole('button', { name: '新建文档', exact: true }).click();
  await expect(page.locator('.document-tab')).toHaveCount(3);
  await page.getByRole('textbox', { name: 'Markdown' }).click();
  await page.keyboard.insertText('加粗词');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+b');
  await expect(page.locator('.cm-content')).toContainText('**加粗词**');

  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('- 第一项');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('第二项');
  await page.locator('.mode-switcher').getByRole('button', { name: '源码' }).click();
  await expect(page.locator('.cm-content')).toContainText('- 第二项');

  // Pressing Ctrl+S on an unnamed new document invokes saveAs and marks saved.
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-status')).toHaveText('已保存');

  // Persist theme setting across page reload.
  await page.getByRole('button', { name: '设置', exact: true }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: '墨', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'ink');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'ink');
});
