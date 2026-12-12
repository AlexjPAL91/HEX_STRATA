export class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
export const badRequest = (m, d) => new HttpError(400, m, d);
export const unauthorized = (m = 'Sign in to continue.') => new HttpError(401, m);
export const forbidden = (m = 'You don’t have access to this.') => new HttpError(403, m);
export const notFound = (m = 'Not found.') => new HttpError(404, m);
export const conflict = (m) => new HttpError(409, m);

/** Parse a request part with a zod schema, turning failures into a readable 400. */
export function parse(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest('Some fields aren’t right.', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
}
