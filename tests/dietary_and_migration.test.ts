import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CURRENT_DB_SCHEMA_VERSION,
  DB_STORAGE_KEY,
  clearDbCache,
  getDb,
  normalizeDbShape,
  persistDb,
  resetDbToSeed,
  type HmsDatabase,
} from '../src/api/store';
import { dietaryApi, bloodBankApi, cssdApi, housekeepingApi } from '../src/api/supportClinical';
import { authApi } from '../src/api/auth';
import { getStorageAdapter } from '../src/api/storage';

function loginOwnerArogya() {
  const session = authApi.login('owner@arogyacare.in', 'demo123');
  assert.ok(session, 'Owner login should succeed');
  return session;
}

function loginNurseArogya() {
  const session = authApi.login('nurse@arogyacare.in', 'demo123');
  assert.ok(session, 'Nurse login should succeed');
  return session;
}

function loginOwnerSurya() {
  const session = authApi.login('owner@suryahealth.in', 'demo123');
  assert.ok(session, 'Surya owner login should succeed');
  return session;
}

function loginPatient() {
  const session = authApi.login('patient@arogyacare.in', 'demo123');
  assert.ok(session, 'Patient login should succeed');
  return session;
}

test('Dietary & Migration: Fresh DB renders dietary and all support workspaces cleanly', () => {
  clearDbCache();
  resetDbToSeed();
  const session = loginOwnerArogya();

  const ws = dietaryApi.getWorkspace(session);
  assert.ok(Array.isArray(ws.orders));
  assert.ok(Array.isArray(ws.activeAdmissions));
  assert.ok(ws.orders.length >= 1, 'Seed diet orders should remain visible');

  // Other support departments also function cleanly
  assert.ok(Array.isArray(bloodBankApi.getWorkspace(session).units));
  assert.ok(Array.isArray(cssdApi.getWorkspace(session).sets));
  assert.ok(Array.isArray(housekeepingApi.getWorkspace(session).tasks));
});

test('Dietary & Migration: Legacy DB missing dietOrders, allergies, ipdAdmissions & patient.allergies migrates idempotently without deleting data', () => {
  clearDbCache();
  const fresh = resetDbToSeed();
  const originalPatientCount = fresh.patients.length;
  const firstPatientId = fresh.patients[0].id;

  // Simulate legacy v10/v11 stored JSON with missing collections & missing patient.allergies / alerts / mealItems
  const legacy = JSON.parse(JSON.stringify(fresh)) as Record<string, unknown>;
  legacy.schemaVersion = 9;
  delete legacy.dietOrders;
  delete legacy.allergies;
  delete legacy.ipdAdmissions;
  delete legacy.bloodDonors;
  delete legacy.cssdSets;
  delete legacy.hkTasks;

  const legacyPatients = legacy.patients as Record<string, unknown>[];
  const target = legacyPatients.find((p) => p.id === firstPatientId)!;
  delete target.allergies;
  delete target.alerts;
  delete target.allergyStatus;

  getStorageAdapter().setItem(DB_STORAGE_KEY, JSON.stringify(legacy));
  clearDbCache();

  // First load migrates safely
  const migrated = getDb();
  assert.equal(migrated.schemaVersion, CURRENT_DB_SCHEMA_VERSION);
  assert.equal(migrated.patients.length, originalPatientCount, 'Must preserve every existing patient');
  assert.ok(Array.isArray(migrated.dietOrders));
  assert.ok(Array.isArray(migrated.allergies));
  assert.ok(Array.isArray(migrated.ipdAdmissions));
  assert.ok(Array.isArray(migrated.bloodDonors));
  assert.ok(Array.isArray(migrated.cssdSets));
  assert.ok(Array.isArray(migrated.hkTasks));

  const migratedTarget = migrated.patients.find((p) => p.id === firstPatientId)!;
  assert.deepEqual(migratedTarget.allergies, []);
  assert.equal(migratedTarget.allergyStatus, 'unverified', 'Missing allergies must be marked unverified, not confirmed none');
  assert.deepEqual(migratedTarget.alerts, []);

  // Idempotency check
  const snapshot1 = JSON.stringify(migrated);
  const migratedAgain = normalizeDbShape(migrated);
  assert.equal(JSON.stringify(migratedAgain), snapshot1, 'Migration must be strictly idempotent');

  // Empty dietary workspace renders cleanly
  const session = loginOwnerArogya();
  const ws = dietaryApi.getWorkspace(session);
  assert.deepEqual(ws.orders, []);
  assert.deepEqual(ws.activeAdmissions, []);
});

test('Dietary & Migration: Legacy diet order missing mealItems & createdAt is normalized safely', () => {
  clearDbCache();
  const db = resetDbToSeed();
  const session = loginNurseArogya();

  const order = dietaryApi.createDietOrder(session, {
    patientId: db.patients.find((p) => p.tenantId === session.tenantId)!.id,
    wardBed: 'AHM-GW-05',
    dietType: 'Soft',
    mealSlot: 'Lunch',
    mealItems: ['Khichdi', 'Curd'],
  });

  // Corrupt stored copy to mimic legacy missing mealItems and createdAt
  const storedDb = getDb();
  const rawOrder = storedDb.dietOrders.find((o) => o.id === order.id) as unknown as Record<string, unknown>;
  delete rawOrder.mealItems;
  delete rawOrder.createdAt;
  getStorageAdapter().setItem(DB_STORAGE_KEY, JSON.stringify(storedDb));
  clearDbCache();

  const ws = dietaryApi.getWorkspace(session);
  const found = ws.orders.find((o) => o.id === order.id)!;
  assert.ok(found);
  assert.deepEqual(found.mealItems, []);
  assert.equal(typeof found.createdAt, 'string');
});

test('Dietary Workflow: Create order, KOT, prepare, dispatch, deliver, transition guard, audit & idempotent ₹250 billing', () => {
  clearDbCache();
  const db = resetDbToSeed();
  const session = loginNurseArogya();
  const pat = db.patients.find((p) => p.tenantId === session.tenantId && p.allergies.length === 0)!;
  assert.ok(pat, 'Need a patient without recorded allergies');

  // Non-NPO with empty mealItems must be rejected
  assert.throws(
    () =>
      dietaryApi.createDietOrder(session, {
        patientId: pat.id,
        wardBed: 'AHM-GW-02',
        dietType: 'Diabetic',
        mealSlot: 'Breakfast',
        mealItems: [],
      }),
    /at least one meal item/i
  );

  const created = dietaryApi.createDietOrder(session, {
    patientId: pat.id,
    wardBed: 'AHM-GW-02',
    dietType: 'Diabetic',
    mealSlot: 'Breakfast',
    mealItems: ['Oats Porridge', 'Boiled Egg'],
    specialInstructions: 'No added sugar',
    billableMeal: true,
    mealChargePaise: 25000,
  });
  assert.equal(created.status, 'ordered');
  assert.equal(created.billableMeal, true);
  assert.equal(created.mealChargePaise, 25000);

  const ticketed = dietaryApi.generateKitchenTicket(session, created.id);
  assert.equal(ticketed.status, 'ticket_generated');
  assert.ok(ticketed.kitchenTicketNumber?.startsWith('KOT-'));
  assert.ok(ticketed.chargeId, 'Billable meal KOT should create a charge');

  // Duplicate KOT prevented (no double billing)
  assert.throws(
    () => dietaryApi.generateKitchenTicket(session, created.id),
    /already generated/i
  );
  const chargesAfter = getDb().charges.filter(
    (c) => c.sourceRef === `diet_order:${created.id}` && c.deletedAt === null
  );
  assert.equal(chargesAfter.length, 1, 'Exactly one ₹250 charge should exist for the diet order');
  assert.equal(chargesAfter[0].totalPaise, 25000);

  const preparing = dietaryApi.advanceStatus(session, created.id, 'preparing');
  assert.equal(preparing.status, 'preparing');

  const dispatched = dietaryApi.advanceStatus(session, created.id, 'dispatched');
  assert.equal(dispatched.status, 'dispatched');

  const delivered = dietaryApi.advanceStatus(session, created.id, 'delivered');
  assert.equal(delivered.status, 'delivered');
  assert.ok(delivered.deliveredAt);

  // Delivered order cannot jump backward to cancelled
  assert.throws(
    () => dietaryApi.advanceStatus(session, created.id, 'cancelled'),
    /transition/i
  );
});

test('Dietary Safety: NPO blocking, recorded allergy blocking, RBAC, tenant & branch isolation', () => {
  clearDbCache();
  const db = resetDbToSeed();
  const ownerA = loginOwnerArogya();
  const nurseA = loginNurseArogya();
  const ownerB = loginOwnerSurya();
  const patientUser = loginPatient();

  // Unauthorized patient account blocked
  assert.throws(() => dietaryApi.getWorkspace(patientUser), /permission/i);
  // Owner is read-only for dietary creation in RBAC
  assert.throws(
    () =>
      dietaryApi.createDietOrder(ownerA, {
        patientId: db.patients.find((p) => p.tenantId === ownerA.tenantId)!.id,
        wardBed: 'AHM-GW-03',
        dietType: 'Soft',
        mealSlot: 'Lunch',
        mealItems: ['Khichdi'],
      }),
    /permission/i
  );

  // Pick a non-NPO patient in tenant A and record a Peanut allergy directly
  const pat = db.patients.find(
    (p) =>
      p.tenantId === ownerA.tenantId &&
      !db.dietOrders.some((o) => o.tenantId === ownerA.tenantId && o.patientId === p.id && o.isNpo && o.status !== 'cancelled')
  )!;
  assert.ok(pat, 'Need a non-NPO patient for allergy block test');
  pat.allergies = ['Peanut'];
  pat.allergyStatus = 'recorded';
  persistDb(db);

  // 1. Food allergy block
  const allergyOrder = dietaryApi.createDietOrder(nurseA, {
    patientId: pat.id,
    wardBed: 'AHM-GW-03',
    dietType: 'High-Protein',
    mealSlot: 'Evening Snack',
    mealItems: ['Peanut Chikki', 'Warm Soup'],
  });
  assert.throws(
    () => dietaryApi.generateKitchenTicket(nurseA, allergyOrder.id),
    /allergy block/i
  );

  // 2. NPO block (direct NPO order + conflicting soft meal order)
  const npoOrder = dietaryApi.createDietOrder(nurseA, {
    patientId: pat.id,
    wardBed: 'AHM-GW-03',
    dietType: 'NPO',
    mealSlot: 'Dinner',
    mealItems: [],
  });
  assert.equal(npoOrder.isNpo, true);
  assert.throws(
    () => dietaryApi.generateKitchenTicket(nurseA, npoOrder.id),
    /NPO/i
  );

  const safeOrderWhileNpo = dietaryApi.createDietOrder(nurseA, {
    patientId: pat.id,
    wardBed: 'AHM-GW-03',
    dietType: 'Liquid',
    mealSlot: 'Breakfast',
    mealItems: ['Clear Vegetable Broth'],
  });
  assert.throws(
    () => dietaryApi.generateKitchenTicket(nurseA, safeOrderWhileNpo.id),
    /NPO/i
  );

  // 3. Cross-tenant isolation
  const suryaWs = dietaryApi.getWorkspace(ownerB);
  assert.ok(suryaWs.orders.every((o) => o.tenantId === ownerB.tenantId));
  const suryaNurse = authApi.login('sameer.joshi@suryahealth.in', 'demo123');
  assert.ok(suryaNurse);
  assert.throws(
    () => dietaryApi.advanceStatus(suryaNurse, allergyOrder.id, 'cancelled'),
    /cannot access records/i
  );

  // 4. Cross-branch isolation
  const otherBranchSession = { ...ownerA, branchId: 'br-srt' };
  const suratWs = dietaryApi.getWorkspace(otherBranchSession);
  assert.ok(suratWs.orders.every((o) => o.branchId === 'br-srt'));
  assert.ok(!suratWs.orders.some((o) => o.id === allergyOrder.id));

  // Verify existing patient is still intact in DB
  assert.ok(getDb().patients.some((p) => p.id === pat.id));
  const _checkType: HmsDatabase = getDb();
  assert.ok(_checkType.dietOrders.length >= 3);
});
