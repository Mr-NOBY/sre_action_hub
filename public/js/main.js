/**
 * Entry point for every page. Reads <body data-page>, checks the session,
 * wires the shared parts (user menu, toasts, clock) and starts the page.
 */
import { api } from './api.js';
import { createStore, initialState } from './state.js';
import { renderToasts, renderUserMenu } from './render/layout.js';
import { bindCommon, consumeFlash, currentPage, toErrorState } from './events/common.js';
import { initIncidentsPage } from './events/incidents.js';
import { initIncidentPage } from './events/incident.js';
import { initReportPage } from './events/report.js';
import { initServicesPage } from './events/services.js';
import { initLoginPage } from './events/login.js';

const PAGES = {
  incidents: initIncidentsPage,
  incident: initIncidentPage,
  report: initReportPage,
  services: initServicesPage,
};

async function main() {
  const page = document.body.dataset.page;
  const store = createStore(initialState());

  if (page === 'login') {
    initLoginPage({ store, api });
    document.body.dataset.ready = 'true';
    return;
  }

  try {
    const { user } = await api.me();
    store.setState({ user });
  } catch (error) {
    if (error.status === 401) {
      location.replace(`login.html?next=${encodeURIComponent(currentPage())}`);
      return;
    }
    store.setState({ request: { status: 'error', error: toErrorState(error) } });
  }

  store.subscribe((state, prev) => {
    if (state.user !== prev.user) renderUserMenu(state.user);
    if (state.toasts !== prev.toasts) renderToasts(state.toasts);
  });
  renderUserMenu(store.getState().user);

  bindCommon({ store, api });
  consumeFlash(store);
  await PAGES[page]?.({ store, api });
  document.body.dataset.ready = 'true'; // lets tests wait until handlers are attached
}

main().catch((error) => {
  // Never fail silently: an async init error would otherwise vanish.
  console.error('Page failed to start:', error);
});
