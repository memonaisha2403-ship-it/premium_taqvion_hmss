import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Lock,
  RefreshCw,
  ShieldCheck,
  Users,
  Video,
} from 'lucide-react';
import { integrationsClient } from '../../api/integrationsClient';
import { isSafeImageUrl } from '../../components/common/HospitalBrandMark';
import { Button, Input, StatusChip } from '../../components/ui';

type GuestSessionData = Awaited<ReturnType<typeof integrationsClient.getGuestSession>>;
type DirectConsultInfo = Awaited<ReturnType<typeof integrationsClient.getConsultJoinInfo>>;

function providerDisplayName(provider?: string): string {
  if (provider === 'jitsi') return 'Jitsi Meet';
  if (provider === 'manual') return 'Verified Video Link';
  if (provider === 'google_meet') return 'Google Meet';
  return 'Video Consultation';
}

export function GuestConsultRoomPage() {
  const { token: paramToken = '' } = useParams();
  const [searchParams] = useSearchParams();
  const queryToken = searchParams.get('token')?.trim() || '';
  const inviteToken = paramToken || queryToken;
  const location = useLocation();
  const isDirectConsultRoute =
    location.pathname.startsWith('/consult/join/') ||
    location.pathname.startsWith('/consultation/join');

  // Direct opaque appointment join gateway state (/consult/join/:token)
  const [mode, setMode] = useState<'loading' | 'direct' | 'guest_otp' | 'error'>(
    isDirectConsultRoute ? 'loading' : 'guest_otp'
  );
  const [directInfo, setDirectInfo] = useState<DirectConsultInfo | null>(null);
  const [directError, setDirectError] = useState<string | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [viewerName, setViewerName] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockedUrl, setUnlockedUrl] = useState<string | null>(null);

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

  useEffect(() => {
    if (!isDirectConsultRoute || !inviteToken) {
      setMode('guest_otp');
      return;
    }
    let cancelled = false;
    setMode('loading');
    setDirectError(null);
    integrationsClient
      .getConsultJoinInfo(inviteToken)
      .then((info) => {
        if (cancelled) return;
        setDirectInfo(info);
        setMode('direct');
      })
      .catch((err) => {
        if (cancelled) return;
        const status = (err as { status?: number })?.status;
        if (status === 404) {
          // May be a legacy /guest-consult/:token invite opened via alias
          setMode('guest_otp');
        } else {
          setDirectError(err instanceof Error ? err.message : 'This consultation link is no longer active.');
          setMode('error');
        }
      });
    return () => {
      cancelled = true;
    };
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
      const res = await integrationsClient.acceptConsultJoinConsent({
        token: inviteToken,
        consentAccepted: true,
        viewerName: viewerName.trim() || undefined,
      });
      setUnlockedUrl(res.meetingUrl);
    } catch (err) {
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
              <div className="text-[11px] text-white/65">Consent-protected · Encrypted appointment-specific link</div>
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

        {mode === 'error' && (
          <div className="w-full max-w-md rounded-2xl bg-white text-[#020B2D] p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-2.5 text-red-700">
              <AlertTriangle className="h-6 w-6 shrink-0" />
              <h1 className="text-base font-bold">Consultation Link Unavailable</h1>
            </div>
            <p className="text-xs text-slate-700">{directError}</p>
            <p className="text-[11px] text-slate-500">
              Expired, cancelled, or completed consultation links cannot be joined. Contact the hospital desk if you need a new appointment.
            </p>
            <Link to="/book" className="inline-flex items-center justify-center rounded-lg bg-[#020B2D] px-4 py-2 text-xs font-semibold text-white">
              Book New Appointment
            </Link>
          </div>
        )}

        {mode === 'direct' && directInfo && (
          <div className="w-full max-w-lg rounded-2xl bg-white text-[#020B2D] p-6 shadow-2xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[11px] text-slate-500">Consultation {directInfo.appointmentCode}</div>
                <h1 className="text-base font-bold">{directInfo.doctorName}</h1>
                <div className="text-xs text-slate-600">
                  {directInfo.departmentName} · {directInfo.appointmentDate} · {directInfo.slotTime}
                </div>
              </div>
              <StatusChip
                tone={directInfo.waitingForDoctor ? 'amber' : 'green'}
                label={directInfo.waitingForDoctor ? 'Waiting for Doctor' : 'Doctor Ready'}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <StatusChip tone="blue" label={providerDisplayName(directInfo.provider)} />
              <StatusChip tone="neutral" label="Recording OFF by default" />
            </div>

            {directError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{directError}</div>
            )}

            {!unlockedUrl ? (
              <form onSubmit={handleAcceptDirectConsent} className="space-y-4">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs text-slate-700">
                  <div className="font-bold text-[#020B2D] flex items-center gap-1.5">
                    <ShieldCheck className="h-4 w-4 text-emerald-700" />
                    Pre-Consultation Informed Consent
                  </div>
                  <p>
                    I understand this is a remote video consultation via <strong>{providerDisplayName(directInfo.provider)}</strong>. Recording is disabled by default and requires explicit hospital and patient consent. For medical emergencies, please visit the nearest emergency department immediately.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Your Name (optional, for join audit log)</label>
                  <Input value={viewerName} onChange={(e) => setViewerName(e.target.value)} placeholder="Patient or attendee name" />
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
                  Accept Consent &amp; Unlock Video Call
                </Button>
              </form>
            ) : (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-3 text-xs text-emerald-950">
                <div className="font-bold flex items-center gap-1.5 text-sm">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                  Consent recorded — Ready to join
                </div>
                <p>
                  Allow camera and microphone access when prompted by your browser. Both you and your doctor join this same appointment-specific room.
                </p>
                <a
                  href={unlockedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 px-4 py-3 text-sm font-bold text-white transition-colors"
                >
                  <Video className="h-4 w-4" />
                  Join {providerDisplayName(directInfo.provider)} Consultation
                  <ExternalLink className="h-4 w-4" />
                </a>
              </div>
            )}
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
              <span className="text-[11px] text-slate-600">Need a code on WhatsApp?</span>
              <Button type="button" variant="outline" size="sm" isLoading={sendingOtp} onClick={handleRequestOtp}>
                {otpRequested ? 'Resend OTP' : 'Send OTP on WhatsApp'}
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
