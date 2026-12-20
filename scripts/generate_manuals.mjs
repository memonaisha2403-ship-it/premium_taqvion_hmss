import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { manualEn } from './manual_data_en.mjs';
import { manualHi } from './manual_data_hi.mjs';
import { manualGu } from './manual_data_gu.mjs';

const OUT_DIR = path.resolve('public/docs/manuals');
fs.mkdirSync(OUT_DIR, { recursive: true });

const FONTS = {
  latin: '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  latinBold: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  hi: '/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf',
  hiBold: '/usr/share/fonts/truetype/noto/NotoSansDevanagari-Bold.ttf',
  gu: '/usr/share/fonts/truetype/noto/NotoSansGujarati-Regular.ttf',
  guBold: '/usr/share/fonts/truetype/noto/NotoSansGujarati-Bold.ttf',
};

const COLORS = {
  navy: '#020B2D',
  teal: '#0E7490',
  tealSoft: '#ECFEFF',
  slate: '#334155',
  muted: '#64748B',
  border: '#CBD5E1',
  bgLight: '#F8FAFC',
  amberBg: '#FFFBEB',
  amberBorder: '#F59E0B',
  amberText: '#92400E',
};

/**
 * Splits text into runs so Latin letters/symbols use DejaVu Sans
 * (since Noto Sans Devanagari / Gujarati lack A-Z glyphs) while
 * Indic text uses the proper OpenType-shaped Noto font.
 */
function splitScriptRuns(text, lang) {
  if (lang === 'en') return [{ text: String(text), script: 'latin' }];
  const str = String(text);
  const runs = [];
  let buf = '';
  let curScript = null;

  const isLatinChar = (ch) => {
    const c = ch.codePointAt(0);
    // Basic Latin letters and symbols commonly missing in Indic Noto fonts
    return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x40 || c === 0x5f || c === 0x26 || c === 0x23 || c === 0x3c || c === 0x3e || c === 0x7c || c === 0x5b || c === 0x5d || c === 0x2b || c === 0x3d || c === 0x7e;
  };
  const isIndicChar = (ch) => {
    const c = ch.codePointAt(0);
    return (c >= 0x0900 && c <= 0x097f) || (c >= 0x0a80 && c <= 0x0aff) || c === 0x200c || c === 0x200d;
  };

  for (const ch of str) {
    let target;
    if (isIndicChar(ch)) target = lang;
    else if (isLatinChar(ch)) target = 'latin';
    else target = curScript || (lang === 'en' ? 'latin' : 'latin');

    // Keep digits/punctuation attached to Latin when inside emails/codes/numbers
    if (ch >= '0' && ch <= '9') {
      target = curScript === lang ? lang : 'latin';
    }
    if (target !== curScript && buf) {
      runs.push({ text: buf, script: curScript });
      buf = '';
    }
    curScript = target;
    buf += ch;
  }
  if (buf) runs.push({ text: buf, script: curScript || lang });
  return runs;
}

function getFontName(script, bold) {
  if (script === 'hi') return bold ? 'hiBold' : 'hi';
  if (script === 'gu') return bold ? 'guBold' : 'gu';
  return bold ? 'latinBold' : 'latin';
}

function drawMixedText(doc, text, lang, x, y, options = {}) {
  const {
    width,
    size = 9.5,
    bold = false,
    color = COLORS.slate,
    align = 'left',
    lineGap = 2.5,
  } = options;

  const runs = splitScriptRuns(text, lang);
  doc.fillColor(color).fontSize(size);

  if (runs.length === 1) {
    doc.font(getFontName(runs[0].script, bold));
    if (y !== undefined && x !== undefined) {
      doc.text(runs[0].text, x, y, { width, align, lineGap });
    } else {
      doc.text(runs[0].text, { width, align, lineGap });
    }
    return;
  }

  runs.forEach((run, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === runs.length - 1;
    doc.font(getFontName(run.script, bold));
    const opts = {
      continued: !isLast,
      align,
      lineGap,
    };
    if (isFirst && width !== undefined) opts.width = width;
    if (isFirst && x !== undefined && y !== undefined) {
      doc.text(run.text, x, y, opts);
    } else {
      doc.text(run.text, opts);
    }
  });
}

function measureMixedHeight(doc, text, lang, width, size = 9.5, bold = false, lineGap = 2.5) {
  const runs = splitScriptRuns(text, lang);
  const primaryFont = getFontName(runs.some((r) => r.script === lang) ? lang : 'latin', bold);
  doc.font(primaryFont).fontSize(size);
  return doc.heightOfString(String(text), { width, lineGap });
}

function generateManual(data) {
  return new Promise((resolve, reject) => {
    const outPath = path.join(OUT_DIR, data.filename);
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 64, bottom: 58, left: 48, right: 48 },
      bufferPages: true,
      info: {
        Title: data.title,
        Author: 'TAQVION HMS',
        Subject: data.subtitle,
        Creator: 'TAQVION HMS Documentation Generator',
      },
    });

    const stream = fs.createWriteStream(outPath);
    doc.pipe(stream);

    Object.entries(FONTS).forEach(([k, f]) => doc.registerFont(k, f));

    const lang = data.lang;
    const pageW = doc.page.width;
    const pageH = doc.page.height;
    const contentW = pageW - 96;
    const leftX = 48;
    const bottomLimit = pageH - 70;

    // ─── COVER PAGE ───────────────────────────────────────────────
    doc.rect(0, 0, pageW, pageH).fill(COLORS.navy);
    doc.rect(0, 0, 14, pageH).fill(COLORS.teal);
    doc.rect(leftX + 10, 88, 72, 72).fill(COLORS.teal);
    doc.fillColor('#FFFFFF').font('latinBold').fontSize(36).text('+', leftX + 10, 102, { width: 72, align: 'center' });

    doc.fillColor('#67E8F9').font('latinBold').fontSize(12).text('TAQVION HMS  ·  MULTI-HOSPITAL MANAGEMENT SYSTEM', leftX + 98, 104, { width: contentW - 100 });
    doc.fillColor('#CBD5E1').font('latin').fontSize(10).text(data.coverBadge, leftX + 98, 124, { width: contentW - 100 });

    drawMixedText(doc, data.title, lang, leftX + 10, 235, {
      width: contentW - 20,
      size: 28,
      bold: true,
      color: '#FFFFFF',
      lineGap: 6,
    });

    doc.rect(leftX + 10, doc.y + 18, 110, 4).fill('#22D3EE');

    drawMixedText(doc, data.subtitle, lang, leftX + 10, doc.y + 36, {
      width: contentW - 20,
      size: 13,
      color: '#E2E8F0',
      lineGap: 5,
    });

    // Cover metadata card
    const cardY = 515;
    doc.roundedRect(leftX + 10, cardY, contentW - 20, 155, 8).fill('#0F172A');
    doc.roundedRect(leftX + 10, cardY, contentW - 20, 155, 8).strokeColor('#1E293B').lineWidth(1).stroke();

    const metaItems = [
      [data.metaLabels.version, '2.0 — Production Release'],
      [data.metaLabels.date, '20 December 2026'],
      [data.metaLabels.language, data.languageLabel],
      [data.metaLabels.support, 'taqvion91@gmail.com'],
      [data.metaLabels.scope, data.metaScope],
    ];
    let my = cardY + 20;
    metaItems.forEach(([k, v]) => {
      drawMixedText(doc, k, lang, leftX + 28, my, { width: 155, size: 9.5, bold: true, color: '#67E8F9' });
      drawMixedText(doc, v, lang, leftX + 190, my, { width: contentW - 218, size: 9.5, color: '#F8FAFC' });
      my += 24;
    });

    drawMixedText(doc, data.coverFooter, lang, leftX + 10, pageH - 84, {
      width: contentW - 20,
      size: 8.5,
      color: '#94A3B8',
      lineGap: 3,
    });

    // ─── TABLE OF CONTENTS PAGE ───────────────────────────────────
    doc.addPage();
    doc.rect(leftX, 68, contentW, 4).fill(COLORS.teal);
    drawMixedText(doc, data.tocTitle, lang, leftX, 82, {
      width: contentW,
      size: 20,
      bold: true,
      color: COLORS.navy,
    });
    drawMixedText(doc, data.tocSubtitle, lang, leftX, doc.y + 4, {
      width: contentW,
      size: 9.5,
      color: COLORS.muted,
    });

    const tocEntries = [];
    const tocPlaceholderStartY = doc.y + 22;

    // ─── CHAPTERS ─────────────────────────────────────────────────
    data.chapters.forEach((chapter, chIdx) => {
      doc.addPage();
      const startPage = doc.bufferedPageRange().count;
      tocEntries.push({ num: chIdx + 1, title: chapter.title, page: startPage });

      // Chapter banner
      doc.roundedRect(leftX, 64, contentW, 56, 6).fill(COLORS.navy);
      doc.roundedRect(leftX, 64, 8, 56, 2).fill(COLORS.teal);
      drawMixedText(doc, `${data.chapterLabel} ${chIdx + 1}`, lang, leftX + 20, 73, {
        width: contentW - 36,
        size: 8.5,
        bold: true,
        color: '#67E8F9',
      });
      drawMixedText(doc, chapter.title, lang, leftX + 20, 88, {
        width: contentW - 36,
        size: 14.5,
        bold: true,
        color: '#FFFFFF',
      });

      doc.y = 136;

      if (chapter.intro) {
        drawMixedText(doc, chapter.intro, lang, leftX, doc.y, {
          width: contentW,
          size: 9.5,
          color: COLORS.slate,
          lineGap: 3,
        });
        doc.moveDown(0.8);
      }

      const ensureSpace = (needed) => {
        if (doc.y + needed > bottomLimit) {
          doc.addPage();
          doc.y = 68;
        }
      };

      (chapter.sections || []).forEach((sec) => {
        ensureSpace(44);
        drawMixedText(doc, sec.heading, lang, leftX, doc.y, {
          width: contentW,
          size: 11,
          bold: true,
          color: COLORS.teal,
        });
        doc.rect(leftX, doc.y + 1, contentW, 0.8).fill(COLORS.border);
        doc.y += 7;

        if (sec.text) {
          const h = measureMixedHeight(doc, sec.text, lang, contentW, 9.2, false, 2.6);
          ensureSpace(h + 8);
          drawMixedText(doc, sec.text, lang, leftX, doc.y, {
            width: contentW,
            size: 9.2,
            color: COLORS.slate,
            lineGap: 2.6,
          });
          doc.y += 6;
        }

        if (sec.steps && sec.steps.length) {
          sec.steps.forEach((step, idx) => {
            const label = `${idx + 1}.`;
            const h = measureMixedHeight(doc, step, lang, contentW - 22, 9.0, false, 2.4);
            ensureSpace(Math.max(16, h + 4));
            const rowY = doc.y;
            doc.fillColor(COLORS.navy).font('latinBold').fontSize(8.8).text(label, leftX + 2, rowY, { width: 18 });
            drawMixedText(doc, step, lang, leftX + 20, rowY, {
              width: contentW - 22,
              size: 9.0,
              color: COLORS.slate,
              lineGap: 2.4,
            });
            doc.y = Math.max(doc.y + 2, rowY + h + 4);
          });
          doc.y += 4;
        }

        if (sec.bullets && sec.bullets.length) {
          sec.bullets.forEach((b) => {
            const h = measureMixedHeight(doc, b, lang, contentW - 18, 9.0, false, 2.4);
            ensureSpace(Math.max(15, h + 3));
            const rowY = doc.y;
            doc.circle(leftX + 6, rowY + 5, 2).fill(COLORS.teal);
            drawMixedText(doc, b, lang, leftX + 16, rowY, {
              width: contentW - 18,
              size: 9.0,
              color: COLORS.slate,
              lineGap: 2.4,
            });
            doc.y = Math.max(doc.y + 2, rowY + h + 3.5);
          });
          doc.y += 4;
        }

        if (sec.table) {
          const { headers, rows, widths } = sec.table;
          const colWidths = widths || headers.map(() => contentW / headers.length);
          const drawHeader = () => {
            const hy = doc.y;
            let hh = 20;
            headers.forEach((hdr, i) => {
              hh = Math.max(hh, measureMixedHeight(doc, hdr, lang, colWidths[i] - 10, 8.2, true, 1.5) + 10);
            });
            doc.rect(leftX, hy, contentW, hh).fill(COLORS.navy);
            let cx = leftX;
            headers.forEach((hdr, i) => {
              drawMixedText(doc, hdr, lang, cx + 5, hy + 5, {
                width: colWidths[i] - 10,
                size: 8.2,
                bold: true,
                color: '#FFFFFF',
                lineGap: 1.5,
              });
              cx += colWidths[i];
            });
            doc.y = hy + hh;
          };

          ensureSpace(46);
          drawHeader();
          rows.forEach((row, rIdx) => {
            let rh = 18;
            row.forEach((cell, i) => {
              rh = Math.max(rh, measureMixedHeight(doc, cell, lang, colWidths[i] - 10, 8.0, false, 1.8) + 9);
            });
            if (doc.y + rh > bottomLimit) {
              doc.addPage();
              doc.y = 68;
              drawHeader();
            }
            const ry = doc.y;
            if (rIdx % 2 === 1) {
              doc.rect(leftX, ry, contentW, rh).fill(COLORS.bgLight);
            }
            doc.rect(leftX, ry, contentW, rh).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
            let cx = leftX;
            row.forEach((cell, i) => {
              drawMixedText(doc, cell, lang, cx + 5, ry + 4.5, {
                width: colWidths[i] - 10,
                size: 8.0,
                bold: i === 0,
                color: i === 0 ? COLORS.navy : COLORS.slate,
                lineGap: 1.8,
              });
              cx += colWidths[i];
            });
            doc.y = ry + rh;
          });
          doc.y += 10;
        }

        if (sec.note) {
          const nh = measureMixedHeight(doc, sec.note, lang, contentW - 24, 8.6, false, 2.2) + 16;
          ensureSpace(nh + 6);
          const ny = doc.y;
          doc.roundedRect(leftX, ny, contentW, nh, 4).fill(COLORS.amberBg);
          doc.roundedRect(leftX, ny, 4, nh, 2).fill(COLORS.amberBorder);
          drawMixedText(doc, sec.note, lang, leftX + 14, ny + 8, {
            width: contentW - 24,
            size: 8.6,
            color: COLORS.amberText,
            lineGap: 2.2,
          });
          doc.y = ny + nh + 10;
        }
      });
    });

    // ─── SUPPORT PAGE ─────────────────────────────────────────────
    doc.addPage();
    doc.rect(leftX, 68, contentW, 4).fill(COLORS.teal);
    drawMixedText(doc, data.support.heading, lang, leftX, 82, {
      width: contentW,
      size: 18,
      bold: true,
      color: COLORS.navy,
    });
    doc.y += 10;
    doc.roundedRect(leftX, doc.y, contentW, 130, 8).fill(COLORS.tealSoft);
    doc.roundedRect(leftX, doc.y, contentW, 130, 8).strokeColor(COLORS.teal).lineWidth(1).stroke();
    let sy = doc.y + 18;
    data.support.lines.forEach((line) => {
      drawMixedText(doc, line, lang, leftX + 20, sy, {
        width: contentW - 40,
        size: 10,
        color: COLORS.navy,
        lineGap: 3,
      });
      sy += 24;
    });

    doc.y += 155;
    drawMixedText(doc, data.support.availabilityHeading, lang, leftX, doc.y, {
      width: contentW,
      size: 12,
      bold: true,
      color: COLORS.navy,
    });
    doc.y += 6;
    data.support.availabilityNotes.forEach((note) => {
      const ny = doc.y;
      doc.circle(leftX + 6, ny + 5, 2).fill(COLORS.amberBorder);
      const h = measureMixedHeight(doc, note, lang, contentW - 18, 9.0, false, 2.4);
      drawMixedText(doc, note, lang, leftX + 16, ny, {
        width: contentW - 18,
        size: 9.0,
        color: COLORS.slate,
        lineGap: 2.4,
      });
      doc.y = ny + h + 6;
    });

    // ─── FILL TABLE OF CONTENTS (PAGE 2) ──────────────────────────
    doc.switchToPage(1);
    let ty = tocPlaceholderStartY;
    tocEntries.forEach((entry) => {
      if (ty > bottomLimit) return;
      doc.roundedRect(leftX, ty, contentW, 34, 4).fill(entry.num % 2 === 0 ? '#FFFFFF' : COLORS.bgLight);
      doc.roundedRect(leftX, ty, contentW, 34, 4).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
      doc.roundedRect(leftX + 8, ty + 7, 26, 20, 3).fill(COLORS.navy);
      doc.fillColor('#FFFFFF').font('latinBold').fontSize(9).text(String(entry.num).padStart(2, '0'), leftX + 8, ty + 12, { width: 26, align: 'center' });
      drawMixedText(doc, entry.title, lang, leftX + 44, ty + 10, {
        width: contentW - 108,
        size: 10,
        bold: true,
        color: COLORS.navy,
      });
      doc.fillColor(COLORS.teal).font('latinBold').fontSize(9.5).text(`${entry.page}`, leftX + contentW - 50, ty + 12, {
        width: 40,
        align: 'right',
      });
      ty += 42;
    });

    // ─── RUNNING HEADERS & FOOTERS (SKIP COVER) ───────────────────
    const headerLangLabel = lang === 'hi' ? 'Hindi Edition' : lang === 'gu' ? 'Gujarati Edition' : 'English Edition';
    const range = doc.bufferedPageRange();
    const totalPages = range.count;
    for (let i = 1; i < totalPages; i++) {
      doc.switchToPage(i);
      const savedBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      // Header bar
      doc.fillColor(COLORS.muted).font('latinBold').fontSize(7.5).text('TAQVION HMS  ·  OPERATING GUIDE v2.0', leftX, 26, { width: contentW * 0.6, lineBreak: false });
      doc.fillColor(COLORS.muted).font('latin').fontSize(7.5).text(headerLangLabel, leftX + contentW * 0.6, 26, { width: contentW * 0.4, align: 'right', lineBreak: false });
      doc.rect(leftX, 39, contentW, 0.7).fill(COLORS.border);

      // Footer bar
      doc.rect(leftX, pageH - 42, contentW, 0.7).fill(COLORS.border);
      doc.fillColor(COLORS.muted).font('latin').fontSize(7.5).text('Support: taqvion91@gmail.com  ·  20 December 2026', leftX, pageH - 34, { width: contentW * 0.65, lineBreak: false });
      doc.fillColor(COLORS.navy).font('latinBold').fontSize(7.5).text(`Page ${i + 1} of ${totalPages}`, leftX + contentW * 0.65, pageH - 34, { width: contentW * 0.35, align: 'right', lineBreak: false });
      doc.page.margins.bottom = savedBottom;
    }

    doc.end();
    stream.on('finish', () => {
      const size = fs.statSync(outPath).size;
      resolve({ path: outPath, pages: totalPages, bytes: size });
    });
    stream.on('error', reject);
  });
}

async function main() {
  const results = [];
  for (const data of [manualEn, manualHi, manualGu]) {
    const res = await generateManual(data);
    results.push(res);
    console.log(`Generated ${path.basename(res.path)}: ${res.pages} pages, ${(res.bytes / 1024).toFixed(1)} KB`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
