import { afterEach, expect, it, vi } from 'vitest';
import { createTauriPlatform } from '../src/tauri';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string, protocol: string) =>
    `http://${protocol}.localhost/${encodeURIComponent(path)}`,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({}) }));
afterEach(() => vi.unstubAllGlobals());

it('relative parent segments survive URL parsing and reach the native scope check', () => {
  const url = new URL(createTauriPlatform().assets.urlFor('doc-1', '../images/a%20b.svg'));
  expect(url.origin).toBe('http://mddoc.localhost');
  expect(decodeURIComponent(url.pathname)).toBe('/doc-1/../images/a b.svg');
});

it('an unnamed document can load only the known built-in sample locally', () => {
  vi.stubGlobal('location', new URL('http://tauri.localhost/'));
  const platform = createTauriPlatform();
  expect(platform.assets.urlFor(null, 'assets/sample.svg')).toBe(
    'http://tauri.localhost/sample.svg',
  );
  expect(platform.assets.urlFor(null, '../private.svg')).toBe('');
  expect(platform.assets.urlFor('doc-1', 'bad%encoding.svg')).toBe('');
});
