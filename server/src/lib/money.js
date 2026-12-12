/** Display helpers shared by datasets and reports. */
export const usd = (n, cur = 'USD') => {
  if (n === null || n === undefined) return '';
  const sym = { USD: '$', EUR: '€', GBP: '£' }[cur];
  const abs = Math.abs(n);
  const s = abs >= 1e6 ? (abs / 1e6).toFixed(1) + 'M' : abs >= 1e4 ? Math.round(abs).toLocaleString('en-US') : abs.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return (n < 0 ? '−' : '') + (sym || '') + s + (sym ? '' : ' ' + cur);
};
/** Read an amount written any common way: "$1,250.00", "1.250,00", "(400)", "-12.5", "€3.2M" */
export function parseAmount(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  let s = String(v).trim(), neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[A-Z]{3}|[$€£¥R]/g, '').replace(/\s/g, '');
  if (s.startsWith('-') || s.startsWith('−')) { neg = !neg; s = s.slice(1); }
  let mult = 1;
  if (/[kK]$/.test(s)) { mult = 1e3; s = s.slice(0, -1); } else if (/[mM]$/.test(s)) { mult = 1e6; s = s.slice(0, -1); }
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? (neg ? -n : n) * mult : null;
}
/** Read a date written any common way into YYYY-MM-DD, or null. */
const valid = (y, mo, d) => { const dt = new Date(Date.UTC(Number(y), mo - 1, d)); return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === Number(d) ? `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null; };
export function parseDate(v, year = new Date().getFullYear(), dayFirst = false) {
  if (!v) return null;
  const s = String(v).trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return valid(m[1], Number(m[2]), Number(m[3]));
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})/))) return valid(m[1], Number(m[2]), Number(m[3]));
  if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/))) {
    // month first (US) unless the first number can only be a day, or dayFirst is set for the import
    const y = m[3].length === 2 ? '20' + m[3] : m[3];
    let [mo, d] = [Number(m[1]), Number(m[2])];
    if (mo > 12 || dayFirst) [mo, d] = [d, mo];
    return valid(y, mo, d);
  }
  const mon = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  if ((m = s.match(/^([A-Za-z]{3})[a-z]*\.? (\d{4})$/)) && mon[m[1].toLowerCase()]) return valid(m[2], mon[m[1].toLowerCase()], 1);
  if ((m = s.match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2})(?!\d)(?:,? (\d{4}))?/)) && mon[m[1].toLowerCase()]) return valid(m[3] || year, mon[m[1].toLowerCase()], Number(m[2]));
  if ((m = s.match(/^(\d{1,2}) ([A-Za-z]{3})[a-z]*\.?,? (\d{4})/)) && mon[m[2].toLowerCase()]) return valid(m[3], mon[m[2].toLowerCase()], Number(m[1]));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}
