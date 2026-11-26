// #/send?to=<id>&kind=msg|dhikr — send a message or a dhikr to family.
import { html, mount, on, toast, celebrate, buzz } from '../core/dom.js';
import { t, L, getLang } from '../core/i18n.js';
import { connected, others, nameOf, send } from '../core/relay.js';
import { ADHKAR, dhikrById } from '../data/adhkar.js';
import { connectCard, bindMessages } from './msg-ui.js';
import { ic, refsList } from './ui.js';

export async function render(ctx) {
  ctx.setTitle(t('sendTitle'));
  if (!connected()) {
    mount(ctx.el, connectCard());
    return bindMessages(ctx.el, () => ctx.onUnlock()); // re-render this screen once connected
  }
  const o = others();
  let to = o.some((p) => p.id === ctx.query.to) ? ctx.query.to : (o[0]?.id || null);
  let kind = ctx.query.kind === 'dhikr' ? 'dhikr' : 'msg';
  let preset = null;
  let text = '';
  let busy = false;

  const draw = () => {
    const d = preset ? dhikrById(preset) : null;
    mount(ctx.el, html`<section class="card send-card">
      <h3>${t('sendToLabel')}</h3>
      <div class="seg" role="radiogroup" aria-label="${t('sendToLabel')}">
        ${o.map((p) => html`<button type="button" role="radio" aria-checked="${to === p.id}" class="${to === p.id ? 'on' : ''}" data-to="${p.id}">${p.name}</button>`)}
        ${o.length > 1 ? html`<button type="button" role="radio" aria-checked="${to === 'all'}" class="${to === 'all' ? 'on' : ''}" data-to="all">${t('everyone')}</button>` : ''}
      </div>
      <div class="seg kinds" role="radiogroup" aria-label="${t('messageType')}">
        <button type="button" role="radio" aria-checked="${kind === 'msg'}" class="${kind === 'msg' ? 'on' : ''}" data-kind="msg">${ic('heart')} ${t('kindMsg')}</button>
        <button type="button" role="radio" aria-checked="${kind === 'dhikr'}" class="${kind === 'dhikr' ? 'on' : ''}" data-kind="dhikr">${ic('sparkle')} ${t('kindDhikr')}</button>
      </div>
      ${kind === 'dhikr' ? html`<div class="dhikr-pick">${ADHKAR.map((x) => html`<button type="button" class="dhikr-opt ${preset === x.id ? 'on' : ''}" data-preset="${x.id}" aria-pressed="${preset === x.id}">
          <span class="dhikr-ar" lang="ar" dir="rtl">${x.ar}</span><small>${getLang() === 'ar' ? L(x.note) : L(x.meaning)}</small></button>`)}</div>
        ${d ? refsList([d.ref]) : ''}
        <p class="small muted">${t('orWriteDhikr')}</p>` : ''}
      <textarea id="msg-text" rows="4" maxlength="600" dir="auto" placeholder="${kind === 'dhikr' ? t('dhikrPlaceholder') : t('msgPlaceholder')}" aria-label="${t('kindMsg')}">${text}</textarea>
      <button class="btn primary wide" id="send-btn" ${to ? '' : 'disabled'}>${ic('share')} ${to === 'all' ? t('sendToAll') : t('sendTo', { name: nameOf(to) })}</button>
    </section>`);
  };
  draw();

  const offs = [
    on(ctx.el, 'click', '[data-to]', (e, b) => { to = b.dataset.to; draw(); }),
    on(ctx.el, 'click', '[data-kind]', (e, b) => { kind = b.dataset.kind; if (kind === 'msg' && preset) { preset = null; text = ''; } draw(); }),
    on(ctx.el, 'click', '[data-preset]', (e, b) => {
      const x = dhikrById(b.dataset.preset);
      preset = preset === x.id ? null : x.id;
      text = preset ? x.ar : '';
      buzz(6);
      draw();
    }),
    on(ctx.el, 'input', '#msg-text', (e, ta) => {
      text = ta.value;
      if (preset && text !== dhikrById(preset).ar) {
        preset = null;
        for (const b of ctx.el.querySelectorAll('[data-preset].on')) { b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); }
      }
    }),
    on(ctx.el, 'click', '#send-btn', async (e, b) => {
      if (busy || !to) return;
      if (!text.trim()) { toast(t('writeSomething')); return; }
      busy = true;
      b.disabled = true;
      try {
        const r = await send({ to, kind, text: text.trim(), preset });
        const delivered = r.results.reduce((n, x) => n + x.delivered, 0);
        const devices = r.results.reduce((n, x) => n + x.devices, 0);
        celebrate(b);
        toast(delivered ? t('sentDelivered') : devices ? t('sentQueued') : t('sentNoDevice', { name: to === 'all' ? t('everyone') : nameOf(to) }), 4200);
        setTimeout(() => { location.hash = '#/inbox'; }, 600);
      } catch (err) {
        console.error(err);
        toast(t('sendFailed'));
        busy = false;
        b.disabled = false;
      }
    }),
  ];
  return () => offs.forEach((f) => f());
}
