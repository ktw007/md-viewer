import { escapeHtml } from '../render/html';

export type CodeTokenType =
  'comment' | 'string' | 'keyword' | 'number' | 'function' | 'type' | 'operator' | 'punctuation';

export interface CodeToken {
  from: number;
  to: number;
  type: CodeTokenType;
}

type LangFamily =
  'c-like' | 'python' | 'json' | 'markup' | 'css' | 'shell' | 'sql' | 'config' | 'diff';

const ALIASES: Record<string, LangFamily> = {
  js: 'c-like',
  javascript: 'c-like',
  ts: 'c-like',
  typescript: 'c-like',
  jsx: 'c-like',
  tsx: 'c-like',
  mjs: 'c-like',
  cjs: 'c-like',
  rs: 'c-like',
  rust: 'c-like',
  c: 'c-like',
  cpp: 'c-like',
  'c++': 'c-like',
  cc: 'c-like',
  cxx: 'c-like',
  h: 'c-like',
  hpp: 'c-like',
  java: 'c-like',
  go: 'c-like',
  golang: 'c-like',
  cs: 'c-like',
  csharp: 'c-like',
  swift: 'c-like',
  kt: 'c-like',
  kotlin: 'c-like',
  php: 'c-like',
  py: 'python',
  python: 'python',
  rb: 'python',
  ruby: 'python',
  json: 'json',
  jsonc: 'json',
  html: 'markup',
  xml: 'markup',
  svg: 'markup',
  vue: 'markup',
  css: 'css',
  scss: 'css',
  less: 'css',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  shell: 'shell',
  ps1: 'shell',
  powershell: 'shell',
  sql: 'sql',
  yaml: 'config',
  yml: 'config',
  toml: 'config',
  ini: 'config',
  diff: 'diff',
  patch: 'diff',
};

const C_LIKE_KEYWORDS = new Set([
  'as',
  'async',
  'auto',
  'await',
  'bool',
  'break',
  'case',
  'catch',
  'char',
  'class',
  'const',
  'constexpr',
  'continue',
  'crate',
  'default',
  'defer',
  'delete',
  'do',
  'double',
  'dyn',
  'else',
  'enum',
  'export',
  'extends',
  'extern',
  'false',
  'final',
  'float',
  'fn',
  'for',
  'from',
  'func',
  'function',
  'go',
  'if',
  'impl',
  'implements',
  'import',
  'in',
  'inline',
  'instanceof',
  'int',
  'interface',
  'let',
  'long',
  'loop',
  'match',
  'mod',
  'move',
  'mut',
  'namespace',
  'new',
  'nil',
  'null',
  'of',
  'override',
  'package',
  'private',
  'protected',
  'pub',
  'public',
  'range',
  'readonly',
  'ref',
  'return',
  'self',
  'Self',
  'short',
  'signed',
  'sizeof',
  'static',
  'struct',
  'super',
  'switch',
  'template',
  'this',
  'throw',
  'trait',
  'true',
  'try',
  'type',
  'typedef',
  'typename',
  'typeof',
  'undefined',
  'unsafe',
  'unsigned',
  'use',
  'using',
  'var',
  'virtual',
  'void',
  'where',
  'while',
  'yield',
]);

const PYTHON_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'match',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'self',
  'try',
  'while',
  'with',
  'yield',
]);

const SHELL_KEYWORDS = new Set([
  'case',
  'do',
  'done',
  'elif',
  'else',
  'esac',
  'export',
  'fi',
  'for',
  'function',
  'if',
  'in',
  'local',
  'readonly',
  'return',
  'set',
  'then',
  'unset',
  'until',
  'while',
  'echo',
  'cd',
  'ls',
  'rm',
  'cp',
  'mv',
  'mkdir',
  'cat',
  'grep',
  'git',
  'npm',
  'pnpm',
  'cargo',
  'node',
  'python',
]);

const SQL_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CREATE',
  'TABLE',
  'DROP',
  'ALTER',
  'INDEX',
  'JOIN',
  'LEFT',
  'RIGHT',
  'INNER',
  'OUTER',
  'ON',
  'AS',
  'AND',
  'OR',
  'NOT',
  'NULL',
  'IS',
  'IN',
  'ORDER',
  'BY',
  'GROUP',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'DISTINCT',
  'UNION',
  'PRIMARY',
  'KEY',
  'FOREIGN',
  'REFERENCES',
  'DEFAULT',
  'TRUE',
  'FALSE',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
]);

const BUILTIN_TYPES = new Set([
  'Array',
  'Boolean',
  'Date',
  'Error',
  'Map',
  'Number',
  'Object',
  'Option',
  'Promise',
  'Record',
  'Result',
  'Set',
  'String',
  'Vec',
  'any',
  'boolean',
  'bytes',
  'dict',
  'f32',
  'f64',
  'i8',
  'i16',
  'i32',
  'i64',
  'isize',
  'list',
  'never',
  'number',
  'object',
  'size_t',
  'str',
  'string',
  'tuple',
  'u8',
  'u16',
  'u32',
  'u64',
  'unknown',
  'usize',
]);

function scanRegex(
  code: string,
  pattern: RegExp,
  classify: (match: RegExpExecArray) => CodeTokenType | null,
): CodeToken[] {
  const tokens: CodeToken[] = [];
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code)) !== null) {
    if (!match[0]) {
      pattern.lastIndex++;
      continue;
    }
    const type = classify(match);
    if (type) tokens.push({ from: match.index, to: match.index + match[0].length, type });
  }
  return tokens;
}

export function tokenizeCode(code: string, lang: string): CodeToken[] {
  const family = ALIASES[lang.trim().toLowerCase()];
  if (!family || !code) return [];

  if (family === 'diff') {
    return scanRegex(code, /^([+-]{3}.*|@@.*@@|[+].*|[-].*)$/gm, (m) => {
      const line = m[0];
      if (line.startsWith('@@')) return 'type';
      if (line.startsWith('+++') || line.startsWith('---')) return 'comment';
      if (line.startsWith('+')) return 'string';
      if (line.startsWith('-')) return 'keyword';
      return null;
    });
  }

  if (family === 'markup') {
    return scanRegex(
      code,
      /(<!--[\s\S]*?-->)|(<\/?[a-zA-Z][\w:-]*|\/>|>)|(\b[a-zA-Z_:][\w:.-]*(?=\s*=))|("[^"]*"|'[^']*')/g,
      (m) => {
        if (m[1]) return 'comment';
        if (m[2]) return 'keyword';
        if (m[3]) return 'type';
        if (m[4]) return 'string';
        return null;
      },
    );
  }

  if (family === 'css') {
    return scanRegex(
      code,
      /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(@[a-z-]+)|(--[\w-]+)|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|ms|s|deg)?\b)|([a-z-]+(?=\s*:))|([.#][a-zA-Z_][\w-]*)/g,
      (m) => {
        if (m[1]) return 'comment';
        if (m[2]) return 'string';
        if (m[3]) return 'keyword';
        if (m[4]) return 'type';
        if (m[5]) return 'number';
        if (m[6]) return 'function';
        if (m[7]) return 'type';
        return null;
      },
    );
  }

  if (family === 'json') {
    return scanRegex(
      code,
      /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"(?=\s*:))|("(?:\\.|[^"\\])*")|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|([{}[\],:])/g,
      (m) => {
        if (m[1]) return 'comment';
        if (m[2]) return 'type';
        if (m[3]) return 'string';
        if (m[4]) return 'keyword';
        if (m[5]) return 'number';
        if (m[6]) return 'punctuation';
        return null;
      },
    );
  }

  if (family === 'config') {
    return scanRegex(
      code,
      /(#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(^\[[^\]]+\])|(^[ \t]*[\w.-]+(?=\s*[:=]))|\b(true|false|null|yes|no)\b|\b(\d+(?:\.\d+)?)\b/gm,
      (m) => {
        if (m[1]) return 'comment';
        if (m[2]) return 'string';
        if (m[3]) return 'keyword';
        if (m[4]) return 'type';
        if (m[5]) return 'keyword';
        if (m[6]) return 'number';
        return null;
      },
    );
  }

  if (family === 'sql') {
    return scanRegex(
      code,
      /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:''|[^'])*')|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_]\w*)\b|([=<>!+-/*]+)|([(),;])/g,
      (m) => {
        if (m[1]) return 'comment';
        if (m[2]) return 'string';
        if (m[3]) return 'number';
        if (m[4]) return SQL_KEYWORDS.has(m[4].toUpperCase()) ? 'keyword' : null;
        if (m[5]) return 'operator';
        if (m[6]) return 'punctuation';
        return null;
      },
    );
  }

  if (family === 'shell') {
    return scanRegex(
      code,
      /(#[^\n]*)|("(?:\\.|[^"\\])*"|'[^']*')|(\$[A-Za-z_]\w*|\$\{[^}]+\})|(\s--?[a-zA-Z0-9-]+)|\b(\d+(?:\.\d+)?)\b|\b([a-zA-Z_][\w-]*)\b/g,
      (m) => {
        if (m[1]) return 'comment';
        if (m[2]) return 'string';
        if (m[3]) return 'type';
        if (m[4]) return 'operator';
        if (m[5]) return 'number';
        if (m[6]) return SHELL_KEYWORDS.has(m[6]) ? 'keyword' : null;
        return null;
      },
    );
  }

  if (family === 'python') {
    return scanRegex(
      code,
      /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|[rRbBfFuU]?"(?:\\.|[^"\\\n])*"|[rRbBfFuU]?'(?:\\.|[^'\\\n])*')|(@[A-Za-z_][\w.]*)|\b(0x[0-9a-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?)\b|\b([A-Za-z_]\w*)(?=\s*\()|\b([A-Za-z_]\w*)\b|([+\-*/%=<>!&|^~:@]+)|([()[\]{},.;])/g,
      (m) => {
        if (m[1]) return 'comment';
        if (m[2]) return 'string';
        if (m[3]) return 'type';
        if (m[4]) return 'number';
        if (m[5]) return PYTHON_KEYWORDS.has(m[5]) ? 'keyword' : 'function';
        if (m[6]) {
          if (PYTHON_KEYWORDS.has(m[6])) return 'keyword';
          if (BUILTIN_TYPES.has(m[6]) || /^[A-Z][a-zA-Z0-9_]*$/.test(m[6])) return 'type';
          return null;
        }
        if (m[7]) return 'operator';
        if (m[8]) return 'punctuation';
        return null;
      },
    );
  }

  // c-like (JS/TS/Rust/C/C++/Java/Go/C#/Swift/Kotlin)
  return scanRegex(
    code,
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(#[a-zA-Z_]\w*)|\b(0x[0-9a-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)\b|\b([A-Za-z_$][\w$]*)(?=\s*\()|\b([A-Za-z_$][\w$]*)\b|([+\-*/%=<>!&|^~?:]+)|([()[\]{},.;])/g,
    (m) => {
      if (m[1]) return 'comment';
      if (m[2]) return 'string';
      if (m[3]) return 'keyword';
      if (m[4]) return 'number';
      if (m[5]) return C_LIKE_KEYWORDS.has(m[5]) ? 'keyword' : 'function';
      if (m[6]) {
        if (C_LIKE_KEYWORDS.has(m[6])) return 'keyword';
        if (BUILTIN_TYPES.has(m[6]) || /^[A-Z][a-zA-Z0-9_]*$/.test(m[6])) return 'type';
        return null;
      }
      if (m[7]) return 'operator';
      if (m[8]) return 'punctuation';
      return null;
    },
  );
}

export function highlightCodeToHtml(code: string, lang: string): string {
  const tokens = tokenizeCode(code, lang);
  if (!tokens.length) return escapeHtml(code);
  let html = '';
  let cursor = 0;
  for (const token of tokens) {
    if (token.from > cursor) html += escapeHtml(code.slice(cursor, token.from));
    html += `<span class="tok-${token.type}">${escapeHtml(code.slice(token.from, token.to))}</span>`;
    cursor = token.to;
  }
  if (cursor < code.length) html += escapeHtml(code.slice(cursor));
  return html;
}
