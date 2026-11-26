#!/usr/bin/env node
// Deploy the family relay (relay/) to Cloudflare Workers through the Cloudflare API.
//
//   node scripts/deploy-relay.mjs --secrets-file <path> --init-secrets   first deploy
//   node scripts/deploy-relay.mjs                                        later deploys (code only)
//
// Needs a Cloudflare API token made from the "Edit Cloudflare Workers" template, in CF_API_TOKEN
// (or a proxy that adds it). Behind an HTTPS proxy on Node 22, run with NODE_USE_ENV_PROXY=1.
//
// --init-secrets creates the VAPID key pair, the admin key and the code pepper, uploads them as
// Worker secrets and writes them to --secrets-file (keep that file private, never commit it).
// Public values (relay URL, VAPID public key) go to relay/config.json, js/core/relay.js and the
// Content-Security-Policy in index.html.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { b64uEncode } from '../relay/lib.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://api.cloudflare.com/client/v4';
const NAME = 'qurrah-relay';
const SUBJECT = 'https://hamoudykh.github.io/qurrah/';
const args = process.argv.slice(2);
const arg = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const init = args.includes('--init-secrets');
const secretsFile = arg('--secrets-file');
const token = process.env.CF_API_TOKEN || 'proxy-injected';

async function cf(path, init = {}) {
  const res = await fetch(API + path, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!data.success) throw new Error(`${init.method || 'GET'} ${path} → ${res.status} ${JSON.stringify(data.errors || data).slice(0, 400)}`);
  return data.result;
}
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const configPath = join(ROOT, 'relay/config.json');
const readConfig = () => { try { return JSON.parse(readFileSync(configPath, 'utf8')); } catch { return {}; } };

// 1. account
const accounts = await cf('/accounts');
const account = process.env.CF_ACCOUNT_ID || accounts[0]?.id;
if (!account) throw new Error('No Cloudflare account visible to this token.');
console.log(`account: ${accounts.find((a) => a.id === account)?.name || account}`);

// 2. KV namespace
const spaces = await cf(`/accounts/${account}/storage/kv/namespaces?per_page=100`);
let kv = spaces.find((n) => n.title === NAME);
if (!kv) kv = await cf(`/accounts/${account}/storage/kv/namespaces`, json('POST', { title: NAME }));
console.log(`kv: ${kv.id}`);

// 3. secrets
let vapidPublic = readConfig().vapidPublic;
const secretBindings = [];
if (init) {
  if (!secretsFile) throw new Error('--init-secrets needs --secrets-file <path>');
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', k.privateKey);
  vapidPublic = b64uEncode(new Uint8Array(await crypto.subtle.exportKey('raw', k.publicKey)));
  const secrets = {
    VAPID_PRIVATE_JWK: JSON.stringify(jwk),
    ADMIN_KEY: b64uEncode(crypto.getRandomValues(new Uint8Array(32))),
    CODE_PEPPER: b64uEncode(crypto.getRandomValues(new Uint8Array(32))),
  };
  writeFileSync(secretsFile, JSON.stringify({ ...secrets, vapidPublic }, null, 2), { mode: 0o600 });
  for (const [name, text] of Object.entries(secrets)) secretBindings.push({ type: 'secret_text', name, text });
  console.log(`secrets written to ${secretsFile}`);
}
if (!vapidPublic) throw new Error('No VAPID public key yet: run once with --init-secrets.');

// 4. upload the Worker (two ES modules)
const metadata = {
  main_module: 'worker.js',
  compatibility_date: '2025-06-01',
  bindings: [
    { type: 'kv_namespace', name: 'KV', namespace_id: kv.id },
    { type: 'plain_text', name: 'VAPID_PUBLIC', text: vapidPublic },
    { type: 'plain_text', name: 'VAPID_SUBJECT', text: SUBJECT },
    ...secretBindings,
  ],
  ...(init ? {} : { keep_bindings: ['secret_text'] }),
};
const form = new FormData();
form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
for (const f of ['worker.js', 'lib.js']) form.append(f, new Blob([readFileSync(join(ROOT, 'relay', f))], { type: 'application/javascript+module' }), f);
await cf(`/accounts/${account}/workers/scripts/${NAME}`, { method: 'PUT', body: form });
console.log('worker uploaded');

// 5. workers.dev address
let sub;
try { sub = (await cf(`/accounts/${account}/workers/subdomain`)).subdomain; } catch { sub = null; }
if (!sub) {
  for (const name of ['qurrah', `qurrah-${b64uEncode(crypto.getRandomValues(new Uint8Array(3))).toLowerCase().replace(/[^a-z0-9]/g, '')}`]) {
    try { sub = (await cf(`/accounts/${account}/workers/subdomain`, json('PUT', { subdomain: name }))).subdomain; break; } catch (e) { console.warn(e.message); }
  }
}
if (!sub) throw new Error('Could not set up a workers.dev subdomain. Open Workers & Pages once in the Cloudflare dashboard, then run this again.');
await cf(`/accounts/${account}/workers/scripts/${NAME}/subdomain`, json('POST', { enabled: true, previews_enabled: false }));
const url = `https://${NAME}.${sub}.workers.dev`;

// 6. public config into the app
writeFileSync(configPath, `${JSON.stringify({ url, vapidPublic, subject: SUBJECT }, null, 2)}\n`);
const relayJs = join(ROOT, 'js/core/relay.js');
writeFileSync(relayJs, readFileSync(relayJs, 'utf8')
  .replace(/^export const RELAY_URL = .*;$/m, `export const RELAY_URL = '${url}';`)
  .replace(/^export const VAPID_PUBLIC = .*;$/m, `export const VAPID_PUBLIC = '${vapidPublic}';`));
const indexHtml = join(ROOT, 'index.html');
const html = readFileSync(indexHtml, 'utf8');
if (!html.includes(url)) writeFileSync(indexHtml, html.replace(/connect-src 'self' (https:\/\/[^ ]+\.workers\.dev )?/, `connect-src 'self' ${url} `));
console.log(`relay: ${url}`);
