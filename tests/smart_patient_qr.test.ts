import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearDbCache,
  getDb,
  normalizeDbShape,
  resetDbToSeed,
} from '../src/api/store';
import { authApi } from '../src/api/auth';
import { patientsApi } from '../src/api/patients';
import {
  buildPatientQrPayload,
  extractPatientQrToken,
  patientQrApi,
} from '../src/api/patientQr';
import { maskQueueDisplayName } from '../src/modules/opd/WaitingRoomBoardPage';

function loginOwnerArogya() {
  return authApi.login('owner@arogyacare.in', 'demo123');
}

function loginReceptionArogya() {
  return authApi.login('reception@arogyacare.in', 'demo123');
}

function loginOwnerSurya() {
  return authApi.login('owner@suryahealth.in', 'demo123');
}

function loginPatient() {
  return authApi.login('patient@arogyacare.in', 'demo123');
}

test('Smart Patient ID: auto-generated on registration with zero PHI in QR payload', () => {
  clearDbCache();
  resetDbToSeed();
  const reception = loginReceptionArogya();

  const patient = patientsApi.create(reception, {
    fullName: 'Vikramaditya Joshi',
    sex: 'M',
    estimatedAge: 34,
    mobile: '9876543210',
    city: 'Ahmedabad',
    pinCode: '380009',
    idProofType: 'aadhaar',
    idProofNumber: '999988887777',
    payerClass: 'cash',
    allergies: ['Penicillin'],
    consents: {
      treatment: true,
      data_sharing: true,
      communication: true,
      language: 'en',
    },
  });

  const card = patientQrApi.getOrCreateActiveCard(reception, patient.id);
  assert.ok(card.token.startsWith('TQID-'), 'Token must use opaque TQID- prefix');
  assert.equal(card.status, 'active');
  assert.equal(card.cardVersion, 1);

  const payload = buildPatientQrPayload(card.token);
  assert.equal(payload, `taqvion-id:${card.token}`);
  assert.equal(extractPatientQrToken(payload), card.token);
  assert.equal(
    extractPatientQrToken(`https://taqvionhms.site/qr/${card.token}`),
    card.token
  );

  // Zero PHI leak checks
  const lower = payload.toLowerCase();
  assert.ok(!lower.includes('vikramaditya'));
  assert.ok(!lower.includes('joshi'));
  assert.ok(!lower.includes('9876543210'));
  assert.ok(!lower.includes('999988887777'));
  assert.ok(!lower.includes('7777'));
  assert.ok(!lower.includes('penicillin'));
  assert.ok(!lower.includes(patient.uhid.toLowerCase()));
});

test('Smart Patient ID: authorized lookup succeeds and writes scan audit log', () => {
  clearDbCache();
  resetDbToSeed();
  const reception = loginReceptionArogya();
  const existing = patientsApi.search(reception, '')[0];
  assert.ok(existing, 'Seed should contain at least one patient');

  const card = patientQrApi.getOrCreateActiveCard(reception, existing.id);
  const res = patientQrApi.lookupByQrToken(reception, buildPatientQrPayload(card.token));
  assert.equal(res.patient.id, existing.id);
  assert.equal(res.card.id, card.id);

  const logs = patientQrApi.listScanLogs(reception, existing.id);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].outcome, 'authorized');
  assert.equal(logs[0].actorId, reception.userId);
});

test('Smart Patient ID: regenerate revokes old token and blocks scanning old QR', () => {
  clearDbCache();
  resetDbToSeed();
  const reception = loginReceptionArogya();
  const existing = patientsApi.search(reception, '')[0];

  const v1 = patientQrApi.getOrCreateActiveCard(reception, existing.id);
  const v2 = patientQrApi.regenerateCard(reception, existing.id, 'Card misplaced');
  assert.notEqual(v1.token, v2.token);
  assert.equal(v2.cardVersion, v1.cardVersion + 1);

  assert.throws(
    () => patientQrApi.lookupByQrToken(reception, v1.token),
    /revoked/i
  );

  const ok = patientQrApi.lookupByQrToken(reception, v2.token);
  assert.equal(ok.card.id, v2.id);

  const logs = patientQrApi.listScanLogs(reception, existing.id);
  assert.ok(logs.some((l) => l.outcome === 'revoked'));
  assert.ok(logs.some((l) => l.outcome === 'authorized'));
});

test('Smart Patient ID: revoke blocks lookup and patient portal cannot auto-reissue or scan', () => {
  clearDbCache();
  resetDbToSeed();
  const reception = loginReceptionArogya();
  const owner = loginOwnerArogya();
  const patientUser = loginPatient();
  const existing = patientsApi.search(reception, '')[0];

  const card = patientQrApi.getOrCreateActiveCard(reception, existing.id);

  // Patient portal cannot scan other patients, regenerate, revoke, or view audit logs
  assert.throws(
    () => patientQrApi.lookupByQrToken(patientUser, card.token),
    /authorized hospital staff/i
  );
  assert.throws(
    () => patientQrApi.regenerateCard(patientUser, existing.id, 'try'),
    /authorized hospital staff/i
  );
  assert.throws(
    () => patientQrApi.revokeCard(patientUser, existing.id, 'trying revoke'),
    /authorized hospital staff/i
  );
  assert.throws(
    () => patientQrApi.listScanLogs(patientUser, existing.id),
    /cannot view internal scan audit/i
  );

  // Read-only owner cannot revoke card either
  assert.throws(
    () => patientQrApi.revokeCard(owner, existing.id, 'trying revoke'),
    /authorized hospital staff/i
  );

  // Receptionist revokes card
  const revoked = patientQrApi.revokeCard(reception, existing.id, 'Reported lost at desk');
  assert.equal(revoked.status, 'revoked');

  // Auto-create MUST NOT bypass revocation
  assert.throws(
    () => patientQrApi.getOrCreateActiveCard(patientUser, existing.id),
    /revoked/i
  );
  assert.throws(
    () => patientQrApi.lookupByQrToken(reception, card.token),
    /revoked/i
  );
});

test('Smart Patient ID: cross-tenant QR scan is blocked and audited', () => {
  clearDbCache();
  resetDbToSeed();
  const arogya = loginOwnerArogya();
  const surya = loginOwnerSurya();
  const arogyaPatient = patientsApi.search(arogya, '')[0];
  const card = patientQrApi.getOrCreateActiveCard(arogya, arogyaPatient.id);

  assert.throws(
    () => patientQrApi.lookupByQrToken(surya, card.token),
    /Cross-tenant access denied/i
  );

  const suryaLogs = patientQrApi.listScanLogs(surya);
  assert.ok(suryaLogs.some((l) => l.outcome === 'cross_tenant_blocked'));
});

test('Smart Patient ID: legacy DB missing QR collections migrates safely without losing patients', () => {
  clearDbCache();
  resetDbToSeed();
  const db = getDb();
  const countBefore = db.patients.length;
  delete (db as unknown as Record<string, unknown>).patientQrCards;
  delete (db as unknown as Record<string, unknown>).patientQrScanLogs;

  const normalized = normalizeDbShape(db);
  assert.ok(Array.isArray(normalized.patientQrCards));
  assert.ok(Array.isArray(normalized.patientQrScanLogs));
  assert.equal(normalized.patients.length, countBefore);
});

test('Live Queue TV Privacy Mode: masks patient names cleanly without leaking full PII', () => {
  assert.equal(maskQueueDisplayName('Aarav Sharma'), 'A*** S***');
  assert.equal(maskQueueDisplayName('Meera'), 'M***');
  assert.equal(maskQueueDisplayName('   '), 'Patient');
  assert.equal(maskQueueDisplayName('Rohan Kumar Patel'), 'R*** K***');
});
