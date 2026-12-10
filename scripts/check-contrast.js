// Checks that every text/background token pair in public/css/tokens.css meets
// WCAG 2.2 AA contrast (4.5:1 for text), in both the light and dark themes.
// Run with: npm run check:contrast   (exits 1 if any pair fails)
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = await readFile(path.join(root, 'public/css/tokens.css'), 'utf8');

const MIN_RATIO = 4.5;

// [foreground token, background token]
const PAIRS = [
  ['--color-text', '--color-bg'],
  ['--color-text', '--color-surface'],
  ['--color-text-muted', '--color-bg'],
  ['--color-text-muted', '--color-surface'],
  ['--color-text-muted', '--color-surface-sunken'],
  ['--color-link', '--color-surface'],
  ['--color-link', '--color-bg'],
  ['--color-on-primary', '--color-primary'],
  ['--color-on-primary', '--color-primary-hover'],
  ['--color-danger', '--color-surface'],
  ['--color-danger', '--color-danger-bg'],
  ['--color-success', '--color-success-bg'],
  ['--color-info', '--color-info-bg'],
  ...['sev1', 'sev2', 'sev3', 'sev4'].map((s) => [`--${s}-fg`, `--${s}-bg`]),
  ...['triggered', 'acknowledged', 'mitigated', 'resolved'].map((s) => [
    `--st-${s}-fg`,
    `--st-${s}-bg`,
  ]),
  ...['operational', 'degraded', 'partial', 'major'].map((s) => [`--svc-${s}-fg`, `--svc-${s}-bg`]),
];

/** Collect `--name: #hex;` declarations from a block of CSS. */
function readTokens(block) {
  const tokens = {};
  for (const [, name, value] of block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)) {
    tokens[name] = value;
  }
  return tokens;
}

function luminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const light = readTokens(css.slice(0, darkStart));
const dark = { ...light, ...readTokens(css.slice(darkStart)) };

let failures = 0;
for (const [theme, tokens] of [
  ['light', light],
  ['dark', dark],
]) {
  console.log(`\n${theme} theme`);
  for (const [fg, bg] of PAIRS) {
    if (!tokens[fg] || !tokens[bg]) {
      console.log(`  MISSING  ${fg} on ${bg}`);
      failures++;
      continue;
    }
    const ratio = contrast(tokens[fg], tokens[bg]);
    const ok = ratio >= MIN_RATIO;
    if (!ok) failures++;
    console.log(`  ${ok ? 'pass' : 'FAIL'}  ${ratio.toFixed(2).padStart(5)}:1  ${fg} on ${bg}`);
  }
}

console.log(failures ? `\n${failures} pair(s) below ${MIN_RATIO}:1` : '\nAll pairs pass.');
process.exitCode = failures ? 1 : 0;
