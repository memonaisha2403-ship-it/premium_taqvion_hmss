import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { storeApi } from '../src/api/centralStore';
import {
  clearDbCache,
  getDb,
  replaceDbFromServer,
  type HmsDatabase,
} from '../src/api/store';
import { useAuthStore } from '../src/store/useAuthStore';
import { StorePage } from '../src/modules/store/StorePage';
import type { SessionContext } from '../src/types/auth';

const TEST_JWT_SECRET = 'test-secret-key-for-central-store-item-master-suite-456789';

async function startIsolatedServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taqvion-store-test-'));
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

function buildOwnerSessionFromLogin(loginData: Record<string, unknown>, token: string): SessionContext {
  const session = loginData.session as SessionContext | undefined;
  assert.ok(session, 'Expected login response to contain session object');
  return { ...session, sessionToken: token };
}

test('Central Store Item Master E2E: STR-SALINE-01 real hospital create, dropdown, zero stock, persistence, isolation, deactivate & SSR', async () => {
  const env = await startIsolatedServer();
  try {
    // 1. Founder login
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
      store: true,
      billing: true,
      insurance: true,
      ipd: true,
      er_icu_ot: true,
      support: true,
      portal: true,
      ai_assistant: false,
    };

    // 2. Provision two real hospitals: HOSP-A and HOSP-B
    const hospAProv = await reqJson(env.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token: founderToken,
      body: {
        idempotencyKey: 'store-hosp-a-001',
        organizationName: 'Alpha Care Trust',
        legalName: 'Alpha Care Trust',
        edition: 'growth',
        subscriptionStatus: 'active',
        hospitalName: 'Alpha Care Hospital',
        hospitalCode: 'ALP',
        registrationNumber: 'GJ/ALP/HOSP/2026/001',
        gstin: '24AAACA1111D1Z5',
        branchName: 'Alpha Main',
        branchCode: 'ALP',
        city: 'Ahmedabad',
        state: 'Gujarat',
        pinCode: '380015',
        hospitalPhone: '0792341111',
        hospitalEmail: 'info@alphacare.in',
        ownerName: 'Dr. Ananya Patel',
        ownerEmail: 'owner@alphacare.in',
        ownerUsername: 'alpha.owner',
        ownerMobile: '9825011001',
        ownerPassword: 'OwnerAlphaPassword@123',
        modules: MODULES_ON,
      },
    });
    assert.equal(hospAProv.status, 201, JSON.stringify(hospAProv.data));
    const hospA = hospAProv.data as {
      tenant: { id: string };
      hospital: { id: string };
      branch: { id: string };
    };

    const hospBProv = await reqJson(env.baseUrl, 'POST', '/api/v1/platform/tenants/provision', {
      token: founderToken,
      body: {
        idempotencyKey: 'store-hosp-b-001',
        organizationName: 'Beta Health Trust',
        legalName: 'Beta Health Trust',
        edition: 'growth',
        subscriptionStatus: 'active',
        hospitalName: 'Beta Health Hospital',
        hospitalCode: 'BET',
        registrationNumber: 'GJ/BET/HOSP/2026/002',
        gstin: '24AAACB2222D1Z5',
        branchName: 'Beta Main',
        branchCode: 'BET',
        city: 'Surat',
        state: 'Gujarat',
        pinCode: '395007',
        hospitalPhone: '02612342222',
        hospitalEmail: 'info@betahealth.in',
        ownerName: 'Dr. Vikram Desai',
        ownerEmail: 'owner@betahealth.in',
        ownerUsername: 'beta.owner',
        ownerMobile: '9825022002',
        ownerPassword: 'OwnerBetaPassword@123',
        modules: MODULES_ON,
      },
    });
    assert.equal(hospBProv.status, 201, JSON.stringify(hospBProv.data));
    const hospB = hospBProv.data as {
      tenant: { id: string };
      hospital: { id: string };
      branch: { id: string };
    };

    // 3. Log in as real HOSP-A Hospital Owner and verify store permissions are present
    const hospALogin = await reqJson(env.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'owner@alphacare.in', password: 'OwnerAlphaPassword@123' },
    });
    assert.equal(hospALogin.status, 200, JSON.stringify(hospALogin.data));
    const hospAToken = String(hospALogin.data?.accessToken || '');
    const hospASession = buildOwnerSessionFromLogin(hospALogin.data!, hospAToken);
    assert.equal(hospASession.activeRoleCode, 'hospital_owner');
    for (const perm of ['store.view', 'store.create', 'store.update', 'store.approve', 'store.export'] as const) {
      assert.ok(
        hospASession.permissions.includes(perm),
        `Expected hospital_owner login session to include ${perm}`
      );
    }

    // Pull HOSP-A snapshot
    const hospASnap1 = await reqJson(env.baseUrl, 'GET', '/api/v1/state/snapshot', { token: hospAToken });
    assert.equal(hospASnap1.status, 200);
    replaceDbFromServer(hospASnap1.data!.db as HmsDatabase);

    // 4. Verify HOSP-A starts with 0 store items (no demo items leaked)
    assert.equal(storeApi.listItems(hospASession).length, 0);
    assert.equal(storeApi.listItems(hospASession, { activeOnly: true }).length, 0);
    assert.equal(storeApi.listCentralBatches(hospASession).length, 0);

    // 5. Create mandatory real test item: STR-SALINE-01
    const servicesCountBefore = getDb().services.length;
    const created = storeApi.createItem(hospASession, {
      code: 'STR-SALINE-01',
      name: 'Normal Saline 500 mL',
      category: 'Consumable',
      unit: 'Bottle',
      manufacturer: 'Baxter Healthcare',
      reorderLevel: 50,
      isActive: true,
    });
    assert.equal(created.code, 'STR-SALINE-01');
    assert.equal(created.name, 'Normal Saline 500 mL');
    assert.equal(created.category, 'Consumable');
    assert.equal(created.unit, 'Bottle');
    assert.equal(created.isActive, true);
    assert.equal(created.hospitalId, hospA.hospital.id);
    assert.equal(created.tenantId, hospA.tenant.id);
    assert.equal(created.gstPercent, 12);

    // Must NOT touch Service Catalogue or create opening stock batches
    assert.equal(getDb().services.length, servicesCountBefore);
    assert.equal(storeApi.listCentralBatches(hospASession).length, 0);

    // Duplicate item code in same hospital rejected
    assert.throws(
      () =>
        storeApi.createItem(hospASession, {
          code: 'str-saline-01',
          name: 'Duplicate Saline',
          category: 'Consumable',
          unit: 'Bottle',
          isActive: true,
        }),
      /already exists/i
    );

    // Appears in active Store Item dropdown list
    const activeItemsA = storeApi.listItems(hospASession, { activeOnly: true });
    assert.equal(activeItemsA.length, 1);
    assert.equal(activeItemsA[0].code, 'STR-SALINE-01');

    // 6. Sync to server, clear local cache, simulate logout/login & refresh
    const syncRes = await reqJson(env.baseUrl, 'POST', '/api/v1/state/sync', {
      token: hospAToken,
      body: {
        clientMutationId: 'store-create-saline-01',
        baseRevision: Number(hospASnap1.data?.revision || 0),
        clientId: 'hosp-a-owner-client',
        db: getDb(),
      },
    });
    assert.equal(syncRes.status, 200, JSON.stringify(syncRes.data));

    clearDbCache();
    const hospALogin2 = await reqJson(env.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'owner@alphacare.in', password: 'OwnerAlphaPassword@123' },
    });
    assert.equal(hospALogin2.status, 200);
    const hospAToken2 = String(hospALogin2.data?.accessToken || '');
    const hospASession2 = buildOwnerSessionFromLogin(hospALogin2.data!, hospAToken2);

    const hospASnap2 = await reqJson(env.baseUrl, 'GET', '/api/v1/state/snapshot', { token: hospAToken2 });
    assert.equal(hospASnap2.status, 200);
    replaceDbFromServer(hospASnap2.data!.db as HmsDatabase);

    const persistedItems = storeApi.listItems(hospASession2, { activeOnly: true });
    assert.equal(persistedItems.length, 1);
    assert.equal(persistedItems[0].code, 'STR-SALINE-01');
    assert.equal(persistedItems[0].name, 'Normal Saline 500 mL');
    assert.equal(persistedItems[0].category, 'Consumable');
    assert.equal(persistedItems[0].unit, 'Bottle');
    assert.equal(persistedItems[0].isActive, true);
    assert.equal(storeApi.listCentralBatches(hospASession2).length, 0);

    // 7. SSR smoke check for StorePage rendering Central Store & Item Master tab
    const origUseSync = React.useSyncExternalStore;
    const prevAuthState = useAuthStore.getState();
    useAuthStore.setState({ session: hospASession2 });
    (React as { useSyncExternalStore: typeof React.useSyncExternalStore }).useSyncExternalStore = (
      _subscribe,
      getSnapshot
    ) => getSnapshot();
    let html = '';
    try {
      html = renderToStaticMarkup(
        React.createElement(MemoryRouter, null, React.createElement(StorePage))
      );
    } finally {
      (React as { useSyncExternalStore: typeof React.useSyncExternalStore }).useSyncExternalStore = origUseSync;
      useAuthStore.setState(prevAuthState);
    }
    assert.ok(html.includes('Central Medical Store &amp; Procurement'));
    assert.ok(html.includes('Item Master (1)'));
    assert.ok(html.includes('New Dept Indent'));

    // 8. Verify strict tenant/hospital isolation on HOSP-B
    const hospBLogin = await reqJson(env.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { email: 'owner@betahealth.in', password: 'OwnerBetaPassword@123' },
    });
    assert.equal(hospBLogin.status, 200);
    const hospBToken = String(hospBLogin.data?.accessToken || '');
    const hospBSession = buildOwnerSessionFromLogin(hospBLogin.data!, hospBToken);

    const hospBSnap = await reqJson(env.baseUrl, 'GET', '/api/v1/state/snapshot', { token: hospBToken });
    assert.equal(hospBSnap.status, 200);
    const hospBSnapshotItems = ((hospBSnap.data?.db as HmsDatabase).storeItems || []).filter(
      (i) => i.code === 'STR-SALINE-01'
    );
    assert.equal(hospBSnapshotItems.length, 0, 'HOSP-B snapshot must NOT contain HOSP-A store item');

    // Cross-hospital update attempt rejected
    assert.throws(
      () => storeApi.updateItem(hospBSession, created.id, { name: 'Hijacked Item' }),
      /not found|access|forbidden|tenant/i
    );

    replaceDbFromServer(hospBSnap.data!.db as HmsDatabase);
    assert.equal(storeApi.listItems(hospBSession).length, 0);

    // 9. Verify Deactivate hides item from dropdown & blocks indent/PO creation
    replaceDbFromServer(hospASnap2.data!.db as HmsDatabase);
    const deactivated = storeApi.updateItem(hospASession2, created.id, { isActive: false });
    assert.equal(deactivated.isActive, false);
    assert.equal(storeApi.listItems(hospASession2).length, 1);
    assert.equal(storeApi.listItems(hospASession2, { activeOnly: true }).length, 0);

    assert.throws(
      () =>
        storeApi.createIndent(hospASession2, {
          departmentName: 'Pharmacy',
          items: [{ itemId: created.id, requestedQty: 10 }],
        }),
      /inactive/i
    );

    // Reactivate restores visibility
    const reactivated = storeApi.updateItem(hospASession2, created.id, { isActive: true });
    assert.equal(reactivated.isActive, true);
    assert.equal(storeApi.listItems(hospASession2, { activeOnly: true }).length, 1);

    // 10. Confirm demo hospital (ten-arogya) seeded items are untouched
    const rawDiskDb = JSON.parse(
      fs.readFileSync(path.join(env.tmpDir, '.data', 'taqvion_server_db.json'), 'utf8')
    ) as HmsDatabase;
    const demoItems = rawDiskDb.storeItems.filter(
      (s) => s.tenantId === 'ten-arogya' && s.deletedAt === null
    );
    assert.ok(demoItems.length >= 5, `Expected demo store items to remain intact (got ${demoItems.length})`);
    assert.equal(
      demoItems.some((s) => s.code === 'STR-SALINE-01'),
      false,
      'Real hospital item must NOT appear in demo hospital'
    );
    assert.ok(hospB.hospital.id !== hospA.hospital.id);
  } finally {
    await env.cleanup();
  }
});
