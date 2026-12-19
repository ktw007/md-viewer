import type { DiskChange, Loaded, Platform, SaveRequest, Unsubscribe } from './types';
import { PlatformError } from './types';

const hash = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
const noop = async () => {};
const subscribe = async (): Promise<Unsubscribe> => () => {};

export function createWebPlatform(
  samples: Record<string, string>,
): Platform & { externalWrite(path: string, text: string): Promise<void> } {
  const files = new Map(Object.entries(samples));
  const ids = new Map<string, string>();
  const callbacks = new Set<(event: DiskChange) => void>();
  async function load(path: string): Promise<Loaded> {
    const text = files.get(path);
    if (text === undefined) throw new PlatformError('not-found');
    return {
      text,
      hash: await hash(text),
      encoding: { kind: 'utf8' },
      newline: { kind: 'lf' },
      size: new TextEncoder().encode(text).length,
      readonly: false,
      confidence: 'certain',
      lossless: true,
      largeFile: false,
      mtimeMs: Date.now(),
    };
  }
  return {
    runtime: 'web',
    docs: {
      async open(path) {
        const loaded = await load(path);
        const id = `web:${path}`;
        ids.set(id, path);
        return { ...loaded, id, path };
      },
      async save(id: string, request: SaveRequest) {
        const path = ids.get(id);
        if (!path) throw new PlatformError('out-of-scope');
        const loaded = await load(path);
        if (loaded.hash !== request.baseHash && !request.force)
          return {
            kind: 'conflict',
            diskText: loaded.text,
            diskHash: loaded.hash,
            encoding: loaded.encoding,
            newline: loaded.newline,
          };
        files.set(path, request.text);
        return {
          kind: 'saved',
          hash: await hash(request.text),
          mtimeMs: Date.now(),
          newlineNormalized: false,
          atomic: true,
          durabilityConfirmed: true,
        };
      },
      async saveAs(text: string, defaultName?: string) {
        const clean = (defaultName?.trim() || 'untitled.md').replace(/[\\/]/g, '_');
        const filename = /\.md$/i.test(clean) ? clean : `${clean}.md`;
        let candidate = `/examples/${filename}`;
        let index = 1;
        while (files.has(candidate)) {
          candidate = `/examples/${filename.replace(/\.md$/i, '')}-${index++}.md`;
        }
        files.set(candidate, text);
        const loaded = await load(candidate);
        const id = `web:${candidate}`;
        ids.set(id, candidate);
        return { ...loaded, id, path: candidate };
      },
      async close(id) {
        ids.delete(id);
      },
      async onChangedOnDisk(callback) {
        callbacks.add(callback);
        return () => {
          callbacks.delete(callback);
        };
      },
      onRemoved: subscribe,
    },
    workspace: {
      async pickFile() {
        return files.keys().next().value ?? null;
      },
      async pickFolder() {
        return '/examples';
      },
      async list(path) {
        return [...files.keys()]
          .filter((key) => key.startsWith(`${path}/`))
          .map((key) => ({ name: key.split('/').at(-1)!, path: key, kind: 'file' as const }));
      },
    },
    assets: {
      urlFor(_id, relative) {
        return relative.startsWith('https://') || relative.startsWith('http://')
          ? relative
          : '/sample.svg';
      },
    },
    shell: {
      async openExternal(url) {
        if (!/^(https?:|mailto:)/i.test(url)) throw new PlatformError('out-of-scope');
        window.open(url, '_blank', 'noopener,noreferrer');
      },
    },
    window: {
      minimize: noop,
      toggleMaximize: noop,
      requestClose: noop,
      close: noop,
      startDrag: noop,
    },
    app: {
      async ready() {
        return {
          paths: [],
          os: 'web',
          version: '0.0.0',
          build: 'web',
          readyMs: performance.now(),
          benchmark: false,
          smoke: false,
        };
      },
      onOpenPaths: subscribe,
      onCloseRequested: subscribe,
      finishBenchmark: noop,
      benchmarkCheckpoint: noop,
    },
    async externalWrite(path, text) {
      files.set(path, text);
      for (const [id, docPath] of ids)
        if (path === docPath) {
          const loaded = await load(path);
          for (const callback of callbacks) callback({ ...loaded, id });
        }
    },
  };
}
