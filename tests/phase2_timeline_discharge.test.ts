import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterTimelineEvents,
  patientsApi,
  type TimelineEvent,
} from '../src/api/patients';
import { authApi } from '../src/api/auth';
import { clearDbCache, resetDbToSeed } from '../src/api/store';
import { computeSmartDischargeReadiness } from '../src/utils/dischargeReadiness';
import type { DischargeClearanceItem, DischargeSummaryDoc } from '../src/types/ipd';

const SAMPLE_EVENTS: TimelineEvent[] = [
  {
    id: '1',
    timestamp: '2026-12-01T10:00:00.000Z',
    kind: 'registration',
    category: 'admin',
    title: 'Patient Registered',
    detail: 'UHID created',
  },
  {
    id: '2',
    timestamp: '2026-12-05T09:00:00.000Z',
    kind: 'appointment',
    category: 'visits',
    title: 'OPD Visit — Dr. Kavita',
    detail: 'Fever review',
  },
  {
    id: '3',
    timestamp: '2026-12-06T11:30:00.000Z',
    kind: 'lab',
    category: 'diagnostics',
    isInternal: true,
    title: 'Lab Report: CBC (preliminary)',
    detail: 'Awaiting pathologist sign-off',
  },
  {
    id: '4',
    timestamp: '2026-12-07T14:00:00.000Z',
    kind: 'lab',
    category: 'diagnostics',
    isInternal: false,
    title: 'Lab Report: CBC (final)',
    detail: 'Hb 13.4 g/dL',
  },
  {
    id: '5',
    timestamp: '2026-12-10T16:00:00.000Z',
    kind: 'discharge',
    category: 'ipd',
    isInternal: true,
    title: 'Discharge Summary (draft)',
    detail: 'Draft pending consultant signature',
  },
  {
    id: '6',
    timestamp: '2026-12-12T10:00:00.000Z',
    kind: 'payment',
    category: 'billing',
    title: 'Payment Receipt RCP-101',
    detail: '₹1500.00',
  },
];

test('Timeline 360: filters by category, date range, and keyword search', () => {
  const diag = filterTimelineEvents(SAMPLE_EVENTS, { category: 'diagnostics' });
  assert.equal(diag.length, 2);

  const range = filterTimelineEvents(SAMPLE_EVENTS, {
    fromDate: '2026-12-05',
    toDate: '2026-12-07',
  });
  assert.deepEqual(
    range.map((e) => e.id),
    ['2', '3', '4']
  );

  const search = filterTimelineEvents(SAMPLE_EVENTS, { search: 'kavita' });
  assert.equal(search.length, 1);
  assert.equal(search[0].id, '2');
});

test('Timeline 360: hides internal/draft/preliminary events from patient_portal viewer', () => {
  const patientView = filterTimelineEvents(SAMPLE_EVENTS, {
    viewerRole: 'patient_portal',
  });
  assert.ok(!patientView.some((e) => e.isInternal));
  assert.deepEqual(
    patientView.map((e) => e.id),
    ['1', '2', '4', '6']
  );

  const staffView = filterTimelineEvents(SAMPLE_EVENTS, {
    viewerRole: 'doctor',
  });
  assert.equal(staffView.length, SAMPLE_EVENTS.length);
});

test('Timeline 360: get360Data returns chronological events with categories', () => {
  clearDbCache();
  resetDbToSeed();
  const owner = authApi.login('owner@arogyacare.in', 'demo123');
  const patient = patientsApi.search(owner, '')[0];
  assert.ok(patient);

  const data = patientsApi.get360Data(owner, patient.id);
  assert.ok(data.timeline.length >= 1);
  for (const item of data.timeline) {
    assert.ok(item.category, `Timeline item ${item.id} should include category`);
  }
  for (let i = 1; i < data.timeline.length; i += 1) {
    assert.ok(data.timeline[i - 1].timestamp >= data.timeline[i].timestamp);
  }
});

test('Smart Discharge Readiness: flags blockers when clearances or summary are pending', () => {
  const baseClr = (
    id: string,
    label: string,
    status: DischargeClearanceItem['status'],
    mandatory = true
  ): DischargeClearanceItem => ({
    id,
    tenantId: 'ten-arogya',
    admissionId: 'adm-1',
    department: 'pharmacy_returns',
    departmentLabel: label,
    ownerRoleCode: 'pharmacist',
    mandatory,
    status,
    startedAt: '2026-12-01T10:00:00.000Z',
    createdAt: '2026-12-01T10:00:00.000Z',
    createdBy: 'usr-1',
    updatedAt: '2026-12-01T10:00:00.000Z',
    updatedBy: 'usr-1',
    version: 1,
    deletedAt: null,
  });

  const pendingState = computeSmartDischargeReadiness(
    { status: 'clearances_pending' },
    [
      baseClr('1', 'Pharmacy', 'cleared', true),
      baseClr('2', 'Billing', 'pending', true),
    ],
    null
  );
  assert.equal(pendingState.readyForDischarge, false);
  assert.equal(pendingState.stageLabel, 'Clearances Pending');
  assert.equal(pendingState.percentComplete, 35);
  assert.equal(pendingState.blockers.length, 3);

  const signedSummary = {
    id: 'ds-1',
    tenantId: 'ten-arogya',
    admissionId: 'adm-1',
    patientId: 'pat-1',
    dischargeType: 'routine',
    diagnosisSummary: 'Recovered',
    hospitalCourse: 'Stable',
    proceduresDone: 'None',
    conditionAtDischarge: 'Stable',
    takeHomeRx: [
      { drugName: 'Tab Paracetamol', dose: '500mg', frequency: '1-0-1', durationDays: 3, instructions: 'After food' },
    ],
    advice: 'Rest',
    followUpDate: '2026-12-20',
    status: 'signed',
    createdAt: '2026-12-01T10:00:00.000Z',
    createdBy: 'usr-1',
    updatedAt: '2026-12-01T10:00:00.000Z',
    updatedBy: 'usr-1',
    version: 1,
    deletedAt: null,
  } as DischargeSummaryDoc;

  const readyState = computeSmartDischargeReadiness(
    { status: 'clearances_pending' },
    [
      baseClr('1', 'Pharmacy', 'cleared', true),
      baseClr('2', 'Billing', 'cleared', true),
    ],
    signedSummary
  );
  assert.equal(readyState.readyForDischarge, true);
  assert.equal(readyState.stageLabel, 'Ready to Discharge');
  assert.equal(readyState.percentComplete, 100);
  assert.equal(readyState.takeHomeRxCount, 1);
  assert.equal(readyState.blockers.length, 0);
});
