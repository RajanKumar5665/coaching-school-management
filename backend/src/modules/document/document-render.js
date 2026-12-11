import { getObject } from '../../integrations/storage/storage.integration.js';
import { logger } from '../../shared/logger/logger.js';
import { loadImage, PdfDocument, textWidth } from '../../shared/utils/pdf.util.js';
import { profileWithLogoKey, signatureWithKey } from '../institution/institution.service.js';

/**
 * PDF layouts of the documents module: certificates (transfer, bonafide, character, course completion)
 * and marksheets. Pure drawing over the in-house PdfDocument; data comes in ready (snapshots, results).
 * Templates: 'classic' (framed, centred) and 'modern' (coloured band); the transfer certificate also has
 * 'state-format' (numbered form with extra rows).
 */

export const A4 = Object.freeze({ w: 595.28, h: 841.89 });
const MARGIN = 48;
const INK = '#111827';
const MUTED = '#5b6573';
const RULE = '#c9d1dc';
const BRAND = '#1f4e79';
const ALERT = '#b42318';

// Text helpers ------------------------------------------------------------------------------------

/** Splits text into lines that fit maxWidth (words longer than a line are kept whole and clipped later). */
export const wrapText = (text, size, maxWidth, bold = false) => {
  const lines = [];
  for (const paragraph of String(text ?? '').split(/\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && textWidth(next, size, bold) > maxWidth) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
};

export const formatDate = (value) => {
  if (!value) return '';
  const iso = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
};

/** ISO timestamp -> dd-mm-yyyy in India time. */
export const formatIndiaDate = (value) => {
  if (!value) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(new Date(value));
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('day')}-${get('month')}-${get('year')}`;
};

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const ORDINAL_DAYS = [
  '',
  'First',
  'Second',
  'Third',
  'Fourth',
  'Fifth',
  'Sixth',
  'Seventh',
  'Eighth',
  'Ninth',
  'Tenth',
  'Eleventh',
  'Twelfth',
  'Thirteenth',
  'Fourteenth',
  'Fifteenth',
  'Sixteenth',
  'Seventeenth',
  'Eighteenth',
  'Nineteenth',
  'Twentieth',
  'Twenty First',
  'Twenty Second',
  'Twenty Third',
  'Twenty Fourth',
  'Twenty Fifth',
  'Twenty Sixth',
  'Twenty Seventh',
  'Twenty Eighth',
  'Twenty Ninth',
  'Thirtieth',
  'Thirty First',
];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const below100 = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const yearInWords = (y) => {
  const thousands = Math.floor(y / 1000);
  const hundreds = Math.floor((y % 1000) / 100);
  const rest = y % 100;
  return [
    thousands ? `${ONES[thousands]} Thousand` : '',
    hundreds ? `${ONES[hundreds]} Hundred` : '',
    rest ? below100(rest) : '',
  ]
    .filter(Boolean)
    .join(' ');
};

/** 2012-03-15 -> "Fifteenth March Two Thousand Twelve" (date of birth in words, as on a TC). */
export const dateInWords = (iso) => {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return `${ORDINAL_DAYS[d]} ${MONTHS[m - 1]} ${yearInWords(y)}`;
};

// Branding ----------------------------------------------------------------------------------------

const loadStoredImage = async (key, what) => {
  if (!key) return null;
  try {
    return loadImage(await getObject(key));
  } catch (err) {
    logger.warn(`${what} unavailable for a document; printing without it`, { reason: err?.code || err?.name });
    return null;
  }
};

/**
 * Images for a document: the logo (when the settings show it) and the signature and stamp chosen in the
 * settings. Call inside a tenant transaction. `strict` (new documents) only takes active assets allowed on
 * this document type; an issued document reprints the assets it was issued with.
 */
export const loadBranding = async (instituteId, settings, { documentType, strict = true } = {}) => {
  const profile = await profileWithLogoKey(instituteId);
  const usable = (asset, kind) =>
    asset &&
    asset.kind === kind &&
    (!strict || (asset.status === 'ACTIVE' && asset.allowedDocuments.includes(documentType)));
  const signature = settings.signatureId ? await signatureWithKey(instituteId, settings.signatureId) : null;
  const stamp = settings.stampId ? await signatureWithKey(instituteId, settings.stampId) : null;
  const sig = usable(signature, 'SIGNATURE') ? signature : null;
  const stp = usable(stamp, 'STAMP') ? stamp : null;
  return {
    logo: settings.showLogo ? await loadStoredImage(profile?.logoStorageKey, 'Logo') : null,
    signature: sig ? { ...sig, image: await loadStoredImage(sig.storageKey, 'Signature') } : null,
    stamp: stp ? { ...stp, image: await loadStoredImage(stp.storageKey, 'Stamp') } : null,
  };
};

/** Institute text printed on documents, kept in a document's snapshot so a reprint matches the original. */
export const instituteSnapshot = (institute, profile) => ({
  name: institute.name,
  code: institute.code,
  phone: profile?.contactPhone ?? institute.phone ?? null,
  email: profile?.contactEmail ?? institute.email ?? null,
  address: [profile?.address ?? institute.address, profile?.city, profile?.state, profile?.pincode]
    .filter(Boolean)
    .join(', '),
  affiliation: [
    profile?.boardName || profile?.affiliationBoard,
    profile?.affiliationNumber ? `Affiliation no. ${profile.affiliationNumber}` : null,
    profile?.udiseCode ? `UDISE ${profile.udiseCode}` : null,
  ]
    .filter((v) => v && v !== 'NONE')
    .join('  |  '),
  signatoryName: profile?.authorizedSignatoryName ?? profile?.principalName ?? profile?.directorName ?? null,
  signatoryDesignation:
    profile?.authorizedSignatoryDesignation ??
    (profile?.principalName ? 'Principal' : profile?.directorName ? 'Director' : null),
});

// Drawing blocks ----------------------------------------------------------------------------------

/** Draws img inside the box keeping its proportions (centred). */
const drawContained = (pdf, img, x, y, w, h) => {
  const scale = Math.min(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  pdf.image(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
};

/** Header; returns the y where the body starts. */
const drawHeader = (pdf, template, institute, logo, title) => {
  const width = A4.w - 2 * MARGIN;
  if (template === 'modern') {
    pdf.rect(0, 0, A4.w, 104, { fill: BRAND });
    let left = MARGIN;
    if (logo) {
      pdf.rect(MARGIN - 4, 22, 64, 64, { fill: '#ffffff' });
      drawContained(pdf, logo, MARGIN, 26, 56, 56);
      left = MARGIN + 72;
    }
    pdf.text(institute.name, left, 48, { size: 18, bold: true, color: '#ffffff', maxWidth: A4.w - left - MARGIN });
    if (institute.address) {
      pdf.text(institute.address, left, 66, { size: 8.5, color: '#dbe6f2', maxWidth: A4.w - left - MARGIN });
    }
    const contact = [institute.phone, institute.email].filter(Boolean).join('  |  ');
    if (contact) pdf.text(contact, left, 79, { size: 8.5, color: '#dbe6f2', maxWidth: A4.w - left - MARGIN });
    if (institute.affiliation) {
      pdf.text(institute.affiliation, left, 92, { size: 8, color: '#dbe6f2', maxWidth: A4.w - left - MARGIN });
    }
    pdf.text(title.toUpperCase(), MARGIN, 140, { size: 15, bold: true, color: BRAND });
    pdf.rect(MARGIN, 148, 64, 3, { fill: BRAND });
    return 176;
  }
  // classic: double frame, everything centred
  pdf.rect(22, 22, A4.w - 44, A4.h - 44, { stroke: BRAND, lineWidth: 2 });
  pdf.rect(28, 28, A4.w - 56, A4.h - 56, { stroke: BRAND, lineWidth: 0.6 });
  let y = 50;
  if (logo) {
    drawContained(pdf, logo, A4.w / 2 - 30, y, 60, 60);
    y += 74;
  } else y += 14;
  pdf.text(institute.name, A4.w / 2, y, { size: 18, bold: true, color: INK, align: 'center', maxWidth: width });
  y += 16;
  for (const line of [
    institute.address,
    [institute.phone, institute.email].filter(Boolean).join('  |  '),
    institute.affiliation,
  ]) {
    if (!line) continue;
    pdf.text(line, A4.w / 2, y, { size: 8.5, color: MUTED, align: 'center', maxWidth: width });
    y += 12;
  }
  y += 8;
  pdf.rect(MARGIN, y, width, 0.8, { fill: RULE });
  y += 30;
  pdf.text(title.toUpperCase(), A4.w / 2, y, { size: 15, bold: true, color: BRAND, align: 'center' });
  const tw = textWidth(title.toUpperCase(), 15, true);
  pdf.rect(A4.w / 2 - tw / 2, y + 5, tw, 1, { fill: BRAND });
  return y + 34;
};

/** A red band across the page for drafts and cancelled documents. */
const drawBanner = (pdf, text, y) => {
  pdf.rect(MARGIN, y, A4.w - 2 * MARGIN, 24, { fill: '#fdecea', stroke: ALERT, lineWidth: 0.8 });
  pdf.text(text, A4.w / 2, y + 16, {
    size: 10,
    bold: true,
    color: ALERT,
    align: 'center',
    maxWidth: A4.w - 2 * MARGIN - 16,
  });
  return y + 36;
};

/** Number and date line under the header. */
const drawReference = (pdf, y, left, right) => {
  if (left) pdf.text(left, MARGIN, y, { size: 9.5, bold: true, color: INK });
  if (right) pdf.text(right, A4.w - MARGIN, y, { size: 9.5, bold: true, color: INK, align: 'right' });
  return y + 26;
};

/** Paragraph text; returns the next y. */
const drawParagraph = (pdf, text, y, { size = 11.5, lineHeight = 20, bold = false } = {}) => {
  for (const line of wrapText(text, size, A4.w - 2 * MARGIN, bold)) {
    pdf.text(line, MARGIN, y, { size, color: INK, bold });
    y += lineHeight;
  }
  return y;
};

/** Numbered label/value rows (transfer certificate); returns the next y. */
const drawRows = (pdf, rows, y, { numbered = true, labelWidth = 220 } = {}) => {
  const valueX = MARGIN + labelWidth + 10;
  const valueWidth = A4.w - MARGIN - valueX;
  rows.forEach(([label, value], i) => {
    const prefix = numbered ? `${i + 1}. ` : '';
    const labelLines = wrapText(`${prefix}${label}`, 9.5, labelWidth);
    const valueLines = wrapText(value || '-', 10, valueWidth, true);
    const lines = Math.max(labelLines.length, valueLines.length);
    labelLines.forEach((line, k) => pdf.text(line, MARGIN, y + k * 13, { size: 9.5, color: MUTED }));
    valueLines.forEach((line, k) => pdf.text(line, valueX, y + k * 13, { size: 10, bold: true, color: INK }));
    y += lines * 13 + 4;
    pdf.rect(MARGIN, y - 1, A4.w - 2 * MARGIN, 0.4, { fill: '#e5e9f0' });
    y += 9;
  });
  return y;
};

/** Signature (with optional stamp) and the footer line; drawn at the bottom of the page. */
const drawSignOff = (pdf, { settings, branding, institute, footerLeft, footerRight }) => {
  const boxW = 170;
  const lineY = A4.h - 112;
  const position = settings.signaturePosition ?? 'RIGHT';
  const sigX = position === 'LEFT' ? MARGIN : position === 'CENTER' ? A4.w / 2 - boxW / 2 : A4.w - MARGIN - boxW;
  if (branding.signature?.image) drawContained(pdf, branding.signature.image, sigX + 20, lineY - 52, boxW - 40, 46);
  pdf.rect(sigX, lineY, boxW, 0.8, { fill: INK });
  const name = branding.signature?.signerName ?? institute.signatoryName;
  const designation = branding.signature?.designation ?? institute.signatoryDesignation ?? 'Authorised signatory';
  if (name)
    pdf.text(name, sigX + boxW / 2, lineY + 13, { size: 9.5, bold: true, color: INK, align: 'center', maxWidth: boxW });
  pdf.text(designation, sigX + boxW / 2, lineY + (name ? 25 : 13), {
    size: 8.5,
    color: MUTED,
    align: 'center',
    maxWidth: boxW,
  });
  if (branding.stamp?.image) {
    const stampX = position === 'LEFT' ? A4.w - MARGIN - 90 : MARGIN;
    drawContained(pdf, branding.stamp.image, stampX, lineY - 70, 90, 90);
  }
  pdf.rect(MARGIN, A4.h - 66, A4.w - 2 * MARGIN, 0.6, { fill: RULE });
  if (settings.footerText) {
    pdf.text(settings.footerText, A4.w / 2, A4.h - 54, {
      size: 8,
      color: MUTED,
      align: 'center',
      maxWidth: A4.w - 2 * MARGIN,
    });
  }
  if (footerLeft) pdf.text(footerLeft, MARGIN, A4.h - 41, { size: 7.5, color: MUTED, maxWidth: 300 });
  if (footerRight)
    pdf.text(footerRight, A4.w - MARGIN, A4.h - 41, { size: 7.5, color: MUTED, align: 'right', maxWidth: 220 });
};

// Certificates ------------------------------------------------------------------------------------

const RELATION = { MALE: 'son', FEMALE: 'daughter' };
const PRONOUN = { MALE: ['He', 'his'], FEMALE: ['She', 'her'] };

const parentPhrase = (s) => {
  const relation = RELATION[s.gender] ?? 'ward';
  if (s.fatherName) return `${relation} of ${s.fatherName}`;
  if (s.motherName) return `${relation} of ${s.motherName}`;
  if (s.guardianName) return `ward of ${s.guardianName}`;
  return null;
};

const PROMOTION = { QUALIFIED: 'Yes', NOT_QUALIFIED: 'No', NOT_APPLICABLE: 'Not applicable' };

const transferRows = (student, details, issuedOn, stateFormat) => {
  const rows = [
    ['Name of the student', student.fullName],
    ["Father's name", student.fatherName],
    ["Mother's name", student.motherName],
    ['Date of birth (in figures)', formatDate(student.dateOfBirth)],
    ['Date of birth (in words)', dateInWords(student.dateOfBirth)],
    ['Admission number', student.studentCode],
    ['Date of admission', formatDate(student.admissionDate)],
    ['Class in which the student last studied', details.lastClassStudied || student.classLabel],
    ['Last examination taken, with result', details.lastExamResult],
    ['Whether qualified for promotion to a higher class', PROMOTION[details.promotionStatus]],
    [
      'Whether all dues to the institution have been paid',
      details.duesCleared ? 'Yes' : `No${details.duesNote ? ` - ${details.duesNote}` : ''}`,
    ],
    ['Date on which the student left', formatDate(details.dateOfLeaving)],
    ['Reason for leaving', details.reasonForLeaving],
    ['General conduct', details.conduct],
  ];
  if (stateFormat) {
    rows.splice(3, 0, ['Gender', { MALE: 'Male', FEMALE: 'Female', OTHER: 'Other' }[student.gender] ?? '-']);
    rows.splice(4, 0, ['Nationality', details.nationality]);
    rows.push(['Total working days', details.workingDays != null ? String(details.workingDays) : null]);
    rows.push(['Days present', details.daysPresent != null ? String(details.daysPresent) : null]);
  }
  rows.push(['Date of issue of this certificate', issuedOn]);
  rows.push(['Any other remarks', details.remarks]);
  return rows;
};

const certificateBody = (pdf, doc, y) => {
  const s = doc.student;
  const d = doc.details;
  const [He, his] = PRONOUN[s.gender] ?? ['They', 'their'];
  const parent = parentPhrase(s);
  const who = `${s.fullName}${parent ? `, ${parent},` : ''} (admission number ${s.studentCode})`;
  switch (doc.documentType) {
    case 'TRANSFER_CERTIFICATE':
      return drawRows(pdf, transferRows(s, d, doc.issuedOn, doc.templateKey === 'state-format'), y);
    case 'BONAFIDE_CERTIFICATE':
      y = drawParagraph(
        pdf,
        `This is to certify that ${who} is a bonafide student of this institution, studying in ${s.classLabel || 'this institution'}${s.sessionName ? ` during the academic session ${s.sessionName}` : ''}.`,
        y,
      );
      y += 8;
      if (s.dateOfBirth) {
        y = drawParagraph(
          pdf,
          `${He === 'They' ? 'Their' : his[0].toUpperCase() + his.slice(1)} date of birth as per our records is ${formatDate(s.dateOfBirth)} (${dateInWords(s.dateOfBirth)}).`,
          y,
        );
        y += 8;
      }
      y = drawParagraph(pdf, `This certificate is issued on request for the purpose of ${d.purpose}.`, y);
      break;
    case 'CHARACTER_CERTIFICATE':
      y = drawParagraph(
        pdf,
        `This is to certify that ${who} has been a student of this institution since ${formatDate(s.admissionDate)}${d.studiedUpTo ? ` up to ${formatDate(d.studiedUpTo)}` : ''}${s.classLabel ? `, last studying in ${s.classLabel}` : ''}.`,
        y,
      );
      y += 8;
      y = drawParagraph(
        pdf,
        `To the best of our knowledge ${He === 'They' ? 'they bear' : `${He.toLowerCase()} bears`} a good moral character. ${He === 'They' ? 'Their' : his[0].toUpperCase() + his.slice(1)} conduct during this period was ${d.conduct.toLowerCase()}.`,
        y,
      );
      break;
    case 'COURSE_COMPLETION_CERTIFICATE':
      y = drawParagraph(
        pdf,
        `This is to certify that ${s.fullName} (student code ${s.studentCode}) has successfully completed the course ${d.courseName}${s.batchName ? ` (batch ${s.batchName})` : ''} at this institute on ${formatDate(d.completedOn)}.`,
        y,
      );
      if (d.performance) {
        y += 8;
        y = drawParagraph(pdf, `Performance: ${d.performance}.`, y);
      }
      break;
    default:
      break;
  }
  if (d.remarks && doc.documentType !== 'TRANSFER_CERTIFICATE') {
    y += 8;
    y = drawParagraph(pdf, d.remarks, y);
  }
  y += 18;
  pdf.text(`We wish ${He === 'They' ? 'them' : his === 'his' ? 'him' : 'her'} every success.`, MARGIN, y, {
    size: 11,
    color: INK,
  });
  return y + 20;
};

/**
 * One certificate as PDF. doc: { documentType, name, status, templateKey, number, verificationCode,
 * issuedOn, institute, student, details, settings, verifyUrl }. Drafts and cancelled documents get a banner.
 */
export const renderCertificate = (doc, branding) => {
  const pdf = new PdfDocument({ width: A4.w, height: A4.h, title: `${doc.name} ${doc.number ?? 'draft'}` });
  let y = drawHeader(pdf, doc.templateKey, doc.institute, branding.logo, doc.name);
  if (doc.status === 'CANCELLED') y = drawBanner(pdf, `CANCELLED${doc.cancelReason ? `: ${doc.cancelReason}` : ''}`, y);
  else if (doc.status !== 'ISSUED') y = drawBanner(pdf, 'DRAFT - NOT VALID UNTIL ISSUED', y);
  y = drawReference(
    pdf,
    y,
    doc.number ? `No. ${doc.number}` : 'No. (given on issue)',
    doc.issuedOn ? `Date: ${doc.issuedOn}` : null,
  );
  certificateBody(pdf, doc, y + 6);
  drawSignOff(pdf, {
    settings: doc.settings,
    branding,
    institute: doc.institute,
    footerLeft: doc.verificationCode
      ? `Verification code ${doc.verificationCode}${doc.verifyUrl ? ` - ${doc.verifyUrl}` : ''}`
      : null,
    footerRight: `${doc.institute.code ?? ''}`,
  });
  return pdf.toBuffer();
};

// Marksheets --------------------------------------------------------------------------------------

const EXAM_TYPE = {
  UNIT_TEST: 'Unit test',
  TERM: 'Term exam',
  HALF_YEARLY: 'Half-yearly exam',
  ANNUAL: 'Annual exam',
  MOCK: 'Mock test',
  OTHER: 'Exam',
};
const OUTCOME = { PASS: 'Passed', FAIL: 'Not passed', ABSENT: 'Absent' };
const fmt = (n) => (n == null ? '-' : Number.isInteger(n) ? String(n) : n.toFixed(2));

const drawMarksheetPage = (pdf, { exam, result, number, institute, settings, branding, title, verifyUrl }) => {
  let y = drawHeader(pdf, settings.templateKey, institute, branding.logo, title);
  if (result.supersededAt) y = drawBanner(pdf, 'SUPERSEDED - this result was corrected and published again', y);
  y = drawReference(pdf, y, number ? `No. ${number}` : null, `Published: ${formatIndiaDate(result.publishedAt)}`);

  // Student and exam facts, two columns
  const facts = [
    ['Student', result.studentName],
    ['Exam', exam.name],
    ['Student code', result.studentCode],
    ['Type', EXAM_TYPE[exam.examType] ?? exam.examType],
    ['Class', result.classLabel],
    ['Session', exam.academicSessionName],
    ['Roll no.', result.rollNumber],
    [
      'Held',
      exam.endsOn && exam.endsOn !== exam.startsOn
        ? `${formatDate(exam.startsOn)} to ${formatDate(exam.endsOn)}`
        : formatDate(exam.startsOn),
    ],
  ];
  const colW = (A4.w - 2 * MARGIN) / 2;
  facts.forEach(([label, value], i) => {
    const x = MARGIN + (i % 2) * colW;
    const rowY = y + Math.floor(i / 2) * 16;
    pdf.text(label, x, rowY, { size: 8.5, color: MUTED });
    pdf.text(value || '-', x + 70, rowY, { size: 9.5, bold: true, color: INK, maxWidth: colW - 78 });
  });
  y += Math.ceil(facts.length / 2) * 16 + 12;

  // Subject table
  const cols = [
    { label: 'Subject', w: 200, align: 'left' },
    { label: 'Max', w: 55 },
    { label: 'Pass', w: 55 },
    { label: 'Marks', w: 65 },
    { label: 'Grade', w: 55 },
    { label: 'Result', w: A4.w - 2 * MARGIN - 430 },
  ];
  const drawRow = (cells, rowY, { header = false, fill = null } = {}) => {
    if (fill) pdf.rect(MARGIN, rowY - 13, A4.w - 2 * MARGIN, 19, { fill });
    let x = MARGIN;
    cells.forEach((cell, i) => {
      const col = cols[i];
      const opts = {
        size: header ? 8.5 : 9.5,
        bold: header || i === 3,
        color: header ? '#ffffff' : INK,
        maxWidth: col.w - 10,
      };
      if (col.align === 'left') pdf.text(cell, x + 6, rowY, opts);
      else pdf.text(cell, x + col.w - 6, rowY, { ...opts, align: 'right' });
      x += col.w;
    });
  };
  drawRow(
    cols.map((c) => c.label),
    y,
    { header: true, fill: BRAND },
  );
  y += 20;
  result.subjects.forEach((sub, i) => {
    const marks = sub.absent ? 'AB' : sub.missing ? '-' : fmt(sub.marks);
    drawRow(
      [
        sub.subject,
        fmt(sub.maxMarks),
        fmt(sub.passMarks),
        marks,
        sub.grade ?? '-',
        sub.passed ? 'Pass' : sub.absent ? 'Absent' : 'Fail',
      ],
      y,
      { fill: i % 2 ? '#f5f7fa' : null },
    );
    y += 19;
  });
  pdf.rect(MARGIN, y - 12, A4.w - 2 * MARGIN, 0.8, { fill: INK });
  drawRow(['Total', fmt(result.maxTotal), '', fmt(result.totalMarks), result.grade ?? '-', ''], y + 4);
  y += 34;

  // Summary
  const summary = [
    ['Percentage', `${fmt(result.percentage)}%`],
    ['Grade', result.grade ?? '-'],
    ['Result', OUTCOME[result.outcome] ?? result.outcome],
    ['Rank', result.rank ? String(result.rank) : '-'],
  ];
  const boxW = (A4.w - 2 * MARGIN - 24) / 4;
  summary.forEach(([label, value], i) => {
    const x = MARGIN + i * (boxW + 8);
    pdf.rect(x, y, boxW, 44, { fill: '#eef2f7' });
    pdf.text(label, x + boxW / 2, y + 16, { size: 8, color: MUTED, align: 'center' });
    pdf.text(value, x + boxW / 2, y + 34, {
      size: 13,
      bold: true,
      color: result.outcome === 'FAIL' && i === 2 ? ALERT : INK,
      align: 'center',
      maxWidth: boxW - 8,
    });
  });
  y += 64;
  if (exam.resultNote) drawParagraph(pdf, exam.resultNote, y, { size: 9.5, lineHeight: 14 });

  drawSignOff(pdf, {
    settings,
    branding,
    institute,
    footerLeft: `Verification code ${result.verificationCode}${verifyUrl ? ` - ${verifyUrl}` : ''}`,
    footerRight: institute.code ?? '',
  });
};

/** Marksheets of one exam (one page each). entries: [{ result, number }]. */
export const renderMarksheets = ({ exam, entries, institute, settings, branding, title, verifyUrl }) => {
  const pdf = new PdfDocument({ width: A4.w, height: A4.h, title: `${title} ${exam.name}` });
  entries.forEach(({ result, number }, i) => {
    if (i > 0) pdf.addPage();
    drawMarksheetPage(pdf, { exam, result, number, institute, settings, branding, title, verifyUrl });
  });
  return pdf.toBuffer();
};
