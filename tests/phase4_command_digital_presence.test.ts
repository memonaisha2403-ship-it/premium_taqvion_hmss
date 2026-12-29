import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDefaultDigitalPresenceSections,
  digitalPresenceApi,
  reorderDigitalPresenceSections,
} from '../src/api/digitalPresence';
import { authApi } from '../src/api/auth';
import { clearDbCache, getDb, normalizeDbShape, resetDbToSeed } from '../src/api/store';

function loginAdminArogya() {
  return authApi.login('admin@arogyacare.in', 'demo123');
}

function loginOwnerSurya() {
  return authApi.login('owner@suryahealth.in', 'demo123');
}

function loginPatient() {
  return authApi.login('patient@arogyacare.in', 'demo123');
}

test('Digital Presence: saves, reorders sections, and isolates settings per hospital tenant', () => {
  clearDbCache();
  resetDbToSeed();
  const arogyaAdmin = loginAdminArogya();
  const suryaOwner = loginOwnerSurya();

  const arogyaHosp = getDb().hospitals.find((h) => h.tenantId === arogyaAdmin.tenantId)!;
  const suryaHosp = getDb().hospitals.find((h) => h.tenantId === suryaOwner.tenantId)!;

  const initial = digitalPresenceApi.getForHospital(arogyaAdmin, arogyaHosp.id);
  assert.equal(initial.published, false);
  assert.ok(initial.sections.length >= 6);

  const reordered = reorderDigitalPresenceSections(initial.sections, 3, 0);
  assert.equal(reordered[0].id, 'booking');
  assert.equal(reordered[0].order, 0);

  const saved = digitalPresenceApi.saveForHospital(arogyaAdmin, arogyaHosp.id, {
    siteTitle: 'Arogya Care Digital Hub',
    tagline: 'NABH-ready digital hospital',
    opdTimings: 'Mon-Sat 8AM-8PM',
    emergencyPhone: '9825011223',
    whatsappPhone: '9825011223',
    websiteUrl: 'https://arogyacare.example',
    bookingEnabled: true,
    portalBannerText: 'Check reports online',
    published: true,
    sections: reordered,
  });

  assert.equal(saved.published, true);
  assert.equal(saved.siteTitle, 'Arogya Care Digital Hub');
  assert.equal(saved.sections[0].id, 'booking');

  // Cross-tenant read & write blocked
  assert.throws(
    () => digitalPresenceApi.getForHospital(suryaOwner, arogyaHosp.id),
    /tenant|denied|forbidden/i
  );
  const suryaDefault = digitalPresenceApi.getForHospital(suryaOwner, suryaHosp.id);
  assert.notEqual(suryaDefault.siteTitle, 'Arogya Care Digital Hub');
});

test('Digital Presence: patient portal blocked from editing settings', () => {
  clearDbCache();
  resetDbToSeed();
  const patient = loginPatient();
  const arogyaHosp = getDb().hospitals[0];

  assert.throws(
    () =>
      digitalPresenceApi.saveForHospital(patient, arogyaHosp.id, {
        siteTitle: 'Unauthorized',
        tagline: '',
        opdTimings: '',
        emergencyPhone: '',
        whatsappPhone: '',
        websiteUrl: '',
        bookingEnabled: false,
        portalBannerText: '',
        published: false,
        sections: buildDefaultDigitalPresenceSections('Test'),
      }),
    /administrators/i
  );
});

test('Digital Presence: legacy DB missing hospitalDigitalPresence migrates safely', () => {
  clearDbCache();
  resetDbToSeed();
  const db = getDb();
  const hospCount = db.hospitals.length;
  delete (db as unknown as Record<string, unknown>).hospitalDigitalPresence;

  const normalized = normalizeDbShape(db);
  assert.ok(Array.isArray(normalized.hospitalDigitalPresence));
  assert.equal(normalized.hospitals.length, hospCount);
});
