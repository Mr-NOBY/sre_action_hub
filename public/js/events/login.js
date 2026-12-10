/** Sign-in page. */
import { safeNextPage } from '../url.js';
import { toErrorState } from './common.js';

const MESSAGES = {
  401: 'Username or password is incorrect.',
  429: 'Too many sign-in attempts. Wait a minute and try again.',
};

export function initLoginPage({ api }) {
  const form = document.querySelector('[data-form="login"]');
  const errorBox = document.querySelector('[data-region="login-error"]');
  const errorText = document.querySelector('[data-region="login-error-text"]');
  const submit = form.querySelector('button[type="submit"]');
  const next = safeNextPage(new URLSearchParams(location.search).get('next'));

  // Already signed in? Skip the form.
  api.me().then(
    () => location.replace(next),
    () => {},
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = form.elements.username.value.trim();
    const password = form.elements.password.value;
    if (!username || !password) {
      showError('Enter your username and password.');
      (username ? form.elements.password : form.elements.username).focus();
      return;
    }

    submit.disabled = true;
    submit.textContent = 'Signing in…';
    try {
      await api.login(username, password);
      location.replace(next);
    } catch (error) {
      showError(MESSAGES[error.status] ?? toErrorState(error).message);
      form.elements.password.value = '';
      form.elements.password.focus();
      submit.disabled = false;
      submit.textContent = 'Sign in';
    }
  });

  function showError(message) {
    errorText.textContent = message;
    errorBox.hidden = false;
  }
}
