import zlib from 'node:zlib';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import Papa from 'papaparse';
import ExcelJS from 'exceljs';
import AdmZip from 'adm-zip';
import mammoth from 'mammoth';
import { config } from '../config.js';
import { detect } from './detect.js';

const run = promisify(execFile);
const MAX_ROWS = 200000;

// ---------- helpers ----------
const table = (head, rows) => {
  const fields = head.map((h, i) => String(h ?? '').trim() || `Column ${i + 1}`);
  const seen = {};
  const uniq = fields.map((f) => { seen[f] = (seen[f] || 0) + 1; return seen[f] > 1 ? `${f} ${seen[f]}` : f; });
  return { fields: uniq, rows: rows.filter((r) => r.some((x) => x !== '' && x !== null && x !== undefined)).slice(0, MAX_ROWS).map((r) => uniq.map((_, i) => (r[i] === undefined || r[i] === null ? '' : String(r[i])))) };
};
const flatten = (o, p = '', out = {}) => {
  for (const [k, v] of Object.entries(o || {})) {
    const key = p ? `${p}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out); else out[key] = Array.isArray(v) ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : x)).join('; ') : v;
  }
  return out;
};
const fromObjects = (objs) => { const keys = []; objs.forEach((o) => Object.keys(o).forEach((k) => { if (!keys.includes(k)) keys.push(k); })); return table(keys, objs.map((o) => keys.map((k) => o[k]))); };
const decode = (buf) => {
  let s = buf.toString('utf8');
  if (s.includes('\uFFFD')) s = buf.toString('latin1');
  return s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
};
const yymmdd = (s) => `20${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}`;
const ymd = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
async function hasCmd(cmd) { try { await run('which', [cmd]); return true; } catch { return false; } }
async function withTemp(buffer, ext, fn) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'axis-'));
  const file = path.join(dir, 'in.' + ext);
  await fs.promises.writeFile(file, buffer);
  try { return await fn(file, dir); } finally { await fs.promises.rm(dir, { recursive: true, force: true }); }
}

// ---------- text formats ----------
function delimited(tx, o = {}) {
  const delimiter = { comma: ',', semicolon: ';', tab: '\t', pipe: '|' }[o.delimiter] || '';
  const r = Papa.parse(tx.trim(), { delimiter, skipEmptyLines: 'greedy' });
  const rows = r.data;
  if (!rows.length) return { fields: [], rows: [], detail: 'The file is empty.' };
  const noHead = o.header === false;
  const t = table(noHead ? rows[0].map((_, i) => `Column ${i + 1}`) : rows[0], noHead ? rows : rows.slice(1));
  return { ...t, detail: `Delimiter: ${{ ',': 'comma', ';': 'semicolon', '\t': 'tab', '|': 'pipe' }[r.meta.delimiter] || r.meta.delimiter}`, options: ['delimiter', 'header'] };
}
function fixedWidth(tx) {
  const lines = tx.split('\n').filter((l) => l.trim());
  if (lines.length > 1 && / {2,}/.test(lines[0])) { const rows = lines.map((l) => l.trim().split(/ {2,}/)); return { ...table(rows[0], rows.slice(1)), detail: 'Columns found where the text lines up' }; }
  return { ...table(['Line', 'Text'], lines.map((l, i) => [i + 1, l])), detail: 'Plain text, one row per line', text: tx };
}
function json(tx) {
  const j = JSON.parse(tx);
  const arr = Array.isArray(j) ? j : (Object.values(j).find((v) => Array.isArray(v)) || [j]);
  return { ...fromObjects(arr.map((x) => (x && typeof x === 'object' ? flatten(x) : { value: x }))), detail: `${arr.length} objects; nested fields flattened` };
}
function ndjson(tx) {
  const objs = []; let bad = 0;
  for (const l of tx.split('\n')) { if (!l.trim()) continue; try { objs.push(flatten(JSON.parse(l))); } catch { bad++; } }
  return { ...fromObjects(objs), detail: `One record per line${bad ? `; ${bad} lines couldn’t be read` : ''}` };
}
function yaml(tx) {
  const objs = []; let cur = null;
  for (const l of tx.split('\n')) { const m = l.match(/^\s*(-\s*)?([\w .-]+):\s*(.*)$/); if (!m) continue; if (m[1] || !cur) { cur = {}; objs.push(cur); } cur[m[2].trim()] = m[3].replace(/^["']|["']$/g, ''); }
  return { ...fromObjects(objs), detail: 'List of records' };
}
function html(tx) {
  const rows = [];
  (tx.match(/<tr[\s\S]*?<\/tr>/gi) || []).forEach((r) => rows.push((r.match(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim())));
  if (!rows.length) throw new Error('No table found in this page.');
  return { ...table(rows[0], rows.slice(1)), detail: 'First table on the page' };
}
function markdown(tx) {
  const rows = tx.split('\n').filter((l) => /^\s*\|/.test(l) && !/^\s*\|[\s:|-]+\|\s*$/.test(l)).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  return { ...table(rows[0] || [], rows.slice(1)), detail: 'Markdown table' };
}
/** Find the repeating record element and turn each into a row of its leaf values. */
export function xmlRecords(tx) {
  const body = tx.replace(/<\?xml[^>]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '');
  const counts = {};
  for (const m of body.matchAll(/<([A-Za-z_][\w:.-]*)[\s>]/g)) counts[m[1]] = (counts[m[1]] || 0) + 1;
  const esc = (n) => n.replace(/[.]/g, '\\.');
  const cand = Object.keys(counts).filter((n) => counts[n] > 1).sort((a, b) => counts[b] - counts[a]);
  const rec = cand.find((n) => { const m = body.match(new RegExp(`<${esc(n)}[\\s>]([\\s\\S]*?)</${esc(n)}>`)); return m && /<[A-Za-z][^>]*>[^<]+</.test(m[1]); });
  const leaves = (chunk) => {
    const o = {};
    for (const m of chunk.matchAll(/<([A-Za-z_][\w:.-]*)([^>]*)>([^<]+)<\/\1>/g)) {
      const k = m[1].replace(/^\w+:/, ''); let key = k, i = 2;
      while (o[key] !== undefined) key = `${k} ${i++}`;
      o[key] = m[3].trim().replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
      const cur = m[2].match(/(?:Ccy|currencyID)="([A-Z]{3})"/); if (cur) o[`${k} currency`] = cur[1];
    }
    return o;
  };
  if (!rec) return { ...fromObjects([leaves(body)]), detail: 'Single record' };
  const objs = [...body.matchAll(new RegExp(`<${esc(rec)}[\\s>]([\\s\\S]*?)</${esc(rec)}>`, 'g'))].map((m) => leaves(m[1]));
  return { ...fromObjects(objs), detail: `Each <${rec.replace(/^\w+:/, '')}> is a record`, recordTag: rec };
}
function camt(tx) {
  const acct = (tx.match(/<Acct>[\s\S]*?<Id>\s*(?:<[^>]+>\s*)*([^<\s]+)/) || [])[1] || '';
  const cur = (tx.match(/<Acct>[\s\S]*?<Ccy>([A-Z]{3})<\/Ccy>/) || [])[1] || '';
  const objs = [...tx.matchAll(/<Ntry>([\s\S]*?)<\/Ntry>/g)].map((m) => {
    const g = (re) => (m[1].match(re) || [])[1] || '';
    return { Account: acct, Date: g(/<BookgDt>\s*<Dt(?:Tm)?>([^<]{10})/), Amount: g(/<Amt[^>]*>([^<]+)</), Currency: g(/<Amt Ccy="([A-Z]{3})"/) || cur, Direction: /CRDT/.test(g(/<CdtDbtInd>([^<]+)</)) ? 'Credit' : 'Debit',
      Reference: g(/<NtryRef>([^<]+)</) || g(/<EndToEndId>([^<]+)</) || g(/<AcctSvcrRef>([^<]+)</), Description: g(/<AddtlNtryInf>([^<]+)</) || g(/<Ustrd>([^<]+)</) };
  });
  const closing = (tx.match(/<Bal>(?:(?!<\/Bal>)[\s\S])*?<Cd>CLBD<\/Cd>(?:(?!<\/Bal>)[\s\S])*?<Amt[^>]*>([^<]+)<\/Amt>(?:(?!<\/Bal>)[\s\S])*?<CdtDbtInd>(\w+)/) || []);
  return { ...fromObjects(objs), detail: `ISO 20022 statement · account ${acct} · ${objs.length} entries`, meta: { currency: cur, closing: closing[1] ? { [acct]: Number(closing[1]) * (closing[2] === 'DBIT' ? -1 : 1) } : {} } };
}
function mt940(tx) {
  const out = [], closing = {}; let acct = '', cur = '';
  const blocks = tx.split(/\n(?=:)/);
  blocks.forEach((l, i) => {
    if (l.startsWith(':25:')) acct = l.slice(4).trim();
    const bal = l.match(/^:6[02]F:([CD])(\d{6})([A-Z]{3})([\d,]+)/);
    if (bal) { cur = bal[3]; if (l.startsWith(':62F:')) closing[acct] = Number(bal[4].replace(',', '.')) * (bal[1] === 'D' ? -1 : 1); }
    const m = l.match(/^:61:(\d{6})(\d{4})?(R?[CD])([A-Z]?)([\d,]+)N(\w{3})([^/\n]*)(?:\/\/(\S*))?/);
    if (m) { const nx = (blocks[i + 1] || '').match(/^:86:([\s\S]*)/); out.push({ Account: acct, Date: yymmdd(m[1]), Direction: m[3].includes('C') ? 'Credit' : 'Debit', Amount: m[5].replace(',', '.'), Currency: cur, Reference: (m[7] || '').trim() || m[8] || '', Description: nx ? nx[1].replace(/\n/g, ' ').trim() : '' }); }
  });
  return { ...fromObjects(out), detail: `SWIFT statement · account ${acct} · ${out.length} transactions`, meta: { currency: cur, closing } };
}
function bai2(tx) {
  let acct = '', cur = '', date = ''; const out = [], closing = {};
  const T = { 115: 'Lockbox deposit', 165: 'Preauthorized ACH credit', 195: 'Incoming wire', 469: 'Outgoing ACH', 475: 'Check paid', 495: 'Outgoing wire', 698: 'Fee', 699: 'Miscellaneous debit' };
  const lines = tx.split('\n'); const recs = [];
  for (const l of lines) { if (l.startsWith('88,') && recs.length) recs[recs.length - 1] += ',' + l.slice(3); else recs.push(l); }
  for (const l of recs) {
    const p = l.replace(/\/\s*$/, '').split(',');
    if (p[0] === '02') { date = '20' + p[4].slice(0, 2) + '-' + p[4].slice(2, 4) + '-' + p[4].slice(4, 6); cur = p[6] || 'USD'; }
    if (p[0] === '03') { acct = p[1]; cur = p[2] || cur; const i = p.indexOf('015'); if (i > 0 && p[i + 1]) closing[acct] = Number(p[i + 1]) / 100; }
    if (p[0] === '16') { const code = Number(p[1]); out.push({ Account: acct, Date: date, Type: T[code] || `Type ${code}`, Direction: code < 400 ? 'Credit' : 'Debit', Amount: (Number(p[2]) / 100).toFixed(2), Currency: cur, Reference: p[4] || p[5] || '', Description: p.slice(6).join(',').trim() }); }
  }
  return { ...fromObjects(out), detail: `BAI2 · ${new Set(out.map((x) => x.Account)).size} accounts · ${out.length} transactions`, meta: { currency: cur, closing } };
}
function ofx(tx) {
  const acct = (tx.match(/<ACCTID>([^<\s]+)/i) || [])[1] || '';
  const cur = (tx.match(/<CURDEF>([A-Z]{3})/i) || [])[1] || '';
  const out = [...tx.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|(?=<\/BANKTRANLIST>))/gi)].map((m) => {
    const g = (k) => ((m[1].match(new RegExp(`<${k}>([^<\\n]*)`, 'i')) || [])[1] || '').trim();
    return { Account: acct, Date: ymd(g('DTPOSTED')), Type: g('TRNTYPE'), Amount: g('TRNAMT'), Currency: cur, Payee: g('NAME'), Description: g('MEMO') || g('NAME'), Reference: g('FITID') || g('CHECKNUM') };
  });
  const bal = (tx.match(/<LEDGERBAL>[\s\S]*?<BALAMT>([-\d.]+)/i) || [])[1];
  return { ...fromObjects(out), detail: `OFX · ${out.length} transactions`, meta: { currency: cur, closing: bal ? { [acct]: Number(bal) } : {} } };
}
function nacha(tx) {
  const out = []; let company = '', effective = '';
  for (const l of tx.split('\n')) {
    if (l[0] === '5') { company = l.slice(4, 20).trim(); effective = '20' + l.slice(69, 75).replace(/(\d{2})(\d{2})(\d{2})/, '$1-$2-$3'); }
    if (l[0] === '6') out.push({ Company: company, 'Effective date': effective, Transaction: { 22: 'Checking credit', 27: 'Checking debit', 32: 'Savings credit', 37: 'Savings debit' }[l.slice(1, 3)] || l.slice(1, 3), 'Routing number': l.slice(3, 12), 'Account (last 4)': l.slice(12, 29).trim().slice(-4), Amount: (Number(l.slice(29, 39)) / 100).toFixed(2), 'Individual ID': l.slice(39, 54).trim(), Name: l.slice(54, 76).trim() });
  }
  return { ...fromObjects(out), detail: `NACHA ACH · ${out.length} entries · ${company}` };
}
function pain(tx) {
  const out = [...tx.matchAll(/<CdtTrfTxInf>([\s\S]*?)<\/CdtTrfTxInf>/g)].map((m) => {
    const g = (re) => (m[1].match(re) || [])[1] || '';
    return { Reference: g(/<EndToEndId>([^<]+)/), Amount: g(/<InstdAmt[^>]*>([^<]+)/), Currency: g(/<InstdAmt Ccy="([A-Z]{3})"/), Creditor: g(/<Cdtr>\s*<Nm>([^<]+)/), 'Creditor account': g(/<CdtrAcct>[\s\S]*?<IBAN>([^<]+)/) || g(/<CdtrAcct>[\s\S]*?<Id>\s*(?:<[^>]+>\s*)*([^<\s]+)/), Description: g(/<Ustrd>([^<]+)/) };
  });
  return { ...fromObjects(out), detail: `pain.001 · ${out.length} payments` };
}
function ubl(tx) {
  const g = (re) => (tx.match(re) || [])[1] || '';
  const row = { 'Invoice number': g(/<cbc:ID>([^<]+)/), Supplier: g(/<cac:AccountingSupplierParty>[\s\S]*?<cbc:(?:Name|RegistrationName)>([^<]+)/), Amount: g(/<cbc:PayableAmount[^>]*>([^<]+)/), Currency: g(/<cbc:PayableAmount currencyID="([A-Z]{3})"/) || g(/<cbc:DocumentCurrencyCode>([^<]+)/),
    'Issue date': g(/<cbc:IssueDate>([^<]+)/), 'Due date': g(/<cbc:DueDate>([^<]+)/) || g(/<cbc:PaymentDueDate>([^<]+)/), 'PO number': g(/<cac:OrderReference>\s*<cbc:ID>([^<]+)/) };
  return { ...fromObjects([row]), detail: 'UBL / Peppol e-invoice' };
}
function x12(tx) {
  const segTerm = tx.length > 105 ? tx[105] : '~', el = tx[3] || '*';
  const segs = tx.split(segTerm).map((s) => s.trim()).filter(Boolean);
  const out = []; let type = '', ref = '', partner = '';
  for (const s of segs) {
    const e = s.split(el);
    if (e[0] === 'ISA') partner = (e[6] || '').trim();
    if (e[0] === 'ST') type = e[1];
    if (e[0] === 'BEG') ref = e[3];
    if (e[0] === 'BIG') ref = e[2];
    if (e[0] === 'PO1' || e[0] === 'IT1') out.push({ Document: ref, Partner: partner, Line: e[1], Quantity: e[2], Unit: e[3], Price: e[4], Item: e[7] || e[9] || '' });
    if (e[0] === 'TDS' && type === '810') out.push({ Document: ref, Partner: partner, Line: 'Total', Quantity: '', Unit: '', Price: (Number(e[1]) / 100).toFixed(2), Item: '' });
  }
  return { ...fromObjects(out), detail: `X12 ${type}${{ 850: ' purchase order', 810: ' invoice', 820: ' payment', 856: ' ship notice' }[type] || ''} ${ref} · ${segs.length} segments` };
}
function edifact(tx) {
  const una = tx.startsWith('UNA') ? tx.slice(3, 9) : ":+.? '";
  const [comp, elem, , , , seg] = una;
  const segs = tx.split(seg).map((s) => s.trim()).filter(Boolean);
  const out = []; let doc = '', type = '', cur = null;
  for (const s of segs) {
    const e = s.split(elem);
    if (e[0] === 'UNH') type = (e[2] || '').split(comp)[0];
    if (e[0] === 'BGM') doc = e[2] || '';
    if (e[0] === 'LIN') { cur = { Document: doc, Type: type, Line: e[1], Item: (e[3] || '').split(comp)[0], Quantity: '', Price: '' }; out.push(cur); }
    if (e[0] === 'QTY' && cur) cur.Quantity = (e[1] || '').split(comp)[1] || '';
    if (e[0] === 'PRI' && cur) cur.Price = (e[1] || '').split(comp)[1] || '';
  }
  return { ...fromObjects(out), detail: `EDIFACT ${type} ${doc} · ${segs.length} segments` };
}
function ics(tx) {
  const unfold = tx.replace(/\n[ \t]/g, '');
  const out = [...unfold.matchAll(/BEGIN:VEVENT([\s\S]*?)END:VEVENT/g)].map((m) => {
    const g = (k) => ((m[1].match(new RegExp(`^${k}[^:\\n]*:(.*)$`, 'm')) || [])[1] || '').trim();
    return { Title: g('SUMMARY'), Start: g('DTSTART'), End: g('DTEND'), Location: g('LOCATION'), Description: g('DESCRIPTION').replace(/\\n/g, ' ') };
  });
  return { ...fromObjects(out), detail: `${out.length} events` };
}
function vcf(tx) {
  const out = [...tx.replace(/\n[ \t]/g, '').matchAll(/BEGIN:VCARD([\s\S]*?)END:VCARD/g)].map((m) => {
    const g = (k) => ((m[1].match(new RegExp(`^${k}[^:\\n]*:(.*)$`, 'm')) || [])[1] || '').trim();
    return { Name: g('FN'), Title: g('TITLE'), Organisation: g('ORG').replace(/;/g, ' ').trim(), Email: g('EMAIL'), Phone: g('TEL') };
  });
  return { ...fromObjects(out), detail: `${out.length} contacts` };
}
function emailOne(tx) {
  const [h, ...b] = tx.split(/\n\n/);
  const head = h.replace(/\n[ \t]+/g, ' ');
  const g = (k) => ((head.match(new RegExp(`^${k}:\\s*(.*)$`, 'mi')) || [])[1] || '').trim();
  const body = b.join('\n\n');
  const attachments = [...body.matchAll(/filename="?([^"\n;]+)"?/gi)].map((m) => m[1]);
  return { From: g('From'), To: g('To'), Subject: g('Subject'), Date: g('Date'), Attachments: attachments.join(', '), Body: body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 2000) };
}
function eml(tx) { return { ...fromObjects([emailOne(tx)]), detail: 'Email message', text: tx.slice(0, 200000) }; }
function mbox(tx) { const msgs = tx.split(/\n(?=From \S+.*\d{4}\s*\n)/).map((m) => m.replace(/^From .*\n/, '')).filter((m) => m.trim()); return { ...fromObjects(msgs.map(emailOne)), detail: `${msgs.length} emails` }; }

// ---------- binary formats ----------
async function excel(buffer, o = {}) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const sheets = wb.worksheets.map((w) => w.name);
  const ws = wb.worksheets.find((w) => w.name === o.sheet) || wb.worksheets.find((w) => w.actualRowCount > 0) || wb.worksheets[0];
  if (!ws) return { fields: [], rows: [], detail: 'The workbook has no sheets.' };
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals = [];
    for (let i = 1; i <= ws.columnCount; i++) {
      let v = row.getCell(i).value;
      if (v && typeof v === 'object') v = v.result ?? v.text ?? (v.richText ? v.richText.map((x) => x.text).join('') : v instanceof Date ? v.toISOString().slice(0, 10) : v.hyperlink ? v.text : '');
      vals.push(v instanceof Date ? v.toISOString().slice(0, 10) : v ?? '');
    }
    rows.push(vals);
  });
  const t = o.header === false ? table(rows[0]?.map((_, i) => `Column ${i + 1}`) || [], rows) : table(rows[0] || [], rows.slice(1));
  return { ...t, detail: `Sheet “${ws.name}” (${sheets.length} ${sheets.length === 1 ? 'sheet' : 'sheets'})`, sheets, options: ['sheet', 'header'] };
}
async function office(buffer, ext, target) {
  if (!(await hasCmd('soffice'))) throw new Error('This format is converted with LibreOffice, which isn’t installed on this server. Build the image with OFFICE=1 (see DEPLOY.md), or save the file as .xlsx or .docx.');
  return withTemp(buffer, ext, async (file, dir) => {
    await run('soffice', ['--headless', '--convert-to', target, '--outdir', dir, file], { timeout: 120000 });
    const out = fs.readdirSync(dir).find((f) => f.startsWith('in.') && !f.endsWith('.' + ext));
    if (!out) throw new Error('LibreOffice couldn’t convert this file.');
    return fs.promises.readFile(path.join(dir, out));
  });
}
async function ocrImage(buffer, ext) {
  if (config.ocrUrl) {
    const res = await fetch(config.ocrUrl, { method: 'POST', body: buffer, headers: { 'Content-Type': 'application/octet-stream' } });
    if (!res.ok) throw new Error(`The OCR service answered ${res.status}.`);
    return (await res.text()).trim();
  }
  if (!(await hasCmd('tesseract'))) return null;
  return withTemp(buffer, ext, async (file) => (await run('tesseract', [file, 'stdout'], { timeout: 180000, maxBuffer: 50e6 })).stdout.trim());
}
async function pdf(buffer) {
  let r;
  try { const { default: pdfParse } = await import('pdf-parse/lib/pdf-parse.js'); r = await pdfParse(buffer); }
  catch (e) {
    // some PDFs trip the bundled reader; Poppler's pdftotext (in the Docker image) reads almost anything
    if (!(await hasCmd('pdftotext'))) throw new Error('This PDF couldn’t be read: ' + e.message);
    r = await withTemp(buffer, 'pdf', async (file) => { const out = (await run('pdftotext', ['-layout', file, '-'], { timeout: 120000, maxBuffer: 50e6 })).stdout; return { text: out, numpages: Math.max(1, (out.match(/\f/g) || []).length) }; });
  }
  let text = (r.text || '').trim(), how = 'Text read from the PDF';
  if (text.length < 20 * Math.max(1, r.numpages)) {
    if (await hasCmd('pdftoppm')) {
      text = await withTemp(buffer, 'pdf', async (file, dir) => {
        await run('pdftoppm', ['-r', '200', '-png', file, path.join(dir, 'p')], { timeout: 300000 });
        const pages = fs.readdirSync(dir).filter((f) => f.startsWith('p') && f.endsWith('.png')).sort();
        const parts = [];
        for (const p of pages) parts.push((await ocrImage(await fs.promises.readFile(path.join(dir, p)), 'png')) || '');
        return parts.join('\n\n').trim();
      });
      how = 'Scanned PDF: text recognised (OCR)';
    } else how = 'Scanned PDF: install poppler-utils and Tesseract to read its text (see DEPLOY.md)';
  }
  return { ...invoiceFromText(text), detail: `${how} · ${r.numpages} ${r.numpages === 1 ? 'page' : 'pages'}`, text, document: true };
}
/** Pull invoice fields out of document text, when it looks like an invoice. */
export function invoiceFromText(text) {
  const g = (re) => (text.match(re) || [])[1] || '';
  const number = g(/invoice\s*(?:no\.?|number|#)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,})/i);
  if (!number) return { fields: ['Text'], rows: text ? [[text.slice(0, 500)]] : [] };
  const amount = g(/(?:total|amount due|balance due)[^\d$€£]{0,20}([$€£]?\s?[\d.,]+\d)/i);
  return { ...table(['Invoice number', 'Supplier', 'Amount', 'Currency', 'Due date', 'PO number'], [[number, text.split('\n').find((l) => l.trim().length > 2)?.trim() || '', amount, g(/\b(USD|EUR|GBP|CAD|MXN|BRL)\b/), g(/due(?:\s*date)?\s*[:]?\s*([\d/.-]{8,10}|[A-Z][a-z]{2,8}\.? \d{1,2},? \d{4})/i), g(/\b(PO[-\s]?\d{3,})/i)]]) };
}
function untar(buf) {
  const files = []; let off = 0;
  while (off + 512 <= buf.length) {
    const name = buf.subarray(off, off + 100).toString('utf8').replace(/\0.*$/, '');
    if (!name) break;
    const size = parseInt(buf.subarray(off + 124, off + 136).toString('utf8').replace(/\0.*$/, '').trim() || '0', 8);
    const type = String.fromCharCode(buf[off + 156]);
    if (type === '0' || type === '\0') files.push({ name, buffer: buf.subarray(off + 512, off + 512 + size) });
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
function archiveListing(entries, label) {
  const files = entries.filter((e) => !e.name.endsWith('/') && !/(^|\/)(__MACOSX|\.DS_Store)/.test(e.name)).slice(0, 2000);
  return { ...table(['File', 'Format', 'Size'], files.map((e) => [e.name, detect(e.name, e.buffer), e.buffer.length])), detail: `${label} with ${files.length} files`, archive: files };
}

/** Read a file into { fields, rows, detail, meta, text, sheets, archive }. */
export async function parseFile(format, name, buffer, o = {}) {
  const tx = () => decode(buffer);
  switch (format) {
    case 'csv': case 'tsv': case 'psv': return delimited(tx(), { ...o, delimiter: o.delimiter || (format === 'tsv' ? 'tab' : '') });
    case 'fixed': case 'txt': return fixedWidth(tx());
    case 'json': return json(tx());
    case 'ndjson': return ndjson(tx());
    case 'yaml': return yaml(tx());
    case 'html': return html(tx());
    case 'md': return markdown(tx());
    case 'xml': return xmlRecords(tx());
    case 'camt': return camt(tx());
    case 'mt940': return mt940(tx());
    case 'bai2': return bai2(tx());
    case 'ofx': return ofx(tx());
    case 'nacha': return nacha(tx());
    case 'pain': return pain(tx());
    case 'ubl': return ubl(tx());
    case 'edi': return x12(tx());
    case 'edifact': return edifact(tx());
    case 'ics': return ics(tx());
    case 'vcf': return vcf(tx());
    case 'eml': return eml(tx());
    case 'mbox': return mbox(tx());
    case 'sql': return { fields: ['Script'], rows: [[tx().slice(0, 2000)]], detail: 'SQL script', text: tx() };
    case 'xlsx': return excel(buffer, o);
    case 'xls': case 'ods': case 'numbers': return { ...(await excel(await office(buffer, format, 'xlsx'), o)), detail: `Converted from ${format.toUpperCase()} with LibreOffice` };
    case 'pdf': return pdf(buffer);
    case 'docx': { const r = await mammoth.extractRawText({ buffer }); return { ...invoiceFromText(r.value), detail: 'Word document', text: r.value, document: true }; }
    case 'doc': case 'odt': case 'rtf': case 'pptx': { const t = decode(await office(buffer, format === 'pptx' ? (name.endsWith('.ppt') ? 'ppt' : 'pptx') : format, 'txt:Text')); return { ...invoiceFromText(t), detail: 'Text extracted with LibreOffice', text: t, document: true }; }
    case 'img': case 'tiff': case 'heic': {
      const t = await ocrImage(buffer, format === 'img' ? (name.split('.').pop() || 'png') : format);
      if (t === null) return { fields: [], rows: [], detail: 'Install Tesseract (or set OCR_URL) to read text from images. The image can still be stored in the Document Vault.', document: true };
      return { ...invoiceFromText(t), detail: 'Text recognised (OCR)', text: t, document: true };
    }
    case 'zip': { const z = new AdmZip(buffer); return archiveListing(z.getEntries().map((e) => ({ name: e.entryName, buffer: e.isDirectory ? Buffer.alloc(0) : e.getData() })), 'ZIP archive'); }
    case 'tar': {
      let b = buffer;
      if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b);
      if (b.length > 262 && b.subarray(257, 262).toString('latin1') === 'ustar') return archiveListing(untar(b), 'TAR archive');
      const inner = name.replace(/\.(gz|tgz)$/i, '');
      return { ...(await parseFile(detect(inner, b), inner, b, o)), detail: `Unzipped ${inner}` };
    }
    case 'msg': return { fields: [], rows: [], detail: 'Outlook message: stored in the Document Vault as it is.', document: true };
    default: return { fields: [], rows: [], detail: 'Strata doesn’t recognise this format. It can be stored in the Document Vault.', document: true };
  }
}
