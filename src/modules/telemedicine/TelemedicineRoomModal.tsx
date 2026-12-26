import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  Paperclip,
  PhoneOff,
  Radio,
  Send,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Video,
  VideoOff,
} from 'lucide-react';
import { api } from '../../api';
import { integrationsClient } from '../../api/integrationsClient';
import { doctorMeetingLinksClient } from '../../api/doctorMeetingLinksClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { LanguageCode } from '../../types/auth';
import {
  createTelemedicineVideoProvider,
  type RoomRuntimeState,
  type TelemedicineVideoProvider,
} from '../../telemedicine';
import { formatINR, formatISTDateTime } from '../../utils/format';
import { buildVideoConsultWhatsAppMessage, buildWhatsAppShareUrl } from '../../utils/whatsappLink';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { HospitalBrandMark } from '../../components/common/HospitalBrandMark';
import { PatientBanner } from '../../components/clinical/PatientBanner';
import { SoapNotesSection } from '../emr/SoapNotesSection';
import { EPrescriptionPanel } from '../emr/EPrescriptionPanel';
import { VideoConsultModal } from '../../components/telemedicine/VideoConsultModal';

interface Props {
  teleconsultId: string | null;
  open: boolean;
  onClose: () => void;
  onRefresh: () => void;
}

type DoctorSideTab = 'summary' | 'soap' | 'rx';

export function TelemedicineRoomModal({ teleconsultId, open, onClose, onRefresh }: Props) {
  const { session } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [tick, setTick] = useState(0);
  const [consentLang, setConsentLang] = useState<LanguageCode>('en');
  const [consentChecked, setConsentChecked] = useState(false);
  const [doctorManualUrl, setDoctorManualUrl] = useState<string | null>(null);
  const [manualResolveBusy, setManualResolveBusy] = useState(false);
  const [liveVideoOpen, setLiveVideoOpen] = useState(false);

  // Doctor identity confirmation inputs
  const [idName, setIdName] = useState('');
  const [idAge, setIdAge] = useState('');
  const [idUhid, setIdUhid] = useState('');

  // Chat & File Share
  const [chatText, setChatText] = useState('');
  const [selectedReportRef, setSelectedReportRef] = useState('');
  const [imageTitle, setImageTitle] = useState('');
  const [imageSummary, setImageSummary] = useState('');

  // Doctor Side Clinical Panel
  const [sideTab, setSideTab] = useState<DoctorSideTab>('summary');
  const [activeEncounterId, setActiveEncounterId] = useState<string | null>(null);

  // Video Provider instance (no media stored in HmsDatabase)
  const providerRef = useRef<TelemedicineVideoProvider | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const [meetBusy, setMeetBusy] = useState(false);
  const [meetError, setMeetError] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [roomState, setRoomState] = useState<RoomRuntimeState>({
    connected: false,
    roomCode: '',
    participantRole: null,
    participantName: '',
    audioMuted: false,
    cameraOff: false,
    screenSharing: false,
    remotePeerOnline: false,
    recordingActive: false,
    localStreamActive: false,
  });

  const ctxResult = useMemo(() => {
    void tick;
    if (!open || !session || !teleconsultId) return { ctx: null, error: null };
    try {
      const ctx = api.telemedicine.getRoomContext(session, teleconsultId);
      return { ctx, error: null };
    } catch (err) {
      return { ctx: null, error: err instanceof Error ? err.message : 'Unable to enter video room' };
    }
  }, [open, session, teleconsultId, tick]);

  const emrSupport = useMemo(() => {
    void tick;
    if (!open || !session || !ctxResult.ctx || ctxResult.ctx.participantRole !== 'doctor') return null;
    const tc = ctxResult.ctx.teleconsult;
    const encId = activeEncounterId ?? tc.encounterId;
    if (!encId) return null;
    try {
      const chart = api.emr.getPatientChart(session, tc.patientId);
      const enc = chart.encounters.find((e) => e.id === encId);
      const templates = api.emr.getTemplates(session);
      const dash = api.emr.getDoctorDashboard(session);
      return enc ? { encounter: enc, chart, templates, attendingDoctors: dash.attendingDoctors } : null;
    } catch {
      return null;
    }
  }, [open, session, ctxResult.ctx, activeEncounterId, tick]);

  const rxPolicyCheck = useMemo(() => {
    if (!session || !emrSupport) return null;
    const allItems = emrSupport.chart.prescriptions
      .filter((p) => p.encounterId === emrSupport.encounter.id)
      .flatMap((p) => p.items);
    if (allItems.length === 0) return null;
    try {
      return api.telemedicine.evaluateTeleconsultRxPolicy(session, allItems);
    } catch {
      return null;
    }
  }, [session, emrSupport]);

  // Connect / disconnect MockWebRtcVideoProvider safely
  useEffect(() => {
    if (!open || !ctxResult.ctx || !session) return;
    const tc = ctxResult.ctx.teleconsult;
    const provider = createTelemedicineVideoProvider();
    providerRef.current = provider;
    const unsub = provider.subscribe((st) => setRoomState(st));

    const canEnterVideoStage =
      tc.status === 'patient_waiting' || tc.status === 'in_consultation';

    if (canEnterVideoStage) {
      void provider
        .connectRoom({
          roomCode: tc.roomCode,
          teleconsultId: tc.id,
          participantRole: ctxResult.ctx.participantRole,
          participantName: session.userName,
          tryLocalMedia: false, // explicit user opt-in button avoids headless permission hangs
        })
        .then((st) => {
          setRoomState(st);
        });
    }

    return () => {
      unsub();
      if (providerRef.current?.getState().connected) {
        void providerRef.current.disconnectRoom();
      }
    };
  }, [open, ctxResult.ctx?.teleconsult.id, ctxResult.ctx?.teleconsult.status]);

  // Pre-fill doctor identity verification convenience hint placeholders? Leave blank for active confirmation, or allow 1-click verify
  useEffect(() => {
    if (ctxResult.ctx?.teleconsult.encounterId) {
      setActiveEncounterId(ctxResult.ctx.teleconsult.encounterId);
    }
  }, [ctxResult.ctx?.teleconsult.encounterId]);

  // Live consultation timer
  useEffect(() => {
    if (!open || ctxResult.ctx?.teleconsult.status !== 'in_consultation') {
      setElapsedSeconds(0);
      return;
    }
    const timer = window.setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [open, ctxResult.ctx?.teleconsult.status]);

  const formattedTimer = `${String(Math.floor(elapsedSeconds / 60)).padStart(2, '0')}:${String(elapsedSeconds % 60).padStart(2, '0')}`;

  const localRefresh = () => {
    setTick((t) => t + 1);
    onRefresh();
  };

  if (!open || !session || !teleconsultId) return null;

  const providerInfo = providerRef.current?.getProviderInfo() ?? createTelemedicineVideoProvider().getProviderInfo();

  const handleClose = () => {
    if (ctxResult.ctx && roomState.connected) {
      try {
        api.telemedicine.leaveRoom(session, ctxResult.ctx.teleconsult.id);
      } catch {
        // ignore if forbidden
      }
    }
    if (providerRef.current) {
      void providerRef.current.disconnectRoom();
    }
    onClose();
  };

  if (ctxResult.error || !ctxResult.ctx) {
    const isStaffViewer = session.activeRoleCode !== 'patient_portal';
    const isForbiddenError = /not authorized to join/i.test(ctxResult.error || '');
    return (
      <Modal open={open} onClose={onClose} title="Unable to Join Consultation" maxWidthClass="max-w-lg">
        <div className="space-y-4">
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 flex items-start gap-2">
            <ShieldAlert className="h-5 w-5 shrink-0 text-amber-700" />
            <div>
              <div className="font-bold">
                {isStaffViewer && isForbiddenError ? 'Assigned Doctor & Patient Only' : 'Access Restricted'}
              </div>
              <p className="mt-1">
                {isStaffViewer && isForbiddenError
                  ? 'Only the assigned doctor and the linked patient can enter the live consultation room. Use the queue controls to share the patient link, collect fees, or sign in as the assigned doctor.'
                  : ctxResult.error}
              </p>
            </div>
          </div>
          <div className="flex justify-end">
            <Button variant="primary" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  const {
    participantRole,
    teleconsult: tc,
    patient,
    policy,
    messages,
    sharedFiles,
    releasedLabReports,
    releasedRadReports,
    allergies,
    vitals,
    previousEncounters,
  } = ctxResult.ctx;

  const handleEnableCameraPreview = async () => {
    if (!providerRef.current) return;
    const st = await providerRef.current.connectRoom({
      roomCode: tc.roomCode,
      teleconsultId: tc.id,
      participantRole,
      participantName: session.userName,
      tryLocalMedia: true,
    });
    setRoomState(st);
    const stream = providerRef.current.getLocalMediaStream();
    if (localVideoRef.current && stream) {
      localVideoRef.current.srcObject = stream;
    }
    if (st.mediaError) {
      pushToast({ variant: 'info', title: 'Simulated Camera Active', message: st.mediaError });
    }
  };

  const handleConsentAndJoin = () => {
    try {
      api.telemedicine.capturePreConsultConsent(session, tc.id, {
        language: consentLang,
        accepted: consentChecked,
      });
      api.telemedicine.joinWaitingRoom(session, tc.id);
      pushToast({ variant: 'success', title: 'Consent saved & entered waiting room' });
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Cannot enter room', message: err instanceof Error ? err.message : '' });
    }
  };

  const handlePatientRejoin = () => {
    try {
      api.telemedicine.joinWaitingRoom(session, tc.id);
      pushToast({ variant: 'success', title: 'Entered video waiting room' });
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Unable to join', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleDoctorReady = () => {
    try {
      api.telemedicine.sendDoctorReadyAlert(session, tc.id);
      pushToast({ variant: 'success', title: 'Doctor Ready alert sent to patient' });
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Alert failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleVerifyIdentityAndStart = () => {
    try {
      api.telemedicine.confirmPatientIdentityAndStart(session, tc.id, {
        confirmedName: idName,
        confirmedAgeYears: Number(idAge),
        confirmedUhid: idUhid,
      });
      pushToast({ variant: 'success', title: 'Identity verified & Consultation Started' });
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Verification failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleToggleRecording = () => {
    try {
      const next = !tc.recordingEnabled;
      api.telemedicine.toggleRecording(session, tc.id, next);
      providerRef.current?.setRecordingActive(next);
      pushToast({
        variant: next ? 'warning' : 'info',
        title: `Recording ${next ? 'STARTED (Consented)' : 'STOPPED'}`,
      });
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Recording Blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  const handlePatientRecordingConsent = (granted: boolean) => {
    try {
      api.telemedicine.setPatientRecordingConsent(session, tc.id, granted);
      pushToast({
        variant: 'info',
        title: granted ? 'Recording consent granted' : 'Recording consent revoked',
      });
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleSendChat = () => {
    if (!chatText.trim()) return;
    try {
      api.telemedicine.sendChatMessage(session, tc.id, chatText);
      setChatText('');
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Chat error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleShareReport = () => {
    if (!selectedReportRef) return;
    try {
      const [kind, id] = selectedReportRef.split(':');
      if (kind === 'lab') {
        const rep = releasedLabReports.find((r) => r.id === id);
        if (!rep) return;
        api.telemedicine.shareFileMetadata(session, tc.id, {
          kind: 'lab_report',
          title: `${rep.testName} (${rep.accessionNumber} v${rep.versionNumber})`,
          refId: rep.id,
          summary: `${rep.resultValues.map((v) => `${v.name}: ${v.valueText} ${v.unit}`).join('; ')}`,
        });
      } else if (kind === 'rad') {
        const rad = releasedRadReports.find((r) => r.id === id);
        if (!rad) return;
        const latest = rad.reportVersions[rad.reportVersions.length - 1];
        api.telemedicine.shareFileMetadata(session, tc.id, {
          kind: 'rad_report',
          title: `${rad.studyName} (${rad.accessionNumber})`,
          refId: rad.id,
          summary: latest?.impression ?? 'Final Radiology Report',
        });
      }
      setSelectedReportRef('');
      pushToast({ variant: 'success', title: 'Report shared in consultation room' });
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Share failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleShareImage = () => {
    if (!imageTitle.trim()) return;
    try {
      api.telemedicine.shareFileMetadata(session, tc.id, {
        kind: 'image',
        title: imageTitle,
        mimeType: 'image/jpeg',
        sizeBytes: 245760,
        summary: imageSummary.trim() || 'Clinical image metadata shared during teleconsultation',
      });
      setImageTitle('');
      setImageSummary('');
      pushToast({ variant: 'success', title: 'Image shared in room' });
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Share failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const [manualMeetUrl, setManualMeetUrl] = useState('');
  const [showManualInput, setShowManualInput] = useState(false);

  const handleGenerateMeeting = async (provider: 'google_meet' | 'jitsi' | 'manual') => {
    setMeetBusy(true);
    setMeetError(null);
    try {
      const startIso = `${tc.scheduledDate}T${tc.slotTime}:00+05:30`;
      const res = await integrationsClient.generateVideoMeeting({
        hospitalId: tc.hospitalId,
        teleconsultId: tc.id,
        appointmentId: tc.appointmentId,
        provider,
        manualUrl: provider === 'manual' ? manualMeetUrl.trim() : undefined,
        summary: `Video Consultation: ${tc.doctorName} & ${tc.patientName}`,
        description: `TAQVION HMS Teleconsultation (${tc.roomCode}) · UHID ${tc.patientUhid}`,
        startIso,
        durationMinutes: 20,
      });
      setShowManualInput(false);
      setManualMeetUrl('');
      pushToast({
        variant: 'success',
        title:
          provider === 'jitsi'
            ? 'Secure Jitsi room created (READY)'
            : provider === 'manual'
              ? 'Manual meeting link attached (READY)'
              : 'Google Meet link generated (READY)',
        message: 'Click "Send on WhatsApp" or "Copy Patient Join Link" to share with the patient.',
      });
      localRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to create video meeting.';
      setMeetError(msg);
      pushToast({ variant: 'error', title: 'Video Link Unavailable', message: msg });
    } finally {
      setMeetBusy(false);
    }
  };

  const handleCancelVideoSession = async () => {
    setMeetBusy(true);
    setMeetError(null);
    try {
      await integrationsClient.cancelVideoMeeting({
        hospitalId: tc.hospitalId,
        teleconsultId: tc.id,
      });
      pushToast({
        variant: 'info',
        title: 'Video session cancelled',
        message: 'Opaque patient join links have been revoked and can no longer be used.',
      });
      localRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to cancel video session.';
      setMeetError(msg);
      pushToast({ variant: 'error', title: 'Cancel failed', message: msg });
    } finally {
      setMeetBusy(false);
    }
  };

  const handleGenerateGoogleMeet = () => handleGenerateMeeting('google_meet');

  const handleToggleScreenShare = async () => {
    if (!providerRef.current) return;
    if (roomState.screenSharing) {
      setRoomState(providerRef.current.stopScreenShare());
    } else {
      const next = await providerRef.current.startScreenShare();
      setRoomState(next);
      if (next.mediaError) {
        pushToast({ variant: 'warning', title: 'Screen Share', message: next.mediaError });
      }
    }
  };

  const handleOutcome = (outcome: 'completed' | 'no_show' | 'technical_failure') => {
    try {
      api.telemedicine.completeOrCloseSession(session, tc.id, {
        outcome,
        reasonOrNotes:
          outcome === 'completed'
            ? 'Video consultation completed'
            : outcome === 'no_show'
            ? 'Patient did not join slot within waiting grace period'
            : 'Network / AV link disconnected mid-call',
      });
      if (outcome === 'completed') {
        try {
          api.waitingRoom.updateQueueStatus(session, tc.appointmentId, 'completed');
        } catch {
          // ignore if appointment status already synced
        }
        void integrationsClient.notifyAppointmentEvent(session, {
          templateKey: 'consultation_completed',
          hospitalId: tc.hospitalId,
          branchId: tc.branchId,
          appointmentId: tc.appointmentId,
          teleconsultId: tc.id,
          patientName: tc.patientName,
          patientPhone: tc.patientMobile,
          doctorName: tc.doctorName,
          appointmentDate: tc.scheduledDate,
          slotTime: tc.slotTime,
          appointmentType: 'teleconsultation',
        });
      }
      pushToast({ variant: 'info', title: `Session marked ${outcome.replace('_', ' ')}` });
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Status update failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleOpenSoapAndRx = (target: DoctorSideTab) => {
    try {
      const enc = api.telemedicine.ensureTeleconsultEncounter(session, tc.id);
      setActiveEncounterId(enc.id);
      setSideTab(target);
      localRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Cannot open clinical chart', message: err instanceof Error ? err.message : '' });
    }
  };

  const latestVitals = vitals[0];
  const recordingGateOpen = policy.recordingAllowedByTenant && tc.patientRecordingConsent;

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={`Teleconsultation Room · ${tc.roomCode} (${tc.scheduledDate} ${tc.slotTime})`}
      maxWidthClass="max-w-7xl"
    >
      <div className="space-y-4">
        {/* Hospital-Branded Consultation Header + Google Meet Bar */}
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <HospitalBrandMark size="sm" showName={true} subtitle={`${tc.doctorName} · ${tc.departmentName}`} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {tc.status === 'in_consultation' && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-blue-50 border border-blue-200 px-2.5 py-1 font-mono text-xs font-bold text-blue-800">
                <Clock className="h-3.5 w-3.5" />
                {formattedTimer}
              </span>
            )}
            <StatusChip
              tone={tc.status === 'in_consultation' ? 'blue' : tc.status === 'completed' ? 'green' : 'amber'}
              label={tc.status.replace('_', ' ')}
            />
            <StatusChip
              tone={tc.paymentStatus === 'paid' ? 'green' : 'red'}
              label={`Fee ${formatINR(tc.feePaise)} (${tc.paymentStatus})`}
            />
          </div>
        </div>

        {/* Multi-Provider Video Action Bar (Doctor-Wise Google Meet / Jitsi Meet / Calendar Meet / Manual Link) */}
        <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
          {tc.videoProvider === 'google_meet_manual' ? (
            <div className="w-full space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2 flex-wrap">
                  <StatusChip
                    tone={tc.status === 'in_consultation' ? 'green' : tc.meetingRoomStatus === 'room_pending' ? 'amber' : 'blue'}
                    label={
                      tc.status === 'in_consultation'
                        ? 'Consultation Active'
                        : tc.meetingRoomStatus === 'room_pending'
                          ? 'Room Pending'
                          : 'Waiting Room Gate Active'
                    }
                  />
                  <span className="font-bold text-blue-950">Google Meet (Doctor-Wise Personal Room)</span>
                  <span className="text-[11px] text-slate-600">No Google API required · Keep Host Controls ON</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {participantRole === 'doctor' ? (
                  <>
                    {(tc.status === 'booked' || tc.status === 'patient_waiting') && (
                      <Button
                        variant="primary"
                        size="sm"
                        isLoading={manualResolveBusy}
                        onClick={async () => {
                          setManualResolveBusy(true);
                          try {
                            const out = await doctorMeetingLinksClient.startConsultation({
                              hospitalId: tc.hospitalId,
                              teleconsultId: tc.id,
                            });
                            if (out.meeting?.meetingUrl) setDoctorManualUrl(out.meeting.meetingUrl);
                            pushToast({ variant: 'success', title: 'Consultation started & patient admitted' });
                            onRefresh();
                          } catch (err) {
                            pushToast({ variant: 'error', title: 'Cannot start consultation', message: err instanceof Error ? err.message : '' });
                          } finally {
                            setManualResolveBusy(false);
                          }
                        }}
                      >
                        Start Consultation &amp; Admit
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      isLoading={manualResolveBusy}
                      leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
                      onClick={async () => {
                        setManualResolveBusy(true);
                        try {
                          const res = await doctorMeetingLinksClient.resolveAppointmentMeeting({
                            hospitalId: tc.hospitalId,
                            teleconsultId: tc.id,
                          });
                          if (res.ok && res.meetingUrl) {
                            setDoctorManualUrl(res.meetingUrl);
                          } else {
                            pushToast({ variant: 'warning', title: 'Google Meet unavailable', message: res.message });
                          }
                        } catch (err) {
                          pushToast({ variant: 'error', title: 'Access denied', message: err instanceof Error ? err.message : '' });
                        } finally {
                          setManualResolveBusy(false);
                        }
                      }}
                    >
                      Open My Google Meet
                    </Button>
                    {doctorManualUrl && (
                      <a
                        href={doctorManualUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Launch Room Now
                      </a>
                    )}
                    {tc.consultJoinUrl && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          leftIcon={<Copy className="h-3.5 w-3.5" />}
                          onClick={() => {
                            void navigator.clipboard?.writeText(tc.consultJoinUrl!);
                            pushToast({ variant: 'info', title: 'Secure patient join link copied' });
                          }}
                        >
                          Copy Patient Join Link
                        </Button>
                        <a
                          href={buildWhatsAppShareUrl(
                            tc.patientMobile,
                            buildVideoConsultWhatsAppMessage({
                              patientName: tc.patientName,
                              doctorName: tc.doctorName,
                              appointmentDate: tc.scheduledDate,
                              slotTime: tc.slotTime,
                              joinUrl: tc.consultJoinUrl,
                              roomCode: tc.roomCode,
                            })
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                          Send on WhatsApp
                        </a>
                      </>
                    )}
                    {tc.status !== 'completed' && tc.status !== 'cancelled' && (
                      <Button variant="primary" size="sm" onClick={() => handleOutcome('completed')}>
                        Complete Consultation
                      </Button>
                    )}
                  </>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    {tc.consultJoinUrl ? (
                      <a
                        href={tc.consultJoinUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#020B2D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0F1D4A]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Open HMS Waiting Room
                      </a>
                    ) : (
                      <span className="text-[11px] font-semibold text-amber-800">
                        Waiting room link is being prepared by reception.
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : tc.meetingUrl && tc.meetingProviderStatus === 'created' ? (
            <div className="w-full space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2 flex-wrap">
                  <StatusChip tone="green" label="READY" />
                  <span className="font-bold text-blue-950">
                    {tc.videoProvider === 'jitsi'
                      ? 'Jitsi Meet Room'
                      : tc.videoProvider === 'manual'
                        ? 'Verified Manual Link'
                        : 'Google Meet'}
                  </span>
                  <span className="text-[11px] text-slate-600">Recording OFF by default</span>
                </div>
                <div className="font-mono text-[11px] text-blue-800 truncate max-w-md">
                  {participantRole === 'patient' ? (tc.consultJoinUrl || 'Consent-protected room ready') : tc.meetingUrl}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {participantRole === 'doctor' || tc.preConsultConsent ? (
                  tc.videoProvider === 'google_meet' || tc.videoProvider === 'manual' ? (
                    <a
                      href={participantRole === 'patient' ? (tc.consultJoinUrl || tc.meetingUrl) : tc.meetingUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#020B2D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0F1D4A]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Join Video Call
                    </a>
                  ) : (
                    <Button
                      variant="primary"
                      size="sm"
                      leftIcon={<Video className="h-3.5 w-3.5" />}
                      onClick={() => setLiveVideoOpen(true)}
                    >
                      Join Video Consultation
                    </Button>
                  )
                ) : (
                  <span className="text-[11px] font-semibold text-amber-800">
                    Accept informed consent below to unlock Join Video Call.
                  </span>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Copy className="h-3.5 w-3.5" />}
                  onClick={() => {
                    void navigator.clipboard?.writeText(tc.meetingUrl || tc.consultJoinUrl || '');
                    pushToast({ variant: 'info', title: 'Google Meet link copied' });
                  }}
                >
                  Copy Google Meet Link
                </Button>
                {participantRole === 'doctor' && (
                  <>
                    <a
                      href={buildWhatsAppShareUrl(
                        tc.patientMobile,
                        buildVideoConsultWhatsAppMessage({
                          patientName: tc.patientName,
                          doctorName: tc.doctorName,
                          appointmentDate: tc.scheduledDate,
                          slotTime: tc.slotTime,
                          joinUrl: tc.meetingUrl || tc.consultJoinUrl || '',
                          roomCode: tc.roomCode,
                        })
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      Send on WhatsApp
                    </a>
                    <Button
                      variant="outline"
                      size="sm"
                      isLoading={meetBusy}
                      onClick={() => void handleCancelVideoSession()}
                    >
                      Cancel Video Session
                    </Button>
                    {tc.status !== 'completed' && tc.status !== 'cancelled' && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => handleOutcome('completed')}
                      >
                        Complete Consultation
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="w-full space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-start gap-2 text-amber-950">
                  <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold">
                      {tc.meetingProviderStatus === 'cancelled' ? 'Video Session Cancelled' : providerInfo.providerName}
                    </span>{' '}
                    —{' '}
                    {meetError ||
                      'No active meeting link yet. Create a secure Jitsi room, generate a Google Meet link, or attach a verified HTTPS link.'}
                  </div>
                </div>
                {participantRole === 'doctor' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      isLoading={meetBusy}
                      leftIcon={<Video className="h-3.5 w-3.5" />}
                      onClick={() => void handleGenerateMeeting('jitsi')}
                    >
                      Create Jitsi Room
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      isLoading={meetBusy}
                      onClick={handleGenerateGoogleMeet}
                    >
                      Create Google Meet
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setShowManualInput((prev) => !prev)}
                    >
                      Add Manual Link
                    </Button>
                  </div>
                )}
              </div>
              {participantRole === 'doctor' && showManualInput && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="url"
                    value={manualMeetUrl}
                    onChange={(e) => setManualMeetUrl(e.target.value)}
                    placeholder="https://meet.google.com/... or https://meet.jit.si/..."
                    className="flex-1 min-w-[220px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-[#020B2D] focus:outline-none"
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={meetBusy}
                    onClick={() => void handleGenerateMeeting('manual')}
                  >
                    Save Verified Link
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* PATIENT PRE-CONSULT CONSENT SCREEN */}
        {participantRole === 'patient' && !tc.preConsultConsent && (
          <div className="rounded-xl border border-[#12D9FF] bg-slate-50 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#020B2D]" />
                Pre-Consultation Informed Consent (Required Before Every Video Visit)
              </h3>
              <Select
                label="Consent Language"
                value={consentLang}
                onChange={(e) => setConsentLang(e.target.value as LanguageCode)}
                options={[
                  { value: 'en', label: 'English' },
                  { value: 'hi', label: 'हिन्दी (Hindi)' },
                  { value: 'gu', label: 'ગુજરાતી (Gujarati)' },
                ]}
              />
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-3.5 text-xs text-slate-700 space-y-1.5">
              <div className="font-mono text-[11px] text-slate-500">Version: v1.0-TELE-2026 · {tc.doctorName} ({tc.departmentName})</div>
              {consentLang === 'en' && (
                <p>
                  I understand this is a remote video teleconsultation with {tc.doctorName}. Physical examination is limited over video. In case of chest pain, breathlessness, altered consciousness, or acute trauma, I will immediately visit the nearest Emergency Room (ER).
                </p>
              )}
              {consentLang === 'hi' && (
                <p>
                  मैं समझता/समझती हूँ कि यह {tc.doctorName} के साथ वीडियो परामर्श है। वीडियो पर शारीरिक जांच सीमित होती है। सीने में दर्द, सांस फूलने या गंभीर आपात स्थिति में मैं तुरंत नजदीकी इमरजेंसी (ER) जाऊँगा/जाऊँगी।
                </p>
              )}
              {consentLang === 'gu' && (
                <p>
                  હું સમજું છું કે આ {tc.doctorName} સાથે વિડિયો ટેલિકન્સલ્ટેશન છે. વિડિયો પર શારીરિક તપાસ મર્યાદિત હોય છે. છાતીમાં દુખાવો, શ્વાસની તકલીફ અથવા તાત્કાલિક સ્થિતિમાં હું તરત જ નજીકની ઇમરજન્સી (ER) ની મુલાકાત લઈશ.
                </p>
              )}
            </div>

            <label className="flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                className="h-4 w-4 accent-[#020B2D]"
              />
              I accept the pre-consultation telemedicine consent for {tc.patientName} ({tc.patientUhid}).
            </label>

            <div className="flex items-center justify-between gap-3">
              {tc.paymentStatus !== 'paid' && (
                <span className="text-xs font-semibold text-red-700">
                  Pre-visit payment of {formatINR(tc.feePaise)} is pending. Pay in Patient Portal Bills before joining.
                </span>
              )}
              <Button variant="primary" onClick={handleConsentAndJoin} disabled={!consentChecked}>
                Accept Consent &amp; Enter Waiting Room
              </Button>
            </div>
          </div>
        )}

        {/* PATIENT BOOKED WITH CONSENT ALREADY CAPTURED -> ENTER WAITING ROOM */}
        {participantRole === 'patient' && tc.preConsultConsent && tc.status === 'booked' && (
          <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-700">
              Consent accepted ({tc.preConsultConsent.version}, {tc.preConsultConsent.language.toUpperCase()} at{' '}
              {formatISTDateTime(tc.preConsultConsent.acceptedAt)}). Click below to enter the video waiting room.
            </div>
            <Button variant="primary" onClick={handlePatientRejoin}>
              Enter Waiting Room
            </Button>
          </div>
        )}

        {/* MAIN SPLIT LAYOUT: VIDEO STAGE + CHAT/FILES vs CLINICAL PANEL */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* LEFT: VIDEO STAGE, RECORDING GATE, CHAT & FILE SHARE */}
          <div className={`${participantRole === 'doctor' ? 'lg:col-span-6' : 'lg:col-span-12'} space-y-4`}>
            {/* Doctor Identity Verification Gate before starting in_consultation */}
            {participantRole === 'doctor' && (tc.status === 'booked' || tc.status === 'patient_waiting') && (
              <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-[#020B2D] flex items-center gap-1.5">
                    <UserCheck className="h-4 w-4 text-blue-700" />
                    Step 1: Patient Identity Confirmation &amp; Start Call
                  </div>
                  <Button variant="outline" size="sm" onClick={handleDoctorReady}>
                    Send &ldquo;Doctor is Ready&rdquo; Alert
                  </Button>
                </div>

                {tc.status === 'booked' ? (
                  <p className="text-xs text-slate-700">
                    Waiting for patient to complete pre-consult consent and join waiting room. You may send a &ldquo;Doctor is Ready&rdquo; alert or record No-Show / Technical Failure.
                  </p>
                ) : (
                  <>
                    <div className="text-[11px] text-slate-600">
                      Registered record: <strong>{tc.patientName}</strong> · Age <strong>{tc.patientAgeYears}</strong> · UHID{' '}
                      <strong className="font-mono">{tc.patientUhid}</strong>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <Input
                        label="Confirm Name"
                        value={idName}
                        onChange={(e) => setIdName(e.target.value)}
                        placeholder={tc.patientName}
                      />
                      <Input
                        label="Confirm Age"
                        type="number"
                        value={idAge}
                        onChange={(e) => setIdAge(e.target.value)}
                        placeholder={String(tc.patientAgeYears)}
                      />
                      <Input
                        label="Confirm UHID"
                        value={idUhid}
                        onChange={(e) => setIdUhid(e.target.value)}
                        placeholder={tc.patientUhid}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button variant="primary" size="sm" onClick={handleVerifyIdentityAndStart}>
                        Confirm Identity &amp; Start Video Consultation
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setIdName(tc.patientName);
                          setIdAge(String(tc.patientAgeYears));
                          setIdUhid(tc.patientUhid);
                        }}
                      >
                        Auto-fill Match
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Video Feed Stage (Mock WebRTC Room) */}
            <div className="rounded-xl border border-slate-800 bg-[#020B2D] text-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-amber-400 px-2 py-0.5 text-[10px] font-bold text-[#020B2D]">
                    MOCK VIDEO ROOM
                  </span>
                  <span className="font-mono text-[#12D9FF]">{tc.roomCode}</span>
                </div>
                <div className="flex items-center gap-2">
                  {tc.recordingEnabled ? (
                    <span className="inline-flex items-center gap-1 rounded bg-red-600 px-2 py-0.5 text-[11px] font-bold">
                      <Radio className="h-3 w-3 animate-pulse" /> REC ON
                    </span>
                  ) : (
                    <span className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-slate-300">
                      REC OFF (Default)
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Doctor Panel */}
                <div className="relative rounded-lg border border-white/15 bg-slate-900/90 p-3 min-h-[155px] flex flex-col justify-between">
                  <div className="flex items-center justify-between text-[11px] text-slate-300">
                    <span className="font-semibold text-[#12D9FF]">Doctor Feed</span>
                    <span>{tc.doctorJoinedAt ? 'Online (Mock WebRTC)' : 'Not in room'}</span>
                  </div>
                  {participantRole === 'doctor' && roomState.localStreamActive ? (
                    <video
                      ref={localVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className="my-2 h-24 w-full rounded object-cover bg-black"
                    />
                  ) : (
                    <div className="my-3 flex flex-col items-center justify-center text-center">
                      <div className="h-12 w-12 rounded-full bg-[#12D9FF]/20 border border-[#12D9FF]/50 flex items-center justify-center text-sm font-bold text-[#12D9FF]">
                        DR
                      </div>
                      <div className="mt-1.5 text-xs font-bold">{tc.doctorName}</div>
                      <div className="text-[11px] text-slate-400">{tc.departmentName}</div>
                    </div>
                  )}
                  <div className="text-[10px] text-slate-400 flex items-center justify-between">
                    <span>{participantRole === 'doctor' && roomState.cameraOff ? 'Camera OFF' : 'Simulated HD'}</span>
                    <span>{participantRole === 'doctor' && roomState.audioMuted ? 'Muted' : 'Mic Active'}</span>
                  </div>
                </div>

                {/* Patient Panel */}
                <div className="relative rounded-lg border border-white/15 bg-slate-900/90 p-3 min-h-[155px] flex flex-col justify-between">
                  <div className="flex items-center justify-between text-[11px] text-slate-300">
                    <span className="font-semibold text-emerald-300">Patient Feed</span>
                    <span>{tc.patientJoinedAt ? 'Online (Mock WebRTC)' : 'Waiting'}</span>
                  </div>
                  {participantRole === 'patient' && roomState.localStreamActive ? (
                    <video
                      ref={localVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className="my-2 h-24 w-full rounded object-cover bg-black"
                    />
                  ) : (
                    <div className="my-3 flex flex-col items-center justify-center text-center">
                      <div className="h-12 w-12 rounded-full bg-emerald-500/20 border border-emerald-400/50 flex items-center justify-center text-sm font-bold text-emerald-300">
                        PT
                      </div>
                      <div className="mt-1.5 text-xs font-bold">{tc.patientName}</div>
                      <div className="text-[11px] text-slate-400 font-mono">{tc.patientUhid}</div>
                    </div>
                  )}
                  <div className="text-[10px] text-slate-400 flex items-center justify-between">
                    <span>{participantRole === 'patient' && roomState.cameraOff ? 'Camera OFF' : 'Simulated HD'}</span>
                    <span>{participantRole === 'patient' && roomState.audioMuted ? 'Muted' : 'Mic Active'}</span>
                  </div>
                </div>
              </div>

              {/* Media Controls Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => providerRef.current?.setAudioMuted(!roomState.audioMuted)}
                    leftIcon={roomState.audioMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                    className="bg-white/10 border-white/20 text-white hover:bg-white/20"
                  >
                    {roomState.audioMuted ? 'Unmute' : 'Mute'}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => providerRef.current?.setCameraOff(!roomState.cameraOff)}
                    leftIcon={roomState.cameraOff ? <VideoOff className="h-3.5 w-3.5" /> : <Video className="h-3.5 w-3.5" />}
                    className="bg-white/10 border-white/20 text-white hover:bg-white/20"
                  >
                    {roomState.cameraOff ? 'Camera On' : 'Camera Off'}
                  </Button>
                  {!roomState.localStreamActive && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleEnableCameraPreview}
                      className="bg-white/10 border-white/20 text-white hover:bg-white/20"
                    >
                      Test Local Cam
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleToggleScreenShare}
                    leftIcon={<MonitorUp className="h-3.5 w-3.5" />}
                    className={`border-white/20 text-white ${roomState.screenSharing ? 'bg-cyan-600' : 'bg-white/10 hover:bg-white/20'}`}
                  >
                    {roomState.screenSharing ? 'Stop Share' : 'Share Screen'}
                  </Button>
                </div>

                {/* Recording Dual-Consent Gate */}
                <div className="flex flex-wrap items-center gap-2">
                  {participantRole === 'patient' && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={tc.patientRecordingConsent}
                        onChange={(e) => handlePatientRecordingConsent(e.target.checked)}
                        className="accent-[#12D9FF]"
                      />
                      I consent to call recording
                    </label>
                  )}
                  <Button
                    variant={tc.recordingEnabled ? 'danger' : 'outline'}
                    size="sm"
                    onClick={handleToggleRecording}
                    className={tc.recordingEnabled ? '' : 'bg-white/10 border-white/20 text-white hover:bg-white/20'}
                    title={
                      !recordingGateOpen
                        ? 'Requires BOTH Tenant Recording Allowed setting AND explicit Patient Recording Consent'
                        : 'Toggle call recording'
                    }
                  >
                    {tc.recordingEnabled ? 'Stop Recording' : 'Start Recording'}
                  </Button>
                </div>
              </div>

              <div className="text-[11px] text-slate-300 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Recording Privacy Gate: Tenant Setting=<strong>{policy.recordingAllowedByTenant ? 'ON' : 'OFF'}</strong> · Patient Consent=
                  <strong>{tc.patientRecordingConsent ? 'GRANTED' : 'MISSING'}</strong>
                </span>
                {participantRole === 'doctor' && (tc.status === 'in_consultation' || tc.status === 'patient_waiting' || tc.status === 'booked') && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {tc.status === 'in_consultation' && (
                      <Button variant="primary" size="sm" onClick={() => handleOutcome('completed')}>
                        Complete Call
                      </Button>
                    )}
                    {tc.status !== 'in_consultation' && (
                      <Button variant="outline" size="sm" onClick={() => handleOutcome('no_show')} className="bg-white/10 border-white/20 text-white">
                        Mark No-Show
                      </Button>
                    )}
                    <Button
                      variant="danger"
                      size="sm"
                      leftIcon={<PhoneOff className="h-3.5 w-3.5" />}
                      onClick={() => handleOutcome('technical_failure')}
                    >
                      Tech Failure
                    </Button>
                  </div>
                )}
              </div>
            </div>

            {/* In-Room Chat & File Share */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Text Chat */}
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 flex flex-col justify-between space-y-2.5">
                <div>
                  <h4 className="text-xs font-bold text-[#020B2D] mb-2">In-Room Text Chat ({messages.length})</h4>
                  <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                    {messages.length === 0 ? (
                      <p className="text-[11px] text-slate-400">No messages yet.</p>
                    ) : (
                      messages.map((m) => (
                        <div
                          key={m.id}
                          className={`rounded-lg p-2 text-xs ${
                            m.senderRole === 'doctor' ? 'bg-blue-50 text-[#020B2D]' : 'bg-slate-100 text-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between text-[10px] text-slate-500">
                            <span className="font-bold">{m.senderName}</span>
                            <span>{formatISTDateTime(m.sentAt)}</span>
                          </div>
                          <div className="mt-0.5">{m.message}</div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 pt-1">
                  <Input
                    value={chatText}
                    onChange={(e) => setChatText(e.target.value)}
                    placeholder="Type message..."
                  />
                  <Button variant="primary" size="sm" onClick={handleSendChat} leftIcon={<Send className="h-3.5 w-3.5" />}>
                    Send
                  </Button>
                </div>
              </div>

              {/* File Share (Reports & Image metadata only — zero video storage) */}
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5">
                <h4 className="text-xs font-bold text-[#020B2D] flex items-center gap-1.5">
                  <Paperclip className="h-3.5 w-3.5" />
                  Share Reports &amp; Clinical Images ({sharedFiles.length})
                </h4>

                <div className="flex items-end gap-1.5">
                  <div className="flex-1">
                    <Select
                      label="Attach Released Report"
                      value={selectedReportRef}
                      onChange={(e) => setSelectedReportRef(e.target.value)}
                      options={[
                        { value: '', label: 'Select lab/rad report...' },
                        ...releasedLabReports.map((r) => ({
                          value: `lab:${r.id}`,
                          label: `Lab: ${r.testName} (${r.accessionNumber})`,
                        })),
                        ...releasedRadReports.map((r) => ({
                          value: `rad:${r.id}`,
                          label: `Rad: ${r.studyName} (${r.accessionNumber})`,
                        })),
                      ]}
                    />
                  </div>
                  <Button variant="outline" size="sm" onClick={handleShareReport} disabled={!selectedReportRef}>
                    Share
                  </Button>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <Input
                    label="Image Title"
                    placeholder="e.g. Skin rash photo.jpg"
                    value={imageTitle}
                    onChange={(e) => setImageTitle(e.target.value)}
                  />
                  <Input
                    label="Notes"
                    placeholder="Left forearm view"
                    value={imageSummary}
                    onChange={(e) => setImageSummary(e.target.value)}
                  />
                </div>
                <Button variant="outline" size="sm" onClick={handleShareImage} disabled={!imageTitle.trim()}>
                  Share Image Metadata
                </Button>

                <div className="space-y-1 max-h-24 overflow-y-auto">
                  {sharedFiles.map((f) => (
                    <div key={f.id} className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px]">
                      <span className="font-bold text-[#020B2D]">{f.title}</span> · {f.uploadedByName}
                      <div className="text-slate-600 truncate">{f.summary}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT: DOCTOR CLINICAL SIDE PANEL (PINNED BANNER, ALLERGIES, VITALS, PREV NOTES, SOAP & E-RX) */}
          {participantRole === 'doctor' && (
            <div className="lg:col-span-6 space-y-3">
              <PatientBanner patient={patient} />

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-100 p-1">
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setSideTab('summary')}
                    className={`px-3 py-1.5 rounded text-xs font-semibold cursor-pointer ${
                      sideTab === 'summary' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Allergies, Vitals &amp; Notes
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenSoapAndRx('soap')}
                    className={`px-3 py-1.5 rounded text-xs font-semibold cursor-pointer ${
                      sideTab === 'soap' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    SOAP Note (EMR)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenSoapAndRx('rx')}
                    className={`px-3 py-1.5 rounded text-xs font-semibold cursor-pointer ${
                      sideTab === 'rx' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    E-Prescription
                  </button>
                </div>
              </div>

              {sideTab === 'summary' && (
                <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
                  {/* Allergies */}
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <div className="text-xs font-bold text-[#020B2D] mb-1.5">Coded Allergies ({allergies.length})</div>
                    {allergies.length === 0 ? (
                      <p className="text-xs text-slate-500">No active allergies recorded.</p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {allergies.map((a) => (
                          <StatusChip key={a.id} tone="red" label={`${a.substance} (${a.severity})`} />
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Latest Vitals */}
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <div className="text-xs font-bold text-[#020B2D] mb-1.5">Latest Recorded Vitals</div>
                    {latestVitals ? (
                      <div className="grid grid-cols-3 gap-2 text-xs">
                        <div className="rounded bg-slate-50 p-2">
                          <div className="text-[10px] text-slate-500">BP</div>
                          <div className="font-bold tabular-nums">{latestVitals.bpSystolic}/{latestVitals.bpDiastolic} mmHg</div>
                        </div>
                        <div className="rounded bg-slate-50 p-2">
                          <div className="text-[10px] text-slate-500">Pulse / SpO2</div>
                          <div className="font-bold tabular-nums">{latestVitals.pulseBpm} bpm · {latestVitals.spo2Percent}%</div>
                        </div>
                        <div className="rounded bg-slate-50 p-2">
                          <div className="text-[10px] text-slate-500">Temp / Wt</div>
                          <div className="font-bold tabular-nums">{latestVitals.temperatureF}°F · {latestVitals.weightKg}kg</div>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500">No prior vitals recorded.</p>
                    )}
                  </div>

                  {/* Previous Notes */}
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[#020B2D] flex items-center gap-1.5">
                        <FileText className="h-3.5 w-3.5" />
                        Previous Clinical Notes ({previousEncounters.length})
                      </span>
                      <Button variant="primary" size="sm" onClick={() => handleOpenSoapAndRx('soap')}>
                        Write Teleconsult SOAP &amp; Rx
                      </Button>
                    </div>
                    {previousEncounters.length === 0 ? (
                      <p className="text-xs text-slate-500">No prior encounter notes.</p>
                    ) : (
                      <div className="space-y-2">
                        {previousEncounters.slice(0, 4).map((enc) => (
                          <div key={enc.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-[#020B2D]">
                                {enc.visitDate} · {enc.doctorName}
                              </span>
                              <StatusChip tone={enc.status === 'signed' ? 'green' : 'amber'} label={enc.status} />
                            </div>
                            <div className="text-slate-700">{enc.subjective || enc.assessment || enc.plan || 'Draft encounter'}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {sideTab === 'soap' && emrSupport && (
                <div className="max-h-[540px] overflow-y-auto pr-1">
                  <SoapNotesSection
                    encounter={emrSupport.encounter}
                    templates={emrSupport.templates}
                    attendingDoctors={emrSupport.attendingDoctors}
                    onRefresh={localRefresh}
                  />
                </div>
              )}

              {sideTab === 'rx' && emrSupport && (
                <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
                  {/* UNVERIFIED Telemedicine Policy Notice & Restricted Drug Check */}
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-950 flex items-start gap-2">
                    <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-700" />
                    <div>
                      <strong>UNVERIFIED Telemedicine Rx Policy:</strong> Restricted schedules ({policy.restrictedDrugClasses.join(', ') || 'None'}).{' '}
                      {policy.legalDisclaimer}
                    </div>
                  </div>
                  {rxPolicyCheck && rxPolicyCheck.restrictedMatches.length > 0 && (
                    <div className="rounded-lg border border-red-300 bg-red-50 p-2.5 text-xs text-red-900 space-y-1">
                      <div className="font-bold flex items-center gap-1.5">
                        <ShieldAlert className="h-4 w-4 text-red-700" />
                        Restricted Drug Schedule Alert on Teleconsultation
                      </div>
                      {rxPolicyCheck.restrictedMatches.map((m, idx) => (
                        <div key={idx} className="text-[11px]">
                          <strong>{m.drugName}</strong> [{m.scheduleClass}]: {m.reason}
                        </div>
                      ))}
                    </div>
                  )}

                  <EPrescriptionPanel
                    encounter={emrSupport.encounter}
                    patient={emrSupport.chart.patient}
                    allergies={emrSupport.chart.allergies}
                    prescriptions={emrSupport.chart.prescriptions}
                    attendingDoctors={emrSupport.attendingDoctors}
                    onRefresh={() => {
                      // Link latest signed Rx onto teleconsult record
                      const latestRx = api.emr
                        .getPatientChart(session, tc.patientId)
                        .prescriptions.find((p) => p.encounterId === emrSupport.encounter.id);
                      if (latestRx && latestRx.status === 'signed') {
                        try {
                          api.telemedicine.linkSignedPrescription(session, tc.id, latestRx.id);
                        } catch {
                          // ignore
                        }
                      }
                      localRefresh();
                    }}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Completed Summary */}
        {tc.status === 'completed' && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-700" />
              <span>
                Teleconsultation completed · Duration: <strong>{tc.durationMinutes ?? 0} mins</strong> · Signed Rx appears automatically in Patient Portal.
              </span>
            </div>
            <Button variant="outline" size="sm" onClick={handleClose}>
              Done
            </Button>
          </div>
        )}
      </div>

      <VideoConsultModal
        open={liveVideoOpen}
        onClose={() => setLiveVideoOpen(false)}
        role={participantRole}
        provider={tc.videoProvider || 'jitsi'}
        meetingUrl={tc.meetingUrl || ''}
        participantName={session.userName}
        counterpartyName={participantRole === 'doctor' ? tc.patientName : tc.doctorName}
        departmentName={tc.departmentName}
        appointmentId={tc.appointmentId}
        teleconsultId={tc.id}
        hospitalId={tc.hospitalId}
        roomCode={tc.roomCode}
        scheduledDate={tc.scheduledDate}
        slotTime={tc.slotTime}
        sessionStatus={tc.status}
        onEndConsultation={
          participantRole === 'doctor' && tc.status !== 'completed' && tc.status !== 'cancelled'
            ? () => {
                handleOutcome('completed');
                setLiveVideoOpen(false);
              }
            : undefined
        }
      />
    </Modal>
  );
}
