import type {
  AiInteractionLog,
  OtpChallenge,
  PatientPortalPreferences,
  ScheduledReportConfig,
  TenantAiConfig,
} from '../types/step9';
import type { Consent, Patient } from '../types/patient';
import type { Charge } from '../types/opd';

const SEED_TS = '2026-04-03T08:00:00.000Z';

function base(id: string, tenantId = 'ten-arogya', actor = 'usr-arogya-admin') {
  return {
    id,
    tenantId,
    createdAt: SEED_TS,
    createdBy: actor,
    updatedAt: SEED_TS,
    updatedBy: actor,
    version: 1,
    deletedAt: null,
  };
}

export function buildStep9SeedData() {
  const aiFeatureConfigs: TenantAiConfig[] = [
    {
      ...base('aiconf-arogya', 'ten-arogya'),
      features: {
        visit_note_draft: true,
        chart_summary: true,
        billing_anomaly: true,
        no_show_risk: true,
        owner_kpi_qa: true,
      },
      providerName: 'MockAssistiveAiProvider (Offline Deterministic Mode — No Browser Key)',
      modelId: 'taqvion-mock-assist-v1',
      isMockProvider: true,
    },
    {
      ...base('aiconf-surya', 'ten-surya', 'usr-surya-owner'),
      features: {
        visit_note_draft: true,
        chart_summary: true,
        billing_anomaly: true,
        no_show_risk: true,
        owner_kpi_qa: true,
      },
      providerName: 'MockAssistiveAiProvider (Offline Deterministic Mode — No Browser Key)',
      modelId: 'taqvion-mock-assist-v1',
      isMockProvider: true,
    },
  ];

  const aiInteractionLogs: AiInteractionLog[] = [
    {
      ...base('ailog-seed-1', 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      feature: 'chart_summary',
      providerLabel: 'MockAssistiveAiProvider (Client-Safe Deterministic)',
      model: 'taqvion-mock-assist-v1',
      promptVersion: 'chart-sum-v1.0',
      patientId: 'pat-arogya-1',
      inputSummary: 'Chart summary requested for UHID AHM/2026-27/00001 (Aarav Vyas)',
      outputText:
        'AI DRAFT — Longitudinal Summary: 42M with essential hypertension and Type 2 DM; severe Penicillin allergy flagged. Recent OPD follow-up notes BP stable; CBC & HbA1c released.',
      sourceLinks: [
        { label: 'Patient 360', recordType: 'patient', recordId: 'pat-arogya-1', route: '/patients/pat-arogya-1' },
      ],
      isAiDraft: true,
      requiresClinicianSignoff: true,
      reviewerAction: 'reviewed_noted',
      reviewerId: 'usr-arogya-doc1',
      reviewerName: 'Dr. Kavita Deshmukh',
      reviewedAt: SEED_TS,
      reviewNote: 'Verified against patient chart during OPD consult.',
      phiExcluded: false,
    },
  ];

  const scheduledReports: ScheduledReportConfig[] = [
    {
      ...base('schrep-1', 'ten-arogya', 'usr-arogya-owner'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      name: 'Daily Executive Revenue & Occupancy Digest',
      reportType: 'owner_kpi_summary',
      cadence: 'daily',
      format: 'csv',
      recipients: 'owner@arogyacare.in, admin@arogyacare.in',
      lastRunAt: SEED_TS,
      isActive: true,
    },
    {
      ...base('schrep-2', 'ten-arogya', 'usr-arogya-owner'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      name: 'Weekly Claim Rejections & Data Quality Audit',
      reportType: 'data_quality_audit',
      cadence: 'weekly',
      format: 'pdf',
      recipients: 'owner@arogyacare.in, billing@arogyacare.in',
      isActive: true,
    },
  ];

  const patientPortalPrefs: PatientPortalPreferences[] = [
    {
      patientId: 'pat-arogya-1',
      language: 'en',
      largeText: false,
      lowBandwidth: false,
      updatedAt: SEED_TS,
    },
  ];

  const otpChallenges: OtpChallenge[] = [];

  // Family dependent minor linked to Aarav Vyas (mobile 9825099001) + active guardian consent
  const familyMinorPatient: Patient = {
    ...base('pat-arogya-minor-1', 'ten-arogya', 'usr-arogya-rec'),
    hospitalId: 'hosp-arogya-1',
    branchId: 'br-ahm',
    uhid: 'AHM/2026-27/00091',
    fullName: 'Reyansh Vyas',
    sex: 'M',
    dob: '2017-08-14',
    ageYears: 8,
    mobile: '9825099001',
    city: 'Ahmedabad',
    pinCode: '380009',
    bloodGroup: 'O+',
    guardianName: 'Aarav Vyas',
    guardianRelation: 'Father',
    allergies: [],
    alerts: ['Paediatric growth follow-up'],
    payerClass: 'cash',
  };

  // Deliberate Data-Quality Seed 1: Missing required fields (minor without guardian & missing PIN code)
  const dqIncompletePatient: Patient = {
    ...base('pat-arogya-dq-1', 'ten-arogya', 'usr-arogya-rec'),
    hospitalId: 'hosp-arogya-1',
    branchId: 'br-ahm',
    uhid: 'AHM/2026-27/00092',
    fullName: 'Kavya Pandya (DQ Sample)',
    sex: 'F',
    dob: '2019-03-10',
    ageYears: 7,
    mobile: '9825099092',
    city: 'Ahmedabad',
    pinCode: '', // deliberate missing PIN + missing guardian on minor
    bloodGroup: 'A+',
    allergies: [],
    alerts: [],
    payerClass: 'cash',
  };

  const extraConsents: Consent[] = [
    {
      ...base('con-minor-1', 'ten-arogya', 'usr-arogya-rec'),
      patientId: familyMinorPatient.id,
      consentType: 'treatment',
      consentVersion: 'v2.1-GUJ',
      language: 'en',
      status: 'active',
      grantedAt: SEED_TS,
      revokedAt: null,
      capturedBy: 'Priya Solanki (Guardian Consent)',
    },
    {
      ...base('con-minor-2', 'ten-arogya', 'usr-arogya-rec'),
      patientId: familyMinorPatient.id,
      consentType: 'data_sharing',
      consentVersion: 'v2.1-GUJ',
      language: 'en',
      status: 'active',
      grantedAt: SEED_TS,
      revokedAt: null,
      capturedBy: 'Priya Solanki (Guardian Consent)',
    },
  ];

  // Deliberate Data-Quality Seed 2: Orphan unbilled charge (> 10 days old without bill link)
  const staleDate = new Date(Date.now() - 12 * 86400000).toISOString();
  const extraCharges: Charge[] = [
    {
      id: 'chg-dq-orphan-1',
      tenantId: 'ten-arogya',
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      patientId: 'pat-arogya-2',
      sourceRef: 'orphan_sample:missing_bill_ref',
      serviceId: 'srv-ten-arogya-5',
      serviceName: 'Dressing & Minor Wound Care (Stale Unbilled)',
      category: 'procedure',
      priceList: 'cash',
      quantity: 1,
      unitPricePaise: 45000,
      gstPercent: 0,
      totalPaise: 45000,
      description: 'Seeded stale unbilled orphan charge for Data Quality detection',
      status: 'unbilled',
      createdAt: staleDate,
      createdBy: 'usr-arogya-nurse',
      updatedAt: staleDate,
      updatedBy: 'usr-arogya-nurse',
      version: 1,
      deletedAt: null,
    },
  ];

  return {
    aiFeatureConfigs,
    aiInteractionLogs,
    scheduledReports,
    patientPortalPrefs,
    otpChallenges,
    extraPatients: [familyMinorPatient, dqIncompletePatient],
    extraConsents,
    extraCharges,
  };
}
