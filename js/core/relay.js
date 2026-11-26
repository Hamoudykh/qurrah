// Family messages through the Qurrah relay (see relay/ — a small Cloudflare Worker).
// A personal code connects this phone to a family member. The device token is kept in its own
// localStorage key (not in backups). Messages that arrive as notifications are also saved by
// the service worker in Cache Storage ("qurrah-inbox"), so they show even when offline.
import { getLang, L } from './i18n.js';
import { addPeople } from './store.js';
import { decodeSetup } from '../logic/people.js';
import { CITIES } from '../data/cities.js';

export const RELAY_URL = 'https://qurrah-relay.mkh57940.workers.dev';
export const VAPID_PUBLIC = 'BJ2KSviHOXkqKsKeVzFrpwWh-3jrMT2DluC8wQE_eRYf4PhMV2C5K0hg5W5DWZEzqRTsVuFZ0aCg50l0VVIxX14';
export const relayConfigured = () => !RELAY_URL.includes('example') && VAPID_PUBLIC.length > 80;

const KEY = 'qurrah:relay';
const INBOX_CACHE = 'qurrah-inbox';

let state = load();
const listeners = new Set();
function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}
function save(patch) {
  state = { ...state, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
  for (const fn of listeners) fn(state);
}
export const relay = () => state;
export const connected = () => !!state.token;
export const meId = () => state.me || null;
export const others = () => (state.family?.people || []).filter((p) => p.id !== state.me);
export const nameOf = (id) => (state.family?.people || []).find((p) => p.id === id)?.name || '';
export function onRelay(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export class RelayError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

async function api(path, { method = 'GET', body, token = state.token } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(RELAY_URL + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    if (res.status === 401 && token) save({ token: null }); // this phone was disconnected
    throw new RelayError(res.status, data?.error || 'error');
  }
  return data;
}

/** A personal code → { token, me, family }, or null when it is not a personal code. Throws offline / 429. */
export async function login(code) {
  if (!relayConfigured()) return null;
  try {
    return await api('/v1/login', { method: 'POST', body: { code }, token: null });
  } catch (e) {
    if (e instanceof RelayError && e.status === 401) return null;
    throw e;
  }
}

/** Put the family's people and places on this phone and mark who "me" is. */
export function applyFamily(family, me) {
  if (!family?.setup) return;
  try {
    const list = decodeSetup(family.setup, CITIES);
    const meIndex = (family.people || []).findIndex((p) => p.id === me);
    addPeople(list, { meIndex: meIndex >= 0 ? meIndex : null, labelOf: (pl) => L(pl.label) });
    save({ appliedRev: family.rev });
  } catch (e) {
    console.warn('family setup could not be applied', e);
  }
}

export function connect({ token, me, family }) {
  save({ token, me, family });
  applyFamily(family, me);
}

/** On app open: pick up family changes (names, places) made since last time. */
export async function refresh() {
  if (!connected()) return;
  const r = await api('/v1/me');
  save({ me: r.me, family: r.family });
  if ((r.family?.rev || 0) !== (state.appliedRev || 0)) applyFamily(r.family, r.me);
}

// ---------- notifications ----------
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';

/** 'on' | 'off' | 'denied' | 'install' (iPhone: open from the Home Screen first) | 'unsupported' */
export function pushStatus() {
  if (isIOS() && !isStandalone()) return 'install';
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return Notification.permission === 'granted' && state.pushEndpoint ? 'on' : 'off';
}

function b64uBytes(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

async function postSubscription(sub) {
  await api('/v1/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), lang: getLang() } });
  save({ pushEndpoint: sub.endpoint, pushLang: getLang(), pushSynced: Date.now() });
}

/** Ask for permission (must follow a tap) and register this phone for family notifications. */
export async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return perm;
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(VAPID_PUBLIC) });
  await postSubscription(sub);
  return 'granted';
}

/** Keep the relay's copy of this phone's subscription fresh (it can rotate; language can change). */
export async function syncPush() {
  if (!connected() || !pushSupported() || Notification.permission !== 'granted') return;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) { if (state.pushEndpoint) save({ pushEndpoint: null }); return; }
  const stale = sub.endpoint !== state.pushEndpoint || state.pushLang !== getLang() || Date.now() - (state.pushSynced || 0) > 3 * 864e5;
  if (stale) await postSubscription(sub);
}

// ---------- messages ----------
export async function send({ to, kind, text, preset }) {
  const r = await api('/v1/send', { method: 'POST', body: { to, kind, text, preset } });
  const sent = [{ id: `s-${Date.now()}`, from: state.me, to, kind, text, preset, ts: Date.now(), mine: true }, ...(state.sent || [])].slice(0, 100);
  save({ sent });
  return r;
}

async function cachedInbox() {
  try {
    const cache = await caches.open(INBOX_CACHE);
    const out = [];
    for (const req of await cache.keys()) {
      try { out.push(await (await cache.match(req)).json()); } catch { /* ignore */ }
    }
    return out;
  } catch {
    return [];
  }
}

/** Received (relay + notifications saved on this phone) and sent messages, newest first. */
export async function messages({ fetchServer = true } = {}) {
  if (fetchServer && connected()) {
    try { save({ inbox: (await api('/v1/inbox')).messages || [] }); } catch { /* offline: use what we have */ }
  }
  const byId = new Map();
  for (const m of [...(state.inbox || []), ...(await cachedInbox())]) if (m?.id && m.to === state.me) byId.set(m.id, m);
  return [...byId.values(), ...(state.sent || [])].sort((a, b) => b.ts - a.ts);
}

export const unread = (list) => list.filter((m) => !m.mine && m.ts > (state.readTs || 0));
export function markRead() { save({ readTs: Date.now() }); }
