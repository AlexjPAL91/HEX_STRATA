import { FORMATS, extOf } from './formats.js';

const TEXTUAL = new Set(['csv', 'tsv', 'psv', 'fixed', 'json', 'ndjson', 'xml', 'yaml', 'html', 'md', 'sql', 'bai2', 'mt940', 'camt', 'ofx', 'nacha', 'pain', 'ubl', 'edi', 'edifact', 'txt', 'ics', 'vcf', 'eml', 'mbox']);
export const isTextual = (id) => TEXTUAL.has(id);

/** Work out the format from what's inside first, then from the name. */
export function detect(name, buffer) {
  const ext = extOf(name);
  const head = buffer.subarray(0, 4).toString('hex');
  if (head.startsWith('25504446')) return 'pdf';
  if (head === '504b0304') {
    const s = buffer.subarray(0, 4000).toString('latin1');
    if (/xl\/|\[Content_Types\].*spreadsheet/.test(s) || ['xlsx', 'xlsm', 'xltx'].includes(ext)) return 'xlsx';
    if (/word\//.test(s) || ['docx', 'docm', 'dotx'].includes(ext)) return 'docx';
    if (/ppt\//.test(s) || ext === 'pptx') return 'pptx';
    if (/opendocument\.spreadsheet/.test(s) || ext === 'ods') return 'ods';
    if (/opendocument\.text/.test(s) || ext === 'odt') return 'odt';
    if (ext === 'numbers') return 'numbers';
    return 'zip';
  }
  if (head === 'd0cf11e0') return ext === 'xls' ? 'xls' : ext === 'doc' ? 'doc' : ext === 'ppt' ? 'pptx' : 'msg';
  if (head.startsWith('1f8b')) return 'tar';
  if (/^(89504e47|ffd8ff|47494638|52494646|424d)/.test(head)) return 'img';
  if (/^(49492a00|4d4d002a)/.test(head)) return 'tiff';
  if (buffer.subarray(4, 12).toString('latin1').includes('ftyphei')) return 'heic';
  if (buffer.length > 262 && buffer.subarray(257, 262).toString('latin1') === 'ustar') return 'tar';
  const tx = buffer.subarray(0, 4000).toString('utf8').replace(/^\uFEFF/, '');
  if (/^\s*01,/.test(tx) && /\n16,/.test(tx + buffer.toString('utf8', 4000, 20000))) return 'bai2';
  if (/:20:/.test(tx) && /:61:|:25:/.test(tx)) return 'mt940';
  if (/BkToCstmrStmt|BkToCstmrAcctRpt/.test(tx)) return 'camt';
  if (/CstmrCdtTrfInitn/.test(tx)) return 'pain';
  if (/<(\w+:)?Invoice[\s>]/.test(tx) && /Invoice-2|ubl/i.test(tx)) return 'ubl';
  if (/OFXHEADER|<OFX>/i.test(tx)) return 'ofx';
  if (/^ISA\*/.test(tx)) return 'edi';
  if (/^(UNA|UNB\+)/.test(tx)) return 'edifact';
  if (/^1[0-9 ]{2}/.test(tx) && tx.split(/\r?\n/)[0].length === 94) return 'nacha';
  if (/BEGIN:VCALENDAR/.test(tx)) return 'ics';
  if (/BEGIN:VCARD/.test(tx)) return 'vcf';
  if (/^From \S+.*\d{4}\s*$/m.test(tx.split('\n')[0]) && ext === 'mbox') return 'mbox';
  if (/^(From|Received|Return-Path|Subject|MIME-Version):/m.test(tx) && /\r?\n\r?\n/.test(tx) && !['csv', 'tsv'].includes(ext)) return 'eml';
  if (/^\s*(CREATE|INSERT|DROP|ALTER|SELECT|WITH)\b/i.test(tx)) return 'sql';
  if (/^\s*<!doctype html|^\s*<html|<table/i.test(tx)) return 'html';
  if (/^\s*<\?xml|^\s*<[A-Za-z]/.test(tx)) return 'xml';
  if (/^\s*[[{]/.test(tx)) { const lines = tx.trim().split(/\r?\n/); return lines.length > 1 && lines.slice(0, 5).every((l) => /^\s*\{.*\}\s*$/.test(l)) ? 'ndjson' : 'json'; }
  if (/^\s*\|.*\|\s*\r?\n\s*\|[\s:|-]+\|/.test(tx)) return 'md';
  const byExt = FORMATS.find((x) => x.exts.includes(ext));
  if (byExt) {
    if (['txt', 'fixed', 'dat', 'prn'].includes(byExt.id) || ext === 'txt') {
      const first = tx.split(/\r?\n/)[0] || '';
      if (/ {2,}/.test(first) && tx.split(/\r?\n/).length > 1) return 'fixed';
      if (/[,;\t|]/.test(first) && (first.split(/[,;\t|]/).length > 2)) return 'csv';
      return 'txt';
    }
    return byExt.id;
  }
  return /[\x00-\x08\x0E-\x1F]/.test(tx.slice(0, 1000)) ? 'unknown' : 'txt';
}
