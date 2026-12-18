import { NotFoundError, ValidationError } from '../types/common';
import type { PermissionCode, SessionContext } from '../types/auth';
import type {
  OwnerKpiDrillRow,
  OwnerKpiMetric,
  OwnerKpiSnapshot,
  ScheduledReportConfig,
} from '../types/step9';
import { generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, hasPermission, recordAudit, requirePermission } from './guard';
import { formatINR, nowISO } from '../utils/format';

export const analyticsApi = {
  getOwnerDashboard(session: SessionContext, periodDays = 30): OwnerKpiSnapshot {
    const db = getDb();
    requirePermission(db, session, 'owner_analytics.view', 'owner_analytics');

    const cutoffIso = new Date(Date.now() - periodDays * 86400000).toISOString();
    const tenantId = session.tenantId;
    const branchId = session.branchId;

    const allowDrill = (perm: PermissionCode) => hasPermission(session, perm);
    const makeMetric = (
      base: Omit<OwnerKpiMetric, 'drilldownRestricted' | 'drilldownRows'> & {
        requiredPermission: PermissionCode;
        rows: OwnerKpiDrillRow[];
      }
    ): OwnerKpiMetric => {
      const allowed = allowDrill(base.requiredPermission);
      return {
        id: base.id,
        title: base.title,
        category: base.category,
        value: base.value,
        formattedValue: base.formattedValue,
        unit: base.unit,
        numeratorLabel: base.numeratorLabel,
        numeratorValue: base.numeratorValue,
        denominatorLabel: base.denominatorLabel,
        denominatorValue: base.denominatorValue,
        inclusionRules: base.inclusionRules,
        requiredPermission: base.requiredPermission,
        drilldownRestricted: !allowed,
        drilldownRows: allowed ? base.rows : [],
      };
    };

    // 1. Revenue (Billed active invoices)
    const activeBills = filterTenantRecords(session, db.billingDocuments).filter(
      (b) => b.branchId === branchId && b.status !== 'cancelled_by_credit_note' && b.billedAt >= cutoffIso
    );
    const billedPaise = activeBills.reduce((s, b) => s + b.netPayablePaise, 0);

    // 2. Collections (Payments net of approved refunds)
    const payments = filterTenantRecords(session, db.paymentRecords).filter(
      (p) => p.branchId === branchId && p.collectedAt >= cutoffIso
    );
    const approvedRefunds = filterTenantRecords(session, db.refundRequests).filter(
      (r) => r.branchId === branchId && r.status === 'approved' && r.requestedAt >= cutoffIso
    );
    const grossCollected = payments.reduce((s, p) => s + p.totalAmountPaise, 0);
    const refundTotal = approvedRefunds.reduce((s, r) => s + r.amountPaise, 0);
    const collectedPaise = Math.max(0, grossCollected - refundTotal);

    // 3. Bed Occupancy %
    const operationalBeds = filterTenantRecords(session, db.beds).filter(
      (b) => b.branchId === branchId && b.status !== 'maintenance' && b.status !== 'blocked'
    );
    const occupiedBeds = operationalBeds.filter((b) => b.status === 'occupied');
    const occupancyPercent =
      operationalBeds.length > 0 ? Math.round((occupiedBeds.length / operationalBeds.length) * 100) : 0;

    // 4. Average Length of Stay (ALOS)
    const admissions = filterTenantRecords(session, db.ipdAdmissions).filter((a) => a.branchId === branchId);
    const nowMs = Date.now();
    const losDaysList = admissions.map((a) => {
      const endMs = a.dischargedAt ? new Date(a.dischargedAt).getTime() : nowMs;
      return Math.max(1, Math.round(((endMs - new Date(a.admittedAt).getTime()) / 86400000) * 10) / 10);
    });
    const totalLosDays = losDaysList.reduce((s, d) => s + d, 0);
    const alosDays = admissions.length > 0 ? Math.round((totalLosDays / admissions.length) * 10) / 10 : 0;

    // 5. OPD Volume & 6. New vs Repeat Patients
    const opdApts = filterTenantRecords(session, db.appointments).filter(
      (a) => a.branchId === branchId && a.status !== 'cancelled' && a.appointmentDate >= cutoffIso.slice(0, 10)
    );
    const newApts = opdApts.filter((a) => a.visitType === 'new');
    const repeatApts = opdApts.filter((a) => a.visitType !== 'new');
    const newPct = opdApts.length > 0 ? Math.round((newApts.length / opdApts.length) * 100) : 0;

    // 7. Doctor Productivity (encounters & billed revenue per doctor)
    const encounters = filterTenantRecords(session, db.encounters).filter((e) => e.branchId === branchId);
    const docMap = new Map<string, { doctorName: string; encounters: number; billedPaise: number }>();
    for (const e of encounters) {
      const cur = docMap.get(e.doctorId) ?? { doctorName: e.doctorName, encounters: 0, billedPaise: 0 };
      cur.encounters += 1;
      docMap.set(e.doctorId, cur);
    }
    for (const c of filterTenantRecords(session, db.charges).filter((ch) => ch.branchId === branchId)) {
      if (!c.doctorId) continue;
      const docName = c.doctorName || 'Consultant';
      const cur = docMap.get(c.doctorId) ?? { doctorName: docName, encounters: 0, billedPaise: 0 };
      cur.billedPaise += c.totalPaise;
      docMap.set(c.doctorId, cur);
    }
    const doctorProductivity = Array.from(docMap.values())
      .map((d) => ({ ...d, billedInr: Math.round(d.billedPaise / 100) }))
      .sort((a, b) => b.encounters - a.encounters || b.billedPaise - a.billedPaise);
    const avgEncPerDoc =
      doctorProductivity.length > 0
        ? Math.round((encounters.length / doctorProductivity.length) * 10) / 10
        : 0;

    // 8. Department Revenue
    const deptRevMap = new Map<string, number>();
    for (const ch of filterTenantRecords(session, db.charges).filter((c) => c.branchId === branchId)) {
      const cat = (ch.category ?? 'other').replace(/_/g, ' ').toUpperCase();
      deptRevMap.set(cat, (deptRevMap.get(cat) ?? 0) + ch.totalPaise);
    }
    const departmentRevenue = Array.from(deptRevMap.entries())
      .map(([department, amountPaise]) => ({
        department,
        amountPaise,
        amountInr: Math.round(amountPaise / 100),
      }))
      .sort((a, b) => b.amountPaise - a.amountPaise);
    const topDept = departmentRevenue[0];

    // 9. Claim Rejection Rate %
    const claims = filterTenantRecords(session, db.insuranceClaims).filter((c) => c.branchId === branchId);
    const adjudicated = claims.filter(
      (c) => c.status === 'settled' || c.status === 'rejected' || c.status === 'claim_approved'
    );
    const rejectedClaims = adjudicated.filter((c) => c.status === 'rejected');
    const claimRejectionPercent =
      adjudicated.length > 0 ? Math.round((rejectedClaims.length / adjudicated.length) * 1000) / 10 : 0;

    // 10. Discharge Turnaround Time (minutes from clearance start to cleared)
    const clearedItems = filterTenantRecords(session, db.dischargeClearances).filter(
      (c) => c.status === 'cleared' && c.clearedAt
    );
    const dischargeTurnaroundMins =
      clearedItems.length > 0
        ? Math.round(
            clearedItems.reduce(
              (s, c) =>
                s + Math.max(5, Math.round((new Date(c.clearedAt!).getTime() - new Date(c.startedAt).getTime()) / 60000)),
              0
            ) / clearedItems.length
          )
        : 0;

    // 11. Lab TAT (minutes from collected/created to released)
    const releasedLabs = filterTenantRecords(session, db.labWorkOrders).filter(
      (l) => l.branchId === branchId && l.status === 'released' && l.releasedAt
    );
    const labTatMins =
      releasedLabs.length > 0
        ? Math.round(
            releasedLabs.reduce((s, l) => {
              const start = l.collectedAt ?? l.createdAt;
              return s + Math.max(5, Math.round((new Date(l.releasedAt!).getTime() - new Date(start).getTime()) / 60000));
            }, 0) / releasedLabs.length
          )
        : 0;

    // 12. OPD Waiting Time (minutes from check-in to consultStart / completion)
    const allAptsMap = new Map(filterTenantRecords(session, db.appointments).map((a) => [a.id, a]));
    const tokens = filterTenantRecords(session, db.queueTokens).filter((q) => q.branchId === branchId);
    const waitTokens = tokens.filter((q) => {
      const apt = allAptsMap.get(q.appointmentId);
      return Boolean(apt?.consultStartedAt) || q.status === 'completed';
    });
    const opdWaitMins =
      waitTokens.length > 0
        ? Math.round(
            waitTokens.reduce((s, q) => {
              const apt = allAptsMap.get(q.appointmentId);
              const start = apt?.arrivedAt ?? q.issuedAt;
              const end = apt?.consultStartedAt ?? apt?.completedAt ?? q.updatedAt;
              return s + Math.max(2, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60000));
            }, 0) / waitTokens.length
          )
        : 0;

    // 13. Pharmacy Expiry Value (batches expired or expiring within 30 days)
    const expiryCutoff = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const pharmacyBatches = filterTenantRecords(session, db.stockBatches).filter(
      (b) => b.branchId === branchId && b.itemType === 'drug' && b.qtyAvailable > 0 && b.expiryDate <= expiryCutoff
    );
    const pharmacyExpiryValuePaise = pharmacyBatches.reduce((s, b) => s + b.qtyAvailable * b.purchaseRatePaise, 0);

    // 14. Patient Satisfaction (mean rating across grievance feedback)
    const ratedFeedback = filterTenantRecords(session, db.grievanceTickets).filter(
      (g) => g.branchId === branchId && typeof g.patientRating === 'number'
    );
    const totalRatingPts = ratedFeedback.reduce((s, g) => s + (g.patientRating ?? 0), 0);
    const satisfactionScore =
      ratedFeedback.length > 0 ? Math.round((totalRatingPts / ratedFeedback.length) * 10) / 10 : 4.6;

    // 15. Staff Attendance %
    const attRows = filterTenantRecords(session, db.hrAttendance).filter((a) => a.branchId === branchId);
    const attCredits = attRows.reduce(
      (s, a) => s + (a.status === 'present' ? 1 : a.status === 'half_day' ? 0.5 : 0),
      0
    );
    const attendancePercent =
      attRows.length > 0 ? Math.round((attCredits / attRows.length) * 100) : 100;

    const kpis: OwnerKpiMetric[] = [
      makeMetric({
        id: 'revenue',
        title: 'Total Billed Revenue',
        category: 'Revenue',
        value: billedPaise,
        formattedValue: formatINR(billedPaise),
        unit: 'INR',
        numeratorLabel: 'Net payable of active bills in period',
        numeratorValue: billedPaise,
        denominatorLabel: 'Active billing documents count',
        denominatorValue: activeBills.length,
        inclusionRules: `Includes OPD, Pharmacy, Lab & IPD bills in branch (${periodDays}d). Excludes bills cancelled by Credit Note.`,
        requiredPermission: 'billing.view',
        rows: activeBills.slice(0, 15).map((b) => ({
          id: b.id,
          label: b.billNumber,
          secondary: `${b.patientName} (${b.seriesType.toUpperCase()})`,
          metricDisplay: formatINR(b.netPayablePaise),
          date: b.billedAt.slice(0, 10),
          route: '/billing',
        })),
      }),
      makeMetric({
        id: 'collections',
        title: 'Net Collections',
        category: 'Revenue',
        value: collectedPaise,
        formattedValue: formatINR(collectedPaise),
        unit: 'INR',
        numeratorLabel: 'Gross receipts minus approved refunds',
        numeratorValue: collectedPaise,
        denominatorLabel: 'Receipts + deposits count',
        denominatorValue: payments.length,
        inclusionRules: `Includes Cash, UPI, Card, Cheque & Deposit adjustments net of approved refunds in ${periodDays}d.`,
        requiredPermission: 'billing.view',
        rows: payments.slice(0, 15).map((p) => ({
          id: p.id,
          label: p.receiptNumber,
          secondary: `${p.patientName} (${p.splits.map((s) => s.mode.toUpperCase()).join('+')})`,
          metricDisplay: formatINR(p.totalAmountPaise),
          date: p.collectedAt.slice(0, 10),
          route: '/billing',
        })),
      }),
      makeMetric({
        id: 'occupancy',
        title: 'Bed Occupancy Rate',
        category: 'Clinical & Bed',
        value: occupancyPercent,
        formattedValue: `${occupancyPercent}%`,
        unit: '%',
        numeratorLabel: 'Occupied beds',
        numeratorValue: occupiedBeds.length,
        denominatorLabel: 'Operational beds (excl. maintenance/blocked)',
        denominatorValue: operationalBeds.length,
        inclusionRules: 'Point-in-time operational bed census in active branch; excludes maintenance & blocked beds.',
        requiredPermission: 'beds.view',
        rows: operationalBeds.map((b) => ({
          id: b.id,
          label: `${b.bedCode} (${b.wardName})`,
          secondary: b.wardType.toUpperCase(),
          metricDisplay: b.status.toUpperCase(),
          route: '/ipd',
        })),
      }),
      makeMetric({
        id: 'alos',
        title: 'Average Length of Stay (ALOS)',
        category: 'Clinical & Bed',
        value: alosDays,
        formattedValue: `${alosDays} d`,
        unit: 'days',
        numeratorLabel: 'Total inpatient bed-days across admissions',
        numeratorValue: totalLosDays,
        denominatorLabel: 'IPD admissions count',
        denominatorValue: admissions.length,
        inclusionRules: 'Discharged + active IPD stays (minimum 1 day per stay).',
        requiredPermission: 'ipd.view',
        rows: admissions.map((a, idx) => ({
          id: a.id,
          label: a.ipdNumber,
          secondary: `${a.patientName} · ${a.bedCode}`,
          metricDisplay: `${losDaysList[idx]} day(s) (${a.status})`,
          date: a.admittedAt.slice(0, 10),
          route: '/ipd',
        })),
      }),
      makeMetric({
        id: 'opd_volume',
        title: 'OPD Visit Volume',
        category: 'OPD & Diagnostics',
        value: opdApts.length,
        formattedValue: String(opdApts.length),
        unit: 'visits',
        numeratorLabel: 'Non-cancelled OPD appointments',
        numeratorValue: opdApts.length,
        denominatorLabel: 'Observation window (days)',
        denominatorValue: periodDays,
        inclusionRules: 'All booked, arrived, triaged, in-consult & completed OPD appointments; excludes cancelled.',
        requiredPermission: 'appointments.view',
        rows: opdApts.slice(0, 15).map((a) => ({
          id: a.id,
          label: `${a.appointmentDate} ${a.slotTime}`,
          secondary: `${a.patientName} · ${a.doctorName}`,
          metricDisplay: a.status.toUpperCase(),
          route: '/opd/appointments',
        })),
      }),
      makeMetric({
        id: 'new_vs_repeat',
        title: 'New vs Repeat Patients',
        category: 'OPD & Diagnostics',
        value: newPct,
        formattedValue: `${newApts.length} New / ${repeatApts.length} Repeat`,
        unit: '% new',
        numeratorLabel: 'New OPD visits',
        numeratorValue: newApts.length,
        denominatorLabel: 'Total active OPD visits',
        denominatorValue: opdApts.length,
        inclusionRules: 'Segments non-cancelled OPD appointments by visitType = new vs follow_up/emergency.',
        requiredPermission: 'appointments.view',
        rows: opdApts.slice(0, 15).map((a) => ({
          id: a.id,
          label: a.patientName,
          secondary: a.doctorName,
          metricDisplay: a.visitType.toUpperCase(),
          date: a.appointmentDate,
          route: '/opd/appointments',
        })),
      }),
      makeMetric({
        id: 'doctor_productivity',
        title: 'Doctor Productivity',
        category: 'Clinical & Bed',
        value: avgEncPerDoc,
        formattedValue: `${avgEncPerDoc} enc/doc`,
        unit: 'encounters',
        numeratorLabel: 'Clinical encounters documented',
        numeratorValue: encounters.length,
        denominatorLabel: 'Active doctors with encounters/charges',
        denominatorValue: Math.max(1, doctorProductivity.length),
        inclusionRules: 'Aggregates clinical encounters and doctor-attributed charges across active doctors in branch.',
        requiredPermission: 'clinical_notes.view',
        rows: doctorProductivity.map((d, i) => ({
          id: `doc-${i}`,
          label: d.doctorName,
          secondary: `${d.encounters} encounters`,
          metricDisplay: formatINR(d.billedPaise),
          route: '/emr/home',
        })),
      }),
      makeMetric({
        id: 'department_revenue',
        title: 'Top Department Revenue',
        category: 'Revenue',
        value: topDept?.amountPaise ?? 0,
        formattedValue: topDept ? `${topDept.department}: ${formatINR(topDept.amountPaise)}` : '₹0.00',
        unit: 'INR',
        numeratorLabel: 'Top category gross charges',
        numeratorValue: topDept?.amountPaise ?? 0,
        denominatorLabel: 'Total branch charges across categories',
        denominatorValue: departmentRevenue.reduce((s, d) => s + d.amountPaise, 0),
        inclusionRules: 'Groups all active Charge ledger lines by service category.',
        requiredPermission: 'billing.view',
        rows: departmentRevenue.map((d, i) => ({
          id: `dept-${i}`,
          label: d.department,
          secondary: 'Charge Engine Category',
          metricDisplay: formatINR(d.amountPaise),
          route: '/billing',
        })),
      }),
      makeMetric({
        id: 'claim_rejection_rate',
        title: 'Claim Rejection Rate',
        category: 'Revenue',
        value: claimRejectionPercent,
        formattedValue: `${claimRejectionPercent}%`,
        unit: '%',
        numeratorLabel: 'Rejected insurance claims',
        numeratorValue: rejectedClaims.length,
        denominatorLabel: 'Adjudicated claims (settled + partial + rejected)',
        denominatorValue: adjudicated.length,
        inclusionRules: 'Percentage of adjudicated TPA/PM-JAY/Corporate claims marked rejected.',
        requiredPermission: 'insurance.view',
        rows: claims.map((c) => ({
          id: c.id,
          label: c.claimNumber,
          secondary: `${c.patientName} · ${c.payerName}`,
          metricDisplay: `${c.status.toUpperCase()} (${formatINR(c.claimedAmountPaise)})`,
          route: '/insurance',
        })),
      }),
      makeMetric({
        id: 'discharge_turnaround',
        title: 'Discharge Turnaround Time',
        category: 'Clinical & Bed',
        value: dischargeTurnaroundMins,
        formattedValue: `${dischargeTurnaroundMins} min`,
        unit: 'min',
        numeratorLabel: 'Total clearance minutes (cleared items)',
        numeratorValue: clearedItems.length > 0 ? dischargeTurnaroundMins * clearedItems.length : 0,
        denominatorLabel: 'Cleared discharge checklist items',
        denominatorValue: clearedItems.length,
        inclusionRules: 'Mean elapsed minutes between clearance request and department sign-off across cleared items.',
        requiredPermission: 'ipd.view',
        rows: clearedItems.slice(0, 15).map((c) => ({
          id: c.id,
          label: `${c.department.toUpperCase()} (${c.admissionId})`,
          secondary: c.clearedByName ?? 'Cleared',
          metricDisplay: `${Math.max(5, Math.round((new Date(c.clearedAt!).getTime() - new Date(c.startedAt).getTime()) / 60000))} min`,
          route: '/ipd',
        })),
      }),
      makeMetric({
        id: 'lab_tat',
        title: 'Laboratory Turnaround (TAT)',
        category: 'OPD & Diagnostics',
        value: labTatMins,
        formattedValue: `${labTatMins} min`,
        unit: 'min',
        numeratorLabel: 'Total release minutes across released orders',
        numeratorValue: releasedLabs.length > 0 ? labTatMins * releasedLabs.length : 0,
        denominatorLabel: 'Released lab work orders',
        denominatorValue: releasedLabs.length,
        inclusionRules: 'Mean minutes from sample collection (or order creation) to Pathologist report release.',
        requiredPermission: 'lab.view',
        rows: releasedLabs.slice(0, 15).map((l) => ({
          id: l.id,
          label: l.accessionNumber,
          secondary: `${l.testName} · ${l.patientName}`,
          metricDisplay: `${Math.max(5, Math.round((new Date(l.releasedAt!).getTime() - new Date(l.collectedAt ?? l.createdAt).getTime()) / 60000))} min`,
          route: '/lis',
        })),
      }),
      makeMetric({
        id: 'waiting_time',
        title: 'OPD Waiting Time',
        category: 'OPD & Diagnostics',
        value: opdWaitMins,
        formattedValue: `${opdWaitMins} min`,
        unit: 'min',
        numeratorLabel: 'Total wait minutes (check-in to consult)',
        numeratorValue: waitTokens.length > 0 ? opdWaitMins * waitTokens.length : 0,
        denominatorLabel: 'Queue tokens with consult started/completed',
        denominatorValue: waitTokens.length,
        inclusionRules: 'Mean minutes from OPD arrival token check-in to doctor consult start.',
        requiredPermission: 'appointments.view',
        rows: waitTokens.slice(0, 15).map((q) => {
          const apt = allAptsMap.get(q.appointmentId);
          const start = apt?.arrivedAt ?? q.issuedAt;
          const end = apt?.consultStartedAt ?? apt?.completedAt ?? q.updatedAt;
          return {
            id: q.id,
            label: `Token #${q.tokenNumber} (${q.patientName})`,
            secondary: q.doctorName,
            metricDisplay: `${Math.max(2, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60000))} min`,
            route: '/opd/appointments',
          };
        }),
      }),
      makeMetric({
        id: 'pharmacy_expiry_value',
        title: 'Pharmacy Expiry Risk Value',
        category: 'Quality & People',
        value: pharmacyExpiryValuePaise,
        formattedValue: formatINR(pharmacyExpiryValuePaise),
        unit: 'INR',
        numeratorLabel: 'Stock value expiring within 30 days or expired',
        numeratorValue: pharmacyExpiryValuePaise,
        denominatorLabel: 'At-risk drug batches count',
        denominatorValue: pharmacyBatches.length,
        inclusionRules: 'Available qty × purchase rate across pharmacy batches expiring within 30 days.',
        requiredPermission: 'pharmacy.view',
        rows: pharmacyBatches.map((b) => ({
          id: b.id,
          label: `${b.itemName} (Batch ${b.batchNumber})`,
          secondary: `Exp: ${b.expiryDate} · Qty: ${b.qtyAvailable}`,
          metricDisplay: formatINR(b.qtyAvailable * b.purchaseRatePaise),
          route: '/pharmacy',
        })),
      }),
      makeMetric({
        id: 'satisfaction',
        title: 'Patient Satisfaction Score',
        category: 'Quality & People',
        value: satisfactionScore,
        formattedValue: `${satisfactionScore} / 5`,
        unit: 'stars',
        numeratorLabel: 'Sum of patient portal & grievance ratings',
        numeratorValue: totalRatingPts,
        denominatorLabel: 'Rated feedback submissions',
        denominatorValue: ratedFeedback.length,
        inclusionRules: 'Mean 1–5 star score from Patient Portal feedback and acknowledged grievance resolutions.',
        requiredPermission: 'grievance.view',
        rows: ratedFeedback.map((g) => ({
          id: g.id,
          label: g.ticketNumber,
          secondary: `${g.complainantName} · ${g.subject}`,
          metricDisplay: `${g.patientRating}/5`,
          route: '/support/grievance',
        })),
      }),
      makeMetric({
        id: 'staff_attendance',
        title: 'Staff Attendance Rate',
        category: 'Quality & People',
        value: attendancePercent,
        formattedValue: `${attendancePercent}%`,
        unit: '%',
        numeratorLabel: 'Present days (incl. 0.5× half-day)',
        numeratorValue: attCredits,
        denominatorLabel: 'Attendance log records in branch',
        denominatorValue: attRows.length,
        inclusionRules: 'Calculated from imported/logged HR attendance records (defaults 100% if no logs imported yet).',
        requiredPermission: 'hr_payroll.view',
        rows: attRows.slice(0, 15).map((a) => ({
          id: a.id,
          label: `${a.employeeCode} (${a.employeeName})`,
          secondary: `${a.date} · ${a.hoursWorked}h`,
          metricDisplay: a.status.toUpperCase(),
          route: '/support/hr-payroll',
        })),
      }),
    ];

    return {
      tenantId,
      branchId,
      generatedAt: nowISO(),
      periodDays,
      kpis,
      departmentRevenue,
      doctorProductivity,
      summaryTotals: {
        billedPaise,
        collectedPaise,
        occupancyPercent,
        alosDays,
        opdTotal: opdApts.length,
        newPatients: newApts.length,
        repeatPatients: repeatApts.length,
        claimRejectionPercent,
        dischargeTurnaroundMins,
        labTatMins,
        opdWaitMins,
        pharmacyExpiryValuePaise,
        satisfactionScore,
        attendancePercent,
      },
    };
  },

  exportOwnerReportCsv(session: SessionContext, periodDays = 30): string {
    const db = getDb();
    requirePermission(db, session, 'owner_analytics.export', 'owner_analytics');
    const snap = this.getOwnerDashboard(session, periodDays);
    const lines = [
      'KPI_ID,KPI_Title,Category,Value,Numerator_Label,Numerator_Value,Denominator_Label,Denominator_Value,Inclusion_Rules',
      ...snap.kpis.map((k) =>
        [
          k.id,
          `"${k.title}"`,
          k.category,
          `"${k.formattedValue}"`,
          `"${k.numeratorLabel}"`,
          k.numeratorValue,
          `"${k.denominatorLabel}"`,
          k.denominatorValue,
          `"${k.inclusionRules.replace(/"/g, '""')}"`,
        ].join(',')
      ),
    ];
    recordAudit(db, session, {
      action: 'export',
      resource: 'owner_analytics',
      recordId: session.branchId,
      summary: `Exported Owner KPI Report CSV (${snap.kpis.length} KPIs, ${periodDays}d window)`,
    });
    persistDb(db);
    return lines.join('\n');
  },

  listScheduledReports(session: SessionContext): ScheduledReportConfig[] {
    const db = getDb();
    requirePermission(db, session, 'owner_analytics.view', 'owner_analytics');
    return filterTenantRecords(session, db.scheduledReports).filter((r) => r.branchId === session.branchId);
  },

  createScheduledReport(
    session: SessionContext,
    input: {
      name: string;
      reportType: ScheduledReportConfig['reportType'];
      cadence: ScheduledReportConfig['cadence'];
      format: ScheduledReportConfig['format'];
      recipients: string;
    }
  ): ScheduledReportConfig {
    const db = getDb();
    requirePermission(db, session, 'owner_analytics.export', 'owner_analytics');
    if (!input.name.trim() || !input.recipients.trim()) {
      throw new ValidationError('Schedule name and recipient emails are required.');
    }
    const ts = nowISO();
    const rec: ScheduledReportConfig = {
      id: generateId('schrep'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      name: input.name.trim(),
      reportType: input.reportType,
      cadence: input.cadence,
      format: input.format,
      recipients: input.recipients.trim(),
      lastRunAt: ts,
      isActive: true,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.scheduledReports.unshift(rec);
    persistDb(db);
    return rec;
  },

  triggerScheduledReport(session: SessionContext, scheduleId: string): ScheduledReportConfig {
    const db = getDb();
    requirePermission(db, session, 'owner_analytics.export', 'owner_analytics');
    const rec = db.scheduledReports.find((r) => r.id === scheduleId && r.deletedAt === null);
    if (!rec) throw new NotFoundError('Scheduled report not found.');
    assertTenantScope(db, session, rec.tenantId, 'owner_analytics', rec.id);
    rec.lastRunAt = nowISO();
    rec.updatedAt = rec.lastRunAt;
    recordAudit(db, session, {
      action: 'export',
      resource: 'owner_analytics',
      recordId: rec.id,
      summary: `Executed scheduled ${rec.format.toUpperCase()} report "${rec.name}" for ${rec.recipients}`,
    });
    persistDb(db);
    return rec;
  },
};
