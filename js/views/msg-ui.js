// Family messages: the card on Today, message bubbles, the "connect this phone" form and the
// notifications switch. Shared by today.js, inbox.js and send.js.
import { html, on, toast, celebrate } from '../core/dom.js';
import { t, L, intlLocale, fmtNum } from '../core/i18n.js';
import { relayConfigured, connected, others, nameOf, meId, relay, unread, pushStatus, enablePush, syncPush, login, connect, RelayError } from '../core/relay.js';
import { dhikrById } from '../data/adhkar.js';
import { ic, refsList } from './ui.js';

const sameDay = (a, b) => a.toDateString() === b.toDateString();
export function when(ts) {
  const d = new Date(ts);
  const time = new Intl.DateTimeFormat(intlLocale(), { hour: 'numeric', minute: '2-digit' }).format(d);
  if (sameDay(d, new Date())) return time;
  return `${new Intl.DateTimeFormat(intlLocale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(d)} · ${time}`;
}

function avatarFor(id) {
  const people = relay().family?.people || [];
  const i = Math.max(0, people.findIndex((p) => p.id === id));
  const name = nameOf(id) || '؟';
  return html`<span class="avatar small av-${i % 4}" aria-hidden="true">${name.trim()[0] || '؟'}</span>`;
}

export function bubble(m) {
  const d = m.kind === 'dhikr' && m.preset ? dhikrById(m.preset) : null;
  const toName = m.to === 'all' ? t('everyone') : nameOf(m.to);
  return html`<article class="msg ${m.mine ? 'mine' : 'theirs'} ${m.kind === 'dhikr' ? 'is-dhikr' : ''}">
    <header>
      ${m.mine ? html`<small class="muted">${t('youTo', { name: toName })}</small>` : html`${avatarFor(m.from)}<b>${m.fromName || nameOf(m.from)}</b>`}
      <time class="muted" datetime="${new Date(m.ts).toISOString()}">${when(m.ts)}</time>
    </header>
    ${m.kind === 'dhikr' ? html`<span class="msg-kind">${ic('sparkle')} ${t('kindDhikr')}</span>` : ''}
    <p class="msg-text" dir="auto">${m.text}</p>
    ${d ? html`<div class="msg-note"><small>${L(d.note)}</small>${refsList([d.ref])}</div>` : ''}
  </article>`;
}

export function connectCard() {
  return html`<section class="card msg-card connect">
    <h3>${ic('bell')} ${t('familyMessages')}</h3>
    <p class="small muted">${t('connectHint')}</p>
    <form class="paste-setup" data-form="connect">
      <input name="code" type="text" inputmode="numeric" autocomplete="one-time-code" dir="ltr" maxlength="16" placeholder="${t('personalCode')}" aria-label="${t('personalCode')}" required>
      <button class="btn small primary">${t('connect')}</button>
    </form>
  </section>`;
}

export function pushRow() {
  const ps = pushStatus();
  if (ps === 'on') return html`<p class="push-row ok small">${ic('check')} ${t('pushOn')}</p>`;
  if (ps === 'off') return html`<button class="btn wide push-btn" data-act="enable-push">${ic('bell')} ${t('pushEnable')}</button><p class="small muted push-hint">${t('pushEnableHint')}</p>`;
  if (ps === 'install') return html`<p class="push-row warn small">${ic('info')} ${t('pushNeedsInstall')}</p>`;
  if (ps === 'denied') return html`<p class="push-row warn small">${ic('info')} ${t('pushDenied')}</p>`;
  return html`<p class="push-row small muted">${t('pushUnsupported')}</p>`;
}

export function sendButtons() {
  const o = others();
  const target = o.length === 1 ? o[0] : null;
  const q = (kind) => {
    const p = new URLSearchParams();
    if (target) p.set('to', target.id);
    if (kind) p.set('kind', kind);
    const s = p.toString();
    return `#/send${s ? `?${s}` : ''}`;
  };
  return html`<div class="msg-actions">
    <a class="btn primary" href="${q('')}">${ic('heart')} ${target ? t('sendTo', { name: target.name }) : t('sendMessage')}</a>
    <a class="btn gold" href="${q('dhikr')}">${ic('sparkle')} ${t('sendDhikr')}</a>
  </div>`;
}

/** The card on Today. `list` comes from relay.messages(). */
export function messagesSection(list) {
  if (!relayConfigured()) return '';
  if (!connected()) return connectCard();
  const un = unread(list);
  const show = un.length ? un.slice(0, 2) : list.filter((m) => !m.mine).slice(0, 1);
  return html`<div class="section-title"><h3>${ic('bell')} ${t('familyMessages')}</h3>
      <a class="small" href="#/inbox">${t('allMessages')}${un.length ? html` <span class="q-count">${fmtNum(un.length)}</span>` : ''}</a></div>
    <section class="card msg-card ${un.length ? 'has-unread' : ''}">
      ${show.length ? html`<div class="msg-list">${show.map(bubble)}</div>` : html`<p class="muted small msg-empty">${t('noMessagesYet')}</p>`}
      ${sendButtons()}
      ${pushRow()}
    </section>`;
}

/** Wire up the connect form and the notifications button inside `root`. */
export function bindMessages(root, redraw) {
  const offs = [
    on(root, 'submit', '[data-form=connect]', async (e, f) => {
      e.preventDefault();
      const btn = f.querySelector('button');
      btn.disabled = true;
      try {
        const res = await login(new FormData(f).get('code'));
        if (!res) { toast(t('gateWrong')); return; }
        connect(res);
        celebrate(btn);
        toast(t('connectedAs', { name: nameOf(meId()) }));
        syncPush().catch(() => {});
        redraw();
      } catch (err) {
        toast(err instanceof RelayError && err.status === 429 ? t('gateWait') : t('needInternet'));
      } finally {
        btn.disabled = false;
      }
    }),
    on(root, 'click', '[data-act=enable-push]', async (e, b) => {
      b.disabled = true;
      try {
        const r = await enablePush();
        if (r === 'granted') { celebrate(b); toast(t('pushOnToast')); } else toast(t('pushDenied'));
      } catch (err) {
        console.error(err);
        toast(t('pushFailed'));
      }
      redraw();
    }),
  ];
  return () => offs.forEach((f) => f());
}
