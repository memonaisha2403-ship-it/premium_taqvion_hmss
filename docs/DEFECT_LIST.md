# Defect List & Remediation Register — TAQVION HMS

Verified during **Step 11 (Full-System QA & Release Package)**.
All **Critical (3)** and **High (5)** defects identified during code & security auditing have been **fixed and covered by regression tests** (`tests/step11_qa_release.test.ts`, 66/66 passing). Remaining **Medium** and **Low** items reflect intentional prototype boundaries documented for backend/production cutover.

---

## Severity Summary

| Severity | Total Found | Fixed | Open / Documented Scope | Gate Status |
|---|---:|---:|---:|---|
| **Critical** | 3 | 3 | 0 | **100% Fixed** |
| **High** | 5 | 5 | 0 | **100% Fixed** |
| **Medium** | 3 | 0 | 3 (Prototype architecture) | Documented in `KNOWN_LIMITATIONS.md` |
| **Low** | 2 | 0 | 2 (Unverified defaults / mocks) | Documented in `KNOWN_LIMITATIONS.md` |

---

## Critical Defects (All Fixed)

### CRIT-01 — Cross-Tenant Ownership Validation Gaps on Secondary Foreign Keys
- **Status**: **FIXED**
- **Affected Files**: `src/api/hospitalAdmin.ts`, `src/api/services.ts`, `src/api/erIcu.ts`, `src/api/otRadiology.ts`, `src/api/emr.ts`, `src/api/orders.ts`, `src/api/rx.ts`, `src/api/supportClinical.ts`, `src/api/supportOps.ts`, `src/api/hrPayroll.ts`, `src/api/analytics.ts`, `src/api/billing.ts`, `src/api/pharmacy.ts`
- **Description**: Several create/update mutations checked `session` permission but trusted secondary reference IDs (`hospitalId`, `branchId`, `departmentId`, `allowedBranchIds`, `roleIds`, `attendingDoctorId`, `cosignerDoctorId`, `surgeonId`, `anaesthetistId`, `nurseIds`, `admissionId`, `patientId`, `billId`, `unitId`, `scheduleId`, `leaveId`, `runId`, `ownerId`) without enforcing `assertTenantScope(...)` against the referenced record's `tenantId` (or room's branch `tenantId` in `OtRoom`).
- **Fix Applied**: Enforced `assertTenantScope(db, session, target.tenantId, ...)` across every referenced parent/target entity before persisting state changes. In `otApi.bookSurgery`, resolved `otRoom.branchId -> db.branches` to validate tenant ownership cleanly.
- **Verification**: `Step 11.2` in `tests/step11_qa_release.test.ts` verifies `TenantIsolationError` across all core and remediated endpoints.

### CRIT-02 — Pharmacy Duplicate & Over-Return Vulnerability (`processReturn`)
- **Status**: **FIXED**
- **Affected File**: `src/api/pharmacy.ts` (`processReturn`)
- **Description**: `processReturn` allowed repeated returns against the same `PharmacyDispense` record (`disp.status === 'returned'` was not blocked and prior cumulative returns per `batchId` were not subtracted from `returnableQty`), potentially inflating inventory balances and refund credits.
- **Fix Applied**: Blocked returns when `disp.status === 'returned'`; computed prior returned quantities per `(dispenseId, drugId, batchId)` across `db.pharmacyReturns`; rejected requests exceeding remaining returnable quantity; and marked `disp.status = 'returned'` only after all dispensed quantities have been returned.
- **Verification**: `Step 11.4` verifies duplicate return rejection and cumulative partial-return bounds.

### CRIT-03 — Approved Discount Request Binding & Single-Use Enforcement (`createBill`)
- **Status**: **FIXED**
- **Affected File**: `src/api/billing.ts` (`createBill`, `requestDiscount`, `requestRefund`)
- **Description**: Passing `approvedDiscountRequestId` in `createBill` did not strictly verify that the approved `DiscountRequest` belonged to the same tenant and patient, had not already been consumed (`!appliedToBillId`), and capped the applied `discountPaise` to `req.requestedDiscountPaise`.
- **Fix Applied**: Bound `approvedDiscountRequestId` to `r.tenantId === session.tenantId`, `r.patientId === patient.id`, `r.status === 'approved'`, `!r.appliedToBillId`, and `requestedDiscount <= req.requestedDiscountPaise`, then stamped `appliedToBillId` atomically on bill creation.
- **Verification**: `Step 11.4` verifies cross-patient rejection, cap-exceeding rejection, and single-use replay prevention.

---

## High Defects (All Fixed)

### HIGH-01 — Bed Double-Assignment & Missing Turnaround Hook on Direct Bed Status Update
- **Status**: **FIXED**
- **Affected File**: `src/api/hospitalAdmin.ts` (`updateBedStatus`)
- **Description**: Admin `updateBedStatus` could toggle a bed status even when an active IPD admission (`status !== 'discharged'`) occupied that bed, and setting status to `'cleaning'` from the Admin panel bypassed housekeeping turnaround task creation.
- **Fix Applied**: Blocked `hospitalAdminApi.updateBedStatus` whenever an active admission occupies the bed, and invoked `enqueueBedTurnaroundTask` when marking an empty bed as `'cleaning'`.
- **Verification**: `Step 11.4` verifies bed double-assignment and active-occupancy lock protections.

### HIGH-02 — Cross-Tenant Branch Fallback Risk in `allocateNumber`
- **Status**: **FIXED**
- **Affected File**: `src/api/store.ts` (`allocateNumber`)
- **Description**: When no branch-specific numbering config matched `(tenantId, branchId, entityType)`, the fallback branch lookup did not explicitly scope `b.tenantId === tenantId && b.deletedAt === null`.
- **Fix Applied**: Restricted fallback branch resolution strictly to `b.tenantId === tenantId && b.deletedAt === null`.
- **Verification**: `Step 11.4` verifies gap-free per-branch/per-FY numbering across tenants without sequence collision.

### HIGH-03 — Incomplete Record Migration on Unknown ER Patient Merge & Post-Disposition Edit Gap
- **Status**: **FIXED**
- **Affected File**: `src/api/erIcu.ts` (`mergeUnknownPatient`, `updateTriageAndBay`)
- **Description**: Merging an unknown ER patient to a registered UHID updated ER encounters but omitted linked `billingDocuments`, `paymentRecords`, `radOrders`, `labWorkOrders`, `clinicalOrders`, `vitals`, and `consents`. Additionally, `updateTriageAndBay` lacked a guard blocking updates after `status === 'disposed'`.
- **Fix Applied**: Extended `mergeUnknownPatient` to re-point all downstream clinical, diagnostic, consent, and billing entities to the surviving UHID and blocked `updateTriageAndBay` once `status === 'disposed'`.
- **Verification**: Covered by `tests/step7_er_icu_ot_rad.test.ts` and `tests/step11_qa_release.test.ts`.

### HIGH-04 — OT Consumable Expired Batch Allocation & Invalid Radiology Report Version Transitions
- **Status**: **FIXED**
- **Affected File**: `src/api/otRadiology.ts` (`otApi.postImplantAndConsumables`, `radiologyApi.saveReportVersion`)
- **Description**: OT implant/consumable stock deduction did not exclude expired batches (`sb.expiryDate > today`), and `saveReportVersion` allowed saving report versions on `'cancelled'` radiology orders, downgrading `'final'` reports back to `'preliminary'`, or attaching an `'addendum'` prior to `'final'`.
- **Fix Applied**: Filtered eligible stock batches by `sb.expiryDate > today` and enforced order-status guards (`cancelled` blocked, `final -> preliminary` downgrade blocked, `addendum` allowed only after `final`).
- **Verification**: `Step 7.4` & `Step 7.5` pass; OT implant charges remain idempotent (`sourceRef`).

### HIGH-05 — Negative/Zero PO Quantity and Negative Unit Cost Allowed in Central Store PO Creation
- **Status**: **FIXED**
- **Affected File**: `src/api/centralStore.ts` (`createPurchaseOrder`)
- **Description**: Purchase Order creation did not validate `qtyOrdered > 0` or `unitCostPaise >= 0`, allowing malformed PO totals.
- **Fix Applied**: Enforced `ln.qtyOrdered <= 0` and `ln.unitCostPaise < 0` validation errors prior to PO creation.
- **Verification**: Confirmed via `npm test` (`tests/step4_lis_pharm_store.test.ts` & `tests/step11_qa_release.test.ts`).

---

## Medium Items (Documented Prototype Scope — Backend Cutover Required)

### MED-01 — Browser `localStorage` Persistence Instead of Server ACID Transactions
- **Category**: Architecture / Concurrency (`src/api/store.ts`)
- **Details**: All state lives in browser `localStorage` (`taqvion_hms_db_v11`) with single-browser `BroadcastChannel` tab sync. True multi-station concurrency (e.g., concurrent pharmacy FEFO allocation or gap-free GST invoice sequences across terminals) requires PostgreSQL row-level locks (`SELECT ... FOR UPDATE`) behind Django REST Framework (`docs/MIGRATION_TO_BACKEND.md`).

### MED-02 — Mock Video Consultation Transport (`MOCK_WEBRTC_ROOM`)
- **Category**: Telemedicine (`src/telemedicine/provider.ts`)
- **Details**: In-room audio/video tiles use a clearly labelled `MOCK_WEBRTC_ROOM` adapter. Real peer-to-peer / SFU WebRTC media transport with STUN/TURN relays is not connected in the static browser demo.

### MED-03 — Client-Side Demo Credentials, OTP Challenge & UPI Placeholder
- **Category**: Auth & Payments (`src/api/auth.ts`, `src/api/patientPortal.ts`, `src/api/billing.ts`)
- **Details**: Staff demo login uses seeded demo accounts (`demo123`), Patient Portal login exposes an in-app demo OTP challenge (`demoOtpCode`), and portal UPI bills issue local demo receipts without a live payment gateway webhook or OIDC/JWT issuer.

---

## Low Items (Documented Placeholders / Unverified External Rules)

### LOW-01 — Assistive AI Uses Local Structured Draft Provider by Default
- **Category**: AI Assistant (`src/ai/provider.ts`)
- **Details**: Uses `MockAssistiveAiProvider` (`isMockProvider: true`) when no server-side `GEMINI_API_KEY` proxy is configured. AI features are toggleable per tenant and never auto-sign clinical documents.

### LOW-02 — External Regulatory, Tariff & ABDM Parameters Marked `UNVERIFIED`
- **Category**: Compliance & Schemes (`src/api/insurance.ts`, `src/api/compliance.ts`)
- **Details**: ABDM M1/M2/M3 sandbox APIs are not connected (`ABDM sandbox integration not yet completed`), PM-JAY HBP tariff placeholders carry `[UNVERIFIED PLACEHOLDER]`, and DPDP statutory retention timelines / GST HSN defaults require formal institutional legal & CA verification prior to hospital deployment.
