import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = resolve(import.meta.dirname, '../apps/desktop/dist');
const manifest = JSON.parse(await readFile(resolve(root, '.vite/manifest.json'), 'utf8'));
const entry = Object.values(manifest).find((item) => item.isEntry);
if (!entry) throw new Error('Missing Vite entry. Run pnpm build first.');
const visited = new Set();
async function initialBytes(item) {
  if (visited.has(item.file)) return 0;
  visited.add(item.file);
  let bytes = item.file.endsWith('.js')
    ? gzipSync(await readFile(resolve(root, item.file))).length
    : 0;
  for (const key of item.imports ?? []) bytes += await initialBytes(manifest[key]);
  return bytes;
}
const bytes = await initialBytes(entry);
console.log(JSON.stringify({ initialScriptGzipBytes: bytes, budgetBytes: 600_000 }));
if (bytes > 600_000) process.exitCode = 1;
