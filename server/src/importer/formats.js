// Every file format Strata accepts. read: 'parse' = read directly; 'office' = converted with LibreOffice; 'ocr' = text recognised with Tesseract;
// 'store' = kept in the Document Vault without reading the contents.
const F = [];
const f = (id, name, exts, family, read, use) => F.push({ id, name, exts, family, read, use });
// spreadsheets and delimited
f('csv', 'Comma-separated values', ['csv'], 'Spreadsheets and delimited', 'parse', 'Lists of anything');
f('tsv', 'Tab-separated values', ['tsv', 'tab'], 'Spreadsheets and delimited', 'parse', 'ERP and HR exports');
f('psv', 'Pipe or semicolon-separated', ['psv', 'ssv'], 'Spreadsheets and delimited', 'parse', 'European and mainframe exports');
f('xlsx', 'Excel workbook', ['xlsx', 'xlsm', 'xltx'], 'Spreadsheets and delimited', 'parse', 'Pick the sheet; formulas come in as values');
f('xls', 'Excel 97–2003 workbook', ['xls'], 'Spreadsheets and delimited', 'office', 'Older spreadsheets');
f('ods', 'OpenDocument spreadsheet', ['ods'], 'Spreadsheets and delimited', 'office', 'LibreOffice and Google Sheets downloads');
f('numbers', 'Apple Numbers', ['numbers'], 'Spreadsheets and delimited', 'office', 'Converted to a sheet first');
f('fixed', 'Fixed-width text', ['prn', 'dat'], 'Spreadsheets and delimited', 'parse', 'Legacy reports lined up by position');
// structured
f('json', 'JSON', ['json'], 'Structured data', 'parse', 'API exports; nested objects are flattened');
f('ndjson', 'JSON Lines', ['jsonl', 'ndjson'], 'Structured data', 'parse', 'One record per line');
f('xml', 'XML', ['xml'], 'Structured data', 'parse', 'Repeating records are found automatically');
f('yaml', 'YAML', ['yaml', 'yml'], 'Structured data', 'parse', 'Simple lists of records');
f('html', 'HTML table', ['html', 'htm'], 'Structured data', 'parse', 'Tables saved from web pages');
f('md', 'Markdown table', ['md', 'markdown'], 'Structured data', 'parse', 'Tables from notes and wikis');
f('sql', 'SQL script', ['sql'], 'Structured data', 'parse', 'Run in the Strata workspace (with the Strata module)');
// banking and finance
f('bai2', 'BAI2 bank statement', ['bai', 'bai2'], 'Banking and finance', 'parse', 'US bank statements');
f('mt940', 'SWIFT MT940 / MT942', ['mt940', 'sta', '940', 'mt942'], 'Banking and finance', 'parse', 'International bank statements');
f('camt', 'ISO 20022 CAMT.053 / .052', [], 'Banking and finance', 'parse', 'XML bank statements');
f('ofx', 'OFX / QFX', ['ofx', 'qfx', 'qbo'], 'Banking and finance', 'parse', 'Card and online-banking downloads');
f('nacha', 'NACHA ACH file', ['ach', 'nacha'], 'Banking and finance', 'parse', 'Payment batches to check before release');
f('pain', 'ISO 20022 pain.001', [], 'Banking and finance', 'parse', 'Payment instructions');
f('ubl', 'UBL / Peppol e-invoice', [], 'Banking and finance', 'parse', 'Supplier e-invoices');
f('edi', 'EDI X12 (810, 820, 850, 856)', ['edi', 'x12', '850', '810'], 'Banking and finance', 'parse', 'Orders, invoices and ship notices');
f('edifact', 'UN/EDIFACT (ORDERS, INVOIC)', ['edifact', 'edf'], 'Banking and finance', 'parse', 'European EDI');
// documents
f('pdf', 'PDF', ['pdf'], 'Documents', 'parse', 'Text is read out; scanned pages go through OCR');
f('docx', 'Word document', ['docx', 'docm', 'dotx'], 'Documents', 'parse', 'Stored with its text indexed');
f('doc', 'Word 97–2003', ['doc'], 'Documents', 'office', 'Older documents');
f('odt', 'OpenDocument text', ['odt'], 'Documents', 'office', 'LibreOffice documents');
f('rtf', 'Rich text', ['rtf'], 'Documents', 'office', 'Formatted text');
f('pptx', 'PowerPoint', ['pptx', 'ppt'], 'Documents', 'office', 'Stored with slide text indexed');
f('txt', 'Plain text', ['txt', 'text', 'log'], 'Documents', 'parse', 'Notes and logs; columns found if they line up');
// calendar, contacts, email
f('ics', 'iCalendar', ['ics', 'ical', 'ifb'], 'Calendar, contacts and email', 'parse', 'Events onto the Calendar');
f('vcf', 'vCard', ['vcf', 'vcard'], 'Calendar, contacts and email', 'parse', 'Contacts');
f('eml', 'Email message', ['eml'], 'Calendar, contacts and email', 'parse', 'Saved emails');
f('mbox', 'Mailbox archive', ['mbox'], 'Calendar, contacts and email', 'parse', 'One record per email');
f('msg', 'Outlook message', ['msg'], 'Calendar, contacts and email', 'store', 'Stored in the Vault');
// images
f('img', 'Images', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'], 'Images and scans', 'ocr', 'Receipts and forms; text recognised');
f('tiff', 'TIFF and multi-page scans', ['tif', 'tiff'], 'Images and scans', 'ocr', 'Scanner output');
f('heic', 'HEIC (iPhone photos)', ['heic', 'heif'], 'Images and scans', 'ocr', 'Read through OCR');
// archives
f('zip', 'ZIP archive', ['zip'], 'Archives', 'parse', 'Unpacked; each file is listed and can be stored');
f('tar', 'TAR and GZ', ['tar', 'gz', 'tgz'], 'Archives', 'parse', 'Unpacked like ZIP');

export const FORMATS = F;
export const formatById = (id) => F.find((x) => x.id === id) || null;
export const extOf = (n) => (String(n).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
