# TAQVION Premium HMS — WhatsApp OTP, Telemedicine Video Consultation & Audit Report

## 1. Repository Audit Findings (Evidence-Based)

| # | Area | Inspected File(s) | Root Cause / Finding | Resolution |
|---|---|---|---|---|
| 1 | Patient OTP Authentication | `server-api.ts`, `src/api/patientOtpClient.ts`, `src/modules/auth/LoginPage.tsx` | Previously used SMS-only provider flow (`server/smsOtp.ts`) for Patient OTP login. | Added `server/whatsappOtp.ts` (`MetaCloudAPIProvider` primary, `MSG91WhatsAppProvider` alternative, `DevelopmentMockWhatsAppProvider` strictly disabled in production) and routed `/api/v1/auth/patient/send-otp`, `/resend-otp`, and `/verify-otp` through WhatsApp OTP with exact user-facing messages and `channel: 'whatsapp'`. |
| 2 | WhatsApp Webhook Security | `server-api.ts` (`POST /api/v1/webhooks/whatsapp`) | Webhook previously accepted unsigned POST payloads and only updated `whatsappLogs`, not OTP challenge delivery statuses. | Added `rawBody` capture for `/webhooks/whatsapp`, constant-time `X-Hub-Signature-256` HMAC-SHA256 verification via `verifyMetaWebhookSignature()` when `WHATSAPP_APP_SECRET` (or per-hospital `appSecret`) is configured, and synced delivery state into both `serverDb.whatsappLogs` and `serverOtpState.challenges`. |
| 3 | Cross-Patient Data Isolation | `src/api/telemedicine.ts` (`resolvePortalPatients`) | Contained a legacy fallback (`|| p.id === 'pat-arogya-1'` and `?? db.patients.find(...)`) that could expose another patient's record. | Removed all hardcoded/fallback lookups; strictly matches `session.userId === p.id` or tenant-scoped `linkedUser` mobile (last 10 digits). |
| 4 | Teleconsult Department Naming & Eligibility | `src/api/doctorDirectory.ts`, `src/api/telemedicine.ts`, `server-api.ts` (`/api/v1/public/hospitals/:hospitalId/doctors`) | Inconsistent naming (`Teleconsult`, `Video Consult`, etc.) and public doctors endpoint hardcoded `supportsOnline: true` without checking schedules. | Exported `CANONICAL_TELEMEDICINE_LABEL = 'Telemedicine / Video Consultation'`, `isTelemedicineDepartment()`, and `normalizeDepartmentLabel()`; public doctors endpoint now checks `teleconsultSchedules`/`doctorSchedules` and returns `canonicalServiceLabel`, `hasVideoSchedule`, `supportsOnline`, and `ineligibilityReason`. |
| 5 | Video Consultation Providers & Encryption | `server/videoProviders.ts`, `src/types/telemedicine.ts`, `src/modules/telemedicine/TelemedicineRoomModal.tsx` | Video meeting generation only supported Google Meet or external link fallback without unified provider abstraction, link encryption, or opaque join routes. | Implemented `VideoProvider` support for **Google Meet** (`createGoogleMeetEvent` / `cancelGoogleMeetEvent`), **Jitsi Meet** (unpredictable `taqvion-<32-hex>` room ID with recording disabled by default), and validated **Manual HTTPS links** (allowlist: Google Meet, Jitsi, Zoom, Daily, custom `JITSI_BASE_URL`, `ALLOWED_MEETING_DOMAINS`). Stored URLs encrypted with AES-256-GCM (`meetingUrlEncrypted`) and exposed opaque `/consult/join/:token` URLs. |
| 6 | Guest Join Route | `src/App.tsx` | Only `/guest-consult/:token` was routed. | Added `/consult/join/:token` route alias rendering `GuestConsultRoomPage` in both unauthenticated and authenticated route trees. |
| 7 | WhatsApp Notification Templates | `server-api.ts`, `src/types/integrations.ts`, `src/modules/admin/HospitalBrandingIntegrationsPage.tsx` | Limited template set for telemedicine lifecycle. | Expanded to 16 utility/authentication templates (`patient_otp`, `appointment_confirmation`, `video_consultation_confirmation`, `appointment_rescheduled`, `appointment_cancelled`, `appointment_reminder`, `doctor_delay`, `doctor_ready`, `join_teleconsultation`, `consultation_completed`, `followup_reminder`, `payment_confirmation`, `prescription_available`, `lab_report_available`, `guest_invite`, `guest_otp`) with zero sensitive medical details in message text. |
| 8 | Existing Staff / Founder Auth | `server-api.ts`, `src/modules/auth/LoginPage.tsx` | Existing branding, tabs, staff logins, and Founder protection. | Preserved intact; Founder remains locked from demo login and regression-tested. |

## 2. Required Production Environment Variables (Vercel / Server Only)

Do **not** prefix any secret with `VITE_`.

### A. Meta WhatsApp Business Cloud API (Primary)
- `WHATSAPP_OTP_PROVIDER=meta`
- `WHATSAPP_ACCESS_TOKEN=<permanent system user token>`
- `WHATSAPP_PHONE_NUMBER_ID=<Meta phone number ID>`
- `WHATSAPP_API_VERSION=v21.0`
- `WHATSAPP_OTP_TEMPLATE_NAME=taqvion_patient_otp` *(must be an approved Authentication template)*
- `WHATSAPP_OTP_TEMPLATE_LANG=en`
- `WHATSAPP_OTP_TEMPLATE_HAS_BUTTON=false` *(set `true` if template includes Copy Code URL button)*
- `WHATSAPP_WEBHOOK_VERIFY_TOKEN=<custom verify token matching Meta dashboard>`
- `WHATSAPP_APP_SECRET=<Meta App Secret for X-Hub-Signature-256 verification>`

### B. MSG91 WhatsApp Business API (Alternative)
- `WHATSAPP_OTP_PROVIDER=msg91_whatsapp`
- `MSG91_AUTH_KEY=<MSG91 auth key>`
- `MSG91_WHATSAPP_INTEGRATED_NUMBER=<countrycode+number, digits only>`
- `MSG91_WHATSAPP_OTP_TEMPLATE=<approved WhatsApp OTP template name>`
- `MSG91_WHATSAPP_NAMESPACE=<optional namespace>`

### C. OTP Security & Rate Limits
- `OTP_HASH_SECRET=<long random server secret>`
- `OTP_EXPIRY_SECONDS=300`
- `OTP_RESEND_COOLDOWN_SECONDS=60`
- `OTP_MAX_ATTEMPTS=5`
- `OTP_LOCKOUT_MINUTES=15`
- `OTP_DAILY_LIMIT=250`

### D. Video Consultation Providers
- `GOOGLE_CLIENT_ID=<OAuth client ID>` *(for Google Meet)*
- `GOOGLE_CLIENT_SECRET=<OAuth client secret>`
- `GOOGLE_REFRESH_TOKEN=<OAuth refresh token>`
- `GOOGLE_CALENDAR_ID=primary`
- `JITSI_BASE_URL=https://meet.jit.si` *(or self-hosted HTTPS Jitsi domain)*
- `ALLOWED_MEETING_DOMAINS=` *(optional comma-separated extra HTTPS domains)*

### E. Persistence
- `DATABASE_URL=<Neon / Vercel PostgreSQL connection string>`

## 3. Meta WhatsApp Authentication Template Setup

1. In Meta Business Manager → WhatsApp Manager → **Message Templates**, create an **Authentication** category template named `taqvion_patient_otp` (language: `en`).
2. Add the one-time passcode body variable (`{{1}}`) and optional expiry footer (5 minutes).
3. Wait for status **Approved** before enabling `WHATSAPP_OTP_PROVIDER=meta`.
4. Configure the Webhook Callback URL to `https://premium-taqvion-hmss.vercel.app/api/v1/webhooks/whatsapp`, subscribe to `messages`, and set the exact `WHATSAPP_WEBHOOK_VERIFY_TOKEN` and `WHATSAPP_APP_SECRET` values in Vercel.

## 4. Verification Note

- Automated unit and HTTP integration tests verify provider adapters (mocked HTTP responses), webhook HMAC verification, AES-256-GCM encryption, Jitsi opaque room generation, manual URL allowlisting, canonical department normalization, cross-patient isolation, OTP rate limits/lockout/concurrency, staff login regression, and Founder protection.
- **Live external delivery caveat**: Live WhatsApp OTP delivery to a real Indian mobile handset and live Google Calendar/Meet creation cannot be executed inside this sandbox because no live Meta/MSG91/Google production credentials are configured here. After setting the environment variables above on Vercel and redeploying, run one live handset test and one Google Meet creation test from Admin → Branding & Integrations.
