import { StateTransitionError } from '../types/common';
import type { BedStatus, SubscriptionStatus } from '../types/tenant';
import type { BreakGlassStatus, MergeStatus } from '../types/patient';
import type { AppointmentStatus } from '../types/opd';
import type { ClinicalOrderStatus } from '../types/emr';
import type { LabSpecimenStatus } from '../types/lis';
import type { IndentStatus, PurchaseOrderStatus } from '../types/store';
import type { ClaimStatus } from '../types/insurance';
import type { OtBookingStatus, RadOrderStatus } from '../types/erIcuOtRad';
import type {
  AmbulanceTripStatus,
  BloodUnitStatus,
  CssdSetStatus,
  GrievanceStatus,
  HkTaskStatus,
  IncidentStatus,
  MortuaryStatus,
} from '../types/support';
import type { TeleconsultStatus } from '../types/telemedicine';

export const SUBSCRIPTION_TRANSITIONS: Record<SubscriptionStatus, SubscriptionStatus[]> = {
  trial: ['active', 'suspended'],
  active: ['suspended'],
  suspended: ['active'],
};

export const BREAK_GLASS_TRANSITIONS: Record<BreakGlassStatus, BreakGlassStatus[]> = {
  pending_review: ['approved', 'flagged'],
  approved: [],
  flagged: ['approved'],
};

export const BED_TRANSITIONS: Record<BedStatus, BedStatus[]> = {
  available: ['reserved', 'occupied', 'maintenance', 'blocked'],
  reserved: ['occupied', 'available', 'blocked'],
  occupied: ['cleaning', 'available'],
  cleaning: ['available', 'maintenance'],
  maintenance: ['available', 'blocked'],
  blocked: ['available', 'maintenance'],
};

export const APPOINTMENT_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  booked: ['arrived', 'cancelled', 'no_show'],
  arrived: ['triaged', 'in_consultation', 'cancelled'],
  triaged: ['in_consultation', 'cancelled'],
  in_consultation: ['completed'],
  completed: [],
  no_show: [],
  cancelled: [],
};

export const MERGE_TRANSITIONS: Record<MergeStatus, MergeStatus[]> = {
  pending_approval: ['merged', 'rejected'],
  merged: ['undone'],
  rejected: [],
  undone: [],
};

export const ORDER_TRANSITIONS: Record<ClinicalOrderStatus, ClinicalOrderStatus[]> = {
  ordered: ['accepted', 'cancelled'],
  accepted: ['in_progress', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

export const LAB_SPECIMEN_TRANSITIONS: Record<LabSpecimenStatus, LabSpecimenStatus[]> = {
  ordered: ['collected', 'rejected_sample'],
  collected: ['received', 'rejected_sample'],
  received: ['in_process', 'rejected_sample'],
  in_process: ['resulted', 'rejected_sample'],
  resulted: ['verified', 'in_process'],
  verified: ['validated', 'in_process'],
  validated: ['released'],
  released: [],
  rejected_sample: ['recollect'],
  recollect: ['collected'],
};

export const INDENT_TRANSITIONS: Record<IndentStatus, IndentStatus[]> = {
  submitted: ['approved', 'rejected'],
  approved: ['issued', 'rejected'],
  issued: [],
  rejected: [],
};

export const PO_TRANSITIONS: Record<PurchaseOrderStatus, PurchaseOrderStatus[]> = {
  draft: ['approved', 'cancelled'],
  approved: ['partially_received', 'received', 'cancelled'],
  partially_received: ['received'],
  received: [],
  cancelled: [],
};

export const CLAIM_TRANSITIONS: Record<ClaimStatus, ClaimStatus[]> = {
  pre_auth_requested: ['pre_auth_approved', 'query', 'denied'],
  query: ['pre_auth_requested', 'pre_auth_approved', 'submitted', 'denied', 'rejected'],
  denied: [],
  pre_auth_approved: ['claim_prepared', 'query'],
  claim_prepared: ['submitted', 'query'],
  submitted: ['claim_approved', 'query', 'rejected'],
  claim_approved: ['settled'],
  rejected: [],
  settled: [],
};

export type IpdAdmissionState =
  | 'admitted'
  | 'under_treatment'
  | 'discharge_planned'
  | 'clearances_pending'
  | 'discharged';

export const IPD_ADMISSION_TRANSITIONS: Record<IpdAdmissionState, IpdAdmissionState[]> = {
  admitted: ['under_treatment', 'discharge_planned'],
  under_treatment: ['discharge_planned', 'clearances_pending'],
  discharge_planned: ['clearances_pending', 'under_treatment'],
  clearances_pending: ['discharged', 'under_treatment'],
  discharged: [],
};

export const OT_TRANSITIONS: Record<OtBookingStatus, OtBookingStatus[]> = {
  requested: ['approved', 'cancelled', 'postponed'],
  approved: ['pre_op_ready', 'cancelled', 'postponed'],
  pre_op_ready: ['in_theatre', 'cancelled', 'postponed'],
  in_theatre: ['recovery', 'completed'],
  recovery: ['completed'],
  completed: [],
  cancelled: [],
  postponed: ['approved', 'cancelled'],
};

export const RAD_TRANSITIONS: Record<RadOrderStatus, RadOrderStatus[]> = {
  ordered: ['scheduled', 'in_progress', 'cancelled'],
  scheduled: ['in_progress', 'cancelled'],
  in_progress: ['preliminary', 'final', 'cancelled'],
  preliminary: ['final'],
  final: [],
  cancelled: [],
};

export const BLOOD_UNIT_TRANSITIONS: Record<BloodUnitStatus, BloodUnitStatus[]> = {
  collected: ['tested', 'discarded'],
  tested: ['available', 'discarded'],
  available: ['reserved', 'issued', 'discarded'],
  reserved: ['issued', 'available', 'discarded'],
  issued: ['transfused', 'discarded'],
  transfused: [],
  discarded: [],
};

export const CSSD_SET_TRANSITIONS: Record<CssdSetStatus, CssdSetStatus[]> = {
  dirty: ['sterilising'],
  sterilising: ['sterile', 'dirty'],
  sterile: ['issued', 'recalled'],
  issued: ['returned', 'recalled'],
  returned: ['dirty'],
  recalled: ['dirty'],
};

export const HK_TASK_TRANSITIONS: Record<HkTaskStatus, HkTaskStatus[]> = {
  pending: ['in_progress', 'completed'],
  in_progress: ['completed'],
  completed: ['verified'],
  verified: [],
};

export const AMBULANCE_TRIP_TRANSITIONS: Record<AmbulanceTripStatus, AmbulanceTripStatus[]> = {
  booked: ['dispatched', 'cancelled'],
  dispatched: ['on_scene', 'completed', 'cancelled'],
  on_scene: ['completed'],
  completed: [],
  cancelled: [],
};

export const MORTUARY_TRANSITIONS: Record<MortuaryStatus, MortuaryStatus[]> = {
  admitted: ['tagged'],
  tagged: ['awaiting_clearance', 'released'],
  awaiting_clearance: ['released'],
  released: [],
};

export const INCIDENT_TRANSITIONS: Record<IncidentStatus, IncidentStatus[]> = {
  reported: ['rca_in_progress', 'capa_assigned'],
  rca_in_progress: ['capa_assigned', 'closed'],
  capa_assigned: ['closed'],
  closed: [],
};

export const GRIEVANCE_TRANSITIONS: Record<GrievanceStatus, GrievanceStatus[]> = {
  open: ['investigating', 'escalated', 'resolved'],
  investigating: ['escalated', 'resolved'],
  escalated: ['investigating', 'resolved'],
  resolved: ['acknowledged', 'escalated'],
  acknowledged: [],
};

export const TELECONSULT_TRANSITIONS: Record<TeleconsultStatus, TeleconsultStatus[]> = {
  booked: ['patient_waiting', 'cancelled', 'no_show', 'technical_failure'],
  patient_waiting: ['in_consultation', 'cancelled', 'no_show', 'technical_failure'],
  in_consultation: ['completed', 'technical_failure'],
  completed: [],
  no_show: [],
  cancelled: [],
  technical_failure: [],
};

export function assertTransition<T extends string>(
  entityLabel: string,
  transitions: Record<T, T[]>,
  from: T,
  to: T
): void {
  if (from === to) {
    throw new StateTransitionError(`${entityLabel} is already in "${from}" status.`);
  }
  const allowed = transitions[from] ?? [];
  if (!allowed.includes(to)) {
    throw new StateTransitionError(
      `Invalid ${entityLabel} transition from "${from}" to "${to}". Allowed: ${
        allowed.length > 0 ? allowed.join(', ') : 'none (terminal state)'
      }.`
    );
  }
}
