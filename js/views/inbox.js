// #/inbox — messages and dhikr from family (and what you sent).
import { html, mount } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { connected, messages, markRead } from '../core/relay.js';
import { bubble, connectCard, pushRow, sendButtons, bindMessages } from './msg-ui.js';
import { loading } from './ui.js';

export async function render(ctx) {
  ctx.setTitle(t('familyMessages'));
  mount(ctx.el, loading(t('loading')));

  const draw = async (fetchServer = false) => {
    const list = connected() ? await messages({ fetchServer }) : [];
    if (!ctx.isCurrent()) return;
    mount(ctx.el, connected() ? html`
      ${sendButtons()}
      <div class="push-wrap">${pushRow()}</div>
      ${list.length ? html`<div class="msg-list inbox">${list.map(bubble)}</div>`
        : html`<section class="card center"><p class="muted" style="margin:0">${t('noMessagesYet')}</p></section>`}`
      : connectCard());
    markRead();
  };

  await draw(true);
  const onInbox = () => draw(false);
  window.addEventListener('qurrah:inbox', onInbox);
  const off = bindMessages(ctx.el, () => draw(true));
  return () => { window.removeEventListener('qurrah:inbox', onInbox); off(); };
}
