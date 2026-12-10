/** Incident page (J1 detail, J3 respond): header, impact, timeline, details and actions. */
import {
  errorCallout,
  h,
  icon,
  region,
  severityBadge,
  statusBadge,
  statusIcon,
  setChildren,
} from './dom.js';
import { setFieldErrors } from './fields.js';
import { allowedNextStatuses, canEditReport, canRespond, isOpen, timeOpen } from '../derive.js';
import { formatDateTime, formatDuration, isoDuration } from '../format.js';
import { SEVERITY_LABELS } from '../rules.js';

const ACTION_LABELS = {
  Acknowledged: 'Acknowledge incident',
  Mitigated: 'Mark as mitigated',
  Resolved: 'Resolve incident',
};

const STATUS_HINTS = {
  Acknowledged: "You're on it. Lets the reporter know someone is looking.",
  Mitigated: 'Impact has stopped; the cause may not be fixed yet.',
  Resolved: 'The service is fully restored.',
};

export function renderIncidentPage(state, prev) {
  if (state.selected !== prev.selected || state.request !== prev.request) {
    renderIncident(state);
  } else if (state.statusForm !== prev.statusForm) {
    updateStatusForm(state);
  } else if (state.now !== prev.now) {
    updateTimeOpen(state);
  }
}

function renderIncident(state) {
  const root = region('incident');
  const { selected, request } = state;
  root.setAttribute('aria-busy', String(request.status === 'loading'));

  if (!selected) {
    if (request.status === 'error') {
      const missing = request.error.status === 404;
      region('crumb').textContent = missing ? 'Not found' : 'Error';
      document.title = 'Incident not available · SRE Alert Hub';
      setChildren(
        root,
        h('h1', { tabindex: '-1' }, missing ? 'Incident not found' : "Couldn't load this incident"),
        errorCallout(request.error, { retry: !missing }),
        h('p', {}, h('a', { href: 'index.html' }, 'Back to all incidents')),
      );
    }
    return; // still loading: keep the skeleton from the HTML
  }

  region('crumb').textContent = selected.number;
  document.title = `${selected.number} ${selected.title} · SRE Alert Hub`;

  setChildren(
    root,
    header(selected, state.now),
    request.status === 'error' ? errorCallout(request.error, { retry: true }) : '',
    h(
      'div',
      { class: 'detail-layout' },
      h(
        'div',
        { class: 'detail-layout__main stack' },
        impactPanel(selected),
        selected.status === 'Resolved' ? resolutionPanel(selected) : '',
        timelinePanel(selected),
      ),
      h(
        'aside',
        { class: 'detail-layout__side stack', 'aria-label': 'Incident details and actions' },
        detailsPanel(selected),
        respondPanel(state),
        canEditReport(state.user, selected) ? reporterPanel(selected) : '',
      ),
    ),
  );
  updateStatusForm(state);
}

function header(incident, now) {
  return h(
    'header',
    { class: 'incident-header' },
    h('p', { class: 'incident-header__number' }, incident.number),
    h('h1', { tabindex: '-1', dataset: { focusTarget: 'incident' } }, incident.title),
    h(
      'div',
      { class: 'badge-row' },
      severityBadge(incident.severity),
      statusBadge(incident.status),
      h('span', { class: 'time-open' }, icon('clock'), ...timeOpenParts(incident, now)),
    ),
  );
}

function timeOpenParts(incident, now) {
  const ms = timeOpen(now, incident);
  return [
    isOpen(incident) ? 'Open for ' : 'Resolved in ',
    h(
      'time',
      { datetime: isoDuration(ms), dataset: { timeOpen: incident.id } },
      formatDuration(ms),
    ),
  ];
}

function updateTimeOpen({ selected, now }) {
  if (!selected || !isOpen(selected)) return;
  const el = document.querySelector('[data-time-open]');
  if (!el) return;
  const ms = timeOpen(now, selected);
  el.textContent = formatDuration(ms);
  el.setAttribute('datetime', isoDuration(ms));
}

function panel(id, title, ...children) {
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': id },
    h('h2', { id }, title),
    ...children,
  );
}

function impactPanel(incident) {
  return panel('impact-heading', 'Impact', h('p', { class: 'prose' }, incident.impact));
}

function resolutionPanel(incident) {
  return panel(
    'resolution-heading',
    'Resolution',
    h('p', { class: 'prose' }, incident.resolutionSummary),
    incident.rootCause &&
      h(
        'p',
        { class: 'resolution__cause' },
        h('strong', {}, 'Suspected root cause: '),
        incident.rootCause,
      ),
  );
}

function timelinePanel(incident) {
  return panel(
    'timeline-heading',
    'Timeline',
    h(
      'ol',
      { class: 'timeline', role: 'list' },
      incident.events.map((event) => timelineItem(event, incident)),
    ),
  );
}

function timelineItem(event, incident) {
  const actor = h('strong', {}, event.actor.displayName);
  let summary;
  let markerStatus = event.toStatus;
  if (event.type === 'created') {
    summary = [actor, ' reported the incident'];
  } else if (event.type === 'edited') {
    summary = [actor, ' edited the report'];
    markerStatus = null;
  } else {
    summary = [
      actor,
      ` changed the status from ${event.fromStatus} to `,
      h('strong', {}, event.toStatus),
    ];
  }

  const sinceReport = Date.parse(event.createdAt) - Date.parse(incident.createdAt);
  const when = formatDateTime(event.createdAt);
  return h(
    'li',
    { class: 'timeline__item' },
    h(
      'span',
      {
        class: `timeline__marker${markerStatus ? ` badge--${markerStatus.toLowerCase()}` : ''}`,
        'aria-hidden': 'true',
      },
      markerStatus ? statusIcon(markerStatus) : icon('info'),
    ),
    h(
      'div',
      {},
      h('p', { class: 'timeline__summary' }, ...summary),
      event.note && h('p', { class: 'timeline__note' }, event.note),
      h(
        'time',
        { class: 'timeline__time', datetime: event.createdAt },
        event.type === 'status_change'
          ? `${when} · ${formatDuration(sinceReport)} after report`
          : when,
      ),
    ),
  );
}

function detailsPanel(incident) {
  const rows = [
    [
      'Service',
      h(
        'a',
        { href: `index.html?service=${incident.service.slug}&status=open` },
        incident.service.name,
      ),
    ],
    ['Owning team', incident.service.team.name],
    ['Severity', `${incident.severity} · ${SEVERITY_LABELS[incident.severity]}`],
    ['Reported by', incident.reporter.displayName],
    ['Started', dateTime(incident.startedAt)],
    ['Reported', dateTime(incident.createdAt)],
    incident.acknowledgedAt && ['Acknowledged', dateTime(incident.acknowledgedAt)],
    incident.mitigatedAt && ['Mitigated', dateTime(incident.mitigatedAt)],
    incident.resolvedAt && ['Resolved', dateTime(incident.resolvedAt)],
    incident.acknowledgedAt && [
      'Time to acknowledge',
      formatDuration(Date.parse(incident.acknowledgedAt) - Date.parse(incident.createdAt)),
    ],
    incident.resolvedAt && [
      'Time to resolve',
      formatDuration(Date.parse(incident.resolvedAt) - Date.parse(incident.createdAt)),
    ],
  ].filter(Boolean);

  return panel(
    'details-heading',
    'Details',
    h(
      'dl',
      { class: 'meta-list' },
      rows.map(([term, value]) => [h('dt', {}, term), h('dd', {}, value)]),
    ),
  );
}

function dateTime(iso) {
  return h('time', { datetime: iso }, formatDateTime(iso));
}

function respondPanel({ user, selected, statusForm }) {
  const allowed = allowedNextStatuses(selected);
  if (allowed.length === 0) return '';

  if (!canRespond(user, selected)) {
    return panel(
      'respond-heading',
      'Status updates',
      h(
        'p',
        { class: 'field__hint' },
        `On-call responders on the ${selected.service.team.name} team update this incident.`,
      ),
    );
  }

  const next = currentNext(statusForm, allowed);
  const choice =
    allowed.length === 1
      ? [
          h('input', { type: 'hidden', name: 'status', value: allowed[0] }),
          h('p', { class: 'field__hint' }, STATUS_HINTS[allowed[0]]),
        ]
      : h(
          'fieldset',
          { dataset: { field: 'status' } },
          h('legend', { class: 'visually-hidden' }, 'New status'),
          h(
            'div',
            { class: 'choices' },
            allowed.map((status) => {
              const id = `next-${status.toLowerCase()}`;
              return h(
                'div',
                { class: 'choice' },
                h('input', {
                  type: 'radio',
                  id,
                  name: 'status',
                  value: status,
                  checked: status === next,
                }),
                h(
                  'label',
                  { for: id },
                  h('span', { class: 'choice__title' }, statusIcon(status), status),
                  h('span', { class: 'choice__hint' }, STATUS_HINTS[status]),
                ),
              );
            }),
          ),
        );

  return panel(
    'respond-heading',
    'Update status',
    h('div', { dataset: { region: 'status-message' } }),
    h(
      'form',
      { class: 'form', dataset: { form: 'status' }, novalidate: true },
      choice,
      textareaField({
        name: 'note',
        id: 'status-note',
        label: 'Note',
        optional: true,
        hint: 'What was done. Added to the timeline.',
        maxlength: 2000,
      }),
      allowed.includes('Resolved') &&
        textareaField({
          name: 'resolutionSummary',
          id: 'resolution-summary',
          label: 'Resolution summary',
          hint: 'Required to resolve. How was the service restored?',
          maxlength: 2000,
          showWhen: 'Resolved',
        }),
      allowed.includes('Resolved') &&
        h(
          'div',
          { class: 'field', dataset: { field: 'rootCause', showWhen: 'Resolved' } },
          h(
            'label',
            { for: 'root-cause' },
            'Suspected root cause ',
            h('span', { class: 'field__optional' }, '(optional)'),
          ),
          h('input', {
            class: 'input',
            id: 'root-cause',
            name: 'rootCause',
            type: 'text',
            maxlength: 500,
          }),
        ),
      h(
        'button',
        {
          type: 'submit',
          class: 'btn btn--primary btn--block',
          dataset: { role: 'status-submit' },
        },
        ACTION_LABELS[next],
      ),
    ),
  );
}

function textareaField({ name, id, label, hint, optional = false, maxlength, showWhen }) {
  const hintId = `${id}-hint`;
  return h(
    'div',
    { class: 'field', dataset: { field: name, ...(showWhen ? { showWhen } : {}) } },
    h(
      'label',
      { for: id },
      label,
      optional && [' ', h('span', { class: 'field__optional' }, '(optional)')],
    ),
    h('textarea', {
      class: 'textarea',
      id,
      name,
      rows: 3,
      maxlength,
      'aria-describedby': hintId,
    }),
    h('p', { id: hintId, class: 'field__hint' }, hint),
  );
}

function currentNext(statusForm, allowed) {
  return statusForm.next && allowed.includes(statusForm.next) ? statusForm.next : allowed[0];
}

/** Updates the status form in place, so text already typed is never lost. */
function updateStatusForm({ selected, statusForm }) {
  const form = document.querySelector('[data-form="status"]');
  if (!form || !selected) return;
  const next = currentNext(statusForm, allowedNextStatuses(selected));

  for (const el of form.querySelectorAll('[data-show-when]')) {
    el.hidden = el.dataset.showWhen !== next;
  }
  const submit = form.querySelector('[data-role="status-submit"]');
  submit.textContent = statusForm.submitting ? 'Saving…' : ACTION_LABELS[next];
  submit.disabled = statusForm.submitting;

  setFieldErrors(form, statusForm.errors);

  const message = region('status-message');
  setChildren(message, statusForm.message ? errorCallout(statusForm.message) : '');
}

function reporterPanel(incident) {
  return panel(
    'reporter-heading',
    'Your report',
    h(
      'p',
      { class: 'field__hint' },
      'You can change or withdraw this report until a responder acknowledges it.',
    ),
    h(
      'div',
      { class: 'button-row' },
      h(
        'a',
        { class: 'btn btn--secondary', href: `report.html?edit=${incident.id}` },
        'Edit report',
      ),
      h(
        'button',
        { type: 'button', class: 'btn btn--danger', dataset: { action: 'withdraw' } },
        'Withdraw report',
      ),
    ),
  );
}
