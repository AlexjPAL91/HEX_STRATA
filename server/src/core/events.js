// A tiny in-process event bus. Automations listen; anything that changes data can emit.
const listeners = [];
export const onEvent = (fn) => listeners.push(fn);
/** Run listeners after the current request work; failures are logged, never thrown to the caller. */
export function emit(event) {
  if (event.fromAutomation) return;
  setImmediate(async () => { for (const fn of listeners) { try { await fn(event); } catch (e) { console.error('event listener failed', e.message); } } });
}

/** Approval decisions handled by platform services (workflows), keyed by the approval's callback. */
export const approvalHooks = {};
