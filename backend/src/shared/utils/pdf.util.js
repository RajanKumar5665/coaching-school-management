import zlib from 'node:zlib';

/**
 * Minimal PDF 1.4 writer for server-generated documents (student ID cards). Supports the standard
 * Helvetica fonts (WinAnsi), filled/stroked rectangles, and JPEG/PNG images. Coordinates are in points
 * with the origin at the TOP-LEFT of the page (converted to PDF's bottom-left internally).
 * No dependency: pdfkit was not approved for this project.
 */

const FONTS = Object.freeze({ regular: 'F1', bold: 'F2' });

// WinAnsi (Windows-1252) bytes 0x80..0x9F for the punctuation it adds over Latin-1 (dashes, quotes, ...).
const CP1252 = new Map([
  [0x20ac, 0x80],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x017d, 0x8e],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
]);

// WinAnsi covers Latin-1 plus the punctuation above; anything else becomes '?' (Indic scripts need an
// embedded font: future work).
const winAnsi = (text) =>
  Buffer.from(
    [...String(text ?? '')].map((ch) => {
      const code = ch.codePointAt(0);
      if (CP1252.has(code)) return CP1252.get(code);
      return (code >= 0x20 && code < 0x7f) || (code >= 0xa0 && code <= 0xff) ? code : 0x3f;
    }),
  );

const escapeText = (buf) => {
  let out = '';
  for (const byte of buf) {
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out += `\\${String.fromCharCode(byte)}`;
    else if (byte > 0x7e) out += `\\${byte.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(byte);
  }
  return out;
};

const num = (n) => (Math.round(n * 100) / 100).toString();

const rgb = (hex) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return '0 0 0';
  return [m[1], m[2], m[3]].map((h) => num(parseInt(h, 16) / 255)).join(' ');
};

// Helvetica advance widths (1/1000 em) for ASCII 32..126, for text measuring and truncation.
// prettier-ignore
const HELVETICA = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
// prettier-ignore
const HELVETICA_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

export const textWidth = (text, size, bold = false) => {
  const table = bold ? HELVETICA_BOLD : HELVETICA;
  let units = 0;
  for (const byte of winAnsi(text)) units += table[byte - 32] ?? 556;
  return (units * size) / 1000;
};

/** Shortens text with "..." so it fits maxWidth. */
export const fitText = (text, size, maxWidth, bold = false) => {
  const value = String(text ?? '');
  if (textWidth(value, size, bold) <= maxWidth) return value;
  let cut = value;
  while (cut.length > 1 && textWidth(`${cut}...`, size, bold) > maxWidth) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}...`;
};

// Images ------------------------------------------------------------------------

const jpegInfo = (buf) => {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    const length = buf.readUInt16BE(i + 2);
    // SOF0..SOF15 except DHT (C4), JPG (C8), DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), components: buf[i + 9] };
    }
    i += 2 + length;
  }
  return null;
};

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
};

/** Reverses PNG scanline filters (8-bit samples, non-interlaced). */
const unfilter = (data, width, height, bpp) => {
  const stride = width * bpp;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const type = data[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const raw = data[src + x];
      const left = x >= bpp ? out[dst + x - bpp] : 0;
      const up = y > 0 ? out[dst - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? out[dst - stride + x - bpp] : 0;
      let value;
      if (type === 0) value = raw;
      else if (type === 1) value = raw + left;
      else if (type === 2) value = raw + up;
      else if (type === 3) value = raw + ((left + up) >> 1);
      else if (type === 4) value = raw + paeth(left, up, upLeft);
      else throw new Error('bad png filter');
      out[dst + x] = value & 0xff;
    }
  }
  return out;
};

const MAX_IMAGE_PIXELS = 4096 * 4096;

/** PNG -> PDF image XObject parts. Supports 8-bit gray, RGB, palette, gray+alpha and RGBA; no interlace. */
const pngImage = (buf) => {
  let pos = 8;
  let ihdr;
  let palette;
  let transparency = false;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      ihdr = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body[8],
        colorType: body[9],
        interlace: body[12],
      };
    } else if (type === 'PLTE') palette = Buffer.from(body);
    else if (type === 'tRNS') transparency = true;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + length;
  }
  if (!ihdr || ihdr.depth !== 8 || ihdr.interlace !== 0 || ihdr.width * ihdr.height > MAX_IMAGE_PIXELS) return null;
  const { width, height, colorType } = ihdr;
  const compressed = Buffer.concat(idat);

  if ((colorType === 0 || colorType === 2 || colorType === 3) && !transparency) {
    const colors = colorType === 2 ? 3 : 1;
    const colorSpace =
      colorType === 3
        ? `[/Indexed /DeviceRGB ${palette.length / 3 - 1} <${palette.toString('hex')}>]`
        : colorType === 2
          ? '/DeviceRGB'
          : '/DeviceGray';
    return {
      width,
      height,
      dict: `/ColorSpace ${colorSpace} /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${colors} /BitsPerComponent 8 /Columns ${width} >>`,
      data: compressed,
    };
  }
  if (colorType === 4 || colorType === 6) {
    const channels = colorType === 6 ? 4 : 2;
    const pixels = unfilter(
      zlib.inflateSync(compressed, { maxOutputLength: (width * channels + 1) * height }),
      width,
      height,
      channels,
    );
    const colorChannels = channels - 1;
    const color = Buffer.alloc(width * height * colorChannels);
    const alpha = Buffer.alloc(width * height);
    for (let p = 0; p < width * height; p += 1) {
      pixels.copy(color, p * colorChannels, p * channels, p * channels + colorChannels);
      alpha[p] = pixels[p * channels + colorChannels];
    }
    return {
      width,
      height,
      dict: `/ColorSpace ${colorChannels === 3 ? '/DeviceRGB' : '/DeviceGray'} /BitsPerComponent 8 /Filter /FlateDecode`,
      data: zlib.deflateSync(color),
      smask: { data: zlib.deflateSync(alpha) },
    };
  }
  return null;
};

/** Returns an embeddable image, or null when the format is not supported (e.g. WebP, interlaced PNG). */
export const loadImage = (buf) => {
  try {
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      const info = jpegInfo(buf);
      if (!info || ![1, 3].includes(info.components) || info.width * info.height > MAX_IMAGE_PIXELS) return null;
      return {
        width: info.width,
        height: info.height,
        dict: `/ColorSpace ${info.components === 3 ? '/DeviceRGB' : '/DeviceGray'} /BitsPerComponent 8 /Filter /DCTDecode`,
        data: buf,
      };
    }
    if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return pngImage(buf);
  } catch {
    return null;
  }
  return null;
};

// Document ----------------------------------------------------------------------

export class PdfDocument {
  constructor({ width, height, title = 'Document' }) {
    this.width = width;
    this.height = height;
    this.title = title;
    this.pages = [];
    this.images = [];
    this.addPage();
  }

  addPage() {
    this.ops = [];
    this.pages.push(this.ops);
    return this;
  }

  rect(x, y, w, h, { fill = null, stroke = null, lineWidth = 0.75 } = {}) {
    const parts = [];
    if (fill) parts.push(`${rgb(fill)} rg`);
    if (stroke) parts.push(`${rgb(stroke)} RG ${num(lineWidth)} w`);
    parts.push(`${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re`);
    parts.push(fill && stroke ? 'B' : fill ? 'f' : 'S');
    this.ops.push(`q ${parts.join(' ')} Q`);
    return this;
  }

  /** y is the text baseline measured from the top. */
  text(value, x, y, { size = 10, bold = false, color = '#000000', align = 'left', maxWidth = null } = {}) {
    const content = maxWidth ? fitText(value, size, maxWidth, bold) : String(value ?? '');
    const width = textWidth(content, size, bold);
    const left = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x;
    this.ops.push(
      `BT /${bold ? FONTS.bold : FONTS.regular} ${num(size)} Tf ${rgb(color)} rg ${num(left)} ${num(this.height - y)} Td (${escapeText(winAnsi(content))}) Tj ET`,
    );
    return this;
  }

  /** Draws an image from loadImage(), scaled to cover the box (cropped to it). */
  image(img, x, y, w, h) {
    let index = this.images.indexOf(img);
    if (index < 0) index = this.images.push(img) - 1;
    const scale = Math.max(w / img.width, h / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    const dx = x + (w - dw) / 2;
    const dy = y + (h - dh) / 2;
    this.ops.push(
      `q ${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re W n ${num(dw)} 0 0 ${num(dh)} ${num(dx)} ${num(this.height - dy - dh)} cm /Im${index} Do Q`,
    );
    return this;
  }

  toBuffer() {
    const objects = []; // index i -> object number i + 1
    const add = (body) => objects.push(body) && objects.length;
    const stream = (dict, data) => [
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ];

    const catalogRef = add(null);
    const pagesRef = add(null);
    const fontRegular = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const fontBold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const imageRefs = this.images.map((img) => {
      const smaskRef = img.smask
        ? add(
            stream(
              `/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
              img.smask.data,
            ),
          )
        : null;
      return add(
        stream(
          `/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ${img.dict}${smaskRef ? ` /SMask ${smaskRef} 0 R` : ''}`,
          img.data,
        ),
      );
    });
    const xobjects = imageRefs.map((ref, i) => `/Im${i} ${ref} 0 R`).join(' ');
    const resources = `<< /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >>${xobjects ? ` /XObject << ${xobjects} >>` : ''} >>`;
    const pageRefs = this.pages.map((ops) => {
      const contentRef = add(stream('/Filter /FlateDecode', zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'))));
      return add(
        `<< /Type /Page /Parent ${pagesRef} 0 R /MediaBox [0 0 ${num(this.width)} ${num(this.height)}] /Resources ${resources} /Contents ${contentRef} 0 R >>`,
      );
    });
    objects[pagesRef - 1] =
      `<< /Type /Pages /Kids [${pageRefs.map((r) => `${r} 0 R`).join(' ')}] /Count ${pageRefs.length} >>`;
    objects[catalogRef - 1] = `<< /Type /Catalog /Pages ${pagesRef} 0 R >>`;
    const infoRef = add(`<< /Title (${escapeText(winAnsi(this.title))}) /Producer (Education SaaS) >>`);

    const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
    let length = chunks[0].length;
    const offsets = [];
    objects.forEach((body, i) => {
      offsets.push(length);
      const parts = [
        Buffer.from(`${i + 1} 0 obj\n`, 'latin1'),
        ...(Array.isArray(body) ? body : [Buffer.from(body, 'latin1')]),
        Buffer.from('\nendobj\n', 'latin1'),
      ];
      for (const part of parts) {
        chunks.push(part);
        length += part.length;
      }
    });
    const xref = [
      'xref',
      `0 ${objects.length + 1}`,
      '0000000000 65535 f ',
      ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n `),
      'trailer',
      `<< /Size ${objects.length + 1} /Root ${catalogRef} 0 R /Info ${infoRef} 0 R >>`,
      'startxref',
      String(length),
      '%%EOF\n',
    ].join('\n');
    chunks.push(Buffer.from(xref, 'latin1'));
    return Buffer.concat(chunks);
  }
}
