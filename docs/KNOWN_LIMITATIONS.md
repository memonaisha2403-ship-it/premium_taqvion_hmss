# Known Limitations & Unverified Integrations — TAQVION HMS

This project is an engineering prototype / demonstration HMS running in the browser (`localStorage`) + Vite SPA. The following items are intentionally **NOT** certified, connected, or production-verified:

1. **ABDM Sandbox & Certification (`ABDM sandbox integration not yet completed`)**:
   - External NHA ABDM Milestone M1/M2/M3 APIs (HIP Care-Context linking `/v0.5/links/link/add-contexts`, HIE-CM Consent Artefacts, Health Information Transfer encryption, and ABHA OTP/Aadhaar KYC verification) are **UNVERIFIED** placeholders and are NOT integrated.
   - FHIR R4 Bundle export validates structural R4 shape locally; it is **NOT** validated against live NHA NRCES Terminology/Profile servers.
   - **No ABDM certification is claimed anywhere.**

2. **DPDP Legal Schedules & Statutory Timelines (`UNVERIFIED`)**:
   - Retention durations (OPD 5y, IPD 5y, MLC 10y, Billing/GST 8y, Paediatric until age 21), CERT-In 6-hour cyber incident guidance, and Data Protection Board (DPB) intimation notes are **configurable operational placeholders (`UNVERIFIED`)**. Institutional legal counsel and chartered accountants must verify exact statutory windows before clinical/production use.
   - Verifiable parental/guardian consent for minors (`<18y`) uses a demo demographic confirmation checkbox; live DigiLocker / Aadhaar e-Sign guardian verification is **NOT** integrated.

3. **Telemedicine Video Transport (`MOCK_WEBRTC_ROOM`)**:
   - The embedded video room uses a clearly labelled **`MOCK_WEBRTC_ROOM`** adapter (`src/telemedicine/provider.ts`). It does **NOT** establish live STUN/TURN media streams or store audio/video media.

4. **Early Warning Scoring & Clinical Sign-Off**:
   - NEWS2 scoring (`src/utils/news2.ts`) and drug-allergy/duplicate-therapy alerts require **formal hospital clinical governance sign-off** before any real patient care usage.

5. **Payment Gateways, GST e-Invoicing & Printing**:
   - Patient Portal UPI payments and OPD/IPD payment modes record local demo receipts only; no live NPCI/bank gateway, GSTN IRP e-Invoice API, or SMS/WhatsApp BSP webhook is connected.

6. **Local Browser Persistence & Encryption Key Scope**:
   - Data persists locally in browser `localStorage` (`taqvion_hms_db_v11`) rather than a multi-node backend database + KMS/HSM. The offline queue encrypts payloads at rest using `AES-GCM-256` derived per tenant (`src/utils/offlineCrypto.ts`), which protects against casual plaintext inspection of `localStorage` but does not substitute for server-side TLS + KMS-backed encryption at rest in production.

7. **Assistive AI (`UNVERIFIED` / Disabled by Default)**:
   - AI drafting features default to `disabled` per tenant and never auto-sign clinical documents; live `@google/genai` calls require a server-side proxy key (`GEMINI_API_KEY`) and fall back to safe local structured drafting templates when offline or unconfigured.
