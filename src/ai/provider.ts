import type { AiSourceLink, OwnerKpiSnapshot } from '../types/step9';
import { formatINR } from '../utils/format';

export const AI_PROVIDER_INFO = {
  providerLabel: 'MockAssistiveAiProvider (Client-Safe Assistive Drafts — No Browser LLM Key)',
  modelId: 'taqvion-mock-assist-v1',
  isMockProvider: true,
} as const;

export interface VisitNoteDraftOutput {
  subjective: string;
  historyOfPresentIllness: string;
  objective: string;
  assessment: string;
  plan: string;
  fullDraftText: string;
}

export interface ChartSummaryInput {
  patientId: string;
  patientUhid: string;
  ageYears: number;
  sex: string;
  allergies: { allergen: string; severity: string }[];
  problems: { problemName: string; icdCode?: string; status: string }[];
  encounters: { id: string; appointmentId?: string; visitDate: string; doctorName: string; assessment: string; status: string }[];
  releasedLabs: { id: string; testName: string; accessionNumber: string; releasedAt: string; hasCritical: boolean }[];
  signedRx: { id: string; rxNumber: string; itemsCount: number; signedAt?: string }[];
  admissions: { id: string; ipdNumber: string; bedCode: string; status: string; admittedAt: string }[];
}

export interface BillingAnomalyInput {
  branchName: string;
  preDischargeFindings: { admissionId: string; ipdNumber: string; patientName: string; issuesCount: number; details: string[] }[];
  staleUnbilledCount: number;
  staleUnbilledPaise: number;
  cancelledOrderChargesCount: number;
  highDiscountsCount: number;
}

export interface NoShowRiskInput {
  appointmentId: string;
  patientUhid: string;
  appointmentDate: string;
  slotTime: string;
  visitType: string;
  source: string;
  priorNoShows: number;
  priorCompleted: number;
  leadDays: number;
}

export interface OwnerKpiQaInput {
  question: string;
  periodDays: number;
  summaryTotals: OwnerKpiSnapshot['summaryTotals'];
  departmentRevenue: OwnerKpiSnapshot['departmentRevenue'];
  doctorProductivity: OwnerKpiSnapshot['doctorProductivity'];
}

export const MockAssistiveAiProvider = {
  info: AI_PROVIDER_INFO,

  draftVisitNote(input: {
    dictationText: string;
    specialtyCode: string;
    patientUhid: string;
  }): VisitNoteDraftOutput {
    const clean = input.dictationText.trim();
    const sentences = clean
      .split(/[.!?\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const leadComplaint = sentences[0] ?? clean;
    const examClues = sentences.filter((s) =>
      /\b(bp|pulse|hr|temp|spo2|exam|chest|abdomen|lungs|tender|normal|clear|afebrile|\d{2,3}\/\d{2,3})\b/i.test(s)
    );
    const contextClues = sentences.filter((s) => s !== leadComplaint && !examClues.includes(s));

    const subjective = `[AI DRAFT] Patient (${input.patientUhid}) reports: ${leadComplaint}.`;
    const historyOfPresentIllness =
      contextClues.length > 0
        ? `[AI DRAFT] Dictated context (${input.specialtyCode}): ${contextClues.join('. ')}.`
        : `[AI DRAFT] Onset and progression captured from dictation for clinician verification.`;
    const objective =
      examClues.length > 0
        ? `[AI DRAFT] Dictated findings: ${examClues.join('; ')}.`
        : `[AI DRAFT] Pending physical examination & vital signs verification by clinician.`;
    const assessment =
      `[AI DRAFT — NOT A DIAGNOSIS] Clinician review required to confirm differential/ICD-10 coding based on: "${leadComplaint}".`;
    const plan =
      `[AI DRAFT — NO ORDERS OR RX ISSUED] Suggested clinician review items: validate vitals/allergies, confirm required investigations, document final medication plan and follow-up precautions.`;

    const fullDraftText = [
      'AI DRAFT — Clinician must review, edit, and sign before locking.',
      `Subjective: ${subjective}`,
      `HPI: ${historyOfPresentIllness}`,
      `Objective: ${objective}`,
      `Assessment Consideration: ${assessment}`,
      `Plan Checklist: ${plan}`,
    ].join('\n');

    return {
      subjective,
      historyOfPresentIllness,
      objective,
      assessment,
      plan,
      fullDraftText,
    };
  },

  summarizeChart(input: ChartSummaryInput): { outputText: string; sourceLinks: AiSourceLink[] } {
    const sourceLinks: AiSourceLink[] = [
      {
        label: `Patient 360 (${input.patientUhid})`,
        recordType: 'patient',
        recordId: input.patientId,
        route: `/patients/${input.patientId}`,
      },
    ];

    for (const enc of input.encounters.slice(0, 2)) {
      sourceLinks.push({
        label: `Encounter ${enc.visitDate} (${enc.status})`,
        recordType: 'encounter',
        recordId: enc.id,
        route: enc.appointmentId ? `/emr/encounter/${enc.appointmentId}` : `/patients/${input.patientId}`,
      });
    }
    for (const lab of input.releasedLabs.slice(0, 2)) {
      sourceLinks.push({
        label: `Lab ${lab.accessionNumber}: ${lab.testName}`,
        recordType: 'lab_report',
        recordId: lab.id,
        route: '/lis',
      });
    }
    for (const adm of input.admissions.slice(0, 1)) {
      sourceLinks.push({
        label: `IPD ${adm.ipdNumber} (${adm.bedCode})`,
        recordType: 'admission',
        recordId: adm.id,
        route: '/ipd',
      });
    }

    const activeProblems = input.problems.filter((p) => p.status === 'active');
    const lines = [
      `[AI DRAFT — CHART SUMMARY FOR CLINICIAN REVIEW ONLY]`,
      `Patient ${input.patientUhid} (${input.ageYears}y/${input.sex.toUpperCase()}):`,
      `• Allergies: ${
        input.allergies.length > 0
          ? input.allergies.map((a) => `${a.allergen} (${a.severity})`).join(', ')
          : 'None recorded in chart'
      }.`,
      `• Active Problems (${activeProblems.length}): ${
        activeProblems.length > 0
          ? activeProblems.map((p) => `${p.problemName}${p.icdCode ? ` [${p.icdCode}]` : ''}`).join('; ')
          : 'None listed'
      }.`,
      `• Recent Encounters (${input.encounters.length}): ${
        input.encounters.length > 0
          ? input.encounters
              .slice(0, 2)
              .map((e) => `${e.visitDate} w/ ${e.doctorName} — ${e.assessment || 'Assessment pending'}`)
              .join(' | ')
          : 'No encounters recorded'
      }.`,
      `• Released Labs (${input.releasedLabs.length}) & Signed Prescriptions (${input.signedRx.length}): ${
        input.releasedLabs.some((l) => l.hasCritical)
          ? 'Attention: Critical lab flag present in released history.'
          : 'No critical flags in latest released reports.'
      }`,
      `• Admissions: ${
        input.admissions.length > 0
          ? input.admissions.map((a) => `${a.ipdNumber} (${a.status})`).join(', ')
          : 'OPD history only'
      }.`,
    ];

    return { outputText: lines.join('\n'), sourceLinks };
  },

  analyzeBillingAnomalies(input: BillingAnomalyInput): { outputText: string; sourceLinks: AiSourceLink[] } {
    const sourceLinks: AiSourceLink[] = [
      { label: 'Billing & Charge Engine', recordType: 'bill', recordId: 'billing-desk', route: '/billing' },
    ];
    const lines: string[] = [
      `[AI DRAFT — BILLING ANOMALY HINTS (${input.branchName}) — NO BILLS MUTATED]`,
    ];

    if (input.preDischargeFindings.length > 0) {
      lines.push(
        `• Pre-Discharge Audit Alerts (${input.preDischargeFindings.length} stay(s)): ` +
          input.preDischargeFindings
            .map((f) => `${f.ipdNumber} (${f.patientName}): ${f.issuesCount} potential gap(s) [${f.details.join('; ')}]`)
            .join(' | ')
      );
      sourceLinks.push({
        label: `IPD Discharge Readiness`,
        recordType: 'admission',
        recordId: input.preDischargeFindings[0].admissionId,
        route: '/ipd',
      });
    } else {
      lines.push('• Pre-Discharge IPD stays: No missing bed/MAR/consumable/order leaks flagged.');
    }

    if (input.staleUnbilledCount > 0) {
      lines.push(
        `• Stale Unbilled Charges (>7 days): ${input.staleUnbilledCount} item(s) totalling ${formatINR(
          input.staleUnbilledPaise
        )} remain unattached to any final invoice.`
      );
    }
    if (input.cancelledOrderChargesCount > 0) {
      lines.push(
        `• Cancelled Order Orphan Charges: ${input.cancelledOrderChargesCount} unbilled charge(s) reference a cancelled clinical order.`
      );
    }
    if (input.highDiscountsCount > 0) {
      lines.push(`• Discount Governance Watch: ${input.highDiscountsCount} bill(s) carry discounts >= 15%.`);
    }
    if (
      input.preDischargeFindings.length === 0 &&
      input.staleUnbilledCount === 0 &&
      input.cancelledOrderChargesCount === 0
    ) {
      lines.push('• Ledger checks passed with no high-risk revenue leaks detected.');
    }

    return { outputText: lines.join('\n'), sourceLinks };
  },

  scoreNoShowRisk(input: NoShowRiskInput): {
    scorePercent: number;
    riskBand: 'low' | 'medium' | 'high';
    factors: string[];
    outputText: string;
  } {
    let score = 14;
    const factors: string[] = [];

    if (input.priorNoShows > 0) {
      const add = Math.min(45, input.priorNoShows * 25);
      score += add;
      factors.push(`${input.priorNoShows} prior no-show(s) (+${add} pts)`);
    }
    if (input.priorCompleted > 0) {
      const sub = Math.min(12, input.priorCompleted * 4);
      score -= sub;
      factors.push(`${input.priorCompleted} completed visit(s) (-${sub} pts)`);
    }
    if (input.leadDays > 7) {
      score += 14;
      factors.push(`Booked ${input.leadDays} days in advance (+14 pts)`);
    } else if (input.leadDays === 0) {
      score -= 6;
      factors.push('Same-day appointment (-6 pts)');
    }
    if (input.source === 'portal') {
      score += 6;
      factors.push('Self-service portal booking (+6 pts)');
    }
    if (input.visitType === 'new') {
      score += 8;
      factors.push('New patient first-visit uncertainty (+8 pts)');
    }

    const hour = Number(input.slotTime.split(':')[0] ?? 10);
    if (hour >= 17) {
      score += 7;
      factors.push('Evening slot >= 17:00 (+7 pts)');
    }

    const scorePercent = Math.max(5, Math.min(95, score));
    const riskBand: 'low' | 'medium' | 'high' =
      scorePercent >= 55 ? 'high' : scorePercent >= 30 ? 'medium' : 'low';

    const recommendation =
      riskBand === 'high'
        ? 'Send automated SMS/WhatsApp reminder 24h & 2h before slot; keep waitlist backup.'
        : riskBand === 'medium'
          ? 'Send standard SMS confirmation reminder 12h prior.'
          : 'Routine reminder sufficient.';

    const outputText = [
      `[AI DRAFT — NO-SHOW RISK ESTIMATE (ADVISORY ONLY)]`,
      `Appointment ${input.appointmentDate} ${input.slotTime} (${input.patientUhid}): ${scorePercent}% (${riskBand.toUpperCase()} risk)`,
      `Contributing factors: ${factors.length > 0 ? factors.join('; ') : 'Baseline OPD profile'}`,
      `Suggested front-desk action: ${recommendation}`,
    ].join('\n');

    return { scorePercent, riskBand, factors, outputText };
  },

  answerOwnerKpiQuestion(input: OwnerKpiQaInput): { outputText: string; sourceLinks: AiSourceLink[] } {
    const q = input.question.toLowerCase();
    const s = input.summaryTotals;
    const topDept = input.departmentRevenue[0];
    const topDoc = input.doctorProductivity[0];

    const bullets: string[] = [];

    if (/rev|collect|bill|cash|money|income|earn/.test(q) || !/(bed|occup|alos|claim|lab|tat|wait|expir|satis|staff|attend|opd|doc)/.test(q)) {
      bullets.push(
        `• Revenue & Collections (${input.periodDays}d): Billed ${formatINR(s.billedPaise)} | Net Collected ${formatINR(
          s.collectedPaise
        )} (collection ratio ${s.billedPaise > 0 ? Math.round((s.collectedPaise / s.billedPaise) * 100) : 0}%).`
      );
      if (topDept) {
        bullets.push(`• Highest Revenue Category: ${topDept.department} (${formatINR(topDept.amountPaise)}).`);
      }
    }
    if (/bed|occup|alos|stay|ipd|discharg/.test(q)) {
      bullets.push(
        `• IPD & Capacity: Bed Occupancy ${s.occupancyPercent}%, ALOS ${s.alosDays} days, Discharge Clearance Turnaround ${s.dischargeTurnaroundMins} min.`
      );
    }
    if (/opd|visit|wait|new|repeat|doc|product/.test(q)) {
      bullets.push(
        `• OPD & Clinicians: ${s.opdTotal} OPD visits (${s.newPatients} new / ${s.repeatPatients} repeat), Avg OPD Wait ${s.opdWaitMins} min.`
      );
      if (topDoc) {
        bullets.push(`• Top Consultant Activity: ${topDoc.doctorName} (${topDoc.encounters} encounters, ${formatINR(topDoc.billedPaise)}).`);
      }
    }
    if (/lab|tat|claim|reject|expir|pharm|satis|attend|staff|hr/.test(q)) {
      bullets.push(
        `• Diagnostics, Insurance & Ops: Lab TAT ${s.labTatMins} min | Claim Rejection ${s.claimRejectionPercent}% | Pharmacy 30d Expiry Risk ${formatINR(
          s.pharmacyExpiryValuePaise
        )} | Satisfaction ${s.satisfactionScore}/5 | Staff Attendance ${s.attendancePercent}%.`
      );
    }

    if (bullets.length === 0) {
      bullets.push(
        `• Summary (${input.periodDays}d): Revenue ${formatINR(s.billedPaise)}, Collections ${formatINR(
          s.collectedPaise
        )}, Occupancy ${s.occupancyPercent}%, OPD Visits ${s.opdTotal}, Lab TAT ${s.labTatMins} min.`
      );
    }

    const outputText = [
      `[AI DRAFT — OWNER KPI Q&A (AGGREGATED METRICS ONLY · ZERO PHI SENT)]`,
      `Query: "${input.question.trim()}"`,
      ...bullets,
    ].join('\n');

    return {
      outputText,
      sourceLinks: [
        { label: 'Owner Executive Dashboard (15 KPIs)', recordType: 'kpi', recordId: 'owner-kpis', route: '/analytics/owner' },
      ],
    };
  },
};
