# User Guide — TAQVION HMS

## 1. Switching Tenants, Branches, Roles & Languages
- **Login**: Use the seeded quick-select demo accounts on `/login` (`demo123`), or switch to the **Patient Portal OTP** tab for patient mobile OTP demo login (`9825099001`).
- **Branch Switcher**: TopBar dropdown switches between permitted branches (e.g. `AHM — Ahmedabad` vs `SRT — Surat`).
- **Role Switcher**: Users with multiple roles (e.g. `Dr. Kavita Deshmukh` = Doctor + Hospital Admin; `Rajeshbhai Patel` = Owner + Admin) can switch active roles live from the user menu.
- **Languages**: Toggle English (`en`), Hindi (`hi`), or Gujarati (`gu`) from the TopBar globe menu.

## 2. Front Desk, OPD & Offline Resilience
- **Registration (`/patients`)**: Register walk-in/full patients with phonetic duplicate detection, ABHA fields, and multilingual consents.
- **OPD & Teleconsultation (`/opd/appointments`, `/telemedicine`)**: Book clinic or video visits, enforce treatment consent on arrival, monitor the priority queue, or launch the Waiting-Room TV Board (`/opd/waiting-board`).
- **Offline OPD & Billing Queue (`/governance/compliance` -> Offline Queue tab)**: When network is down (`Simulate Offline`), queue encrypted OPD check-ins, bookings, or cash payments locally; click **Replay Encrypted Queue** on reconnect to sync idempotently and resolve any server version conflicts (`Keep Server`, `Apply Local`, or `Discard`).

## 3. Clinical Care: EMR, Lab, Pharmacy, IPD, ER/ICU/OT
- **Doctor Workbench (`/emr/home`)**: Complete SOAP notes using specialty templates, search 300+ ICD-10 codes, place orders (creates 1 idempotent charge), prescribe with allergy/duplicate alerts, print multilingual Rx with QR, and verify authenticity at `/verify/rx/:token`.
- **LIS (`/lis`)**: Accession sample barcodes -> Technician verify -> Pathologist validate -> Release report (with critical-value read-back timer and versioned correction chain).
- **Pharmacy (`/pharmacy`)**: Dispense FEFO batches strictly against signed prescriptions; double-sign Schedule H1/X & narcotic registers.
- **IPD & Nursing (`/ipd`)**: Assign beds on the live bed board, record MAR + high-risk witness double-checks, SBAR handovers, and complete all 7 Discharge-Readiness Clearances before discharge.
- **ER / ICU / OT / Radiology (`/er`, `/icu`, `/ot`, `/radiology`)**: Record 5-level ER triage & MLC cases, compute NEWS2 escalation alerts in ICU, enforce WHO surgical safety time-out before theatre entry, and post OT implants once to stock & billing.

## 4. Billing, Insurance/TPA & Owner Analytics
- **Billing (`/billing`)**: Convert charges to gap-free GST bills, run Pre-Discharge Leak Audit before finalising IPD bills, issue Credit Notes (never silent edits), settle split payments, and lock Cashier Day-End Closing.
- **Owner KPIs (`/analytics/owner`)**: View 15 hospital KPIs (every metric displays numerator/denominator definitions) with permission-scoped drill-through and CSV/PDF export.

## 5. Compliance Readiness & DPDP (`/governance/compliance`)
- **ABDM Readiness (Not Certified)**: View ABHA counts, draft Care-Contexts, Consent Artefacts (`UNVERIFIED`), and generate/validate patient **FHIR R4 JSON Bundles**.
- **DPDP Tooling**: Inspect standalone purpose-specific notices (`en`/`hi`/`gu`), submit & process Access/Correction/Erasure requests (erasure automatically blocked where statutory legal-retention exceptions apply), record minor `<18y` guardian consent, log & export security breaches, and configure retention schedules.
- **Tenant Export**: Download strictly tenant-scoped full JSON & CSV archives.
