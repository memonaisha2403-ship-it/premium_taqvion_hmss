import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Download, Printer, X } from 'lucide-react';
import { Button } from './Button';
import type { LetterheadConfig } from '../../types/tenant';

export type PrintPaperSize = 'a4' | 'a5' | 'thermal80';

interface PrintPreviewProps {
  open: boolean;
  onClose: () => void;
  title: string;
  letterhead?: LetterheadConfig;
  headerContactLine?: string;
  defaultPaperSize?: PrintPaperSize;
  showPaperSelector?: boolean;
  onBeforePrint?: () => void;
  onDownloadPdf?: () => void;
  downloadLabel?: string;
  children: ReactNode;
}

const PAGE_CSS: Record<PrintPaperSize, string> = {
  a4: '@page { size: A4 portrait; margin: 12mm; }',
  a5: '@page { size: A5 portrait; margin: 8mm; }',
  thermal80: '@page { size: 80mm auto; margin: 3mm; }',
};

const PAPER_LABELS: Record<PrintPaperSize, string> = {
  a4: 'A4',
  a5: 'A5',
  thermal80: '80mm Thermal',
};

export function PrintPreview({
  open,
  onClose,
  title,
  letterhead,
  headerContactLine,
  defaultPaperSize = 'a4',
  showPaperSelector = true,
  onBeforePrint,
  onDownloadPdf,
  downloadLabel = 'Download PDF',
  children,
}: PrintPreviewProps) {
  const [paperSize, setPaperSize] = useState<PrintPaperSize>(defaultPaperSize);

  useEffect(() => {
    setPaperSize(defaultPaperSize);
  }, [defaultPaperSize, open]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    document.body.classList.add('taqvion-printing');
    document.body.classList.remove('taqvion-paper-a4', 'taqvion-paper-a5', 'taqvion-paper-thermal80');
    document.body.classList.add(`taqvion-paper-${paperSize}`);

    let styleEl = document.getElementById('taqvion-page-size-style') as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'taqvion-page-size-style';
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = PAGE_CSS[paperSize];

    return () => {
      document.body.classList.remove(
        'taqvion-printing',
        'taqvion-paper-a4',
        'taqvion-paper-a5',
        'taqvion-paper-thermal80'
      );
      const existing = document.getElementById('taqvion-page-size-style');
      if (existing) existing.remove();
    };
  }, [open, paperSize]);

  if (!open || typeof document === 'undefined') return null;

  const handlePrint = () => {
    onBeforePrint?.();
    // Ensure page size class/style is applied right before print dialog opens
    window.requestAnimationFrame(() => {
      window.print();
    });
  };

  const cardWidthClass =
    paperSize === 'thermal80'
      ? 'max-w-[340px]'
      : paperSize === 'a5'
      ? 'max-w-xl'
      : 'max-w-3xl';

  return createPortal(
    <div
      className="taqvion-print-portal fixed inset-0 z-[100] flex items-center justify-center bg-[#020B2D]/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Print Preview: ${title}`}
    >
      <div
        className={`print-modal-card flex max-h-[92vh] w-full ${cardWidthClass} flex-col rounded-xl bg-white shadow-2xl overflow-hidden transition-all`}
      >
        <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 bg-slate-50">
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-[#020B2D] truncate">Print Preview — {title}</h2>
            <p className="text-[11px] text-slate-500">
              Only this document will print (sidebar, navigation &amp; dashboard are hidden automatically).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {showPaperSelector && (
              <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5" role="group" aria-label="Paper size">
                {(['a4', 'a5', 'thermal80'] as PrintPaperSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setPaperSize(sz)}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-md cursor-pointer transition-colors ${
                      paperSize === sz
                        ? 'bg-[#020B2D] text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {PAPER_LABELS[sz]}
                  </button>
                ))}
              </div>
            )}
            {onDownloadPdf && (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Download className="h-4 w-4" />}
                onClick={onDownloadPdf}
              >
                {downloadLabel}
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Printer className="h-4 w-4" />}
              onClick={handlePrint}
            >
              Print / Save PDF
            </Button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close print preview"
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-200 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div
          className={`print-only-container overflow-y-auto bg-white text-[#020B2D] ${
            paperSize === 'thermal80' ? 'p-3 text-[11px]' : paperSize === 'a5' ? 'p-5 text-xs' : 'p-6 sm:p-8'
          }`}
        >
          {letterhead && (
            <div
              className={`border-b-2 border-[#020B2D] ${
                paperSize === 'thermal80' ? 'pb-2 mb-3 text-center' : 'pb-4 mb-5 flex items-center justify-between gap-4'
              }`}
            >
              <div
                className={`flex items-center ${
                  paperSize === 'thermal80' ? 'flex-col gap-1 justify-center' : 'gap-4'
                }`}
              >
                {letterhead.logoDataUrl ? (
                  <img
                    src={letterhead.logoDataUrl}
                    alt="Hospital logo"
                    className={`${
                      paperSize === 'thermal80' ? 'h-9 w-9' : 'h-14 w-14'
                    } object-contain rounded border border-slate-200 bg-white p-1`}
                  />
                ) : (
                  <div
                    className={`flex items-center justify-center rounded bg-[#020B2D] text-[#12D9FF] font-bold ${
                      paperSize === 'thermal80' ? 'h-8 w-8 text-sm' : 'h-14 w-14 text-lg'
                    }`}
                  >
                    +
                  </div>
                )}
                <div>
                  <h1 className={`${paperSize === 'thermal80' ? 'text-sm' : 'text-lg'} font-bold text-[#020B2D]`}>
                    {letterhead.headerTitle}
                  </h1>
                  <p className={`${paperSize === 'thermal80' ? 'text-[10px]' : 'text-xs'} text-slate-600`}>
                    {letterhead.headerSubtitle}
                  </p>
                  <p className={`${paperSize === 'thermal80' ? 'text-[9px]' : 'text-[11px]'} font-mono text-slate-500 mt-0.5`}>
                    {letterhead.registrationLine}
                  </p>
                  {headerContactLine && (
                    <p className={`${paperSize === 'thermal80' ? 'text-[9px]' : 'text-[11px]'} text-slate-500 mt-0.5`}>
                      {headerContactLine}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          <div>{children}</div>

          {letterhead && (
            <div className={`border-t border-slate-300 pt-2.5 text-center text-slate-500 ${
              paperSize === 'thermal80' ? 'mt-4 text-[9px]' : 'mt-7 text-[11px]'
            }`}>
              {letterhead.footerLine}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
