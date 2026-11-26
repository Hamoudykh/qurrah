import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

async function jsFiles(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await jsFiles(p)));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function exportsOf(src) {
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) for (const part of m[1].split(',')) { const n = part.trim().split(/\s+as\s+/).pop(); if (n) names.add(n); }
  if (/export\s+default\b/.test(src)) names.add('default');
  return names;
}

test('every named import in the app matches an export of the imported file', async () => {
  const files = [...(await jsFiles(join(root, 'js'))), ...(await jsFiles(join(root, 'relay')))];
  const problems = [];
  for (const f of files) {
    const src = await readFile(f, 'utf8');
    for (const m of src.matchAll(/import\s*(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*'(\.[^']+)'/g)) {
      const target = resolve(dirname(f), m[3]);
      let tsrc;
      try { tsrc = await readFile(target, 'utf8'); } catch { problems.push(`${f}: missing file ${m[3]}`); continue; }
      const ex = exportsOf(tsrc);
      if (m[1] && !ex.has('default')) problems.push(`${f}: no default export in ${m[3]}`);
      for (const part of (m[2] || '').split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0];
        if (name && !ex.has(name)) problems.push(`${f.replace(root, '')}: '${name}' is not exported by ${m[3]}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});
