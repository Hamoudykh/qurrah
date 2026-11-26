#!/usr/bin/env node
// Update check: an app update while a page is open must never mix old and new files.
// Case: a lazily loaded screen of the new version needs a new export from a module the open
// page already loaded (this broke a real phone once). Serves a copy of the site with
// GitHub-Pages-like caching (max-age=600), publishes "version B", and checks that the page
// reloads into B, only B's files are cached, and the new screen works.
// Usage: node scripts/update-check.mjs   (needs playwright)
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const site = mkdtempSync(join(tmpdir(), 'qurrah-update-'));
execSync(`cd '${repo}' && git ls-files -z --cached --others --exclude-standard | xargs -0 -I{} cp --parents {} '${site}/'`);
// GitHub Pages sends Cache-Control: max-age=600
const serve = `${site}/scripts/serve.mjs`;
writeFileSync(serve, readFileSync(serve, 'utf8').replace("'cache-control': 'no-cache'", "'cache-control': file.endsWith('sw.js') ? 'no-cache' : 'max-age=600'"));
const require = createRequire(`${repo}/package.json`);
const { chromium } = require('playwright');
const { ACCESS } = await import(`${repo}/js/core/access.js`);
const PORT = 20000 + Math.floor(Math.random() * 20000); // a fresh port: never a leftover server
const server = spawn(process.execPath, [serve, String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('exit', () => reject(new Error('server did not start'))); });
const BASE = `http://localhost:${PORT}/`;
const browser = await chromium.launch();
let failed = 0;
const report = (ok, text) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
await ctx.addInitScript((id) => {
  localStorage.setItem('qurrah:access', id);
  if (!localStorage.getItem('qurrah:v1')) localStorage.setItem('qurrah:v1', JSON.stringify({ v: 2, onboarded: true, settings: { lang: 'en', langChosen: true } }));
}, ACCESS.id);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
let loads = 0;
const t0 = Date.now();
page.on('load', () => { loads++; });
page.on('framenavigated', (f) => { if (f === page.mainFrame() && process.env.DEBUG) console.log(`navigated at ${Date.now() - t0} ms`); });

const cdp = await ctx.newCDPSession(page);
const seen = new Set();
cdp.on('ServiceWorker.workerVersionUpdated', (e) => { for (const v of e.versions) { const k = `${v.versionId}:${v.status}:${(v.controlledClients || []).length}`; if (!seen.has(k) && process.env.DEBUG) { seen.add(k); console.log(`[sw] version ${v.versionId} ${v.runningStatus}/${v.status} clients=${(v.controlledClients || []).length} at ${Date.now() - t0} ms`); } } });
await cdp.send('ServiceWorker.enable');
await page.goto(BASE);
await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 });
await page.waitForSelector('#hero');
// like a real phone opening the app again: the page starts under the service worker
await page.reload();
await page.waitForSelector('#hero');
if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) throw new Error('not controlled');


if (process.env.DEBUG) console.log(`--- publishing B at ${Date.now() - t0} ms`);
// Publish version B: sources.js (lazy) imports a NEW export from ui.js (already loaded by the page).
const ui = `${site}/js/views/ui.js`;
writeFileSync(ui, readFileSync(ui, 'utf8') + "\nexport const NEW_MARK = 'NEW-VERSION-MARK';\n");
const src = `${site}/js/views/sources.js`;
let s = readFileSync(src, 'utf8');
s = s.replace(/import \{([^}]*)\} from '\.\/ui\.js';/, (m, names) => `import {${names}, NEW_MARK } from './ui.js';`);
s = s.replace(/(export async function render\(ctx\) \{)/, `$1\n  window.__mark = NEW_MARK;`);
writeFileSync(src, s);
const sw = `${site}/sw.js`;
writeFileSync(sw, readFileSync(sw, 'utf8').replace(/const VERSION = '[^']+';/, "const VERSION = 'v-test-B';"));


await page.evaluate(() => {
  window.__pageId = Math.random();
  navigator.serviceWorker.addEventListener('controllerchange', () => console.log('[page] controllerchange'));
  navigator.serviceWorker.addEventListener('message', (e) => console.log('[page] message ' + JSON.stringify(e.data)));
});
const pageId = await page.evaluate(() => window.__pageId);
page.on('console', (m) => { if (process.env.DEBUG && m.text().startsWith('[page]')) console.log(m.text(), `at ${Date.now() - t0} ms`); });
const before = loads;
await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg.update(); });
if (process.env.DEBUG) console.log(`update() returned at ${Date.now() - t0} ms`);
for (let i = 0; i < 120 && loads === before; i++) await page.waitForTimeout(250);
if (process.env.DEBUG) console.log(`loads ${loads} at ${Date.now() - t0} ms`);
report(loads > before, `the open page reloads after the update (loads ${before} → ${loads})`);
await page.waitForSelector('#hero', { timeout: 15000 });
const caches = await page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('qurrah-shell-')));
report(caches.length === 1 && caches[0] === 'qurrah-shell-v-test-B', `only the new version's files are cached (${caches.join(', ')})`);
await page.evaluate(() => { location.hash = '#/sources'; });
await page.waitForTimeout(1500);
const title = await page.evaluate(() => window.__mark);
const errorCard = await page.$('.card.error');
report(title === 'NEW-VERSION-MARK', 'a new screen that needs a new export loads');
report(!(await page.evaluate(() => sessionStorage.getItem('qurrah:healed'))), 'no self-repair was needed (the update itself was clean)');
report(!errorCard, `no error card${errorCard ? `: ${await errorCard.textContent()}` : ''}`);

report(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
await browser.close();
server.kill();
process.exit(failed ? 1 : 0);
