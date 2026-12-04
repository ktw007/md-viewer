import type { DiskChange, Platform } from '@md-viewer/platform';
import type { EditorHandle } from '@md-viewer/editor';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function waitUntil(predicate: () => boolean, timeoutMs = 10_000) {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() >= deadline) throw new Error('Native smoke checkpoint timed out.');
    await delay(25);
  }
}
async function imageLoads(url: string) {
  return new Promise<boolean>((resolve) => {
    const picture = new Image();
    const timeout = setTimeout(() => {
      picture.src = '';
      resolve(false);
    }, 5000);
    picture.onload = () => {
      clearTimeout(timeout);
      resolve(picture.naturalWidth > 0);
    };
    picture.onerror = () => {
      clearTimeout(timeout);
      resolve(false);
    };
    picture.src = url;
  });
}
export async function runNativeSmoke(platform: Platform, paths: string[], handle: EditorHandle) {
  const path = paths[0];
  if (
    platform.runtime !== 'tauri' ||
    !path ||
    !/[\\/]m0-smoke-[^\\/]+[\\/]project[\\/]note\.md$/.test(path)
  ) {
    throw new Error(
      'Native smoke only operates on fixtures created by scripts/run-m0-benchmark.mjs.',
    );
  }
  const checks: Record<string, boolean> = {};
  const changes: DiskChange[] = [];
  const receivedTimes = new WeakMap<DiskChange, number>();
  const forwarded: string[] = [];
  const unsubscribeDisk = await platform.docs.onChangedOnDisk((change) => {
    changes.push(change);
    receivedTimes.set(change, Date.now());
  });
  const unsubscribePaths = await platform.app.onOpenPaths((values) => forwarded.push(...values));
  let id: string | null = null;
  try {
    handle.setMode('live');
    handle.setReadonly(false);
    handle.setText('$$\nx^2 + y^2 = z^2\n$$\n\nNative formula check.');
    handle.view.dispatch({ selection: { anchor: handle.view.state.doc.length } });
    handle.focus();
    await waitUntil(() => globalThis.document.querySelector('.cm-widget-formula .katex') !== null);
    await globalThis.document.fonts.ready;
    checks.nativeFormulaRendered =
      globalThis.document.querySelector('.cm-widget-formula .katex-html') !== null;
    checks.katexFontLoaded = [...globalThis.document.fonts].some(
      (font) => font.family.includes('KaTeX_') && font.status === 'loaded',
    );
    const opened = await platform.docs.open(path);
    id = opened.id;
    if (!opened.text.startsWith('# M0 native smoke fixture\n'))
      throw new Error('Unexpected fixture content; refusing to save.');
    const savedText = opened.text + '\nNative saved.\n';
    const outcome = await platform.docs.save(opened.id, {
      text: savedText,
      baseHash: opened.hash,
      force: false,
    });
    checks.save = outcome.kind === 'saved' && outcome.atomic && outcome.durabilityConfirmed;
    const reopened = await platform.docs.open(path);
    checks.reopen = reopened.text === savedText && reopened.id === opened.id;
    await delay(500);
    checks.ownSaveIgnored = changes.length === 0;

    const imageUrl = platform.assets.urlFor(opened.id, 'assets/sample.svg');
    checks.imageLoaded = await imageLoads(imageUrl);
    const range = await fetch(imageUrl, { headers: { Range: 'bytes=0-15' } });
    checks.byteRange =
      range.status === 206 &&
      (await range.arrayBuffer()).byteLength === 16 &&
      /^bytes 0-15\//.test(range.headers.get('Content-Range') ?? '');
    checks.nosniff = range.headers.get('X-Content-Type-Options') === 'nosniff';
    const head = await fetch(imageUrl, { method: 'HEAD' });
    checks.head =
      head.status === 200 &&
      Number(head.headers.get('Content-Length')) > 0 &&
      (await head.arrayBuffer()).byteLength === 0;
    const sibling = path.replace(/note\.md$/, 'secret.md');
    try {
      const unauthorized = await platform.docs.open(sibling);
      await platform.docs.close(unauthorized.id);
      checks.siblingDenied = false;
    } catch (error) {
      checks.siblingDenied =
        !!error && typeof error === 'object' && 'kind' in error && error.kind === 'out-of-scope';
    }
    const escaped = await fetch(platform.assets.urlFor(opened.id, '../outside.svg'));
    checks.escapedMediaDenied = escaped.status === 404;
    const nonMedia = await fetch(platform.assets.urlFor(opened.id, 'secret.md'));
    checks.nonMediaDenied = nonMedia.status === 404;

    await platform.app.benchmarkCheckpoint('external-change');
    await waitUntil(() =>
      changes.some(
        (change) => change.id === opened.id && /External write at \d+/.test(change.text),
      ),
    );
    const change = changes.find(
      (change) => change.id === opened.id && /External write at \d+/.test(change.text),
    )!;
    const writtenAt = Number(/External write at (\d+)/.exec(change.text)?.[1]);
    const watchLatencyMs = receivedTimes.get(change)! - writtenAt;
    checks.externalChangeReceived = change.text.startsWith(savedText);
    await platform.docs.close(opened.id);
    id = null;

    await platform.app.benchmarkCheckpoint('second-instance');
    await waitUntil(() => forwarded.some((value) => /[\\/]second\.md$/.test(value)));
    const forwardedPath = forwarded.find((value) => /[\\/]second\.md$/.test(value))!;
    const second = await platform.docs.open(forwardedPath);
    checks.secondInstance = second.text === '# M0 forwarded instance fixture\n';
    await platform.docs.close(second.id);
    return {
      passed: Object.values(checks).every(Boolean),
      checks,
      imageUrl,
      watchLatencyMs,
      forwardedPaths: forwarded,
    };
  } finally {
    if (id) await platform.docs.close(id);
    unsubscribeDisk();
    unsubscribePaths();
  }
}
