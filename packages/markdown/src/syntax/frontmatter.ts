export interface FrontmatterEntry {
  key: string;
  value: string;
}

export interface FrontmatterBlock {
  entries: FrontmatterEntry[];
  from: number;
  to: number;
  bodyFrom: number;
}

export interface DocumentStats {
  chars: number;
  words: number;
  cjk: number;
  latinWords: number;
  minutes: number;
}

export function parseFrontmatter(text: string): FrontmatterBlock | null {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return null;
  const raw = match[1] ?? '';
  const lines = raw.split(/\r?\n/);
  const entries: FrontmatterEntry[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (kv) {
      entries.push({
        key: kv[1]!,
        value: (kv[2] ?? '').replace(/^["']|["']$/g, '').trim(),
      });
    } else if (trimmed.startsWith('- ') && entries.length > 0) {
      const last = entries.at(-1)!;
      const item = trimmed
        .slice(2)
        .replace(/^["']|["']$/g, '')
        .trim();
      last.value = last.value ? `${last.value}, ${item}` : item;
    }
  }
  if (entries.length === 0) return null;
  return {
    entries,
    from: 0,
    to: match[0].length,
    bodyFrom: match[0].length,
  };
}

export function getDocumentStats(text: string): DocumentStats {
  const stripped = text
    .replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '')
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/^```[^\n]*\n?|\n?```$/g, ''))
    .replace(/[#*_~`>\[\]()]/g, ' ');
  const cjk = (stripped.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g) ?? [])
    .length;
  const latinWords = (stripped.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) ?? []).length;
  const words = cjk + latinWords;
  const minutes = words === 0 ? 0 : Math.max(1, Math.ceil(cjk / 350 + latinWords / 220));
  return {
    chars: text.length,
    words,
    cjk,
    latinWords,
    minutes,
  };
}
