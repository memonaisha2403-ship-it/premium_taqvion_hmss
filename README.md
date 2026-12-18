# TAQVION HMS

Multi-hospital, multi-branch **Hospital Management System (HMS)** built for Indian hospitals by **TAQVION AI & TECHNOLOGY AGENCY** (`IST UTC+05:30` · `INR ₹`).

> **Regulatory & Certification Notice:**  
> This application includes ABDM-ready screens, FHIR R4 export, DPDP workflow tooling, and quality/accreditation checklists as operational tooling. **It is NOT ABDM-certified or DPDP-certified.** External sandbox integrations, cryptographic HIE-CM signatures, payment gateways, and statutory legal advice endpoints are marked **`UNVERIFIED`** and require institutional verification prior to production deployment.

---

## Core Modules Implemented (Steps 1 – 10)

1. **Multi-Tenant Foundation & Governance**: Multi-hospital/branch tenant isolation, 15-role RBAC + role switcher, 15-minute idle session auto-lock, gap-free per-branch financial-year numbering, Break-Glass emergency cross-branch audit, immutable append-only Audit Trail.
2. **Patients & OPD**: Phonetic + ABHA duplicate detection, demographic & consent capture, Patient 360, maker–checker patient merge with 30-day undo, doctor schedule builder, slot capacity/overbook/waitlist, OPD priority queue, TV waiting-room board, OPD reports.
3. **Clinical EMR & E-Prescription**: Doctor Workbench, SOAP notes, 9 admin-editable specialty templates, 300+ ICD-10 search, allergy/duplicate-therapy alerts with override reasons, clinical orders (1 idempotent charge per order), drug search, multilingual Rx print (`en`/`hi`/`gu`) with signature + QR, public zero-PHI Rx verification page.
4. **Laboratory (LIS), Pharmacy & Central Store**: Parameterized test catalogue (age/sex/critical ranges), accession barcodes, technician verify + separate pathologist validate, critical read-back timer, versioned corrected reports, Levey-Jennings QC charts, Schedule H/H1/X & narcotic register, FEFO pharmacy dispensing against signed Rx, Central Store PO -> GRN -> stock & indents.
5. **Billing, Revenue Cycle & Insurance/TPA**: Single-source idempotent Charge Engine, OPD/Pharmacy/Lab/IPD interim & final bills, GST calculation, credit-note-only cancellation, split payments, threshold discount & maker–checker refund approvals, cashier day-end closing, pre-discharge audit leak detector, TPA policies/pre-auth/claims/ageing.
6. **IPD & Nursing**: Live bed board (`available`, `occupied`, `reserved`, `cleaning`, `maintenance`, `blocked`), admission orders, doctor rounds, vitals & I&O charts, MAR with high-risk double-check, SBAR handovers, Braden/Morse risk scores, daily tariff accrual, Discharge-Readiness Clearance Board, discharge summary + take-home Rx.
7. **Emergency, ICU, OT & Radiology**: Rapid ER (unknown-patient + merge), 5-level triage, MLC flag, ICU flowsheet with **NEWS2** early-warning scoring + escalation timer, OT room/surgeon/anaesthetist/equipment conflict checks, WHO surgical safety checklist (`time-out` gate), implants posting to stock & billing once, Radiology modality scheduling & critical-value report workflow.
8. **Support Departments**: Blood Bank (crossmatch-gated issue, expiry block, reactions), CSSD (cycle pass gate & batch recall), Dietary (allergy & NPO conflict checks), Housekeeping (bed-turnaround gate & BMW log), Biomedical Equipment (overdue calibration alerts), Ambulance, Mortuary, Infection Control (HAI + outbreak detection), Quality Tooling, Grievance SLA tracking, HR/Payroll (licence-expiry scheduling block).
9. **Patient Portal (PWA), Owner Analytics, Data Quality & Assistive AI**: Mobile-first PWA with demo OTP login, family guardian consent, 15 Owner KPIs with numerator/denominator definitions, Data Quality monitor, assistive-only AI workbench (zero auto-sign), **Telemedicine Video Consultation** (pre-consult consent, doctor identity confirmation, provider-abstracted room, in-call chat & file share).
10. **Compliance Readiness & Hardening**: ABDM-ready screens (`ABDM sandbox integration not yet completed`), FHIR R4 JSON Bundle export & structural validator, multilingual DPDP notices (`en`/`hi`/`gu`), principal access/correction/erasure workflows with legal-retention exceptions, breach log export, minor guardian consent, AES-GCM encrypted offline OPD & billing queue with idempotent replay & conflict resolution, full tenant CSV/JSON export, CSP, log scrubber, WCAG 2.1 AA fixes, route code-splitting, and virtualised high-volume lists.

---

## Quick Start

```bash
npm install
npm run dev      # Starts Vite dev server on http://localhost:3000
npm run lint     # TypeScript strict check (tsc --noEmit)
npm run build    # Production bundle + PWA build into dist/
npm test         # Runs all automated Node/TSX verification suites
```

## Demo Login Accounts

All seeded accounts share the demo password `demo123` (visible on the login screen):

- **Platform Super Admin**: `superadmin@taqvion.ai`
- **Hospital Owner (Arogya)**: `owner@arogyacare.in`
- **Hospital Admin**: `admin@arogyacare.in`
- **Doctor (General Medicine)**: `doctor@arogyacare.in`
- **Junior Resident**: `resident@arogyacare.in`
- **Reception**: `reception@arogyacare.in`
- **Lab Tech / Pathologist**: `labtech@arogyacare.in` / `pathologist@arogyacare.in`
- **Pharmacist / Store**: `pharmacy@arogyacare.in` / `store@arogyacare.in`
- **Billing / TPA Desk**: `billing@arogyacare.in` / `tpa@arogyacare.in`
- **Nurse**: `nurse@arogyacare.in`
- **Patient Portal (Demo OTP mobile)**: `9825099001` (or `patient@arogyacare.in`)

---

## Documentation Index

- [System Architecture](docs/ARCHITECTURE.md)
- [Role & Permission Matrix](docs/ROLE_PERMISSION_MATRIX.md)
- [User Guide](docs/USER_GUIDE.md)
- [Known Limitations & Unverified Integrations](docs/KNOWN_LIMITATIONS.md)
- [Automated Test Report](docs/TEST_REPORT.md)
