# Role & Permission Matrix — TAQVION HMS

Permissions follow the `resource.action` pattern enforced on both UI (`can(permission)`) and API (`requirePermission()`).

## Actions
`view` · `create` · `update` · `approve` · `sign` · `export` · `print`

## Built-in Roles (15)

| Role Code | Primary Scope | Key Guardrails / Restrictions |
|---|---|---|
| `super_admin` | Platform tenants, edition flags, isolation self-test, platform audit logs | **Zero default patient-data access** (cannot open patient charts or clinical notes). |
| `hospital_owner` | Executive governance, 15 Owner KPIs, break-glass approvals, ABDM/DPDP/tenant export, approvals | Full tenant oversight across branches. |
| `hospital_admin` | Organization setup, users/roles, tariff catalogue, EMR templates, DPDP approvals, support ops | Cannot alter signed clinical prescriptions or impersonate signing pathologist. |
| `doctor` | OPD/IPD/ER/ICU/OT/Radiology clinical care, SOAP, orders, signed Rx, telemedicine video, break-glass | Cannot edit/void issued billing invoices; co-signs junior resident drafts. |
| `resident` | Draft clinical notes, orders, and e-prescriptions | **Cannot final-sign** prescriptions or clinical documents (requires senior `doctor` co-sign). |
| `nurse` | OPD triage vitals, IPD care plans, MAR administration, I&O, SBAR handover, ER/ICU vitals | High-risk MAR drugs require witness double-check; cannot sign Rx. |
| `reception` | Registration, duplicate merge requests, OPD/teleconsult booking, offline OPD queue, billing view/create | **No clinical notes** or lab validation permissions. |
| `lab_tech` | Sample collection, barcode accession, processing, result entry, QC entry | **Cannot validate or release** final lab reports (enforced different validator role). |
| `pathologist` | Lab & radiology validation, signing, critical-value release, blood bank sign-off | Validation must be performed by a different user than the technician who entered results. |
| `pharmacist` | FEFO batch dispensing, stock returns, Schedule H/H1/X & narcotic double-sign register | Cannot dispense against unsigned prescriptions or modify doctor Rx orders. |
| `store_manager` | Central store items, vendors, PO, GRN, stock adjustments, CSSD, housekeeping, biomedical | No patient clinical notes access. |
| `billing` | Charge posting, GST bills, credit notes, split payments, cashier day-end closing, offline billing queue, payroll | Cannot edit/delete issued bills (must issue Credit Note). |
| `tpa_desk` | Insurance policies, pre-authorisation, claim submissions, settlement reconciliation | **Scoped strictly to claim-relevant bills & records** (non-claim cash patients filtered out). |
| `patient_portal` | Self-service mobile-first PWA: family profiles, booking, queue, released reports/signed Rx only, UPI demo, DPDP requests & consent revoke | Blocked from viewing unreleased/draft lab results or unsigned prescriptions. |

> **Inspect Live Matrix**: Sign in as Hospital Admin -> **Users & Role Matrix** (`/admin/users-roles`) to inspect or customise per-tenant role grants.
