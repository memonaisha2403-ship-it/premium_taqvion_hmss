# Architecture — TAQVION HMS

## 1. High-Level Stack
- **Frontend**: React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + React Router v7 (`React.lazy` route code-splitting + `<Suspense>`).
- **State & Persistence**: Zustand session store (`useAuthStore`) + tenant-scoped local database store (`src/api/store.ts`, `schemaVersion: 11`) backed by pluggable `StorageAdapter` (`localStorage` in browser, `createMemoryStorageAdapter()` in headless Node tests).
- **PWA & Offline**: `vite-plugin-pwa` manifest & Workbox precache + encrypted `offlineSyncQueue` (`src/utils/offlineCrypto.ts`) using Web Crypto `AES-GCM-256` with tenant-scoped derived key.
- **Visualisations & QR**: `recharts` for clinical/analytics/Levey-Jennings charts; `qrcode` for Rx, Lab report, and verification tokens.

## 2. Directory Structure
```text
src/
├── ai/                 # Assistive-only AI provider abstraction & draft workflows
├── api/                # Domain APIs (auth, guard, patients, opd, emr, lis, pharmacy, store, billing, insurance, ipd, erIcu, otRadiology, supportClinical, supportOps, hrPayroll, patientPortal, analytics, dataQuality, telemedicine, compliance)
├── components/
│   ├── layout/         # AppShell (skip-link, idle lock), Sidebar, TopBar, GlobalPatientSearch, OfflineIndicator
│   └── ui/             # Button, DataTable (virtualized >35 rows), VirtualizedList, Modal, Drawer, PrintPreview, StatusChip
├── i18n/               # English, Hindi, Gujarati UI dictionary
├── modules/            # Feature route pages organized by domain (lazy-loaded in App.tsx)
├── store/              # Zustand auth & toast stores
├── telemedicine/       # Provider-abstracted video consultation room (MOCK_WEBRTC_ROOM clearly labelled)
├── types/              # Strict TypeScript domain contracts
└── utils/              # Validation, IST/INR format, CSV, FHIR R4, offlineCrypto, logScrubber, NEWS2, phonetic match
```

## 3. Security, Tenant Isolation & Governance Boundaries
- **Tenant & Branch Guard (`src/api/guard.ts`)**: Every API method calls `requirePermission(db, session, permissionCode, resource)` and filters/asserts `record.tenantId === session.tenantId`. Cross-tenant access throws `TenantIsolationError` and records an `access_denied` audit event.
- **Maker–Checker & Immutability**:
  - Financial invoices cannot be edited/deleted after issuance; cancellation requires a `CreditNote`.
  - Released lab reports cannot be overwritten; corrections generate a versioned amendment linked to the superseded version.
  - Patient merges, discounts above threshold, refunds, and DPDP legal-retention overrides enforce explicit approval roles.
- **PHI Protection in Logs & Offline Queue**:
  - `src/utils/logScrubber.ts` scrubs patient names, 10-digit Indian mobiles, ABHA numbers/addresses, masked IDs, emails, and clinical notes before emitting structured logs.
  - `src/utils/offlineCrypto.ts` encrypts queued offline OPD/billing payloads before storage.
- **CSP & Session Hardening**:
  - `<meta http-equiv="Content-Security-Policy">` configured in `index.html`; zero `eval()`, `new Function()`, or `dangerouslySetInnerHTML` sinks.
  - 15-minute idle timeout (`useIdleTimeout`) locks active sessions automatically.

## 4. Accessibility & Performance
- **WCAG 2.1 AA**: Skip-to-main-content link, `<main id="main-content">` landmark, `scope="col"` & `aria-sort` on table headers, accessible labels on search/menu controls, keyboard focus rings (`.hms-focus` using `#12D9FF`).
- **Performance**: Route-level code-splitting via `React.lazy` in `src/App.tsx` and windowed virtualisation in `DataTable` and `VirtualizedList`.
