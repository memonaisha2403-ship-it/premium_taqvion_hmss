import type {
  DischargeClearanceItem,
  DischargeSummaryDoc,
  IpdAdmission,
} from '../types/ipd';

export interface SmartDischargeReadiness {
  percentComplete: number;
  clearedCount: number;
  totalClearances: number;
  mandatoryPendingCount: number;
  mandatoryTotal: number;
  pendingDepartmentNames: string[];
  summaryDrafted: boolean;
  summarySigned: boolean;
  hasTakeHomeRx: boolean;
  takeHomeRxCount: number;
  hasFollowUpDate: boolean;
  followUpBooked: boolean;
  readyForDischarge: boolean;
  blockers: string[];
  stageLabel:
    | 'Discharged'
    | 'Ready to Discharge'
    | 'Clearances Pending'
    | 'Summary Unsigned'
    | 'In Preparation';
  stageTone: 'green' | 'blue' | 'amber' | 'neutral';
}

/**
 * Computes a hospital-ready Smart Discharge readiness summary from live IPD records.
 * Pure helper shared across the IPD Discharge Center table, modal, and tests.
 */
export function computeSmartDischargeReadiness(
  admission: Pick<IpdAdmission, 'status'>,
  clearances: DischargeClearanceItem[],
  summary: DischargeSummaryDoc | null | undefined
): SmartDischargeReadiness {
  const totalClearances = clearances.length;
  const clearedCount = clearances.filter((c) => c.status !== 'pending').length;
  const mandatory = clearances.filter((c) => c.mandatory);
  const mandatoryPending = mandatory.filter((c) => c.status === 'pending');
  const pendingDepartmentNames = mandatoryPending.map((c) => c.departmentLabel);

  const summaryDrafted = Boolean(summary);
  const summarySigned = summary?.status === 'signed';
  const takeHomeRxCount = summary?.takeHomeRx?.filter((r) => r.drugName.trim()).length ?? 0;
  const hasTakeHomeRx = takeHomeRxCount > 0;
  const hasFollowUpDate = Boolean(summary?.followUpDate?.trim());
  const followUpBooked = Boolean(summary?.followUpBookedAppointmentId);

  // Weighted checklist: mandatory clearances (70%) + signed summary (20%) + follow-up date (10%)
  const clrRatio =
    mandatory.length > 0
      ? (mandatory.length - mandatoryPending.length) / mandatory.length
      : totalClearances > 0
        ? clearedCount / totalClearances
        : 0;
  const score =
    clrRatio * 70 +
    (summarySigned ? 20 : summaryDrafted ? 10 : 0) +
    (hasFollowUpDate ? 10 : 0);
  const percentComplete =
    admission.status === 'discharged' ? 100 : Math.min(100, Math.round(score));

  const blockers: string[] = [];
  if (mandatoryPending.length > 0) {
    blockers.push(
      `${mandatoryPending.length} mandatory clearance${mandatoryPending.length > 1 ? 's' : ''} pending (${pendingDepartmentNames.join(', ')})`
    );
  }
  if (!summarySigned) {
    blockers.push(
      summaryDrafted
        ? 'Discharge summary draft awaiting doctor signature'
        : 'Discharge summary not yet drafted or signed'
    );
  }
  if (!hasFollowUpDate) {
    blockers.push('Follow-up review date not set');
  }

  const readyForDischarge =
    admission.status !== 'discharged' && mandatoryPending.length === 0 && summarySigned;

  let stageLabel: SmartDischargeReadiness['stageLabel'] = 'In Preparation';
  let stageTone: SmartDischargeReadiness['stageTone'] = 'neutral';
  if (admission.status === 'discharged') {
    stageLabel = 'Discharged';
    stageTone = 'green';
  } else if (readyForDischarge) {
    stageLabel = 'Ready to Discharge';
    stageTone = 'green';
  } else if (mandatoryPending.length === 0 && !summarySigned) {
    stageLabel = 'Summary Unsigned';
    stageTone = 'blue';
  } else if (mandatoryPending.length > 0) {
    stageLabel = 'Clearances Pending';
    stageTone = 'amber';
  }

  return {
    percentComplete,
    clearedCount,
    totalClearances,
    mandatoryPendingCount: mandatoryPending.length,
    mandatoryTotal: mandatory.length,
    pendingDepartmentNames,
    summaryDrafted,
    summarySigned,
    hasTakeHomeRx,
    takeHomeRxCount,
    hasFollowUpDate,
    followUpBooked,
    readyForDischarge,
    blockers,
    stageLabel,
    stageTone,
  };
}
