// Mirrors the server's formatting rules (server/src/lib/format.js).
const SYM = { USD: '$', EUR: '€', GBP: '£' };
export function money(n, cur = 'USD') {
  if (n === null || n === undefined || n === '') return '';
  n = Number(n);
  const sym = SYM[cur], abs = Math.abs(n);
  const s = abs >= 1e6 ? (abs / 1e6).toFixed(1) + 'M' : abs >= 1e4 ? Math.round(abs).toLocaleString('en-US') : abs.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return (n < 0 ? '−' : '') + (sym || '') + s + (sym ? '' : ' ' + cur);
}
export const date = (v) => (v ? new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');
export const dateTime = (v) => (v ? new Date(v).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
export const time = (v) => (v ? new Date(v).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '');
export function when(v) {
  if (!v) return '';
  const d = new Date(v), now = new Date(), days = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
export const label = (s, labels = {}) => (s === null || s === undefined ? '' : labels[s] || String(s).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()));
export function cell(col, row, labels) {
  const v = row[col.key];
  if (v === null || v === undefined || v === '') return '';
  switch (col.type) {
    case 'money': return money(v, (col.currency && row[col.currency]) || 'USD');
    case 'number': return Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
    case 'percent': return Math.round(Number(v) * 10) / 10 + '%';
    case 'date': return date(v);
    case 'datetime': return dateTime(v);
    case 'bool': return v ? 'Yes' : 'No';
    case 'status': return label(v, labels);
    default: return String(v);
  }
}
// Status colours: green good, amber needs a look, red needs action, blue in motion, grey done or neutral
const TONE = {
  good: ['signed', 'healthy', 'passed', 'within', 'green', 'On track', 'Active', 'Approved', 'Done', 'Complete', 'Completed', 'Healthy', 'Passing', 'Met', 'Current', 'Resolved', 'Closed', 'reconciled', 'approved', 'paid', 'active', 'current', 'healthy', 'delivered', 'imported', 'done', 'sent', 'reconciled'],
  warn: ['awaiting_signature', 'in_approval', 'watch', 'amber', 'yellow', 'At risk', 'Watch', 'Pending', 'Due soon', 'Needs review', 'In review', 'Waiting', 'Partial', 'Draft', 'medium', 'reconciling', 'needs_review', 'watch', 'due_soon', 'on_hold', 'waiting', 'pending_approval', 'pending', 'imported_with_warnings', 'expires_soon', 'in_review', 'invited', 'needs_reset', 'proposed', 'disputed'],
  bad: ['declined', 'at_risk', 'over', 'red', 'Critical', 'Overdue', 'Failed', 'Blocked', 'Breached', 'Rejected', 'High', 'Late', 'Expired', 'Flagged', 'late', 'overdue', 'critical', 'rejected', 'failed', 'interest_overdue', 'suspended', 'at_risk', 'high'],
  info: ['open', 'in_progress', 'scheduled', 'draft', 'new', 'matching', 'ready', 'staged'],
};
// the generated modules' own status words, matched without regard to case or stray spaces
const LOOSE = {
  bad: ['critical', 'failed', 'failing', 'blocked', 'breached', 'rejected', 'overdue', 'missing', 'missing items', 'flagged', 'unsupported', 'backups failing',
    'escalated', 'exception', 'not met', 'expired', 'stock-out', 'denied', 'declined', 'disputed', 'above appetite', 'over capacity', 'gaps found', 'gap',
    'stale', 'degraded', 'lost', 'late', 'at risk', 'investigating', 'over'],
  warn: ['watch', 'on watch', 'due soon', 'due today', 'needs review', 'needs approval', 'waiting', 'review', 'in review', 'under review', 'expiring', 'expires soon',
    'open', 'behind', 'lagging', 'partial', 'low stock', 'near limit', 'slow', 'your turn', 'unapproved', 'patch due', 'warning', 'possible duplicate', 'rework',
    'ready for decision', 'awaiting capital planning', 'draft ready', 'not sent', 'submitted', 'requested', 'screening'],
  good: ['complete', 'completed', 'closed', 'done', 'approved', 'passed', 'resolved', 'paid', 'signed', 'granted', 'filled', 'shipped', 'received', 'matched',
    'certified', 'succeeded', 'converted', 'offer accepted', 'accepted', 'provisioned', 'removed', 'confirmed', 'booked', 'sent', 'proven', 'healthy', 'on track',
    'on target', 'passing', 'effective', 'within appetite', 'within capacity', 'ok', 'live', 'current'],
  info: ['in progress', 'active', 'planned', 'scheduled', 'ready', 'draft', 'new', 'in delivery', 'testing', 'running', 'onboarding', 'in transit', 'ordered'],
};
export function tone(s) {
  for (const [k, list] of Object.entries(TONE)) if (list.includes(s)) return k;
  const v = String(s || '').trim().toLowerCase();
  for (const [k, list] of Object.entries(LOOSE)) if (list.includes(v)) return k;
  if (v.startsWith('pending')) return 'warn';
  return 'neutral';
}
