/** Report page (J2): service options, field errors, error summary, counters, duplicates, confirmation. */
import { h, icon, region, statusBadge, setChildren } from './dom.js';
import { setFieldErrors } from './fields.js';
import { impactProgress } from '../derive.js';
import { LIMITS } from '../rules.js';

/** The control each field's error links to from the error summary. */
export const FIELD_CONTROL_IDS = {
  serviceSlug: 'report-service',
  severity: 'sev-1',
  title: 'report-title',
  impact: 'report-impact',
  startedAt: 'report-started',
};

const FIELD_ORDER = Object.keys(FIELD_CONTROL_IDS);

export function renderReportPage(state, prev) {
  const form = document.querySelector('[data-form="report"]');
  if (state.services !== prev.services) renderServiceOptions(form, state);
  if (state.form !== prev.form) renderForm(form, state.form, prev.form ?? {});
  if (state.duplicates !== prev.duplicates || state.form.mode !== prev.form?.mode) {
    renderDuplicates(state);
  }
}

function renderServiceOptions(form, { services, form: { values } }) {
  if (!services.length) return;
  const select = form.elements.serviceSlug;
  const teams = new Map();
  for (const service of services) {
    if (!teams.has(service.team.slug))
      teams.set(service.team.slug, { team: service.team, items: [] });
    teams.get(service.team.slug).items.push(service);
  }
  setChildren(
    select,
    h('option', { value: '' }, 'Choose a service'),
    [...teams.values()].map(({ team, items }) =>
      h(
        'optgroup',
        { label: team.name },
        items.map((service) => h('option', { value: service.slug }, service.name)),
      ),
    ),
  );
  select.value = values.serviceSlug;
}

function renderForm(form, current, previous) {
  if (current.mode !== previous.mode || current.editNumber !== previous.editNumber) {
    const editing = current.mode === 'edit';
    region('report-heading').textContent = editing
      ? `Edit ${current.editNumber ?? 'report'}`
      : 'Report an incident';
    region('report-lede').hidden = editing;
    document.title = `${editing ? 'Edit report' : 'Report an incident'} · SRE Alert Hub`;
  }

  if (current.values !== previous.values) {
    writeValues(form, current.values);
    renderCounters(current.values);
  }

  if (current.errors !== previous.errors || current.showSummary !== previous.showSummary) {
    setFieldErrors(form, current.errors);
    renderErrorSummary(current);
  }

  const submit = form.querySelector('[data-role="report-submit"]');
  const idleLabel = current.mode === 'edit' ? 'Save changes' : 'Report incident';
  submit.textContent = current.submitting ? 'Saving…' : idleLabel;
  submit.disabled = current.submitting;

  if (current.created !== previous.created) renderSuccess(form, current.created);
}

/** Copies state into the controls, only where they differ (keeps the caret in place). */
function writeValues(form, values) {
  for (const [name, value] of Object.entries(values)) {
    const control = form.elements[name];
    if (!control) continue;
    if (control instanceof RadioNodeList) {
      for (const radio of control) radio.checked = radio.value === value;
    } else if (control.value !== value) {
      control.value = value;
    }
  }
}

function renderCounters(values) {
  const title = values.title.trim().length;
  region('counter-title').textContent = `${title} / ${LIMITS.titleMax}`;

  const impact = impactProgress(values.impact, values.severity);
  const counter = region('counter-impact');
  counter.textContent = impact.enough
    ? `${impact.length} / ${LIMITS.impactMax}`
    : `${impact.length} / ${LIMITS.impactMax} · at least ${impact.minimum} needed`;
}

function renderErrorSummary({ errors, showSummary }) {
  const summary = region('error-summary');
  const fields = FIELD_ORDER.filter((name) => errors[name]);
  const otherMessage = errors._form;
  summary.hidden = !showSummary || (fields.length === 0 && !otherMessage);
  setChildren(
    region('error-summary-list'),
    ...fields.map((name) =>
      h('li', {}, h('a', { href: `#${FIELD_CONTROL_IDS[name]}` }, errors[name])),
    ),
    otherMessage ? h('li', {}, otherMessage) : '',
  );
}

function renderDuplicates({ duplicates, form }) {
  const hint = region('duplicate-hint');
  const items = duplicates.filter((incident) => incident.id !== form.editId);
  hint.hidden = items.length === 0;
  setChildren(
    region('duplicate-list'),
    ...items.map((incident) =>
      h(
        'li',
        {},
        h(
          'a',
          { href: `incident.html?id=${incident.id}` },
          `${incident.number}: ${incident.title}`,
        ),
        ' ',
        statusBadge(incident.status),
      ),
    ),
  );
}

function renderSuccess(form, created) {
  const success = region('report-success');
  form.hidden = Boolean(created);
  success.hidden = !created;
  if (!created) return;
  setChildren(
    success,
    icon('circle-check'),
    h(
      'div',
      {},
      h('h2', { class: 'callout__title' }, `${created.number} reported`),
      h(
        'p',
        {},
        `The ${created.service.team.name} team can see it now. ${created.service.name} shows as affected until it's resolved.`,
      ),
      h(
        'div',
        { class: 'button-row' },
        h(
          'a',
          { class: 'btn btn--primary', href: `incident.html?id=${created.id}` },
          'View incident',
        ),
        h('a', { class: 'btn btn--secondary', href: 'report.html' }, 'Report another'),
      ),
    ),
  );
}
