import js from '@eslint/js';
import globals from 'globals';

// User text must never be parsed as HTML (XSS control, see docs/security.md).
// Render with createElement + textContent instead.
const noHtmlSinks = [
  { property: 'innerHTML', message: 'Use textContent or createElement (XSS control).' },
  { property: 'outerHTML', message: 'Use textContent or createElement (XSS control).' },
  { property: 'insertAdjacentHTML', message: 'Use createElement (XSS control).' },
  { object: 'document', property: 'write', message: 'Use createElement (XSS control).' },
  // replaceChildren() stringifies arrays instead of flattening them (defect M2-1).
  {
    property: 'replaceChildren',
    message: 'Use setChildren() from public/js/render/dom.js; it flattens arrays (defect M2-1).',
  },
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
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'prefer-const': 'error',
      'no-var': 'error',
    },
  },
  {
    // Browser code: DOM rules apply here (scripts and tests may read HTML freely).
    files: ['public/js/**/*.js'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    rules: {
      'no-restricted-properties': ['error', ...noHtmlSinks],
    },
  },
];
