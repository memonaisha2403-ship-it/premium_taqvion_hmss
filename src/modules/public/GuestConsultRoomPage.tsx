import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FlipHorizontal2,
  Lock,
  Mic,
  MicOff,
  RefreshCw,
  ShieldCheck,
  Users,
  Video,
  Volume2,
} from 'lucide-react';
import { integrationsClient } from '../../api/integrationsClient';
import { isSafeImageUrl } from '../../components/common/HospitalBrandMark';
import { Button, Input, StatusChip } from '../../components/ui';
import { BuiltInVideoRoom } from '../../components/telemedicine/BuiltInVideoRoom';

type GuestSessionData = Awaited<ReturnType<typeof integrationsClient.getGuestSession>>;
type DirectConsultInfo = Awaited<ReturnType<typeof integrationsClient.getConsultJoinInfo>>;

function providerDisplayName(provider?: string): string {
  if (provider === 'jitsi') return 'Jitsi Meet';
  if (provider === 'manual') return 'Verified Video Link';
  if (provider === 'google_meet' || provider === 'google_meet_manual') return 'Google Meet';
  return 'Video Consultation';
}

function getDirectErrorPresentation(code: string | null, hospitalName?: string): {
  title: string;
  guidance: string;
  tone: 'amber' | 'red';
} {
  const hosp = hospitalName || 'the hospital';
  switch (code) {
    case 'CONSULT_TOO_EARLY':
      return {
        title: 'Consultation Not Open Yet',
        guidance: `Your appointment link is valid and will automatically unlock 24 hours before your scheduled time. Please reopen this same link closer to your consultation.`,
        tone: 'amber',
      };
    case 'OUTSIDE_CONSULT_WINDOW':
      return {
        title: 'Joining Window Ended',
        guidance: `The scheduled joining window for this consultation has passed. Please contact ${hosp} reception to reschedule or request a new link.`,
        tone: 'amber',
      };
    case 'TOKEN_EXPIRED':
      return {
        title: 'Consultation Link Expired',
        guidance: `For security, this link has expired. Please contact ${hosp} reception to receive an updated consultation link.`,
        tone: 'red',
      };
    case 'TOKEN_REVOKED':
      return {
        title: 'Consultation Link Replaced or Cancelled',
        guidance: `This link is no longer active because the appointment was cancelled or a newer link was issued. Please check your latest WhatsApp message or contact ${hosp} reception.`,
        tone: 'red',
      };
    case 'SESSION_CLOSED':
    case 'APPOINTMENT_CLOSED':
      return {
        title: 'Consultation Already Completed or Cancelled',
        guidance: `This appointment has been closed and can no longer be joined. Please book a new appointment or contact ${hosp} reception for follow-up.`,
        tone: 'red',
      };
    case 'INVALID_JOIN_TOKEN':
      return {
        title: 'Invalid Consultation Link',
        guidance: `This link could not be verified. Please make sure you opened the complete link sent by ${hosp} or request a new link from reception.`,
        tone: 'red',
      };
    case 'DOCTOR_MEETING_UNAVAILABLE':
    case 'DOCTOR_MEETING_NOT_CONFIGURED':
    case 'DOCTOR_MEETING_DISABLED':
      return {
        title: 'Doctor Google Meet Link Not Configured',
        guidance: `The assigned doctor's video consultation link is currently unavailable. Please contact ${hosp} reception so they can configure or re-enable the doctor's link.`,
        tone: 'amber',
      };
    case 'FORBIDDEN':
    case 'UNAUTHORIZED':
      return {
        title: 'Access Not Authorized',
        guidance: `You do not have permission to open this consultation room. Please contact ${hosp} reception for assistance.`,
        tone: 'red',
      };
    default:
      return {
        title: 'Consultation Link Unavailable',
        guidance: `This consultation link is currently unavailable. Please contact ${hosp} reception for assistance.`,
        tone: 'red',
      };
  }
}

export function GuestConsultRoomPage() {
  const { token: paramToken = '' } = useParams();
  const [searchParams] = useSearchParams();
  const queryToken = searchParams.get('token')?.trim() || '';
  const inviteToken = paramToken || queryToken;
  const location = useLocation();
  const isDirectConsultRoute =
    location.pathname.startsWith('/teleconsult/patient/') ||
    location.pathname.startsWith('/consult/join/') ||
    location.pathname.startsWith('/consultation/join');

  // Direct opaque appointment join gateway state (/teleconsult/patient/:token, /consult/join/:token)
  const [mode, setMode] = useState<'loading' | 'direct' | 'guest_otp' | 'error'>(
    isDirectConsultRoute ? 'loading' : 'guest_otp'
  );
  const [directInfo, setDirectInfo] = useState<DirectConsultInfo | null>(null);
  const [directError, setDirectError] = useState<string | null>(null);
  const [directErrorCode, setDirectErrorCode] = useState<string | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [viewerName, setViewerName] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockedUrl, setUnlockedUrl] = useState<string | null>(null);
  const [waitingGate, setWaitingGate] = useState<{ reason?: string; message?: string } | null>(null);
  const [callState, setCallState] = useState<'waiting' | 'connected' | 'ended'>('waiting');
  const [copiedLink, setCopiedLink] = useState(false);
  const localConsentAcceptedRef = useRef(false);

  // Pre-call Camera & Mic Preview state
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewStreamRef = useRef<MediaStream | null>(null);
  const [previewActive, setPreviewActive] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedSpeaker, setSelectedSpeaker] = useState('');

  // Guest invite OTP + doctor approval flow (/guest-consult/:token)
  const [guestName, setGuestName] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpMessage, setOtpMessage] = useState<string | null>(null);
  const [otpRequested, setOtpRequested] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Guest session token kept strictly in JS memory (never localStorage!)
  const [guestToken, setGuestToken] = useState<string | null>(null);
  const [sessionData, setSessionData] = useState<GuestSessionData | null>(null);

  const stopPreview = () => {
    if (previewStreamRef.current) {
      previewStreamRef.current.getTracks().forEach((t) => t.stop());
      previewStreamRef.current = null;
    }
    if (previewVideoRef.current) {
      previewVideoRef.current.srcObject = null;
    }
    setPreviewActive(false);
  };

  useEffect(() => {
    return () => {
      stopPreview();
    };
  }, []);

  const loadAudioOutputs = async () => {
    try {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      const speakers = devices.filter((d) => d.kind === 'audiooutput');
      setAudioOutputs(speakers);
      if (!selectedSpeaker && speakers[0]?.deviceId) {
        setSelectedSpeaker(speakers[0].deviceId);
      }
    } catch {
      // Browser may hide device list until permissions granted
    }
  };

  const startPreview = async (modeOverride?: 'user' | 'environment') => {
    const nextFacing = modeOverride ?? facingMode;
    setPreviewError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setPreviewError('Camera and microphone preview is not supported in this browser. You can still join the video link directly.');
      return;
    }
    setPreviewBusy(true);
    stopPreview();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: nextFacing },
        audio: true,
      });
      previewStreamRef.current = stream;
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = stream;
        await previewVideoRef.current.play().catch(() => {});
      }
      stream.getAudioTracks().forEach((t) => {
        t.enabled = !micMuted;
      });
      stream.getVideoTracks().forEach((t) => {
        t.enabled = !camOff;
      });
      setFacingMode(nextFacing);
      setPreviewActive(true);
      void loadAudioOutputs();
    } catch (err) {
      const msg =
        err instanceof Error && /Permission|NotAllowed/i.test(err.name + err.message)
          ? 'Camera or microphone permission was denied. Please allow access in your browser settings before joining.'
          : err instanceof Error
            ? err.message
            : 'Unable to access camera or microphone.';
      setPreviewError(msg);
      setPreviewActive(false);
    } finally {
      setPreviewBusy(false);
    }
  };

  const toggleMic = () => {
    const nextMuted = !micMuted;
    setMicMuted(nextMuted);
    previewStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
  };

  const toggleCam = () => {
    const nextOff = !camOff;
    setCamOff(nextOff);
    previewStreamRef.current?.getVideoTracks().forEach((t) => {
      t.enabled = !nextOff;
    });
  };

  const handleFlipCamera = () => {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    if (previewActive) {
      void startPreview(nextFacing);
    } else {
      setFacingMode(nextFacing);
    }
  };

  const handleSpeakerChange = async (deviceId: string) => {
    setSelectedSpeaker(deviceId);
    const el = previewVideoRef.current as (HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (el && typeof el.setSinkId === 'function' && deviceId) {
      try {
        await el.setSinkId(deviceId);
      } catch {
        // Ignore browsers rejecting setSinkId on default output
      }
    }
  };

  const refreshDirectInfo = (cancelledRef?: { cancelled: boolean }) => {
    if (!inviteToken) return;
    integrationsClient
      .getConsultJoinInfo(inviteToken)
      .then((info) => {
        if (cancelledRef?.cancelled) return;
        setDirectInfo(info);
        if (info.patientName && !viewerName) {
          setViewerName(info.patientName);
        }
        if (info.consultationEnded) {
          setCallState('ended');
          setUnlockedUrl(null);
          setWaitingGate(null);
        } else if (
          info.meetingReadyToJoin &&
          (info.consentAccepted || localConsentAcceptedRef.current) &&
          !unlockedUrl &&
          info.provider === 'google_meet_manual'
        ) {
          // Automatically unlock once the doctor starts this specific consultation
          void integrationsClient
            .acceptConsultJoinConsent({
              token: inviteToken,
              consentAccepted: true,
              viewerName: viewerName.trim() || info.patientName || undefined,
            })
            .then((res) => {
              if (cancelledRef?.cancelled) return;
              if (res.meetingUrl && res.meetingReleased !== false) {
                setUnlockedUrl(res.meetingUrl);
                setWaitingGate(null);
                setCallState('connected');
              } else {
                setWaitingGate({ reason: res.waitingReason, message: res.message });
                setCallState('waiting');
              }
            })
            .catch(() => {});
        } else if (info.doctorJoined || !info.waitingForDoctor) {
          setCallState((prev) => (prev === 'ended' ? 'ended' : 'connected'));
        }
        setMode('direct');
      })
      .catch((err) => {
        if (cancelledRef?.cancelled) return;
        const status = (err as { status?: number })?.status;
        const code = (err as { code?: string })?.code || null;
        const isPatientDirectPath =
          location.pathname.startsWith('/teleconsult/patient/') ||
          location.pathname.startsWith('/consult/join/');
        if (status === 404 && !isPatientDirectPath) {
          setMode('guest_otp');
        } else {
          setDirectErrorCode(code || (status === 404 ? 'INVALID_JOIN_TOKEN' : null));
          setDirectError(err instanceof Error ? err.message : 'This consultation link is no longer active.');
          setMode('error');
        }
      });
  };

  useEffect(() => {
    if (!isDirectConsultRoute || !inviteToken) {
      setMode('guest_otp');
      return;
    }
    const cancelledRef = { cancelled: false };
    setMode('loading');
    setDirectError(null);
    setDirectErrorCode(null);
    refreshDirectInfo(cancelledRef);
    const poll = window.setInterval(() => refreshDirectInfo(cancelledRef), 5000);
    return () => {
      cancelledRef.cancelled = true;
      window.clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inviteToken, isDirectConsultRoute]);

  const loadSession = (tok: string) => {
    integrationsClient
      .getGuestSession(tok)
      .then((d) => {
        setSessionData(d);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load waiting room status.'));
  };

  useEffect(() => {
    if (!guestToken) return;
    loadSession(guestToken);
    const id = setInterval(() => loadSession(guestToken), 10000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guestToken]);

  const handleAcceptDirectConsent = async (e: FormEvent) => {
    e.preventDefault();
    if (!consentChecked) {
      setDirectError('Please accept the informed consent before joining.');
      return;
    }
    setUnlocking(true);
    setDirectError(null);
    try {
      localConsentAcceptedRef.current = true;
      const res = await integrationsClient.acceptConsultJoinConsent({
        token: inviteToken,
        consentAccepted: true,
        viewerName: viewerName.trim() || directInfo?.patientName || undefined,
      });
      if (res.meetingUrl && res.meetingReleased !== false) {
        setUnlockedUrl(res.meetingUrl);
        setWaitingGate(null);
        if (directInfo?.consultationEnded) {
          setCallState('ended');
        } else if (directInfo?.doctorJoined || directInfo?.provider === 'google_meet_manual') {
          setCallState('connected');
        } else {
          setCallState('waiting');
        }
      } else {
        setUnlockedUrl(null);
        setWaitingGate({
          reason: res.waitingReason || directInfo?.waitingReason || 'waiting_for_doctor',
          message:
            res.message ||
            'Please remain in the HMS Virtual Waiting Room. The consultation link will appear automatically when your doctor starts your consultation.',
        });
        setCallState('waiting');
      }
    } catch (err) {
      const code = (err as { code?: string })?.code || null;
      if (code) setDirectErrorCode(code);
      setDirectError(err instanceof Error ? err.message : 'Unable to unlock video consultation link.');
    } finally {
      setUnlocking(false);
    }
  };

  const handleRequestOtp = async () => {
    setSendingOtp(true);
    setError(null);
    setOtpMessage(null);
    try {
      const res = await integrationsClient.requestGuestOtp(inviteToken);
      setOtpRequested(true);
      setOtpMessage(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not request verification code.');
    } finally {
      setSendingOtp(false);
    }
  };

  const handleVerify = async (e: FormEvent) => {
    e.preventDefault();
    setVerifying(true);
    setError(null);
    try {
      const res = await integrationsClient.verifyGuestOtp({
        inviteToken,
        guestName: guestName.trim(),
        otpCode: otpCode.trim(),
      });
      setGuestToken(res.guestToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  const activeHospital = directInfo?.hospital || sessionData?.hospital;
  const logoUrl = isSafeImageUrl(activeHospital?.logoDataUrl) ? activeHospital?.logoDataUrl : undefined;
  const statusChipTone = directInfo?.consultationEnded
    ? 'neutral'
    : directInfo?.doctorJoined || !directInfo?.waitingForDoctor
      ? 'green'
      : 'amber';
  const statusChipLabel = directInfo?.consultationEnded
    ? 'Consultation Ended'
    : directInfo?.doctorJoined || !directInfo?.waitingForDoctor
      ? 'Doctor Ready / Connected'
      : 'Waiting for Doctor';

  return (
    <div className="min-h-screen bg-[#020B2D] text-white flex flex-col">
      <header className="border-b border-white/10 px-4 py-4">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {logoUrl ? (
              <img src={logoUrl} alt={activeHospital?.name || 'Hospital'} className="h-9 w-9 rounded-lg bg-white p-1 object-contain" />
            ) : (
              <div className="h-9 w-9 rounded-lg bg-[#12D9FF]/20 text-[#12D9FF] font-bold flex items-center justify-center">
                <Video className="h-4 w-4" />
              </div>
            )}
            <div>
              <div className="text-sm font-bold">{activeHospital?.name || 'Secure Video Consultation Gateway'}</div>
              <div className="text-[11px] text-white/65">No login or email required · Consent-protected private room</div>
            </div>
          </div>
          <Link to="/book" className="text-xs text-white/70 hover:text-white">
            Book New Visit
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4">
        {mode === 'loading' && (
          <div className="text-xs text-white/80">Validating secure consultation link...</div>
        )}

        {mode === 'error' && (() => {
          const errView = getDirectErrorPresentation(directErrorCode, activeHospital?.name);
          return (
            <div className="w-full max-w-md rounded-2xl bg-white text-[#020B2D] p-6 shadow-2xl space-y-4">
              <div className={`flex items-center gap-2.5 ${errView.tone === 'amber' ? 'text-amber-700' : 'text-red-700'}`}>
                {errView.tone === 'amber' ? (
                  <Clock className="h-6 w-6 shrink-0" />
                ) : (
                  <AlertTriangle className="h-6 w-6 shrink-0" />
                )}
                <h1 className="text-base font-bold">{errView.title}</h1>
              </div>
              {directError && <p className="text-xs text-slate-700">{directError}</p>}
              <p className="text-[11px] text-slate-500">{errView.guidance}</p>
              <Link to="/book" className="inline-flex items-center justify-center rounded-lg bg-[#020B2D] px-4 py-2 text-xs font-semibold text-white">
                Book New Appointment
              </Link>
            </div>
          );
        })()}

        {mode === 'direct' && directInfo && (
          <div className="w-full max-w-2xl rounded-2xl bg-white text-[#020B2D] p-5 sm:p-6 shadow-2xl space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-emerald-700">
                  {directInfo.patientName ? `Welcome, ${directInfo.patientName}` : 'Welcome to your online consultation'}
                </div>
                <h1 className="text-lg font-bold mt-0.5">{directInfo.doctorName}</h1>
                <div className="text-xs text-slate-600">
                  {directInfo.departmentName} · {directInfo.appointmentDate} · {directInfo.slotTime}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  Appointment Ref: {directInfo.appointmentCode}
                  {directInfo.appointmentStatus ? ` · Status: ${directInfo.appointmentStatus.replace('_', ' ')}` : ''}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1.5">
                <StatusChip tone={statusChipTone} label={statusChipLabel} />
                <div className="flex items-center gap-1.5">
                  <StatusChip tone="blue" label={providerDisplayName(directInfo.provider)} />
                  <StatusChip tone="neutral" label="Recording OFF" />
                </div>
              </div>
            </div>

            {directInfo.consultationEnded && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700 space-y-1">
                <div className="font-bold text-[#020B2D]">This consultation has ended</div>
                <p>Thank you for visiting {activeHospital?.name || 'our hospital'}. Please contact reception for follow-up appointments or prescriptions.</p>
              </div>
            )}

            {/* Pre-call Camera, Mic & Speaker Preview */}
            {!directInfo.consultationEnded && (
              <div className="rounded-xl border border-slate-200 bg-slate-950 text-white overflow-hidden">
                <div className="relative aspect-video bg-slate-900 flex items-center justify-center">
                  <video
                    ref={previewVideoRef}
                    muted
                    playsInline
                    className={`w-full h-full object-cover ${previewActive && !camOff ? 'block' : 'hidden'} ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
                  />
                  {(!previewActive || camOff) && (
                    <div className="text-center px-4 space-y-2">
                      <div className="mx-auto h-12 w-12 rounded-full bg-white/10 flex items-center justify-center">
                        {camOff ? <CameraOff className="h-6 w-6 text-white/70" /> : <Camera className="h-6 w-6 text-[#12D9FF]" />}
                      </div>
                      <div className="text-xs text-white/80">
                        {camOff
                          ? 'Camera is turned off for preview'
                          : 'Test your camera and microphone before joining the doctor'}
                      </div>
                    </div>
                  )}
                  {previewActive && (
                    <div className="absolute bottom-2.5 left-2.5 rounded-full bg-black/60 px-2.5 py-1 text-[10px] font-semibold flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-emerald-400" />
                      {micMuted ? 'Mic muted' : 'Mic active'} · {camOff ? 'Camera off' : facingMode === 'user' ? 'Front camera' : 'Rear camera'}
                    </div>
                  )}
                </div>
                <div className="bg-slate-900 border-t border-white/10 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!previewActive ? (
                      <button
                        type="button"
                        disabled={previewBusy}
                        onClick={() => void startPreview()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#12D9FF] text-[#020B2D] px-3 py-1.5 text-xs font-bold hover:bg-[#3ee2ff] disabled:opacity-60 cursor-pointer"
                      >
                        <Camera className="h-3.5 w-3.5" />
                        {previewBusy ? 'Checking...' : 'Test Camera & Mic'}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={toggleMic}
                          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                            micMuted ? 'bg-red-600 text-white' : 'bg-white/10 hover:bg-white/20 text-white'
                          }`}
                        >
                          {micMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                          {micMuted ? 'Unmute' : 'Mute'}
                        </button>
                        <button
                          type="button"
                          onClick={toggleCam}
                          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                            camOff ? 'bg-red-600 text-white' : 'bg-white/10 hover:bg-white/20 text-white'
                          }`}
                        >
                          {camOff ? <CameraOff className="h-3.5 w-3.5" /> : <Camera className="h-3.5 w-3.5" />}
                          {camOff ? 'Turn Cam On' : 'Turn Cam Off'}
                        </button>
                        <button
                          type="button"
                          onClick={handleFlipCamera}
                          className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
                          title="Switch front / rear camera"
                        >
                          <FlipHorizontal2 className="h-3.5 w-3.5" />
                          Flip
                        </button>
                        <button
                          type="button"
                          onClick={stopPreview}
                          className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1.5 text-xs text-white/80 cursor-pointer"
                        >
                          Stop Preview
                        </button>
                      </>
                    )}
                  </div>
                  {audioOutputs.length > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-white/80">
                      <Volume2 className="h-3.5 w-3.5 text-[#12D9FF]" />
                      <select
                        value={selectedSpeaker}
                        onChange={(e) => void handleSpeakerChange(e.target.value)}
                        className="rounded bg-slate-800 border border-white/15 px-2 py-1 text-[11px] text-white max-w-[160px]"
                      >
                        {audioOutputs.map((spk, idx) => (
                          <option key={spk.deviceId || idx} value={spk.deviceId}>
                            {spk.label || `Speaker ${idx + 1}`}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                {previewError && (
                  <div className="bg-amber-950/80 border-t border-amber-500/30 px-3 py-2 text-[11px] text-amber-100">
                    {previewError}
                  </div>
                )}
              </div>
            )}

            {directError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{directError}</div>
            )}

            {!directInfo.consultationEnded && (!unlockedUrl && !waitingGate ? (
              <form onSubmit={handleAcceptDirectConsent} className="space-y-4">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs text-slate-700">
                  <div className="font-bold text-[#020B2D] flex items-center gap-1.5">
                    <ShieldCheck className="h-4 w-4 text-emerald-700" />
                    Pre-Consultation Informed Consent
                  </div>
                  <p>
                    I understand this is a remote video consultation via <strong>{providerDisplayName(directInfo.provider)}</strong>. Recording is disabled by default and requires explicit hospital and patient consent. For medical emergencies, please visit the nearest emergency department immediately.
                  </p>
                  {directInfo.provider === 'google_meet_manual' && (
                    <p className="text-[11px] text-slate-600">
                      After consenting, you will wait inside the HMS Virtual Waiting Room until your assigned doctor admits you. Final room admission inside Google Meet is controlled by Google Meet&apos;s own host settings.
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Your Display Name (optional, no email needed)</label>
                  <Input
                    value={viewerName}
                    onChange={(e) => setViewerName(e.target.value)}
                    placeholder={directInfo.patientName || 'Patient or attendee name'}
                  />
                </div>

                <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={consentChecked}
                    onChange={(e) => setConsentChecked(e.target.checked)}
                    className="h-4 w-4 mt-0.5 rounded border-slate-300"
                  />
                  <span>I have read and accept the telemedicine informed consent for this appointment.</span>
                </label>

                <Button type="submit" variant="primary" className="w-full" isLoading={unlocking} leftIcon={<Video className="h-4 w-4" />}>
                  {directInfo.meetingReadyToJoin && (directInfo.provider === 'google_meet_manual' || directInfo.provider === 'google_meet')
                    ? 'Accept Consent & Join Google Meet'
                    : 'Accept Consent & Join Waiting Room'}
                </Button>
              </form>
            ) : !unlockedUrl && waitingGate ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3 text-xs text-amber-950">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold flex items-center gap-1.5 text-sm">
                    <Clock className="h-4 w-4 text-amber-700" />
                    {waitingGate.reason === 'previous_consultation_active'
                      ? 'Doctor is Finishing Previous Consultation'
                      : waitingGate.reason === 'doctor_link_unavailable'
                        ? 'Video Room Pending Setup'
                        : 'Waiting for Doctor'}
                  </div>
                  <StatusChip tone="amber" label="HMS Waiting Room" />
                </div>
                <p>
                  {waitingGate.reason === 'waiting_for_doctor' || !waitingGate.reason
                    ? directInfo?.provider === 'google_meet_manual'
                      ? 'Please keep this page open. Your Join Google Meet button will enable automatically when your assigned doctor starts the consultation.'
                      : 'Please keep this page open. Your Join Video Consultation button will enable automatically when ready.'
                    : waitingGate.message}
                </p>
                <p className="text-[11px] text-amber-900/80">
                  This screen refreshes automatically every 5 seconds. No meeting link is exposed before admission.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                    onClick={() => refreshDirectInfo()}
                  >
                    Check Admission Status
                  </Button>
                </div>
              </div>
            ) : directInfo.provider !== 'google_meet_manual' && directInfo.provider !== 'google_meet' ? (
              <div className="space-y-3">
                <BuiltInVideoRoom
                  role="patient"
                  participantName={viewerName.trim() || directInfo.patientName || 'Patient'}
                  counterpartyName={directInfo.doctorName}
                  publicToken={inviteToken}
                  externalFallbackUrl={unlockedUrl || undefined}
                />
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                    onClick={() => refreshDirectInfo()}
                  >
                    Refresh Status
                  </Button>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-3 text-xs text-emerald-950">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold flex items-center gap-1.5 text-sm">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                    {callState === 'connected' ? 'Your doctor is ready.' : 'Waiting Room Ready — You May Enter the Call'}
                  </div>
                  <StatusChip
                    tone={callState === 'connected' ? 'green' : 'amber'}
                    label={callState === 'connected' ? 'Doctor Ready' : 'Waiting for Doctor'}
                  />
                </div>
                <p>
                  Click below to enter the private <strong>{providerDisplayName(directInfo.provider)}</strong> room.
                  {directInfo.provider === 'google_meet_manual'
                    ? ' If Google Meet displays "Ask to join", wait briefly for your doctor to admit you inside Google Meet.'
                    : ' Both you and your doctor join this exact appointment-specific room.'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={unlockedUrl || '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      stopPreview();
                      setCallState('connected');
                    }}
                    className="inline-flex flex-1 min-w-[200px] items-center justify-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 px-4 py-3 text-sm font-bold text-white transition-colors"
                  >
                    <Video className="h-4 w-4" />
                    {directInfo.provider === 'google_meet_manual' || directInfo.provider === 'google_meet'
                      ? 'Join Google Meet'
                      : `Join ${providerDisplayName(directInfo.provider)} Consultation`}
                    <ExternalLink className="h-4 w-4" />
                  </a>
                  {unlockedUrl && (
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<Copy className="h-3.5 w-3.5" />}
                      onClick={() => {
                        void navigator.clipboard?.writeText(unlockedUrl);
                        setCopiedLink(true);
                        window.setTimeout(() => setCopiedLink(false), 2000);
                      }}
                    >
                      {copiedLink ? 'Copied!' : 'Copy Link'}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                    onClick={() => refreshDirectInfo()}
                  >
                    Refresh Status
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {mode === 'guest_otp' && (!guestToken ? (
          <form onSubmit={handleVerify} className="w-full max-w-md rounded-2xl bg-white text-[#020B2D] p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="h-10 w-10 rounded-xl bg-[#020B2D] text-[#12D9FF] flex items-center justify-center">
                <Lock className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-bold">Verify Guest Consultation Access</h1>
                <p className="text-xs text-slate-600">Enter your name and 6-digit verification code to join the waiting room.</p>
              </div>
            </div>

            {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{error}</div>}
            {otpMessage && <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">{otpMessage}</div>}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Your Full Name *</label>
              <Input value={guestName} onChange={(e) => setGuestName(e.target.value)} placeholder="Enter your full name" required />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-600">Need a verification code?</span>
              <Button type="button" variant="outline" size="sm" isLoading={sendingOtp} onClick={handleRequestOtp}>
                {otpRequested ? 'Resend OTP' : 'Request Code'}
              </Button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">6-Digit Verification Code *</label>
              <Input
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D+/g, '').slice(0, 6))}
                placeholder="Enter 6-digit code"
                maxLength={6}
                required
              />
            </div>

            <Button type="submit" variant="primary" className="w-full" isLoading={verifying}>
              Verify &amp; Enter Digital Waiting Room
            </Button>

            <div className="flex items-start gap-2 text-[11px] text-slate-500">
              <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>Your doctor must approve and admit you before the video consultation link is unlocked.</span>
            </div>
          </form>
        ) : !sessionData ? (
          <div className="text-xs text-white/80">Entering secure waiting room...</div>
        ) : (
          <div className="w-full max-w-lg rounded-2xl bg-white text-[#020B2D] p-6 shadow-2xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[11px] text-slate-500">Appointment {sessionData.appointmentCode}</div>
                <h1 className="text-base font-bold">{sessionData.doctorName}</h1>
                <div className="text-xs text-slate-600">{sessionData.departmentName} · {sessionData.appointmentDate} · {sessionData.slotTime}</div>
              </div>
              <Button variant="outline" size="sm" leftIcon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => loadSession(guestToken)}>
                Refresh
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <StatusChip
                tone={
                  sessionData.doctorApprovalStatus === 'approved'
                    ? 'green'
                    : sessionData.doctorApprovalStatus === 'denied'
                      ? 'red'
                      : 'amber'
                }
                label={
                  sessionData.doctorApprovalStatus === 'approved'
                    ? 'Doctor Approved — Ready to Join'
                    : sessionData.doctorApprovalStatus === 'denied'
                      ? 'Entry Declined by Doctor'
                      : 'Waiting for Doctor Approval'
                }
              />
              <StatusChip tone="blue" label={`Doctor: ${sessionData.doctorAvailability.replace('_', ' ')}`} />
            </div>

            {sessionData.doctorApprovalStatus === 'waiting_approval' && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2 text-xs text-amber-950">
                <div className="font-bold flex items-center gap-1.5">
                  <Clock className="h-4 w-4 text-amber-700" />
                  You are verified and in the digital waiting room
                </div>
                <p>
                  <strong>{sessionData.guestName}</strong>, please keep this page open. The doctor has been notified and will approve your entry shortly.
                </p>
                {sessionData.queuePosition !== null && (
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Users className="h-3.5 w-3.5" />
                    Queue position: #{sessionData.queuePosition} · Est. wait ~{sessionData.estimatedWaitMinutes} min
                  </div>
                )}
              </div>
            )}

            {sessionData.doctorApprovalStatus === 'approved' && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-3 text-xs text-emerald-950">
                <div className="font-bold flex items-center gap-1.5 text-sm">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                  You have been admitted by the doctor!
                </div>
                {sessionData.meetingUrl ? (
                  <a
                    href={sessionData.meetingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 px-4 py-3 text-sm font-bold text-white transition-colors"
                  >
                    <Video className="h-4 w-4" />
                    Join Video Consultation
                    <ExternalLink className="h-4 w-4" />
                  </a>
                ) : (
                  <div className="text-xs text-emerald-900">
                    The doctor is generating the live video meeting link. This screen refreshes automatically every 10 seconds.
                  </div>
                )}
              </div>
            )}

            {sessionData.doctorApprovalStatus === 'denied' && (
              <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-900">
                This consultation entry was declined by the doctor. Please contact {sessionData.hospital?.name || 'the hospital'} reception ({sessionData.hospital?.phone || 'desk'}) for assistance.
              </div>
            )}
          </div>
        ))}
      </main>
    </div>
  );
}
