import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TRAINING_GUIDES,
  EXHIBITION_CONTACT_INFO,
  EXHIBITION_HIGHLIGHTS,
  isSafeExternalUrl,
} from '../src/data/trainingAcademyData.ts';
import { trainingAcademyApi } from '../src/api/trainingAcademy.ts';
import { authApi } from '../src/api/auth.ts';
import { clearDbCache, getDb, normalizeDbShape, resetDbToSeed } from '../src/api/store.ts';
import { TRANSLATIONS } from '../src/i18n/translations.ts';

test('Phase 6: built-in Training Academy guides cover EN/HI/GU, valid routes, and zero real PII', () => {
  assert.ok(DEFAULT_TRAINING_GUIDES.length >= 8);

  const ids = new Set<string>();
  for (const guide of DEFAULT_TRAINING_GUIDES) {
    assert.ok(!ids.has(guide.id), `Duplicate guide id: ${guide.id}`);
    ids.add(guide.id);
    assert.ok(guide.targetRoles.length >= 1);
    assert.ok(guide.estimatedMinutes > 0);
    if (guide.route) {
      assert.ok(guide.route.startsWith('/'), `Route must start with '/': ${guide.route}`);
    }

    for (const lang of ['en', 'hi', 'gu'] as const) {
      const c = guide.content[lang];
      assert.ok(c.title.trim().length > 0, `Missing ${lang} title in ${guide.id}`);
      assert.ok(c.summary.trim().length > 0, `Missing ${lang} summary in ${guide.id}`);
      assert.ok(c.steps.length >= 3, `Expected >=3 ${lang} steps in ${guide.id}`);
    }

    const serialized = JSON.stringify(guide);
    assert.equal(/\b[6-9]\d{9}\b/.test(serialized), false, `Potential phone leak in ${guide.id}`);
    assert.equal(/@gmail\.|@yahoo\.|@arogyacare\./i.test(serialized), false, `Potential email leak in ${guide.id}`);
  }
});

test('Phase 6: safe URL validator blocks dangerous protocols', () => {
  assert.equal(isSafeExternalUrl(''), true);
  assert.equal(isSafeExternalUrl('https://taqvionhms.site'), true);
  assert.equal(isSafeExternalUrl('http://example.com/manual.pdf'), true);
  assert.equal(isSafeExternalUrl('javascript:alert(1)'), false);
  assert.equal(isSafeExternalUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeExternalUrl('ftp://files.example.com/sop.pdf'), false);
});

test('Phase 6: trainingAcademyApi enforces RBAC, tenant isolation, and backward compatibility', () => {
  clearDbCache();
  resetDbToSeed();

  const arogyaAdmin = authApi.login('admin@arogyacare.in', 'demo123');
  const arogyaReception = authApi.login('reception@arogyacare.in', 'demo123');
  const suryaAdmin = authApi.login('owner@suryahealth.in', 'demo123');
  const patient = authApi.login('patient@arogyacare.in', 'demo123');

  // Backward compatibility: older persisted DB missing trainingGuides normalizes cleanly
  const db = getDb();
  delete db.trainingGuides;
  normalizeDbShape(db);
  assert.ok(Array.isArray(db.trainingGuides));

  // Read-only listing does not mutate DB and blocks patient_portal
  assert.throws(() => trainingAcademyApi.listResources(patient), /restricted|forbidden/i);
  const initialCount = trainingAcademyApi.listResources(arogyaReception).length;
  assert.equal(initialCount, DEFAULT_TRAINING_GUIDES.length);
  assert.equal(getDb().trainingGuides?.length, 0);

  // Reception cannot create custom training resources
  assert.throws(
    () =>
      trainingAcademyApi.createResource(arogyaReception, {
        resourceType: 'video',
        category: 'patient_id',
        targetRoles: ['reception'],
        estimatedMinutes: 3,
        content: { en: { title: 'Unauthorized Video', summary: 'Should fail', steps: [] } },
      }),
    /administrators|forbidden/i
  );

  // Admin cannot inject unsafe javascript: URL
  assert.throws(
    () =>
      trainingAcademyApi.createResource(arogyaAdmin, {
        resourceType: 'video',
        category: 'patient_id',
        targetRoles: ['reception'],
        estimatedMinutes: 3,
        externalUrl: 'javascript:alert(1)',
        content: { en: { title: 'Bad URL', summary: 'Should fail', steps: [] } },
      }),
    /https:\/\/|http:\/\//i
  );

  // Admin creates custom draft video (visible to admin, hidden from reception until published)
  const created = trainingAcademyApi.createResource(arogyaAdmin, {
    resourceType: 'video',
    category: 'patient_id',
    targetRoles: ['reception'],
    estimatedMinutes: 6,
    route: '/patients',
    externalUrl: 'https://taqvionhms.site/videos/smart-id',
    isPublished: false,
    content: {
      en: {
        title: 'Arogya Reception QR Walkthrough',
        summary: 'Hospital-specific onboarding video.',
        steps: ['Open scanner', 'Verify token'],
      },
    },
  });

  assert.equal(created.isCustom, true);
  assert.equal(created.isPublished, false);
  // HI/GU fall back to English cleanly
  assert.equal(created.content.hi.title, 'Arogya Reception QR Walkthrough');
  assert.equal(created.content.gu.title, 'Arogya Reception QR Walkthrough');

  // Reception should NOT see unpublished draft; admin SHOULD
  assert.equal(
    trainingAcademyApi.listResources(arogyaReception).some((r) => r.id === created.id),
    false
  );
  assert.equal(
    trainingAcademyApi.listResources(arogyaAdmin).some((r) => r.id === created.id),
    true
  );

  // Publish it -> reception sees it, cross-tenant Surya does NOT
  trainingAcademyApi.updateResource(arogyaAdmin, created.id, { isPublished: true });
  assert.equal(
    trainingAcademyApi.listResources(arogyaReception).some((r) => r.id === created.id),
    true
  );
  assert.equal(
    trainingAcademyApi.listResources(suryaAdmin).some((r) => r.id === created.id),
    false
  );

  // Cross-tenant mutation blocked
  assert.throws(
    () => trainingAcademyApi.deleteResource(suryaAdmin, created.id),
    /tenant|denied|forbidden/i
  );

  // Admin soft-deletes custom resource
  trainingAcademyApi.deleteResource(arogyaAdmin, created.id);
  assert.equal(
    trainingAcademyApi.listResources(arogyaAdmin).some((r) => r.id === created.id),
    false
  );
});

test('Phase 6: Exhibition Mode official contact info and EN/HI/GU sidebar labels', () => {
  assert.equal(EXHIBITION_CONTACT_INFO.website, 'taqvionhms.site');
  assert.equal(EXHIBITION_CONTACT_INFO.whatsapp, '7487861240');
  assert.equal(EXHIBITION_CONTACT_INFO.call, '8460768898');
  assert.equal(EXHIBITION_CONTACT_INFO.email, 'taqvion91@gmail.com');
  assert.equal(EXHIBITION_HIGHLIGHTS.length, 4);

  for (const lang of ['en', 'hi', 'gu'] as const) {
    assert.ok(TRANSLATIONS[lang].navTrainingAcademy.trim().length > 0);
    assert.ok(TRANSLATIONS[lang].navExhibitionMode.trim().length > 0);
  }
});
