/** Incidents page (J1): filters ⇄ URL ⇄ state, loading results. */
import { renderIncidentsPage } from '../render/incidents.js';
import { DEFAULT_FILTERS, parseFilters, toQueryString } from '../url.js';
import { IDLE, LOADING } from '../state.js';
import { toErrorState } from './common.js';

const SEARCH_DEBOUNCE_MS = 250;

function readFiltersFromForm(form) {
  const data = new FormData(form);
  // Run the form through the same parser as the URL, so both paths agree.
  return parseFilters(new URLSearchParams(data).toString());
}

function writeFiltersToForm(form, filters) {
  for (const [name, value] of Object.entries(filters)) {
    if (form.elements[name]) form.elements[name].value = value;
  }
}

export function initIncidentsPage({ store, api }) {
  const form = document.querySelector('[data-form="filters"]');
  let latestRequest = 0;
  let debounceTimer;

  store.subscribe(renderIncidentsPage);

  async function load() {
    const requestNumber = ++latestRequest;
    store.setState({ request: LOADING });
    try {
      const { items, total } = await api.listIncidents(store.getState().filters);
      // Responses can arrive out of order; only the latest request may update state.
      if (requestNumber !== latestRequest) return;
      store.setState({ incidents: items, total, hasLoaded: true, request: IDLE });
    } catch (error) {
      if (requestNumber !== latestRequest) return;
      store.setState({ request: { status: 'error', error: toErrorState(error) } });
    }
  }

  /** @param {'push'|'replace'} history  push for discrete changes, replace while typing */
  function applyFilters(filters, historyMode = 'push') {
    store.setState({ filters });
    const query = toQueryString(filters);
    const url = query ? `?${query}` : location.pathname.split('/').pop() || 'index.html';
    if (historyMode === 'push') history.pushState(null, '', url);
    else history.replaceState(null, '', url);
    load();
  }

  form.addEventListener('input', (event) => {
    if (event.target.name !== 'q') return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(
      () => applyFilters(readFiltersFromForm(form), 'replace'),
      SEARCH_DEBOUNCE_MS,
    );
  });

  form.addEventListener('change', (event) => {
    if (event.target.name === 'q') return; // handled by the debounced input listener
    applyFilters(readFiltersFromForm(form));
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearTimeout(debounceTimer);
    applyFilters(readFiltersFromForm(form));
  });

  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="clear-filters"]')) {
      event.preventDefault();
      clearTimeout(debounceTimer);
      writeFiltersToForm(form, DEFAULT_FILTERS);
      applyFilters({ ...DEFAULT_FILTERS });
      form.elements.q.focus();
    } else if (event.target.closest('[data-action="retry"]')) {
      load();
    }
  });

  // Back / Forward: the URL changed under us, so read it back into state.
  window.addEventListener('popstate', () => {
    const filters = parseFilters(location.search);
    writeFiltersToForm(form, filters);
    store.setState({ filters });
    load();
  });

  // First load: the URL is the source of truth.
  const filters = parseFilters(location.search);
  writeFiltersToForm(form, filters);
  store.setState({ filters });
  renderIncidentsPage(store.getState(), {});
  applyFilters(filters, 'replace');

  // The service filter lists the real catalogue; the static options are a fallback.
  api.listServices().then(
    ({ items }) => store.setState({ services: items }),
    () => {},
  );
}
