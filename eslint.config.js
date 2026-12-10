import js from '@eslint/js';
import globals from 'globals';

// User text must never be parsed as HTML (XSS control, see docs/security.md).
// Render with createElement + textContent instead.
const noHtmlSinks = [
  { property: 'innerHTML', message: 'Use textContent or createElement (XSS control).' },
  { property: 'outerHTML', message: 'Use textContent or createElement (XSS control).' },
  { property: 'insertAdjacentHTML', message: 'Use createElement (XSS control).' },
  { object: 'document', property: 'write', message: 'Use createElement (XSS control).' },
];

export default [
  {
    ignores: ['node_modules/', 'data/', 'evidence/', 'test-results/', 'playwright-report/'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-var': 'error',
      'no-restricted-properties': ['error', ...noHtmlSinks],
    },
  },
  {
    files: ['public/js/**/*.js'],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
];
