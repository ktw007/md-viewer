import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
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
  ArrowUp,
  Sun,
} from 'lucide-react';
import { createCopyButton, createEditor, extractTableText, renderFormula } from '@md-viewer/editor';
import type { EditorHandle, SelectionInfo } from '@md-viewer/editor';
import {
  escapeHtml,
  getDocumentStats,
  highlightCodeToHtml,
  markdownParser,
  parseFrontmatter,
  renderToHtml,
} from '@md-viewer/markdown';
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
import { FormatToolbar } from './shell/FormatToolbar';
import {
  exportStandaloneHtml,
  loadRecentFiles,
  loadSidebarWidth,
  persistSidebarWidth,
  pushRecentFile,
} from './shell/storage';
import type { RecentFile } from './shell/storage';
import { Palette } from './features/quick-open/Palette';
import type { PaletteItem } from './features/quick-open/Palette';
import { Settings, loadAppearance, persistAppearance } from './features/settings/Settings';
import type { Appearance } from './features/settings/Settings';
import { ComponentGallery } from './features/components/Gallery';
import { runBenchmark } from '@md-viewer/editor/benchmark';
import { securityViolations } from './security';
import { runNativeSmoke } from './features/lab/native-smoke';

type ViewMode = 'live' | 'source' | 'read';

interface TabRecord {
  tabId: string;
  doc: OpenedDoc | null;
  filename: string;
  text: string;
  baseline: string;
  dirty: boolean;
  status: string;
  view: ViewMode;
  cursorPos: number;
  scrollTop: number;
  isInitialWelcome?: boolean;
}

interface SearchMatch {
  pos: number;
  end: number;
  line: number;
  before: string;
  match: string;
  after: string;
}

interface EditorMetrics {
  line: number;
  column: number;
  position: number;
  words: number;
  minutes: number;
  selectedLength: number;
}

function createMetricsStore(initialText: string) {
  const initialStats = getDocumentStats(initialText);
  let snapshot: EditorMetrics = {
    line: 1,
    column: 1,
    position: 0,
    words: initialStats.words,
    minutes: initialStats.minutes,
    selectedLength: 0,
  };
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
    setTextStats(text: string) {
      const stats = getDocumentStats(text);
      if (snapshot.words === stats.words && snapshot.minutes === stats.minutes) return;
      snapshot = { ...snapshot, words: stats.words, minutes: stats.minutes };
      emit();
    },
    setSelectedLength(selectedLength: number) {
      if (snapshot.selectedLength === selectedLength) return;
      snapshot = { ...snapshot, selectedLength };
      emit();
    },
  };
}

function findCurrentHeading(headings: readonly Heading[], position: number): Heading | undefined {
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
  return found >= 0 ? headings[found] : undefined;
}

function StatusLeft({
  store,
  headings,
}: {
  store: ReturnType<typeof createMetricsStore>;
  headings: readonly Heading[];
}) {
  const metrics = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const currentHeading = findCurrentHeading(headings, metrics.position)?.text;
  return (
    <div className="status-left">
      <span>{currentHeading ?? t('appName')}</span>
      <span>
        {metrics.words.toLocaleString()} {t('words')}
        {metrics.minutes > 0
          ? ` · ${t('readTimePrefix')}${metrics.minutes}${t('readTimeSuffix')}`
          : ''}
      </span>
      {metrics.selectedLength > 0 && (
        <span>
          {t('selectedChars')} {metrics.selectedLength}
        </span>
      )}
      <span>
        {metrics.line}:{metrics.column}
      </span>
    </div>
  );
}

interface CaretPositionLike {
  offsetNode: Node;
  offset: number;
}
type DocumentWithCaret = Document & {
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
  caretPositionFromPoint?: (x: number, y: number) => CaretPositionLike | null;
};

function caretPointFromCoords(x: number, y: number): { node: Node; offset: number } | null {
  const doc = globalThis.document as DocumentWithCaret;
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) return { node: pos.offsetNode, offset: pos.offset };
  }
  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}

function extractReadableText(root: HTMLElement): string {
  const blocks = new Set([
    'P',
    'DIV',
    'LI',
    'BLOCKQUOTE',
    'PRE',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
  ]);
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (!(node instanceof Element)) return '';
    if (node.classList.contains('copy-block-button') || node.classList.contains('callout-title'))
      return '';
    if (node.tagName === 'BR') return '\n';
    let out = '';
    for (let child = node.firstChild; child; child = child.nextSibling) {
      const part = walk(child);
      if (!part) continue;
      if (out && child instanceof Element && blocks.has(child.tagName) && !out.endsWith('\n\n')) {
        out += out.endsWith('\n') ? '\n' : '\n\n';
      }
      out += part;
    }
    return out;
  };
  return walk(root).trim();
}

function textBeforeCaret(container: Element, node: Node, offset: number): string | null {
  if (!container.contains(node)) return null;
  const range = globalThis.document.createRange();
  range.selectNodeContents(container);
  try {
    range.setEnd(node, offset);
  } catch {
    return null;
  }
  const fragment = range.cloneContents();
  fragment
    .querySelectorAll('.copy-block-button, .callout-title')
    .forEach((element) => element.remove());
  return fragment.textContent ?? '';
}

function resolveClickPosition(
  event: ReactMouseEvent<HTMLDivElement>,
  docText: string,
): number | null {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return null;
  const cell = target.closest<HTMLElement>('[data-cell-pos]');
  const block = target.closest<HTMLElement>('[data-pos]');
  if (!cell && !block) return null;

  const caret = caretPointFromCoords(event.clientX, event.clientY);

  if (cell) {
    const cellFrom = Number(cell.dataset.cellPos ?? 0);
    if (!Number.isFinite(cellFrom)) return null;
    if (caret) {
      const before = textBeforeCaret(cell, caret.node, caret.offset);
      if (before !== null) {
        const lineEnd = docText.indexOf('\n', cellFrom);
        const sliceEnd = lineEnd >= 0 ? lineEnd : docText.length;
        const raw = docText.slice(cellFrom, sliceEnd);
        const snippet = before.trim().slice(-8);
        if (snippet) {
          const hit = raw.indexOf(snippet);
          if (hit >= 0) return cellFrom + hit + snippet.length;
        }
        return Math.min(sliceEnd, cellFrom + before.length);
      }
    }
    return cellFrom;
  }

  const [rawFrom, rawTo] = (block?.dataset.pos ?? '').split('-').map(Number);
  if (rawFrom === undefined || !Number.isFinite(rawFrom)) return null;
  const from = Math.max(0, Math.min(docText.length, rawFrom));
  const to =
    rawTo !== undefined && Number.isFinite(rawTo)
      ? Math.max(from, Math.min(docText.length, rawTo))
      : docText.length;
  const raw = docText.slice(from, to);

  if (block?.tagName === 'PRE') {
    const codeEl = block.querySelector('code') ?? block;
    const isFenced = /^[ \t]*(?:`{3,}|~{3,})/.test(raw);
    const firstNewline = isFenced ? raw.indexOf('\n') : -1;
    const bodyStart = firstNewline >= 0 ? from + firstNewline + 1 : from;
    if (caret) {
      const before = textBeforeCaret(codeEl, caret.node, caret.offset);
      if (before !== null) {
        if (isFenced) {
          return Math.min(to, bodyStart + before.length);
        }
        const clickedLines = before.split('\n');
        const rawLines = raw.split('\n');
        const lineIdx = Math.min(clickedLines.length - 1, Math.max(0, rawLines.length - 1));
        let pos = from;
        for (let i = 0; i < lineIdx; i++) pos += (rawLines[i]?.length ?? 0) + 1;
        const rawLine = rawLines[lineIdx] ?? '';
        const indent = rawLine.length - rawLine.replace(/^(?: {1,4}|\t)/, '').length;
        return Math.min(to, pos + indent + (clickedLines[lineIdx]?.length ?? 0));
      }
    }
    return bodyStart;
  }

  if (block && caret) {
    const before = textBeforeCaret(block, caret.node, caret.offset);
    if (before !== null) {
      const totalVisible = extractReadableText(block).length || 1;
      const ratio = Math.max(0, Math.min(1, before.length / totalVisible));
      const approx = Math.round(ratio * raw.length);
      const snippet = before.slice(-10).trim();
      if (snippet.length >= 2) {
        let best = -1;
        let bestDist = Infinity;
        let searchFrom = 0;
        while (searchFrom < raw.length) {
          const idx = raw.indexOf(snippet, searchFrom);
          if (idx < 0) break;
          const candidate = idx + snippet.length;
          const dist = Math.abs(candidate - approx);
          if (dist < bestDist) {
            bestDist = dist;
            best = candidate;
          }
          searchFrom = idx + 1;
        }
        if (best >= 0) return from + best;
      }
      if (before.length > 0) return Math.min(to, from + approx);
    }
  }

  const leadingMarker =
    /^(?:#{1,6}[ \t]+|(?:[ \t]*>[ \t]?)+|[ \t]*(?:[*+-]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/.exec(
      raw,
    );
  return leadingMarker ? Math.min(to, from + leadingMarker[0].length) : from;
}

function parentPathOf(path: string): string | null {
  const normalized = path.replace(/[\\/]+$/, '');
  const idx = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  if (idx <= 0) return null;
  const parent = normalized.slice(0, idx);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}

function calloutLabelFor(kind: string): string {
  switch (kind) {
    case 'tip':
      return t('calloutTip');
    case 'important':
      return t('calloutImportant');
    case 'warning':
      return t('calloutWarning');
    case 'caution':
      return t('calloutCaution');
    default:
      return t('calloutNote');
  }
}

function buildReadDocumentHtml(
  text: string,
  docId: string | null,
  platform: Platform,
  existingTree?: ReturnType<typeof markdownParser.parse>,
): string {
  const fm = parseFrontmatter(text);
  let frontmatterHtml = '';
  let renderText = text;
  let tree = existingTree;
  if (fm) {
    const rows = fm.entries
      .map(
        (entry) =>
          `<dt class="frontmatter-key">${escapeHtml(entry.key)}</dt><dd class="frontmatter-value">${escapeHtml(entry.value)}</dd>`,
      )
      .join('');
    frontmatterHtml = `<details class="frontmatter-card" open><summary>${escapeHtml(t('frontmatter'))}</summary><dl class="frontmatter-grid">${rows}</dl></details>\n`;
    // Mask frontmatter with same-length blank lines so all downstream data-pos offsets stay exact.
    renderText = text.slice(0, fm.bodyFrom).replace(/[^\n]/g, ' ') + text.slice(fm.bodyFrom);
    tree = markdownParser.parse(renderText);
  }
  const body = renderToHtml(renderText, tree ?? markdownParser.parse(renderText), {
    positions: true,
    sanitizeRawHtml,
    resolveUrl: (url, kind) => (kind === 'image' ? platform.assets.urlFor(docId, url) : url),
  }).html;
  return frontmatterHtml + body;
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
  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const nextTabId = useRef(2);
  const runSession = useRef(createSerialExecutor()).current;
  const benchmarkActive = useRef(false);
  const forwardedPaths = useRef<string[]>([]);
  const viewMode = useRef<ViewMode>('read');
  const openRef = useRef<(path: string) => Promise<void>>(async () => {});
  const closeRef = useRef<() => Promise<void>>(async () => {});
  const diskRef = useRef<(change: DiskChange) => void>(() => {});
  const autoSaveEnabledRef = useRef(false);
  const saveRef = useRef<(force?: boolean) => Promise<boolean>>(async () => false);

  const [appearance, setAppearance] = useState<Appearance>(() => loadAppearance());
  const [sidebar, setSidebar] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => loadSidebarWidth());
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [panel, setPanel] = useState('files');
  const [settings, setSettings] = useState(false);
  const [palette, setPalette] = useState<'files' | 'commands' | null>(null);
  const [tabs, setTabs] = useState<TabRecord[]>([
    {
      tabId: 'tab-1',
      doc: null,
      filename: t('welcome') + '.md',
      text: welcome,
      baseline: welcome,
      dirty: false,
      status: t('unsaved'),
      view: 'read',
      cursorPos: 0,
      scrollTop: 0,
      isInitialWelcome: true,
    },
  ]);
  const [activeTabId, setActiveTabId] = useState<string | null>('tab-1');
  const tabsRef = useRef(tabs);
  const activeTabIdRef = useRef(activeTabId);
  tabsRef.current = tabs;
  activeTabIdRef.current = activeTabId;

  const [view, setView] = useState<ViewMode>('read');
  const [present, setPresent] = useState(true);
  const [filename, setFilename] = useState(t('welcome') + '.md');
  const [status, setStatus] = useState<string>(t('unsaved'));
  const [modified, setModified] = useState(false);
  const [docInfo, setDocInfo] = useState<OpenedDoc | null>(null);
  const metricsStore = useRef(createMetricsStore(welcome)).current;
  const keydownRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [selection, setSelection] = useState<SelectionInfo>({ empty: true, length: 0, rect: null });
  const [lightbox, setLightbox] = useState<{ src: string; caption: string } | null>(null);
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>(() => loadRecentFiles());
  const [folder, setFolder] = useState<string | null>(
    platform.runtime === 'web' ? '/examples' : null,
  );
  const [entries, setEntries] = useState<Entry[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Record<string, Entry[]>>({});
  const [query, setQuery] = useState('');
  const [readHtml, setReadHtml] = useState(() => buildReadDocumentHtml(welcome, null, platform));
  const [banner, setBanner] = useState<string | null>(null);
  const [conflict, setConflict] = useState<DiskChange | null>(null);
  const [leave, setLeave] = useState(false);
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [benchmarkResult, setBenchmarkResult] = useState<unknown>(null);
  const [prototypeTab, setPrototypeTab] = useState(0);
  viewMode.current = view;
  autoSaveEnabledRef.current = appearance.autoSave;

  const updateActiveTabMeta = useCallback((patch: Partial<TabRecord>) => {
    const id = activeTabIdRef.current;
    if (!id) return;
    setTabs((prev) => prev.map((tab) => (tab.tabId === id ? { ...tab, ...patch } : tab)));
  }, []);

  const snapshotActiveTab = useCallback((): TabRecord[] => {
    const id = activeTabIdRef.current;
    if (!id) return tabsRef.current;
    const currentText = editor.current?.getText() ?? baseline.current;
    const currentScroll =
      viewMode.current === 'read'
        ? (reader.current?.scrollTop ?? 0)
        : (editor.current?.getScrollTop() ?? 0);
    const currentCursor = editor.current?.getCursorPos() ?? 0;
    const updated = tabsRef.current.map((tab) =>
      tab.tabId === id
        ? {
            ...tab,
            doc: document.current,
            filename,
            text: currentText,
            baseline: baseline.current,
            dirty: dirty.current,
            status,
            view: viewMode.current,
            cursorPos: currentCursor,
            scrollTop: currentScroll,
          }
        : tab,
    );
    tabsRef.current = updated;
    setTabs(updated);
    return updated;
  }, [filename, status]);

  const markDirty = (value: boolean) => {
    dirty.current = value;
    setModified(value);
    updateActiveTabMeta({ dirty: value });
  };
  const showError = (error: unknown) => {
    const kind = error && typeof error === 'object' && 'kind' in error ? String(error.kind) : 'io';
    setBanner(messages.errors[kind as keyof typeof messages.errors] ?? t('saveFailed'));
    setStatus(t('saveFailed'));
  };
  const changeAppearance = (value: Appearance) => {
    setAppearance(value);
    persistAppearance(value);
  };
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
      appearance.font === 'serif'
        ? 'var(--font-content-serif)'
        : appearance.font === 'mono'
          ? 'var(--font-content-mono)'
          : 'var(--font-content-sans)',
    );
    root.dataset.font = appearance.font;
    editor.current?.setFocusMode(appearance.focusMode);
    editor.current?.setTypewriter(appearance.typewriter);
    editor.current?.view.requestMeasure();
    return () => dark.removeEventListener('change', apply);
  }, [appearance]);

  const renderReadHtml = (
    text: string,
    docId: string | null,
    existingTree?: ReturnType<typeof markdownParser.parse>,
  ) => buildReadDocumentHtml(text, docId, platform, existingTree);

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
    metricsStore.setTextStats(decision.text);
    const nextStatus = decision.text === change.text ? t('saved') : t('modified');
    setStatus(nextStatus);
    updateActiveTabMeta({
      doc: document.current,
      baseline: change.text,
      text: decision.text,
      status: nextStatus,
    });
    if (viewMode.current === 'read') setReadHtml(renderReadHtml(decision.text, change.id));
    if (decision.kind === 'merged') setBanner(t('externalMerged'));
  };
  diskRef.current = applyDisk;

  const saveAs = async (): Promise<boolean> => {
    if (saving.current) return saving.current;
    const handle = editor.current;
    if (!handle || handle.isComposing()) return false;
    const text = handle.getText();
    setStatus(t('saving'));
    const operation = (async () => {
      try {
        const saved = await platform.docs.saveAs(text, filename);
        if (!saved) {
          setStatus(dirty.current ? t('modified') : document.current ? t('saved') : t('unsaved'));
          return false;
        }
        const previous = document.current;
        if (previous && previous.id !== saved.id) {
          const stillUsed = tabsRef.current.some(
            (tab) => tab.tabId !== activeTabIdRef.current && tab.doc?.id === previous.id,
          );
          if (!stillUsed) await platform.docs.close(previous.id);
        }
        document.current = saved;
        baseline.current = text;
        const nextName = saved.path.split(/[\\/]/).at(-1) ?? filename;
        setDocInfo(saved);
        setFilename(nextName);
        markDirty(handle.getText() !== text);
        const nextStatus = dirty.current ? t('modified') : t('saved');
        setStatus(nextStatus);
        setConflict(null);
        setBanner(null);
        setRecentFiles(pushRecentFile(saved.path));
        updateActiveTabMeta({
          doc: saved,
          filename: nextName,
          baseline: text,
          text,
          dirty: dirty.current,
          status: nextStatus,
          isInitialWelcome: false,
        });
        if (folder) {
          void platform.workspace
            .list(folder)
            .then(setEntries)
            .catch(() => {});
        }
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
    }
  };

  const save = async (force = false): Promise<boolean> => {
    if (saving.current) return saving.current;
    const current = document.current;
    const handle = editor.current;
    if (!handle) return false;
    if (!current) return saveAs();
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
        const nextStatus = dirty.current ? t('modified') : t('saved');
        setStatus(nextStatus);
        updateActiveTabMeta({
          doc: document.current,
          baseline: text,
          text,
          status: nextStatus,
        });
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
  saveRef.current = save;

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

  const activateTab = (tab: TabRecord) => {
    clearTimeout(autoSaveTimer.current);
    document.current = tab.doc;
    baseline.current = tab.baseline;
    dirty.current = tab.dirty;
    setActiveTabId(tab.tabId);
    setDocInfo(tab.doc);
    setFilename(tab.filename);
    setModified(tab.dirty);
    setStatus(tab.status);
    setPresent(true);
    setBanner(null);
    setConflict(null);
    setSelection({ empty: true, length: 0, rect: null });
    editor.current?.setText(tab.text);
    editor.current?.setReadonly(tab.doc?.readonly ?? false);
    editor.current?.setMode(tab.view === 'source' ? 'source' : 'live');
    if (tab.view === 'read') {
      setReadHtml(renderReadHtml(tab.text, tab.doc?.id ?? null));
    }
    setView(tab.view);
    metricsStore.setTextStats(tab.text);
    requestAnimationFrame(() => {
      if (tab.view === 'read') {
        if (reader.current) reader.current.scrollTop = tab.scrollTop;
      } else {
        editor.current?.setCursorPos(tab.cursorPos);
        editor.current?.setScrollTop(tab.scrollTop);
        editor.current?.view.requestMeasure();
        editor.current?.focus();
      }
    });
  };

  const switchTab = (tabId: string) =>
    runSession(async () => {
      if (benchmarkActive.current || editor.current?.isComposing()) return;
      if (tabId === activeTabIdRef.current) return;
      const updated = snapshotActiveTab();
      const target = updated.find((tab) => tab.tabId === tabId);
      if (target) activateTab(target);
    });

  const open = (path: string) =>
    runSession(async () => {
      if (benchmarkActive.current) return;
      if (editor.current?.isComposing()) return;
      const currentTabs = snapshotActiveTab();
      const existing = currentTabs.find((tab) => tab.doc?.path === path);
      if (existing) {
        if (existing.tabId !== activeTabIdRef.current) activateTab(existing);
        return;
      }
      try {
        const loaded = await platform.docs.open(path);
        const tabView: ViewMode = loaded.largeFile ? 'source' : 'read';
        const nextTab: TabRecord = {
          tabId: `tab-${nextTabId.current++}`,
          doc: loaded,
          filename: path.split(/[\\/]/).at(-1) ?? t('untitled'),
          text: loaded.text,
          baseline: loaded.text,
          dirty: false,
          status: loaded.readonly ? t('readonly') : t('saved'),
          view: tabView,
          cursorPos: 0,
          scrollTop: 0,
        };
        const activeTab = currentTabs.find((tab) => tab.tabId === activeTabIdRef.current);
        const replaceWelcome = Boolean(activeTab?.isInitialWelcome && !activeTab.dirty);
        const nextTabs = replaceWelcome
          ? currentTabs.map((tab) => (tab.tabId === activeTab?.tabId ? nextTab : tab))
          : [...currentTabs, nextTab];
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
        setRecentFiles(pushRecentFile(path));
        activateTab(nextTab);
      } catch (error) {
        showError(error);
      }
    });
  openRef.current = async (path) => {
    try {
      const listed = await platform.workspace.list(path);
      setFolder(path);
      setEntries(listed);
      setExpandedDirs({});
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
      if (path) {
        setFolder(path);
        setExpandedDirs({});
      }
    } catch (error) {
      showError(error);
    }
  };
  const newDocument = () =>
    runSession(async () => {
      if (benchmarkActive.current || editor.current?.isComposing()) return;
      const currentTabs = snapshotActiveTab();
      const nextTab: TabRecord = {
        tabId: `tab-${nextTabId.current++}`,
        doc: null,
        filename: t('untitled'),
        text: '',
        baseline: '',
        dirty: false,
        status: t('unsaved'),
        view: 'live',
        cursorPos: 0,
        scrollTop: 0,
      };
      const nextTabs = [...currentTabs, nextTab];
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      activateTab(nextTab);
    }).catch(showError);

  const closeTab = (targetTabId?: string) =>
    runSession(async () => {
      if (benchmarkActive.current || editor.current?.isComposing()) return;
      const idToClose = targetTabId ?? activeTabIdRef.current;
      if (!idToClose) return;
      const currentTabs = snapshotActiveTab();
      const idx = currentTabs.findIndex((tab) => tab.tabId === idToClose);
      if (idx < 0) return;
      const target = currentTabs[idx]!;
      if (idToClose !== activeTabIdRef.current) {
        activateTab(target);
      }
      if (target.dirty && !(await confirmLeave())) return;
      if (target.doc) {
        const stillUsed = currentTabs.some(
          (tab) => tab.tabId !== idToClose && tab.doc?.id === target.doc?.id,
        );
        if (!stillUsed) await platform.docs.close(target.doc.id);
      }
      const remaining = currentTabs.filter((tab) => tab.tabId !== idToClose);
      tabsRef.current = remaining;
      setTabs(remaining);
      if (remaining.length === 0) {
        document.current = null;
        baseline.current = '';
        dirty.current = false;
        setActiveTabId(null);
        setPresent(false);
        setDocInfo(null);
        setModified(false);
        setBanner(null);
        setConflict(null);
        setSelection({ empty: true, length: 0, rect: null });
      } else {
        const fallback = remaining[Math.min(idx, remaining.length - 1)]!;
        activateTab(fallback);
      }
    }).catch(showError);

  const closeWindow = () =>
    runSession(async () => {
      if (benchmarkActive.current || editor.current?.isComposing()) return;
      const currentTabs = snapshotActiveTab();
      for (const tab of currentTabs) {
        if (!tab.dirty) continue;
        if (tab.tabId !== activeTabIdRef.current) activateTab(tab);
        if (!(await confirmLeave())) return;
      }
      await platform.window.close();
    }).catch(showError);
  closeRef.current = closeWindow;

  const changeView = (next: ViewMode) => {
    if (editor.current?.isComposing()) return;
    if (docInfo?.largeFile && next !== 'source') return;
    if (next === 'read') {
      const handle = editor.current;
      const text = handle?.getText() ?? welcome;
      setReadHtml(renderReadHtml(text, document.current?.id ?? null, handle?.getTree()));
      setSelection({ empty: true, length: 0, rect: null });
    } else editor.current?.setMode(next);
    setView(next);
    updateActiveTabMeta({ view: next });
    requestAnimationFrame(() => editor.current?.view.requestMeasure());
  };

  const toggleDirectory = async (entry: Entry) => {
    if (expandedDirs[entry.path]) {
      setExpandedDirs((prev) => {
        const next = { ...prev };
        delete next[entry.path];
        return next;
      });
      return;
    }
    try {
      const children = await platform.workspace.list(entry.path);
      setExpandedDirs((prev) => ({ ...prev, [entry.path]: children }));
    } catch (error) {
      showError(error);
    }
  };

  const handleExportHtml = () => {
    const handle = editor.current;
    const text = handle?.getText() ?? welcome;
    const html = buildReadDocumentHtml(
      text,
      document.current?.id ?? null,
      platform,
      handle?.getTree(),
    );
    const temp = globalThis.document.createElement('div');
    temp.innerHTML = html;
    temp.querySelectorAll<HTMLElement>('pre > code').forEach((code) => {
      const langClass = Array.from(code.classList).find((cls) => cls.startsWith('language-'));
      const lang = langClass ? langClass.slice('language-'.length) : '';
      if (lang) code.innerHTML = highlightCodeToHtml(code.textContent ?? '', lang);
    });
    exportStandaloneHtml(filename, temp.innerHTML);
    setBanner(t('exportedHtml'));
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
          metricsStore.setTextStats(previous);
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
      onChange() {
        if (!dirty.current) {
          dirty.current = true;
          setModified(true);
          updateActiveTabMeta({ dirty: true });
        }
        setStatus((current) => (current === t('modified') ? current : t('modified')));
        metricsStore.setTextStats(handle.getText());
        if (autoSaveEnabledRef.current && document.current && !document.current.readonly) {
          clearTimeout(autoSaveTimer.current);
          autoSaveTimer.current = setTimeout(() => {
            if (dirty.current && document.current && !handle.isComposing()) {
              void saveRef.current();
            }
          }, 1500);
        }
      },
      onOutline: setHeadings,
      onCursor(line, column, position) {
        metricsStore.setCursor(line, column, position);
      },
      onSelection(info) {
        setSelection(info);
        metricsStore.setSelectedLength(info.length);
      },
      onCompositionChange(active) {
        if (!active) {
          const pending = queuedDisk.current;
          queuedDisk.current = null;
          if (pending) diskRef.current(pending);
        }
      },
    });
    handle.setFocusMode(appearance.focusMode);
    handle.setTypewriter(appearance.typewriter);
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
      clearTimeout(autoSaveTimer.current);
      subscriptions.forEach((unsubscribe) => unsubscribe());
      handle.destroy();
      editor.current = null;
    };
  }, [platform, prototype, gallery, measure]);

  useEffect(() => {
    if (folder) void platform.workspace.list(folder).then(setEntries).catch(showError);
  }, [folder, platform]);

  useLayoutEffect(() => {
    if (view !== 'read' && present) {
      editor.current?.view.requestMeasure();
    }
  }, [view, present]);

  // Keep outline active heading synced in edit mode via metrics cursor position.
  const metricsSnap = useSyncExternalStore(metricsStore.subscribe, metricsStore.getSnapshot);
  useEffect(() => {
    if (view !== 'read') {
      const active = findCurrentHeading(headings, metricsSnap.position);
      setActiveHeadingId(active?.id ?? null);
    }
  }, [headings, metricsSnap.position, view]);

  // Enhance Read Mode DOM: syntax highlighting, callouts, interactive checkboxes, math, and copy buttons.
  useEffect(() => {
    if (view !== 'read' || !reader.current) return;
    const container = reader.current;
    const copyLabels = { copy: t('copy'), copied: t('copied') };

    container.querySelectorAll<HTMLElement>('pre > code').forEach((code) => {
      if (code.dataset.highlighted === 'true') return;
      const langClass = Array.from(code.classList).find((cls) => cls.startsWith('language-'));
      const lang = langClass ? langClass.slice('language-'.length) : '';
      if (lang) {
        code.innerHTML = highlightCodeToHtml(code.textContent ?? '', lang);
        code.dataset.highlighted = 'true';
      }
    });

    const currentDocText = editor.current?.getText() ?? '';
    container.querySelectorAll<HTMLElement>('blockquote').forEach((quote) => {
      if (quote.dataset.calloutChecked === 'true') return;
      quote.dataset.calloutChecked = 'true';
      const firstP = quote.querySelector<HTMLParagraphElement>(':scope > p:first-child');
      if (!firstP) return;
      const [posFrom] = (quote.dataset.pos ?? '').split('-').map(Number);
      const sourceHead =
        posFrom !== undefined && Number.isFinite(posFrom)
          ? currentDocText.slice(posFrom, posFrom + 48)
          : '';
      const sourceMatch =
        /^[ \t]*>[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i.exec(
          sourceHead,
        );
      const raw = firstP.innerHTML.trimStart();
      const htmlMatch = sourceMatch
        ? /^\[?!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]?(?:<br\s*\/?>|\r?\n|\s)*/i.exec(raw)
        : /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:<br\s*\/?>|\r?\n|\s)*/i.exec(raw);
      const kind = (sourceMatch?.[1] ?? htmlMatch?.[1])?.toLowerCase();
      if (!kind || !htmlMatch) return;
      quote.classList.add('callout-block', `callout-${kind}`);
      const title = globalThis.document.createElement('div');
      title.className = 'callout-title';
      title.textContent = calloutLabelFor(kind);
      const rest = raw.slice(htmlMatch[0].length).trimStart();
      if (rest) firstP.innerHTML = rest;
      else firstP.remove();
      quote.prepend(title);
    });

    container
      .querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-mark-pos]')
      .forEach((box) => {
        if (box.dataset.bound === 'true') return;
        box.dataset.bound = 'true';
        box.disabled = false;
        box.addEventListener('click', (event) => event.stopPropagation());
        box.addEventListener('dblclick', (event) => event.stopPropagation());
        box.addEventListener('change', () => {
          const markPos = Number(box.dataset.markPos);
          if (!Number.isFinite(markPos) || !editor.current) return;
          if (editor.current.toggleTaskAt(markPos)) {
            setReadHtml(
              renderReadHtml(
                editor.current.getText(),
                document.current?.id ?? null,
                editor.current.getTree(),
              ),
            );
          }
        });
      });

    container.querySelectorAll<HTMLElement>('[data-math-source]').forEach((element) => {
      const display = element.dataset.mathDisplay === 'true';
      const source = element.dataset.mathSource ?? '';
      if (display) {
        let body = element.querySelector<HTMLElement>(':scope > .math-body');
        if (!body) {
          body = globalThis.document.createElement('div');
          body.className = 'math-body';
          body.textContent = source;
          element.textContent = '';
          element.appendChild(body);
        }
        if (!element.querySelector(':scope > .copy-block-button')) {
          element.appendChild(createCopyButton(() => source, copyLabels));
        }
        void renderFormula(body, source, true);
      } else {
        void renderFormula(element, source, false);
      }
    });

    container.querySelectorAll<HTMLPreElement>('pre').forEach((pre) => {
      if (pre.parentElement?.classList.contains('copy-wrap-code')) return;
      const wrapper = globalThis.document.createElement('div');
      wrapper.className = 'copy-block-wrap copy-wrap-code';
      const header = globalThis.document.createElement('div');
      header.className = 'code-card-header';
      const langBadge = globalThis.document.createElement('span');
      langBadge.className = 'code-card-lang';
      langBadge.textContent = (pre.dataset.lang || 'text').toUpperCase();
      header.append(
        langBadge,
        createCopyButton(
          () =>
            (pre.querySelector('code')?.textContent ?? pre.textContent ?? '').replace(/\n$/, ''),
          copyLabels,
        ),
      );
      pre.parentNode?.insertBefore(wrapper, pre);
      wrapper.append(header, pre);
    });

    container.querySelectorAll<HTMLElement>('blockquote').forEach((quote) => {
      if (quote.parentElement?.closest('blockquote')) return;
      if (quote.querySelector(':scope > .copy-block-button')) return;
      quote.appendChild(createCopyButton(() => extractReadableText(quote), copyLabels));
    });

    container.querySelectorAll<HTMLElement>('.table-scroll').forEach((scroll) => {
      if (scroll.parentElement?.classList.contains('copy-wrap-table')) return;
      const table = scroll.querySelector<HTMLTableElement>('table');
      if (!table) return;
      const wrapper = globalThis.document.createElement('div');
      wrapper.className = 'copy-block-wrap copy-wrap-table';
      scroll.parentNode?.insertBefore(wrapper, scroll);
      wrapper.appendChild(scroll);
      wrapper.appendChild(createCopyButton(() => extractTableText(table), copyLabels));
    });

    // ScrollSpy for Read Mode outline
    const updateScrollSpy = () => {
      const paneTop = container.getBoundingClientRect().top;
      const headingEls = container.querySelectorAll<HTMLElement>(
        '.content h1[id], .content h2[id], .content h3[id], .content h4[id], .content h5[id], .content h6[id]',
      );
      let current: string | null = headingEls[0]?.id ?? null;
      for (const el of headingEls) {
        if (el.getBoundingClientRect().top <= paneTop + 96) {
          current = el.id;
        } else {
          break;
        }
      }
      setActiveHeadingId(current);
    };
    updateScrollSpy();
    container.addEventListener('scroll', updateScrollSpy, { passive: true });
    return () => container.removeEventListener('scroll', updateScrollSpy);
  }, [readHtml, view]);

  // Sidebar drag resize
  useEffect(() => {
    if (!resizingSidebar) return;
    const onMove = (event: MouseEvent) => {
      const next = Math.max(180, Math.min(420, event.clientX));
      setSidebarWidth(next);
    };
    const onUp = () => {
      setResizingSidebar(false);
      persistSidebarWidth(sidebarWidth);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizingSidebar, sidebarWidth]);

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
    {
      id: 'file.saveAs',
      title: t('saveAs'),
      shortcut: 'Ctrl+Shift+S',
      run: () => {
        void saveAs();
      },
    },
    {
      id: 'file.exportHtml',
      title: t('exportHtml'),
      run: handleExportHtml,
    },
    {
      id: 'file.print',
      title: t('printPdf'),
      run: () => window.print(),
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
    {
      id: 'editor.focus',
      title: t('focusMode'),
      run: () => changeAppearance({ ...appearance, focusMode: !appearance.focusMode }),
    },
    {
      id: 'editor.typewriter',
      title: t('typewriterMode'),
      run: () => changeAppearance({ ...appearance, typewriter: !appearance.typewriter }),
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
      if (lightbox) {
        event.preventDefault();
        setLightbox(null);
        return;
      }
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
      action = event.shiftKey
        ? () => {
            void saveAs();
          }
        : () => {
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
    if (key === 'f') {
      action = () => {
        if (view === 'read' && !docInfo?.largeFile) {
          changeView('live');
          requestAnimationFrame(() => editor.current?.search());
        } else {
          editor.current?.search();
        }
      };
    }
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

  const searchResults: SearchMatch[] = [];
  if (sidebar && panel === 'search' && query && editor.current) {
    const text = editor.current.getText();
    const lowerText = text.toLowerCase();
    const lowerQuery = query.toLowerCase();
    let from = 0;
    while (searchResults.length < 50) {
      const found = lowerText.indexOf(lowerQuery, from);
      if (found < 0) break;
      const lineStart = text.lastIndexOf('\n', found - 1) + 1;
      const lineEndIdx = text.indexOf('\n', found + query.length);
      const lineEnd = lineEndIdx < 0 ? text.length : lineEndIdx;
      const lineNumber = text.slice(0, found).split('\n').length;
      const ctxStart = Math.max(lineStart, found - 16);
      const ctxEnd = Math.min(lineEnd, found + query.length + 28);
      searchResults.push({
        pos: found,
        end: found + query.length,
        line: lineNumber,
        before: (ctxStart > lineStart ? '…' : '') + text.slice(ctxStart, found),
        match: text.slice(found, found + query.length),
        after: text.slice(found + query.length, ctxEnd) + (ctxEnd < lineEnd ? '…' : ''),
      });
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

  const renderTreeEntries = (items: Entry[], depth = 0) =>
    items.map((entry) => {
      const isExpanded = Boolean(expandedDirs[entry.path]);
      const children = expandedDirs[entry.path];
      const isSelected = docInfo ? docInfo.path === entry.path : filename === entry.name;
      return (
        <div key={entry.path}>
          <button
            className={`tree-item ${isSelected ? 'selected' : ''}`}
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            onClick={() => {
              if (entry.kind === 'folder') void toggleDirectory(entry);
              else if (entry.kind === 'file') void open(entry.path);
            }}
          >
            <ChevronRight
              size={13}
              className={`tree-chevron ${entry.kind === 'folder' ? (isExpanded ? 'expanded' : '') : 'invisible'}`}
            />
            {entry.kind === 'folder' ? (
              <Folder size={16} strokeWidth={1.5} />
            ) : (
              <FileText size={16} strokeWidth={1.5} />
            )}
            <span>{entry.name}</span>
          </button>
          {isExpanded && children && renderTreeEntries(children, depth + 1)}
        </div>
      );
    });

  const parentDir = folder ? parentPathOf(folder) : null;
  const welcomeRecentList: RecentFile[] =
    recentFiles.length > 0
      ? recentFiles
      : platform.runtime === 'web'
        ? Object.keys(samples).map((path) => ({ path, name: path.split('/').at(-1) ?? path }))
        : [];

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
              {commands.slice(0, 7).map((command) => (
                <DropdownMenu.Item key={command.id} onSelect={command.run}>
                  <span>{command.title}</span>
                  {command.shortcut && <kbd>{command.shortcut}</kbd>}
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={() => setPalette('commands')}>
                <span>{t('commandPalette')}</span>
                <kbd>Ctrl+Shift+P</kbd>
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => setSettings(true)}>
                <span>{t('settings')}</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <IconButton icon={PanelLeft} label={t('sidebar')} onClick={() => setSidebar(!sidebar)} />
        <div className="document-tabs" role="tablist" aria-label={t('files')}>
          {!prototype &&
            present &&
            tabs.map((tab) => {
              const isActive = tab.tabId === activeTabId;
              const isDirty = isActive ? modified : tab.dirty;
              const label = isActive ? filename : tab.filename;
              return (
                <div
                  key={tab.tabId}
                  className={`document-tab ${isActive ? 'active' : ''}`}
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => {
                    if (!isActive) void switchTab(tab.tabId);
                  }}
                >
                  <FileText size={15} strokeWidth={1.5} />
                  <span>{label}</span>
                  {isDirty && <i className="dirty-dot" aria-label={t('modified')} />}
                  <IconButton
                    icon={X}
                    label={t('closeDocument')}
                    onClick={(event) => {
                      event.stopPropagation();
                      void closeTab(tab.tabId);
                    }}
                  />
                </div>
              );
            })}
          {prototype && (
            <>
              <div
                className={`document-tab ${prototypeTab === 0 ? 'active' : ''}`}
                role="tab"
                aria-selected={prototypeTab === 0}
                onClick={() => setPrototypeTab(0)}
              >
                <FileText size={15} strokeWidth={1.5} />
                <span>{t('notes')}</span>
              </div>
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
            </>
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
        {present && !prototype && !gallery && (
          <div className="mode-switcher" role="group" aria-label={t('mode')}>
            <button
              type="button"
              aria-pressed={view === 'read'}
              disabled={docInfo?.largeFile}
              title={`${t('read')} (Ctrl+E)`}
              onClick={() => changeView('read')}
            >
              <BookOpen size={13} />
              <span>{t('read')}</span>
            </button>
            <button
              type="button"
              aria-pressed={view === 'live'}
              disabled={docInfo?.largeFile}
              title={`${t('live')} (Ctrl+E)`}
              onClick={() => changeView('live')}
            >
              <PenLine size={13} />
              <span>{t('live')}</span>
            </button>
            <button
              type="button"
              aria-pressed={view === 'source'}
              title={`${t('source')} (Ctrl+/)`}
              onClick={() => changeView('source')}
            >
              <Code size={13} />
              <span>{t('source')}</span>
            </button>
          </div>
        )}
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
          <>
            <aside
              className="sidebar"
              style={{ width: `${sidebarWidth}px`, flexBasis: `${sidebarWidth}px` }}
            >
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
                    <span title={folder ?? undefined}>
                      {folder
                        ? folder === '/examples'
                          ? t('examples')
                          : (folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder)
                        : t('files')}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                      {parentDir && (
                        <IconButton
                          icon={ArrowUp}
                          label={t('parentFolder')}
                          onClick={() => {
                            setFolder(parentDir);
                            setExpandedDirs({});
                          }}
                        />
                      )}
                      <IconButton
                        icon={FolderOpen}
                        label={t('openFolder')}
                        onClick={() => {
                          void pickFolder();
                        }}
                      />
                    </div>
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
                  {renderTreeEntries(entries)}
                </Tabs.Content>
                <Tabs.Content value="outline" className="sidebar-panel">
                  <div className="panel-heading">{t('outline')}</div>
                  {(prototype ? (prototypeDoc?.headings ?? []) : headings).map((heading) => (
                    <button
                      key={heading.from}
                      className={`outline-item ${activeHeadingId === heading.id ? 'active' : ''}`}
                      style={{ paddingLeft: `${12 + (heading.level - 1) * 12}px` }}
                      onClick={() => {
                        setActiveHeadingId(heading.id);
                        if (view === 'read' || prototype) {
                          globalThis.document
                            .getElementById(heading.id)
                            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        } else {
                          editor.current?.scrollToPos(heading.from);
                        }
                      }}
                    >
                      {heading.text}
                    </button>
                  ))}
                  {!headings.length && !prototype && (
                    <p className="empty-state">{t('noOutline')}</p>
                  )}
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
                  {searchResults.map((result) => (
                    <button
                      key={result.pos}
                      className="search-result-item"
                      onClick={() => {
                        if (view === 'read' && !docInfo?.largeFile) {
                          changeView('live');
                          requestAnimationFrame(() =>
                            editor.current?.selectRange(result.pos, result.end),
                          );
                        } else {
                          editor.current?.selectRange(result.pos, result.end);
                        }
                      }}
                    >
                      <span className="search-result-line">
                        {t('line')} {result.line}
                      </span>
                      <span className="search-result-snippet">
                        {result.before}
                        <mark>{result.match}</mark>
                        {result.after}
                      </span>
                    </button>
                  ))}
                  {query && !searchResults.length && (
                    <p className="empty-state">{t('noResults')}</p>
                  )}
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
            <div
              className={`sidebar-resizer ${resizingSidebar ? 'dragging' : ''}`}
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(event) => {
                event.preventDefault();
                setResizingSidebar(true);
              }}
            />
          </>
        )}
        <main className="document-area">
          {!prototype && !gallery && (
            <div
              ref={host}
              className={`editor-host ${view === 'source' ? 'editor-source' : 'editor-live'} ${view === 'read' || !present ? 'hidden' : ''}`}
            />
          )}
          {!prototype && !gallery && present && view !== 'read' && (
            <FormatToolbar
              selection={selection}
              onFormat={(action) => editor.current?.format(action)}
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
                        metricsStore.setTextStats(conflict.text);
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
              {welcomeRecentList.map((item) => (
                <button
                  key={item.path}
                  className="recent-item"
                  onClick={() => {
                    void open(item.path);
                  }}
                >
                  <FileText size={16} />
                  {item.name}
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
                    const target = event.target as Element;
                    const img = target.closest<HTMLImageElement>('img');
                    if (img && img.src) {
                      setLightbox({ src: img.src, caption: img.title || img.alt });
                      return;
                    }
                    const link = target.closest<HTMLAnchorElement>('a[href]');
                    if (!link) return;
                    event.preventDefault();
                    const href = link.getAttribute('href') ?? '';
                    if (href.startsWith('#')) {
                      try {
                        globalThis.document
                          .getElementById(decodeURIComponent(href.slice(1)))
                          ?.scrollIntoView({ behavior: 'smooth' });
                      } catch (error) {
                        showError(error);
                      }
                    } else void platform.shell.openExternal(href).catch(showError);
                  }}
                  onDoubleClick={(event) => {
                    if (
                      event.target instanceof Element &&
                      event.target.closest(
                        '.copy-block-button, .code-card-header, button, a[href], input, summary, .frontmatter-card',
                      )
                    )
                      return;
                    const docText = editor.current?.getText() ?? '';
                    const targetPos = resolveClickPosition(event, docText);
                    const offsetY = reader.current
                      ? event.clientY - reader.current.getBoundingClientRect().top
                      : undefined;
                    changeView('live');
                    requestAnimationFrame(() => {
                      if (targetPos !== null) editor.current?.scrollToPos(targetPos, { offsetY });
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
      {lightbox && (
        <div
          className="image-lightbox"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightbox(null)}
        >
          <img
            src={lightbox.src}
            alt={lightbox.caption}
            onClick={(event) => event.stopPropagation()}
          />
          {lightbox.caption && <div className="image-lightbox-caption">{lightbox.caption}</div>}
        </div>
      )}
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
