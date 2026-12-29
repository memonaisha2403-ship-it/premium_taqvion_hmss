import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, CameraOff, QrCode, Search, ShieldCheck } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { Patient } from '../../types/patient';
import { Button, Input, Modal } from '../ui';

interface PatientQrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onSelectPatient: (patient: Patient, source: 'qr_scan' | 'manual_search') => void;
}

interface BarcodeDetectorLike {
  detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
}

export function PatientQrScannerModal({
  open,
  onClose,
  onSelectPatient,
}: PatientQrScannerModalProps) {
  const { session } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [tokenInput, setTokenInput] = useState('');
  const [manualQuery, setManualQuery] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);

  const stopCamera = () => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    if (!open) {
      stopCamera();
      setTokenInput('');
      setManualQuery('');
      setErrorMsg(null);
      setCameraStatus(null);
    }
    return () => stopCamera();
  }, [open]);

  const manualMatches = useMemo(() => {
    if (!open || !session || !manualQuery.trim()) return [];
    try {
      return api.patients.search(session, manualQuery.trim()).slice(0, 6);
    } catch {
      return [];
    }
  }, [open, session, manualQuery]);

  if (!open || !session) return null;

  const verifyAndOpenToken = (raw: string) => {
    setErrorMsg(null);
    try {
      const { patient, card } = api.patientQr.lookupByQrToken(session, raw);
      stopCamera();
      pushToast({
        variant: 'success',
        title: `Verified ${patient.fullName}`,
        message: `UHID ${patient.uhid} · Smart ID v${card.cardVersion}`,
      });
      onSelectPatient(patient, 'qr_scan');
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to verify Smart Patient ID.';
      setErrorMsg(msg);
      pushToast({ variant: 'error', title: 'QR Verification Failed', message: msg });
    }
  };

  const startCameraScan = async () => {
    setErrorMsg(null);
    setCameraStatus(null);

    const detectorCtor = (
      window as unknown as {
        BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
      }
    ).BarcodeDetector;

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraStatus(
        'Camera access is unavailable in this browser. Use a USB QR scanner, paste the code, or search manually below.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      setCameraActive(true);

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      if (!detectorCtor) {
        setCameraStatus(
          'Live camera preview is active, but this browser does not support automatic QR decoding. Use a USB scanner, paste the TQID code, or search manually below.'
        );
        return;
      }

      const detector = new detectorCtor({ formats: ['qr_code'] });
      setCameraStatus('Point camera at the patient’s TAQVION Smart ID QR code.');
      scanTimerRef.current = window.setInterval(async () => {
        if (!videoRef.current || videoRef.current.readyState < 2) return;
        try {
          const codes = await detector.detect(videoRef.current);
          const value = codes.find((c) => c.rawValue)?.rawValue;
          if (value) {
            verifyAndOpenToken(value);
          }
        } catch {
          // ignore transient frame decode errors
        }
      }, 450);
    } catch {
      stopCamera();
      setCameraStatus(
        'Camera permission denied or device unavailable. Paste the QR code or use manual UHID search below.'
      );
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Scan TAQVION Smart Patient ID"
      subtitle="Authorized lookup via camera, USB scanner, QR token, or manual UHID fallback"
      maxWidthClass="max-w-2xl"
      footer={
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-5">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-[#020B2D]">
              <QrCode className="h-4 w-4 text-[#0F1D4A]" />
              QR Code Verification
            </div>
            {cameraActive ? (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<CameraOff className="h-3.5 w-3.5" />}
                onClick={stopCamera}
              >
                Stop Camera
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Camera className="h-3.5 w-3.5" />}
                onClick={startCameraScan}
              >
                Use Camera Scanner
              </Button>
            )}
          </div>

          {cameraActive && (
            <div className="overflow-hidden rounded-lg border border-[#020B2D] bg-[#020B2D]">
              <video ref={videoRef} playsInline muted className="w-full max-h-56 object-cover" />
            </div>
          )}

          {cameraStatus && (
            <p className="text-[11px] text-slate-600">{cameraStatus}</p>
          )}

          <form
            className="flex flex-col sm:flex-row gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (tokenInput.trim()) verifyAndOpenToken(tokenInput);
            }}
          >
            <div className="flex-1">
              <Input
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste or USB-scan QR payload (taqvion-id:TQID-...)"
                aria-label="Smart Patient ID QR token"
              />
            </div>
            <Button type="submit" variant="primary" disabled={!tokenInput.trim()}>
              Verify QR
            </Button>
          </form>

          {errorMsg && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Manual fallback */}
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-xs font-bold text-[#020B2D]">
            <Search className="h-4 w-4 text-slate-500" />
            Manual Search Fallback (UHID, Name, or Mobile)
          </div>
          <Input
            value={manualQuery}
            onChange={(e) => setManualQuery(e.target.value)}
            placeholder="Search patient by UHID, name, or 10-digit mobile..."
            aria-label="Manual patient search"
          />

          {manualQuery.trim() && (
            <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 max-h-52 overflow-y-auto">
              {manualMatches.length === 0 ? (
                <div className="p-3 text-xs text-slate-500">
                  No matching patient found in this hospital.
                </div>
              ) : (
                manualMatches.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      onSelectPatient(p, 'manual_search');
                      onClose();
                    }}
                    className="w-full px-4 py-2.5 text-left hover:bg-slate-50 flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div>
                      <div className="text-xs font-bold text-[#020B2D]">{p.fullName}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {p.uhid} · {p.ageYears}y / {p.sex}
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-[#0F1D4A]">Open 360 →</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] text-slate-500">
          <ShieldCheck className="h-4 w-4 text-[#0F1D4A] shrink-0" />
          <span>
            Every QR scan attempt (authorized, revoked, or cross-tenant) is recorded in the
            patient’s scan audit log.
          </span>
        </div>
      </div>
    </Modal>
  );
}
