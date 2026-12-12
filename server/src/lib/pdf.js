// A small PDF writer for report tables: landscape A4 pages, Helvetica, title, header row, zebra rows.
// Enough for scheduled report attachments without a heavy dependency.
const esc = (s) => String(s).replace(/[\\()]/g, (c) => '\\' + c).replace(/[^\x20-\x7E]/g, (c) => ({ '’': "'", '‘': "'", '“': '"', '”': '"', '—': '-', '–': '-', '•': '*', '…': '...', '€': 'EUR ', '£': 'GBP ', '−': '-', '›': '>', '→': '->', 'é': 'e', 'ã': 'a', 'ç': 'c', 'ü': 'u', 'ó': 'o', 'á': 'a', 'í': 'i' }[c] ?? '?'));

export function tablePdf(sections) {
  const W = 842, H = 595, M = 36, pages = [];
  let ops = [], y = H - M;
  const newPage = () => { if (ops.length) pages.push(ops.join('\n')); ops = []; y = H - M; };
  const text = (x, yy, size, s, bold) => ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x} ${yy} Td (${esc(s)}) Tj ET`);
  for (const sec of sections) {
    if (y < H - M) newPage();
    text(M, y - 14, 16, sec.title, true); y -= 24;
    if (sec.subtitle) { text(M, y - 10, 9, sec.subtitle); y -= 18; }
    const cols = sec.columns.length || 1, cw = (W - 2 * M) / cols, maxChars = Math.max(6, Math.floor(cw / 4.6));
    const clip = (s) => (String(s).length > maxChars ? String(s).slice(0, maxChars - 1) + '…' : String(s));
    const header = () => { ops.push(`0.93 0.92 0.89 rg ${M} ${y - 16} ${W - 2 * M} 16 re f 0 0 0 rg`); sec.columns.forEach((c, i) => text(M + 4 + i * cw, y - 11, 8, clip(c).toUpperCase(), true)); y -= 18; };
    header();
    sec.rows.forEach((r, ri) => {
      if (y < M + 16) { newPage(); header(); }
      if (ri % 2) ops.push(`0.97 0.97 0.96 rg ${M} ${y - 14} ${W - 2 * M} 14 re f 0 0 0 rg`);
      r.forEach((v, i) => text(M + 4 + i * cw, y - 10, 8, clip(v ?? '')));
      y -= 14;
    });
    if (!sec.rows.length) { text(M, y - 12, 9, 'No rows.'); y -= 18; }
    y -= 12;
  }
  newPage();
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const pagesId = objs.length + 1 + pages.length * 2;
  const kids = [];
  pages.forEach((content, i) => {
    const footer = `BT /F1 7 Tf ${M} 18 Td (${esc(`Strata · page ${i + 1} of ${pages.length}`)}) Tj ET`;
    const body = content + '\n' + footer;
    const cid = add(`<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${cid} 0 R >>`));
  });
  add(`<< /Type /Pages /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f\r\n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n\r\n').join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
