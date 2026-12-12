// Reads new lines from PostgreSQL log files and turns them into errors, warnings and slow statements for Hex.
// Formats: "stderr" (the default text log, any log_line_prefix that starts with a timestamp) and "csv" (log_destination = csvlog).
// Ordinary LOG lines are dropped, except "duration: … ms" (slow statements) and temporary-file and checkpoint warnings.
import fs from 'node:fs';
import path from 'node:path';

/** The newest file matching a path whose last part may contain * (rotated logs: postgresql-*.log). */
export function resolvePath(p) {
  if (!p.includes('*')) return p;
  const dir = path.dirname(p), re = new RegExp('^' + path.basename(p).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
  try {
    const files = fs.readdirSync(dir).filter((f) => re.test(f)).map((f) => path.join(dir, f));
    return files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
  } catch { return null; }
}

const LEVEL = /\b(LOG|WARNING|ERROR|FATAL|PANIC|DETAIL|STATEMENT|HINT|CONTEXT):\s{1,2}(.*)$/;
const STAMP = /^(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?)(?:\s*([A-Z]{2,5}|[+-]\d{2}(?::?\d{2})?))?/;
const WHO = /(?:user=|\b)([\w-]+)@([\w-]+)/;
const APP = /app(?:lication)?=([^\s,\]]+)/;

function keep(e) {
  if (e.level !== 'LOG') return e;
  const d = e.message.match(/^duration: ([\d.]+) ms\s+(?:statement|execute [^:]*):\s*(.*)$/s);
  if (d) return { ...e, level: 'SLOW', durationMs: Number(d[1]), message: d[2] || e.message };
  if (/^(temporary file|checkpoints are occurring too frequently|could not|terminating|database system was)/i.test(e.message)) return { ...e, level: /temporary file/i.test(e.message) ? 'LOG' : 'WARNING' };
  return null;
}
const toDate = (stamp, zone) => { if (!stamp) return new Date(); const z = !zone ? '' : zone === 'UTC' || zone === 'GMT' ? 'Z' : /^[+-]/.test(zone) ? zone : ''; const d = new Date(stamp.replace(' ', 'T') + z); return isNaN(d) ? new Date() : d; };

/** Parse stderr-format text into entries. */
export function parseStderr(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = line.match(LEVEL);
    if (!m) { if (out.length && /^\s/.test(line)) out[out.length - 1].message += '\n' + line.trim(); continue; }
    const [, level, msg] = m;
    if (['DETAIL', 'STATEMENT', 'HINT', 'CONTEXT'].includes(level)) { if (out.length) out[out.length - 1].detail = ((out[out.length - 1].detail || '') + `${level}: ${msg}\n`).slice(0, 4000); continue; }
    const st = line.match(STAMP), who = line.slice(0, line.indexOf(m[0])).match(WHO), app = line.match(APP);
    out.push({ at: toDate(st?.[1], st?.[2]), level, message: msg, detail: '', user: who?.[1] || '', app: app?.[1] || '' });
  }
  return out.map(keep).filter(Boolean);
}

/** Parse csvlog text (quoted fields, embedded newlines) into entries. */
export function parseCsv(text) {
  const rows = [];
  let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  // csvlog columns: 0 time, 1 user, 2 database, … 11 severity, 13 message, 14 detail, 15 hint, 19 query, 22 application
  return rows.filter((r) => r.length > 13).map((r) => keep({ at: toDate(...(r[0].match(STAMP) || []).slice(1)), level: r[11], message: r[13], detail: [r[14] && `DETAIL: ${r[14]}`, r[15] && `HINT: ${r[15]}`, r[19] && `STATEMENT: ${r[19]}`].filter(Boolean).join('\n'), user: r[1], app: r[22] || '' }))
    .filter(Boolean);
}

/** Follows one log file: remembers where it got to, starts at the end the first time, copes with rotation. */
export class LogTail {
  constructor(p, format = 'stderr') { this.pattern = p; this.format = format; this.file = null; this.pos = null; this.rest = ''; }
  read() {
    const file = resolvePath(this.pattern);
    if (!file || !fs.existsSync(file)) return [];
    const size = fs.statSync(file).size;
    if (file !== this.file) { this.pos = this.file === null ? size : 0; this.file = file; this.rest = ''; } // new file after rotation: read it from the top
    if (size < this.pos) this.pos = 0; // truncated
    if (size === this.pos) return [];
    const len = Math.min(size - this.pos, 8 * 1024 * 1024), buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, this.pos); } finally { fs.closeSync(fd); }
    this.pos += len;
    let text = this.rest + buf.toString('utf8');
    const cut = text.lastIndexOf('\n');
    this.rest = cut < 0 ? text : text.slice(cut + 1);
    text = cut < 0 ? '' : text.slice(0, cut + 1);
    return this.format === 'csv' ? parseCsv(text) : parseStderr(text);
  }
}
