import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SAMPLE_VOICE_RX_TRANSCRIPTS,
  formatReviewedDraftForCopy,
  isDoctorRoleForVoiceRx,
  parseVoiceToRxDraft,
} from '../src/utils/voiceRxParser.ts';

test('Phase 7: Voice-to-Rx parses dictation into unverified draft lines with capped confidence', () => {
  const sample = SAMPLE_VOICE_RX_TRANSCRIPTS[0];
  const result = parseVoiceToRxDraft(sample.text, sample.language);

  assert.equal(result.canCopyDraft, false);
  assert.ok(result.globalWarnings.length >= 2);
  assert.equal(result.lines.length, 3);

  const [para, panto, cetirizine] = result.lines;
  assert.equal(para.medicationText, 'Paracetamol');
  assert.equal(para.dose, '500 mg');
  assert.equal(para.frequency, 'BD (2x daily)');
  assert.equal(para.durationDays, 3);
  assert.equal(para.timingInstruction, 'After food');
  assert.equal(para.route, 'Oral');
  assert.equal(para.doctorVerified, false);
  assert.equal(para.confidence, 'medium');

  assert.equal(panto.medicationText, 'Pantoprazole');
  assert.equal(panto.dose, '40 mg');
  assert.equal(panto.frequency, 'OD (Once daily)');
  assert.equal(panto.durationDays, 5);
  assert.equal(panto.timingInstruction, 'Before breakfast');
  assert.equal(panto.doctorVerified, false);

  assert.equal(cetirizine.medicationText, 'Cetirizine');
  assert.equal(cetirizine.dose, '10 mg');
  assert.equal(cetirizine.timingInstruction, 'At bedtime');
  assert.equal(cetirizine.durationDays, 3);
  assert.equal(cetirizine.doctorVerified, false);
});

test('Phase 7: Voice-to-Rx flags missing doses, durations, decimal doses, and high-alert drugs', () => {
  const parsed = parseVoiceToRxDraft(
    'Tramadol SOS after food. Azithromycin once daily for 1 week. Insulin 0.5 units SC daily.'
  );
  assert.equal(parsed.lines.length, 3);

  const [tramadol, azithro, insulin] = parsed.lines;
  assert.ok(tramadol.safetyFlags.some((f) => /missing dose/i.test(f)));
  assert.ok(tramadol.safetyFlags.some((f) => /high-alert|controlled/i.test(f)));
  assert.equal(tramadol.confidence, 'low');

  assert.equal(azithro.durationDays, 7);
  assert.ok(azithro.safetyFlags.some((f) => /missing dose/i.test(f)));

  assert.equal(insulin.route, 'SC');
  assert.ok(insulin.safetyFlags.some((f) => /high-alert/i.test(f)));
  assert.ok(insulin.safetyFlags.some((f) => /decimal/i.test(f)));
});

test('Phase 7: formatReviewedDraftForCopy strictly enforces per-line verification and doctor attestation', () => {
  const parsed = parseVoiceToRxDraft('Paracetamol 500 mg BD for 3 days.');

  assert.throws(
    () => formatReviewedDraftForCopy(parsed.lines, false),
    /attestation/i
  );

  assert.throws(
    () => formatReviewedDraftForCopy(parsed.lines, true),
    /verified by the clinician/i
  );

  const verifiedLines = parsed.lines.map((l) => ({ ...l, doctorVerified: true }));
  const text = formatReviewedDraftForCopy(verifiedLines, true);
  assert.ok(text.includes('DOCTOR-REVIEWED VOICE-TO-RX DRAFT'));
  assert.ok(text.includes('Paracetamol'));
  assert.ok(text.includes('500 mg'));
  assert.ok(text.includes('3 days'));
});

test('Phase 7: only authorized clinician roles can verify/copy; empty transcript returns 0 lines', () => {
  assert.equal(isDoctorRoleForVoiceRx('doctor'), true);
  assert.equal(isDoctorRoleForVoiceRx('resident'), true);
  assert.equal(isDoctorRoleForVoiceRx('hospital_admin'), true);
  assert.equal(isDoctorRoleForVoiceRx('patient_portal'), false);
  assert.equal(isDoctorRoleForVoiceRx('reception'), false);
  assert.equal(isDoctorRoleForVoiceRx('billing'), false);

  const empty = parseVoiceToRxDraft('   ');
  assert.equal(empty.lines.length, 0);
  assert.equal(empty.canCopyDraft, false);
});
