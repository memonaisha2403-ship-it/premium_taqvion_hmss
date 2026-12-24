# Patient Portal OTP Authentication — Audit Report

## 1. Executive Summary
The live **Patient OTP Login** on TAQVION Premium HMS generated a **hardcoded local demo OTP (`482910`) inside browser JavaScript** and never contacted a backend API or SMS gateway. This audit documents every root cause discovered, the exact code defects, security vulnerabilities remediated, and remaining deployment steps required for real SMS delivery to Indian mobile handsets.

## 2. Root Cause Audit Table

| File | Function / Section | Existing Behavior | Root Cause | Fix Applied |
| --- | --- | --- | --- | --- |
| `src/modules/auth/LoginPage.tsx` | `handleRequestOtp`, `handleVerifyOtp`, `authMode === 'patient_otp'` | Called `api.patientPortal.requestDemoOtp()` and `loginPatientOtp()` synchronously in browser; rendered `"One-time code generated for [Name] (UHID)."` | Zero network calls to backend; pre-verification patient PII disclosure; single plain input | Upgraded ONLY the Patient OTP tab to call async backend endpoints via `useAuthStore` + `patientOtpClient`, `+91` validation, 6-box accessible OTP input, 60s resend & expiry timers, Edit mobile number, and post-OTP multi-patient profile picker |
| `src/api/patientPortal.ts` | `requestDemoOtp`, `verifyDemoOtpLogin` | Hardcoded `otpCode = '482910'`; stored plaintext OTP in browser `localStorage` (`db.otpChallenges`); 10-min expiry; no attempt limit/lockout | Client-side mock auth with zero SMS delivery, zero brute-force protection, and unsigned session creation | Marked `@deprecated` and guarded to throw immediately in production builds (`import.meta.env.PROD` / `NODE_ENV=production`) while keeping legacy unit tests working |
| `src/api/patientPortal.ts` | `resolveFamilyPatients` | Contained hardcoded `\|\| p.id === 'pat-arogya-1'` and fallback `?? db.patients.find(...)` | **Critical cross-patient data exposure**: if no direct patient matched, returned the first patient in the tenant | Removed hardcoded ID and unrelated fallback; strictly matches `session.userId === p.id` or tenant-scoped `linkedUser` mobile (last 10 digits) |
| `server-api.ts` | Auth routes | Only had staff login/demo-login/founder-setup/public booking; zero `/api/v1/auth/patient/*` OTP routes or SMS providers | Missing server-side OTP architecture | Added `send-otp`, `resend-otp`, `verify-otp` (with signed single-use `selectionToken`), `session`, `logout`, and HMAC-verified `POST /api/v1/webhooks/sms/delivery` |
| `server-api.ts` | `extractAuthClaims`, `GET /api/v1/state/snapshot`, `POST /api/v1/state/sync` | Rejected tokens whose `sub` was not in `serverDb.users`; allowed synced DB writes | Patient portal sessions could not authenticate server-side or enforce read-only filtered snapshots | Added `kind: 'patient_otp'` validation against live non-deleted/non-merged `serverDb.patients`, `subjectId = patient.id`, filtered `filterDbForPatientSession()`, and `403` block on `POST /api/v1/state/sync` |
| `server/smsOtp.ts` | New module | Did not exist | No configurable SMS provider abstraction or cryptographic OTP controls | Built `MSG91Provider` (primary), `Fast2SMSProvider`, `TwilioVerifyProvider`, production-blocked `DevelopmentMockProvider`, CSPRNG OTP, HMAC-SHA256 hashing, timing-safe compare, rate limiting, and allowlisted `safeOtpLog()` |
| `server/pgStore.ts` | `PgStateBundle`, `loadPgBundle`, `savePgEntries` | Persisted `db`, `creds`, `meta`, `integrations` only | Serverless cold starts would lose OTP challenges, lockouts, and rate limits | Added `'otp_state'` key in existing `taqvion_hms_kv` table |
| `src/api/cloudSync.ts` | `flushMutationQueue`, `startAuthenticatedCloudSync` | Retried HTTP `403` infinitely and pushed stale local queue on login | Read-only patient sessions could trigger retry loops | Handled `403` gracefully without retrying and added `forceOverwrite` option on patient login snapshot pull |
| `src/store/useAuthStore.ts` | `useAuthStore` | Only had synchronous `loginPatientOtp()` calling local demo OTP | No async OTP store methods or patient logout route | Added `sendPatientOtpAsync`, `resendPatientOtpAsync`, `verifyPatientOtpAsync`, `selectPatientProfileAsync`, and routed patient logout to `/api/v1/auth/patient/logout` |

## 3. Repository Audit Checklist Answers (Key Findings)
1. **Frontend framework:** React + Vite + TypeScript + Tailwind SPA (`src/`).
2. **Backend runtime:** Express in `server-api.ts` (`server.ts` in dev, `api/index.ts` → `api/_server.mjs` on Vercel).
3. **Database / Persistence:** Optional Neon/Vercel PostgreSQL KV store (`taqvion_hms_kv` via `server/pgStore.ts`), with local JSON fallback in `.data/` (or `/tmp/taqvion-data` on Vercel when `DATABASE_URL` is unset).
4. **Unused alternate backend:** `backend/` contains a Django REST app (`backend/apps/core/urls.py`) with no OTP routes; not active unless `DJANGO_BACKEND_URL` is set.
5. **Previous OTP flow:** 100% client-side in `LoginPage.tsx` + `src/api/patientPortal.ts` using hardcoded `'482910'`.
6. **Pre-existing SMS integrations:** None for OTP (only WhatsApp Cloud API existed for appointment notifications).
7. **Shared/duplicate mobile numbers:** Live seed data contains shared mobile numbers (e.g., `9825099001` shared across adult + dependent/minor records), now handled safely via post-OTP signed `selectionToken` profile selection.
8. **CORS / Security headers:** Restricted CORS allowlist added using `FRONTEND_URL` + `APP_URL` (no wildcard `*` on authenticated routes).
9. **Webhook security:** `POST /api/v1/webhooks/sms/delivery` validates HMAC-SHA256 over raw body via `SMS_WEBHOOK_SECRET` before updating `deliveryStatus`.
10. **Sensitive data stripping:** `sanitizeDbForClient()` and `filterDbForPatientSession()` strip `otpChallenges: []`; `safeOtpLog()` only accepts allowlisted non-sensitive metadata keys.

## 4. Security Issues Found & Fixed
- **Fake client-side OTP (`482910`)** → Replaced with CSPRNG server-side OTP + HMAC-SHA256 storage + timing-safe comparison.
- **Pre-verification patient enumeration (`patientName` / `uhid`)** → Removed; uniform `"OTP has been sent to your registered mobile number."` message returned for both registered and unregistered numbers (decoy challenge without sending SMS).
- **Cross-patient data exposure in `resolveFamilyPatients()`** → Removed hardcoded `'pat-arogya-1'` and first-tenant-patient fallback.
- **Brute-force & SMS bombing** → Added 5-attempt lockout (15 min), 60s resend cooldown, per-mobile window, per-IP window, and global daily SMS limit.
- **Concurrent OTP replay race condition** → Atomic `'consuming'` status lock + one-time consumption + single-use `selectionToken`.
- **Patient impersonating linked staff ID** → Bound `patient_otp` token `subjectId` strictly to `patient.id`.
- **Unauthorized server sync writes** → `POST /api/v1/state/sync` returns HTTP `403` for `patient_otp` sessions.
- **Production mock leakage** → `DevelopmentMockProvider` and `setTestSmsProvider()` throw/return `null` when `NODE_ENV=production` or `VERCEL_ENV=production`; legacy demo methods throw in Vite production builds.

## 5. Remaining Limitations & Deployment Requirements
- **Live SMS credentials required:** Real SMS delivery to Indian handsets requires configuring `MSG91` (with approved TRAI DLT template), `Fast2SMS`, or `Twilio Verify` environment variables on the backend (Vercel Production).
- **PostgreSQL recommended:** Connect `DATABASE_URL` (Neon Postgres) so `'otp_state'` persists across Vercel serverless cold starts.
- **Manual handset test pending:** Automated tests verify all API, provider adapter (mocked `fetch`), webhook, isolation, and security behaviors without sending real SMS; end-to-end physical mobile verification must be run after deploying with live provider keys.
