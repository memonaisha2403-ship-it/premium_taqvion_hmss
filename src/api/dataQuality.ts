import type { SessionContext } from '../types/auth';
import type { DataQualityIssue } from '../types/step9';
import { getDb } from './store';
import { filterTenantRecords, requirePermission } from './guard';
import { formatINR } from '../utils/format';

export const dataQualityApi = {
  getReport(session: SessionContext): {
    issues: DataQualityIssue[];
    counts: { total: number; missingFields: number; orphanCharges: number; stuckStatuses: number };
    scannedAt: string;
  } {
    const db = getDb();
    requirePermission(db, session, 'data_quality.view', 'data_quality');

    const issues: DataQualityIssue[] = [];
    const branchId = session.branchId;
    const today = new Date().toISOString().slice(0, 10);
    const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();

    // 1. Missing required fields
    const patients = filterTenantRecords(session, db.patients).filter((p) => p.branchId === branchId);
    for (const p of patients) {
      if (!p.pinCode?.trim()) {
        issues.push({
          id: `dq-pat-pin-${p.id}`,
          category: 'missing_fields',
          severity: 'medium',
          entityType: 'Patient',
          entityId: p.id,
          recordRef: p.uhid,
          title: `Missing PIN Code: ${p.fullName}`,
          detail: 'Postal PIN code is blank on patient demographic record.',
          recommendedAction: 'Update address & 6-digit PIN in Patient 360',
          route: `/patients/${p.id}`,
        });
      }
      if (p.ageYears < 18 && !p.guardianName?.trim()) {
        issues.push({
          id: `dq-pat-guard-${p.id}`,
          category: 'missing_fields',
          severity: 'high',
          entityType: 'Patient',
          entityId: p.id,
          recordRef: p.uhid,
          title: `Minor Missing Guardian: ${p.fullName} (${p.ageYears}y)`,
          detail: 'Guardian name is mandatory for patients under 18 years.',
          recommendedAction: 'Record guardian name & relationship in Patient 360',
          route: `/patients/${p.id}`,
        });
      }
    }

    const encounters = filterTenantRecords(session, db.encounters).filter((e) => e.branchId === branchId);
    for (const e of encounters) {
      if (e.status === 'signed' && e.icd10Diagnoses.length === 0) {
        issues.push({
          id: `dq-enc-icd-${e.id}`,
          category: 'missing_fields',
          severity: 'low',
          entityType: 'Encounter',
          entityId: e.id,
          recordRef: e.patientUhid,
          title: `Signed Encounter Missing ICD-10 Code (${e.patientName})`,
          detail: `Signed encounter on ${e.visitDate} has no structured ICD-10 diagnosis.`,
          recommendedAction: 'Append ICD-10 diagnosis addendum',
          route: e.appointmentId ? `/emr/encounter/${e.appointmentId}` : `/patients/${e.patientId}`,
        });
      }
    }

    // 2. Orphan charges
    const charges = filterTenantRecords(session, db.charges).filter((c) => c.branchId === branchId);
    const patientSet = new Set(patients.map((p) => p.id));
    for (const c of charges) {
      if (!patientSet.has(c.patientId) && !db.patients.some((p) => p.id === c.patientId && p.deletedAt === null)) {
        issues.push({
          id: `dq-chg-pat-${c.id}`,
          category: 'orphan_charges',
          severity: 'high',
          entityType: 'Charge',
          entityId: c.id,
          recordRef: c.sourceRef,
          title: `Orphan Charge Missing Patient (${formatINR(c.totalPaise)})`,
          detail: `Charge "${c.serviceName}" points to missing patient ID ${c.patientId}.`,
          recommendedAction: 'Review & void invalid charge in Billing',
          route: '/billing',
        });
      } else if (c.status === 'unbilled' && c.createdAt < sevenDaysAgo) {
        issues.push({
          id: `dq-chg-stale-${c.id}`,
          category: 'orphan_charges',
          severity: 'high',
          entityType: 'Charge',
          entityId: c.id,
          recordRef: c.sourceRef,
          title: `Stale Unbilled Charge > 7d: ${c.serviceName} (${formatINR(c.totalPaise)})`,
          detail: `Posted on ${c.createdAt.slice(0, 10)} without being attached to any final bill.`,
          recommendedAction: 'Generate bill or waive in Billing Desk',
          route: '/billing',
        });
      } else if (c.status === 'unbilled' && c.sourceRef.startsWith('ord:')) {
        const orderId = c.sourceRef.slice(4);
        const ord = db.clinicalOrders.find((o) => o.id === orderId);
        if (ord && ord.status === 'cancelled') {
          issues.push({
            id: `dq-chg-canc-${c.id}`,
            category: 'orphan_charges',
            severity: 'high',
            entityType: 'Charge',
            entityId: c.id,
            recordRef: ord.orderNumber,
            title: `Orphan Charge on Cancelled Order ${ord.orderNumber}`,
            detail: `Order "${ord.serviceName}" was cancelled but unbilled charge (${formatINR(c.totalPaise)}) remains.`,
            recommendedAction: 'Waive or cancel orphan order charge',
            route: '/billing',
          });
        }
      }
    }

    // 3. Stuck statuses
    const appointments = filterTenantRecords(session, db.appointments).filter((a) => a.branchId === branchId);
    for (const a of appointments) {
      if (a.appointmentDate < today && (a.status === 'arrived' || a.status === 'triaged' || a.status === 'in_consultation')) {
        issues.push({
          id: `dq-apt-stuck-${a.id}`,
          category: 'stuck_statuses',
          severity: 'medium',
          entityType: 'Appointment',
          entityId: a.id,
          recordRef: a.patientUhid,
          title: `Past OPD Visit Stuck in "${a.status}": ${a.patientName}`,
          detail: `Scheduled on ${a.appointmentDate} (${a.doctorName}) without completion or no-show closure.`,
          recommendedAction: 'Complete or mark no-show in OPD Console',
          route: '/opd/appointments',
        });
      }
    }

    const labOrders = filterTenantRecords(session, db.labWorkOrders).filter((l) => l.branchId === branchId);
    for (const l of labOrders) {
      if (
        (l.status === 'collected' || l.status === 'in_process' || l.status === 'resulted') &&
        Date.now() - new Date(l.createdAt).getTime() > l.tatMinutes * 60000 * 4
      ) {
        issues.push({
          id: `dq-lab-stuck-${l.id}`,
          category: 'stuck_statuses',
          severity: 'medium',
          entityType: 'LabOrder',
          entityId: l.id,
          recordRef: l.accessionNumber,
          title: `Lab Sample Stuck in "${l.status}": ${l.testName}`,
          detail: `${l.accessionNumber} for ${l.patientName} exceeded target TAT (${l.tatMinutes}m).`,
          recommendedAction: 'Verify / validate & release in LIS',
          route: '/lis',
        });
      }
    }

    const clearances = filterTenantRecords(session, db.dischargeClearances);
    for (const clr of clearances) {
      if (clr.status === 'pending' && Date.now() - new Date(clr.startedAt).getTime() > 4 * 3600000) {
        issues.push({
          id: `dq-clr-stuck-${clr.id}`,
          category: 'stuck_statuses',
          severity: 'medium',
          entityType: 'DischargeClearance',
          entityId: clr.id,
          recordRef: clr.admissionId,
          title: `Pending Discharge Clearance > 4h: ${clr.department.toUpperCase()}`,
          detail: `Started at ${clr.startedAt.slice(0, 16)} — holding up bed turnaround.`,
          recommendedAction: 'Complete clearance in IPD Discharge Board',
          route: '/ipd',
        });
      }
    }

    const missingFields = issues.filter((i) => i.category === 'missing_fields').length;
    const orphanCharges = issues.filter((i) => i.category === 'orphan_charges').length;
    const stuckStatuses = issues.filter((i) => i.category === 'stuck_statuses').length;

    return {
      issues,
      counts: {
        total: issues.length,
        missingFields,
        orphanCharges,
        stuckStatuses,
      },
      scannedAt: new Date().toISOString(),
    };
  },
};
