import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  MapPin,
  MessageSquare,
  ShieldCheck,
  Video,
} from 'lucide-react';
import { integrationsClient, type PublicHospitalSummary } from '../../api/integrationsClient';
import { isSafeImageUrl } from '../../components/common/HospitalBrandMark';
import { Button, Input } from '../../components/ui';

const COUNTRY_CODES = [
  { code: '91', label: 'India (+91)' },
  { code: '1', label: 'USA / Canada (+1)' },
  { code: '44', label: 'UK (+44)' },
  { code: '971', label: 'UAE (+971)' },
  { code: '966', label: 'Saudi Arabia (+966)' },
  { code: '65', label: 'Singapore (+65)' },
  { code: '61', label: 'Australia (+61)' },
  { code: '49', label: 'Germany (+49)' },
];

type PublicDoctor = {
  doctorId: string;
  fullName: string;
  departmentName: string;
  designation: string;
  supportsOnline: boolean;
  consultationFeePaise: number;
  slots: { time: string; available: boolean }[];
};

type BookingConfirmation = Awaited<ReturnType<typeof integrationsClient.createPublicAppointment>>;

export function PublicBookingPage() {
  const { hospitalId: paramHospitalId } = useParams();
  const [hospitals, setHospitals] = useState<PublicHospitalSummary[]>([]);
  const [hospitalId, setHospitalId] = useState(paramHospitalId || '');
  const [hospitalMeta, setHospitalMeta] = useState<{
    id: string;
    name: string;
    phone: string;
    email: string;
    website: string;
    city: string;
    state: string;
    logoDataUrl?: string;
  } | null>(null);
  const [doctors, setDoctors] = useState<PublicDoctor[]>([]);
  const [departmentFilter, setDepartmentFilter] = useState('all');
  const [doctorId, setDoctorId] = useState('');
  const [appointmentDate, setAppointmentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [slotTime, setSlotTime] = useState('');
  const [appointmentType, setAppointmentType] = useState<'teleconsultation' | 'in_person'>('teleconsultation');

  const [fullName, setFullName] = useState('');
  const [countryCode, setCountryCode] = useState('91');
  const [mobile, setMobile] = useState('');
  const [sameAsMobile, setSameAsMobile] = useState(true);
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [whatsappConsent, setWhatsappConsent] = useState(true);

  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<BookingConfirmation | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    integrationsClient
      .listPublicHospitals()
      .then((list) => {
        setHospitals(list);
        if (!hospitalId && list.length > 0) {
          setHospitalId(paramHospitalId || list[0].id);
        }
      })
      .catch(() => setError('Unable to load hospitals right now. Please try again.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramHospitalId]);

  useEffect(() => {
    if (!hospitalId) return;
    setLoading(true);
    setError(null);
    integrationsClient
      .getPublicHospitalDoctors(hospitalId, appointmentDate)
      .then((data) => {
        setHospitalMeta(data.hospital);
        setDoctors(data.doctors);
        const firstDoc = data.doctors.find((d) => d.doctorId === doctorId) ?? data.doctors[0];
        if (firstDoc) {
          setDoctorId(firstDoc.doctorId);
          const openSlot = firstDoc.slots.find((s) => s.available && s.time === slotTime) ?? firstDoc.slots.find((s) => s.available);
          setSlotTime(openSlot?.time || '');
        } else {
          setDoctorId('');
          setSlotTime('');
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load doctors.'))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hospitalId, appointmentDate]);

  const departments = useMemo(() => {
    const set = new Set(doctors.map((d) => d.departmentName).filter(Boolean));
    return Array.from(set).sort();
  }, [doctors]);

  const filteredDoctors = useMemo(() => {
    if (departmentFilter === 'all') return doctors;
    return doctors.filter((d) => d.departmentName === departmentFilter);
  }, [doctors, departmentFilter]);

  const selectedDoctor = useMemo(
    () => filteredDoctors.find((d) => d.doctorId === doctorId) ?? filteredDoctors[0] ?? null,
    [filteredDoctors, doctorId]
  );

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!selectedDoctor) {
      setError('Please select a doctor.');
      return;
    }
    if (!slotTime) {
      setError('Please choose an available time slot.');
      return;
    }
    setSubmitting(true);
    try {
      const effectiveWa = sameAsMobile ? mobile : whatsappNumber;
      const res = await integrationsClient.createPublicAppointment({
        fullName: fullName.trim(),
        countryCode,
        mobile: mobile.trim(),
        whatsappNumber: effectiveWa.trim(),
        email: email.trim() || undefined,
        hospitalId,
        doctorId: selectedDoctor.doctorId,
        departmentName: selectedDoctor.departmentName,
        appointmentDate,
        slotTime,
        appointmentType,
        reason: reason.trim() || undefined,
        whatsappConsent,
      });
      setConfirmation(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Booking failed. Please check your details.');
    } finally {
      setSubmitting(false);
    }
  };

  const logoUrl = isSafeImageUrl(hospitalMeta?.logoDataUrl) ? hospitalMeta?.logoDataUrl : undefined;

  return (
    <div className="min-h-screen bg-[#F5F7FB] text-[#020B2D]">
      <header className="bg-[#020B2D] text-white border-b border-white/10">
        <div className="max-w-5xl mx-auto px-4 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {logoUrl ? (
              <img src={logoUrl} alt={hospitalMeta?.name || 'Hospital'} className="h-10 w-10 rounded-lg object-contain bg-white p-1" />
            ) : (
              <div className="h-10 w-10 rounded-lg bg-[#12D9FF]/20 text-[#12D9FF] font-bold flex items-center justify-center">
                {(hospitalMeta?.name || 'T').slice(0, 1).toUpperCase()}
              </div>
            )}
            <div>
              <div className="text-sm font-bold">{hospitalMeta?.name || 'TAQVION HMS'}</div>
              <div className="text-[11px] text-white/70">Universal Appointment Booking — No Account Required</div>
            </div>
          </div>
          <Link to="/login" className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/85 hover:text-white">
            <ArrowLeft className="h-3.5 w-3.5" />
            Staff / Patient Sign In
          </Link>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-8">
        {confirmation ? (
          <div className="max-w-2xl mx-auto rounded-2xl border border-emerald-200 bg-white p-6 shadow-xs space-y-5">
            <div className="flex items-start gap-3">
              <div className="h-11 w-11 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-[#020B2D]">Appointment Confirmed</h1>
                <p className="text-xs text-slate-600 mt-0.5">
                  Appointment ID: <span className="font-mono font-bold text-[#020B2D]">{confirmation.appointmentCode}</span> · No HMS account required.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs">
              <div>
                <div className="text-slate-500">Hospital</div>
                <div className="font-semibold text-[#020B2D]">{confirmation.hospital.name}</div>
              </div>
              <div>
                <div className="text-slate-500">Doctor</div>
                <div className="font-semibold text-[#020B2D]">{confirmation.doctorName} ({confirmation.departmentName})</div>
              </div>
              <div>
                <div className="text-slate-500">Date &amp; Time</div>
                <div className="font-semibold text-[#020B2D]">{confirmation.appointmentDate} · {confirmation.slotTime}</div>
              </div>
              <div>
                <div className="text-slate-500">Type</div>
                <div className="font-semibold text-[#020B2D]">
                  {confirmation.appointmentType === 'teleconsultation' ? 'Online Video Consultation' : 'In-Person Hospital Visit'}
                </div>
              </div>
            </div>

            <div className="space-y-2.5 text-xs">
              <div className="rounded-xl border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-[#020B2D]">Appointment Tracking Link</div>
                  <div className="text-[11px] text-slate-500 truncate">{confirmation.trackingUrl}</div>
                </div>
                <div className="flex gap-1.5">
                  <Button variant="outline" size="sm" leftIcon={<Copy className="h-3.5 w-3.5" />} onClick={() => copyText('track', confirmation.trackingUrl)}>
                    {copiedKey === 'track' ? 'Copied' : 'Copy'}
                  </Button>
                  <Link to={confirmation.trackingPath}>
                    <Button variant="primary" size="sm" leftIcon={<ExternalLink className="h-3.5 w-3.5" />}>
                      Track Status
                    </Button>
                  </Link>
                </div>
              </div>

              {confirmation.appointmentType === 'teleconsultation' && (
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-[#020B2D] flex items-center gap-1.5">
                      <Video className="h-3.5 w-3.5 text-blue-700" />
                      Guest Teleconsultation Link
                    </div>
                    <div className="text-[11px] text-slate-600 truncate">{confirmation.consultUrl}</div>
                  </div>
                  <div className="flex gap-1.5">
                    <Button variant="outline" size="sm" leftIcon={<Copy className="h-3.5 w-3.5" />} onClick={() => copyText('consult', confirmation.consultUrl)}>
                      {copiedKey === 'consult' ? 'Copied' : 'Copy'}
                    </Button>
                    <Link to={confirmation.consultPath}>
                      <Button variant="primary" size="sm" leftIcon={<Video className="h-3.5 w-3.5" />}>
                        Open Waiting Room
                      </Button>
                    </Link>
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 p-3 space-y-1.5 text-xs">
              <div className="font-bold text-[#020B2D] flex items-center gap-1.5">
                <MessageSquare className="h-3.5 w-3.5" />
                WhatsApp Notification Delivery Status
              </div>
              {Object.entries(confirmation.notifications).map(([role, st]) => (
                <div key={role} className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="capitalize font-semibold text-slate-700">{role}</span>
                  <span className={st.delivered ? 'text-emerald-700 font-semibold' : 'text-amber-700'}>
                    {st.delivered ? 'Sent via WhatsApp' : st.status === 'skipped_no_consent' ? 'Skipped (no consent)' : st.error || st.status}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-2 justify-end">
              <Button variant="outline" onClick={() => setConfirmation(null)}>
                Book Another Appointment
              </Button>
              <Link to="/login">
                <Button variant="ghost">Optional: Create Portal Account</Button>
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
              <div>
                <h1 className="text-lg font-bold text-[#020B2D]">Book an Appointment</h1>
                <p className="text-xs text-slate-600 mt-0.5">
                  Open to new patients, guests, and external clients. Any valid international WhatsApp number is supported.
                </p>
              </div>

              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{error}</div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name *</label>
                  <Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="e.g. Priya Sharma" required />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Country Code *</label>
                  <select
                    value={countryCode}
                    onChange={(e) => setCountryCode(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#020B2D]"
                  >
                    {COUNTRY_CODES.map((c) => (
                      <option key={c.code} value={c.code}>{c.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Mobile Number *</label>
                  <Input value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="9876543210 or +91..." required />
                </div>

                <div className="sm:col-span-2 space-y-2">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sameAsMobile}
                      onChange={(e) => setSameAsMobile(e.target.checked)}
                      className="accent-[#020B2D]"
                    />
                    WhatsApp number is the same as mobile number
                  </label>
                  {!sameAsMobile && (
                    <Input
                      label="WhatsApp Number (with country code) *"
                      value={whatsappNumber}
                      onChange={(e) => setWhatsappNumber(e.target.value)}
                      placeholder="+971501234567"
                      required
                    />
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Email (optional)</label>
                  <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Reason for Consultation</label>
                  <textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={3}
                    placeholder="Briefly describe symptoms or consultation purpose..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#020B2D]"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2 rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={whatsappConsent}
                  onChange={(e) => setWhatsappConsent(e.target.checked)}
                  className="mt-0.5 accent-emerald-700"
                />
                <span>
                  I consent to receive appointment confirmation, reminder, and secure consultation link notifications on WhatsApp (official Business API templates).
                </span>
              </label>
            </div>

            <div className="lg:col-span-5 space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Select Hospital *</label>
                  <select
                    value={hospitalId}
                    onChange={(e) => setHospitalId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#020B2D]"
                    required
                  >
                    {hospitals.map((h) => (
                      <option key={h.id} value={h.id}>{h.name}{h.city ? ` — ${h.city}` : ''}</option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setAppointmentType('teleconsultation')}
                    className={`rounded-xl border p-3 text-left text-xs cursor-pointer transition-colors ${
                      appointmentType === 'teleconsultation'
                        ? 'border-[#020B2D] bg-[#020B2D] text-white'
                        : 'border-slate-200 bg-slate-50 text-[#020B2D]'
                    }`}
                  >
                    <Video className="h-4 w-4 mb-1" />
                    <div className="font-bold">Online Video</div>
                    <div className={`text-[10px] ${appointmentType === 'teleconsultation' ? 'text-white/75' : 'text-slate-500'}`}>
                      Secure guest link
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setAppointmentType('in_person')}
                    className={`rounded-xl border p-3 text-left text-xs cursor-pointer transition-colors ${
                      appointmentType === 'in_person'
                        ? 'border-[#020B2D] bg-[#020B2D] text-white'
                        : 'border-slate-200 bg-slate-50 text-[#020B2D]'
                    }`}
                  >
                    <MapPin className="h-4 w-4 mb-1" />
                    <div className="font-bold">In-Person</div>
                    <div className={`text-[10px] ${appointmentType === 'in_person' ? 'text-white/75' : 'text-slate-500'}`}>
                      Hospital visit
                    </div>
                  </button>
                </div>

                {departments.length > 1 && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Department</label>
                    <select
                      value={departmentFilter}
                      onChange={(e) => setDepartmentFilter(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#020B2D]"
                    >
                      <option value="all">All Departments</option>
                      {departments.map((d) => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Select Doctor *</label>
                  <select
                    value={selectedDoctor?.doctorId || ''}
                    onChange={(e) => {
                      setDoctorId(e.target.value);
                      const doc = doctors.find((d) => d.doctorId === e.target.value);
                      setSlotTime(doc?.slots.find((s) => s.available)?.time || '');
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#020B2D]"
                    required
                  >
                    {filteredDoctors.length === 0 ? (
                      <option value="">{loading ? 'Loading doctors...' : 'No active doctors found'}</option>
                    ) : (
                      filteredDoctors.map((d) => (
                        <option key={d.doctorId} value={d.doctorId}>
                          {d.fullName} — {d.departmentName}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1">
                    <Calendar className="h-3.5 w-3.5" />
                    Appointment Date *
                  </label>
                  <Input
                    type="date"
                    value={appointmentDate}
                    min={new Date().toISOString().slice(0, 10)}
                    onChange={(e) => setAppointmentDate(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5 flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />
                    Available Time Slots *
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(selectedDoctor?.slots || []).map((s) => (
                      <button
                        key={s.time}
                        type="button"
                        disabled={!s.available}
                        onClick={() => setSlotTime(s.time)}
                        className={`rounded-lg px-2 py-1.5 text-[11px] font-mono font-semibold border transition-colors ${
                          !s.available
                            ? 'bg-slate-100 text-slate-300 border-slate-100 cursor-not-allowed line-through'
                            : slotTime === s.time
                              ? 'bg-[#020B2D] text-white border-[#020B2D] cursor-pointer'
                              : 'bg-white text-[#020B2D] border-slate-200 hover:border-[#020B2D] cursor-pointer'
                        }`}
                      >
                        {s.time}
                      </button>
                    ))}
                  </div>
                </div>

                <Button type="submit" variant="primary" className="w-full" isLoading={submitting} disabled={!selectedDoctor || !slotTime}>
                  Confirm Appointment
                </Button>

                <div className="flex items-start gap-2 text-[11px] text-slate-500 pt-1">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>Private medical records remain locked. Guest links only track status and OTP-verified consultation admission.</span>
                </div>
              </div>
            </div>
          </form>
        )}
      </main>
    </div>
  );
}
