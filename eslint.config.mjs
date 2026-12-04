import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'packages/theme/fonts/**'] },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: { '@typescript-eslint/no-explicit-any': 'error' },
  },
  {
    files: ['packages/markdown/src/**/*.{ts,tsx}'],
    ignores: ['packages/markdown/src/sanitize.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            'react',
            '@codemirror/view',
            '@md-viewer/editor',
            '@md-viewer/platform',
            '@tauri-apps/*',
          ],
        },
      ],
      'no-restricted-globals': ['error', 'window', 'document'],
    },
  },
  {
    files: ['packages/editor/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['react', '@md-viewer/platform', '@tauri-apps/*'] },
      ],
    },
  },
  {
    files: ['packages/platform/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['react', '@md-viewer/editor', '@md-viewer/markdown', '@md-viewer/theme'] },
      ],
    },
  },
  {
    files: ['apps/desktop/src/**/*.{ts,tsx}'],
    ignores: ['apps/desktop/src/i18n/**', 'apps/desktop/src/fixtures/**', '**/*.test.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/[\\u4e00-\\u9fff]/]',
          message: 'UI messages belong in src/i18n/zh-CN.ts.',
        },
      ],
    },
  },
);
