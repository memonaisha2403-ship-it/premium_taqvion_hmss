import type { ReactNode } from 'react';
import { Printer, X } from 'lucide-react';
import { Button } from './Button';
import type { LetterheadConfig } from '../../types/tenant';

interface PrintPreviewProps {
  open: boolean;
  onClose: () => void;
  title: string;
  letterhead?: LetterheadConfig;
  onBeforePrint?: () => void;
  children: ReactNode;
}

export function PrintPreview({
  open,
  onClose,
  title,
  letterhead,
  onBeforePrint,
  children,
}: PrintPreviewProps) {
  if (!open) return null;

  const handlePrint = () => {
    onBeforePrint?.();
    window.print();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#020B2D]/60 p-4 print:static print:bg-white print:p-0"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col rounded-xl bg-white shadow-2xl print:max-h-none print:shadow-none">
        <div className="no-print flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-bold text-[#020B2D]">Print Preview — {title}</h2>
          <div className="flex items-center gap-2">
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
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="print-only-container overflow-y-auto p-6 sm:p-8 bg-white text-[#020B2D]">
          {letterhead && (
            <div className="border-b-2 border-[#020B2D] pb-4 mb-6 flex items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                {letterhead.logoDataUrl ? (
                  <img
                    src={letterhead.logoDataUrl}
                    alt="Hospital logo"
                    className="h-14 w-14 object-contain rounded border border-slate-200 bg-white p-1"
                  />
                ) : (
                  <div className="flex h-14 w-14 items-center justify-center rounded bg-[#020B2D] text-[#12D9FF] font-bold text-lg">
                    +
                  </div>
                )}
                <div>
                  <h1 className="text-lg font-bold text-[#020B2D]">{letterhead.headerTitle}</h1>
                  <p className="text-xs text-slate-600">{letterhead.headerSubtitle}</p>
                  <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                    {letterhead.registrationLine}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div>{children}</div>

          {letterhead && (
            <div className="mt-8 border-t border-slate-300 pt-3 text-center text-[11px] text-slate-500">
              {letterhead.footerLine}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
