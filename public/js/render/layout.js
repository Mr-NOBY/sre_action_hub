/** Parts of the page shared by every screen: the user menu and toasts. */
import { h, icon, region, setChildren } from './dom.js';

export function renderUserMenu(user) {
  const who = document.querySelector('.user-menu__who');
  if (!who) return;
  if (!user) {
    setChildren(who);
    return;
  }
  const role = user.role === 'responder' ? 'Responder' : 'Reporter';
  setChildren(
    who,
    h('span', { class: 'user-menu__name' }, user.displayName),
    h('span', { class: 'user-menu__role' }, user.team ? `${role} · ${user.team.name}` : role),
  );
}

export function renderToasts(toasts) {
  const container = region('toasts');
  if (!container) return;

  // Keep existing toast elements so screen readers don't re-announce them.
  const wanted = new Set(toasts.map((toast) => String(toast.id)));
  for (const el of [...container.children]) {
    if (!wanted.has(el.dataset.toastId)) el.remove();
  }
  for (const toast of toasts) {
    if (container.querySelector(`[data-toast-id="${toast.id}"]`)) continue;
    container.append(
      h(
        'div',
        {
          class: `callout callout--${toast.kind === 'error' ? 'danger' : 'success'} toast`,
          dataset: { toastId: toast.id },
        },
        icon(toast.kind === 'error' ? 'circle-alert' : 'circle-check'),
        h('p', { class: 'toast__text' }, toast.text),
        h(
          'button',
          {
            type: 'button',
            class: 'toast__close',
            'aria-label': 'Dismiss notification',
            dataset: { action: 'dismiss-toast', toastId: toast.id },
          },
          icon('x'),
        ),
      ),
    );
  }
}
