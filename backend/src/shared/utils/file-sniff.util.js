/**
 * Detects a file's real type from its first bytes. The client's Content-Type and file name are never
 * trusted (AI_RULES: uploads have their own size and sniffed-MIME checks).
 */
const startsWith = (buffer, bytes, offset = 0) =>
  buffer.length >= offset + bytes.length && bytes.every((b, i) => buffer[offset + i] === b);

const ascii = (text) => [...text].map((c) => c.charCodeAt(0));

export const FILE_TYPES = Object.freeze({
  JPEG: { contentType: 'image/jpeg', extension: 'jpg' },
  PNG: { contentType: 'image/png', extension: 'png' },
  WEBP: { contentType: 'image/webp', extension: 'webp' },
  PDF: { contentType: 'application/pdf', extension: 'pdf' },
  XLSX: { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: 'xlsx' },
  CSV: { contentType: 'text/csv', extension: 'csv' },
});

const isPlainUtf8Text = (buffer) => {
  if (buffer.length === 0 || buffer.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
};

/** Returns the matching FILE_TYPES entry, or null. */
export const sniffFileType = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return FILE_TYPES.JPEG;
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return FILE_TYPES.PNG;
  if (startsWith(buffer, ascii('RIFF')) && startsWith(buffer, ascii('WEBP'), 8)) return FILE_TYPES.WEBP;
  if (startsWith(buffer, ascii('%PDF-'))) return FILE_TYPES.PDF;
  // An .xlsx is a ZIP; the reader later confirms the workbook parts exist.
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) return FILE_TYPES.XLSX;
  if (isPlainUtf8Text(buffer)) return FILE_TYPES.CSV;
  return null;
};
