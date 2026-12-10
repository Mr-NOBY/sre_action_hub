/**
 * The application state store. One store per page load.
 *
 * - getState() returns the current (frozen) state.
 * - setState(patch) shallow-merges a patch, or the result of patch(state),
 *   then calls every subscriber with (state, previousState).
 * - Subscribers compare slices by identity to decide what to redraw, so
 *   updates must replace nested objects rather than mutate them.
 */
export function createStore(initialState) {
  let state = Object.freeze({ ...initialState });
  const listeners = new Set();

  return {
    getState() {
      return state;
    },
    setState(patch) {
      const previous = state;
      const changes = typeof patch === 'function' ? patch(previous) : patch;
      state = Object.freeze({ ...previous, ...changes });
      for (const listener of listeners) listener(state, previous);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const IDLE = Object.freeze({ status: 'idle', error: null });
export const LOADING = Object.freeze({ status: 'loading', error: null });

/** The full state shape (docs/state-plan.md section 3). Each page uses the slices it needs. */
export function initialState(now = new Date()) {
  return {
    now,
    user: null,

    filters: null,
    incidents: [],
    total: 0,
    hasLoaded: false,

    selected: null,
    statusForm: { next: null, errors: {}, submitting: false, message: null },

    services: [],

    form: {
      mode: 'create',
      editId: null,
      values: { serviceSlug: '', severity: '', title: '', impact: '', startedAt: '' },
      errors: {},
      showSummary: false,
      submitting: false,
      created: null,
    },
    duplicates: [],

    request: IDLE,
    toasts: [],
  };
}
