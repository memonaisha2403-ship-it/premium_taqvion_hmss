import { useMemo, useState } from 'react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { Bed } from '../../types/tenant';
import { formatINR, rupeesToPaise } from '../../utils/format';
import { Button, Input, Modal, Select } from '../../components/ui';

interface AdmitPatientModalProps {
  open: boolean;
  onClose: () => void;
  onAdmitted: () => void;
  preselectedBedId?: string;
}

export function AdmitPatientModal({
  open,
  onClose,
  onAdmitted,
  preselectedBedId,
}: AdmitPatientModalProps) {
  const { session, can } = useAuthStore();
  const [sourceAppointmentId, setSourceAppointmentId] = useState('');
  const [patientId, setPatientId] = useState('');
  const [admittingDoctorId, setAdmittingDoctorId] = useState('');
  const [wardFilter, setWardFilter] = useState('');
  const [bedId, setBedId] = useState(preselectedBedId ?? '');
  const [diagnosis, setDiagnosis] = useState('');
  const [depositRupees, setDepositRupees] = useState('15000');
  const [estimatedRupees, setEstimatedRupees] = useState('45000');
  const [vitalsFreq, setVitalsFreq] = useState('240');
  const [consentSigned, setConsentSigned] = useState(true);
  const [attendantName, setAttendantName] = useState('');
  const [attendantMobile, setAttendantMobile] = useState('');
  const [attendantRelation, setAttendantRelation] = useState('Spouse');
  const [isMlc, setIsMlc] = useState(false);
  const [mlcNumber, setMlcNumber] = useState('');
  const [policeStation, setPoliceStation] = useState('');
  const [isInsurance, setIsInsurance] = useState(false);
  const [policyNumber, setPolicyNumber] = useState('');
  const [tpaName, setTpaName] = useState('');

  const lookup = useMemo(() => {
    if (!session || !open) return null;
    const patients = can('patients.view') ? api.patients.search(session, '') : [];
    const roster = api.ipd.listStaffRoster(session);
    const doctors = roster.filter((u) =>
      u.roleCodes.some((c) => c === 'doctor' || c === 'resident')
    );
    const board = api.ipd.getBedBoard(session, session.branchId);
    const freeBeds = board.beds
      .filter((x) => !x.occupant && (x.bed.status === 'available' || x.bed.status === 'reserved'))
      .map((x) => x.bed);
    const today = new Date().toISOString().slice(0, 10);
    const appointments = can('appointments.view')
      ? api.opd.listAppointments(session, today).filter((a) => a.status !== 'cancelled')
      : [];
    const wards = Array.from(new Set(freeBeds.map((b) => b.wardName)));
    return { patients, doctors, freeBeds, appointments, wards };
  }, [session, open, can]);

  if (!session || !open || !lookup) return null;

  const filteredBeds = lookup.freeBeds.filter((b) =>
    wardFilter ? b.wardName === wardFilter : true
  );
  const selectedBed: Bed | undefined =
    lookup.freeBeds.find((b) => b.id === (bedId || preselectedBedId)) ?? filteredBeds[0];

  const handleSelectAppointment = (apptId: string) => {
    setSourceAppointmentId(apptId);
    if (!apptId) return;
    const appt = lookup.appointments.find((a) => a.id === apptId);
    if (!appt) return;
    setPatientId(appt.patientId);
    setAdmittingDoctorId(appt.doctorId);
    if (!diagnosis && appt.chiefComplaint) {
      setDiagnosis(appt.chiefComplaint);
    }
    const pat = lookup.patients.find((p) => p.id === appt.patientId);
    if (pat && (pat.payerClass === 'tpa' || pat.payerClass === 'pmjay')) {
      setIsInsurance(true);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const targetPatient = patientId || lookup.patients[0]?.id;
    const targetDoctor = admittingDoctorId || lookup.doctors[0]?.id;
    if (!targetPatient || !selectedBed || !targetDoctor) {
      toast.error('Select patient, admitting doctor, and an available bed.');
      return;
    }
    try {
      const adm = api.ipd.admitPatient(session, {
        patientId: targetPatient,
        bedId: selectedBed.id,
        admittingDoctorId: targetDoctor,
        admissionDiagnosis: diagnosis,
        sourceAppointmentId: sourceAppointmentId || undefined,
        depositAmountPaise: rupeesToPaise(Number(depositRupees) || 0),
        estimatedCostPaise: rupeesToPaise(Number(estimatedRupees) || 0),
        consentSigned,
        attendantName,
        attendantMobile,
        attendantRelation,
        isMlc,
        mlcNumber: isMlc ? mlcNumber : undefined,
        policeStation: isMlc ? policeStation : undefined,
        isInsurance,
        policyNumber: isInsurance ? policyNumber : undefined,
        tpaName: isInsurance ? tpaName : undefined,
        vitalsFrequencyMinutes: Number(vitalsFreq) || 240,
      });
      toast.success(`Admitted ${adm.patientName} to ${adm.bedCode} (${adm.ipdNumber}).`);
      onAdmitted();
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New IPD Admission"
      subtitle="Admit directly or convert from today's OPD visit with live bed allocation & mandatory consent"
      maxWidthClass="max-w-3xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Convert From Today's OPD Visit (Optional)"
            value={sourceAppointmentId}
            onChange={(e) => handleSelectAppointment(e.target.value)}
            placeholderOption="Direct Admission (No OPD link)"
            options={lookup.appointments.map((a) => ({
              value: a.id,
              label: `${a.patientName} (${a.patientUhid}) · ${a.doctorName}`,
            }))}
          />
          <Select
            label="Patient"
            required
            value={patientId || lookup.patients[0]?.id || ''}
            onChange={(e) => {
              const pid = e.target.value;
              setPatientId(pid);
              const pat = lookup.patients.find((p) => p.id === pid);
              if (pat) {
                setIsInsurance(pat.payerClass === 'tpa' || pat.payerClass === 'pmjay');
              }
            }}
            options={lookup.patients.map((p) => ({
              value: p.id,
              label: `${p.fullName} · ${p.uhid} · ${p.payerClass.toUpperCase()}`,
            }))}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Select
            label="Admitting Doctor"
            required
            value={admittingDoctorId || lookup.doctors[0]?.id || ''}
            onChange={(e) => setAdmittingDoctorId(e.target.value)}
            options={lookup.doctors.map((d) => ({
              value: d.id,
              label: `${d.fullName} (${d.departmentName})`,
            }))}
          />
          <Select
            label="Filter Ward / Class"
            value={wardFilter}
            onChange={(e) => {
              setWardFilter(e.target.value);
              setBedId('');
            }}
            placeholderOption="All Wards"
            options={lookup.wards.map((w) => ({ value: w, label: w }))}
          />
          <Select
            label="Assign Bed (Available / Reserved)"
            required
            value={selectedBed?.id ?? ''}
            onChange={(e) => setBedId(e.target.value)}
            options={filteredBeds.map((b) => ({
              value: b.id,
              label: `${b.bedCode} · ${b.wardName} (${formatINR(b.dailyRatePaise)}/day)`,
            }))}
          />
        </div>

        <Input
          label="Provisional Admission Diagnosis & Indication"
          required
          value={diagnosis}
          onChange={(e) => setDiagnosis(e.target.value)}
          placeholder="e.g., Acute exacerbation of COPD / Dengue with warning signs"
        />

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="Admission Deposit (₹)"
            type="number"
            min={0}
            value={depositRupees}
            onChange={(e) => setDepositRupees(e.target.value)}
          />
          <Input
            label="Estimated Stay Cost (₹)"
            type="number"
            min={0}
            value={estimatedRupees}
            onChange={(e) => setEstimatedRupees(e.target.value)}
          />
          <Select
            label="Vitals Monitoring Frequency"
            value={vitalsFreq}
            onChange={(e) => setVitalsFreq(e.target.value)}
            options={[
              { value: '60', label: 'Hourly (ICU / High Risk)' },
              { value: '120', label: 'Every 2 Hours' },
              { value: '240', label: 'Every 4 Hours (Standard Ward)' },
              { value: '360', label: 'Every 6 Hours' },
            ]}
          />
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
          <div className="text-xs font-bold text-[#020B2D]">Attendant Details &amp; Flags</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input
              label="Attendant Full Name"
              required
              value={attendantName}
              onChange={(e) => setAttendantName(e.target.value)}
              placeholder="e.g., Rajeshbhai Mehta"
            />
            <Input
              label="Attendant 10-Digit Mobile"
              required
              value={attendantMobile}
              onChange={(e) => setAttendantMobile(e.target.value)}
              placeholder="9825011223"
            />
            <Input
              label="Relation"
              required
              value={attendantRelation}
              onChange={(e) => setAttendantRelation(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap gap-6 pt-1">
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
              <input
                type="checkbox"
                checked={isMlc}
                onChange={(e) => setIsMlc(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              Medico-Legal Case (MLC)
            </label>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
              <input
                type="checkbox"
                checked={isInsurance}
                onChange={(e) => setIsInsurance(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              Insurance / TPA / PM-JAY Case
            </label>
          </div>

          {isMlc && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <Input
                label="MLC Registration Number"
                required
                value={mlcNumber}
                onChange={(e) => setMlcNumber(e.target.value)}
                placeholder="MLC/AHM/2026/0419"
              />
              <Input
                label="Police Station"
                value={policeStation}
                onChange={(e) => setPoliceStation(e.target.value)}
                placeholder="Navrangpura Police Station"
              />
            </div>
          )}

          {isInsurance && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <Input
                label="Policy / Beneficary Number"
                required
                value={policyNumber}
                onChange={(e) => setPolicyNumber(e.target.value)}
                placeholder="STAR-2026-88412"
              />
              <Input
                label="TPA / Insurer Name"
                required
                value={tpaName}
                onChange={(e) => setTpaName(e.target.value)}
                placeholder="Medi Assist India TPA"
              />
            </div>
          )}
        </div>

        <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-3 text-xs text-[#020B2D] cursor-pointer">
          <input
            type="checkbox"
            checked={consentSigned}
            onChange={(e) => setConsentSigned(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-slate-300"
          />
          <span>
            <strong>Mandatory Admission &amp; General Treatment Consent Signed:</strong> Patient / next-of-kin briefed on ward tariff, financial estimate, and hospital policies.
          </span>
        </label>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={lookup.freeBeds.length === 0}>
            Confirm Admission &amp; Lock Bed
          </Button>
        </div>
      </form>
    </Modal>
  );
}
