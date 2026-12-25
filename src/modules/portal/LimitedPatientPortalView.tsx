import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Building2,
  CalendarClock,
  LogOut,
  Mail,
  MapPin,
  Megaphone,
  Phone,
  ShieldCheck,
  Stethoscope,
  Video,
} from 'lucide-react';
import type { LimitedPatientPortalAccessResponse } from '../../api/patientOtpClient';
import { isSafeImageUrl } from '../../components/common/HospitalBrandMark';
import { Button, Input } from '../../components/ui';

interface LimitedPatientPortalViewProps {
  portalData: LimitedPatientPortalAccessResponse;
  onExit: () => void;
}

function extractSafeConsultPath(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  let pathname = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      pathname = parsed.pathname;
    } catch {
      return null;
    }
  } else if (!pathname.startsWith('/')) {
    // Allow pasting bare token only if safe alphanumeric/hyphen/underscore
    if (/^[A-Za-z0-9_-]{12,128}$/.test(trimmed)) {
      return `/teleconsult/patient/${encodeURIComponent(trimmed)}`;
    }
    return null;
  }

  const match = pathname.match(/^\/(teleconsult\/patient|consult\/join|guest-consult)\/([A-Za-z0-9_-]{6,128})\/?$/);
  if (!match) return null;
  return `/${match[1]}/${match[2]}`;
}

export function LimitedPatientPortalView({ portalData, onExit }: LimitedPatientPortalViewProps) {
  const navigate = useNavigate();
  const { hospital, guidance, services, announcements } = portalData;
  const [consultLinkInput, setConsultLinkInput] = useState('');
  const [consultLinkError, setConsultLinkError] = useState<string | null>(null);

  const addressParts = [
    hospital.addressLine1,
    hospital.city,
    hospital.state,
    hospital.pinCode,
  ].filter(Boolean);

  const handleOpenConsultLink = (e: FormEvent) => {
    e.preventDefault();
    setConsultLinkError(null);
    const safePath = extractSafeConsultPath(consultLinkInput);
    if (!safePath) {
      setConsultLinkError(
        'Please paste the valid private consultation link shared by hospital reception on WhatsApp.'
      );
      return;
    }
    navigate(safePath);
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA] py-8 px-4 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-4xl space-y-5">
        {/* Header */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            {hospital.logoDataUrl && isSafeImageUrl(hospital.logoDataUrl) ? (
              <img
                src={hospital.logoDataUrl}
                alt={hospital.name}
                className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 object-contain bg-white"
              />
            ) : (
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-[#020B2D] text-[#12D9FF]">
                <Building2 className="h-6 w-6" />
              </div>
            )}
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-wider text-cyan-800">
                Patient Portal · Limited Access
              </p>
              <h1 className="text-lg sm:text-xl font-bold text-[#020B2D] truncate">
                {hospital.name}
              </h1>
              {addressParts.length > 0 && (
                <p className="text-xs text-slate-500 truncate">{addressParts.join(', ')}</p>
              )}
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={onExit}
            leftIcon={<LogOut className="h-4 w-4" />}
          >
            Exit Portal
          </Button>
        </div>

        {/* Privacy Notice */}
        <div className="rounded-xl border border-cyan-200 bg-cyan-50/70 p-4 flex items-start gap-3">
          <ShieldCheck className="h-5 w-5 shrink-0 text-[#020B2D] mt-0.5" />
          <div className="text-xs text-slate-800 space-y-1">
            <p className="font-bold text-[#020B2D]">Privacy &amp; Record Protection</p>
            <p>{guidance.medicalRecordsNotice}</p>
          </div>
        </div>

        {/* Main Navigation Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Online Consultation Access */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                <Video className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">Online Video Consultation</h2>
                <p className="text-[11px] text-slate-500">Doctor-Wise Google Meet Waiting Room</p>
              </div>
            </div>
            <p className="text-xs text-slate-600">{guidance.teleconsultationAccess}</p>
            <form onSubmit={handleOpenConsultLink} className="space-y-2.5 pt-1">
              <Input
                label="Open Private Consultation Link"
                type="text"
                value={consultLinkInput}
                onChange={(e) => {
                  setConsultLinkError(null);
                  setConsultLinkInput(e.target.value);
                }}
                placeholder="Paste your WhatsApp consultation link"
              />
              {consultLinkError && (
                <p className="text-[11px] font-medium text-red-700">{consultLinkError}</p>
              )}
              <Button type="submit" variant="primary" className="w-full" leftIcon={<Video className="h-4 w-4" />}>
                Open Consultation Room
              </Button>
            </form>
          </div>

          {/* Appointment Assistance & Reception */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-[#020B2D]">
                <CalendarClock className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-[#020B2D]">Appointment Assistance</h2>
                <p className="text-[11px] text-slate-500">Contact Hospital Reception</p>
              </div>
            </div>
            <p className="text-xs text-slate-600">{guidance.appointmentAssistance}</p>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2 text-xs text-slate-700">
              {hospital.phone ? (
                <div className="flex items-center gap-2">
                  <Phone className="h-3.5 w-3.5 text-[#020B2D] shrink-0" />
                  <a href={`tel:${hospital.phone}`} className="font-semibold text-[#020B2D] hover:underline">
                    {hospital.phone}
                  </a>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-slate-500">
                  <Phone className="h-3.5 w-3.5 shrink-0" />
                  <span>Contact the hospital front desk directly.</span>
                </div>
              )}
              {hospital.email && (
                <div className="flex items-center gap-2">
                  <Mail className="h-3.5 w-3.5 text-[#020B2D] shrink-0" />
                  <a href={`mailto:${hospital.email}`} className="text-slate-700 hover:underline truncate">
                    {hospital.email}
                  </a>
                </div>
              )}
              {addressParts.length > 0 && (
                <div className="flex items-start gap-2">
                  <MapPin className="h-3.5 w-3.5 text-[#020B2D] shrink-0 mt-0.5" />
                  <span>{addressParts.join(', ')}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Non-sensitive Services & Announcements */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
            <div className="flex items-center gap-2">
              <Stethoscope className="h-4 w-4 text-[#020B2D]" />
              <h2 className="text-sm font-bold text-[#020B2D]">Hospital Services</h2>
            </div>
            <ul className="space-y-1.5 text-xs text-slate-700">
              {services.map((service) => (
                <li
                  key={service}
                  className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 font-medium text-slate-800"
                >
                  {service}
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
            <div className="flex items-center gap-2">
              <Megaphone className="h-4 w-4 text-[#020B2D]" />
              <h2 className="text-sm font-bold text-[#020B2D]">Hospital Announcements</h2>
            </div>
            <div className="space-y-2.5">
              {announcements.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-1"
                >
                  <p className="text-xs font-bold text-[#020B2D]">{item.title}</p>
                  <p className="text-[11px] text-slate-600 leading-relaxed">{item.body}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
