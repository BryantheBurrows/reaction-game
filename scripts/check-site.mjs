#!/usr/bin/env node
// Static-site checks for CI. No dependencies; run with: node scripts/check-site.mjs [file.html ...]
//
// For each HTML file (default: index.html):
//   - every inline <script> must parse (classic or module),
//   - every JSON <script> (e.g. application/ld+json) must be valid JSON,
//   - every local file it references (src, href, url(...)) must exist.
// Extra JS files can be syntax-checked with --js path/to/file.mjs.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const jsFiles = [];
const htmlFiles = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--js') jsFiles.push(args[++i]);
  else htmlFiles.push(args[i]);
}
if (htmlFiles.length === 0) htmlFiles.push('index.html');

const problems = [];
const tmp = mkdtempSync(join(tmpdir(), 'check-site-'));
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

function checkSyntax(code, isModule, label) {
  const file = join(tmp, `snippet-${Math.random().toString(36).slice(2)}.${isModule ? 'mjs' : 'cjs'}`);
  writeFileSync(file, code);
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    const detail = result.stderr.split('\n').filter((l) => /Error/.test(l) || /^\s+\^/.test(l)).slice(0, 2).join(' ').trim();
    problems.push(`${label}: does not parse (${detail || 'syntax error'})`);
  }
}

for (const htmlFile of htmlFiles) {
  const html = readFileSync(htmlFile, 'utf8');
  const base = dirname(resolve(htmlFile));

  // Inline scripts.
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let count = 0;
  for (const m of html.matchAll(scriptRe)) {
    const attrs = m[1];
    const body = m[2];
    if (/\bsrc\s*=/.test(attrs) || !body.trim()) continue;
    const type = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i)?.[1] ?? '').toLowerCase();
    const label = `${htmlFile}:${lineOf(html, m.index)} <script${type ? ` type="${type}"` : ''}>`;
    if (/json/.test(type)) {
      try { JSON.parse(body); } catch (err) { problems.push(`${label}: invalid JSON (${err.message})`); }
    } else if (!type || /javascript|ecmascript|^module$/.test(type)) {
      checkSyntax(body, type === 'module', label);
      count++;
    }
  }

  // Local references: src/href attributes and CSS url(...), in markup and CSS
  // only. Script bodies are skipped: they build URLs at runtime.
  const markup = html.replace(scriptRe, (_all, attrs) => `<script${attrs}></script>`);
  const css = [
    ...[...markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]),
    ...[...markup.matchAll(/\bstyle\s*=\s*"([^"]*)"/gi)].map((m) => m[1]),
    ...[...markup.matchAll(/\bstyle\s*=\s*'([^']*)'/gi)].map((m) => m[1]),
  ].join('\n');
  const refs = new Set();
  for (const m of markup.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) refs.add(m[1]);
  for (const m of css.matchAll(/(?<![\w-])url\(\s*["']?([^"')]+)["']?\s*\)/gi)) refs.add(m[1]);
  for (const ref of refs) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\$\{)/i.test(ref) || ref.includes('${')) continue; // external, data:, anchors, templates
    const path = decodeURIComponent(ref.split(/[?#]/)[0]);
    if (!path) continue;
    const target = path.startsWith('/') ? join(process.cwd(), path) : join(base, path);
    if (!existsSync(target)) problems.push(`${htmlFile}: references missing file "${ref}"`);
  }
  console.log(`${htmlFile}: ${count} inline script(s), ${refs.size} reference(s) checked`);
}

for (const file of jsFiles) checkSyntax(readFileSync(file, 'utf8'), /\.mjs$/.test(file), file);
if (jsFiles.length) console.log(`${jsFiles.length} JS file(s) checked`);

rmSync(tmp, { recursive: true, force: true });
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('All checks passed.');
