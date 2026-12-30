import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { grievanceApi } from '../src/api/supportOps';
import { clearDbCache, getDb, replaceDbFromServer, type HmsDatabase } from '../src/api/store';
import { ROLE_TEMPLATES } from '../src/api/permissions';
import { useAuthStore } from '../src/store/useAuthStore';
import { GrievancePage } from '../src/modules/support/GrievancePage';
import type { SessionContext } from '../src/types/auth';
import type { GrievanceTicket } from '../src/types/support';

const TEST_JWT_SECRET = 'test-secret-key-for-feedback-grievance-suite-987654';

function signTestPatientToken(payload: { sub: string; patientId: string; tenantId: string; hospitalId: string; email?: string }) {
  const jti = crypto.randomUUID();
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const full = Buffer.from(
    JSON.stringify({ kind: 'patient_portal', ...payload, jti, exp })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', TEST_JWT_SECRET).update(full).digest('base64url');
  return `${full}.${sig}`;
}

async function startIsolatedServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-feedback-test-'));
  const prevCwd = process.cwd();
  const prevFounderEmail = process.env.FOUNDER_EMAIL;
  const prevFounderPw = process.env.FOUNDER_INITIAL_PASSWORD;
  const prevJwt = process.env.JWT_SECRET;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevPgUrl = process.env.POSTGRES_URL;
  const prevNeon = process.env.NEON_DATABASE_URL;
  const prevPrisma = process.env.POSTGRES_PRISMA_URL;

  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.NEON_DATABASE_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  process.env.FOUNDER_EMAIL = 'taqvion91@gmail.com';
  process.env.FOUNDER_INITIAL_PASSWORD = 'FounderTestPassword@2026';
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.chdir(tmpDir);

  const mod = await import(`../server-api.ts?t=${Date.now()}-${Math.random()}`);
  const app = await mod.createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const cleanup = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.chdir(prevCwd);
    if (prevFounderEmail === undefined) delete process.env.FOUNDER_EMAIL;
    else process.env.FOUNDER_EMAIL = prevFounderEmail;
    if (prevFounderPw === undefined) delete process.env.FOUNDER_INITIAL_PASSWORD;
    else process.env.FOUNDER_INITIAL_PASSWORD = prevFounderPw;
    if (prevJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwt;
    if (prevDbUrl !== undefined) process.env.DATABASE_URL = prevDbUrl;
    if (prevPgUrl !== undefined) process.env.POSTGRES_URL = prevPgUrl;
    if (prevNeon !== undefined) process.env.NEON_DATABASE_URL = prevNeon;
    if (prevPrisma !== undefined) process.env.POSTGRES_PRISMA_URL = prevPrisma;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    clearDbCache();
  };

  return { baseUrl, tmpDir, cleanup };
}

async function reqJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  opts?: { token?: string; body?: unknown }
) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts?.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, data };
}

function makeAdminSession(db: HmsDatabase, tenantId: string, hospitalId: string, branchId: string, userId: string, userName: string): SessionContext {
  const adminRole = db.roles.find((r) => r.tenantId === tenantId && r.code === 'hospital_admin') ?? db.roles.find((r) => r.tenantId === tenantId && r.code === 'hospital_owner');
  return {
    userId,
    userName,
    userEmail: `${userId}@example.com`,
    tenantId,
    hospitalId,
    branchId,
    allowedBranchIds: [branchId],
    activeRoleId: adminRole?.id ?? 'role-hospital-admin',
    activeRoleCode: adminRole?.code ?? 'hospital_admin',
    activeRoleName: adminRole?.name ?? 'Hospital Admin',
    availableRoleIds: adminRole ? [adminRole.id] : [],
    permissions: [...ROLE_TEMPLATES.hospital_admin.permissions],
    isSuperAdmin: false,
    loginAt: new Date().toISOString(),
  };
}

test('Patient feedback E2E: submit, reconcile GRV-VDR/2026-27/00001, hospital isolation, admin resolve, patient ack & SSR', async () => {
  const env = await startIsolatedServer();
  try {
    // 1. Founder login & provision VDR (Vadodara) + SUR (Surat) hospitals
    const founderLogin = await reqJson(env.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'taqvion91@gmail.com', password: 'FounderTestPassword@2026' },
    });
    assert.equal(founderLogin.status, 200);
    const founderToken = String(founderLogin.data?.accessToken || '');
    assert.ok(founderToken.length > 20);

    const MODULES_ON = {
      opd: true,
      emr: true,
      lab: true,
      pharmacy: true,
      store: false,
      billing: true,
      insurance: true,
      ipd: true,
      er_icu_ot: false,
      support: true,
      portal: true,
      ai_assistant: false,
    };

    const vdrProv = await reqJson(env.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token: founderToken,
      body: {
        idempotencyKey: 'fb-vdr-tenant-001',
        organizationName: 'Vadodara Care Hospital Trust',
        legalName: 'Vadodara Care Hospital Trust',
        edition: 'growth',
        subscriptionStatus: 'active',
        hospitalName: 'Vadodara Care Hospital',
        hospitalCode: 'VDR',
        registrationNumber: 'GJ/VAD/HOSP/2026/0111',
        gstin: '24AABCV1111D1Z5',
        branchName: 'Vadodara Main',
        branchCode: 'VDR',
        city: 'Vadodara',
        state: 'Gujarat',
        pinCode: '390007',
        hospitalPhone: '02652341111',
        hospitalEmail: 'info@vadodaracare.in',
        ownerName: 'Dr. Meera Desai',
        ownerEmail: 'owner.vdr@vadodaracare.in',
        ownerUsername: 'vdr.owner',
        ownerMobile: '9825011122',
        ownerPassword: 'OwnerVdrPassword@123',
        modules: MODULES_ON,
      },
    });
    assert.equal(vdrProv.status, 201, JSON.stringify(vdrProv.data));
    const vdr = vdrProv.data as {
      tenant: { id: string };
      hospital: { id: string };
      branch: { id: string };
      owner: { id: string; fullName: string };
    };

    const surProv = await reqJson(env.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token: founderToken,
      body: {
        idempotencyKey: 'fb-sur-tenant-001',
        organizationName: 'Surat Heart Trust',
        legalName: 'Surat Heart Trust',
        edition: 'growth',
        subscriptionStatus: 'active',
        hospitalName: 'Surat Heart Hospital',
        hospitalCode: 'SUR',
        registrationNumber: 'GJ/SUR/HOSP/2026/0222',
        gstin: '24AABCS2222D1Z5',
        branchName: 'Surat Main',
        branchCode: 'SUR',
        city: 'Surat',
        state: 'Gujarat',
        pinCode: '395009',
        hospitalPhone: '02612342222',
        hospitalEmail: 'info@suratheart.in',
        ownerName: 'Dr. Ramesh Shah',
        ownerEmail: 'owner.sur@suratheart.in',
        ownerUsername: 'sur.owner',
        ownerMobile: '9825022233',
        ownerPassword: 'OwnerSurPassword@123',
        modules: MODULES_ON,
      },
    });
    assert.equal(surProv.status, 201, JSON.stringify(surProv.data));
    const sur = surProv.data as {
      tenant: { id: string };
      hospital: { id: string };
      branch: { id: string };
      owner: { id: string; fullName: string };
    };

    // 2. Log in as VDR owner and SUR owner
    const vdrLogin = await reqJson(env.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'owner.vdr@vadodaracare.in', password: 'OwnerVdrPassword@123' },
    });
    assert.equal(vdrLogin.status, 200);
    const vdrToken = String(vdrLogin.data?.accessToken || '');

    const surLogin = await reqJson(env.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'owner.sur@suratheart.in', password: 'OwnerSurPassword@123' },
    });
    assert.equal(surLogin.status, 200);
    const surToken = String(surLogin.data?.accessToken || '');

    // 3. Seed one patient in VDR and one patient in SUR via staff state/sync
    const founderSnap = await reqJson(env.baseUrl, 'GET', '/api/v1/state/snapshot', { token: founderToken });
    const seedDb = founderSnap.data?.db as HmsDatabase;
    const ts = new Date().toISOString();
    const vdrPatId = 'pat-vdr-00001';
    const vdrPatUhid = 'VDR/2026-27/00001';
    const surPatId = 'pat-sur-00001';

    seedDb.patients.push(
      {
        id: vdrPatId,
        tenantId: vdr.tenant.id,
        hospitalId: vdr.hospital.id,
        branchId: vdr.branch.id,
        uhid: vdrPatUhid,
        fullName: 'Priya Patel',
        mobile: '9825099111',
        sex: 'F',
        ageYears: 32,
        dob: '1994-05-12',
        city: 'Vadodara',
        state: 'Gujarat',
        pinCode: '390007',
        addressLine1: 'Alkapuri',
        allergies: [],
        alerts: [],
        payerClass: 'cash',
        emergencyContactName: 'Kiran Patel',
        emergencyContactMobile: '9825099112',
        createdAt: ts,
        createdBy: vdr.owner.id,
        updatedAt: ts,
        updatedBy: vdr.owner.id,
        version: 1,
        deletedAt: null,
      },
      {
        id: surPatId,
        tenantId: sur.tenant.id,
        hospitalId: sur.hospital.id,
        branchId: sur.branch.id,
        uhid: 'SUR/2026-27/00001',
        fullName: 'Jayesh Mehta',
        mobile: '9825088222',
        sex: 'M',
        ageYears: 45,
        dob: '1981-01-10',
        city: 'Surat',
        state: 'Gujarat',
        pinCode: '395009',
        addressLine1: 'Adajan',
        allergies: [],
        alerts: [],
        payerClass: 'cash',
        emergencyContactName: 'Nita Mehta',
        emergencyContactMobile: '9825088223',
        createdAt: ts,
        createdBy: sur.owner.id,
        updatedAt: ts,
        updatedBy: sur.owner.id,
        version: 1,
        deletedAt: null,
      }
    );
    const syncSeed = await reqJson(env.baseUrl, 'POST', '/api/v1/state/sync', {
      token: founderToken,
      body: {
        clientMutationId: 'seed-patients-001',
        baseRevision: Number(founderSnap.data?.revision || 0),
        clientId: 'test-client',
        db: seedDb,
      },
    });
    assert.equal(syncSeed.status, 200);

    // 4. Create dedicated patient portal tokens (like OTP verification emits)
    const vdrPatientToken = signTestPatientToken({
      sub: vdrPatId,
      patientId: vdrPatId,
      tenantId: vdr.tenant.id,
      hospitalId: vdr.hospital.id,
      email: 'priya@portal.taqvion.in',
    });
    const surPatientToken = signTestPatientToken({
      sub: surPatId,
      patientId: surPatId,
      tenantId: sur.tenant.id,
      hospitalId: sur.hospital.id,
      email: 'jayesh@portal.taqvion.in',
    });

    // Ensure full-DB state/sync remains strictly blocked for Patient Portal sessions
    const blockedSync = await reqJson(env.baseUrl, 'POST', '/api/v1/state/sync', {
      token: vdrPatientToken,
      body: { db: seedDb },
    });
    assert.equal(blockedSync.status, 403);

    // 5. Submit feedback from VDR Patient Portal → generates exact GRV-VDR/2026-27/00001
    const submitRes = await reqJson(env.baseUrl, 'POST', '/api/v1/patient-portal/feedback', {
      token: vdrPatientToken,
      body: {
        patientId: vdrPatId,
        rating: 5,
        category: 'Clinical Care',
        subject: 'Excellent nursing care',
        comments: 'Prompt assistance during OPD visit and clear instructions.',
      },
    });
    assert.equal(submitRes.status, 201, JSON.stringify(submitRes.data));
    const createdTicket = submitRes.data?.ticket as GrievanceTicket;
    assert.equal(createdTicket.ticketNumber, 'GRV-VDR/2026-27/00001');
    assert.equal(createdTicket.patientRating, 5);
    assert.equal(createdTicket.status, 'open');
    assert.equal(createdTicket.patientAcknowledged, false);
    assert.equal(createdTicket.hospitalId, vdr.hospital.id);
    assert.equal(createdTicket.tenantId, vdr.tenant.id);
    assert.equal(createdTicket.ownerId, vdr.owner.id);
    assert.notEqual(createdTicket.ownerId, 'usr-arogya-admin');

    // 6. Test reconcile idempotency: reconciling GRV-VDR/2026-27/00001 creates ZERO duplicates
    const dupReconcile = await reqJson(env.baseUrl, 'POST', '/api/v1/patient-portal/feedback/reconcile', {
      token: vdrPatientToken,
      body: { tickets: [createdTicket] },
    });
    assert.equal(dupReconcile.status, 200);
    assert.equal(dupReconcile.data?.migratedCount, 0);
    assert.equal((dupReconcile.data?.tickets as GrievanceTicket[]).length, 1);

    // 7. Test legacy local-only ticket recovery preserves exact ticketNumber & bumps sequence safely
    const legacyTicket = {
      id: 'grv-legacy-local-vdr-00007',
      patientId: vdrPatId,
      ticketNumber: 'GRV-VDR/2026-27/00007',
      category: 'Waiting Time',
      subject: 'Legacy browser-saved feedback',
      description: 'Submitted before server endpoint fix; must migrate intact.',
      patientRating: 4,
      createdAt: ts,
    };
    const legacyReconcile = await reqJson(env.baseUrl, 'POST', '/api/v1/patient-portal/feedback/reconcile', {
      token: vdrPatientToken,
      body: { tickets: [legacyTicket] },
    });
    assert.equal(legacyReconcile.status, 200);
    assert.equal(legacyReconcile.data?.migratedCount, 1);
    const afterLegacyList = legacyReconcile.data?.tickets as GrievanceTicket[];
    assert.equal(afterLegacyList.length, 2);
    assert.ok(afterLegacyList.some((t) => t.ticketNumber === 'GRV-VDR/2026-27/00007' && t.id === 'grv-legacy-local-vdr-00007'));

    // Next generated ticket must skip 00007 and allocate 00008 (zero collision!)
    const nextSubmit = await reqJson(env.baseUrl, 'POST', '/api/v1/patient-portal/feedback', {
      token: vdrPatientToken,
      body: {
        patientId: vdrPatId,
        rating: 4,
        category: 'Housekeeping',
        subject: 'Clean lobby',
        comments: 'Lobby area was spotless.',
      },
    });
    assert.equal(nextSubmit.status, 201);
    assert.equal((nextSubmit.data?.ticket as GrievanceTicket).ticketNumber, 'GRV-VDR/2026-27/00008');

    // 8. Cross-patient authorization: SUR patient CANNOT read, submit, or reconcile VDR patient's feedback
    const crossRead = await reqJson(env.baseUrl, 'GET', `/api/v1/patient-portal/feedback?patientId=${vdrPatId}`, {
      token: surPatientToken,
    });
    assert.equal(crossRead.status, 403);
    const crossSubmit = await reqJson(env.baseUrl, 'POST', '/api/v1/patient-portal/feedback', {
      token: surPatientToken,
      body: { patientId: vdrPatId, rating: 1, subject: 'Spoof', comments: 'Should fail' },
    });
    assert.equal(crossSubmit.status, 403);
    const crossReconcile = await reqJson(env.baseUrl, 'POST', '/api/v1/patient-portal/feedback/reconcile', {
      token: surPatientToken,
      body: {
        tickets: [{ id: 'grv-spoof-999', patientId: vdrPatId, ticketNumber: 'GRV-VDR/2026-27/00099', subject: 'X', description: 'Y' }],
      },
    });
    assert.equal(crossReconcile.status, 200);
    assert.equal(crossReconcile.data?.migratedCount, 0);

    // 9. Cross-hospital isolation: SUR Admin sees ZERO VDR tickets
    const surSnap = await reqJson(env.baseUrl, 'GET', '/api/v1/state/snapshot', { token: surToken });
    assert.equal(surSnap.status, 200);
    const surDb = surSnap.data?.db as HmsDatabase;
    assert.equal(surDb.grievanceTickets.filter((t) => t.hospitalId === vdr.hospital.id).length, 0);

    // 10. VDR Hospital Admin sees GRV-VDR/2026-27/00001 with full patient details & UHID
    const vdrSnap = await reqJson(env.baseUrl, 'GET', '/api/v1/state/snapshot', { token: vdrToken });
    assert.equal(vdrSnap.status, 200);
    const vdrDb = vdrSnap.data?.db as HmsDatabase;
    replaceDbFromServer(vdrDb);
    const vdrAdminSession = makeAdminSession(vdrDb, vdr.tenant.id, vdr.hospital.id, vdr.branch.id, vdr.owner.id, vdr.owner.fullName);
    const ws = grievanceApi.getWorkspace(vdrAdminSession);
    const grv1 = ws.tickets.find((t) => t.ticketNumber === 'GRV-VDR/2026-27/00001');
    assert.ok(grv1, 'GRV-VDR/2026-27/00001 must appear in VDR Hospital Admin Grievance Desk');
    assert.equal(grv1.complainantName, 'Priya Patel');
    assert.equal(grv1.patientUhid, vdrPatUhid);
    assert.equal(grv1.category, 'Clinical Care');
    assert.equal(grv1.subject, 'Excellent nursing care');
    assert.equal(grv1.description, 'Prompt assistance during OPD visit and clear instructions.');
    assert.equal(grv1.patientRating, 5);
    assert.equal(grv1.status, 'open');

    // SSR smoke test: GrievancePage renders all 6 exact table columns + ticket row
    useAuthStore.setState({ session: vdrAdminSession });
    const origUseSync = React.useSyncExternalStore;
    (React as { useSyncExternalStore: typeof React.useSyncExternalStore }).useSyncExternalStore = (
      subscribe,
      getSnapshot
    ) => origUseSync(subscribe, getSnapshot, getSnapshot);
    let html = '';
    try {
      html = renderToStaticMarkup(
        React.createElement(MemoryRouter, null, React.createElement(GrievancePage))
      );
    } finally {
      (React as { useSyncExternalStore: typeof React.useSyncExternalStore }).useSyncExternalStore = origUseSync;
    }
    for (const col of ['Ticket #', 'Complainant &amp; Category', 'Owner', 'SLA Timer', 'Status &amp; Resolution', 'Actions']) {
      assert.ok(html.includes(col), `Expected column header ${col} in GrievancePage (got ${html.length} chars: ${html.slice(0, 300)})`);
    }
    assert.ok(html.includes('GRV-VDR/2026-27/00001'));
    assert.ok(html.includes('Excellent nursing care'));
    assert.ok(html.includes('Rating: 5/5 ★'));

    // 11. VDR Admin resolves ticket and syncs to server → Patient Portal sees resolution immediately
    const resolvedLocal = grievanceApi.resolveTicket(
      vdrAdminSession,
      grv1.id,
      'Thank you Priya! Shared your appreciation with the OPD nursing team.'
    );
    assert.equal(resolvedLocal.status, 'resolved');
    assert.ok(resolvedLocal.version > grv1.version);

    const adminSync = await reqJson(env.baseUrl, 'POST', '/api/v1/state/sync', {
      token: vdrToken,
      body: {
        clientMutationId: 'admin-resolve-grv-1',
        baseRevision: Number(vdrSnap.data?.revision || 0),
        clientId: 'vdr-admin-client',
        db: getDb(),
      },
    });
    assert.equal(adminSync.status, 200);

    // Patient Portal fetches latest feedback and sees admin resolution note
    const patientListAfterResolve = await reqJson(env.baseUrl, 'GET', '/api/v1/patient-portal/feedback', {
      token: vdrPatientToken,
    });
    assert.equal(patientListAfterResolve.status, 200);
    const patientTicket = (patientListAfterResolve.data?.tickets as GrievanceTicket[]).find(
      (t) => t.ticketNumber === 'GRV-VDR/2026-27/00001'
    );
    assert.ok(patientTicket);
    assert.equal(patientTicket.status, 'resolved');
    assert.equal(patientTicket.resolutionNote, 'Thank you Priya! Shared your appreciation with the OPD nursing team.');
    assert.equal(patientTicket.resolvedByName, vdr.owner.fullName);

    // Patient acknowledges resolution
    const ackRes = await reqJson(env.baseUrl, 'POST', `/api/v1/patient-portal/feedback/${patientTicket.id}/acknowledge`, {
      token: vdrPatientToken,
      body: { rating: 5, comment: 'Very satisfied!' },
    });
    assert.equal(ackRes.status, 200);
    assert.equal((ackRes.data?.ticket as GrievanceTicket).status, 'acknowledged');
    assert.equal((ackRes.data?.ticket as GrievanceTicket).patientAcknowledged, true);

    // 12. Fresh snapshot check after simulated logout/login: zero duplicates, state persisted
    const finalVdrSnap = await reqJson(env.baseUrl, 'GET', '/api/v1/state/snapshot', { token: vdrToken });
    const finalMatches = ((finalVdrSnap.data?.db as HmsDatabase).grievanceTickets || []).filter(
      (t) => t.ticketNumber === 'GRV-VDR/2026-27/00001'
    );
    assert.equal(finalMatches.length, 1);
    assert.equal(finalMatches[0].status, 'acknowledged');
    assert.equal(finalMatches[0].patientAcknowledged, true);
  } finally {
    await env.cleanup();
  }
});
