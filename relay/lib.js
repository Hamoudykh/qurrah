// Qurrah relay: a tiny Cloudflare Worker that lets family members send each other messages and
// dhikr as phone notifications. Phones cannot push to each other directly (push services do not
// accept browser requests), so this relay sits in the middle.
//
// What it stores (Cloudflare KV): the family list (names + places, as in a setup link), a hash
// of each personal code, device tokens (hashed), each phone's push subscription, and the last
// 100 messages per person. No analytics, no logs of message content.
//
// Web Push is implemented with Web Crypto only (RFC 8291 aes128gcm payload encryption, RFC 8292
// VAPID), so the same code runs on Workers and in Node tests.

const enc = new TextEncoder();
const NUL = new Uint8Array([0]);

// ---------- bytes ----------
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export function b64uEncode(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64uDecode(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64uText = (text) => b64uEncode(enc.encode(text));
export async function sha256hex(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const randomId = (n = 12) => b64uEncode(crypto.getRandomValues(new Uint8Array(n)));

/** Digits only; Arabic-Indic and Eastern Arabic digits become 0-9 (same rule as the app). */
export function normalizeCode(input) {
  let out = '';
  for (const ch of String(input ?? '')) {
    const c = ch.charCodeAt(0);
    if (c >= 48 && c <= 57) out += ch;
    else if (c >= 0x660 && c <= 0x669) out += String(c - 0x660);
    else if (c >= 0x6F0 && c <= 0x6F9) out += String(c - 0x6F0);
  }
  return out;
}

// ---------- Web Push ----------
async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/**
 * Encrypt a push payload for one subscription (RFC 8291, aes128gcm, one record).
 * `opts.salt` / `opts.asKeys` are only for tests.
 */
export async function encryptPayload(subscription, plaintext, opts = {}) {
  const uaPublic = b64uDecode(subscription.keys.p256dh);
  const authSecret = b64uDecode(subscription.keys.auth);
  const salt = opts.salt || crypto.getRandomValues(new Uint8Array(16));
  const as = opts.asKeys || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdh, concat(enc.encode('WebPush: info'), NUL, uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, concat(enc.encode('Content-Encoding: aes128gcm'), NUL), 16);
  const nonce = await hkdf(salt, ikm, concat(enc.encode('Content-Encoding: nonce'), NUL), 12);
  const data = typeof plaintext === 'string' ? enc.encode(plaintext) : plaintext;
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(data, new Uint8Array([2]))));
  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, ct);
}

/** VAPID Authorization header value (RFC 8292). `privateKey` is an ECDSA P-256 CryptoKey. */
export async function vapidAuth(endpoint, { publicKey, privateKey, subject }, now = Date.now()) {
  const head = b64uText(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64uText(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, enc.encode(`${head}.${claims}`)));
  return `vapid t=${head}.${claims}.${b64uEncode(sig)}, k=${publicKey}`;
}

const vapidCache = new WeakMap();
async function vapidKeys(env) {
  if (vapidCache.has(env)) return vapidCache.get(env);
  const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const privateKey = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const v = { publicKey: env.VAPID_PUBLIC, privateKey, subject: env.VAPID_SUBJECT || 'https://hamoudykh.github.io/qurrah/' };
  vapidCache.set(env, v);
  return v;
}

/** Send one push. Returns the push service's HTTP status (0 on network error). */
export async function sendPush(env, subscription, message, { ttl = 86400, urgency = 'high', fetchImpl = fetch } = {}) {
  const body = await encryptPayload(subscription, JSON.stringify(message));
  try {
    const res = await fetchImpl(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidAuth(subscription.endpoint, await vapidKeys(env)),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(ttl),
        Urgency: urgency,
      },
      body,
    });
    return res.status;
  } catch {
    return 0;
  }
}

// Only real push services: the relay never posts to an arbitrary URL.
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
export function validSubscription(s) {
  try {
    const u = new URL(s.endpoint);
    if (u.protocol !== 'https:' || !PUSH_HOSTS.some((re) => re.test(u.hostname)) || s.endpoint.length > 1000) return false;
    return b64uDecode(s.keys.p256dh).length === 65 && b64uDecode(s.keys.auth).length === 16;
  } catch {
    return false;
  }
}

// ---------- HTTP ----------
const ORIGINS = ['https://hamoudykh.github.io'];
function corsHeaders(req) {
  const o = req.headers.get('Origin') || '';
  const allow = ORIGINS.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(o) ? o : ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
class HttpError extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }
const fail = (status, code) => { throw new HttpError(status, code); };

const MAX_TEXT = 600;
const LOGIN_TRIES = 10; // per IP per 15 minutes
const TITLES = {
  ar: { msg: 'رسالة من {name}', dhikr: 'ذِكر من {name}' },
  en: { msg: 'Message from {name}', dhikr: 'Dhikr from {name}' },
  he: { msg: 'הודעה מ-{name}', dhikr: 'זִכְר מ-{name}' },
};

async function readJSON(req) {
  try { return await req.json(); } catch { return fail(400, 'bad_json'); }
}
const kvGet = (env, key) => env.KV.get(key, 'json');
const kvPut = (env, key, value, opts) => env.KV.put(key, JSON.stringify(value), opts);

async function family(env) {
  return (await kvGet(env, 'family')) || { rev: 0, people: [], setup: '' };
}

async function authenticate(req, env) {
  const h = req.headers.get('Authorization') || '';
  if (h.startsWith('Admin ')) {
    if (!env.ADMIN_KEY || h.slice(6) !== env.ADMIN_KEY) fail(401, 'unauthorized');
    return { admin: true, person: null };
  }
  if (!h.startsWith('Bearer ')) fail(401, 'unauthorized');
  const tok = await kvGet(env, `tok:${await sha256hex(h.slice(7))}`);
  if (!tok) fail(401, 'unauthorized');
  return { admin: false, person: tok.person };
}

async function route(req, env) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, '');
  const m = req.method;

  if (m === 'GET' && p === '/v1/health') return { ok: true, vapid: env.VAPID_PUBLIC || null };

  if (m === 'POST' && p === '/v1/login') {
    const ip = req.headers.get('CF-Connecting-IP') || 'local';
    const rlKey = `rl:${await sha256hex(ip)}`;
    const tries = (await kvGet(env, rlKey)) || 0;
    if (tries >= LOGIN_TRIES) fail(429, 'too_many_tries');
    const { code } = await readJSON(req);
    const c = normalizeCode(code);
    const hit = c.length >= 4 && c.length <= 12 ? await kvGet(env, `code:${await sha256hex(`${env.CODE_PEPPER}:${c}`)}`) : null;
    if (!hit) { await kvPut(env, rlKey, tries + 1, { expirationTtl: 900 }); fail(401, 'wrong_code'); }
    const token = randomId(32);
    await kvPut(env, `tok:${await sha256hex(token)}`, { person: hit.person, at: Date.now() });
    return { token, me: hit.person, family: await family(env) };
  }

  const who = await authenticate(req, env);

  if (p.startsWith('/v1/admin/')) {
    if (!who.admin) fail(403, 'forbidden');
    if (m === 'PUT' && p === '/v1/admin/family') {
      const { people, setup } = await readJSON(req);
      if (!Array.isArray(people) || !people.every((x) => /^[a-z0-9-]{1,24}$/.test(x.id) && typeof x.name === 'string')) fail(400, 'bad_family');
      const prev = await family(env);
      const next = { rev: prev.rev + 1, people: people.map((x) => ({ id: x.id, name: x.name.slice(0, 40) })), setup: String(setup || '') };
      await kvPut(env, 'family', next);
      return next;
    }
    if (m === 'POST' && p === '/v1/admin/code') {
      const { person, code } = await readJSON(req);
      const c = normalizeCode(code);
      if (c.length < 4 || c.length > 12 || !(await family(env)).people.some((x) => x.id === person)) fail(400, 'bad_code');
      await kvPut(env, `code:${await sha256hex(`${env.CODE_PEPPER}:${c}`)}`, { person });
      return { ok: true };
    }
    if (m === 'DELETE' && p === '/v1/admin/code') {
      const c = normalizeCode((await readJSON(req)).code);
      await env.KV.delete(`code:${await sha256hex(`${env.CODE_PEPPER}:${c}`)}`);
      return { ok: true };
    }
    if (m === 'GET' && p === '/v1/admin/state') {
      const f = await family(env);
      const devices = {};
      for (const x of f.people) devices[x.id] = ((await kvGet(env, `subs:${x.id}`)) || []).length;
      return { family: f, devices };
    }
    fail(404, 'not_found');
  }

  if (m === 'GET' && p === '/v1/me') return { me: who.person, family: await family(env) };

  if (m === 'POST' && p === '/v1/subscribe') {
    if (who.admin) fail(403, 'forbidden');
    const { subscription, lang } = await readJSON(req);
    if (!subscription || !validSubscription(subscription)) fail(400, 'bad_subscription');
    const key = `subs:${who.person}`;
    const list = ((await kvGet(env, key)) || []).filter((s) => s.endpoint !== subscription.endpoint);
    list.push({ endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth }, lang: TITLES[lang] ? lang : 'ar', at: Date.now() });
    await kvPut(env, key, list.slice(-6));
    return { ok: true, devices: Math.min(list.length, 6) };
  }

  if (m === 'POST' && p === '/v1/unsubscribe') {
    if (who.admin) fail(403, 'forbidden');
    const { endpoint } = await readJSON(req);
    const key = `subs:${who.person}`;
    await kvPut(env, key, ((await kvGet(env, key)) || []).filter((s) => s.endpoint !== endpoint));
    return { ok: true };
  }

  if (m === 'GET' && p === '/v1/inbox') {
    if (who.admin) fail(403, 'forbidden');
    return { messages: (await kvGet(env, `inbox:${who.person}`)) || [] };
  }

  if (m === 'POST' && p === '/v1/send') {
    const body = await readJSON(req);
    const f = await family(env);
    const from = who.admin ? body.from : who.person;
    const sender = f.people.find((x) => x.id === from);
    if (!sender) fail(400, 'bad_sender');
    const kind = body.kind === 'dhikr' ? 'dhikr' : 'msg';
    const text = String(body.text || '').trim().slice(0, MAX_TEXT);
    if (!text) fail(400, 'empty');
    const preset = typeof body.preset === 'string' && /^[a-z0-9-]{1,32}$/.test(body.preset) ? body.preset : null;
    const to = body.to === 'all' ? f.people.filter((x) => x.id !== from).map((x) => x.id) : [body.to];
    if (!to.length || !to.every((id) => f.people.some((x) => x.id === id) && id !== from)) fail(400, 'bad_recipient');

    const results = [];
    for (const rid of to) {
      const msg = { id: randomId(9), from, fromName: sender.name, to: rid, kind, text, preset, ts: Date.now() };
      const inboxKey = `inbox:${rid}`;
      const inbox = (await kvGet(env, inboxKey)) || [];
      inbox.unshift(msg);
      await kvPut(env, inboxKey, inbox.slice(0, 100));

      const subsKey = `subs:${rid}`;
      const subs = (await kvGet(env, subsKey)) || [];
      let delivered = 0;
      const keep = [];
      for (const s of subs) {
        const title = (TITLES[s.lang] || TITLES.ar)[kind].replace('{name}', sender.name);
        const status = await sendPush(env, s, { ...msg, title, lang: s.lang }, { fetchImpl: env.fetchImpl || fetch });
        if (status >= 200 && status < 300) delivered++;
        if (status !== 404 && status !== 410) keep.push(s); // gone: the phone unsubscribed or the app was removed
      }
      if (keep.length !== subs.length) await kvPut(env, subsKey, keep);
      results.push({ to: rid, devices: keep.length, delivered });
    }
    return { ok: true, results };
  }

  fail(404, 'not_found');
}

export async function handle(req, env) {
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  try {
    const data = await route(req, env);
    return new Response(JSON.stringify(data), { status: 200, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    const code = e instanceof HttpError ? e.code : 'server_error';
    return new Response(JSON.stringify({ error: code }), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
}
