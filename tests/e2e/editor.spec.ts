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
