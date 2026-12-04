import { expect, it } from 'vitest';
import { createWebPlatform } from '../src/web';

it('rejects saving an unopened or closed document', async () => {
  const platform = createWebPlatform({ '/examples/note.md': 'base' });
  await expect(
    platform.docs.save('unknown', { text: 'mine', baseHash: '', force: false }),
  ).rejects.toMatchObject({ kind: 'out-of-scope' });
  const opened = await platform.docs.open('/examples/note.md');
  await platform.docs.close(opened.id);
  await expect(
    platform.docs.save(opened.id, { text: 'mine', baseHash: opened.hash, force: false }),
  ).rejects.toMatchObject({ kind: 'out-of-scope' });
});
it('reports external changes and refuses a stale save', async () => {
  const platform = createWebPlatform({ '/examples/note.md': 'base' });
  const opened = await platform.docs.open('/examples/note.md');
  const changes: string[] = [];
  const unsubscribe = await platform.docs.onChangedOnDisk((change) => changes.push(change.text));
  await platform.externalWrite(opened.path, 'disk');
  expect(changes).toEqual(['disk']);
  const result = await platform.docs.save(opened.id, {
    text: 'mine',
    baseHash: opened.hash,
    force: false,
  });
  expect(result).toMatchObject({ kind: 'conflict', diskText: 'disk' });
  expect((await platform.docs.open(opened.path)).text).toBe('disk');
  unsubscribe();
});
it('does not report its own saves as external changes', async () => {
  const platform = createWebPlatform({ '/examples/note.md': 'base' });
  const opened = await platform.docs.open('/examples/note.md');
  const events: unknown[] = [];
  await platform.docs.onChangedOnDisk((event) => events.push(event));
  await platform.docs.save(opened.id, { text: 'mine', baseHash: opened.hash, force: false });
  expect(events).toEqual([]);
});
