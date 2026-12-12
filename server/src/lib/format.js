import { DateTime } from 'luxon';
import { usd } from './money.js';
import { config } from '../config.js';

/** Format a dataset value for people to read (exports, emails, PDFs). The web app mirrors these rules. */
export function formatValue(col, row, statusLabels = {}) {
  const v = row[col.key];
  if (v === null || v === undefined || v === '') return '';
  switch (col.type) {
    case 'money': return usd(Number(v), (col.currency && row[col.currency]) || col.fixedCurrency || 'USD');
    case 'number': return Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
    case 'percent': return Math.round(Number(v) * 10) / 10 + '%';
    case 'date': return DateTime.fromJSDate(new Date(v)).setZone('UTC').toFormat('LLL d, yyyy');
    case 'datetime': return DateTime.fromJSDate(new Date(v)).setZone(config.timezone).toFormat('LLL d, h:mm a');
    case 'bool': return v ? 'Yes' : 'No';
    case 'status': return statusLabels[v] || String(v).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
    default: return String(v);
  }
}
