/** Incident page (J1 detail, J3 respond, reporter withdraw). */
import { renderIncidentPage } from '../render/incident.js';
import { IDLE, LOADING } from '../state.js';
import { parseId } from '../url.js';
import { validateStatusChange } from '../rules.js';
import { notify, setFlash, toErrorState } from './common.js';

const EMPTY_STATUS_FORM = Object.freeze({
  next: null,
  errors: {},
  submitting: false,
  message: null,
});

export function initIncidentPage({ store, api }) {
  const root = document.querySelector('[data-region="incident"]');
  const id = parseId(new URLSearchParams(location.search).get('id'));

  store.subscribe(renderIncidentPage);
  renderIncidentPage(store.getState(), {});

  const patchStatusForm = (patch) =>
    store.setState((state) => ({ statusForm: { ...state.statusForm, ...patch } }));

  async function load({ initial = false } = {}) {
    store.setState({ request: LOADING });
    try {
      const incident = await api.getIncident(id);
      store.setState({ selected: incident, request: IDLE });
      // M4-1: the content arrives after the page has loaded, so tell keyboard and
      // screen-reader users it is ready by focusing the heading. Only on the first
      // load, and only if they haven't already moved focus (e.g. into the nav).
      const untouched = !document.activeElement || document.activeElement === document.body;
      if (initial && untouched) {
        document.querySelector('[data-focus-target="incident"]')?.focus();
      }
    } catch (error) {
      store.setState({ request: { status: 'error', error: toErrorState(error) } });
    }
  }

  async function submitStatus(form) {
    const { selected } = store.getState();
    const data = Object.fromEntries(new FormData(form));
    const { value, errors } = validateStatusChange(data);
    if (Object.keys(errors).length) {
      patchStatusForm({ errors, message: null });
      form.querySelector('[aria-invalid="true"]')?.focus();
      return;
    }

    patchStatusForm({ submitting: true, errors: {}, message: null });
    try {
      const updated = await api.updateStatus(selected.id, {
        ...value,
        expectedStatus: selected.status, // D5: lets the server detect a concurrent change
      });
      store.setState({ selected: updated, statusForm: EMPTY_STATUS_FORM });
      notify(store, 'success', `${updated.number} is now ${updated.status}.`);
      document.querySelector('[data-focus-target="incident"]')?.focus();
    } catch (error) {
      const failure = toErrorState(error);
      if (error.status === 400) {
        patchStatusForm({ submitting: false, errors: error.fields ?? {} });
      } else if (error.status === 409) {
        // Someone else changed it, or the move isn't allowed: show why, then reload.
        notify(store, 'error', failure.message);
        store.setState({ statusForm: EMPTY_STATUS_FORM });
        await load();
      } else {
        patchStatusForm({ submitting: false, message: failure });
      }
    }
  }

  async function withdraw() {
    const { selected } = store.getState();
    if (!window.confirm(`Withdraw ${selected.number}? The report will be deleted.`)) return;
    try {
      await api.deleteIncident(selected.id);
      setFlash('success', `${selected.number} was withdrawn.`);
      location.assign('index.html');
    } catch (error) {
      notify(store, 'error', toErrorState(error).message);
      if (error.status === 409) await load();
    }
  }

  root.addEventListener('change', (event) => {
    if (event.target.name === 'status') patchStatusForm({ next: event.target.value, errors: {} });
  });

  root.addEventListener('submit', (event) => {
    if (!event.target.matches('[data-form="status"]')) return;
    event.preventDefault();
    if (!store.getState().statusForm.submitting) submitStatus(event.target);
  });

  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="withdraw"]')) withdraw();
    else if (event.target.closest('[data-action="retry"]')) load();
  });

  if (id === null) {
    store.setState({
      request: {
        status: 'error',
        error: { status: 404, message: 'The link is missing an incident number.', requestId: null },
      },
    });
    return;
  }
  load({ initial: true });
}
