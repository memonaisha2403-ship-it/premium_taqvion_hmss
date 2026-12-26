import { useRef, useState } from 'react';
import { ExternalLink, Video } from 'lucide-react';
import { Modal } from '../ui';
import { formatISTDateLabel, formatISTSlotTime } from '../../utils/format';
import { BuiltInVideoRoom } from './BuiltInVideoRoom';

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
  teleconsultId?: string;
  hospitalId?: string;
  publicToken?: string;
  roomCode?: string;
  scheduledDate?: string;
  slotTime?: string;
  sessionStatus?: string;
  waitingMessage?: string;
  onEndConsultation?: () => void;
  onRejoin?: () => void;
}

function isGoogleMeetProvider(url: string, provider: string): boolean {
  if (provider === 'google_meet_manual' || provider === 'google_meet') return true;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname.includes('meet.google.com');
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
  teleconsultId,
  hospitalId,
  publicToken,
  roomCode,
  scheduledDate,
  slotTime,
  onEndConsultation,
}: VideoConsultModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [fullscreen, setFullscreen] = useState(false);

  if (!open) return null;

  const isGoogleMeet = isGoogleMeetProvider(meetingUrl, provider);
  const canUseBuiltInRoom = !isGoogleMeet && Boolean(publicToken || teleconsultId || appointmentId);
  const safeExternalUrl = /^https:\/\//i.test(meetingUrl) ? meetingUrl : '#';

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
        setFullscreen(true);
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
        setFullscreen(false);
      } else {
        setFullscreen((prev) => !prev);
      }
    } catch {
      setFullscreen((prev) => !prev);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        role === 'doctor'
          ? `Video Consultation — ${counterpartyName}`
          : `Online Consultation — ${counterpartyName}`
      }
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
        {canUseBuiltInRoom ? (
          <BuiltInVideoRoom
            role={role}
            participantName={participantName}
            counterpartyName={counterpartyName}
            teleconsultId={teleconsultId || appointmentId}
            hospitalId={hospitalId}
            publicToken={publicToken}
            externalFallbackUrl={safeExternalUrl !== '#' ? safeExternalUrl : undefined}
            fullscreen={fullscreen}
            onToggleFullscreen={() => void toggleFullscreen()}
            onLeave={onClose}
            onEndConsultation={role === 'doctor' ? onEndConsultation : undefined}
          />
        ) : (
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-6 text-center space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#020B2D] text-[#12D9FF]">
              <Video className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-bold text-[#020B2D]">Your video room is ready</h3>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                Click the button below to join your {isGoogleMeet ? 'Google Meet' : 'video'} consultation. Keep your camera and microphone ready.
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
          {canUseBuiltInRoom
            ? 'Direct peer-to-peer encrypted video inside HMS — no login or download required. Both doctor and patient connect in this same room.'
            : 'Both doctor and patient join this same appointment room. Return here after the call to complete or follow up.'}
        </p>
      </div>
    </Modal>
  );
}
