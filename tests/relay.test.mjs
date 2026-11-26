import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, encryptPayload, vapidAuth, b64uEncode, b64uDecode, concat, validSubscription } from '../relay/lib.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

// ---- an independent receiver (the phone's side), using plain HMAC for HKDF ----
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
async function hkdfManual(salt, ikm, info, len) {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, len);
}
async function makeReceiver() {
  const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { keys, pub, auth, subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/test-device', keys: { p256dh: b64uEncode(pub), auth: b64uEncode(auth) } } };
}
async function receive(r, body) {
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idlen = body[20];
  const asPub = body.slice(21, 21 + idlen);
  const ct = body.slice(21 + idlen);
  assert.equal(rs, 4096);
  assert.equal(idlen, 65);
  const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, r.keys.privateKey, 256));
  const ikm = await hkdfManual(r.auth, shared, concat(enc.encode('WebPush: info'), new Uint8Array([0]), r.pub, asPub), 32);
  const cek = await hkdfManual(salt, ikm, concat(enc.encode('Content-Encoding: aes128gcm'), new Uint8Array([0])), 16);
  const nonce = await hkdfManual(salt, ikm, concat(enc.encode('Content-Encoding: nonce'), new Uint8Array([0])), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ct));
  let end = padded.length - 1;
  while (end > 0 && padded[end] === 0) end--;
  assert.equal(padded[end], 2, 'last-record delimiter');
  return dec.decode(padded.slice(0, end));
}

async function vapidPair() {
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    jwk: await crypto.subtle.exportKey('jwk', k.privateKey),
    pub: b64uEncode(new Uint8Array(await crypto.subtle.exportKey('raw', k.publicKey))),
    privateKey: k.privateKey,
  };
}

test('payload encryption follows RFC 8291 (decrypts on the receiving side)', async () => {
  const r = await makeReceiver();
  const text = JSON.stringify({ text: 'سبحان الله وبحمده', n: 1 });
  const body = await encryptPayload(r.subscription, text);
  assert.equal(await receive(r, body), text);
  // the same input twice gives different ciphertexts (fresh salt and key each time)
  assert.notDeepEqual(await encryptPayload(r.subscription, text), body);
});

test('VAPID header is a valid ES256 JWT for the push service origin', async () => {
  const v = await vapidPair();
  const h = await vapidAuth('https://web.push.apple.com/abc', { publicKey: v.pub, privateKey: v.privateKey, subject: 'https://example.org/' }, 1_700_000_000_000);
  const m = h.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(m, h);
  const claims = JSON.parse(dec.decode(b64uDecode(m[2])));
  assert.deepEqual(claims, { aud: 'https://web.push.apple.com', exp: 1_700_000_000 + 12 * 3600, sub: 'https://example.org/' });
  assert.equal(JSON.parse(dec.decode(b64uDecode(m[1]))).alg, 'ES256');
  const pubKey = await crypto.subtle.importKey('raw', b64uDecode(m[4]), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, b64uDecode(m[3]), enc.encode(`${m[1]}.${m[2]}`)));
});

test('only real push services are accepted as subscription endpoints', async () => {
  const r = await makeReceiver();
  assert.ok(validSubscription(r.subscription));
  assert.ok(validSubscription({ ...r.subscription, endpoint: 'https://web.push.apple.com/QXYZ' }));
  assert.ok(!validSubscription({ ...r.subscription, endpoint: 'https://evil.example/push' }));
  assert.ok(!validSubscription({ ...r.subscription, endpoint: 'http://fcm.googleapis.com/x' }));
  assert.ok(!validSubscription({ ...r.subscription, keys: { p256dh: 'AAAA', auth: r.subscription.keys.auth } }));
});

// ---- the whole relay, with an in-memory KV and a fake push service ----
function memKV() {
  const m = new Map();
  return {
    m,
    async get(k, type) { const v = m.get(k); return v == null ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
  };
}

test('relay: codes, login limits, subscribe, send, inbox, dead devices, CORS', async () => {
  const v = await vapidPair();
  const pushed = [];
  let pushStatus = 201;
  const env = {
    KV: memKV(), VAPID_PUBLIC: v.pub, VAPID_PRIVATE_JWK: JSON.stringify(v.jwk), ADMIN_KEY: 'admin-test', CODE_PEPPER: 'pepper',
    fetchImpl: async (url, init) => { pushed.push({ url, init }); return new Response(null, { status: pushStatus }); },
  };
  const call = async (method, path, { body, auth, ip = '1.1.1.1', origin = 'https://hamoudykh.github.io' } = {}) => {
    const headers = { Origin: origin, 'CF-Connecting-IP': ip };
    if (auth) headers.Authorization = auth;
    if (body) headers['Content-Type'] = 'application/json';
    const res = await handle(new Request(`https://relay.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
    return { status: res.status, cors: res.headers.get('Access-Control-Allow-Origin'), data: res.status === 204 ? null : await res.json() };
  };
  const admin = 'Admin admin-test';

  const pre = await call('OPTIONS', '/v1/send');
  assert.equal(pre.status, 204);
  assert.equal(pre.cors, 'https://hamoudykh.github.io');
  assert.equal((await call('GET', '/v1/health', { origin: 'https://evil.example' })).cors, 'https://hamoudykh.github.io');
  assert.equal((await call('GET', '/v1/health', { origin: 'http://localhost:8093' })).cors, 'http://localhost:8093');

  // admin sets up the family and personal codes
  assert.equal((await call('PUT', '/v1/admin/family', { body: { people: [] }, auth: 'Admin wrong' })).status, 401);
  const fam = await call('PUT', '/v1/admin/family', { auth: admin, body: { setup: 'abc', people: [{ id: 'mohammad', name: 'محمد' }, { id: 'bayan', name: 'بيان' }] } });
  assert.equal(fam.data.rev, 1);
  assert.equal((await call('POST', '/v1/admin/code', { auth: admin, body: { person: 'mohammad', code: '111111' } })).status, 200);
  assert.equal((await call('POST', '/v1/admin/code', { auth: admin, body: { person: 'bayan', code: '222222' } })).status, 200);
  assert.equal((await call('POST', '/v1/admin/code', { auth: admin, body: { person: 'nobody', code: '333333' } })).status, 400);
  assert.ok(![...env.KV.m.keys()].some((k) => k.includes('222222')), 'codes are stored hashed');

  // login: wrong codes are limited per IP
  assert.equal((await call('POST', '/v1/login', { body: { code: '999999' }, ip: '9.9.9.9' })).status, 401);
  for (let i = 0; i < 9; i++) await call('POST', '/v1/login', { body: { code: '999999' }, ip: '9.9.9.9' });
  assert.equal((await call('POST', '/v1/login', { body: { code: '222222' }, ip: '9.9.9.9' })).status, 429);

  const b = await call('POST', '/v1/login', { body: { code: '٢٢٢٢٢٢' } });
  assert.equal(b.status, 200);
  assert.equal(b.data.me, 'bayan');
  assert.equal(b.data.family.setup, 'abc');
  const bayan = `Bearer ${b.data.token}`;
  const m = await call('POST', '/v1/login', { body: { code: '111111' } });
  const mohammad = `Bearer ${m.data.token}`;
  assert.equal((await call('GET', '/v1/me', { auth: bayan })).data.me, 'bayan');
  assert.equal((await call('GET', '/v1/me', { auth: 'Bearer nope' })).status, 401);

  // Bayan's phone subscribes
  const r = await makeReceiver();
  assert.equal((await call('POST', '/v1/subscribe', { auth: bayan, body: { subscription: { ...r.subscription, endpoint: 'https://evil.example/x' } } })).status, 400);
  assert.equal((await call('POST', '/v1/subscribe', { auth: bayan, body: { subscription: r.subscription, lang: 'ar' } })).data.devices, 1);

  // Mohammad sends a dhikr: it is pushed (encrypted) and kept in her inbox
  const sent = await call('POST', '/v1/send', { auth: mohammad, body: { to: 'bayan', kind: 'dhikr', preset: 'subhan-bihamdih', text: 'سبحان الله وبحمده' } });
  assert.deepEqual(sent.data.results, [{ to: 'bayan', devices: 1, delivered: 1 }]);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].url, r.subscription.endpoint);
  assert.equal(pushed[0].init.headers['Content-Encoding'], 'aes128gcm');
  assert.match(pushed[0].init.headers.Authorization, /^vapid t=.+, k=/);
  const payload = JSON.parse(await receive(r, pushed[0].init.body));
  assert.equal(payload.text, 'سبحان الله وبحمده');
  assert.equal(payload.title, 'ذِكر من محمد');
  assert.equal(payload.from, 'mohammad');
  assert.equal(payload.preset, 'subhan-bihamdih');
  const inbox = await call('GET', '/v1/inbox', { auth: bayan });
  assert.equal(inbox.data.messages.length, 1);
  assert.equal(inbox.data.messages[0].id, payload.id);

  // a phone that removed the app (410) is dropped; the message still waits in the inbox
  pushStatus = 410;
  const again = await call('POST', '/v1/send', { auth: mohammad, body: { to: 'bayan', text: 'السلام عليكم' } });
  assert.deepEqual(again.data.results, [{ to: 'bayan', devices: 0, delivered: 0 }]);
  assert.equal((await call('GET', '/v1/inbox', { auth: bayan })).data.messages.length, 2);

  // bad sends
  assert.equal((await call('POST', '/v1/send', { auth: mohammad, body: { to: 'mohammad', text: 'x' } })).status, 400);
  assert.equal((await call('POST', '/v1/send', { auth: mohammad, body: { to: 'someone', text: 'x' } })).status, 400);
  assert.equal((await call('POST', '/v1/send', { auth: mohammad, body: { to: 'bayan', text: '   ' } })).status, 400);
  assert.equal((await call('POST', '/v1/send', { auth: mohammad, body: { to: 'all', text: 'للجميع' } })).data.results.length, 1);
  assert.equal((await call('GET', '/v1/admin/state', { auth: bayan })).status, 403);
  assert.deepEqual((await call('GET', '/v1/admin/state', { auth: admin })).data.devices, { mohammad: 0, bayan: 0 });
});
