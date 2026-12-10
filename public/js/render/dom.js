/**
 * DOM building helpers. Text is always set with text nodes / textContent, so
 * user-written content is never parsed as HTML (XSS control, docs/security.md).
 */

/**
 * Creates an element.
 *   h('a', { href: '/x', class: 'link' }, 'Text', childNode)
 * Props: `class`, `dataset` (object), `style` (custom properties via
 * setProperty), boolean attributes as true/false; anything else is an
 * attribute. null/undefined/false props and children are skipped.
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style') {
      for (const [prop, val] of Object.entries(value)) el.style.setProperty(prop, val);
    } else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

/**
 * Replaces an element's children, flattening arrays exactly like h() does.
 * Use this instead of el.replaceChildren(): that DOM method does NOT flatten
 * arrays; it turns them into text such as "[object HTMLOptGroupElement]"
 * (defect M2-1, docs/diagnosis/m2-defect.md). ESLint enforces this.
 */
export function setChildren(el, ...children) {
  // eslint-disable-next-line no-restricted-properties -- the one sanctioned call
  el.replaceChildren();
  append(el, children);
  return el;
}

function append(parent, children) {
  for (const child of children) {
    if (child == null || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function region(name, root = document) {
  return root.querySelector(`[data-region="${name}"]`);
}

/** Decorative icon; always paired with visible text. */
export function icon(name) {
  return h('span', { class: `icon icon--${name}`, 'aria-hidden': 'true' });
}

const STATUS_ICONS = {
  Triggered: 'octagon-alert',
  Acknowledged: 'eye',
  Mitigated: 'shield',
  Resolved: 'circle-check',
};

const SERVICE_STATUS_ICONS = {
  Operational: 'circle-check',
  Degraded: 'circle-alert',
  'Partial outage': 'triangle-alert',
  'Major outage': 'octagon-alert',
};

const modifier = (value) => value.toLowerCase().replace(/\s+/g, '-');

export function severityBadge(severity) {
  return h('span', { class: `badge badge--${modifier(severity)}` }, severity);
}

export function statusBadge(status) {
  return h(
    'span',
    { class: `badge badge--${modifier(status)}` },
    icon(STATUS_ICONS[status]),
    status,
  );
}

export function statusIcon(status) {
  return icon(STATUS_ICONS[status]);
}

export function serviceStatusBadge(status) {
  return h(
    'span',
    { class: `badge badge--${modifier(status)}` },
    icon(SERVICE_STATUS_ICONS[status]),
    status,
  );
}

/**
 * Error callout for a failed request. Shows the request id so a user can
 * quote it and an engineer can find the matching server log line.
 */
export function errorCallout(error, { retry = false } = {}) {
  return h(
    'div',
    { class: 'callout callout--danger', role: 'alert' },
    icon('circle-alert'),
    h(
      'div',
      {},
      h('p', { class: 'callout__title' }, error.message),
      error.requestId &&
        h('p', { class: 'callout__meta' }, 'Reference: ', h('code', {}, error.requestId)),
      retry &&
        h(
          'button',
          { type: 'button', class: 'btn btn--secondary btn--sm', dataset: { action: 'retry' } },
          'Try again',
        ),
    ),
  );
}

/** Placeholder blocks shown while the first load is in progress. */
export function skeletons(count, className) {
  return Array.from({ length: count }, () =>
    h('li', { class: `skeleton ${className}`, 'aria-hidden': 'true' }),
  );
}
