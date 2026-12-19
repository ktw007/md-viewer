export type Unsubscribe = () => void;
export type DocId = string;
export type Encoding =
  { kind: 'utf8' | 'utf8-bom' | 'utf16-le' | 'utf16-be' } | { kind: 'legacy'; name: string };
export type Newline = { kind: 'lf' | 'cr-lf' } | { kind: 'mixed'; majority: 'lf' | 'cr-lf' };
export interface Loaded {
  text: string;
  encoding: Encoding;
  newline: Newline;
  hash: string;
  size: number;
  readonly: boolean;
  confidence: 'certain' | 'guessed' | 'explicit';
  lossless: boolean;
  largeFile: boolean;
  mtimeMs: number;
}
export interface OpenedDoc extends Loaded {
  id: DocId;
  path: string;
}
export interface DiskChange extends Loaded {
  id: DocId;
}
export interface SaveRequest {
  text: string;
  baseHash: string;
  force: boolean;
}
export type SaveOutcome =
  | {
      kind: 'saved';
      hash: string;
      mtimeMs: number;
      newlineNormalized: boolean;
      atomic: boolean;
      durabilityConfirmed: boolean;
    }
  | { kind: 'conflict'; diskText: string; diskHash: string; encoding: Encoding; newline: Newline }
  | { kind: 'unrepresentable'; firstChar: string; position: number };
export interface Entry {
  name: string;
  path: string;
  kind: 'file' | 'folder' | 'image';
}
export interface Startup {
  paths: string[];
  os: 'windows' | 'macos' | 'linux' | 'web';
  version: string;
  build: 'debug' | 'release' | 'web';
  readyMs: number;
  benchmark: boolean;
  smoke: boolean;
}
export interface Platform {
  runtime: 'web' | 'tauri';
  docs: {
    open(path: string): Promise<OpenedDoc>;
    save(id: DocId, request: SaveRequest): Promise<SaveOutcome>;
    saveAs(text: string, defaultName?: string): Promise<OpenedDoc | null>;
    close(id: DocId): Promise<void>;
    onChangedOnDisk(callback: (event: DiskChange) => void): Promise<Unsubscribe>;
    onRemoved(callback: (id: DocId) => void): Promise<Unsubscribe>;
  };
  workspace: {
    pickFile(): Promise<string | null>;
    pickFolder(): Promise<string | null>;
    list(path: string): Promise<Entry[]>;
  };
  assets: { urlFor(id: DocId | null, relative: string): string };
  shell: { openExternal(url: string): Promise<void> };
  window: {
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    requestClose(): Promise<void>;
    close(): Promise<void>;
    startDrag(): Promise<void>;
  };
  app: {
    ready(): Promise<Startup>;
    onOpenPaths(callback: (paths: string[]) => void): Promise<Unsubscribe>;
    onCloseRequested(callback: () => void): Promise<Unsubscribe>;
    finishBenchmark(report: unknown): Promise<void>;
    benchmarkCheckpoint(stage: 'external-change' | 'second-instance'): Promise<void>;
  };
}
export type ErrorKind =
  | 'not-found'
  | 'permission-denied'
  | 'readonly'
  | 'too-large'
  | 'not-text'
  | 'invalid-encoding'
  | 'non-roundtrip'
  | 'out-of-scope'
  | 'busy'
  | 'io';
export class PlatformError extends Error {
  constructor(readonly kind: ErrorKind) {
    super(kind);
  }
}
