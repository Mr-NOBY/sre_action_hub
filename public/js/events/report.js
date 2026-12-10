/** Report page (J2 create, and the reporter's edit of a Triggered incident). */
import { renderReportPage } from '../render/report.js';
import { canEditReport } from '../derive.js';
import { localInputToIso, toDateTimeLocalValue } from '../format.js';
import { LIMITS, validateIncidentInput } from '../rules.js';
import { DEFAULT_FILTERS, parseId } from '../url.js';
import { notify, setFlash, toErrorState } from './common.js';

const DAY_MS = 86_400_000;

export async function initReportPage({ store, api }) {
  const form = document.querySelector('[data-form="report"]');
  form.noValidate = true; // our messages match the server's; the browser's don't
  const editId = parseId(new URLSearchParams(location.search).get('edit'));
  let duplicateRequest = 0;

  store.subscribe(renderReportPage);
  const patchForm = (patch) => store.setState((state) => ({ form: { ...state.form, ...patch } }));
  patchForm({ mode: editId ? 'edit' : 'create', editId });
  renderReportPage(store.getState(), {});
  setStartTimeBounds(form, store.getState().now);

  /** Converts the form's values into the API payload (start time as UTC ISO). */
  const toPayload = (values) => ({ ...values, startedAt: localInputToIso(values.startedAt) });

  function validate(values) {
    const { services, now } = store.getState();
    return validateIncidentInput(toPayload(values), {
      now,
      serviceExists: (slug) => services.length === 0 || services.some((s) => s.slug === slug),
    }).errors;
  }

  async function checkDuplicates(serviceSlug) {
    const requestNumber = ++duplicateRequest;
    if (!serviceSlug) {
      store.setState({ duplicates: [] });
      return;
    }
    try {
      const { items } = await api.listIncidents({
        ...DEFAULT_FILTERS,
        service: serviceSlug,
        status: 'open',
      });
      if (requestNumber === duplicateRequest) store.setState({ duplicates: items });
    } catch {
      // The hint is a convenience: if it fails, reporting still works.
      if (requestNumber === duplicateRequest) store.setState({ duplicates: [] });
    }
  }

  function onValueChange(event) {
    const { name, value } = event.target;
    const { form: current } = store.getState();
    if (!(name in current.values)) return;
    const values = { ...current.values, [name]: value };

    // Fields already showing an error are re-checked as the user types, so
    // the message disappears as soon as it's fixed. Untouched fields stay quiet.
    let errors = current.errors;
    if (Object.keys(errors).length) {
      const fresh = validate(values);
      errors = Object.fromEntries(
        Object.keys(errors)
          .filter((key) => fresh[key])
          .map((key) => [key, fresh[key]]),
      );
    }
    patchForm({ values, errors });
    if (name === 'serviceSlug') checkDuplicates(value);
  }

  async function onSubmit(event) {
    event.preventDefault();
    const { form: current } = store.getState();
    if (current.submitting) return;

    setStartTimeBounds(form, new Date());
    const errors = validate(current.values);
    if (Object.keys(errors).length) {
      patchForm({ errors, showSummary: true });
      focusSummary();
      return;
    }

    patchForm({ submitting: true, errors: {}, showSummary: false });
    try {
      const payload = toPayload(current.values);
      if (current.mode === 'edit') {
        const updated = await api.updateIncident(current.editId, payload);
        setFlash('success', `${updated.number} was updated.`);
        location.assign(`incident.html?id=${updated.id}`);
        return;
      }
      const created = await api.createIncident(payload);
      patchForm({ submitting: false, created });
      document.querySelector('[data-region="report-success"]').focus();
    } catch (error) {
      if (error.status === 400 && Object.keys(error.fields ?? {}).length) {
        // The server is the authority: show its messages exactly like ours.
        patchForm({ submitting: false, errors: error.fields, showSummary: true });
        focusSummary();
      } else {
        const failure = toErrorState(error);
        const reference = failure.requestId ? ` (reference ${failure.requestId})` : '';
        patchForm({
          submitting: false,
          errors: { _form: `${failure.message}${reference}` },
          showSummary: true,
        });
        focusSummary();
      }
    }
  }

  function focusSummary() {
    const summary = document.querySelector('[data-region="error-summary"]');
    summary.hidden = false;
    summary.focus();
  }

  form.addEventListener('input', onValueChange);
  form.addEventListener('change', onValueChange);
  form.addEventListener('submit', onSubmit);

  // Error summary links move focus to the field, not just scroll to it.
  document.querySelector('[data-region="error-summary"]').addEventListener('click', (event) => {
    const link = event.target.closest('a[href^="#"]');
    if (!link) return;
    event.preventDefault();
    document.getElementById(link.getAttribute('href').slice(1))?.focus();
  });

  // Services fill the select (and decide which slugs are valid).
  try {
    const { items } = await api.listServices();
    store.setState({ services: items });
  } catch (error) {
    notify(store, 'error', `Couldn't load the service list. ${toErrorState(error).message}`);
  }

  if (editId) await loadForEdit(editId);

  async function loadForEdit(id) {
    try {
      const incident = await api.getIncident(id);
      if (!canEditReport(store.getState().user, incident)) {
        setFlash('error', `${incident.number} can't be edited any more.`);
        location.replace(`incident.html?id=${incident.id}`);
        return;
      }
      patchForm({
        editNumber: incident.number,
        values: {
          serviceSlug: incident.service.slug,
          severity: incident.severity,
          title: incident.title,
          impact: incident.impact,
          startedAt: toDateTimeLocalValue(new Date(incident.startedAt)),
        },
      });
    } catch (error) {
      setFlash('error', toErrorState(error).message);
      location.replace('index.html');
    }
  }
}

/** The browser's own picker limits match the server rule: not future, at most 7 days ago. */
function setStartTimeBounds(form, now) {
  const input = form.elements.startedAt;
  input.max = toDateTimeLocalValue(now);
  input.min = toDateTimeLocalValue(new Date(now.getTime() - LIMITS.startedAtMaxAgeDays * DAY_MS));
}
