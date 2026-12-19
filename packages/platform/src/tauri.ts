import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { Platform } from './types';

export function createTauriPlatform(): Platform {
  const window = getCurrentWindow();
  return {
    runtime: 'tauri',
    docs: {
      open: (path) => invoke('docs_open', { path }),
      save: (id, request) => invoke('docs_save', { id, request }),
      saveAs: (text, defaultName) => invoke('docs_save_as', { text, defaultName }),
      close: (id) => invoke('docs_close', { id }),
      onChangedOnDisk: (callback) =>
        listen('doc:changed-on-disk', (event) =>
          callback(event.payload as Parameters<typeof callback>[0]),
        ),
      onRemoved: (callback) => listen('doc:removed', (event) => callback(event.payload as string)),
    },
    workspace: {
      pickFile: () => invoke('workspace_pick_file'),
      pickFolder: () => invoke('workspace_pick_folder'),
      list: (path) => invoke('workspace_list', { path }),
    },
    assets: {
      urlFor(id, relative) {
        if (/^https?:\/\//i.test(relative)) return relative;
        if (!id)
          return relative === 'assets/sample.svg' ? new URL('/sample.svg', location.href).href : '';
        // convertFileSrc applies the WebView-specific hostname / scheme transformation.
        try {
          const base = convertFileSrc('mddoc-root', 'mddoc').replace(/mddoc-root.*$/, '');
          const path = relative
            .split('/')
            .map((part) => decodeURIComponent(part))
            .join('/');
          // Encode the entire relative path so URL normalization cannot consume ../ or the document ID.
          return `${base}${encodeURIComponent(id)}/${encodeURIComponent(path)}`;
        } catch {
          return '';
        }
      },
    },
    shell: { openExternal: (url) => invoke('shell_open_external', { url }) },
    window: {
      minimize: () => window.minimize(),
      toggleMaximize: () => window.toggleMaximize(),
      requestClose: () => window.close(),
      close: () => invoke('app_close'),
      startDrag: () => window.startDragging(),
    },
    app: {
      ready: () => invoke('app_ready'),
      onOpenPaths: (callback) =>
        listen('app:open-paths', (event) => callback(event.payload as string[])),
      onCloseRequested: (callback) => listen('app:close-requested', callback),
      finishBenchmark: (report) => invoke('app_benchmark_finish', { report }),
      benchmarkCheckpoint: (stage) => invoke('app_benchmark_checkpoint', { stage }),
    },
  };
}
