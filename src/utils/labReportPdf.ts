import type { LabReportVersion } from '../types/lis';
import type { LetterheadConfig } from '../types/tenant';
import { formatISTDateTime } from './format';

export interface LabPdfHospitalMeta {
  name: string;
  phone?: string;
  email?: string;
  addressLine?: string;
  letterhead?: LetterheadConfig;
}

// Minimal, self-contained A4 PDF-1.4 generator (no external browser/node deps)
// Uses standard Helvetica / Helvetica-Bold fonts so downloads work identically
// offline, in iframes, and across desktop/mobile browsers.
const PAGE_W = 595.28; // A4 width in pt
const PAGE_H = 841.89; // A4 height in pt
const MARGIN_X = 40;
const MARGIN_TOP = 42;
const MARGIN_BOTTOM = 54;
const CONTENT_W = PAGE_W - MARGIN_X * 2;

function toPdfAscii(raw: string | undefined | null): string {
  if (!raw) return '';
  return String(raw)
    .replace(/\u2013|\u2014/g, '-')
    .replace(/\u00b7/g, '|')
    .replace(/\u2022/g, '*')
    .replace(/\u2018|\u2019/g, "'")
    .replace(/\u201c|\u201d/g, '"')
    .replace(/\u2265/g, '>=')
    .replace(/\u2264/g, '<=')
    .replace(/\u00b5/g, 'u')
    .replace(/\u03bc/g, 'u')
    .replace(/\u20b9/g, 'Rs.')
    .replace(/\u2192/g, '->')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pdfEscape(raw: string): string {
  return toPdfAscii(raw)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapText(text: string, maxChars: number): string[] {
  const clean = toPdfAscii(text);
  if (!clean) return [''];
  if (clean.length <= maxChars) return [clean];
  const words = clean.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      if (w.length > maxChars) {
        let rest = w;
        while (rest.length > maxChars) {
          lines.push(rest.slice(0, maxChars));
          rest = rest.slice(maxChars);
        }
        cur = rest;
      } else {
        cur = w;
      }
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur = `${cur} ${w}`;
    } else {
      lines.push(cur);
      if (w.length > maxChars) {
        let rest = w;
        while (rest.length > maxChars) {
          lines.push(rest.slice(0, maxChars));
          rest = rest.slice(maxChars);
        }
        cur = rest;
      } else {
        cur = w;
      }
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function statusDisplayLabel(report: LabReportVersion): { label: string; isDraft: boolean; banner: string | null } {
  if (report.isDraftPreview) {
    const st = report.workOrderStatus;
    if (st === 'verified') {
      return {
        label: 'VERIFIED - NOT RELEASED',
        isDraft: true,
        banner: 'DRAFT / NOT RELEASED - Technician verified. Awaiting Consultant Pathologist validation and release.',
      };
    }
    if (st === 'validated') {
      return {
        label: 'VALIDATED - PENDING RELEASE',
        isDraft: true,
        banner: 'NOT RELEASED - Pathologist validated. Awaiting final authorized release to patient portal.',
      };
    }
    return {
      label: 'DRAFT / NOT RELEASED',
      isDraft: true,
      banner: 'DRAFT / NOT RELEASED - Preliminary results only. Not valid for final clinical decisions or patient release.',
    };
  }
  if (report.status === 'superseded') {
    return {
      label: 'SUPERSEDED',
      isDraft: false,
      banner: `SUPERSEDED REPORT (V${report.versionNumber}) - Replaced by Version ${report.supersededByVersion ?? report.versionNumber + 1}.`,
    };
  }
  if (report.status === 'pending_correction_approval') {
    return {
      label: 'PENDING APPROVAL',
      isDraft: true,
      banner: 'DRAFT CORRECTION - Pending authorized pathologist approval. Not visible to patient.',
    };
  }
  return { label: 'RELEASED', isDraft: false, banner: null };
}

class PdfPageBuilder {
  pages: string[][] = [];
  private current: string[] = [];
  y = PAGE_H - MARGIN_TOP;
  private watermark: string | null;
  private footerText: string;

  constructor(watermark: string | null, footerText: string) {
    this.watermark = watermark;
    this.footerText = footerText;
    this.newPage();
  }

  newPage(): void {
    this.current = [];
    this.pages.push(this.current);
    this.y = PAGE_H - MARGIN_TOP;
    if (this.watermark) {
      this.drawWatermark(this.watermark);
    }
  }

  ensureSpace(needed: number, onNewPage?: () => void): void {
    if (this.y - needed < MARGIN_BOTTOM) {
      this.newPage();
      onNewPage?.();
    }
  }

  private drawWatermark(text: string): void {
    // Subtle diagonal light-gray watermark across page center
    this.current.push('q');
    this.current.push('0.91 0.91 0.94 rg');
    this.current.push('BT');
    this.current.push('/F2 36 Tf');
    this.current.push('0.819 0.573 -0.573 0.819 115 290 Tm');
    this.current.push(`(${pdfEscape(text)}) Tj`);
    this.current.push('ET');
    this.current.push('Q');
  }

  rect(x: number, y: number, w: number, h: number, fillRgb?: [number, number, number], strokeRgb?: [number, number, number], lineWidth = 0.6): void {
    this.current.push('q');
    this.current.push(`${lineWidth} w`);
    if (fillRgb) this.current.push(`${fillRgb[0]} ${fillRgb[1]} ${fillRgb[2]} rg`);
    if (strokeRgb) this.current.push(`${strokeRgb[0]} ${strokeRgb[1]} ${strokeRgb[2]} RG`);
    this.current.push(`${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re`);
    if (fillRgb && strokeRgb) this.current.push('B');
    else if (fillRgb) this.current.push('f');
    else if (strokeRgb) this.current.push('S');
    this.current.push('Q');
  }

  line(x1: number, y1: number, x2: number, y2: number, strokeRgb: [number, number, number] = [0.78, 0.82, 0.88], lineWidth = 0.6): void {
    this.current.push('q');
    this.current.push(`${lineWidth} w`);
    this.current.push(`${strokeRgb[0]} ${strokeRgb[1]} ${strokeRgb[2]} RG`);
    this.current.push(`${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
    this.current.push('Q');
  }

  text(
    str: string,
    x: number,
    y: number,
    size = 9,
    bold = false,
    rgb: [number, number, number] = [0.01, 0.04, 0.18],
    align: 'left' | 'right' | 'center' = 'left'
  ): void {
    const clean = pdfEscape(str);
    const approxWidth = toPdfAscii(str).length * size * 0.51;
    let drawX = x;
    if (align === 'right') drawX = x - approxWidth;
    else if (align === 'center') drawX = x - approxWidth / 2;
    this.current.push('q');
    this.current.push(`${rgb[0]} ${rgb[1]} ${rgb[2]} rg`);
    this.current.push('BT');
    this.current.push(`${bold ? '/F2' : '/F1'} ${size} Tf`);
    this.current.push(`${drawX.toFixed(2)} ${y.toFixed(2)} Td`);
    this.current.push(`(${clean}) Tj`);
    this.current.push('ET');
    this.current.push('Q');
  }

  finalizeFooters(): void {
    const total = this.pages.length;
    this.pages.forEach((cmds, idx) => {
      const fy = 30;
      cmds.push('q');
      cmds.push('0.6 w 0.78 0.82 0.88 RG');
      cmds.push(`${MARGIN_X} ${fy + 14} m ${PAGE_W - MARGIN_X} ${fy + 14} l S`);
      cmds.push('Q');
      const footerLines = wrapText(this.footerText, 86).slice(0, 2);
      footerLines.forEach((ln, li) => {
        cmds.push('q');
        cmds.push('0.35 0.4 0.48 rg');
        cmds.push('BT /F1 7.2 Tf');
        cmds.push(`${MARGIN_X} ${fy + 4 - li * 9} Td (${pdfEscape(ln)}) Tj ET`);
        cmds.push('Q');
      });
      cmds.push('q');
      cmds.push('0.35 0.4 0.48 rg');
      cmds.push('BT /F1 7.5 Tf');
      const pageLabel = `Page ${idx + 1} of ${total}`;
      const px = PAGE_W - MARGIN_X - pageLabel.length * 3.8;
      cmds.push(`${px.toFixed(2)} ${fy + 4} Td (${pdfEscape(pageLabel)}) Tj ET`);
      cmds.push('Q');
    });
  }
}

export function buildLabReportPdfBytes(report: LabReportVersion, hospital: LabPdfHospitalMeta): Uint8Array {
  const meta = statusDisplayLabel(report);
  const letterhead = hospital.letterhead;
  const hospitalTitle = letterhead?.headerTitle || hospital.name || 'Hospital Laboratory';
  const contactParts = [
    hospital.addressLine,
    hospital.phone ? `Tel: ${hospital.phone}` : undefined,
    hospital.email ? `Email: ${hospital.email}` : undefined,
  ].filter(Boolean);
  const footerLine = letterhead?.footerLine || `${hospitalTitle} - Electronically generated laboratory report.`;

  const doc = new PdfPageBuilder(
    meta.isDraft ? 'DRAFT / NOT RELEASED' : report.status === 'superseded' ? 'SUPERSEDED REPORT' : null,
    footerLine
  );

  const navy: [number, number, number] = [0.008, 0.043, 0.176];
  const slate: [number, number, number] = [0.32, 0.37, 0.45];
  const red: [number, number, number] = [0.72, 0.11, 0.11];
  const amber: [number, number, number] = [0.68, 0.36, 0.04];

  // Header Letterhead
  doc.text(hospitalTitle, MARGIN_X, doc.y, 15, true, navy);
  doc.text(meta.label, PAGE_W - MARGIN_X, doc.y + 1, 8.5, true, meta.isDraft || report.status === 'superseded' ? red : [0.05, 0.47, 0.25], 'right');
  doc.y -= 15;

  if (letterhead?.headerSubtitle) {
    doc.text(letterhead.headerSubtitle, MARGIN_X, doc.y, 9, false, slate);
    doc.y -= 12;
  }
  if (letterhead?.registrationLine) {
    doc.text(letterhead.registrationLine, MARGIN_X, doc.y, 8, false, slate);
    doc.y -= 11;
  }
  if (contactParts.length > 0) {
    for (const ln of wrapText(contactParts.join(' | '), 100)) {
      doc.text(ln, MARGIN_X, doc.y, 7.8, false, slate);
      doc.y -= 10;
    }
  }
  doc.y -= 4;
  doc.line(MARGIN_X, doc.y, PAGE_W - MARGIN_X, doc.y, navy, 1.5);
  doc.y -= 14;

  // Draft / Superseded Banner
  if (meta.banner) {
    const bLines = wrapText(meta.banner, 92);
    const bh = 12 + bLines.length * 11;
    doc.rect(MARGIN_X, doc.y - bh + 8, CONTENT_W, bh, [1, 0.94, 0.94], [0.86, 0.25, 0.25], 0.9);
    let by = doc.y - 4;
    for (const ln of bLines) {
      doc.text(ln, MARGIN_X + 8, by, 8, true, red);
      by -= 11;
    }
    doc.y -= bh + 8;
  }

  // Correction Banner
  if (report.versionNumber > 1 && report.correctionReason) {
    const cLines = wrapText(`CORRECTED REPORT (V${report.versionNumber}): ${report.correctionReason}`, 95);
    const ch = 10 + cLines.length * 10.5;
    doc.rect(MARGIN_X, doc.y - ch + 8, CONTENT_W, ch, [1, 0.98, 0.91], [0.85, 0.65, 0.13], 0.8);
    let cy = doc.y - 4;
    for (const ln of cLines) {
      doc.text(ln, MARGIN_X + 8, cy, 7.8, true, amber);
      cy -= 10.5;
    }
    doc.y -= ch + 8;
  }

  // Patient & Report Metadata Box
  const boxH = 82;
  doc.rect(MARGIN_X, doc.y - boxH + 10, CONTENT_W, boxH, [0.97, 0.98, 0.99], [0.82, 0.85, 0.9], 0.7);
  const lx = MARGIN_X + 10;
  const rx = PAGE_W - MARGIN_X - 10;
  let py = doc.y - 4;

  doc.text(`Patient Name: ${report.patientName}`, lx, py, 9.5, true, navy);
  doc.text(`Report ID: ${report.reportNumber}`, rx, py, 9, true, navy, 'right');
  py -= 13;

  doc.text(`UHID: ${report.patientUhid}  |  Age/Sex: ${report.patientAgeYears}Y / ${report.patientSex}`, lx, py, 8.2, false, navy);
  doc.text(`Lab / Accession ID: ${report.accessionNumber}`, rx, py, 8.2, false, navy, 'right');
  py -= 12;

  doc.text(`Referring Clinician: ${report.orderingDoctorName}`, lx, py, 8.2, false, slate);
  doc.text(`Sample Type: ${report.specimenType}${report.barcodeValue ? `  |  Barcode: ${report.barcodeValue}` : ''}`, rx, py, 8, false, slate, 'right');
  py -= 12;

  doc.text(`Collected: ${report.collectedAt ? formatISTDateTime(report.collectedAt) : 'Not recorded'}`, lx, py, 7.8, false, slate);
  doc.text(`Resulted: ${report.enteredAt ? formatISTDateTime(report.enteredAt) : 'Not recorded'}`, rx, py, 7.8, false, slate, 'right');
  py -= 12;

  doc.text(
    `Source: ${report.isOutsourced ? `Outsourced${report.outsourcedLabName ? ` (${report.outsourcedLabName})` : ''}` : 'In-House Laboratory'}`,
    lx,
    py,
    7.8,
    false,
    slate
  );
  doc.text(
    `Released (IST): ${meta.isDraft ? 'Pending Release' : formatISTDateTime(report.releasedAt)}`,
    rx,
    py,
    7.8,
    !meta.isDraft,
    meta.isDraft ? amber : navy,
    'right'
  );

  doc.y -= boxH + 8;

  // Test Title
  doc.text(report.testName.toUpperCase(), MARGIN_X, doc.y, 11, true, navy);
  doc.text(`Version V${report.versionNumber}  |  Status: ${meta.label}`, PAGE_W - MARGIN_X, doc.y + 1, 7.8, false, slate, 'right');
  doc.y -= 7;
  doc.line(MARGIN_X, doc.y, PAGE_W - MARGIN_X, doc.y, [0.82, 0.85, 0.9], 0.8);
  doc.y -= 10;

  // Table column coordinates
  const colParamX = MARGIN_X + 6;
  const colValueRightX = MARGIN_X + 275;
  const colUnitX = MARGIN_X + 286;
  const colRefX = MARGIN_X + 345;
  const colFlagX = MARGIN_X + 455;

  const drawTableHeader = () => {
    doc.rect(MARGIN_X, doc.y - 16, CONTENT_W, 18, [0.93, 0.95, 0.98], [0.8, 0.84, 0.89], 0.6);
    doc.text('INVESTIGATION / PARAMETER', colParamX, doc.y - 10, 7.5, true, slate);
    doc.text('OBSERVED VALUE', colValueRightX, doc.y - 10, 7.5, true, slate, 'right');
    doc.text('UNIT', colUnitX, doc.y - 10, 7.5, true, slate);
    doc.text('REFERENCE RANGE', colRefX, doc.y - 10, 7.5, true, slate);
    doc.text('FLAG', colFlagX, doc.y - 10, 7.5, true, slate);
    doc.y -= 20;
  };

  drawTableHeader();

  if (report.resultValues.length === 0) {
    doc.text('No saved result parameters available.', colParamX, doc.y - 10, 8.5, false, slate);
    doc.y -= 22;
  } else {
    for (const rv of report.resultValues) {
      const paramLines = wrapText(`${rv.name} (${rv.code})`, 34);
      const refLines = wrapText(rv.refRangeLabel || '-', 19);
      const maxLines = Math.max(paramLines.length, refLines.length, 1);
      const rowH = Math.max(18, 6 + maxLines * 10.5);

      doc.ensureSpace(rowH + 6, drawTableHeader);

      const isCrit = rv.flag === 'critical_high' || rv.flag === 'critical_low';
      const isAbn = rv.flag !== 'normal';

      if (isCrit) {
        doc.rect(MARGIN_X, doc.y - rowH + 4, CONTENT_W, rowH, [1, 0.95, 0.95], [0.9, 0.72, 0.72], 0.35);
      } else {
        doc.line(MARGIN_X, doc.y - rowH + 4, PAGE_W - MARGIN_X, doc.y - rowH + 4, [0.9, 0.92, 0.95], 0.45);
      }

      paramLines.forEach((ln, idx) => {
        doc.text(ln, colParamX, doc.y - 8 - idx * 10, 8.2, false, navy);
      });
      doc.text(rv.valueText, colValueRightX, doc.y - 8, 8.5, isAbn || isCrit, isCrit ? red : isAbn ? amber : navy, 'right');
      doc.text(rv.unit || '-', colUnitX, doc.y - 8, 7.8, false, slate);
      refLines.forEach((ln, idx) => {
        doc.text(ln, colRefX, doc.y - 8 - idx * 10, 7.8, false, slate);
      });
      doc.text(
        rv.flag === 'normal' ? 'Normal' : rv.flag.replace(/_/g, ' ').toUpperCase(),
        colFlagX,
        doc.y - 8,
        7.4,
        isAbn,
        isCrit ? red : isAbn ? amber : slate
      );

      doc.y -= rowH;
    }
  }

  doc.y -= 12;

  // Clinical Interpretation
  const interpLines = wrapText(report.interpretation || 'Correlate clinically.', 96);
  const interpH = 20 + interpLines.length * 10.5;
  doc.ensureSpace(interpH + 10);
  doc.rect(MARGIN_X, doc.y - interpH + 8, CONTENT_W, interpH, [1, 1, 1], [0.82, 0.85, 0.9], 0.6);
  doc.text('LABORATORY INTERPRETATION & COMMENTS', MARGIN_X + 8, doc.y - 4, 7.5, true, slate);
  interpLines.forEach((ln, i) => {
    doc.text(ln, MARGIN_X + 8, doc.y - 17 - i * 10.5, 8.2, false, navy);
  });
  doc.y -= interpH + 18;

  // Sign-off Block
  doc.ensureSpace(70);
  doc.line(MARGIN_X, doc.y, PAGE_W - MARGIN_X, doc.y, [0.82, 0.85, 0.9], 0.7);
  doc.y -= 14;

  const techLine = report.verifiedByName || 'Pending Technician Verification';
  const pathLine = report.validatedByName || 'Pending Pathologist Validation';
  doc.text(techLine, MARGIN_X, doc.y, 8.6, true, navy);
  doc.text(pathLine, PAGE_W - MARGIN_X, doc.y, 8.6, true, navy, 'right');
  doc.y -= 11;
  doc.text(
    `Lab Technologist (Verified)${report.verifiedAt ? ` - ${formatISTDateTime(report.verifiedAt)}` : ''}`,
    MARGIN_X,
    doc.y,
    7.4,
    false,
    slate
  );
  doc.text(
    `Consultant Pathologist (Validated)${report.validatedAt ? ` - ${formatISTDateTime(report.validatedAt)}` : ''}`,
    PAGE_W - MARGIN_X,
    doc.y,
    7.4,
    false,
    slate,
    'right'
  );
  doc.y -= 14;

  if (!meta.isDraft) {
    doc.text(
      `Electronically validated & released${report.releasedByName ? ` by ${report.releasedByName}` : ''} | Verification Token: ${report.verificationToken}`,
      MARGIN_X,
      doc.y,
      7.2,
      false,
      slate
    );
  } else {
    doc.text(
      'INTERNAL PREVIEW ONLY - Not electronically released. Do not distribute to patients.',
      MARGIN_X,
      doc.y,
      7.4,
      true,
      red
    );
  }

  doc.finalizeFooters();

  // Assemble PDF objects
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(''); // placeholder 1
  const pagesId = addObj(''); // placeholder 2
  const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

  const pageIds: number[] = [];
  for (const cmds of doc.pages) {
    const stream = cmds.join('\n');
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const pushStr = (s: string) => {
    const bytes = encoder.encode(s);
    chunks.push(bytes);
    offset += bytes.length;
  };

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const offsets: number[] = [0];
  objects.forEach((body, idx) => {
    offsets.push(offset);
    pushStr(`${idx + 1} 0 obj\n${body}\nendobj\n`);
  });

  const xrefStart = offset;
  pushStr(`xref\n0 ${objects.length + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF`
  );

  const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export function sanitizePdfFilename(raw: string): string {
  const safe = raw.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return safe || 'lab_report';
}

export function downloadLabReportPdf(report: LabReportVersion, hospital: LabPdfHospitalMeta): string {
  const bytes = buildLabReportPdfBytes(report, hospital);
  const suffix = report.isDraftPreview ? '_DRAFT' : report.status === 'superseded' ? '_SUPERSEDED' : '';
  const filename = `${sanitizePdfFilename(report.reportNumber)}_${sanitizePdfFilename(report.testName)}${suffix}.pdf`;
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return filename;
}
