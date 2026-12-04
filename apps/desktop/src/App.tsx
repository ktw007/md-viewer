import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Menu,
  PanelLeft,
  Plus,
  Minus,
  Square,
  X,
  FileText,
  FolderOpen,
  Folder,
  ChevronRight,
  Search,
  Settings as SettingsIcon,
  BookOpen,
  PenLine,
  Code,
  ArrowRight,
  Sun,
} from 'lucide-react';
import { createEditor, renderFormula } from '@md-viewer/editor';
import type { EditorHandle } from '@md-viewer/editor';
import { markdownParser, renderToHtml } from '@md-viewer/markdown';
import type { Heading } from '@md-viewer/markdown';
import { sanitizeRawHtml } from '@md-viewer/markdown/sanitize';
import type {
  DiskChange,
  Entry,
  OpenedDoc,
  Platform,
  Startup,
  Unsubscribe,
} from '@md-viewer/platform';
import { messages, t } from './i18n/zh-CN';
import { samples, welcome } from './fixtures';
import { mergeDocument, minimalChanges } from './session/merge';
import { createSerialExecutor } from './session/serial';
import { IconButton } from './shell/IconButton';
import { LeaveDialog } from './shell/LeaveDialog';
import { Palette } from './features/quick-open/Palette';
import type { PaletteItem } from './features/quick-open/Palette';
import { Settings, defaultAppearance } from './features/settings/Settings';
import type { Appearance } from './features/settings/Settings';
import { ComponentGallery } from './features/components/Gallery';
import { runBenchmark } from '@md-viewer/editor/benchmark';
import { securityViolations } from './security';
import { runNativeSmoke } from './features/lab/native-smoke';

type ViewMode = 'live' | 'source' | 'read';
interface EditorMetrics {
  line: number;
  column: number;
  position: number;
  length: number;
}
function createMetricsStore(initialLength: number) {
  let snapshot: EditorMetrics = { line: 1, column: 1, position: 0, length: initialLength };
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    setCursor(line: number, column: number, position: number) {
      if (snapshot.line === line && snapshot.column === column && snapshot.position === position)
        return;
      snapshot = { ...snapshot, line, column, position };
      emit();
    },
    setLength(length: number) {
      if (snapshot.length === length) return;
      snapshot = { ...snapshot, length };
      emit();
    },
  };
}
function findCurrentHeading(headings: readonly Heading[], position: number): string | undefined {
  let low = 0;
  let high = headings.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (headings[mid]!.from <= position) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found >= 0 ? headings[found]!.text : undefined;
}
function StatusLeft({
  store,
  headings,
}: {
  store: ReturnType<typeof createMetricsStore>;
  headings: readonly Heading[];
}) {
  const metrics = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const currentHeading = findCurrentHeading(headings, metrics.position);
  return (
    <div className="status-left">
      <span>{currentHeading ?? t('appName')}</span>
      <span>
        {metrics.length.toLocaleString()} {t('characters')}
      </span>
      <span>
        {metrics.line}:{metrics.column}
      </span>
    </div>
  );
}
export function App({ platform }: { platform: Platform }) {
  const route = new URLSearchParams(location.search);
  const prototype = route.has('prototype');
  const gallery = route.has('components');
  const lab = route.has('lab');
  const host = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorHandle | null>(null);
  const document = useRef<OpenedDoc | null>(null);
  const baseline = useRef(welcome);
  const dirty = useRef(false);
  const saving = useRef<Promise<boolean> | null>(null);
  const queuedDisk = useRef<DiskChange | null>(null);
  const leaveResolver = useRef<((allowed: boolean) => void) | null>(null);
  const runSession = useRef(createSerialExecutor()).current;
  const benchmarkActive = useRef(false);
  const forwardedPaths = useRef<string[]>([]);
  const viewMode = useRef<ViewMode>('read');
  const openRef = useRef<(path: string) => Promise<void>>(async () => {});
  const closeRef = useRef<() => Promise<void>>(async () => {});
  const diskRef = useRef<(change: DiskChange) => void>(() => {});
  const [appearance, setAppearance] = useState<Appearance>(defaultAppearance);
  const [sidebar, setSidebar] = useState(true);
  const [panel, setPanel] = useState('files');
  const [settings, setSettings] = useState(false);
  const [palette, setPalette] = useState<'files' | 'commands' | null>(null);
  const [view, setView] = useState<ViewMode>('read');
  const [present, setPresent] = useState(true);
  const [filename, setFilename] = useState(t('welcome') + '.md');
  const [status, setStatus] = useState<string>(t('unsaved'));
  const [modified, setModified] = useState(false);
  const [docInfo, setDocInfo] = useState<OpenedDoc | null>(null);
  const metricsStore = useRef(createMetricsStore(welcome.length)).current;
  const keydownRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [folder, setFolder] = useState<string | null>(
    platform.runtime === 'web' ? '/examples' : null,
  );
  const [entries, setEntries] = useState<Entry[]>([]);
  const [query, setQuery] = useState('');
  const [readHtml, setReadHtml] = useState(
    () =>
      renderToHtml(welcome, markdownParser.parse(welcome), {
        positions: true,
        sanitizeRawHtml,
        resolveUrl: (url, kind) => (kind === 'image' ? platform.assets.urlFor(null, url) : url),
      }).html,
  );
  const [banner, setBanner] = useState<string | null>(null);
  const [conflict, setConflict] = useState<DiskChange | null>(null);
  const [leave, setLeave] = useState(false);
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [benchmarkResult, setBenchmarkResult] = useState<unknown>(null);
  const [prototypeTab, setPrototypeTab] = useState(0);
  viewMode.current = view;

  const markDirty = (value: boolean) => {
    dirty.current = value;
    setModified(value);
  };
  const showError = (error: unknown) => {
    const kind = error && typeof error === 'object' && 'kind' in error ? String(error.kind) : 'io';
    setBanner(messages.errors[kind as keyof typeof messages.errors] ?? t('saveFailed'));
    setStatus(t('saveFailed'));
  };
  const changeAppearance = (value: Appearance) => setAppearance(value);
  useEffect(() => {
    const root = globalThis.document.documentElement;
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      root.dataset.theme =
        appearance.theme === 'system' ? (dark.matches ? 'ink' : 'paper') : appearance.theme;
    };
    apply();
    dark.addEventListener('change', apply);
    root.style.setProperty('--content-size', `${appearance.size}px`);
    root.style.setProperty('--content-leading', String(appearance.leading));
    root.style.setProperty('--content-measure', `${appearance.measure}px`);
    root.style.setProperty(
      '--font-content',
      appearance.serif
        ? '"Source Han Serif SC", "Source Serif 4", serif'
        : 'system-ui, "Microsoft YaHei UI", sans-serif',
    );
    editor.current?.view.requestMeasure();
    return () => dark.removeEventListener('change', apply);
  }, [appearance]);

  const renderReadHtml = (text: string, docId: string | null) =>
    renderToHtml(text, markdownParser.parse(text), {
      positions: true,
      sanitizeRawHtml,
      resolveUrl: (url, kind) => (kind === 'image' ? platform.assets.urlFor(docId, url) : url),
    }).html;

  const applyDisk = (change: DiskChange) => {
    if (!document.current || document.current.id !== change.id) return;
    if (editor.current?.isComposing() || saving.current) {
      queuedDisk.current = change;
      return;
    }
    const mine = editor.current?.getText() ?? baseline.current;
    const decision = mergeDocument(baseline.current, mine, change.text);
    if (decision.kind === 'conflict') {
      setConflict(change);
      setBanner(t('conflict'));
      setStatus(t('modified'));
      return;
    }
    if (!editor.current?.applyExternal(minimalChanges(mine, decision.text))) {
      queuedDisk.current = change;
      return;
    }
    baseline.current = change.text;
    document.current = { ...document.current, ...change };
    setDocInfo(document.current);
    markDirty(decision.text !== change.text);
    metricsStore.setLength(decision.text.length);
    setStatus(decision.text === change.text ? t('saved') : t('modified'));
    if (viewMode.current === 'read') setReadHtml(renderReadHtml(decision.text, change.id));
    if (decision.kind === 'merged') setBanner(t('externalMerged'));
  };
  diskRef.current = applyDisk;

  const save = async (force = false): Promise<boolean> => {
    if (saving.current) return saving.current;
    const current = document.current;
    const handle = editor.current;
    if (!current || !handle) {
      setBanner(t('unnamedSave'));
      return false;
    }
    if (handle.isComposing()) return false;
    const text = handle.getText();
    setStatus(t('saving'));
    const operation = (async () => {
      try {
        const outcome = await platform.docs.save(current.id, {
          text,
          baseHash: current.hash,
          force,
        });
        if (document.current?.id !== current.id) return false;
        if (outcome.kind === 'conflict') {
          const disk = {
            ...current,
            text: outcome.diskText,
            hash: outcome.diskHash,
            encoding: outcome.encoding,
            newline: outcome.newline,
          };
          queuedDisk.current = disk;
          return false;
        }
        if (outcome.kind === 'unrepresentable') {
          setBanner(t('encodingError') + outcome.firstChar);
          setStatus(t('saveFailed'));
          return false;
        }
        baseline.current = text;
        document.current = { ...current, hash: outcome.hash, mtimeMs: outcome.mtimeMs };
        setDocInfo(document.current);
        markDirty(handle.getText() !== text);
        setStatus(dirty.current ? t('modified') : t('saved'));
        setConflict(null);
        setBanner(
          !outcome.durabilityConfirmed
            ? t('durabilityUnconfirmed')
            : outcome.newlineNormalized
              ? t('normalized')
              : !outcome.atomic
                ? t('nonAtomic')
                : null,
        );
        return true;
      } catch (error) {
        showError(error);
        return false;
      }
    })();
    saving.current = operation;
    try {
      return await operation;
    } finally {
      saving.current = null;
      const pending = queuedDisk.current;
      queuedDisk.current = null;
      if (pending) diskRef.current(pending);
    }
  };
  const confirmLeave = async () => {
    if (saving.current && !(await saving.current)) return false;
    if (!dirty.current) return true;
    if (leaveResolver.current) return false;
    setLeave(true);
    return new Promise<boolean>((resolve) => {
      leaveResolver.current = resolve;
    });
  };
  const resolveLeave = (allowed: boolean) => {
    setLeave(false);
    leaveResolver.current?.(allowed);
    leaveResolver.current = null;
  };

  const open = (path: string) =>
    runSession(async () => {
      if (benchmarkActive.current) return;
      if (editor.current?.isComposing()) return;
      if (!(await confirmLeave())) return;
      try {
        const loaded = await platform.docs.open(path);
        const previous = document.current;
        if (previous && previous.id !== loaded.id) await platform.docs.close(previous.id);
        document.current = loaded;
        baseline.current = loaded.text;
        setDocInfo(loaded);
        setFilename(path.split(/[\\/]/).at(-1) ?? t('untitled'));
        setPresent(true);
        editor.current?.setText(loaded.text);
        editor.current?.setReadonly(loaded.readonly);
        if (loaded.largeFile) {
          editor.current?.setMode('source');
          setView('source');
        } else {
          editor.current?.setMode('live');
          setReadHtml(renderReadHtml(loaded.text, loaded.id));
          setView('read');
        }
        markDirty(false);
        metricsStore.setLength(loaded.text.length);
        setStatus(loaded.readonly ? t('readonly') : t('saved'));
        setBanner(null);
        setConflict(null);
        if (loaded.largeFile) editor.current?.focus();
      } catch (error) {
        showError(error);
      }
    });
  openRef.current = async (path) => {
    try {
      const listed = await platform.workspace.list(path);
      setFolder(path);
      setEntries(listed);
    } catch {
      await open(path);
    }
  };
  const pickFile = async () => {
    try {
      const path = await platform.workspace.pickFile();
      if (path) await open(path);
    } catch (error) {
      showError(error);
    }
  };
  const pickFolder = async () => {
    try {
      const path = await platform.workspace.pickFolder();
      if (path) setFolder(path);
    } catch (error) {
      showError(error);
    }
  };
  const newDocument = () =>
    runSession(async () => {
      if (benchmarkActive.current) return;
      if (editor.current?.isComposing() || !(await confirmLeave())) return;
      if (document.current) await platform.docs.close(document.current.id);
      document.current = null;
      baseline.current = '';
      editor.current?.setText('');
      editor.current?.setReadonly(false);
      editor.current?.setMode('live');
      setView('live');
      setDocInfo(null);
      setFilename(t('untitled'));
      setPresent(true);
      metricsStore.setLength(0);
      markDirty(false);
      setStatus(t('unsaved'));
      setBanner(null);
      setConflict(null);
      editor.current?.focus();
    }).catch(showError);
  const closeDocument = () =>
    runSession(async () => {
      if (benchmarkActive.current || editor.current?.isComposing()) return;
      if (await confirmLeave()) {
        if (document.current) await platform.docs.close(document.current.id);
        document.current = null;
        setPresent(false);
        setDocInfo(null);
        markDirty(false);
        setBanner(null);
      }
    }).catch(showError);
  const closeWindow = () =>
    runSession(async () => {
      if (benchmarkActive.current || editor.current?.isComposing()) return;
      if (await confirmLeave()) await platform.window.close();
    }).catch(showError);
  closeRef.current = closeWindow;
  const changeView = (next: ViewMode) => {
    if (editor.current?.isComposing()) return;
    if (docInfo?.largeFile && next !== 'source') return;
    if (next === 'read') {
      const handle = editor.current;
      const text = handle?.getText() ?? welcome;
      setReadHtml(
        renderToHtml(text, handle?.getTree() ?? markdownParser.parse(text), {
          positions: true,
          sanitizeRawHtml,
          resolveUrl: (url, kind) =>
            kind === 'image' ? platform.assets.urlFor(document.current?.id ?? null, url) : url,
        }).html,
      );
    } else editor.current?.setMode(next);
    setView(next);
    requestAnimationFrame(() => editor.current?.view.requestMeasure());
  };

  const measure = useCallback(
    async (startup?: Startup) => {
      const handle = editor.current;
      if (!handle) return;
      const native = startup?.benchmark ?? false;
      const previous = handle.getText();
      const metadata = document.current;
      const previousMode = viewMode.current;
      benchmarkActive.current = true;
      document.current = null;
      setView('live');
      setBenchmarkRunning(true);
      setBenchmarkResult(null);
      try {
        const load =
          native && !startup?.smoke
            ? async () => {
                const path = startup?.paths[0];
                if (!path || !/[\\/]m0-bench-[^\\/]+[\\/]project[\\/]performance\.md$/.test(path))
                  throw new Error('Native benchmark requires a runner-owned file fixture.');
                const loaded = await platform.docs.open(path);
                document.current = loaded;
                return loaded.text;
              }
            : undefined;
        const measured = startup?.smoke
          ? { smoke: await runNativeSmoke(platform, startup.paths, handle) }
          : { metrics: await runBenchmark(handle, welcome, 1000, 360, load) };
        const report = {
          runtime: platform.runtime,
          startup,
          readyMs: startup?.readyMs ?? 0,
          userAgent: navigator.userAgent,
          loadSource: load ? 'native-file' : 'editor-buffer',
          ...measured,
          forwardedPaths: forwardedPaths.current,
          cspViolations: securityViolations,
        };
        setBenchmarkResult(report);
        if (native) await platform.app.finishBenchmark(report);
      } catch (error) {
        const report = {
          runtime: platform.runtime,
          error: String(error),
          cspViolations: securityViolations,
        };
        setBenchmarkResult(report);
        if (native) await platform.app.finishBenchmark(report);
      } finally {
        if (!native) {
          document.current = metadata;
          handle.setText(previous);
          handle.setReadonly(metadata?.readonly ?? false);
          handle.setMode(previousMode === 'source' ? 'source' : 'live');
          setView(previousMode);
          markDirty(false);
          metricsStore.setLength(previous.length);
          setStatus(metadata ? t('saved') : t('unsaved'));
        }
        benchmarkActive.current = false;
        setBenchmarkRunning(false);
      }
    },
    [platform],
  );

  useEffect(() => {
    if (!host.current || prototype || gallery) return;
    const handle = createEditor(host.current, {
      text: welcome,
      resolveAsset: (url) => platform.assets.urlFor(document.current?.id ?? null, url),
      openLink: (url) => {
        void platform.shell.openExternal(url).catch(showError);
      },
      onChange(info) {
        if (!dirty.current) {
          dirty.current = true;
          setModified(true);
        }
        setStatus((current) => (current === t('modified') ? current : t('modified')));
        metricsStore.setLength(info.length);
      },
      onOutline: setHeadings,
      onCursor(line, column, position) {
        metricsStore.setCursor(line, column, position);
      },
      onCompositionChange(active) {
        if (!active) {
          const pending = queuedDisk.current;
          queuedDisk.current = null;
          if (pending) diskRef.current(pending);
        }
      },
    });
    editor.current = handle;
    const subscriptions: Unsubscribe[] = [];
    let disposed = false;
    void (async () => {
      for (const subscription of [
        platform.docs.onChangedOnDisk((change) => diskRef.current(change)),
        platform.docs.onRemoved((id) => {
          if (document.current?.id === id) setBanner(t('removed'));
        }),
        platform.app.onOpenPaths((paths) => {
          if (benchmarkActive.current) {
            forwardedPaths.current.push(...paths);
            return;
          }
          for (const path of paths) void openRef.current(path);
        }),
        platform.app.onCloseRequested(() => {
          void closeRef.current();
        }),
      ]) {
        const unsubscribe = await subscription;
        if (disposed) unsubscribe();
        else subscriptions.push(unsubscribe);
      }
      await new Promise(requestAnimationFrame);
      const startup = await platform.app.ready();
      if (disposed) return;
      if (startup.benchmark) {
        await measure(startup);
        return;
      }
      for (const path of startup.paths) await openRef.current(path);
    })().catch(showError);
    return () => {
      disposed = true;
      subscriptions.forEach((unsubscribe) => unsubscribe());
      handle.destroy();
      editor.current = null;
    };
  }, [platform, prototype, gallery, measure]);
  useEffect(() => {
    if (folder) void platform.workspace.list(folder).then(setEntries).catch(showError);
  }, [folder, platform]);
  useEffect(() => {
    if (view !== 'read' || !reader.current) return;
    reader.current.querySelectorAll<HTMLElement>('[data-math-source]').forEach((element) => {
      void renderFormula(
        element,
        element.dataset.mathSource ?? '',
        element.dataset.mathDisplay === 'true',
      );
    });
  }, [readHtml, view]);

  const commands: PaletteItem[] = [
    {
      id: 'file.open',
      title: t('openFile'),
      shortcut: 'Ctrl+O',
      run: () => {
        void pickFile();
      },
    },
    {
      id: 'workspace.open',
      title: t('openFolder'),
      shortcut: 'Ctrl+Shift+O',
      run: () => {
        void pickFolder();
      },
    },
    {
      id: 'file.new',
      title: t('newDocument'),
      shortcut: 'Ctrl+N',
      run: () => {
        void newDocument();
      },
    },
    {
      id: 'file.save',
      title: t('save'),
      shortcut: 'Ctrl+S',
      run: () => {
        void save();
      },
    },
    { id: 'view.live', title: t('live'), run: () => changeView('live') },
    { id: 'view.source', title: t('source'), shortcut: 'Ctrl+/', run: () => changeView('source') },
    { id: 'view.read', title: t('read'), shortcut: 'Ctrl+E', run: () => changeView('read') },
    {
      id: 'view.sidebar',
      title: t('sidebar'),
      shortcut: 'Ctrl+\\',
      run: () => setSidebar(!sidebar),
    },
    { id: 'app.settings', title: t('settings'), run: () => setSettings(true) },
    ...(['paper', 'ink', 'mist', 'system'] as const).map((theme) => ({
      id: `theme.${theme}`,
      title: `${t('theme')} · ${t(theme)}`,
      run: () => changeAppearance({ ...appearance, theme }),
    })),
  ];
  keydownRef.current = (event: KeyboardEvent) => {
    if (benchmarkRunning || editor.current?.isComposing()) return;
    if (
      event.key === 'Escape' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      if (palette || settings || leave) return;
      if (host.current?.querySelector('.cm-search')) return;
      if (view !== 'read' && !docInfo?.largeFile) {
        event.preventDefault();
        changeView('read');
      }
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    let action: (() => void) | undefined;
    if (key === 's')
      action = () => {
        void save();
      };
    if (key === 'o')
      action = event.shiftKey
        ? () => {
            void pickFolder();
          }
        : () => {
            void pickFile();
          };
    if (key === 'n')
      action = () => {
        void newDocument();
      };
    if (key === 'p') action = () => setPalette(event.shiftKey ? 'commands' : 'files');
    if (key === '/') action = () => changeView(view === 'source' ? 'live' : 'source');
    if (key === 'e') action = () => changeView(view === 'read' ? 'live' : 'read');
    if (key === '\\') action = () => setSidebar(!sidebar);
    if (key === 'f') action = () => editor.current?.search();
    if (action) {
      event.preventDefault();
      action();
    }
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keydownRef.current(event);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const searchResults: number[] = [];
  if (sidebar && panel === 'search' && query && editor.current) {
    const text = editor.current.getText();
    let from = 0;
    while (searchResults.length < 20) {
      const found = text.indexOf(query, from);
      if (found < 0) break;
      searchResults.push(found);
      from = found + query.length;
    }
  }
  const prototypeDoc = useMemo(
    () =>
      prototype
        ? renderToHtml(welcome, markdownParser.parse(welcome), {
            resolveUrl: (url, kind) => (kind === 'image' ? '/sample.svg' : url),
          })
        : null,
    [prototype],
  );

  return (
    <div className="application">
      <header
        className="titlebar"
        onMouseDown={(event) => {
          if (
            event.button !== 0 ||
            (event.target as HTMLElement).closest('button,input,select,[role="menuitem"]')
          )
            return;
          if (event.detail === 2) void platform.window.toggleMaximize();
          else void platform.window.startDrag();
        }}
      >
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <IconButton icon={Menu} label={t('menu')} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="dropdown-menu" sideOffset={4}>
              {commands.slice(0, 4).map((command) => (
                <DropdownMenu.Item key={command.id} onSelect={command.run}>
                  <span>{command.title}</span>
                  <kbd>{command.shortcut}</kbd>
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={() => setPalette('commands')}>
                {t('commandPalette')}
                <kbd>Ctrl+Shift+P</kbd>
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => setSettings(true)}>
                {t('settings')}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <IconButton icon={PanelLeft} label={t('sidebar')} onClick={() => setSidebar(!sidebar)} />
        <div className="document-tabs" role="tablist" aria-label={t('files')}>
          {present && (
            <div
              className="document-tab active"
              role="tab"
              aria-selected={!prototype || prototypeTab === 0}
              onClick={() => setPrototypeTab(0)}
            >
              <FileText size={15} strokeWidth={1.5} />
              <span>{prototype ? t('notes') : filename}</span>
              {modified && <i className="dirty-dot" aria-label={t('modified')} />}
              <IconButton
                icon={X}
                label={t('closeDocument')}
                onClick={() => {
                  void closeDocument();
                }}
              />
            </div>
          )}
          {prototype && (
            <button
              role="tab"
              aria-selected={prototypeTab === 1}
              className={`document-tab ${prototypeTab === 1 ? 'active' : ''}`}
              onClick={() => {
                setPrototypeTab(1);
                setPresent(true);
              }}
            >
              <FileText size={15} strokeWidth={1.5} />
              <span>{t('welcome')}.md</span>
            </button>
          )}
          <IconButton
            icon={Plus}
            label={t('newDocument')}
            onClick={() => {
              void newDocument();
            }}
          />
        </div>
        <div className="titlebar-drag" data-tauri-drag-region />
        <div className="window-controls">
          <IconButton
            icon={Minus}
            label={t('minimize')}
            onClick={() => {
              void platform.window.minimize();
            }}
          />
          <IconButton
            icon={Square}
            label={t('maximize')}
            onClick={() => {
              void platform.window.toggleMaximize();
            }}
          />
          <IconButton
            icon={X}
            label={t('close')}
            className="window-close"
            onClick={() => {
              void closeWindow();
            }}
          />
        </div>
      </header>
      <div className="workspace">
        {sidebar && (
          <aside className="sidebar">
            <Tabs.Root value={panel} onValueChange={setPanel}>
              <Tabs.List className="sidebar-tabs" aria-label={t('sidebar')}>
                {(['files', 'outline', 'search'] as const).map((key) => (
                  <Tabs.Trigger key={key} value={key}>
                    {t(key)}
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
              <Tabs.Content value="files" className="sidebar-panel">
                <div className="panel-heading">
                  <span>{folder ? t('examples') : t('files')}</span>
                  <IconButton
                    icon={FolderOpen}
                    label={t('openFolder')}
                    onClick={() => {
                      void pickFolder();
                    }}
                  />
                </div>
                {!folder && (
                  <div className="empty-state">
                    <p>{t('noFolder')}</p>
                    <button
                      className="button"
                      onClick={() => {
                        void pickFolder();
                      }}
                    >
                      {t('openFolder')}
                    </button>
                  </div>
                )}
                {entries.map((entry) => (
                  <button
                    key={entry.path}
                    className={`tree-item ${filename === entry.name ? 'selected' : ''}`}
                    onClick={() => {
                      if (entry.kind === 'folder') setFolder(entry.path);
                      else if (entry.kind === 'file') void open(entry.path);
                    }}
                  >
                    <ChevronRight
                      size={13}
                      className={entry.kind === 'folder' ? '' : 'invisible'}
                    />
                    {entry.kind === 'folder' ? (
                      <Folder size={16} strokeWidth={1.5} />
                    ) : (
                      <FileText size={16} strokeWidth={1.5} />
                    )}
                    <span>{entry.name}</span>
                  </button>
                ))}
              </Tabs.Content>
              <Tabs.Content value="outline" className="sidebar-panel">
                <div className="panel-heading">{t('outline')}</div>
                {(prototype ? (prototypeDoc?.headings ?? []) : headings).map((heading) => (
                  <button
                    key={heading.from}
                    className="outline-item"
                    style={{ paddingLeft: `${12 + (heading.level - 1) * 12}px` }}
                    onClick={() => {
                      if (view === 'read' || prototype) {
                        globalThis.document.getElementById(heading.id)?.scrollIntoView();
                      } else {
                        editor.current?.scrollToPos(heading.from);
                      }
                    }}
                  >
                    {heading.text}
                  </button>
                ))}
                {!headings.length && !prototype && <p className="empty-state">{t('noOutline')}</p>}
              </Tabs.Content>
              <Tabs.Content value="search" className="sidebar-panel">
                <div className="sidebar-search">
                  <Search size={15} />
                  <input
                    value={query}
                    aria-label={t('searchPlaceholder')}
                    placeholder={t('searchPlaceholder')}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </div>
                {searchResults.map((position) => (
                  <button
                    key={position}
                    className="tree-item"
                    onClick={() => editor.current?.scrollToPos(position)}
                  >
                    <FileText size={15} />
                    <span>{query}</span>
                  </button>
                ))}
                {query && !searchResults.length && <p className="empty-state">{t('noResults')}</p>}
              </Tabs.Content>
            </Tabs.Root>
            <div className="sidebar-bottom">
              <IconButton
                icon={SettingsIcon}
                label={t('settings')}
                onClick={() => setSettings(true)}
              />
              <IconButton
                icon={Sun}
                label={t('theme')}
                onClick={() =>
                  changeAppearance({
                    ...appearance,
                    theme: appearance.theme === 'ink' ? 'paper' : 'ink',
                  })
                }
              />
              <span>{t('appName')}</span>
            </div>
          </aside>
        )}
        <main className="document-area">
          {!prototype && !gallery && (
            <div
              ref={host}
              className={`editor-host ${view === 'read' || !present ? 'hidden' : ''}`}
            />
          )}
          {banner && (
            <div className="banner" role="status">
              <span>{banner}</span>
              {conflict && (
                <>
                  <button
                    onClick={() => {
                      void save(true);
                    }}
                  >
                    {t('keepMine')}
                  </button>
                  <button
                    onClick={() => {
                      const mine = editor.current?.getText() ?? '';
                      if (editor.current?.applyExternal(minimalChanges(mine, conflict.text))) {
                        baseline.current = conflict.text;
                        document.current = document.current
                          ? { ...document.current, ...conflict }
                          : null;
                        setDocInfo(document.current);
                        markDirty(false);
                        metricsStore.setLength(conflict.text.length);
                        setStatus(t('saved'));
                        setConflict(null);
                        setBanner(null);
                      }
                    }}
                  >
                    {t('useDisk')}
                  </button>
                </>
              )}
              <IconButton icon={X} label={t('close')} onClick={() => setBanner(null)} />
            </div>
          )}
          {lab && (
            <div className="lab-toolbar">
              <strong>{t('labTitle')}</strong>
              <button
                className="button"
                disabled={benchmarkRunning || modified}
                onClick={() => {
                  void measure();
                }}
              >
                {t(benchmarkRunning ? 'runningBenchmark' : 'runBenchmark')}
              </button>
              <a href="?prototype=1">{t('viewPrototype')}</a>
              <a href="?components=1">{t('viewComponents')}</a>
            </div>
          )}
          {!present ? (
            <div className="welcome-page">
              <span className="welcome-brand">md-viewer</span>
              <h1>{t('welcomeHeading')}</h1>
              <p>{t('welcomeDescription')}</p>
              <div className="welcome-actions">
                <button
                  onClick={() => {
                    void newDocument();
                  }}
                >
                  <PenLine size={18} />
                  <span>{t('newDocument')}</span>
                  <kbd>Ctrl+N</kbd>
                </button>
                <button
                  onClick={() => {
                    void pickFile();
                  }}
                >
                  <FileText size={18} />
                  <span>{t(platform.runtime === 'web' ? 'openSample' : 'openFile')}</span>
                  <kbd>Ctrl+O</kbd>
                </button>
                <button
                  onClick={() => {
                    void pickFolder();
                  }}
                >
                  <FolderOpen size={18} />
                  <span>{t('openFolder')}</span>
                  <kbd>Ctrl+Shift+O</kbd>
                </button>
              </div>
              <h2>{t('recent')}</h2>
              {(platform.runtime === 'web' ? Object.keys(samples) : []).map((path) => (
                <button
                  key={path}
                  className="recent-item"
                  onClick={() => {
                    void open(path);
                  }}
                >
                  <FileText size={16} />
                  {path.split('/').at(-1)}
                  <ArrowRight size={15} />
                </button>
              ))}
            </div>
          ) : gallery ? (
            <ComponentGallery />
          ) : prototype ? (
            <div className="reading-pane">
              <article
                className="content"
                dangerouslySetInnerHTML={{ __html: prototypeDoc?.html ?? '' }}
              />
            </div>
          ) : (
            <>
              {view === 'read' && (
                <div
                  className="reading-pane"
                  ref={reader}
                  onClick={(event) => {
                    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
                    if (!link) return;
                    event.preventDefault();
                    const href = link.getAttribute('href') ?? '';
                    if (href.startsWith('#')) {
                      try {
                        globalThis.document
                          .getElementById(decodeURIComponent(href.slice(1)))
                          ?.scrollIntoView();
                      } catch (error) {
                        showError(error);
                      }
                    } else void platform.shell.openExternal(href).catch(showError);
                  }}
                  onDoubleClick={(event) => {
                    const block = (event.target as HTMLElement).closest<HTMLElement>('[data-pos]');
                    changeView('live');
                    requestAnimationFrame(() => {
                      if (block)
                        editor.current?.scrollToPos(Number(block.dataset.pos?.split('-')[0] ?? 0));
                      else editor.current?.focus();
                    });
                  }}
                >
                  <article className="content" dangerouslySetInnerHTML={{ __html: readHtml }} />
                </div>
              )}
            </>
          )}
          {lab && benchmarkResult !== null && (
            <pre className="benchmark-result" data-testid="benchmark-result">
              {JSON.stringify(benchmarkResult, null, 2)}
            </pre>
          )}
        </main>
      </div>
      <footer className="statusbar">
        <StatusLeft store={metricsStore} headings={headings} />
        <div className="status-right">
          <span>
            {docInfo?.encoding.kind === 'legacy'
              ? docInfo.encoding.name
              : (
                  {
                    utf8: 'UTF-8',
                    'utf8-bom': 'UTF-8 BOM',
                    'utf16-le': 'UTF-16 LE',
                    'utf16-be': 'UTF-16 BE',
                  } as const
                )[docInfo?.encoding.kind ?? 'utf8']}
            {docInfo?.confidence === 'guessed' ? '?' : ''}
          </span>
          <span>
            {docInfo?.newline.kind === 'cr-lf'
              ? 'CRLF'
              : docInfo?.newline.kind === 'mixed'
                ? 'MIXED'
                : 'LF'}
          </span>
          <label className="view-select">
            <span className="sr-only">{t('mode')}</span>
            {view === 'live' ? (
              <PenLine size={13} />
            ) : view === 'source' ? (
              <Code size={13} />
            ) : (
              <BookOpen size={13} />
            )}
            <select
              aria-label={t('mode')}
              value={view}
              onChange={(event) => changeView(event.target.value as ViewMode)}
            >
              <option value="live">{t('live')}</option>
              <option value="source">{t('source')}</option>
              <option value="read">{t('read')}</option>
            </select>
          </label>
          <span className={modified ? 'modified-status' : ''} data-testid="save-status">
            {status}
          </span>
          <IconButton icon={SettingsIcon} label={t('settings')} onClick={() => setSettings(true)} />
        </div>
      </footer>
      <Settings
        open={settings}
        onOpenChange={setSettings}
        value={appearance}
        onChange={changeAppearance}
      />
      <Palette
        mode={palette}
        items={
          palette === 'files'
            ? entries
                .filter((entry) => entry.kind === 'file')
                .map((entry) => ({
                  id: entry.path,
                  title: entry.name,
                  run: () => {
                    void open(entry.path);
                  },
                }))
            : commands
        }
        onClose={() => setPalette(null)}
      />
      <LeaveDialog
        open={leave}
        onCancel={() => resolveLeave(false)}
        onDiscard={() => resolveLeave(true)}
        onSave={() => {
          void save().then((saved) => {
            if (saved && !dirty.current) resolveLeave(true);
          });
        }}
      />
    </div>
  );
}
