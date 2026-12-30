import type { LabReportVersion } from '../types/lis';
import type { LetterheadConfig } from '../types/tenant';
import { formatISTDateTime } from './format';

export interface LabReportHospitalMeta {
  hospitalName: string;
  phone?: string;
  email?: string;
  address?: string;
  letterhead?: LetterheadConfig;
}

export interface DownloadLabReportPdfOptions {
  report: LabReportVersion;
  hospitalMeta?: LabReportHospitalMeta;
  isDraft?: boolean;
  draftStatusLabel?: string;
  barcodeValue?: string;
}

/**
 * Normalizes Unicode symbols so standard PDF Helvetica Type1 font renders crisply without garbled glyphs.
 */
function pdfSafeText(raw: string | undefined | null): string {
  const cleaned = String(raw ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u00B5|\u03BC/g, 'u')
    .replace(/\u00D7/g, 'x')
    .replace(/\u00B7/g, '|')
    .replace(/\u20B9/g, 'Rs.')
    .replace(/\u2192/g, '->')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

function pdfEscape(text: string): string {
  return pdfSafeText(text)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapText(text: string, maxChars: number): string[] {
  const safe = pdfSafeText(text);
  if (!safe) return [''];
  const words = safe.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      if (word.length <= maxChars) {
        current = word;
      } else {
        for (let i = 0; i < word.length; i += maxChars) {
          lines.push(word.slice(i, i + maxChars));
        }
      }
    } else if (current.length + 1 + word.length <= maxChars) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      if (word.length <= maxChars) {
        current = word;
      } else {
        current = '';
        for (let i = 0; i < word.length; i += maxChars) {
          const chunk = word.slice(i, i + maxChars);
          if (chunk.length === maxChars && i + maxChars < word.length) {
            lines.push(chunk);
          } else {
            current = chunk;
          }
        }
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Minimal pure-TypeScript A4 PDF-1.4 builder with zero external dependencies.
 * Guarantees crisp typography, bordered tables, multi-page breaks, and optional DRAFT watermark.
 */
export function buildLabReportPdfBytes(opts: DownloadLabReportPdfOptions): Uint8Array {
  const { report, hospitalMeta, isDraft = false, draftStatusLabel, barcodeValue } = opts;

  const PAGE_W = 595.28; // A4 width pt
  const PAGE_H = 841.89; // A4 height pt
  const MARGIN_L = 36;
  const MARGIN_R = 36;
  const CONTENT_W = PAGE_W - MARGIN_L - MARGIN_R;
  const BOTTOM_Y = 58;

  const pages: string[][] = [];
  let cmds: string[] = [];
  let y = PAGE_H - 40;

  const drawText = (
    text: string,
    x: number,
    yPos: number,
    size = 9,
    font: 'F1' | 'F2' = 'F1',
    rgb: [number, number, number] = [0.01, 0.04, 0.18]
  ) => {
    cmds.push(
      `BT /${font} ${size} Tf ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg 1 0 0 1 ${x.toFixed(2)} ${yPos.toFixed(2)} Tm (${pdfEscape(text)}) Tj ET`
    );
  };

  const drawRect = (
    x: number,
    yBottom: number,
    w: number,
    h: number,
    optsRect?: { fill?: [number, number, number]; stroke?: [number, number, number]; lineWidth?: number }
  ) => {
    cmds.push('q');
    if (optsRect?.lineWidth) cmds.push(`${optsRect.lineWidth.toFixed(2)} w`);
    if (optsRect?.fill) cmds.push(`${optsRect.fill[0].toFixed(3)} ${optsRect.fill[1].toFixed(3)} ${optsRect.fill[2].toFixed(3)} rg`);
    if (optsRect?.stroke) cmds.push(`${optsRect.stroke[0].toFixed(3)} ${optsRect.stroke[1].toFixed(3)} ${optsRect.stroke[2].toFixed(3)} RG`);
    cmds.push(`${x.toFixed(2)} ${yBottom.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re`);
    if (optsRect?.fill && optsRect?.stroke) cmds.push('B');
    else if (optsRect?.fill) cmds.push('f');
    else cmds.push('S');
    cmds.push('Q');
  };

  const drawLine = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    rgb: [number, number, number] = [0.82, 0.85, 0.89],
    width = 0.75
  ) => {
    cmds.push(
      `q ${width.toFixed(2)} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S Q`
    );
  };

  const drawWatermark = () => {
    if (!isDraft && report.status !== 'superseded') return;
    const wmText = isDraft ? 'DRAFT - NOT RELEASED' : 'SUPERSEDED REPORT';
    cmds.push('q');
    cmds.push('0.90 0.82 0.82 rg');
    cmds.push('BT /F2 40 Tf 0.766 0.643 -0.643 0.766 130 280 Tm');
    cmds.push(`(${pdfEscape(wmText)}) Tj ET`);
    cmds.push('Q');
  };

  const hospitalName =
    hospitalMeta?.letterhead?.headerTitle || hospitalMeta?.hospitalName || 'Hospital Laboratory';
  const subtitle = hospitalMeta?.letterhead?.headerSubtitle || '';
  const regLine = hospitalMeta?.letterhead?.registrationLine || '';
  const contactParts = [
    hospitalMeta?.phone ? `Tel: ${hospitalMeta.phone}` : '',
    hospitalMeta?.email ? `Email: ${hospitalMeta.email}` : '',
    hospitalMeta?.address || '',
  ].filter(Boolean);
  const footerLine =
    hospitalMeta?.letterhead?.footerLine ||
    contactParts.join(' | ') ||
    `${hospitalName} - Laboratory Information System`;

  const startNewPage = (continuation = false) => {
    if (cmds.length > 0) {
      pages.push(cmds);
      cmds = [];
    }
    drawWatermark();
    y = PAGE_H - 36;

    // Header band
    drawText(hospitalName, MARGIN_L, y, 15, 'F2', [0.008, 0.043, 0.176]);
    y -= 13;
    if (subtitle) {
      drawText(subtitle, MARGIN_L, y, 8.5, 'F1', [0.28, 0.33, 0.41]);
      y -= 11;
    }
    if (regLine) {
      drawText(regLine, MARGIN_L, y, 7.5, 'F1', [0.39, 0.45, 0.55]);
      y -= 10;
    }
    if (contactParts.length > 0) {
      for (const line of wrapText(contactParts.join(' | '), 105)) {
        drawText(line, MARGIN_L, y, 7.5, 'F1', [0.39, 0.45, 0.55]);
        y -= 9.5;
      }
    }
    drawLine(MARGIN_L, y, PAGE_W - MARGIN_R, y, [0.008, 0.043, 0.176], 1.5);
    y -= 16;

    if (continuation) {
      drawText(
        `${report.testName} - ${report.patientName} (${report.patientUhid}) [Continued]`,
        MARGIN_L,
        y,
        9.5,
        'F2',
        [0.008, 0.043, 0.176]
      );
      y -= 14;
    }
  };

  const ensureSpace = (needed: number) => {
    if (y - needed < BOTTOM_Y) {
      startNewPage(true);
    }
  };

  startNewPage(false);

  // Status banner for draft / superseded / corrected
  if (isDraft) {
    drawRect(MARGIN_L, y - 16, CONTENT_W, 20, {
      fill: [1, 0.96, 0.85],
      stroke: [0.85, 0.55, 0.1],
      lineWidth: 1,
    });
    drawText(
      `DRAFT / NOT RELEASED (${(draftStatusLabel || report.status).toUpperCase()}) - For internal clinical review only.`,
      MARGIN_L + 8,
      y - 9,
      8.5,
      'F2',
      [0.55, 0.28, 0.02]
    );
    y -= 28;
  } else if (report.status === 'superseded') {
    drawRect(MARGIN_L, y - 16, CONTENT_W, 20, {
      fill: [1, 0.92, 0.92],
      stroke: [0.8, 0.15, 0.15],
      lineWidth: 1,
    });
    drawText(
      `SUPERSEDED REPORT (V${report.versionNumber}) - Replaced by V${report.supersededByVersion ?? report.versionNumber + 1}.`,
      MARGIN_L + 8,
      y - 9,
      8.5,
      'F2',
      [0.65, 0.08, 0.08]
    );
    y -= 28;
  } else if (report.versionNumber > 1 && report.correctionReason) {
    drawRect(MARGIN_L, y - 18, CONTENT_W, 22, {
      fill: [1, 0.96, 0.85],
      stroke: [0.85, 0.55, 0.1],
      lineWidth: 0.8,
    });
    drawText(
      `CORRECTED REPORT (V${report.versionNumber}): ${report.correctionReason.slice(0, 88)}`,
      MARGIN_L + 8,
      y - 10,
      8,
      'F2',
      [0.55, 0.28, 0.02]
    );
    y -= 28;
  }

  // Patient & Report metadata box
  const boxH = 82;
  ensureSpace(boxH + 16);
  drawRect(MARGIN_L, y - boxH, CONTENT_W, boxH, {
    fill: [0.97, 0.98, 0.99],
    stroke: [0.82, 0.85, 0.89],
    lineWidth: 0.75,
  });

  const leftX = MARGIN_L + 10;
  const rightX = MARGIN_L + CONTENT_W * 0.52;
  let metaY = y - 14;

  drawText(`Patient: ${report.patientName}`, leftX, metaY, 9.5, 'F2');
  drawText(`Report ID: ${isDraft ? 'DRAFT PREVIEW' : report.reportNumber}`, rightX, metaY, 9, 'F2');
  metaY -= 13;
  drawText(`UHID: ${report.patientUhid}`, leftX, metaY, 8.5, 'F1');
  drawText(`Lab ID / Accession: ${report.accessionNumber}`, rightX, metaY, 8.5, 'F1');
  metaY -= 13;
  drawText(`Age / Gender: ${report.patientAgeYears} Y / ${report.patientSex}`, leftX, metaY, 8.5, 'F1');
  drawText(`Sample Type: ${report.specimenType}`, rightX, metaY, 8.5, 'F1');
  metaY -= 13;
  drawText(`Ref. Clinician: ${report.orderingDoctorName}`, leftX, metaY, 8.5, 'F1');
  drawText(`Barcode: ${barcodeValue || report.accessionNumber}`, rightX, metaY, 8.5, 'F1');
  metaY -= 13;
  drawText(
    `Collected: ${report.collectedAt ? formatISTDateTime(report.collectedAt) : 'N/A'}`,
    leftX,
    metaY,
    7.8,
    'F1',
    [0.35, 0.4, 0.48]
  );
  drawText(
    `Resulted: ${report.resultedAt ? formatISTDateTime(report.resultedAt) : 'N/A'}`,
    rightX,
    metaY,
    7.8,
    'F1',
    [0.35, 0.4, 0.48]
  );
  metaY -= 12;
  drawText(
    `Status: ${isDraft ? `DRAFT (${(draftStatusLabel || report.status).toUpperCase()})` : report.status.toUpperCase()} | V${report.versionNumber}`,
    leftX,
    metaY,
    7.8,
    'F2',
    isDraft ? [0.6, 0.3, 0.02] : [0.05, 0.45, 0.25]
  );
  drawText(
    `Released: ${isDraft ? 'Pending Release' : report.releasedAt ? formatISTDateTime(report.releasedAt) : 'N/A'}`,
    rightX,
    metaY,
    7.8,
    'F1',
    [0.35, 0.4, 0.48]
  );
  y -= boxH + 14;

  // Test heading
  drawText(report.testName.toUpperCase(), MARGIN_L, y, 11, 'F2', [0.008, 0.043, 0.176]);
  if (report.isOutsourced) {
    const outLabel = report.outsourcedLabName
      ? `OUTSOURCED (${report.outsourcedLabName})`
      : 'OUTSOURCED INVESTIGATION';
    drawText(outLabel, PAGE_W - MARGIN_R - 190, y, 7.5, 'F2', [0.6, 0.32, 0.02]);
  }
  y -= 6;
  drawLine(MARGIN_L, y, PAGE_W - MARGIN_R, y, [0.75, 0.79, 0.85], 0.8);
  y -= 10;

  // Table column geometry
  const colParamX = MARGIN_L;
  const colParamW = 210;
  const colValX = colParamX + colParamW;
  const colValW = 80;
  const colUnitX = colValX + colValW;
  const colUnitW = 65;
  const colRefX = colUnitX + colUnitW;
  const colRefW = 100;
  const colFlagX = colRefX + colRefW;

  const drawTableHeader = () => {
    ensureSpace(34);
    drawRect(MARGIN_L, y - 16, CONTENT_W, 18, {
      fill: [0.94, 0.96, 0.98],
      stroke: [0.8, 0.84, 0.88],
      lineWidth: 0.75,
    });
    drawText('PARAMETER', colParamX + 6, y - 10, 7.5, 'F2', [0.28, 0.33, 0.41]);
    drawText('RESULT', colValX + 6, y - 10, 7.5, 'F2', [0.28, 0.33, 0.41]);
    drawText('UNIT', colUnitX + 6, y - 10, 7.5, 'F2', [0.28, 0.33, 0.41]);
    drawText('REFERENCE RANGE', colRefX + 6, y - 10, 7.5, 'F2', [0.28, 0.33, 0.41]);
    drawText('FLAG', colFlagX + 6, y - 10, 7.5, 'F2', [0.28, 0.33, 0.41]);
    y -= 18;
  };

  drawTableHeader();

  for (const rv of report.resultValues) {
    const paramLines = wrapText(`${rv.name} (${rv.code})`, 40);
    const refLines = wrapText(rv.refRangeLabel || '-', 18);
    const rowLines = Math.max(paramLines.length, refLines.length, 1);
    const rowH = Math.max(18, rowLines * 10 + 8);
    if (y - rowH < BOTTOM_Y) {
      startNewPage(true);
      drawTableHeader();
    }

    const isCrit = rv.flag === 'critical_high' || rv.flag === 'critical_low';
    const isAbn = rv.flag !== 'normal';

    drawRect(MARGIN_L, y - rowH, CONTENT_W, rowH, {
      fill: isCrit ? [1, 0.94, 0.94] : isAbn ? [1, 0.98, 0.92] : [1, 1, 1],
      stroke: [0.88, 0.9, 0.93],
      lineWidth: 0.4,
    });

    paramLines.forEach((ln, idx) => {
      drawText(ln, colParamX + 6, y - 11 - idx * 10, 8.2, 'F1');
    });
    drawText(
      rv.valueText,
      colValX + 6,
      y - 11,
      8.5,
      'F2',
      isCrit ? [0.7, 0.08, 0.08] : isAbn ? [0.6, 0.3, 0.02] : [0.008, 0.043, 0.176]
    );
    drawText(rv.unit || '-', colUnitX + 6, y - 11, 8, 'F1', [0.3, 0.35, 0.42]);
    refLines.forEach((ln, idx) => {
      drawText(ln, colRefX + 6, y - 11 - idx * 10, 7.8, 'F1', [0.3, 0.35, 0.42]);
    });
    drawText(
      rv.flag === 'normal' ? 'Normal' : rv.flag.replace('_', ' ').toUpperCase(),
      colFlagX + 6,
      y - 11,
      7.4,
      isAbn ? 'F2' : 'F1',
      isCrit ? [0.7, 0.08, 0.08] : isAbn ? [0.6, 0.3, 0.02] : [0.35, 0.4, 0.48]
    );
    y -= rowH;
  }

  y -= 12;

  // Interpretation
  const interpLines = wrapText(report.interpretation || 'Correlate clinically.', 102);
  const interpH = Math.max(36, interpLines.length * 10.5 + 20);
  ensureSpace(interpH + 16);
  drawRect(MARGIN_L, y - interpH, CONTENT_W, interpH, {
    fill: [0.99, 0.99, 1],
    stroke: [0.82, 0.85, 0.89],
    lineWidth: 0.6,
  });
  drawText('LABORATORY INTERPRETATION & COMMENTS', MARGIN_L + 8, y - 12, 7.2, 'F2', [0.35, 0.4, 0.48]);
  interpLines.forEach((ln, idx) => {
    drawText(ln, MARGIN_L + 8, y - 24 - idx * 10.5, 8.2, 'F1');
  });
  y -= interpH + 18;

  // Signatures & authenticity token
  ensureSpace(72);
  drawLine(MARGIN_L, y, PAGE_W - MARGIN_R, y, [0.82, 0.85, 0.89], 0.8);
  y -= 14;
  drawText('Verified By (Lab Technologist)', MARGIN_L, y, 7.5, 'F1', [0.4, 0.45, 0.52]);
  drawText('Validated By (Pathologist)', PAGE_W - MARGIN_R - 175, y, 7.5, 'F1', [0.4, 0.45, 0.52]);
  y -= 12;
  drawText(report.verifiedByName || 'Pending', MARGIN_L, y, 9, 'F2');
  drawText(isDraft && !report.validatedAt ? 'Pending Pathologist Validation' : (report.validatedByName || 'Pending'), PAGE_W - MARGIN_R - 175, y, 9, 'F2');
  y -= 10;
  if (report.verifiedAt) {
    drawText(formatISTDateTime(report.verifiedAt), MARGIN_L, y, 7.2, 'F1', [0.4, 0.45, 0.52]);
  }
  if (report.validatedAt) {
    drawText(formatISTDateTime(report.validatedAt), PAGE_W - MARGIN_R - 175, y, 7.2, 'F1', [0.4, 0.45, 0.52]);
  }
  y -= 16;
  drawText(
    isDraft
      ? 'This is a draft preview and must NOT be released to patients until pathologist validation & final release.'
      : `Verification Token: ${report.verificationToken} | Electronically validated pathology report.`,
    MARGIN_L,
    y,
    7.2,
    'F1',
    [0.4, 0.45, 0.52]
  );

  // Push last page
  pages.push(cmds);

  // Add footer + page X of Y to every page
  const totalPages = pages.length;
  for (let p = 0; p < totalPages; p++) {
    const fCmds = pages[p];
    fCmds.push(
      `q 0.6 w 0.800 0.840 0.880 RG ${MARGIN_L.toFixed(2)} 42.00 m ${(PAGE_W - MARGIN_R).toFixed(2)} 42.00 l S Q`
    );
    const fText = pdfEscape(footerLine.slice(0, 100));
    fCmds.push(
      `BT /F1 7 Tf 0.400 0.450 0.520 rg 1 0 0 1 ${MARGIN_L.toFixed(2)} 31.00 Tm (${fText}) Tj ET`
    );
    const pgLabel = pdfEscape(`Page ${p + 1} of ${totalPages}`);
    fCmds.push(
      `BT /F1 7 Tf 0.400 0.450 0.520 rg 1 0 0 1 ${(PAGE_W - MARGIN_R - 52).toFixed(2)} 31.00 Tm (${pgLabel}) Tj ET`
    );
  }

  // Assemble PDF-1.4 objects
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(''); // placeholder 1
  const pagesId = addObj(''); // placeholder 2
  const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds: number[] = [];
  for (const pageCmds of pages) {
    const stream = pageCmds.join('\n');
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  const chunks: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let bytePos = chunks[0].length;
  for (let i = 0; i < objects.length; i++) {
    offsets.push(bytePos);
    const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    chunks.push(entry);
    bytePos += entry.length;
  }

  const xrefOffset = bytePos;
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let i = 1; i <= objects.length; i++) {
    chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`
  );

  const raw = chunks.join('');
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    bytes[i] = raw.charCodeAt(i) & 0xff;
  }
  return bytes;
}

export function makeLabReportPdfFilename(report: LabReportVersion, isDraft = false): string {
  const idPart = (isDraft ? `DRAFT-${report.accessionNumber}` : report.reportNumber)
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const uhidPart = (report.patientUhid || 'PATIENT').replace(/[^a-zA-Z0-9_-]+/g, '_');
  return `${idPart}_${uhidPart}.pdf`;
}

export function downloadLabReportPdf(opts: DownloadLabReportPdfOptions): string {
  const bytes = buildLabReportPdfBytes(opts);
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' });
  const filename = makeLabReportPdfFilename(opts.report, opts.isDraft);
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return filename;
}
