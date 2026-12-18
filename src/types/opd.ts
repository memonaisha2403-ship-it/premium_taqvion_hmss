import type { BaseEntity, MoneyPaise } from './common';
import type { PriceListType } from './catalog';

export type DayOfWeek = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

export interface ScheduleSession {
  label: string;
  startTime: string; // HH:mm
  endTime: string;   // HH:mm
}

export interface DoctorSchedule extends BaseEntity {
  hospitalId: string;
  branchId: string;
  doctorId: string;
  doctorName: string;
  departmentName: string;
  roomNumber: string;
  workingDays: DayOfWeek[];
  sessions: ScheduleSession[];
  slotLengthMinutes: number;
  overbookLimit: number;
  followUpFreeDays: number;
  consultationServiceId: string;
  isActive: boolean;
}

export interface DoctorLeave extends BaseEntity {
  branchId: string;
  doctorId: string;
  doctorName: string;
  date: string; // YYYY-MM-DD
  kind: 'leave' | 'holiday';
  reason: string;
}

export type AppointmentStatus =
  | 'booked'
  | 'arrived'
  | 'triaged'
  | 'in_consultation'
  | 'completed'
  | 'no_show'
  | 'cancelled';

export type BookingSource = 'reception' | 'walk_in' | 'phone' | 'portal';

export interface Appointment extends BaseEntity {
  hospitalId: string;
  branchId: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  doctorId: string;
  doctorName: string;
  departmentName: string;
  appointmentDate: string; // YYYY-MM-DD
  slotTime: string;        // HH:mm
  source: BookingSource;
  visitType: 'new' | 'follow_up' | 'emergency';
  appointmentType?: 'in_person' | 'teleconsultation';
  status: AppointmentStatus;
  chiefComplaint?: string;
  bookedAt: string;
  arrivedAt?: string;
  triagedAt?: string;
  consultStartedAt?: string;
  completedAt?: string;
  cancelledReason?: string;
  isOverbooked?: boolean;
  chargeId?: string;
}

export interface WaitlistEntry extends BaseEntity {
  branchId: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  doctorId: string;
  doctorName: string;
  preferredDate: string;
  notes?: string;
  status: 'waiting' | 'promoted' | 'cancelled';
}

export type QueuePriority = 'emergency' | 'senior_citizen' | 'follow_up' | 'routine';

export interface QueueToken extends BaseEntity {
  hospitalId: string;
  branchId: string;
  appointmentId: string;
  patientId: string;
  patientName: string;
  patientUhid: string;
  doctorId: string;
  doctorName: string;
  roomNumber: string;
  tokenNumber: string;
  priority: QueuePriority;
  priorityRank: number; // 1=emergency, 2=senior, 3=follow_up, 4=routine
  queueDate: string;
  status: AppointmentStatus;
  issuedAt: string;
}

export interface Vitals extends BaseEntity {
  branchId: string;
  patientId: string;
  appointmentId: string;
  recordedAt: string;
  recordedByName: string;
  bpSystolic: number;
  bpDiastolic: number;
  pulseBpm: number;
  temperatureF: number;
  spo2Percent: number;
  weightKg: number;
  heightCm: number;
  bmi: number;
  painScore: number; // 0-10
  triageNotes?: string;
}

export interface Charge extends BaseEntity {
  hospitalId: string;
  branchId: string;
  patientId: string;
  appointmentId?: string;
  sourceRef: string; // idempotency key e.g. appointment:apt-1:consultation
  serviceId: string;
  serviceName: string;
  category?: string;
  doctorId?: string;
  doctorName?: string;
  priceVersionId?: string;
  priceList: PriceListType;
  quantity: number;
  unitPricePaise: MoneyPaise;
  gstPercent: number;
  totalPaise: MoneyPaise;
  description: string;
  manualReason?: string;
  billingDocId?: string;
  status: 'unbilled' | 'billed' | 'waived';
}
