#!/usr/bin/env node
// Admin tasks for the family relay. Reads the relay URL from relay/config.json and the admin
// key from the secrets file written by deploy-relay.mjs.
//
//   node scripts/relay-admin.mjs --secrets-file <path> family <setup-code> mohammad:محمد bayan:بيان
//   node scripts/relay-admin.mjs --secrets-file <path> code <person-id> [code]   (random 6 digits if omitted)
//   node scripts/relay-admin.mjs --secrets-file <path> state
//   node scripts/relay-admin.mjs --secrets-file <path> send <from-id> <to-id|all> <text> [--dhikr <preset-id>]
//
// The people in `family` must be in the same order as in the setup code. Behind an HTTPS proxy
// on Node 22, run with NODE_USE_ENV_PROXY=1.
import { readFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const take = (k) => { const i = args.indexOf(k); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const secretsFile = take('--secrets-file');
const dhikr = take('--dhikr');
if (!secretsFile) { console.error('--secrets-file <path> is required'); process.exit(1); }
const { ADMIN_KEY } = JSON.parse(readFileSync(secretsFile, 'utf8'));
const { url } = JSON.parse(readFileSync(join(ROOT, 'relay/config.json'), 'utf8'));

async function call(method, path, body) {
  const res = await fetch(url + path, { method, headers: { Authorization: `Admin ${ADMIN_KEY}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(data)}`);
  return data;
}

const [cmd, ...rest] = args;
if (cmd === 'family') {
  const [setup, ...people] = rest;
  const list = people.map((x) => { const [id, ...name] = x.split(':'); return { id, name: name.join(':') }; });
  console.log(JSON.stringify(await call('PUT', '/v1/admin/family', { setup, people: list }), null, 1));
} else if (cmd === 'code') {
  const [person, given] = rest;
  const code = given || String(randomInt(0, 1_000_000)).padStart(6, '0');
  await call('POST', '/v1/admin/code', { person, code });
  console.log(`code for ${person}: ${code}`);
} else if (cmd === 'state') {
  console.log(JSON.stringify(await call('GET', '/v1/admin/state'), null, 1));
} else if (cmd === 'send') {
  const [from, to, ...text] = rest;
  console.log(JSON.stringify(await call('POST', '/v1/send', { from, to, text: text.join(' '), kind: dhikr ? 'dhikr' : 'msg', preset: dhikr || null })));
} else {
  console.error('commands: family | code | state | send');
  process.exit(1);
}
