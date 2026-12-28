import { AlertTriangle, ShieldAlert, UserCheck } from 'lucide-react';
import type { Patient } from '../../types/patient';
import { StatusChip } from '../ui/StatusChip';

interface PatientBannerProps {
  patient: Patient;
  isBreakGlass?: boolean;
}

export function PatientBanner({ patient, isBreakGlass }: PatientBannerProps) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {patient.photoDataUrl ? (
          <img
            src={patient.photoDataUrl}
            alt={patient.fullName}
            className="h-11 w-11 rounded-lg object-cover border border-slate-200 shrink-0"
          />
        ) : (
          <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-[#020B2D] text-white text-sm font-bold shrink-0">
            {patient.fullName
              .split(' ')
              .slice(0, 2)
              .map((n) => n[0])
              .join('')}
          </div>
        )}
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#020B2D]">
              {patient.fullName}
              {patient.localName ? ` (${patient.localName})` : ''}
            </h3>
            <span className="text-xs text-slate-500 tabular-nums">
              {patient.ageYears}y / {patient.sex}
            </span>
            {patient.ageYears >= 60 && (
              <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-800">
                Senior Citizen
              </span>
            )}
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="font-mono text-xs font-semibold text-[#020B2D]">{patient.uhid}</span>
            {patient.bloodGroup && (
              <>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="text-xs font-semibold text-slate-700">{patient.bloodGroup}</span>
              </>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span className="tabular-nums">{patient.mobile}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>{patient.city} ({patient.pinCode})</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="uppercase font-medium text-[#020B2D]">
              Payer: {patient.payerClass}
            </span>
            {patient.idProofNumberMasked && (
              <>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="font-mono">
                  ID: {patient.idProofType?.toUpperCase()} {patient.idProofNumberMasked}
                </span>
              </>
            )}
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              ABDM-ready: {patient.abhaNumber ? patient.abhaNumber : 'Not linked'}
            </span>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {isBreakGlass && <StatusChip tone="amber" label="Break-Glass Session" />}
        {(() => {
          const allergyList = Array.isArray(patient.allergies) ? patient.allergies : [];
          if (allergyList.length > 0) {
            return <StatusChip tone="red" label={`Allergy: ${allergyList.join(', ')}`} />;
          }
          if (patient.allergyStatus === 'unverified') {
            return <StatusChip tone="amber" label="Allergy Info Unverified" />;
          }
          return <StatusChip tone="green" label="No Known Allergies" />;
        })()}
        {Array.isArray(patient.alerts) && patient.alerts.length > 0 && (
          <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
            <AlertTriangle className="h-3.5 w-3.5" />
            {patient.alerts[0]}
          </span>
        )}
        {patient.abhaNumber && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
            <UserCheck className="h-3.5 w-3.5" />
            ABHA Field Populated
          </span>
        )}
        {patient.isRestrictedScope && !isBreakGlass && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
            <ShieldAlert className="h-3.5 w-3.5" />
            Cross-Branch Restricted
          </span>
        )}
      </div>
    </div>
  );
}
