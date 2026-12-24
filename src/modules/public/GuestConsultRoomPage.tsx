import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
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

export function GuestConsultRoomPage() {
  const { token: inviteToken = '' } = useParams();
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

  const logoUrl = isSafeImageUrl(sessionData?.hospital?.logoDataUrl) ? sessionData?.hospital?.logoDataUrl : undefined;

  return (
    <div className="min-h-screen bg-[#020B2D] text-white flex flex-col">
      <header className="border-b border-white/10 px-4 py-4">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {logoUrl ? (
              <img src={logoUrl} alt={sessionData?.hospital?.name || 'Hospital'} className="h-9 w-9 rounded-lg bg-white p-1 object-contain" />
            ) : (
              <div className="h-9 w-9 rounded-lg bg-[#12D9FF]/20 text-[#12D9FF] font-bold flex items-center justify-center">
                <Video className="h-4 w-4" />
              </div>
            )}
            <div>
              <div className="text-sm font-bold">{sessionData?.hospital?.name || 'Secure Guest Consultation'}</div>
              <div className="text-[11px] text-white/65">No HMS account required · Doctor-approved admission</div>
            </div>
          </div>
          <Link to="/book" className="text-xs text-white/70 hover:text-white">
            Book New Visit
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4">
        {!guestToken ? (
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
                    Join Google Meet Video Consultation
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
        )}
      </main>
    </div>
  );
}
