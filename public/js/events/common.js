/** Behaviour shared by every signed-in page: sign out, toasts, flash messages and the clock. */

const FLASH_KEY = 'sre-alert-hub:flash';
const TOAST_MS = 6000;
const MAX_TOASTS = 2; // more would cover the page on a phone
const CLOCK_MS = 60_000;
let toastSeq = 0;

/** Turns any thrown value into the { status, message, requestId } the UI shows. */
export function toErrorState(error) {
  if (error && typeof error === 'object' && 'status' in error) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      requestId: error.requestId,
    };
  }
  console.error(error);
  return {
    status: 0,
    code: 'client_error',
    message: 'Something went wrong in the page.',
    requestId: null,
  };
}

export function notify(store, kind, text) {
  const id = ++toastSeq;
  store.setState((state) => ({
    toasts: [...state.toasts, { id, kind, text }].slice(-MAX_TOASTS),
  }));
  setTimeout(() => dismiss(store, id), TOAST_MS);
}

function dismiss(store, id) {
  store.setState((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
}

/** A message to show as a toast after the next page load (e.g. after a redirect). */
export function setFlash(kind, text) {
  sessionStorage.setItem(FLASH_KEY, JSON.stringify({ kind, text }));
}

export function consumeFlash(store) {
  const raw = sessionStorage.getItem(FLASH_KEY);
  if (!raw) return;
  sessionStorage.removeItem(FLASH_KEY);
  try {
    const { kind, text } = JSON.parse(raw);
    notify(store, kind, text);
  } catch {
    /* ignore a malformed flash */
  }
}

/** The current page and query, used as ?next= when sending someone to sign in. */
export function currentPage() {
  return `${location.pathname.split('/').pop() || 'index.html'}${location.search}`;
}

export function bindCommon({ store, api }) {
  document.addEventListener('click', async (event) => {
    if (event.target.closest('[data-action="sign-out"]')) {
      try {
        await api.logout();
      } finally {
        location.replace('login.html');
      }
      return;
    }
    const close = event.target.closest('[data-action="dismiss-toast"]');
    if (close) dismiss(store, Number(close.dataset.toastId));
  });

  // The clock is state too: every minute, "open for" times are re-derived.
  setInterval(() => store.setState({ now: new Date() }), CLOCK_MS);
}
