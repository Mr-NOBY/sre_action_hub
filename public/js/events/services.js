/** Services page: load the catalogue with derived status and MTTA/MTTR. */
import { renderServicesPage } from '../render/services.js';
import { IDLE, LOADING } from '../state.js';
import { toErrorState } from './common.js';

export function initServicesPage({ store, api }) {
  store.subscribe(renderServicesPage);

  async function load() {
    store.setState({ request: LOADING });
    try {
      const { items } = await api.listServices();
      store.setState({ services: items, request: IDLE });
    } catch (error) {
      store.setState({ request: { status: 'error', error: toErrorState(error) } });
    }
  }

  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="retry"]')) load();
  });

  renderServicesPage(store.getState(), {});
  load();
}
