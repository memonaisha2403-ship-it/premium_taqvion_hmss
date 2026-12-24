# Patient Portal Real SMS OTP Setup Guide — TAQVION Premium HMS

## 1. The Existing Problem
Previously, clicking **Send OTP** on the Patient OTP Login tab displayed:
`"One-time code generated for [Patient Name]"` and showed a 6-digit OTP box, **without sending any SMS** to the patient's mobile phone.

## 2. Confirmed Root Cause
- `src/modules/auth/LoginPage.tsx` called `api.patientPortal.requestDemoOtp()` and `api.patientPortal.verifyDemoOtpLogin()` directly inside the browser.
- `src/api/patientPortal.ts` hardcoded `const otpCode = '482910'`, stored the plaintext code in browser `localStorage`, and verified it client-side with zero backend API calls or SMS gateway integration.
- No server-side `/api/v1/auth/patient/*` OTP routes or SMS providers existed in `server-api.ts`.

## 3. Old Flow vs New Flow
| Aspect | Old (Broken Demo) | New (Production SMS OTP) |
| --- | --- | --- |
| OTP Generation | Hardcoded `'482910'` in browser JS | Server-side `crypto.randomInt(100000, 1000000)` (or Twilio Verify) |
| SMS Delivery | None | Configurable backend provider: MSG91 (primary), Fast2SMS, Twilio Verify |
| Storage | Plaintext in browser `localStorage` | HMAC-SHA256 hash in server `otp_state` (PostgreSQL KV or `.data/`) |
| Pre-verification PII | Exposed patient name & UHID before OTP | Never exposed; uniform anti-enumeration message |
| Attempt Limits & Lockout | None | Max 5 attempts, 15-min lockout, 60s resend cooldown, IP/mobile/daily limits |
| Multi-patient Mobile | Returned first/hardcoded record | Signed single-use `selectionToken` + profile picker after OTP verification |
| Session | Unsigned client object | Signed server JWT (`kind: 'patient_otp'`), revocable on logout |
| Portal Data Sync | Full client DB | Strictly filtered snapshot (`GET /api/v1/state/snapshot`), read-only (`POST /api/v1/state/sync` → `403`) |

## 4. Provider Setup (India — DLT Compliant)

### Option A: MSG91 (Recommended Primary Provider)
1. Create an account at MSG91 and complete **TRAI DLT** entity, header/sender ID, and OTP SMS template registration (required for commercial Indian SMS delivery).
2. Create an OTP template in MSG91 with your approved DLT Template ID and generate an **Auth Key**.
3. Set backend environment variables:
   - `SMS_PROVIDER=msg91`
   - `MSG91_AUTH_KEY=<your-auth-key>`
   - `MSG91_TEMPLATE_ID=<your-dlt-template-id>`
   - `MSG91_SENDER_ID=<your-6-char-sender-id>` (optional if bound to template)

### Option B: Fast2SMS
1. Register on Fast2SMS and obtain your API Key (for India production DLT traffic, register your sender ID & template and set `FAST2SMS_ROUTE=dlt`).
2. Set backend environment variables:
   - `SMS_PROVIDER=fast2sms`
   - `FAST2SMS_API_KEY=<your-api-key>`
   - `FAST2SMS_ROUTE=otp` (or `dlt`)
   - `FAST2SMS_SENDER_ID=<sender-id>` (required for `dlt`)
   - `FAST2SMS_TEMPLATE_ID=<template-id>` (required for `dlt`)

### Option C: Twilio Verify (Provider-Managed OTP)
1. Create a Twilio Verify Service in the Twilio Console (Twilio handles OTP generation, SMS dispatch, and verification).
2. Set backend environment variables:
   - `SMS_PROVIDER=twilio`
   - `TWILIO_ACCOUNT_SID=<account-sid>`
   - `TWILIO_AUTH_TOKEN=<auth-token>`
   - `TWILIO_VERIFY_SERVICE_SID=<verify-service-sid>`

> **Note:** Delivery acceptance by a provider (`accepted_by_provider`) is tracked separately from final handset delivery (`delivered`), which is updated via the signed webhook `POST /api/v1/webhooks/sms/delivery` using HMAC-SHA256 (`x-sms-signature` verified with `SMS_WEBHOOK_SECRET`).

## 5. Environment Variables (Backend / Vercel Only)
**Never prefix SMS secrets with `VITE_`.** All variables below are server-only:

| Variable | Purpose | Required When |
| --- | --- | --- |
| `SMS_PROVIDER` | `msg91`, `fast2sms`, `twilio`, or `mock` (dev/test only) | Always |
| `MSG91_AUTH_KEY` | MSG91 API auth key | `SMS_PROVIDER=msg91` |
| `MSG91_TEMPLATE_ID` | MSG91 approved OTP template ID | `SMS_PROVIDER=msg91` |
| `MSG91_SENDER_ID` | Approved 6-char sender ID | Optional |
| `FAST2SMS_API_KEY` | Fast2SMS API key | `SMS_PROVIDER=fast2sms` |
| `FAST2SMS_ROUTE` | `otp` or `dlt` | `SMS_PROVIDER=fast2sms` |
| `FAST2SMS_SENDER_ID` | DLT sender ID | `FAST2SMS_ROUTE=dlt` |
| `FAST2SMS_TEMPLATE_ID` | DLT template ID | `FAST2SMS_ROUTE=dlt` |
| `TWILIO_ACCOUNT_SID` | Twilio Account SID | `SMS_PROVIDER=twilio` |
| `TWILIO_AUTH_TOKEN` | Twilio Auth Token | `SMS_PROVIDER=twilio` |
| `TWILIO_VERIFY_SERVICE_SID` | Twilio Verify Service SID | `SMS_PROVIDER=twilio` |
| `OTP_HASH_SECRET` | Strong random secret for HMAC OTP hashing | Strongly recommended in prod |
| `OTP_EXPIRY_SECONDS` | Challenge expiry (default `300`) | Optional |
| `OTP_RESEND_COOLDOWN_SECONDS` | Resend cooldown (default `60`) | Optional |
| `OTP_MAX_ATTEMPTS` | Max failed tries before lockout (default `5`) | Optional |
| `OTP_LOCKOUT_MINUTES` | Lockout duration in minutes (default `15`) | Optional |
| `OTP_DAILY_SMS_LIMIT` | Global daily SMS cap (default `200`) | Optional |
| `SMS_WEBHOOK_SECRET` | HMAC-SHA256 secret for delivery webhook | When webhooks enabled |
| `DATABASE_URL` | Neon/Vercel Postgres URL for persistent `otp_state` | Required on Vercel serverless |
| `FRONTEND_URL` | Comma-separated allowed CORS origins | Cross-origin deployments |
| `BACKEND_URL` | Backend base URL reference | Optional |

## 6. Switching Development vs Production
- **Local dev / automated tests:** Set `SMS_PROVIDER=mock` with `NODE_ENV=development` or `test`. `DevelopmentMockProvider` records OTPs in memory for testing without sending SMS.
- **Production (`NODE_ENV=production` or `VERCEL_ENV=production`):** `DevelopmentMockProvider` is **hard-blocked**. If no real provider credentials are configured, `/api/v1/auth/patient/send-otp` returns HTTP `503` with `"SMS service is currently unavailable. Please contact the hospital."`.

## 7. Vercel & PostgreSQL Persistence
1. Ensure **Vercel Storage → Neon Postgres** is connected (`DATABASE_URL` set).
2. OTP challenges, attempt counters, lockouts, and rate limits persist under key `'otp_state'` in the existing `taqvion_hms_kv` table so verification works seamlessly across serverless cold starts and multiple instances.
3. Add the chosen provider's environment variables under **Vercel → Project Settings → Environment Variables → Production**, then redeploy.

## 8. Real Mobile Testing Checklist
1. Deploy with valid DLT-approved provider credentials and `DATABASE_URL`.
2. Open `/login` → **Patient OTP**.
3. Enter an authorized 10-digit Indian test mobile registered to a patient profile.
4. Click **Send OTP** and confirm:
   - UI shows `"OTP has been sent to your registered mobile number."` (no patient name/UHID or OTP displayed).
   - SMS arrives on the physical handset.
5. Enter an incorrect code → confirm `"The OTP entered is incorrect. Please try again."`.
6. Enter the real 6-digit SMS code → confirm `"Verification successful. Opening your Patient Portal."` (or profile picker if shared mobile).
7. Refresh and verify portal loads only the patient's own / family records.
8. Log out and confirm session is revoked.

## 9. Troubleshooting
- **`503 SMS service is currently unavailable...`:** Check `SMS_PROVIDER`, API key, template ID, and Vercel logs (safe metadata only — never OTPs).
- **SMS accepted by provider but not received on handset:** Check DLT template approval, sender header match, DND/scrubbing rules, and delivery webhook status.
- **`429 Too many attempts...`:** Wait for 60s resend cooldown or 15-minute lockout after 5 wrong attempts.
- **OTP fails across Vercel requests:** Confirm `DATABASE_URL` is configured so `'otp_state'` is stored in PostgreSQL instead of ephemeral `/tmp`.

## 10. Security Notes
- Never commit API keys, auth tokens, or `.env` files.
- Never display, return, or log plaintext OTPs, provider tokens, or HMAC hashes.
- Rotate `OTP_HASH_SECRET` or `JWT_SECRET` immediately if exposed.
- Keep `SMS_WEBHOOK_SECRET` unique and configured if enabling provider delivery callbacks.

## 11. Rollback Procedure
To temporarily disable Patient OTP SMS login without removing staff/doctor login, clear the provider credentials (or set `SMS_PROVIDER=none`) and redeploy. The endpoint will fail closed with HTTP `503` while all other HMS login modes remain unaffected.

## 12. Known Limitations
- **Real handset SMS delivery has not yet been tested live** in this sandbox because real MSG91/Fast2SMS/Twilio credentials and DLT-approved templates are not configured here.
- Existing `api.patientPortal.requestDemoOtp()` / `verifyDemoOtpLogin()` methods remain only for legacy non-production unit tests (`NODE_ENV !== 'production'` and `!import.meta.env.PROD`); they throw immediately in production builds.
