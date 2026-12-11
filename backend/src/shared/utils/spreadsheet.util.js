import zlib from 'node:zlib';

/**
 * Minimal, dependency-free readers for the student import: .xlsx (first worksheet; shared, inline and
 * formula-result strings; numbers) and UTF-8 .csv (RFC 4180 quoting). Both return an array of rows,
 * each an array of trimmed strings, plus the raw numeric marker for xlsx date serials.
 *
 * Hardening: bounded entry count, bounded inflated size per entry and in total (zip-bomb guard), no
 * path handling (entries are only looked up by exact name), and a hard row/column cap.
 */

const MAX_ENTRIES = 2000;
const MAX_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const MAX_COLUMNS = 50;

export class SpreadsheetError extends Error {}

// ZIP ------------------------------------------------------------------------

const findEndOfCentralDirectory = (buf) => {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new SpreadsheetError('The file is not a valid .xlsx workbook.');
};

/** Returns Map(name -> () => Buffer) for the archive's entries (lazily inflated). */
const readZip = (buf) => {
  const eocd = findEndOfCentralDirectory(buf);
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) throw new SpreadsheetError('The workbook has too many parts.');
  const entries = new Map();
  let inflatedTotal = 0;
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new SpreadsheetError('The workbook is damaged.');
    }
    const flags = buf.readUInt16LE(offset + 8);
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const size = buf.readUInt32LE(offset + 24);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;

    entries.set(name, () => {
      if (flags & 0x1) throw new SpreadsheetError('Password-protected workbooks are not supported.');
      if (size > MAX_ENTRY_BYTES) throw new SpreadsheetError('The workbook is too large.');
      if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
        throw new SpreadsheetError('The workbook is damaged.');
      }
      const start = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
      const data = buf.subarray(start, start + compressedSize);
      if (data.length !== compressedSize) throw new SpreadsheetError('The workbook is damaged.');
      let out;
      if (method === 0) out = Buffer.from(data);
      else if (method === 8) {
        try {
          out = zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
        } catch {
          throw new SpreadsheetError('The workbook is damaged or too large.');
        }
      } else throw new SpreadsheetError('The workbook uses an unsupported compression method.');
      inflatedTotal += out.length;
      if (inflatedTotal > MAX_TOTAL_BYTES) throw new SpreadsheetError('The workbook is too large.');
      return out;
    });
  }
  return entries;
};

// XML helpers (the parts we read are machine-generated, regular SpreadsheetML) ------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeXml = (text) =>
  text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e) => {
    if (e[0] !== '#') return ENTITIES[e];
    const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });

const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decodeXml(m[1]) : null;
};

/** Text of all <t> runs, ignoring phonetic hints (<rPh>). */
const textRuns = (xml) =>
  decodeXml(
    xml
      .replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
      .match(/<t(?:\s[^>]*)?>[\s\S]*?<\/t>|<t(?:\s[^>]*)?\/>/g)
      ?.map((t) => t.replace(/^<t(?:\s[^>]*)?>|<\/t>$|^<t(?:\s[^>]*)?\/>$/g, ''))
      .join('') ?? '',
  );

const columnIndex = (ref) => {
  const letters = /^([A-Z]+)/.exec(ref ?? '')?.[1];
  if (!letters) return null;
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

const firstSheetPath = (entries) => {
  const read = (name) => entries.get(name)?.().toString('utf8');
  const workbook = read('xl/workbook.xml');
  const rels = read('xl/_rels/workbook.xml.rels');
  if (workbook && rels) {
    const sheetTag = /<sheet\b[^>]*>/.exec(workbook)?.[0];
    const relId = sheetTag && attr(sheetTag, 'r:id');
    const relTag =
      relId && [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((t) => attr(t, 'Id') === relId);
    const target = relTag && attr(relTag, 'Target');
    if (target) {
      const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
      if (entries.has(path)) return path;
    }
  }
  if (entries.has('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
  throw new SpreadsheetError('The workbook has no worksheet.');
};

/** Rows of the first worksheet: cells are { text, number } (number set for numeric cells). */
export const readXlsx = (buffer, { maxRows }) => {
  const entries = readZip(buffer);
  const sharedXml = entries.get('xl/sharedStrings.xml')?.().toString('utf8') ?? '';
  const shared = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textRuns(m[1]));
  const sheet = entries.get(firstSheetPath(entries))().toString('utf8');

  const rows = [];
  for (const rowMatch of sheet.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const rowNumber = Number(attr(rowMatch[0].slice(0, rowMatch[0].indexOf('>') + 1), 'r')) || rows.length + 1;
    if (rowNumber > maxRows + 1) throw new SpreadsheetError(`The file has more than ${maxRows} data rows.`);
    const cells = [];
    for (const c of (rowMatch[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const open = `<c${c[1]}>`;
      const col = columnIndex(attr(open, 'r')) ?? cells.length;
      if (col >= MAX_COLUMNS) continue;
      const type = attr(open, 't');
      const body = c[2] ?? '';
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let cell = { text: '' };
      if (type === 's') cell = { text: shared[Number(v)] ?? '' };
      else if (type === 'inlineStr') cell = { text: textRuns(body) };
      else if (type === 'str' || type === 'e') cell = { text: v === undefined ? '' : decodeXml(v) };
      else if (type === 'b') cell = { text: v === '1' ? 'TRUE' : 'FALSE' };
      else if (v !== undefined) cell = { text: decodeXml(v), number: Number(v) };
      cells[col] = { ...cell, text: cell.text.trim() };
    }
    rows[rowNumber - 1] = Array.from(cells, (cell) => cell ?? { text: '' });
  }
  return Array.from(rows, (r) => r ?? []);
};

/** Rows of a UTF-8 CSV (optional BOM), RFC 4180 quoting. Cells are { text }. */
export const readCsv = (buffer, { maxRows }) => {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const pushRow = () => {
    row.push(field);
    field = '';
    if (row.length > 1 || row[0] !== '') {
      if (rows.length > maxRows) throw new SpreadsheetError(`The file has more than ${maxRows} data rows.`);
      rows.push(row.slice(0, MAX_COLUMNS).map((t) => ({ text: t.trim() })));
    }
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      pushRow();
    } else field += ch;
  }
  if (quoted) throw new SpreadsheetError('The CSV has an unterminated quoted field.');
  if (field !== '' || row.length) pushRow();
  return rows;
};

/** Excel 1900-system serial -> 'YYYY-MM-DD' (null when not a plausible date). */
export const excelSerialToIsoDate = (serial) => {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  const ms = Math.round((Math.floor(serial) - 25569) * 86_400_000);
  return new Date(ms).toISOString().slice(0, 10);
};
