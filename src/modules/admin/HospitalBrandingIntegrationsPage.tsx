import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import {
  Building2,
  Globe,
  CheckCircle2,
  Copy,
  Image as ImageIcon,
  MessageSquare,
  QrCode,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import { api } from '../../api';
import { integrationsClient } from '../../api/integrationsClient';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type {
  HospitalIntegrationPublicConfig,
  WhatsAppNotificationLog,
  WhatsAppRecipientRole,
  WhatsAppTemplateKey,
} from '../../types/integrations';
import type { LetterheadConfig } from '../../types/tenant';
import { isSafeImageUrl } from '../../components/common/HospitalBrandMark';
import {
  buildAppointmentWhatsAppMessage,
  buildVideoConsultWhatsAppMessage,
  buildWhatsAppShareUrl,
  DEFAULT_WHATSAPP_TEMPLATES,
  type SupportedMessageLang,
} from '../../utils/whatsappLink';
import { Button, EmptyState, Input, Select, StatusChip } from '../../components/ui';
import { DoctorMeetingLinksManager } from '../../components/telemedicine/DoctorMeetingLinksManager';
import { HospitalPaymentQrSettings } from '../../components/billing/HospitalPaymentQrSettings';
import { SmartWhatsAppTemplatesCard } from '../../components/common/SmartWhatsAppTemplatesCard';
import { HospitalDigitalPresenceBuilder } from '../../components/admin/HospitalDigitalPresenceBuilder';

type SettingsTab = 'branding' | 'payment_qr' | 'whatsapp' | 'google' | 'doctor_links' | 'digital_presence';

const WA_TEMPLATE_LABELS: { key: WhatsAppTemplateKey; label: string; desc: string }[] = [
  { key: 'patient_otp', label: 'Patient Login OTP (WhatsApp)', desc: 'Approved Meta authentication template for Patient Portal login' },
  { key: 'appointment_confirmation', label: 'Appointment Confirmation', desc: 'Sent to patient & doctor on booking' },
  { key: 'video_consultation_confirmation', label: 'Video Consultation Confirmation', desc: 'Sent with secure HMS join link for online visits' },
  { key: 'appointment_rescheduled', label: 'Appointment Rescheduled', desc: 'Sent when appointment slot changes' },
  { key: 'appointment_cancelled', label: 'Appointment Cancellation', desc: 'Sent when appointment is cancelled' },
  { key: 'appointment_reminder', label: 'Appointment Reminder', desc: 'Pre-visit reminder notification' },
  { key: 'doctor_delay', label: 'Doctor Delay Notice', desc: 'Notifies patient of updated wait time' },
  { key: 'doctor_ready', label: 'Doctor is Ready', desc: 'Sent when doctor calls next patient' },
  { key: 'join_teleconsultation', label: 'Join Teleconsultation', desc: 'Includes secure consultation join link' },
  { key: 'consultation_completed', label: 'Consultation Completed', desc: 'Post-visit summary & Rx link' },
  { key: 'followup_reminder', label: 'Follow-Up Reminder', desc: 'Upcoming follow-up reminder (no medical details)' },
  { key: 'payment_confirmation', label: 'Payment Confirmation', desc: 'Sent when online payment receipt is recorded' },
  { key: 'prescription_available', label: 'Prescription Available', desc: 'Alerts patient to open Patient Portal securely' },
  { key: 'lab_report_available', label: 'Lab Report Available', desc: 'Alerts patient when released lab report is ready' },
  { key: 'guest_invite', label: 'Guest Consultation Invite', desc: 'Secure link for unregistered patients/guests' },
  { key: 'guest_otp', label: 'Guest OTP Verification', desc: 'One-time 6-digit code for waiting room access' },
];

export function HospitalBrandingIntegrationsPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [tab, setTab] = useState<SettingsTab>('branding');
  const [tick, setTick] = useState(0);
  const [loadingCfg, setLoadingCfg] = useState(false);
  const [saving, setSaving] = useState(false);
  const [integrationCfg, setIntegrationCfg] = useState<HospitalIntegrationPublicConfig | null>(null);
  const [waLogs, setWaLogs] = useState<WhatsAppNotificationLog[]>([]);

  const hospital = useMemo(() => {
    void tick;
    if (!session) return undefined;
    const list = api.admin.getHospitals(session);
    return list.find((h) => h.id === session.hospitalId) ?? list[0];
  }, [session, tick]);

  // Branding state (strictly scoped to active hospital)
  const [hospName, setHospName] = useState('');
  const [hospPhone, setHospPhone] = useState('');
  const [hospEmail, setHospEmail] = useState('');
  const [hospWebsite, setHospWebsite] = useState('');
  const [hospLine1, setHospLine1] = useState('');
  const [hospCity, setHospCity] = useState('');
  const [hospState, setHospState] = useState('');
  const [hospPin, setHospPin] = useState('');
  const [letterhead, setLetterhead] = useState<LetterheadConfig>({
    headerTitle: '',
    headerSubtitle: '',
    registrationLine: '',
    footerLine: '',
    primaryColor: '#020B2D',
    accentColor: '#12D9FF',
    showLogoOnPortals: true,
  });

  // WhatsApp state
  const [waEnabled, setWaEnabled] = useState(false);
  const [waPhoneNumberId, setWaPhoneNumberId] = useState('');
  const [waBusinessId, setWaBusinessId] = useState('');
  const [waApiVersion, setWaApiVersion] = useState('v21.0');
  const [waSenderName, setWaSenderName] = useState('');
  const [waReceptionPhone, setWaReceptionPhone] = useState('');
  const [waAccessToken, setWaAccessToken] = useState('');
  const [waVerifyToken, setWaVerifyToken] = useState('');
  const [waTemplateLanguage, setWaTemplateLanguage] = useState('en');
  const [waLinkExpiryHours, setWaLinkExpiryHours] = useState('24');
  const [waEnableReminders, setWaEnableReminders] = useState(true);
  const [waEnableCancelAlerts, setWaEnableCancelAlerts] = useState(true);
  const [waEnableRescheduleAlerts, setWaEnableRescheduleAlerts] = useState(true);
  const [waAllowManualResend, setWaAllowManualResend] = useState(true);
  const [testingWa, setTestingWa] = useState(false);
  const [waTestResult, setWaTestResult] = useState<{ ok: boolean; status: string; message: string } | null>(null);
  const [waTemplates, setWaTemplates] = useState<Record<WhatsAppTemplateKey, string>>({
    patient_otp: 'taqvion_patient_otp',
    appointment_confirmation: 'hms_appointment_confirmation',
    video_consultation_confirmation: 'hms_video_consult_confirmation',
    appointment_rescheduled: 'hms_appointment_rescheduled',
    appointment_cancelled: 'hms_appointment_cancelled',
    appointment_reminder: 'hms_appointment_reminder',
    doctor_delay: 'hms_doctor_delay',
    doctor_ready: 'hms_doctor_ready',
    join_teleconsultation: 'hms_join_teleconsultation',
    consultation_completed: 'hms_consultation_completed',
    followup_reminder: 'hms_followup_reminder',
    payment_confirmation: 'hms_payment_confirmation',
    prescription_available: 'hms_prescription_available',
    lab_report_available: 'hms_lab_report_available',
    guest_invite: 'hms_guest_teleconsult_invite',
    guest_otp: 'hms_guest_otp_code',
  });

  // Universal Send-to-Any-Number state
  const [anyPhone, setAnyPhone] = useState('');
  const [anyName, setAnyName] = useState('');
  const [anyRole, setAnyRole] = useState<WhatsAppRecipientRole>('external');
  const [anyTemplate, setAnyTemplate] = useState<WhatsAppTemplateKey>('appointment_confirmation');
  const [anyConsent, setAnyConsent] = useState(false);
  const [sendingAny, setSendingAny] = useState(false);

  // Zero-API Click-to-WhatsApp Sharing & Telemedicine Settings
  const [manualWaPhone, setManualWaPhone] = useState('');
  const [manualWaName, setManualWaName] = useState('');
  const [manualWaText, setManualWaText] = useState('Your appointment is confirmed. Please contact reception for any help.');
  const [showAdvancedWaApi, setShowAdvancedWaApi] = useState(false);
  const [waShareEnabled, setWaShareEnabled] = useState(true);
  const [videoConsultEnabled, setVideoConsultEnabled] = useState(true);
  const [defaultCountryCode, setDefaultCountryCode] = useState('+91');
  const [patientJoinBeforeMins, setPatientJoinBeforeMins] = useState('15');
  const [doctorJoinBeforeMins, setDoctorJoinBeforeMins] = useState('30');
  const [allowReceptionJoin, setAllowReceptionJoin] = useState(false);
  const [allowRescheduling, setAllowRescheduling] = useState(true);
  const [enableWaitingRoom, setEnableWaitingRoom] = useState(true);
  const [templateEditLang, setTemplateEditLang] = useState<SupportedMessageLang>('en');
  const [customShareTemplates, setCustomShareTemplates] = useState<{ en?: string; hi?: string; gu?: string }>({});

  // Video Provider & Google Meet state
  const [gEmail, setGEmail] = useState('');
  const [gCalendarId, setGCalendarId] = useState('primary');
  const [gClientId, setGClientId] = useState('');
  const [gClientSecret, setGClientSecret] = useState('');
  const [gRefreshToken, setGRefreshToken] = useState('');
  const [gMode, setGMode] = useState<'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready'>('jitsi');
  const [jitsiEnabled, setJitsiEnabled] = useState(true);
  const [jitsiBaseUrl, setJitsiBaseUrl] = useState('https://meet.jit.si');
  const [jitsiRecordingDisabled, setJitsiRecordingDisabled] = useState(true);
  const [jitsiLiveStreamingDisabled, setJitsiLiveStreamingDisabled] = useState(true);
  const [testingVideo, setTestingVideo] = useState(false);
  const [videoTestResult, setVideoTestResult] = useState<{
    ok: boolean;
    message: string;
    status: 'ready' | 'not_configured' | 'future';
  } | null>(null);

  // Sync branding fields whenever active hospital switches
  useEffect(() => {
    if (!hospital) return;
    setHospName(hospital.name || '');
    setHospPhone(hospital.phone || '');
    setHospEmail(hospital.email || '');
    setHospWebsite(hospital.website || hospital.letterhead?.website || '');
    setHospLine1(hospital.address?.line1 || '');
    setHospCity(hospital.address?.city || '');
    setHospState(hospital.address?.state || '');
    setHospPin(hospital.address?.pinCode || '');
    setLetterhead({
      headerTitle: hospital.letterhead?.headerTitle || hospital.name || '',
      headerSubtitle: hospital.letterhead?.headerSubtitle || '',
      registrationLine: hospital.letterhead?.registrationLine || '',
      footerLine: hospital.letterhead?.footerLine || '',
      logoDataUrl: hospital.letterhead?.logoDataUrl,
      website: hospital.letterhead?.website || hospital.website || '',
      primaryColor: hospital.letterhead?.primaryColor || '#020B2D',
      accentColor: hospital.letterhead?.accentColor || '#12D9FF',
      showLogoOnPortals: hospital.letterhead?.showLogoOnPortals !== false,
    });
  }, [hospital?.id, hospital?.updatedAt]);

  const loadIntegrations = async () => {
    if (!hospital) return;
    setLoadingCfg(true);
    try {
      const [cfg, logs] = await Promise.all([
        integrationsClient.getConfig(hospital.id),
        integrationsClient.listWhatsAppLogs(hospital.id).catch(() => []),
      ]);
      setIntegrationCfg(cfg);
      setWaEnabled(cfg.whatsapp.enabled);
      setWaPhoneNumberId(cfg.whatsapp.phoneNumberId);
      setWaBusinessId(cfg.whatsapp.businessAccountId);
      setWaApiVersion(cfg.whatsapp.apiVersion);
      setWaSenderName(cfg.whatsapp.senderName);
      setWaReceptionPhone(cfg.whatsapp.receptionWhatsAppNumber || '');
      setWaTemplateLanguage(cfg.whatsapp.templateLanguage || 'en');
      setWaLinkExpiryHours(String(cfg.whatsapp.consultLinkExpiryHours || 24));
      setWaEnableReminders(cfg.whatsapp.enableReminders !== false);
      setWaEnableCancelAlerts(cfg.whatsapp.enableCancellationAlerts !== false);
      setWaEnableRescheduleAlerts(cfg.whatsapp.enableRescheduleAlerts !== false);
      setWaAllowManualResend(cfg.whatsapp.allowManualResend !== false);
      setWaShareEnabled(cfg.whatsapp.whatsappShareEnabled !== false);
      setVideoConsultEnabled(cfg.whatsapp.videoConsultEnabled !== false);
      setDefaultCountryCode(cfg.whatsapp.defaultCountryCode || '+91');
      setPatientJoinBeforeMins(String(cfg.whatsapp.patientJoinBeforeMinutes ?? 15));
      setDoctorJoinBeforeMins(String(cfg.whatsapp.doctorJoinBeforeMinutes ?? 30));
      setAllowReceptionJoin(Boolean(cfg.whatsapp.allowReceptionJoin));
      setAllowRescheduling(cfg.whatsapp.allowRescheduling !== false);
      setEnableWaitingRoom(cfg.whatsapp.enableWaitingRoom !== false);
      setCustomShareTemplates(cfg.whatsapp.customShareTemplates || {});
      setWaTemplates(cfg.whatsapp.templates);
      setGEmail(cfg.google.accountEmail);
      setGCalendarId(cfg.google.calendarId);
      setGMode(cfg.google.videoProviderMode);
      setJitsiEnabled(cfg.google.jitsiEnabled !== false);
      setJitsiBaseUrl(cfg.google.jitsiBaseUrl || 'https://meet.jit.si');
      setJitsiRecordingDisabled(cfg.google.jitsiRecordingDisabled !== false);
      setJitsiLiveStreamingDisabled(cfg.google.jitsiLiveStreamingDisabled !== false);
      setWaLogs(logs);
    } catch {
      // Backend might be unreachable in offline mode
    } finally {
      setLoadingCfg(false);
    }
  };

  useEffect(() => {
    void loadIntegrations();
  }, [hospital?.id]);

  if (!session || !hospital) return null;

  const canEditBranding = can('letterhead.update') || can('hospitals.update');
  const webhookUrl = `${typeof window !== 'undefined' ? window.location.origin : ''}/api/v1/webhooks/whatsapp`;

  const handleLogoUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp'].includes(file.type)) {
      pushToast({ variant: 'error', title: 'Invalid logo format', message: 'Upload PNG, JPG, SVG, or WebP.' });
      return;
    }
    if (file.size > 512 * 1024) {
      pushToast({ variant: 'error', title: 'Logo too large', message: 'Please keep the logo under 512 KB.' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && isSafeImageUrl(reader.result)) {
        setLetterhead((prev) => ({ ...prev, logoDataUrl: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveBranding = () => {
    if (!hospName.trim()) {
      pushToast({ variant: 'error', title: 'Hospital name is required' });
      return;
    }
    try {
      api.admin.updateHospital(session, hospital.id, {
        name: hospName.trim(),
        phone: hospPhone.trim(),
        email: hospEmail.trim(),
        website: hospWebsite.trim(),
        address: {
          line1: hospLine1.trim(),
          city: hospCity.trim(),
          state: hospState.trim(),
          pinCode: hospPin.trim(),
        },
      });
      api.admin.updateLetterhead(session, hospital.id, {
        ...letterhead,
        headerTitle: letterhead.headerTitle.trim() || hospName.trim(),
        website: hospWebsite.trim(),
      });
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: 'Hospital branding saved',
        message: `Logo & profile updated exclusively for ${hospName.trim()}.`,
      });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Save failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleSaveWhatsApp = async () => {
    setSaving(true);
    setWaTestResult(null);
    try {
      const cfg = await integrationsClient.saveWhatsAppConfig({
        hospitalId: hospital.id,
        enabled: waEnabled,
        phoneNumberId: waPhoneNumberId,
        businessAccountId: waBusinessId,
        apiVersion: waApiVersion,
        senderName: waSenderName || hospital.name,
        receptionWhatsAppNumber: waReceptionPhone.trim(),
        accessToken: waAccessToken || undefined,
        webhookVerifyToken: waVerifyToken || undefined,
        templateLanguage: waTemplateLanguage,
        consultLinkExpiryHours: Math.max(1, Math.min(168, Number(waLinkExpiryHours) || 24)),
        enableReminders: waEnableReminders,
        enableCancellationAlerts: waEnableCancelAlerts,
        enableRescheduleAlerts: waEnableRescheduleAlerts,
        allowManualResend: waAllowManualResend,
        whatsappShareEnabled: waShareEnabled,
        videoConsultEnabled,
        defaultCountryCode: defaultCountryCode.trim() || '+91',
        patientJoinBeforeMinutes: Math.max(0, Math.min(240, Number(patientJoinBeforeMins) || 15)),
        doctorJoinBeforeMinutes: Math.max(0, Math.min(240, Number(doctorJoinBeforeMins) || 30)),
        allowReceptionJoin,
        allowRescheduling,
        enableWaitingRoom,
        customShareTemplates,
        templates: waTemplates,
      });
      setIntegrationCfg(cfg);
      setWaAccessToken('');
      setWaVerifyToken('');
      setWaLinkExpiryHours(String(cfg.whatsapp.consultLinkExpiryHours || 24));
      pushToast({
        variant: 'success',
        title: 'Telemedicine & WhatsApp sharing settings saved',
        message: 'Zero-API Click-to-WhatsApp settings and templates updated for this hospital.',
      });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Save failed', message: err instanceof Error ? err.message : '' });
    } finally {
      setSaving(false);
    }
  };

  const handleTestWhatsApp = async () => {
    setTestingWa(true);
    setWaTestResult(null);
    try {
      const res = await integrationsClient.testWhatsAppConfig(hospital.id);
      setWaTestResult(res);
      pushToast({
        variant: res.ok ? 'success' : 'warning',
        title: res.ok ? 'WhatsApp configuration verified' : 'WhatsApp configuration incomplete',
        message: res.message,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to test WhatsApp configuration.';
      setWaTestResult({ ok: false, status: 'not_configured', message: msg });
      pushToast({ variant: 'error', title: 'Test failed', message: msg });
    } finally {
      setTestingWa(false);
    }
  };

  const handleSendAnyWhatsApp = async () => {
    if (!anyPhone.trim()) {
      pushToast({ variant: 'error', title: 'Enter a valid WhatsApp number with country code' });
      return;
    }
    if (!anyConsent) {
      pushToast({ variant: 'error', title: 'Confirm recipient WhatsApp consent before sending' });
      return;
    }
    setSendingAny(true);
    try {
      const res = await integrationsClient.sendWhatsAppToAnyNumber({
        hospitalId: hospital.id,
        templateKey: anyTemplate,
        recipientRole: anyRole,
        recipientName: anyName.trim() || 'Guest',
        recipientPhone: anyPhone.trim(),
        consentConfirmed: true,
        variables: {
          hospitalName: hospital.name,
          patientName: anyName.trim() || 'Guest',
          doctorName: 'Care Team',
          date: new Date().toISOString().slice(0, 10),
          time: '10:00',
        },
      });
      pushToast({
        variant: res.delivered ? 'success' : 'warning',
        title: res.delivered ? 'WhatsApp message sent' : 'Delivery not completed',
        message: res.log.lastError || `Status: ${res.log.status}`,
      });
      void loadIntegrations();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Send failed', message: err instanceof Error ? err.message : '' });
    } finally {
      setSendingAny(false);
    }
  };

  const handleRetryLog = async (logId: string) => {
    try {
      const res = await integrationsClient.retryWhatsAppLog(logId);
      pushToast({
        variant: res.delivered ? 'success' : 'warning',
        title: res.delivered ? 'Message sent on retry' : 'Retry attempted',
        message: res.log.lastError || `Status: ${res.log.status}`,
      });
      void loadIntegrations();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Retry failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleSaveGoogle = async () => {
    if (gClientId.trim() && gClientId.trim().includes('@')) {
      pushToast({
        variant: 'error',
        title: 'Invalid OAuth Client ID',
        message: 'OAuth Client ID and Gmail address are different values. Use a Google OAuth Client ID (ending in .apps.googleusercontent.com), not an email address.',
      });
      return;
    }
    if (jitsiBaseUrl.trim()) {
      try {
        const u = new URL(jitsiBaseUrl.trim());
        if (u.protocol !== 'https:') {
          pushToast({
            variant: 'error',
            title: 'HTTPS required',
            message: 'Jitsi Base URL must start with https:// (e.g., https://meet.jit.si).',
          });
          return;
        }
      } catch {
        pushToast({
          variant: 'error',
          title: 'Invalid Jitsi Base URL',
          message: 'Enter a valid HTTPS URL such as https://meet.jit.si.',
        });
        return;
      }
    }
    setSaving(true);
    setVideoTestResult(null);
    try {
      const cfg = await integrationsClient.saveGoogleConfig({
        hospitalId: hospital.id,
        accountEmail: gEmail,
        calendarId: gCalendarId || 'primary',
        clientId: gClientId || undefined,
        clientSecret: gClientSecret || undefined,
        refreshToken: gRefreshToken || undefined,
        jitsiEnabled,
        jitsiBaseUrl: jitsiBaseUrl.trim() || 'https://meet.jit.si',
        jitsiRecordingDisabled,
        jitsiLiveStreamingDisabled,
        videoProviderMode: gMode,
      });
      setIntegrationCfg(cfg);
      setGClientSecret('');
      setGRefreshToken('');
      setJitsiBaseUrl(cfg.google.jitsiBaseUrl || 'https://meet.jit.si');
      pushToast({
        variant: 'success',
        title: 'Video provider settings saved',
        message:
          gMode === 'google_meet_manual'
            ? 'Doctor-Wise Manual Google Meet mode is active. No Google OAuth or Calendar API is required.'
            : gMode === 'jitsi'
              ? cfg.google.jitsiEnabled !== false
                ? 'Jitsi Meet is enabled and ready to generate secure appointment rooms.'
                : 'Saved. Enable Jitsi Meet to start creating rooms.'
              : gMode === 'manual'
                ? 'Manual Verified Meeting Link mode is active.'
                : gMode === 'google_meet'
                  ? cfg.google.connected
                    ? 'Ready to generate real Google Meet links for teleconsultations.'
                    : 'Saved. Add a valid OAuth Client ID, Client Secret, and Refresh Token to enable Google Meet.'
                  : 'Saved as WebRTC (Future Integration).',
      });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Save failed', message: err instanceof Error ? err.message : '' });
    } finally {
      setSaving(false);
    }
  };

  const handleTestVideoConfig = async () => {
    setTestingVideo(true);
    setVideoTestResult(null);
    try {
      const res = await integrationsClient.testVideoConfig({
        hospitalId: hospital.id,
        provider: gMode,
        jitsiBaseUrl: jitsiBaseUrl.trim() || 'https://meet.jit.si',
      });
      setVideoTestResult({ ok: res.ok, message: res.message, status: res.status });
      pushToast({
        variant: res.ok && res.status === 'ready' ? 'success' : 'warning',
        title: 'Video configuration check',
        message: res.message,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to test video configuration.';
      setVideoTestResult({ ok: false, message: msg, status: 'not_configured' });
      pushToast({ variant: 'error', title: 'Test failed', message: msg });
    } finally {
      setTestingVideo(false);
    }
  };

  const handleDisconnectGoogle = async () => {
    setSaving(true);
    try {
      const cfg = await integrationsClient.saveGoogleConfig({ hospitalId: hospital.id, disconnect: true });
      setIntegrationCfg(cfg);
      pushToast({ variant: 'info', title: 'Google Calendar & Meet disconnected' });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Disconnect failed', message: err instanceof Error ? err.message : '' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Hospital Branding &amp; Integrations</h1>
          <p className="text-xs text-slate-600">
            Strictly isolated configuration for <strong>{hospital.name}</strong> — logo, branding, WhatsApp Cloud API, and Google Meet.
          </p>
        </div>
        <Button variant="outline" size="sm" leftIcon={<RefreshCw className="h-3.5 w-3.5" />} onClick={loadIntegrations} isLoading={loadingCfg}>
          Refresh Status
        </Button>
      </div>

      {/* Tabs */}
      <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-white p-1 gap-1">
        {[
          { id: 'branding' as SettingsTab, label: 'Logo & Branding', icon: Building2 },
          { id: 'payment_qr' as SettingsTab, label: 'Billing & Payment QR', icon: QrCode },
          { id: 'whatsapp' as SettingsTab, label: 'WhatsApp Sharing & Telemedicine', icon: MessageSquare },
          { id: 'google' as SettingsTab, label: 'Telemedicine & Video Settings', icon: Video },
          { id: 'doctor_links' as SettingsTab, label: 'Doctor Meeting Links', icon: ShieldCheck },
          { id: 'digital_presence' as SettingsTab, label: 'Digital Presence & Web', icon: Globe },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer ${
                tab === t.id ? 'bg-[#020B2D] text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* BRANDING TAB */}
      {tab === 'branding' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-5 space-y-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-[#020B2D]">Hospital Identity &amp; Logo</h2>
              {canEditBranding && (
                <Button variant="primary" size="sm" leftIcon={<Save className="h-4 w-4" />} onClick={handleSaveBranding}>
                  Save Branding
                </Button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4">
              <div className="sm:col-span-3 flex justify-center">
                {letterhead.logoDataUrl && isSafeImageUrl(letterhead.logoDataUrl) ? (
                  <img
                    src={letterhead.logoDataUrl}
                    alt={`${hospName} logo`}
                    className="h-24 w-24 rounded-xl border border-slate-200 bg-white object-contain p-1.5"
                  />
                ) : (
                  <div className="flex h-24 w-24 items-center justify-center rounded-xl bg-[#020B2D] text-[#12D9FF]">
                    <ImageIcon className="h-8 w-8" />
                  </div>
                )}
              </div>
              <div className="sm:col-span-9 space-y-2">
                <div className="text-xs font-bold text-[#020B2D]">Upload Hospital Logo</div>
                <p className="text-[11px] text-slate-600">
                  Appears exclusively inside <strong>{hospName}</strong> across dashboard, appointment confirmations, Patient &amp; Doctor portals, Digital Waiting Room, Telemedicine, and PDF prescriptions/reports. Max 512 KB.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#020B2D] hover:bg-slate-100 cursor-pointer">
                    <Upload className="h-3.5 w-3.5" />
                    Choose Logo File
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/svg+xml,image/webp"
                      onChange={handleLogoUpload}
                      className="hidden"
                      disabled={!canEditBranding}
                    />
                  </label>
                  {letterhead.logoDataUrl && canEditBranding && (
                    <Button
                      variant="ghost"
                      size="sm"
                      leftIcon={<Trash2 className="h-3.5 w-3.5 text-red-600" />}
                      onClick={() => setLetterhead((l) => ({ ...l, logoDataUrl: undefined }))}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="Hospital Name" value={hospName} onChange={(e) => setHospName(e.target.value)} disabled={!canEditBranding} />
              <Input label="Contact Number" value={hospPhone} onChange={(e) => setHospPhone(e.target.value)} disabled={!canEditBranding} />
              <Input label="Official Email" value={hospEmail} onChange={(e) => setHospEmail(e.target.value)} disabled={!canEditBranding} />
              <Input label="Website URL" value={hospWebsite} onChange={(e) => setHospWebsite(e.target.value)} placeholder="https://yourhospital.com" disabled={!canEditBranding} />
              <div className="sm:col-span-2">
                <Input label="Street Address" value={hospLine1} onChange={(e) => setHospLine1(e.target.value)} disabled={!canEditBranding} />
              </div>
              <Input label="City" value={hospCity} onChange={(e) => setHospCity(e.target.value)} disabled={!canEditBranding} />
              <div className="grid grid-cols-2 gap-2">
                <Input label="State" value={hospState} onChange={(e) => setHospState(e.target.value)} disabled={!canEditBranding} />
                <Input label="PIN Code" value={hospPin} onChange={(e) => setHospPin(e.target.value)} disabled={!canEditBranding} />
              </div>
              <Input label="Letterhead Title" value={letterhead.headerTitle} onChange={(e) => setLetterhead((l) => ({ ...l, headerTitle: e.target.value }))} disabled={!canEditBranding} />
              <Input label="Tagline / Subtitle" value={letterhead.headerSubtitle} onChange={(e) => setLetterhead((l) => ({ ...l, headerSubtitle: e.target.value }))} disabled={!canEditBranding} />
              <Input label="Registration & GSTIN Line" value={letterhead.registrationLine} onChange={(e) => setLetterhead((l) => ({ ...l, registrationLine: e.target.value }))} disabled={!canEditBranding} />
              <Input label="Footer Helpline / Address" value={letterhead.footerLine} onChange={(e) => setLetterhead((l) => ({ ...l, footerLine: e.target.value }))} disabled={!canEditBranding} />
            </div>

            <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
              <input
                type="checkbox"
                checked={letterhead.showLogoOnPortals !== false}
                onChange={(e) => setLetterhead((l) => ({ ...l, showLogoOnPortals: e.target.checked }))}
                disabled={!canEditBranding}
                className="accent-[#020B2D]"
              />
              Display uploaded logo on Patient Portal, Doctor Portal, Waiting Room &amp; Telemedicine screens
            </label>
          </div>

          {/* Live Brand Isolation Preview */}
          <div className="lg:col-span-4 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="text-xs font-bold text-[#020B2D] flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-emerald-700" />
                Live Portal &amp; Letterhead Preview
              </div>
              <div className="rounded-xl border border-slate-200 p-4 space-y-2 bg-slate-50">
                <div className="flex items-center gap-3">
                  {letterhead.logoDataUrl && isSafeImageUrl(letterhead.logoDataUrl) ? (
                    <img src={letterhead.logoDataUrl} alt="Preview logo" className="h-12 w-12 rounded-lg bg-white border border-slate-200 object-contain p-1" />
                  ) : (
                    <div className="h-12 w-12 rounded-lg bg-[#020B2D] text-[#12D9FF] flex items-center justify-center font-bold">
                      {(hospName || 'H')[0]}
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[#020B2D] truncate">{letterhead.headerTitle || hospName}</div>
                    <div className="text-[11px] text-slate-500 truncate">{letterhead.headerSubtitle || 'Multi-Specialty Care'}</div>
                  </div>
                </div>
                <div className="border-t border-slate-200 pt-2 text-[11px] text-slate-600 space-y-0.5">
                  <div>{[hospLine1, hospCity, hospState, hospPin].filter(Boolean).join(', ')}</div>
                  <div>{hospPhone} · {hospEmail}</div>
                  {hospWebsite && <div className="text-cyan-800">{hospWebsite}</div>}
                </div>
              </div>
              <div className="text-[11px] text-slate-500">
                Tenant ID: <span className="font-mono">{hospital.tenantId}</span> · Hospital ID: <span className="font-mono">{hospital.id}</span>. Strictly isolated from all other hospitals.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* WHATSAPP SHARING & TELEMEDICINE TAB (ZERO API REQUIRED) */}
      {tab === 'whatsapp' && (
        <div className="space-y-6">
          {/* Primary Zero-API Settings Card */}
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">WhatsApp Sharing &amp; Telemedicine Settings (Zero API Required)</h2>
                <p className="text-xs text-slate-700">
                  Uses Click-to-WhatsApp (<code className="font-mono">wa.me</code>) and secure HMS video room links. No Meta Developer Account, Access Token, or Webhook required.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip tone={waShareEnabled && videoConsultEnabled ? 'green' : 'amber'} label={waShareEnabled ? 'Ready to Use (No API)' : 'Sharing Disabled'} />
                <Button variant="outline" size="sm" leftIcon={<Video className="h-3.5 w-3.5" />} isLoading={testingVideo} onClick={handleTestVideoConfig}>
                  Test Consultation Room
                </Button>
                <Button variant="primary" size="sm" leftIcon={<Save className="h-3.5 w-3.5" />} isLoading={saving} onClick={handleSaveWhatsApp}>
                  Save Settings
                </Button>
              </div>
            </div>

            {videoTestResult && (
              <div className={`rounded-lg border px-3 py-2 text-xs ${videoTestResult.ok && videoTestResult.status === 'ready' ? 'border-emerald-200 bg-white text-emerald-950' : 'border-amber-200 bg-amber-50 text-amber-950'}`}>
                <strong>Consultation Room Check:</strong> {videoTestResult.message}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <Input label="Default Country Code" value={defaultCountryCode} onChange={(e) => setDefaultCountryCode(e.target.value)} placeholder="+91" />
              <Input label="Consultation Link Expiry (Hours)" type="number" min="1" max="168" value={waLinkExpiryHours} onChange={(e) => setWaLinkExpiryHours(e.target.value)} />
              <Input label="Patient Join Before (Mins)" type="number" min="0" max="240" value={patientJoinBeforeMins} onChange={(e) => setPatientJoinBeforeMins(e.target.value)} />
              <Input label="Doctor Join Before (Mins)" type="number" min="0" max="240" value={doctorJoinBeforeMins} onChange={(e) => setDoctorJoinBeforeMins(e.target.value)} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 rounded-lg border border-emerald-200 bg-white p-3 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-800">
                <input type="checkbox" checked={videoConsultEnabled} onChange={(e) => setVideoConsultEnabled(e.target.checked)} className="accent-[#020B2D]" />
                Video Consult Enabled
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-800">
                <input type="checkbox" checked={waShareEnabled} onChange={(e) => setWaShareEnabled(e.target.checked)} className="accent-[#020B2D]" />
                WhatsApp Click-to-Share
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-800">
                <input type="checkbox" checked={enableWaitingRoom} onChange={(e) => setEnableWaitingRoom(e.target.checked)} className="accent-[#020B2D]" />
                Enable Waiting Room
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-800">
                <input type="checkbox" checked={allowRescheduling} onChange={(e) => setAllowRescheduling(e.target.checked)} className="accent-[#020B2D]" />
                Allow Rescheduling
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-800">
                <input type="checkbox" checked={allowReceptionJoin} onChange={(e) => setAllowReceptionJoin(e.target.checked)} className="accent-[#020B2D]" />
                Allow Reception Join
              </label>
            </div>

            {/* Editable EN / HI / GU WhatsApp Message Templates */}
            <div className="rounded-lg border border-emerald-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-[#020B2D]">Editable WhatsApp Message Template</div>
                  <div className="text-[11px] text-slate-500">
                    Placeholders: <code className="font-mono">{'{patient_name} {patient_uhid} {doctor_name} {department_name} {appointment_date} {appointment_time} {appointment_id} {secure_patient_consultation_link} {hospital_name}'}</code>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {(['en', 'hi', 'gu'] as SupportedMessageLang[]).map((lng) => (
                    <button
                      key={lng}
                      type="button"
                      onClick={() => setTemplateEditLang(lng)}
                      className={`rounded px-2.5 py-1 text-[11px] font-bold uppercase cursor-pointer ${
                        templateEditLang === lng ? 'bg-[#020B2D] text-white' : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {lng === 'en' ? 'English' : lng === 'hi' ? 'Hindi' : 'Gujarati'}
                    </button>
                  ))}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setCustomShareTemplates((prev) => ({
                        ...prev,
                        [templateEditLang]: '',
                      }))
                    }
                  >
                    Reset Default
                  </Button>
                </div>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <textarea
                  rows={8}
                  value={customShareTemplates[templateEditLang] || DEFAULT_WHATSAPP_TEMPLATES[templateEditLang]}
                  onChange={(e) =>
                    setCustomShareTemplates((prev) => ({
                      ...prev,
                      [templateEditLang]: e.target.value,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-[11px] text-slate-900 focus:border-[#020B2D] focus:outline-none"
                />
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-800 whitespace-pre-wrap">
                  <div className="text-[10px] font-bold uppercase text-slate-500 mb-1.5">Live WhatsApp Preview</div>
                  {buildVideoConsultWhatsAppMessage({
                    hospitalName: hospital.name,
                    patientName: 'Rajesh Patel',
                    patientUhid: 'UHID-1042',
                    doctorName: 'Dr. Mehta',
                    departmentName: 'General Medicine',
                    appointmentDate: new Date().toISOString().slice(0, 10),
                    slotTime: '11:30',
                    roomCode: 'TC-9041',
                    joinUrl: `${typeof window !== 'undefined' ? window.location.origin : 'https://hospital.example'}/teleconsult/patient/demo-token`,
                    language: templateEditLang,
                    customTemplate: customShareTemplates[templateEditLang] || undefined,
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Quick Manual Message Tester */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">Quick Manual WhatsApp Test Share</h2>
                <p className="text-xs text-slate-600">
                  Opens WhatsApp / WhatsApp Web directly with your pre-filled message.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="WhatsApp Mobile Number (optional)"
                value={manualWaPhone}
                onChange={(e) => setManualWaPhone(e.target.value)}
                placeholder="e.g., 9876543210 (leave blank to pick contact)"
              />
              <Input
                label="Recipient Name (optional)"
                value={manualWaName}
                onChange={(e) => setManualWaName(e.target.value)}
                placeholder="Patient, Doctor, or Guest name"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700">Message Text (do not include diagnosis or prescription details)</label>
              <textarea
                rows={3}
                value={manualWaText}
                onChange={(e) => setManualWaText(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#020B2D] focus:outline-none"
                placeholder="Type your appointment or video consultation message..."
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <a
                href={buildWhatsAppShareUrl(
                  manualWaPhone,
                  buildAppointmentWhatsAppMessage({
                    hospitalName: hospital.name,
                    hospitalPhone: hospital.phone,
                    recipientName: manualWaName,
                    customText: manualWaText,
                  }),
                  defaultCountryCode
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#25D366] hover:bg-[#1fb858] px-4 py-2 text-xs font-bold text-white transition-colors"
              >
                <MessageSquare className="h-4 w-4" />
                Open in WhatsApp
              </a>
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Copy className="h-3.5 w-3.5" />}
                onClick={() => {
                  const msg = buildAppointmentWhatsAppMessage({
                    hospitalName: hospital.name,
                    hospitalPhone: hospital.phone,
                    recipientName: manualWaName,
                    customText: manualWaText,
                  });
                  void navigator.clipboard?.writeText(msg);
                  pushToast({ variant: 'info', title: 'Message copied' });
                }}
              >
                Copy Message
              </Button>
            </div>
          </div>

          <SmartWhatsAppTemplatesCard
            hospitalName={hospital.name}
            hospitalPhone={hospital.phone}
          />

          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-5 py-3">
            <div className="text-xs text-slate-700">
              <strong className="text-[#020B2D]">Legacy / Optional: Automatic WhatsApp Business Cloud API</strong> — NOT required for Click-to-WhatsApp appointment sharing.
            </div>
            <Button variant="outline" size="sm" onClick={() => setShowAdvancedWaApi((v) => !v)}>
              {showAdvancedWaApi ? 'Hide Optional API Settings' : 'Show Optional API Settings'}
            </Button>
          </div>

          {showAdvancedWaApi && (
          <>
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">Official WhatsApp Business Cloud API (Optional)</h2>
                <p className="text-xs text-slate-600">
                  API tokens are stored strictly on the backend server and never exposed to browsers.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip
                  tone={integrationCfg?.whatsapp.hasAccessToken && waEnabled ? 'green' : 'amber'}
                  label={
                    integrationCfg?.whatsapp.hasAccessToken && waEnabled
                      ? `Connected (••••${integrationCfg.whatsapp.tokenLast4})`
                      : 'Setup Required'
                  }
                />
                <Button variant="outline" size="sm" leftIcon={<ShieldCheck className="h-4 w-4" />} isLoading={testingWa} onClick={handleTestWhatsApp}>
                  Test Configuration
                </Button>
                <Button variant="primary" size="sm" leftIcon={<Save className="h-4 w-4" />} isLoading={saving} onClick={handleSaveWhatsApp}>
                  Save Settings
                </Button>
              </div>
            </div>

            {waTestResult && (
              <div
                className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                  waTestResult.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                    : 'border-amber-200 bg-amber-50 text-amber-950'
                }`}
              >
                {waTestResult.message}
              </div>
            )}

            <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
              <input
                type="checkbox"
                checked={waEnabled}
                onChange={(e) => setWaEnabled(e.target.checked)}
                className="accent-[#020B2D]"
              />
              Enable automated WhatsApp notifications for appointments, waiting room &amp; teleconsultations
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <Input label="Phone Number ID" value={waPhoneNumberId} onChange={(e) => setWaPhoneNumberId(e.target.value)} placeholder="e.g., 102938475612345" />
              <Input label="WhatsApp Business Account ID" value={waBusinessId} onChange={(e) => setWaBusinessId(e.target.value)} placeholder="e.g., 192837465019283" />
              <Input label="Graph API Version" value={waApiVersion} onChange={(e) => setWaApiVersion(e.target.value)} placeholder="v21.0" />
              <Input label="Display Sender Name" value={waSenderName} onChange={(e) => setWaSenderName(e.target.value)} placeholder={hospital.name} />
              <Input
                label="Reception WhatsApp Number (E.164)"
                value={waReceptionPhone}
                onChange={(e) => setWaReceptionPhone(e.target.value)}
                placeholder="+919876543210"
              />
              <Input
                label={`Permanent Access Token ${integrationCfg?.whatsapp.hasAccessToken ? '(leave blank to keep)' : ''}`}
                type="password"
                value={waAccessToken}
                onChange={(e) => setWaAccessToken(e.target.value)}
                placeholder={integrationCfg?.whatsapp.hasAccessToken ? `Saved (••••${integrationCfg.whatsapp.tokenLast4})` : 'EAAG...'}
              />
              <Input
                label={`Webhook Verify Token ${integrationCfg?.whatsapp.webhookVerifyTokenSet ? '(configured)' : ''}`}
                type="password"
                value={waVerifyToken}
                onChange={(e) => setWaVerifyToken(e.target.value)}
                placeholder="Custom verify string"
              />
              <Select
                label="Template Language"
                value={waTemplateLanguage}
                onChange={(e) => setWaTemplateLanguage(e.target.value)}
                options={[
                  { value: 'en', label: 'English (en)' },
                  { value: 'hi', label: 'Hindi (hi)' },
                  { value: 'gu', label: 'Gujarati (gu)' },
                ]}
              />
              <Input
                label="Consultation Link Expiry (Hours)"
                type="number"
                min="1"
                max="168"
                value={waLinkExpiryHours}
                onChange={(e) => setWaLinkExpiryHours(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-800">
                <input
                  type="checkbox"
                  checked={waEnableReminders}
                  onChange={(e) => setWaEnableReminders(e.target.checked)}
                  className="accent-[#020B2D]"
                />
                Appointment Reminders
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-800">
                <input
                  type="checkbox"
                  checked={waEnableCancelAlerts}
                  onChange={(e) => setWaEnableCancelAlerts(e.target.checked)}
                  className="accent-[#020B2D]"
                />
                Cancellation Alerts
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-800">
                <input
                  type="checkbox"
                  checked={waEnableRescheduleAlerts}
                  onChange={(e) => setWaEnableRescheduleAlerts(e.target.checked)}
                  className="accent-[#020B2D]"
                />
                Reschedule Alerts
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-800">
                <input
                  type="checkbox"
                  checked={waAllowManualResend}
                  onChange={(e) => setWaAllowManualResend(e.target.checked)}
                  className="accent-[#020B2D]"
                />
                Allow Manual Resend
              </label>
            </div>

            {/* Webhook callback URL */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold text-[#020B2D]">Meta Webhook Callback URL: </span>
                <span className="font-mono text-slate-700">{webhookUrl}</span>
              </div>
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Copy className="h-3.5 w-3.5" />}
                onClick={() => {
                  void navigator.clipboard?.writeText(webhookUrl);
                  pushToast({ variant: 'info', title: 'Webhook URL copied' });
                }}
              >
                Copy URL
              </Button>
            </div>

            {/* Approved Template Mappings */}
            <div className="pt-2 space-y-2">
              <h3 className="text-xs font-bold text-[#020B2D] uppercase tracking-wider">Approved Meta Template Names</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {WA_TEMPLATE_LABELS.map((tpl) => (
                  <div key={tpl.key} className="rounded-lg border border-slate-200 p-3 space-y-1">
                    <div className="text-xs font-bold text-[#020B2D]">{tpl.label}</div>
                    <div className="text-[11px] text-slate-500">{tpl.desc}</div>
                    <input
                      value={waTemplates[tpl.key] || ''}
                      onChange={(e) => setWaTemplates((prev) => ({ ...prev, [tpl.key]: e.target.value }))}
                      className="hms-focus mt-1 h-8 w-full rounded border border-slate-300 px-2 font-mono text-xs"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Universal Send WhatsApp to ANY Valid Number */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div>
              <h3 className="text-sm font-bold text-[#020B2D]">Send Template Message to Any WhatsApp Number</h3>
              <p className="text-xs text-slate-600">
                Works with any valid international WhatsApp number (registered or unregistered patients, doctors, reception, staff, external clients, or guests) with recipient consent.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <Input label="WhatsApp Number (with country code)" value={anyPhone} onChange={(e) => setAnyPhone(e.target.value)} placeholder="+919876543210" />
              <Input label="Recipient Name" value={anyName} onChange={(e) => setAnyName(e.target.value)} placeholder="e.g. Guest / Client" />
              <Select
                label="Recipient Type"
                value={anyRole}
                onChange={(e) => setAnyRole(e.target.value as WhatsAppRecipientRole)}
                options={[
                  { value: 'patient', label: 'Patient (New / Registered)' },
                  { value: 'guest', label: 'Guest' },
                  { value: 'external', label: 'External Client' },
                  { value: 'doctor', label: 'Doctor' },
                  { value: 'reception', label: 'Reception' },
                  { value: 'admin', label: 'Hospital Admin' },
                  { value: 'staff', label: 'Staff' },
                ]}
              />
              <Select
                label="Template"
                value={anyTemplate}
                onChange={(e) => setAnyTemplate(e.target.value as WhatsAppTemplateKey)}
                options={WA_TEMPLATE_LABELS.map((t) => ({ value: t.key, label: t.label }))}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={anyConsent}
                  onChange={(e) => setAnyConsent(e.target.checked)}
                  className="accent-[#020B2D]"
                />
                I confirm the recipient has opted in to WhatsApp notifications per Meta messaging rules.
              </label>
              <Button variant="primary" size="sm" leftIcon={<MessageSquare className="h-3.5 w-3.5" />} isLoading={sendingAny} onClick={handleSendAnyWhatsApp}>
                Send WhatsApp Template
              </Button>
            </div>
          </div>

          {/* Delivery Logs Table */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#020B2D]">Notification Delivery Logs ({waLogs.length})</h3>
              <Button variant="outline" size="sm" onClick={loadIntegrations}>Refresh</Button>
            </div>
            {waLogs.length === 0 ? (
              <div className="p-8">
                <EmptyState title="No WhatsApp logs yet" description="Delivery statuses (sent, delivered, read, failed) appear here when appointments or teleconsultations trigger notifications." />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-4 py-2.5">Recipient</th>
                      <th className="px-4 py-2.5">Template</th>
                      <th className="px-4 py-2.5">Message Preview</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Attempts</th>
                      <th className="px-4 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {waLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="px-4 py-2.5">
                          <div className="font-bold text-[#020B2D]">{log.recipientName}</div>
                          <div className="text-[11px] font-mono text-slate-500">{log.recipientPhone} · {log.recipientRole}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px]">{log.templateName}</td>
                        <td className="px-4 py-2.5 max-w-xs">
                          <div className="truncate" title={log.messagePreview}>{log.messagePreview}</div>
                          {log.lastError && <div className="text-[10px] text-red-600 mt-0.5">{log.lastError}</div>}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusChip
                            tone={
                              log.status === 'read' || log.status === 'delivered'
                                ? 'green'
                                : log.status === 'sent'
                                  ? 'blue'
                                  : log.status === 'failed'
                                    ? 'red'
                                    : 'amber'
                            }
                            label={log.status}
                          />
                        </td>
                        <td className="px-4 py-2.5 tabular-nums">{log.attempts}/3</td>
                        <td className="px-4 py-2.5 text-right">
                          {log.status === 'failed' && log.attempts < 3 && (
                            <Button variant="outline" size="sm" onClick={() => handleRetryLog(log.id)}>
                              Retry
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          </>
          )}
        </div>
      )}

      {/* VIDEO PROVIDER & GOOGLE MEET TAB */}
      {tab === 'google' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#020B2D]">Video Provider Architecture &amp; Consultation Settings</h2>
              <p className="text-xs text-slate-600">
                Configure real video consultations with Jitsi Meet (no Google OAuth required), Google Meet (official Calendar API), or verified manual HTTPS links.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusChip
                tone={
                  integrationCfg?.google.videoProviderStatus === 'ready'
                    ? 'green'
                    : integrationCfg?.google.videoProviderStatus === 'future'
                      ? 'blue'
                      : 'amber'
                }
                label={
                  integrationCfg?.google.videoProviderMode === 'google_meet_manual'
                    ? 'Doctor-Wise Google Meet Ready'
                    : integrationCfg?.google.videoProviderMode === 'jitsi'
                      ? integrationCfg.google.jitsiEnabled !== false
                        ? 'Jitsi Meet Ready'
                        : 'Jitsi Disabled'
                      : integrationCfg?.google.videoProviderMode === 'manual'
                        ? 'Manual Link Ready'
                        : integrationCfg?.google.videoProviderMode === 'webrtc_ready'
                          ? 'Future Integration'
                          : integrationCfg?.google.connected
                            ? 'Google Meet Connected'
                            : 'Google Meet Not Connected'
                }
              />
              <Button variant="outline" size="sm" isLoading={testingVideo} onClick={handleTestVideoConfig}>
                Test Configuration
              </Button>
              <Button variant="primary" size="sm" leftIcon={<Save className="h-4 w-4" />} isLoading={saving} onClick={handleSaveGoogle}>
                Save Settings
              </Button>
            </div>
          </div>

          {videoTestResult && (
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                videoTestResult.ok && videoTestResult.status === 'ready'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                  : 'border-amber-200 bg-amber-50 text-amber-950'
              }`}
            >
              <strong>Configuration Test:</strong> {videoTestResult.message}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Select
              label="Video Provider Architecture"
              value={gMode}
              onChange={(e) => {
                setGMode(e.target.value as 'google_meet_manual' | 'google_meet' | 'jitsi' | 'manual' | 'webrtc_ready');
                setVideoTestResult(null);
              }}
              options={[
                { value: 'google_meet_manual', label: 'Google Meet — Doctor-Wise Manual Links (No API)' },
                { value: 'jitsi', label: 'Jitsi Meet (Opaque Secure Room)' },
                { value: 'google_meet', label: 'Google Meet (Official Calendar API — Optional)' },
                { value: 'manual', label: 'Manual Verified Meeting Link' },
                { value: 'webrtc_ready', label: 'WebRTC (Future Integration)' },
              ]}
            />
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700 flex flex-col justify-center">
              <div className="font-semibold text-[#020B2D]">Allowed Verified HTTPS Domains</div>
              <div className="font-mono text-[11px] text-slate-600 mt-0.5">
                {(integrationCfg?.google.allowedMeetingDomains || ['meet.google.com', 'meet.jit.si', '8x8.vc', 'zoom.us', 'daily.co']).join(', ')}
              </div>
            </div>
          </div>

          {gMode === 'google_meet_manual' && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 text-xs text-emerald-950">
                <div className="font-bold">Zero-API Doctor-Wise Google Meet Mode Active</div>
                <p>
                  No Google OAuth Client ID, Client Secret, or Calendar API is required. Configure each doctor&apos;s individual Google Meet URL below so multiple doctors can run parallel online consultations safely.
                </p>
              </div>
              <Button variant="primary" size="sm" onClick={() => setTab('doctor_links')}>
                Manage Doctor Meeting Links
              </Button>
            </div>
          )}

          {/* JITSI MEET SETTINGS */}
          <div className="rounded-xl border border-cyan-200 bg-cyan-50/40 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-[#020B2D]">Jitsi Meet Settings</h3>
                <p className="text-[11px] text-slate-600">
                  Generates a cryptographically random, non-guessable room identifier per appointment without requiring Google OAuth.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
                <input
                  type="checkbox"
                  checked={jitsiEnabled}
                  onChange={(e) => setJitsiEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                Enable Jitsi Meet
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Jitsi Base URL (HTTPS)"
                value={jitsiBaseUrl}
                onChange={(e) => setJitsiBaseUrl(e.target.value)}
                placeholder="https://meet.jit.si"
              />
              <div className="space-y-2 pt-1 text-xs text-slate-700">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={jitsiRecordingDisabled}
                    onChange={(e) => setJitsiRecordingDisabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  Recording disabled by default
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={jitsiLiveStreamingDisabled}
                    onChange={(e) => setJitsiLiveStreamingDisabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  Live streaming disabled by default
                </label>
              </div>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-950">
              <strong>Important Notice:</strong> The public <code className="font-mono">https://meet.jit.si</code> service does not guarantee hospital-grade privacy, 24×7 availability, authenticated room ownership, or server-enforced recording locks. For strict clinical governance, configure a self-hosted HTTPS Jitsi deployment above.
            </div>
          </div>

          {/* GOOGLE MEET (OFFICIAL CALENDAR API) */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-[#020B2D]">Google Calendar &amp; Meet (Optional — Official Calendar API)</h3>
                <p className="text-[11px] text-slate-600">
                  OAuth Client ID and Gmail address are different values. Do not enter an email address in the OAuth Client ID field.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <StatusChip
                  tone={integrationCfg?.google.connected ? 'green' : 'amber'}
                  label={integrationCfg?.google.connected ? 'Google Meet Connected' : 'Not Connected'}
                />
                {integrationCfg?.google.connected && (
                  <Button variant="outline" size="sm" onClick={handleDisconnectGoogle} disabled={saving}>
                    Disconnect
                  </Button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="Connected Google Account Email (Gmail)" value={gEmail} onChange={(e) => setGEmail(e.target.value)} placeholder="teleconsult@hospital.com" />
              <Input label="Google Calendar ID" value={gCalendarId} onChange={(e) => setGCalendarId(e.target.value)} placeholder="primary" />
              <Input
                label={`OAuth Client ID ${integrationCfg?.google.hasClientId ? '(configured)' : ''}`}
                value={gClientId}
                onChange={(e) => setGClientId(e.target.value)}
                placeholder={integrationCfg?.google.hasClientId ? 'Saved — leave blank to keep' : 'xxxx.apps.googleusercontent.com'}
              />
              <Input
                label={`OAuth Client Secret ${integrationCfg?.google.hasClientSecret ? '(configured)' : ''}`}
                type="password"
                value={gClientSecret}
                onChange={(e) => setGClientSecret(e.target.value)}
                placeholder={integrationCfg?.google.hasClientSecret ? 'Saved — leave blank to keep' : 'GOCSPX-...'}
              />
              <Input
                label={`OAuth Refresh Token ${integrationCfg?.google.hasRefreshToken ? '(configured)' : ''}`}
                type="password"
                value={gRefreshToken}
                onChange={(e) => setGRefreshToken(e.target.value)}
                placeholder={integrationCfg?.google.hasRefreshToken ? 'Saved — leave blank to keep' : '1//0g...'}
              />
            </div>
          </div>

          <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3.5 text-xs text-blue-950 flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
            <div>
              <strong>Security Guarantee:</strong> OAuth secrets, refresh tokens, and encrypted room URLs are stored exclusively on the backend (or server environment variables <code className="font-mono">VIDEO_PROVIDER</code>, <code className="font-mono">JITSI_BASE_URL</code>, <code className="font-mono">ALLOWED_MEETING_DOMAINS</code>, <code className="font-mono">GOOGLE_CLIENT_ID</code>, <code className="font-mono">GOOGLE_CLIENT_SECRET</code>, <code className="font-mono">GOOGLE_REFRESH_TOKEN</code>) and are never exposed in frontend code.
            </div>
          </div>
        </div>
      )}

      {/* DOCTOR-WISE GOOGLE MEET LINKS TAB */}
      {tab === 'doctor_links' && (
        <DoctorMeetingLinksManager
          hospitalId={hospital.id}
          hospitalName={hospital.name}
          contextLabel="Hospital Admin → Telemedicine Settings → Doctor Meeting Links"
          onUpdated={loadIntegrations}
        />
      )}

      {/* HOSPITAL-SPECIFIC PAYMENT QR TAB */}
      {tab === 'payment_qr' && (
        <HospitalPaymentQrSettings
          hospitalId={hospital.id}
          hospitalName={hospital.name}
          canEdit={canEditBranding}
        />
      )}

      {/* DIGITAL PRESENCE / WEBSITE BUILDER TAB */}
      {tab === 'digital_presence' && (
        <HospitalDigitalPresenceBuilder
          hospitalId={hospital.id}
          hospitalName={hospital.name}
          canEdit={canEditBranding}
        />
      )}
    </div>
  );
}
