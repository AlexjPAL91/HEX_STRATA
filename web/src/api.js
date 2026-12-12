// Calls the Strata server. Every change sends x-axis-csrf, which the server requires.
import { demoRequest, DEMO_NOTE } from './demo/api.js';
export const DEMO = import.meta.env.VITE_DEMO === 'true';

export class ApiError extends Error { constructor(status, message, details) { super(message); this.status = status; this.details = details; } }

async function request(method, url, body, opts = {}) {
  if (DEMO) {
    if (opts.raw || body instanceof FormData) throw new ApiError(400, DEMO_NOTE);
    try { return await demoRequest(method, url, body); } catch (e) { throw new ApiError(e.status || 400, e.message); }
  }
  const headers = { 'x-axis-csrf': '1' };
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
  if (opts.raw) { if (!res.ok) throw new ApiError(res.status, 'Download failed'); return res; }
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event('axis:signed-out'));
    throw new ApiError(res.status, json?.error || `Request failed (${res.status})`, json?.details);
  }
  return json;
}
export const api = {
  get: (u) => request('GET', u),
  post: (u, b = {}) => request('POST', u, b),
  put: (u, b = {}) => request('PUT', u, b),
  patch: (u, b = {}) => request('PATCH', u, b),
  del: (u) => request('DELETE', u),
  upload: (u, file, fields = {}) => { const fd = new FormData(); Object.entries(fields).forEach(([k, v]) => fd.append(k, v)); fd.append('file', file); return request('POST', u, fd); },
  download: async (u, name) => {
    if (DEMO) { window.alert(DEMO_NOTE); return; }
    const res = await request('GET', u, undefined, { raw: true });
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  },
};
