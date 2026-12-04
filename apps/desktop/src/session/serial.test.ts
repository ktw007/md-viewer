import { expect, it } from 'vitest';
import { createSerialExecutor } from './serial';

it('a delayed open completes before a later document transition starts', async () => {
  const run = createSerialExecutor();
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const events: string[] = [];
  const first = run(async () => {
    events.push('open:first');
    await delayed;
    events.push('loaded:first');
  });
  const second = run(() => {
    events.push('open:second');
  });
  await Promise.resolve();
  expect(events).toEqual(['open:first']);
  release();
  await Promise.all([first, second]);
  expect(events).toEqual(['open:first', 'loaded:first', 'open:second']);
});

it('an unsuccessful transition does not discard the next request', async () => {
  const run = createSerialExecutor();
  const first = run(() => {
    throw new Error('file unavailable');
  });
  const second = run(() => 'next document');
  await expect(first).rejects.toThrow('file unavailable');
  await expect(second).resolves.toBe('next document');
});
