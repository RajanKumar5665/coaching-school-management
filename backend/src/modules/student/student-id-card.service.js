import { withTenantContext } from '../../database/transaction.js';
import { getObject } from '../../integrations/storage/storage.integration.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';
import { loadImage, PdfDocument } from '../../shared/utils/pdf.util.js';
import { describeGroup } from '../academic/academic.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { loadBranding } from '../document/document-render.js';
import { instituteRepository } from '../institute/institute.repository.js';
import { documentSettingsFor } from '../institution/institution.service.js';
import { listIdCardRows } from './student-id-card.repository.js';

/**
 * Student ID cards as PDF (SRS FR: "ID card generation"). One student: a single CR80-sized page.
 * A section or batch: A4 sheets ready to print and cut (ten landscape or nine portrait cards per page).
 * The ID card document settings choose the layout (landscape/portrait), the logo, the signature and the
 * footer line.
 */

const LANDSCAPE = { w: 242.65, h: 153 }; // 85.6 x 54 mm
const PORTRAIT = { w: 153, h: 242.65 };
const A4 = { w: 595.28, h: 841.89 };
const BRAND = '#1f4e79';
const MUTED = '#5b6573';

const formatDate = (value) => {
  if (!value) return null;
  const iso = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
};

const initials = (name) =>
  String(name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

/** Draws img inside the box keeping its proportions. */
const contain = (pdf, img, x, y, w, h) => {
  const scale = Math.min(w / img.width, h / img.height);
  pdf.image(
    img,
    x + (w - img.width * scale) / 2,
    y + (h - img.height * scale) / 2,
    img.width * scale,
    img.height * scale,
  );
};

const factLines = (s) => {
  const group = s.section_name
    ? ['Class', `${s.standard_name} - ${s.section_name}`]
    : s.standard_name
      ? ['Class', s.standard_name]
      : s.batch_name
        ? ['Batch', `${s.course_name} - ${s.batch_name}`]
        : s.course_name
          ? ['Course', s.course_name]
          : null;
  return [
    ['ID', s.student_code],
    group,
    s.roll_number ? ['Roll no.', s.roll_number] : null,
    s.date_of_birth ? ['Born', formatDate(s.date_of_birth)] : null,
    s.parent_phone || s.phone ? ['Contact', s.parent_phone || s.phone] : null,
    s.session_name ? ['Session', s.session_name] : null,
  ].filter(Boolean);
};

const drawPhoto = (pdf, photo, box, name) => {
  if (photo) pdf.image(photo, box.x, box.y, box.w, box.h);
  else {
    pdf.rect(box.x, box.y, box.w, box.h, { fill: '#eef2f7' });
    pdf.text(initials(name), box.x + box.w / 2, box.y + box.h / 2 + 7, {
      size: 20,
      bold: true,
      color: '#9aa7b8',
      align: 'center',
    });
  }
  pdf.rect(box.x, box.y, box.w, box.h, { stroke: '#c9d1dc', lineWidth: 0.6 });
};

const footerLine = (institute, look) =>
  look.footerText ||
  (institute.phone
    ? `If found, please return to ${institute.name} - ${institute.phone}`
    : `Property of ${institute.name}`);

/** Small signature above the footer, right-aligned. */
const drawSignature = (pdf, look, right, bottom) => {
  if (!look.signature?.image) return;
  contain(pdf, look.signature.image, right - 50, bottom - 24, 50, 16);
  pdf.text(look.signature.designation || 'Authority', right - 25, bottom - 3, {
    size: 5.2,
    color: MUTED,
    align: 'center',
    maxWidth: 56,
  });
};

const drawLandscape = (pdf, x, y, institute, s, photo, look) => {
  const { w, h } = LANDSCAPE;
  pdf.rect(x, y, w, h, { fill: '#ffffff', stroke: '#c9d1dc', lineWidth: 0.6 });
  pdf.rect(x, y, w, 34, { fill: BRAND });
  const textLeft = look.logo ? x + 36 : x + 8;
  const center = (textLeft + x + w - 8) / 2;
  if (look.logo) {
    pdf.rect(x + 6, y + 5, 24, 24, { fill: '#ffffff' });
    contain(pdf, look.logo, x + 7, y + 6, 22, 22);
  }
  pdf.text(institute.name, center, y + 15, {
    size: 10.5,
    bold: true,
    color: '#ffffff',
    align: 'center',
    maxWidth: x + w - 8 - textLeft,
  });
  pdf.text('STUDENT IDENTITY CARD', center, y + 27, { size: 6.5, color: '#dbe6f2', align: 'center' });

  drawPhoto(pdf, photo, { x: x + 12, y: y + 43, w: 60, h: 74 }, s.full_name);

  const left = x + 84;
  const width = w - 96;
  pdf.text(s.full_name, left, y + 53, { size: 10.5, bold: true, color: '#111827', maxWidth: width });
  factLines(s)
    .slice(0, look.signature?.image ? 5 : 6)
    .forEach(([label, value], i) => {
      const lineY = y + 67 + i * 10.5;
      pdf.text(label, left, lineY, { size: 6.8, color: MUTED });
      pdf.text(value, left + 34, lineY, { size: 7.5, bold: true, color: '#1f2937', maxWidth: width - 34 });
    });
  drawSignature(pdf, look, x + w - 8, y + h - 16);

  pdf.rect(x, y + h - 14, w, 14, { fill: '#eef2f7' });
  pdf.text(footerLine(institute, look), x + w / 2, y + h - 4.8, {
    size: 5.8,
    color: MUTED,
    align: 'center',
    maxWidth: w - 12,
  });
};

const drawPortrait = (pdf, x, y, institute, s, photo, look) => {
  const { w, h } = PORTRAIT;
  pdf.rect(x, y, w, h, { fill: '#ffffff', stroke: '#c9d1dc', lineWidth: 0.6 });
  pdf.rect(x, y, w, 48, { fill: BRAND });
  let nameY = y + 18;
  if (look.logo) {
    pdf.rect(x + 6, y + 8, 30, 30, { fill: '#ffffff' });
    contain(pdf, look.logo, x + 7, y + 9, 28, 28);
  }
  const textLeft = look.logo ? x + 40 : x + 8;
  const center = (textLeft + x + w - 6) / 2;
  pdf.text(institute.name, center, nameY, {
    size: 9,
    bold: true,
    color: '#ffffff',
    align: 'center',
    maxWidth: x + w - 6 - textLeft,
  });
  nameY += 14;
  pdf.text('STUDENT IDENTITY CARD', center, nameY, { size: 5.8, color: '#dbe6f2', align: 'center' });

  drawPhoto(pdf, photo, { x: x + w / 2 - 32, y: y + 56, w: 64, h: 78 }, s.full_name);
  pdf.text(s.full_name, x + w / 2, y + 148, {
    size: 10,
    bold: true,
    color: '#111827',
    align: 'center',
    maxWidth: w - 12,
  });
  factLines(s)
    .slice(0, look.signature?.image ? 4 : 5)
    .forEach(([label, value], i) => {
      const lineY = y + 162 + i * 10;
      pdf.text(label, x + 10, lineY, { size: 6.5, color: MUTED });
      pdf.text(value, x + 46, lineY, { size: 7.2, bold: true, color: '#1f2937', maxWidth: w - 54 });
    });
  drawSignature(pdf, look, x + w - 8, y + h - 16);

  pdf.rect(x, y + h - 14, w, 14, { fill: '#eef2f7' });
  pdf.text(footerLine(institute, look), x + w / 2, y + h - 4.8, {
    size: 5,
    color: MUTED,
    align: 'center',
    maxWidth: w - 8,
  });
};

const loadPhoto = async (key) => {
  if (!key) return null;
  try {
    return loadImage(await getObject(key));
  } catch (err) {
    logger.warn('ID card photo unavailable; using initials', { reason: err?.code || err?.name });
    return null;
  }
};

const audit = (ctx, metadata) =>
  recordAudit({
    instituteId: ctx.instituteId,
    actor: `user:${ctx.userId}`,
    action: 'STUDENT_ID_CARDS_GENERATED',
    resourceType: 'student',
    resourceId: metadata.studentId ?? null,
    ipAddress: ctx.ipAddress || null,
    userAgent: ctx.userAgent || null,
    metadata,
  });

const loadCards = (ctx, filter) =>
  withTenantContext(ctx, async () => {
    const institute = await instituteRepository.findTenantProfile(ctx.instituteId);
    if (!institute) throw new AppError('Institute not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
    const label = filter.studentId ? null : (await describeGroup(ctx.instituteId, filter)).label;
    const rows = await listIdCardRows(ctx.instituteId, filter);
    const settings = await documentSettingsFor(ctx.instituteId, 'ID_CARD');
    const branding = await loadBranding(ctx.instituteId, settings, { documentType: 'ID_CARD' });
    await audit(ctx, { ...filter, count: rows.length });
    const look = {
      portrait: settings.templateKey === 'portrait',
      footerText: settings.footerText,
      logo: branding.logo,
      signature: branding.signature,
    };
    return { institute, label, rows, look };
  });

/** Returns { fileName, pdf } for one student. */
export const buildStudentIdCard = async (ctx, studentId) => {
  const { institute, rows, look } = await loadCards(ctx, { studentId });
  if (!rows.length) throw new AppError('Student not found.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  const student = rows[0];
  const card = look.portrait ? PORTRAIT : LANDSCAPE;
  const pdf = new PdfDocument({ width: card.w, height: card.h, title: `ID card ${student.student_code}` });
  (look.portrait ? drawPortrait : drawLandscape)(
    pdf,
    0,
    0,
    institute,
    student,
    await loadPhoto(student.photo_key),
    look,
  );
  return { fileName: `id-card-${student.student_code}.pdf`, pdf: pdf.toBuffer() };
};

/** Returns { fileName, pdf } with every active student of a section or batch on A4 sheets. */
export const buildGroupIdCards = async (ctx, group) => {
  const { institute, label, rows, look } = await loadCards(ctx, group);
  if (!rows.length) {
    throw new AppError('No active students in this group.', { statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  }
  const card = look.portrait ? PORTRAIT : LANDSCAPE;
  const [cols, rowsPerPage] = look.portrait ? [3, 3] : [2, 5];
  const perPage = cols * rowsPerPage;
  const draw = look.portrait ? drawPortrait : drawLandscape;
  const pdf = new PdfDocument({ width: A4.w, height: A4.h, title: `ID cards ${label}` });
  const gap = 10;
  const marginX = (A4.w - cols * card.w - (cols - 1) * gap) / 2;
  const marginY = (A4.h - rowsPerPage * card.h - (rowsPerPage - 1) * gap) / 2;
  for (let i = 0; i < rows.length; i += 1) {
    if (i > 0 && i % perPage === 0) pdf.addPage();
    const slot = i % perPage;
    const x = marginX + (slot % cols) * (card.w + gap);
    const y = marginY + Math.floor(slot / cols) * (card.h + gap);
    draw(pdf, x, y, institute, rows[i], await loadPhoto(rows[i].photo_key), look);
  }
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'group';
  return { fileName: `id-cards-${slug}.pdf`, pdf: pdf.toBuffer() };
};
