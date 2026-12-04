import { expect, it } from 'vitest';
import fixture from '../../../contracts/file-protocol.json';
import type { Loaded, SaveOutcome, SaveRequest } from '../src/types';

it('TypeScript types and Rust serialize the same file protocol', () => {
  const loaded: Loaded = {
    text: 'hello\n',
    encoding: { kind: 'utf8' },
    newline: { kind: 'lf' },
    hash: '5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03',
    size: 6,
    readonly: false,
    confidence: 'certain',
    lossless: true,
    largeFile: false,
    mtimeMs: 0,
  };
  const request: SaveRequest = { text: 'edited\n', baseHash: 'base', force: false };
  const saved: SaveOutcome = {
    kind: 'saved',
    hash: 'saved',
    mtimeMs: 0,
    newlineNormalized: false,
    atomic: true,
    durabilityConfirmed: true,
  };
  const conflict: SaveOutcome = {
    kind: 'conflict',
    diskText: 'disk',
    diskHash: 'hash',
    encoding: { kind: 'legacy', name: 'Big5' },
    newline: { kind: 'cr-lf' },
  };
  const unrepresentable: SaveOutcome = { kind: 'unrepresentable', firstChar: '😀', position: 2 };
  expect({ loaded, request, saved, conflict, unrepresentable }).toEqual({
    loaded: fixture.loaded,
    request: fixture.request,
    saved: fixture.saved,
    conflict: fixture.conflict,
    unrepresentable: fixture.unrepresentable,
  });
});
