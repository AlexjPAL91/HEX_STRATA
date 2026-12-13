// Public holidays by region, worked out from their rules (fixed dates, "third Monday", Easter), with the day off moved
// where that country moves it. Used to recommend change freezes. Holidays that follow a lunar calendar (Diwali, Eid,
// Chinese New Year) aren't computed here: add those freezes by hand.

const pad = (n) => String(n).padStart(2, '0');
export const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const dow = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 Sunday
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** The nth weekday of a month (n = -1 for the last). Weekday 0 is Sunday. */
function nth(y, m, weekday, n) {
  if (n > 0) { const first = dow(y, m, 1); return iso(y, m, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7); }
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate(), ld = dow(y, m, last);
  return iso(y, m, last - ((ld - weekday + 7) % 7));
}
/** Easter Sunday (Gregorian), by the anonymous algorithm. */
export function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(y, month, day);
}
const wd = (s) => new Date(`${s}T00:00:00Z`).getUTCDay();
/** US federal rule: Saturday → Friday, Sunday → Monday. */
const usObserved = (s) => (wd(s) === 6 ? addDays(s, -1) : wd(s) === 0 ? addDays(s, 1) : s);
/** UK and Canada: a holiday on a weekend moves to the next weekday that isn't already a holiday. */
function substitute(list) {
  const taken = new Set(list.map((h) => h.date));
  return list.map((h) => {
    if (wd(h.date) !== 0 && wd(h.date) !== 6) return h;
    let d = addDays(h.date, wd(h.date) === 6 ? 2 : 1);
    while (taken.has(d) || wd(d) === 0 || wd(d) === 6) d = addDays(d, 1);
    taken.add(d);
    return { ...h, date: d, observed: `${h.name} (observed)` };
  });
}

export const REGIONS = {
  US: { name: 'United States', tz: 'America/New_York', holidays: (y) => [
    ['New Year’s Day', usObserved(iso(y, 1, 1))], ['Martin Luther King Jr. Day', nth(y, 1, 1, 3)], ['Presidents’ Day', nth(y, 2, 1, 3)], ['Memorial Day', nth(y, 5, 1, -1)],
    ['Juneteenth', usObserved(iso(y, 6, 19))], ['Independence Day', usObserved(iso(y, 7, 4))], ['Labor Day', nth(y, 9, 1, 1)], ['Columbus Day', nth(y, 10, 1, 2)],
    ['Veterans Day', usObserved(iso(y, 11, 11))], ['Thanksgiving', nth(y, 11, 4, 4)], ['Day after Thanksgiving', addDays(nth(y, 11, 4, 4), 1)], ['Christmas Day', usObserved(iso(y, 12, 25))]] },
  CA: { name: 'Canada', tz: 'America/Toronto', holidays: (y) => substitute([
    { name: 'New Year’s Day', date: iso(y, 1, 1) }, { name: 'Good Friday', date: addDays(easter(y), -2) },
    { name: 'Victoria Day', date: (() => { let d = iso(y, 5, 24); while (wd(d) !== 1) d = addDays(d, -1); return d; })() },
    { name: 'Canada Day', date: iso(y, 7, 1) }, { name: 'Labour Day', date: nth(y, 9, 1, 1) }, { name: 'National Day for Truth and Reconciliation', date: iso(y, 9, 30) },
    { name: 'Thanksgiving', date: nth(y, 10, 1, 2) }, { name: 'Remembrance Day', date: iso(y, 11, 11) }, { name: 'Christmas Day', date: iso(y, 12, 25) }, { name: 'Boxing Day', date: iso(y, 12, 26) }]).map((h) => [h.observed || h.name, h.date]) },
  MX: { name: 'Mexico', tz: 'America/Monterrey', holidays: (y) => [
    ['Año Nuevo', iso(y, 1, 1)], ['Día de la Constitución', nth(y, 2, 1, 1)], ['Natalicio de Benito Juárez', nth(y, 3, 1, 3)], ['Jueves Santo', addDays(easter(y), -3)], ['Viernes Santo', addDays(easter(y), -2)],
    ['Día del Trabajo', iso(y, 5, 1)], ['Día de la Independencia', iso(y, 9, 16)], ...((y - 2024) % 6 === 0 ? [['Transmisión del Poder Ejecutivo', iso(y, 10, 1)]] : []),
    ['Día de la Revolución', nth(y, 11, 1, 3)], ['Navidad', iso(y, 12, 25)]] },
  GB: { name: 'United Kingdom (England and Wales)', tz: 'Europe/London', holidays: (y) => substitute([
    { name: 'New Year’s Day', date: iso(y, 1, 1) }, { name: 'Good Friday', date: addDays(easter(y), -2) }, { name: 'Easter Monday', date: addDays(easter(y), 1) },
    { name: 'Early May bank holiday', date: nth(y, 5, 1, 1) }, { name: 'Spring bank holiday', date: nth(y, 5, 1, -1) }, { name: 'Summer bank holiday', date: nth(y, 8, 1, -1) },
    { name: 'Christmas Day', date: iso(y, 12, 25) }, { name: 'Boxing Day', date: iso(y, 12, 26) }]).map((h) => [h.observed || h.name, h.date]) },
  DE: { name: 'Germany (national holidays)', tz: 'Europe/Berlin', holidays: (y) => [
    ['Neujahr', iso(y, 1, 1)], ['Karfreitag', addDays(easter(y), -2)], ['Ostermontag', addDays(easter(y), 1)], ['Tag der Arbeit', iso(y, 5, 1)], ['Christi Himmelfahrt', addDays(easter(y), 39)],
    ['Pfingstmontag', addDays(easter(y), 50)], ['Tag der Deutschen Einheit', iso(y, 10, 3)], ['1. Weihnachtstag', iso(y, 12, 25)], ['2. Weihnachtstag', iso(y, 12, 26)]] },
  FR: { name: 'France', tz: 'Europe/Paris', holidays: (y) => [
    ['Jour de l’an', iso(y, 1, 1)], ['Lundi de Pâques', addDays(easter(y), 1)], ['Fête du Travail', iso(y, 5, 1)], ['Victoire 1945', iso(y, 5, 8)], ['Ascension', addDays(easter(y), 39)],
    ['Lundi de Pentecôte', addDays(easter(y), 50)], ['Fête nationale', iso(y, 7, 14)], ['Assomption', iso(y, 8, 15)], ['Toussaint', iso(y, 11, 1)], ['Armistice', iso(y, 11, 11)], ['Noël', iso(y, 12, 25)]] },
  IN: { name: 'India (national holidays)', tz: 'Asia/Kolkata', holidays: (y) => [['Republic Day', iso(y, 1, 26)], ['Independence Day', iso(y, 8, 15)], ['Gandhi Jayanti', iso(y, 10, 2)]] },
};

/** [{ region, date, name }] for one region and year, sorted. */
export function holidaysFor(region, year) {
  const R = REGIONS[region];
  if (!R) return [];
  return R.holidays(year).map(([name, date]) => ({ region, date, name })).sort((a, b) => a.date.localeCompare(b.date));
}
export function holidaysBetween(regions, from, to) {
  const out = [];
  for (let y = from.getUTCFullYear(); y <= to.getUTCFullYear(); y++) for (const r of regions) out.push(...holidaysFor(r, y));
  const a = from.toISOString().slice(0, 10), b = to.toISOString().slice(0, 10);
  return out.filter((h) => h.date >= a && h.date <= b).sort((x, y) => x.date.localeCompare(y.date) || x.region.localeCompare(y.region));
}

/* ---------- local wall-clock times in a time zone ---------- */
function offsetMs(at, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(at).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - at.getTime();
}
/** The instant when the clock in `tz` reads y-m-d h:mi. */
export function zoned(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - offsetMs(new Date(guess), tz);
  t = guess - offsetMs(new Date(t), tz); // once more, for days the clocks change
  return new Date(t);
}
/** The wall-clock parts of an instant in `tz`. */
export function partsIn(at, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })
    .formatToParts(at).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}

/* ---------- recommended freezes ---------- */
const isWorkday = (s, off) => wd(s) !== 0 && wd(s) !== 6 && !off.has(s);
/**
 * Freezes to recommend between from and to:
 *  - each regional holiday, from 6 PM local on the last working day before it (and any weekend it joins) to 8 AM on the next working day,
 *    because fewer people are around to answer if a change goes wrong;
 *  - year-end, from the third Friday of December to the second working day of January (people away, finance closing the year);
 *  - quarter-end close, the last three working days of each quarter and the first two of the next, as a warning only.
 * Back-to-back holidays become one freeze. Each has a stable key so accepted or dismissed ones aren't suggested again.
 */
export function recommendFreezes(regions, from, to) {
  const out = [];
  for (const region of regions) {
    const R = REGIONS[region];
    if (!R) continue;
    const hol = holidaysBetween([region], new Date(from.getTime() - 20 * 86400e3), new Date(to.getTime() + 20 * 86400e3));
    const off = new Set(hol.map((h) => h.date));
    const groups = [];
    for (const h of hol) {
      let start = h.date, end = h.date;
      while (!isWorkday(addDays(start, -1), off)) start = addDays(start, -1);
      while (!isWorkday(addDays(end, 1), off)) end = addDays(end, 1);
      const g = groups.find((x) => x.start <= addDays(end, 1) && x.end >= addDays(start, -1));
      if (g) { g.start = g.start < start ? g.start : start; g.end = g.end > end ? g.end : end; g.names.push(h.name); }
      else groups.push({ start, end, names: [h.name] });
    }
    for (const g of groups) {
      const before = addDays(g.start, -1), after = addDays(g.end, 1);
      const [by, bm, bd] = before.split('-').map(Number), [ay, am, ad] = after.split('-').map(Number);
      const s = zoned(by, bm, bd, 18, 0, R.tz), e = zoned(ay, am, ad, 8, 0, R.tz);
      if (e < from || s > to) continue;
      const names = [...new Set(g.names)];
      out.push({ key: `holiday:${region}:${g.start}`, name: `${names.join(' and ')} (${region})`, region, scope: 'region', mode: 'block', source: 'holiday', starts: s, ends: e,
        why: `Public ${names.length > 1 ? 'holidays' : 'holiday'} in ${R.name}: fewer people are around to help if a change goes wrong.` });
    }
  }
  const tz = REGIONS[regions[0]]?.tz || 'America/New_York';
  for (let y = from.getUTCFullYear() - 1; y <= to.getUTCFullYear(); y++) {
    // year-end: third Friday of December to the morning of the second working day in January
    const fri = nth(y, 12, 5, 3).split('-').map(Number);
    let jan = iso(y + 1, 1, 1), seen = 0;
    while (seen < 2) { jan = addDays(jan, 1); if (wd(jan) !== 0 && wd(jan) !== 6) seen++; }
    const [jy, jm, jd] = jan.split('-').map(Number);
    const ys = zoned(fri[0], fri[1], fri[2], 18, 0, tz), ye = zoned(jy, jm, jd, 8, 0, tz);
    if (!(ye < from || ys > to)) out.push({ key: `yearend:${y}`, name: `Year-end freeze ${y}`, region: null, scope: 'all', mode: 'block', source: 'business', starts: ys, ends: ye,
      why: 'Holidays across every region and the financial year closing: changes wait until January.' });
    // quarter-end close for March, June and September (December is inside the year-end freeze)
    for (const qm of [3, 6, 9]) {
      let last = iso(y, qm + 1, 1), n = 0, start;
      while (n < 3) { last = addDays(last, -1); if (wd(last) !== 0 && wd(last) !== 6) { n++; start = last; } }
      let end = iso(y, qm, new Date(Date.UTC(y, qm, 0)).getUTCDate()); n = 0;
      while (n < 2) { end = addDays(end, 1); if (wd(end) !== 0 && wd(end) !== 6) n++; }
      const [sy, sm, sd] = start.split('-').map(Number), [ey, em, ed] = addDays(end, 1).split('-').map(Number);
      const qs = zoned(sy, sm, sd, 0, 0, tz), qe = zoned(ey, em, ed, 0, 0, tz);
      if (!(qe < from || qs > to)) out.push({ key: `quarter:${y}-${qm}`, name: `Quarter-end close Q${qm / 3} ${y}`, region: null, scope: 'all', mode: 'warn', source: 'business', starts: qs, ends: qe,
        why: 'Finance closes the quarter: reporting and the ERP are busiest, so changes get a warning.' });
    }
  }
  // a holiday freeze that sits wholly inside a company-wide block (year-end) adds nothing
  const wide = out.filter((f) => f.scope === 'all' && f.mode === 'block');
  return out.filter((f) => f.source !== 'holiday' || !wide.some((w) => w.starts <= f.starts && w.ends >= f.ends)).sort((a, b) => a.starts - b.starts);
}
