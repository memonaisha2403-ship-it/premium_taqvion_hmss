import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIGITAL_TWIN_DEPARTMENTS,
  HOSPITAL_JOURNEY_STEPS,
  type TwinFloor,
} from '../src/data/ecosystemData.ts';
import { TRANSLATIONS } from '../src/i18n/translations.ts';

const VALID_FLOORS = new Set<TwinFloor>(['ground', 'level1', 'level2', 'digital']);

test('Phase 5: Interactive 10-step Hospital Journey uses synthetic data and valid routes', () => {
  assert.equal(HOSPITAL_JOURNEY_STEPS.length, 10);

  const ids = new Set<string>();
  HOSPITAL_JOURNEY_STEPS.forEach((step, idx) => {
    assert.equal(step.stepNumber, idx + 1, `Step at index ${idx} must have stepNumber ${idx + 1}`);
    assert.ok(!ids.has(step.id), `Duplicate journey step id: ${step.id}`);
    ids.add(step.id);

    assert.ok(step.title.trim().length > 0);
    assert.ok(step.department.trim().length > 0);
    assert.ok(step.actor.trim().length > 0);
    assert.ok(step.summary.trim().length > 0);
    assert.ok(step.securityNote.trim().length > 0);
    assert.ok(step.route.startsWith('/'), `Route must start with '/': ${step.route}`);
    assert.ok(step.syntheticSample.length >= 2);

    // Ensure no real-looking 10-digit phone numbers or emails leaked into synthetic demo copy
    const serialized = JSON.stringify(step);
    assert.equal(/\b[6-9]\d{9}\b/.test(serialized), false, `Potential phone number in step ${step.id}`);
    assert.equal(/@gmail\.|@yahoo\.|@arogyacare\./i.test(serialized), false, `Potential email in step ${step.id}`);
  });
});

test('Phase 5: 14-department Digital Hospital Twin has valid graph links, floors, and routes', () => {
  assert.equal(DIGITAL_TWIN_DEPARTMENTS.length, 14);

  const idSet = new Set(DIGITAL_TWIN_DEPARTMENTS.map((d) => d.id));
  assert.equal(idSet.size, 14, 'All 14 department IDs must be unique');

  for (const dept of DIGITAL_TWIN_DEPARTMENTS) {
    assert.ok(VALID_FLOORS.has(dept.floor), `Invalid floor for ${dept.id}: ${dept.floor}`);
    assert.ok(dept.route.startsWith('/'), `Invalid route for ${dept.id}: ${dept.route}`);
    assert.ok(dept.x > 0 && dept.y > 0, `Invalid SVG coordinates for ${dept.id}`);
    assert.ok(dept.connectedTo.length >= 1, `Department ${dept.id} should connect to at least 1 workflow node`);
    assert.ok(dept.syntheticMetrics.length >= 2, `Department ${dept.id} should include synthetic metrics`);

    for (const targetId of dept.connectedTo) {
      assert.ok(idSet.has(targetId), `Department ${dept.id} references unknown connectedTo id: ${targetId}`);
      assert.notEqual(targetId, dept.id, `Department ${dept.id} should not self-link`);
    }

    const serialized = JSON.stringify(dept);
    assert.equal(/\b[6-9]\d{9}\b/.test(serialized), false, `Potential phone number in dept ${dept.id}`);
    assert.equal(/@gmail\.|@yahoo\.|@arogyacare\./i.test(serialized), false, `Potential email in dept ${dept.id}`);
  }
});

test('Phase 5: EN/HI/GU translations include navEcosystem', () => {
  assert.ok(TRANSLATIONS.en.navEcosystem.trim().length > 0);
  assert.ok(TRANSLATIONS.hi.navEcosystem.trim().length > 0);
  assert.ok(TRANSLATIONS.gu.navEcosystem.trim().length > 0);
});
