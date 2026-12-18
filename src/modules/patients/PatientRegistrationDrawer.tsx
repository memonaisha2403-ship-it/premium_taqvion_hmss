import { useState, type ChangeEvent } from 'react';
import { AlertTriangle, Upload, UserCheck } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { PriceListType } from '../../types/catalog';
import type { IdProofType, Patient, Sex } from '../../types/patient';
import { DUPLICATE_FORCE_REVIEW_THRESHOLD, type DuplicateMatch } from '../../utils/phonetic';
import { computeAgeYears } from '../../utils/validation';
import { Button, DatePicker, Drawer, Input, Select, Textarea } from '../../components/ui';

interface PatientRegistrationDrawerProps {
  open: boolean;
  onClose: () => void;
  onRegistered: (patient: Patient, openBooking?: boolean) => void;
}

export function PatientRegistrationDrawer({
  open,
  onClose,
  onRegistered,
}: PatientRegistrationDrawerProps) {
  const { session, language } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [mode, setMode] = useState<'quick' | 'full'>('quick');

  // Quick fields (<= 8)
  const [fullName, setFullName] = useState('');
  const [sex, setSex] = useState<Sex>('M');
  const [ageInputMode, setAgeInputMode] = useState<'dob' | 'age'>('dob');
  const [dob, setDob] = useState('');
  const [estimatedAge, setEstimatedAge] = useState('');
  const [mobile, setMobile] = useState('');
  const [city, setCity] = useState('Ahmedabad');
  const [pinCode, setPinCode] = useState('380009');
  const [payerClass, setPayerClass] = useState<PriceListType>('cash');
  const [guardianName, setGuardianName] = useState('');
  const [guardianRelation, setGuardianRelation] = useState('Parent');

  // Full fields
  const [localName, setLocalName] = useState('');
  const [alternateMobile, setAlternateMobile] = useState('');
  const [email, setEmail] = useState('');
  const [addressLine1, setAddressLine1] = useState('');
  const [stateName, setStateName] = useState('Gujarat');
  const [idProofType, setIdProofType] = useState<IdProofType>('aadhaar');
  const [idProofNumber, setIdProofNumber] = useState('');
  const [abhaNumber, setAbhaNumber] = useState('');
  const [abhaAddress, setAbhaAddress] = useState('');
  const [bloodGroup, setBloodGroup] = useState('');
  const [emergencyContactName, setEmergencyContactName] = useState('');
  const [emergencyContactMobile, setEmergencyContactMobile] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>(undefined);

  // Consents
  const [consentTreatment, setConsentTreatment] = useState(true);
  const [consentDataSharing, setConsentDataSharing] = useState(true);
  const [consentComm, setConsentComm] = useState(true);

  // Duplicate review state
  const [dupMatches, setDupMatches] = useState<DuplicateMatch[] | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [bookAfterSave, setBookAfterSave] = useState(false);

  if (!session) return null;

  const currentAge =
    ageInputMode === 'dob' && dob
      ? computeAgeYears(dob)
      : estimatedAge
      ? Number(estimatedAge)
      : 30;
  const needsGuardian = currentAge < 18;

  const handlePhotoUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 400 * 1024) {
      pushToast({ variant: 'error', title: 'Photo must be under 400 KB' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setPhotoDataUrl(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const resetForm = () => {
    setFullName('');
    setLocalName('');
    setDob('');
    setEstimatedAge('');
    setMobile('');
    setAlternateMobile('');
    setEmail('');
    setIdProofNumber('');
    setAbhaNumber('');
    setAbhaAddress('');
    setGuardianName('');
    setPhotoDataUrl(undefined);
    setDupMatches(null);
    setOverrideReason('');
    setErrorMsg('');
  };

  const submitRegistration = (andBook: boolean, bypassDupCheck = false) => {
    setErrorMsg('');
    setBookAfterSave(andBook);

    if (!bypassDupCheck) {
      const matches = api.patients.checkDuplicates(session, {
        fullName,
        mobile,
        dob: ageInputMode === 'dob' ? dob : undefined,
        ageYears: currentAge,
        abhaNumber,
      });
      const highRisk = matches.filter((m) => m.score >= DUPLICATE_FORCE_REVIEW_THRESHOLD);
      if (highRisk.length > 0) {
        setDupMatches(highRisk);
        return;
      }
    }

    try {
      const patient = api.patients.create(session, {
        fullName,
        localName,
        sex,
        dob: ageInputMode === 'dob' ? dob : undefined,
        estimatedAge: ageInputMode === 'age' ? Number(estimatedAge) : undefined,
        mobile,
        alternateMobile,
        email,
        addressLine1,
        city,
        state: stateName,
        pinCode,
        idProofType: idProofNumber ? idProofType : undefined,
        idProofNumber,
        abhaNumber,
        abhaAddress,
        bloodGroup,
        guardianName,
        guardianRelation,
        emergencyContactName,
        emergencyContactMobile,
        photoDataUrl,
        payerClass,
        consents: {
          treatment: consentTreatment,
          data_sharing: consentDataSharing,
          communication: consentComm,
          language,
        },
        duplicateOverrideReason: bypassDupCheck ? overrideReason : undefined,
      });
      pushToast({
        variant: 'success',
        title: `Registered ${patient.fullName}`,
        message: `UHID: ${patient.uhid}`,
      });
      resetForm();
      onRegistered(patient, andBook);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Registration failed');
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Patient Registration"
      subtitle="Auto-allocates branch UHID · Phonetic duplicate check on save"
      widthClass="max-w-2xl"
      footer={
        dupMatches ? (
          <>
            <Button variant="outline" onClick={() => setDupMatches(null)}>
              Back to Edit
            </Button>
            <Button variant="danger" onClick={() => submitRegistration(bookAfterSave, true)}>
              Create New Patient Anyway
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="secondary" onClick={() => submitRegistration(false)}>
              Save Patient
            </Button>
            <Button variant="primary" onClick={() => submitRegistration(true)}>
              Save &amp; Book OPD
            </Button>
          </>
        )
      }
    >
      {dupMatches ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
            <AlertTriangle className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-sm">Potential Duplicate Patient(s) Detected</div>
              <p className="mt-1">
                Phonetic name, mobile, DOB, or ABHA matched existing record(s) above the review
                threshold ({DUPLICATE_FORCE_REVIEW_THRESHOLD}%). Open an existing patient to avoid
                duplicate UHIDs, or enter an override reason below.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            {dupMatches.map((m) => (
              <div
                key={m.patient.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5"
              >
                <div>
                  <div className="text-sm font-bold text-[#020B2D]">
                    {m.patient.fullName}{' '}
                    <span className="font-mono text-xs font-normal text-slate-500">
                      ({m.patient.uhid})
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 mt-0.5">
                    {m.patient.ageYears}y/{m.patient.sex} · {m.patient.mobile} · {m.patient.city}
                  </div>
                  <div className="mt-1 text-[11px] font-semibold text-amber-800">
                    Match {m.score}%: {m.reasons.join(', ')}
                  </div>
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<UserCheck className="h-3.5 w-3.5" />}
                  onClick={() => {
                    resetForm();
                    onRegistered(m.patient, bookAfterSave);
                  }}
                >
                  Use Existing Patient
                </Button>
              </div>
            ))}
          </div>

          <Textarea
            label="Override Reason (required if creating a separate UHID)"
            rows={2}
            value={overrideReason}
            onChange={(e) => setOverrideReason(e.target.value)}
            placeholder="e.g. Twin sibling sharing family mobile number; verified separate Aadhaar."
            error={errorMsg}
          />
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setMode('quick')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                  mode === 'quick' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                }`}
              >
                Quick Registration (7 fields)
              </button>
              <button
                type="button"
                onClick={() => setMode('full')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                  mode === 'full' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
                }`}
              >
                Full Registration
              </button>
            </div>
            <span className="text-[11px] text-slate-500">ABDM-ready fields (format validation only)</span>
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <Input
              label="1. Full Name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Rameshbhai Patel"
            />
            <Select
              label="2. Sex"
              value={sex}
              onChange={(e) => setSex(e.target.value as Sex)}
              options={[
                { value: 'M', label: 'Male' },
                { value: 'F', label: 'Female' },
                { value: 'O', label: 'Other' },
              ]}
            />

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-[#020B2D]">
                  3. {ageInputMode === 'dob' ? 'Date of Birth' : 'Estimated Age'} *
                </span>
                <button
                  type="button"
                  onClick={() => setAgeInputMode((m) => (m === 'dob' ? 'age' : 'dob'))}
                  className="text-[11px] font-semibold text-[#020B2D] underline cursor-pointer"
                >
                  Use {ageInputMode === 'dob' ? 'Estimated Age' : 'Exact DOB'}
                </button>
              </div>
              {ageInputMode === 'dob' ? (
                <DatePicker
                  value={dob}
                  max={new Date().toISOString().slice(0, 10)}
                  onChange={(e) => setDob(e.target.value)}
                />
              ) : (
                <Input
                  type="number"
                  min={0}
                  max={120}
                  value={estimatedAge}
                  onChange={(e) => setEstimatedAge(e.target.value)}
                  placeholder="Years (0-120)"
                />
              )}
            </div>

            <Input
              label="4. Mobile Number (10 digits)"
              required
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              placeholder="9825012345"
            />
            <Input
              label="5. City"
              required
              value={city}
              onChange={(e) => setCity(e.target.value)}
            />
            <Input
              label="6. PIN Code (6 digits)"
              required
              value={pinCode}
              onChange={(e) => setPinCode(e.target.value)}
            />
            <Select
              label="7. Payer Class"
              value={payerClass}
              onChange={(e) => setPayerClass(e.target.value as PriceListType)}
              options={[
                { value: 'cash', label: 'Cash / Self-Pay' },
                { value: 'tpa', label: 'TPA / Insurance' },
                { value: 'corporate', label: 'Corporate' },
                { value: 'pmjay', label: 'PM-JAY' },
                { value: 'staff', label: 'Hospital Staff' },
              ]}
            />

            {needsGuardian && (
              <>
                <Input
                  label="Guardian Name (Mandatory < 18 yrs)"
                  required
                  value={guardianName}
                  onChange={(e) => setGuardianName(e.target.value)}
                  placeholder="Parent / Legal Guardian"
                />
                <Input
                  label="Guardian Relation"
                  value={guardianRelation}
                  onChange={(e) => setGuardianRelation(e.target.value)}
                />
              </>
            )}
          </div>

          {mode === 'full' && (
            <div className="border-t border-slate-200 pt-4 space-y-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Extended Demographics, ID &amp; ABDM-Ready Fields
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <Input
                  label="Local-Language Name"
                  value={localName}
                  onChange={(e) => setLocalName(e.target.value)}
                  placeholder="e.g. રમેશભાઈ પટેલ"
                />
                <Input
                  label="Alternate Mobile"
                  value={alternateMobile}
                  onChange={(e) => setAlternateMobile(e.target.value)}
                />
                <Input
                  label="Email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <Select
                  label="Blood Group"
                  placeholderOption="Select blood group"
                  value={bloodGroup}
                  onChange={(e) => setBloodGroup(e.target.value)}
                  options={['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'].map((bg) => ({
                    value: bg,
                    label: bg,
                  }))}
                />
                <Input
                  label="Address Line"
                  value={addressLine1}
                  onChange={(e) => setAddressLine1(e.target.value)}
                  className="sm:col-span-2"
                />
                <Input
                  label="State"
                  value={stateName}
                  onChange={(e) => setStateName(e.target.value)}
                />
                <Select
                  label="ID Proof Type"
                  value={idProofType}
                  onChange={(e) => setIdProofType(e.target.value as IdProofType)}
                  options={[
                    { value: 'aadhaar', label: 'Aadhaar (Stored Masked)' },
                    { value: 'pan', label: 'PAN Card' },
                    { value: 'passport', label: 'Passport' },
                    { value: 'driving_license', label: 'Driving Licence' },
                    { value: 'voter_id', label: 'Voter ID' },
                  ]}
                />
                <Input
                  label="ID Number (Masked on Display)"
                  value={idProofNumber}
                  onChange={(e) => setIdProofNumber(e.target.value)}
                  placeholder="Last 4 digits shown only"
                />
                <Input
                  label="ABHA Number (ABDM-ready format)"
                  value={abhaNumber}
                  onChange={(e) => setAbhaNumber(e.target.value)}
                  placeholder="91-4421-8801-1000"
                />
                <Input
                  label="ABHA Address (ABDM-ready format)"
                  value={abhaAddress}
                  onChange={(e) => setAbhaAddress(e.target.value)}
                  placeholder="name@abdm"
                />
                <Input
                  label="Emergency Contact Name"
                  value={emergencyContactName}
                  onChange={(e) => setEmergencyContactName(e.target.value)}
                />
                <Input
                  label="Emergency Contact Mobile"
                  value={emergencyContactMobile}
                  onChange={(e) => setEmergencyContactMobile(e.target.value)}
                />
              </div>

              <div className="flex items-center gap-4">
                {photoDataUrl && (
                  <img
                    src={photoDataUrl}
                    alt="Patient preview"
                    className="h-14 w-14 rounded-lg object-cover border border-slate-200"
                  />
                )}
                <label className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#020B2D] hover:bg-slate-50 cursor-pointer">
                  <Upload className="h-3.5 w-3.5" />
                  <span>Upload Patient Photo</span>
                  <input type="file" accept="image/*" onChange={handlePhotoUpload} className="hidden" />
                </label>
              </div>
            </div>
          )}

          {/* Consent Flags */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
            <div className="text-xs font-bold text-[#020B2D]">
              Patient Consents (v1.0 · Language: {language.toUpperCase()})
            </div>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={consentTreatment}
                onChange={(e) => setConsentTreatment(e.target.checked)}
              />
              <span>Treatment Consent (required for OPD arrival &amp; consultation)</span>
            </label>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={consentDataSharing}
                onChange={(e) => setConsentDataSharing(e.target.checked)}
              />
              <span>Data Sharing Consent (external reports / ABDM-ready summary export)</span>
            </label>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={consentComm}
                onChange={(e) => setConsentComm(e.target.checked)}
              />
              <span>Communication Consent (appointment SMS / reminders)</span>
            </label>
          </div>
        </div>
      )}
    </Drawer>
  );
}
