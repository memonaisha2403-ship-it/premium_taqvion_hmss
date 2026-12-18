# End-to-End Demo Script — TAQVION HMS

Use this guided walkthrough to demonstrate all **7 core hospital workflows** using pre-seeded demo accounts (default staff password: **`demo123`**). All 7 journeys are also verified automatically in `tests/step11_qa_release.test.ts` (`Step 11.5`).

> **Tip**: To reset the database to a clean demo state at any time, sign in and click **Reset Demo Data** from the top utility bar (or clear `taqvion_hms_db_v11` in browser storage).

---

## Seeded Demo Credentials Reference

| Role | Email | Hospital / Tenant |
|---|---|---|
| Platform Super Admin | `superadmin@taqvion.ai` | Platform Operator |
| Hospital Owner | `owner@arogyacare.in` | Arogya Care Hospital (Ahmedabad) |
| Hospital Admin | `admin@arogyacare.in` | Arogya Care Hospital |
| Reception Desk | `reception@arogyacare.in` | Arogya Care Hospital |
| Senior Doctor | `doctor@arogyacare.in` | Arogya Care Hospital |
| Ward / OPD Nurse | `nurse@arogyacare.in` | Arogya Care Hospital |
| Lab Technician | `labtech@arogyacare.in` | Arogya Care Hospital |
| Pathologist | `pathologist@arogyacare.in` | Arogya Care Hospital |
| Central Store Manager | `store@arogyacare.in` | Arogya Care Hospital |
| Pharmacist (Maker) | `pharmacy@arogyacare.in` | Arogya Care Hospital |
| Pharmacist (Checker) | `pharmacy2@arogyacare.in` | Arogya Care Hospital |
| Billing Cashier | `billing@arogyacare.in` | Arogya Care Hospital |
| TPA / Insurance Desk | `tpa@arogyacare.in` | Arogya Care Hospital |
| Second Tenant Owner | `owner@suryahealth.in` | Surya Health Institute (Pune) |

---

## Journey 1: OPD Journey (Registration -> Consultation -> Follow-Up)

1. **Patient Registration (`reception@arogyacare.in`)**
   - Go to **Patients -> Register Patient**.
   - Enter a new patient (e.g., *Kavita Chauhan*, Age `38`, Female, Mobile `9825101122`, Payer `Cash`). Watch live **phonetic duplicate detection** run cleanly.
   - Verify an automatic UHID (`AHM-...`) and registration **Charge** (`sourceRef: reg:...`) are created.
2. **OPD Booking & Queue Check-In (`reception@arogyacare.in`)**
   - Go to **OPD -> Appointments** -> Book `New` appointment for Dr. Mehta -> Click **Mark Arrived**.
   - Verify queue token appears on **Live Queue Display** (`/queue-display`) and exactly one consultation charge is posted (re-clicking does not double-charge).
3. **Nursing Vitals (`nurse@arogyacare.in`)**
   - Open **OPD Queue** -> Record BP (`128/82`), Pulse (`78`), Temp (`98.6 °F`), SpO2 (`99%`), Weight (`62 kg`), Height (`162 cm`), Pain (`1`).
4. **SOAP Encounter & Signed e-Prescription (`doctor@arogyacare.in`)**
   - Open **Doctor Workbench -> Start Consultation** -> Enter Chief Complaint, HPI, Assessment (`ICD-10: J06.9`), Plan, and Follow-Up Date (+5 days) -> **Sign Encounter**.
   - Go to **Prescriptions** tab -> Add *Dolo 650 (Paracetamol)* (`650 mg`, `SOS`, `3 days`) -> **Sign Prescription** (generates SHA-256 verification QR code).
   - Complete visit. Verify signed encounter & Rx become immutable (edits blocked; only **Addendum** permitted).
5. **Follow-Up Visit Zero Consultation Fee (`reception@arogyacare.in`)**
   - Book a **Follow-up** appointment within the doctor's free follow-up window -> **Mark Arrived** -> Verify the generated consultation charge is `₹0.00`.

---

## Journey 2: IPD Admission to Discharge

1. **Bed Selection & Admission (`reception@arogyacare.in`)**
   - Go to **IPD -> Live Bed Board** -> Select an `available` bed -> Click **Admit Patient** for *Kavita Chauhan*, capture Consent Signed, Attendant details, and Admission Deposit (`₹15,000`).
   - Attempt to assign the same occupied bed again -> verify double-assignment is blocked.
2. **Doctor Rounds & Daily Tariff Accrual (`doctor@arogyacare.in` -> `billing@arogyacare.in`)**
   - Open **IPD -> Patient Chart** -> Transition status `admitted -> under_treatment` -> Add **Round Note** & Orders.
   - As `doctor@arogyacare.in`, schedule high-risk drug (*Heparin 5000 IU SC*, `BD`) on the **MAR**.
   - As `nurse@arogyacare.in`, administer dose (`09:00`, `given`) -> Notice **second clinician double-check** is required because `isHighRisk = true`.
   - As `billing@arogyacare.in`, click **Accrue Daily Charges** -> Verify bed/nursing/consumable charges post idempotently per date.
3. **Discharge Summary, Clearances & Housekeeping Turnaround (`doctor@arogyacare.in` -> `nurse@arogyacare.in`)**
   - Complete **Discharge Summary** with Take-Home Rx & Follow-up date -> **Sign Summary** (auto-clears `Doctor Summary` clearance and books OPD follow-up).
   - Clear remaining mandatory clearances on the **Discharge-Readiness Board** (attempting discharge while pending is blocked).
   - Transition admission `under_treatment -> discharge_planned -> clearances_pending -> discharged`.
   - Observe the vacated bed transitions to **`cleaning`** (not `available` yet).
   - Go to **Housekeeping -> Tasks** -> Complete the bed-turnaround ticket -> Bed automatically returns to **`available`**.

---

## Journey 3: Laboratory Order to Corrected Report

1. **Accessioning & Critical Result (`labtech@arogyacare.in`)**
   - Open **Laboratory -> Worklist** -> Create urgent work order for *KFT (Renal Function)* -> Transition specimen `ordered -> collected -> received -> in_process`.
   - Enter parameters (`Creatinine: 1.1`, `Potassium: 6.3` [triggers **CRITICAL HIGH** alert], `Sodium: 140`).
   - Log mandatory **Critical Read-Back** to the ordering consultant -> Click **Verify (Technician)**.
2. **Pathologist Sign-Off & Report Release (`pathologist@arogyacare.in`)**
   - Attempt to validate as the same `labtech` account -> blocked (distinct pathologist required).
   - Sign in as `pathologist@arogyacare.in` -> **Validate** -> **Release Report V1**.
3. **Corrected Report Chain (`labtech@arogyacare.in` -> `pathologist@arogyacare.in`)**
   - On released `V1` report, click **Request Correction** -> Enter repeat Potassium (`4.6`) with reason (*"Original sample mild hemolysis caused pseudohyperkalaemia"*).
   - Switch to `pathologist@arogyacare.in` -> **Approve Correction**.
   - Verify `V1` becomes **`superseded`** (`supersededByVersion: 2`) while preserving original values, `V2` becomes **`released`**, and **Doctor Results Inbox** receives a **`CORRECTED V2`** alert.

---

## Journey 4: Pharmacy Procurement to Dispensing

1. **Procurement & 3-Way Match GRN (`store@arogyacare.in` -> `admin@arogyacare.in`)**
   - Open **Central Store -> Purchase Orders** -> Create PO for *Paracetamol 650mg* (`100` units @ `₹1.40` + GST) -> Switch to `admin@arogyacare.in` and **Approve PO**.
   - Switch to `store@arogyacare.in` -> **Book GRN** with vendor invoice number, batch `DOLO-QA26`, expiry `2028-12-31`, matching invoice amount -> Confirm **3-Way Match = `matched`**.
2. **Department Indent Transfer (`pharmacy@arogyacare.in` -> `admin@arogyacare.in` -> `store@arogyacare.in`)**
   - Raise **Pharmacy Indent** (`20` units) -> Approve as `admin@arogyacare.in` -> Issue as `store@arogyacare.in` -> Stock transfers from Central Store to Pharmacy batches.
3. **FEFO Dispensing & Schedule Verification (`pharmacy@arogyacare.in` -> `pharmacy2@arogyacare.in`)**
   - Open **Pharmacy -> Dispense Queue** -> Select the signed OPD Rx from Journey 1 -> Dispense (`6` tabs). Confirm earliest non-expired batch is selected (**FEFO**), expired batches are hidden/blocked, and `rx_dispense:...` charge posts idempotently.
   - For Schedule `H1` / `X_Narcotic` drugs, switch to checker `pharmacy2@arogyacare.in` to verify the Narcotic Register entry.

---

## Journey 5: Insurance Pre-Authorisation to Settlement

1. **Policy Capture & Eligibility (`tpa@arogyacare.in`)**
   - Open **TPA / Insurance -> Policies** -> Capture active policy for *Kavita Chauhan* under a payer master -> Click **Verify Eligible**.
2. **Consolidated TPA Bill & Pre-Auth (`billing@arogyacare.in` -> `tpa@arogyacare.in`)**
   - As `billing@arogyacare.in`, generate an **IPD Final Bill** marked as **TPA Receivable**. (Note: attempting to delete/edit a posted bill is blocked; only **Credit Note** cancellation is allowed).
   - As `tpa@arogyacare.in`, open **Claims -> New Pre-Auth** linked to the policy & bill -> Upload checklist items (completeness score recalculates dynamically).
3. **Enhancement, Claim Approval & Settlement (`tpa@arogyacare.in`)**
   - Transition claim `pre_auth_requested -> pre_auth_approved`.
   - Submit **Enhancement Request** (`₹1,000` with justification) -> **Approve Enhancement**.
   - Advance claim `pre_auth_approved -> claim_prepared -> submitted -> claim_approved -> settled` with bank UTR (`NEFT26QA998811`).
   - Verify claim becomes `settled`, policy available balance decrements, an accounting payment receipt is auto-booked, and the linked bill balance becomes `₹0.00` (`paid`).

---

## Journey 6: Complaint (Grievance) to Resolution

1. **Log Grievance & Trigger SLA Escalation (`reception@arogyacare.in` -> `admin@arogyacare.in`)**
   - Open **Grievance & Feedback -> Log Ticket** for *Kavita Chauhan* (Category: `Billing`, Severity: `Medium`, assigned to Admin).
   - When the SLA timer lapses, run **SLA Escalation Check** -> Ticket status transitions `open -> escalated` (`escalationLevel = 1`).
2. **Resolve & Patient Acknowledge (`admin@arogyacare.in` -> `reception@arogyacare.in` or Patient Portal)**
   - As `admin@arogyacare.in`, enter resolution notes -> **Resolve Ticket**.
   - Record patient acknowledgement & `5/5` satisfaction rating -> Verify **Owner Analytics Dashboard** updates the `Patient Satisfaction` KPI live.

---

## Journey 7: Hospital Onboarding to Subscription Activation

1. **Tenant Onboarding Wizard (`superadmin@taqvion.ai`)**
   - Sign in as `superadmin@taqvion.ai` -> Open **Platform -> Tenants -> New Hospital Onboarding Wizard**.
   - Enter organization details (*Navjeevan Medicity LLP*), GSTIN, Hospital & Main Branch (`BDQ` / Vadodara), Owner account (`owner@navjeevan.in`), edition (`Enterprise`, initial status `Trial`), and enable required HMS modules -> Submit.
2. **Subscription Activation & Owner First Login (`superadmin@taqvion.ai` -> `owner@navjeevan.in`)**
   - On the Tenants list, transition *Navjeevan Medicity LLP* from **`trial` -> `active`** with verification reason.
   - Sign out and log in as **`owner@navjeevan.in`** (password `demo123`).
   - Confirm isolated workspace (`BDQ` branch, seeded roles, and default FY numbering series active) with **zero visibility** of *Arogya Care* or *Surya Health* records.
