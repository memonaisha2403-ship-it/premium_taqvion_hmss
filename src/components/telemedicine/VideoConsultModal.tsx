import { useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Maximize2,
  Minimize2,
  PhoneOff,
  RefreshCw,
  Video,
} from 'lucide-react';
import { Button, Modal, StatusChip } from '../ui';
import { formatISTDateLabel, formatISTSlotTime } from '../../utils/format';

export interface VideoConsultModalProps {
  open: boolean;
  onClose: () => void;
  role: 'doctor' | 'patient';
  provider: string;
  meetingUrl: string;
  participantName: string;
  counterpartyName: string;
  departmentName?: string;
  appointmentId: string;
  roomCode?: string;
  scheduledDate?: string;
  slotTime?: string;
  sessionStatus?: string;
  waitingMessage?: string;
  onEndConsultation?: () => void;
  onRejoin?: () => void;
}

function isEmbeddableJitsiUrl(url: string, provider: string): boolean {
  if (provider === 'jitsi' || provider === 'webrtc_ready') return true;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname.includes('jit.si') || u.hostname.includes('8x8.vc'));
  } catch {
    return false;
  }
}

export function VideoConsultModal({
  open,
  onClose,
  role,
  provider,
  meetingUrl,
  participantName,
  counterpartyName,
  departmentName,
  appointmentId,
  roomCode,
  scheduledDate,
  slotTime,
  sessionStatus,
  waitingMessage,
  onEndConsultation,
  onRejoin,
}: VideoConsultModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [fullscreen, setFullscreen] = useState(false);

  if (!open) return null;

  const isJitsi = isEmbeddableJitsiUrl(meetingUrl, provider);
  const isWaitingForOther =
    sessionStatus !== 'in_consultation' &&
    sessionStatus !== 'completed';

  const safeExternalUrl = /^https:\/\//i.test(meetingUrl) ? meetingUrl : '#';

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
        setFullscreen(true);
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
        setFullscreen(false);
      }
    } catch {
      // Fallback to enlarged layout state
      setFullscreen((prev) => !prev);
    }
  };

  // Pass participant display name safely via Jitsi URL hash fragment without altering room ID
  const embedSrc = (() => {
    if (!isJitsi || safeExternalUrl === '#') return '';
    try {
      const [base, hash = ''] = safeExternalUrl.split('#');
      const params = new URLSearchParams(hash);
      if (participantName.trim()) {
        params.set('userInfo.displayName', JSON.stringify(participantName.trim().slice(0, 60)));
      }
      if (!params.has('config.prejoinPageEnabled')) {
        params.set('config.prejoinPageEnabled', 'false');
      }
      return `${base}#${params.toString()}`;
    } catch {
      return safeExternalUrl;
    }
  })();

  const defaultWaitingLabel =
    role === 'doctor' ? 'Waiting for patient to join' : 'Waiting for doctor to join';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={role === 'doctor' ? `Video Consultation — ${counterpartyName}` : `Online Consultation — ${counterpartyName}`}
      subtitle={[
        departmentName,
        appointmentId ? `ID: ${appointmentId}` : '',
        roomCode && roomCode !== appointmentId ? roomCode : '',
        scheduledDate ? formatISTDateLabel(scheduledDate) : '',
        slotTime ? formatISTSlotTime(slotTime) : '',
      ]
        .filter(Boolean)
        .join(' · ')}
      maxWidthClass={fullscreen ? 'max-w-[98vw]' : 'max-w-5xl'}
    >
      <div ref={containerRef} className="space-y-3 bg-white">
        {/* Status & Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {isWaitingForOther ? (
              <StatusChip
                tone="amber"
                label={waitingMessage || defaultWaitingLabel}
              />
            ) : (
              <StatusChip tone="green" label="In Consultation" />
            )}
            <span className="inline-flex items-center gap-1 text-slate-600">
              {isWaitingForOther ? (
                <Clock className="h-3.5 w-3.5 text-amber-600" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              )}
              {isJitsi ? 'Secure Video Room (No Download Needed)' : 'Google Meet'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {isJitsi && (
              <Button
                variant="outline"
                size="sm"
                leftIcon={fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                onClick={() => void toggleFullscreen()}
              >
                {fullscreen ? 'Exit Full Screen' : 'Full Screen'}
              </Button>
            )}
            {onRejoin && (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                onClick={onRejoin}
              >
                Reconnect
              </Button>
            )}
            {safeExternalUrl !== '#' && (
              <a
                href={safeExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#020B2D] hover:bg-slate-100"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open in New Tab
              </a>
            )}
            <Button
              variant="outline"
              size="sm"
              leftIcon={<PhoneOff className="h-3.5 w-3.5" />}
              onClick={onClose}
            >
              Leave
            </Button>
            {role === 'doctor' && onEndConsultation && sessionStatus !== 'completed' && (
              <Button variant="primary" size="sm" onClick={onEndConsultation}>
                End Consultation
              </Button>
            )}
          </div>
        </div>

        {/* Embedded Video Stage (Jitsi) OR External Launch Card (Google Meet) */}
        {isJitsi && embedSrc ? (
          <div className="overflow-hidden rounded-xl border border-slate-300 bg-[#020B2D]">
            <iframe
              key={embedSrc}
              src={embedSrc}
              title={`Video consultation room ${roomCode || appointmentId}`}
              allow="camera; microphone; fullscreen; display-capture; autoplay; clipboard-write"
              allowFullScreen
              className={`w-full border-0 ${fullscreen ? 'h-[80vh]' : 'h-[520px] sm:h-[580px]'}`}
            />
          </div>
        ) : (
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-6 text-center space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#020B2D] text-[#12D9FF]">
              <Video className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-bold text-[#020B2D]">Your video room is ready</h3>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                Click the button below to join your Google Meet consultation. Keep your camera and microphone ready.
              </p>
            </div>
            <div className="flex justify-center">
              <a
                href={safeExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-xl bg-[#020B2D] px-5 py-3 text-sm font-bold text-white hover:bg-[#0b1b54]"
              >
                <Video className="h-4 w-4" />
                Join Video Consultation
                <ExternalLink className="h-4 w-4" />
              </a>
            </div>
          </div>
        )}

        <p className="text-[11px] text-slate-500 text-center">
          {isJitsi
            ? 'Use the controls inside the video window for camera on/off and microphone mute/unmute. If disconnected, click Reconnect to rejoin the exact same room.'
            : 'Both doctor and patient join this same appointment room. Return here after the call to complete or follow up.'}
        </p>
      </div>
    </Modal>
  );
}
