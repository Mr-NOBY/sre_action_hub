/**
 * Field-level error display shared by the report and status forms:
 * message under the field, aria-invalid on the control, and the message
 * linked with aria-describedby so screen readers read it with the field.
 */
import { h, icon } from './dom.js';

/**
 * @param {HTMLElement} field   the element with data-field="<name>"
 * @param {string|undefined} message
 */
export function setFieldError(field, message) {
  if (!field) return;
  const name = field.dataset.field;
  const errorId = `${name}-error`;
  const controls = field.matches('fieldset')
    ? [...field.querySelectorAll('input, select, textarea')]
    : [field.querySelector('input, select, textarea')].filter(Boolean);

  field.querySelector(`#${CSS.escape(errorId)}`)?.remove();
  field.classList.toggle('field--invalid', Boolean(message));

  for (const control of controls) {
    const describedBy = (control.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (message) {
      control.setAttribute('aria-invalid', 'true');
      describedBy.push(errorId);
    } else {
      control.removeAttribute('aria-invalid');
    }
    if (describedBy.length) control.setAttribute('aria-describedby', describedBy.join(' '));
    else control.removeAttribute('aria-describedby');
  }

  if (message) {
    const error = h('p', { class: 'field__error', id: errorId }, icon('circle-alert'), message);
    // Put the message right under the label/legend, so it's seen before the control.
    const anchor = field.querySelector(':scope > label, :scope > legend');
    if (anchor) anchor.after(error);
    else field.prepend(error);
  }
}

export function setFieldErrors(form, errors) {
  for (const field of form.querySelectorAll('[data-field]')) {
    setFieldError(field, errors[field.dataset.field]);
  }
}
