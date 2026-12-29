import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSmartWhatsAppTemplateMessage,
  buildWhatsAppShareUrl,
  SMART_WHATSAPP_TEMPLATE_LIBRARY,
  type SupportedMessageLang,
} from '../src/utils/whatsappLink';

test('Smart WhatsApp Templates: all 6 templates render cleanly in EN, HI, and GU with zero unresolved placeholders', () => {
  const langs: SupportedMessageLang[] = ['en', 'hi', 'gu'];
  assert.equal(SMART_WHATSAPP_TEMPLATE_LIBRARY.length, 6);

  for (const tpl of SMART_WHATSAPP_TEMPLATE_LIBRARY) {
    for (const lang of langs) {
      const msg = buildSmartWhatsAppTemplateMessage(tpl.id, lang, {
        hospitalName: 'Arogya Care Hospital',
        hospitalPhone: '+91 9825011223',
        patientName: 'Meera Patel',
        doctorName: 'Kavita Deshmukh',
        date: '2026-12-30',
        reference: 'REF-401',
      });
      assert.ok(msg.length > 40, `Template ${tpl.id}/${lang} should produce readable message`);
      assert.ok(!/\{[a-zA-Z0-9_]+\}/.test(msg), `Unresolved placeholder found in ${tpl.id}/${lang}: ${msg}`);
      assert.ok(msg.includes('Arogya Care Hospital'));
      assert.ok(msg.includes('Meera Patel'));
    }
  }
});

test('Smart WhatsApp Templates: builds valid wa.me manual share URL without exposing clinical data', () => {
  const msg = buildSmartWhatsAppTemplateMessage('lab_report_ready', 'en', {
    hospitalName: 'Arogya Care Hospital',
    hospitalPhone: '+91 9825011223',
    patientName: 'Aarav Sharma',
    reference: 'LAB-9001',
  });
  assert.ok(!msg.toLowerCase().includes('hemoglobin'));
  assert.ok(!msg.toLowerCase().includes('diagnosis'));
  assert.ok(msg.toLowerCase().includes('privacy'));

  const url = buildWhatsAppShareUrl('9876543210', msg);
  assert.ok(url.startsWith('https://wa.me/919876543210?text='));
  assert.ok(decodeURIComponent(url).includes('LAB-9001'));
});
