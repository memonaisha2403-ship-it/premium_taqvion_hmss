# Backend Migration Guide — TAQVION HMS (Django REST Framework + PostgreSQL RLS)

This guide specifies how to replace the browser `localStorage` persistence adapter behind `src/api/*` with a multi-tenant **Django REST Framework (DRF)** backend backed by **PostgreSQL Row-Level Security (RLS)** without rewriting React UI components.

---

## 1. Architectural Strategy (Zero-UI-Rewrite Cutover)

All frontend panels interact exclusively through typed domain facades exported from `src/api/index.ts` (and `src/ai/index.ts`). Currently each method reads/writes `getDb()` / `persistDb()` synchronously in `localStorage`.

### Cutover Pattern
1. Keep every TypeScript interface in `src/types/*` and domain facade name in `src/api/index.ts` intact.
2. Convert client facades from synchronous `localStorage` calls to thin `fetch('/api/v1/...')` async adapters (plus React Query / Zustand invalidation) carrying `Authorization: Bearer <JWT>` and `X-Branch-Id: <branch_uuid>` headers.
3. Enforce authentication, RBAC (`requirePermission`), workflow state machines (`src/utils/stateMachine.ts` ported to Django model validators), idempotency keys (`source_ref`), gap-free invoice sequences (`SELECT ... FOR UPDATE`), and cross-tenant isolation **server-side** in DRF + PostgreSQL RLS.

---

## 2. PostgreSQL Row-Level Security (RLS) Design

Every tenant-scoped table includes a non-null `tenant_id UUID NOT NULL REFERENCES tenants(id)` column (except `tenants` itself and global templates).

### Request Context Middleware (Django)
On every authenticated API request, after verifying the JWT (`user_id`, `tenant_id`, `active_role_code`, `branch_id`, `is_super_admin`), Django executes inside a `transaction.atomic()` block before any ORM query:

```sql
SET LOCAL app.current_tenant_id = '<uuid>';
SET LOCAL app.is_super_admin = 'false';
SET LOCAL app.current_user_id = '<uuid>';
```

### Standard PostgreSQL RLS Policy
Applied to all tenant-owned clinical, diagnostic, inventory, billing, HR, compliance, and support tables:

```sql
ALTER TABLE patients ENABLE ROW LEVEL SECURITY;
ALTER TABLE patients FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON patients
  USING (tenant_id::text = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id::text = current_setting('app.current_tenant_id', true));
```

- **Strict Platform Super Admin Separation**: `super_admin` never receives `tenant_id` access to clinical PHI tables (`patients`, `encounters`, `prescriptions`, `lab_report_versions`, `billing_documents`); `super_admin` operates only on `tenants`, `platform_isolation_checks`, and redacted metadata views of `audit_events`.
- **Gap-Free Numbering (`numbering_configs`)**: Replace in-memory increment in `allocateNumber()` (`src/api/store.ts`) with:
  ```sql
  UPDATE numbering_configs
  SET next_sequence = next_sequence + 1
  WHERE tenant_id = current_setting('app.current_tenant_id')::uuid
    AND branch_id = %s AND entity_type = %s AND financial_year = %s
  RETURNING prefix, padding, next_sequence - 1 AS allocated_seq;
  ```
- **Charge Idempotency (`charges`)**: Enforce `UNIQUE (tenant_id, source_ref) WHERE deleted_at IS NULL` at PostgreSQL level (`ON CONFLICT DO NOTHING` / return existing row).
- **Double Bed Assignment Guard (`ipd_admissions`)**: Enforce partial unique index `CREATE UNIQUE INDEX uq_active_bed_occupant ON ipd_admissions (tenant_id, bed_id) WHERE status <> 'discharged' AND deleted_at IS NULL;`.
- **Immutable Audit Chain (`audit_events`)**: Grant `INSERT` and `SELECT` only (revoke `UPDATE` and `DELETE` on `audit_events` role permissions) and compute `hash_chain` (`SHA-256`) inside a PostgreSQL `BEFORE INSERT` trigger or serialized transaction.

---

## 3. Complete Entity-to-PostgreSQL Table Mapping (`HmsDatabase`)

Every collection in `HmsDatabase` (`src/api/store.ts:154-286`) maps 1:1 to a PostgreSQL table:

| `HmsDatabase` Property | PostgreSQL Table | Primary Scope & Key Constraints |
|---|---|---|
| `tenants` | `platform_tenants` | `id`, `edition`, `subscription_status`, `modules` (`JSONB`) |
| `hospitals` | `hospitals` | `tenant_id`, `code`, `gstin`, `letterhead` (`JSONB`) |
| `branches` | `branches` | `tenant_id`, `hospital_id`, `code` (`UNIQUE(tenant_id, code)`) |
| `departments` | `departments` | `tenant_id`, `branch_id`, `code`, `type` |
| `beds` | `beds` | `tenant_id`, `branch_id`, `bed_code`, `status`, `tariff_per_day_paise` |
| `roles` | `rbac_roles` | `tenant_id`, `code`, `permissions` (`JSONB` / M2M `role_permissions`) |
| `users` | `users` | `tenant_id`, `email` (`UNIQUE`), `password_hash` (Argon2), `is_super_admin` |
| `memberships` | `user_memberships` | `tenant_id`, `user_id`, `branch_id`, `allowed_branch_ids`, `role_ids` |
| `services` | `service_catalog` | `tenant_id`, `hospital_id`, `code`, `category`, `gst_percent` |
| `priceVersions` | `service_price_versions` | `tenant_id`, `service_id`, `price_list`, `is_current` |
| `invoices`, `invoiceLines` | `legacy_invoices`, `legacy_invoice_lines` | `tenant_id`, `invoice_number` (seed billing history) |
| `numberingConfigs` | `numbering_configs` | `tenant_id`, `branch_id`, `entity_type`, `financial_year`, `next_sequence` |
| `patients` | `patients` | `tenant_id`, `branch_id`, `uhid` (`UNIQUE(tenant_id, uhid)`), `abha_number` |
| `patientIdentifiers` | `patient_identifiers` | `tenant_id`, `patient_id`, `id_type`, `masked_value` |
| `consents` | `patient_consents` | `tenant_id`, `patient_id`, `scope`, `language`, `status` |
| `mergeRequests` | `patient_merge_requests` | `tenant_id`, `source_patient_id`, `target_patient_id`, `status`, `undo_until` |
| `doctorSchedules` | `doctor_schedules` | `tenant_id`, `branch_id`, `doctor_id`, `slot_minutes` |
| `doctorLeaves` | `doctor_leaves` | `tenant_id`, `doctor_id`, `from_date`, `to_date` |
| `appointments` | `appointments` | `tenant_id`, `branch_id`, `patient_id`, `doctor_id`, `status`, `visit_type` |
| `waitlist` | `opd_waitlist` | `tenant_id`, `branch_id`, `patient_id`, `doctor_id`, `status` |
| `queueTokens` | `opd_queue_tokens` | `tenant_id`, `branch_id`, `appointment_id`, `token_number`, `priority` |
| `vitals` | `opd_vitals` | `tenant_id`, `patient_id`, `appointment_id`, `bmi` |
| `charges` | `charges` | `tenant_id`, `patient_id`, `source_ref` (`UNIQUE(tenant_id, source_ref)`), `status` |
| `specialtyTemplates` | `emr_specialty_templates` | `tenant_id`, `specialty_code`, `exam_fields` (`JSONB`) |
| `encounters` | `clinical_encounters` | `tenant_id`, `patient_id`, `appointment_id`, `status`, `addenda` (`JSONB`) |
| `allergies` | `patient_allergies` | `tenant_id`, `patient_id`, `substance`, `drug_class`, `severity` |
| `problems` | `patient_problems` | `tenant_id`, `patient_id`, `icd10_code`, `status` |
| `vaccinations` | `patient_vaccinations` | `tenant_id`, `patient_id`, `vaccine_name`, `dose_number` |
| `healthReadings` | `patient_health_readings` | `tenant_id`, `patient_id`, `metric`, `value` |
| `clinicalOrders` | `clinical_orders` | `tenant_id`, `encounter_id`, `patient_id`, `order_type`, `status`, `source_ref` |
| `prescriptions` | `prescriptions` | `tenant_id`, `encounter_id`, `patient_id`, `rx_number`, `status`, `items` (`JSONB`) |
| `prescriptionTemplates` | `prescription_templates` | `tenant_id`, `doctor_id`, `name`, `items` (`JSONB`) |
| `clinicalDocuments` | `clinical_documents` | `tenant_id`, `patient_id`, `doc_type`, `status`, `addenda` (`JSONB`) |
| `labResults` | `lab_doctor_inbox_results` | `tenant_id`, `patient_id`, `order_id`, `acknowledged_at` |
| `labTestCatalog` | `lab_test_catalog` | `tenant_id`, `code`, `parameters` (`JSONB`), `tat_minutes` |
| `labWorkOrders` | `lab_work_orders` | `tenant_id`, `accession_number`, `patient_id`, `status`, `critical_read_back_at` |
| `labReportVersions` | `lab_report_versions` | `tenant_id`, `lab_work_order_id`, `version_number`, `status`, `verification_token` |
| `labQcEntries` | `lab_qc_entries` | `tenant_id`, `branch_id`, `analyte`, `westgard_flag` |
| `formularyDrugs` | `pharmacy_formulary_drugs` | `tenant_id`, `generic_name`, `brand_name`, `schedule_class` |
| `stockBatches` | `inventory_stock_batches` | `tenant_id`, `location`, `batch_number`, `expiry_date`, `qty_available >= 0` |
| `pharmacyDispenses` | `pharmacy_dispenses` | `tenant_id`, `dispense_number`, `prescription_id`, `status`, `items` (`JSONB`) |
| `pharmacyReturns` | `pharmacy_returns` | `tenant_id`, `dispense_id`, `return_number`, `items` (`JSONB`) |
| `narcoticRegister` | `narcotic_schedule_register` | `tenant_id`, `drug_id`, `batch_number`, `maker_id`, `checker_status` |
| `vendors` | `store_vendors` | `tenant_id`, `gstin`, `drug_licence_no` |
| `storeItems` | `store_items` | `tenant_id`, `code`, `category`, `linked_drug_id` |
| `indents` | `store_indents` | `tenant_id`, `indent_number`, `department_name`, `status` |
| `purchaseOrders` | `store_purchase_orders` | `tenant_id`, `po_number`, `vendor_id`, `status` |
| `grns` | `store_grns` | `tenant_id`, `grn_number`, `po_id`, `three_way_match_status` |
| `stockAdjustments` | `store_stock_adjustments` | `tenant_id`, `batch_id`, `status`, `approved_by` |
| `stockTakes` | `store_stock_takes` | `tenant_id`, `branch_id`, `status`, `lines` (`JSONB`) |
| `billingDocuments` | `billing_documents` | `tenant_id`, `bill_number`, `series_type`, `patient_id`, `status`, `balance_due_paise` |
| `paymentRecords` | `payment_records` | `tenant_id`, `receipt_number`, `bill_id`, `splits` (`JSONB`) |
| `deposits` | `patient_deposits` | `tenant_id`, `receipt_number`, `patient_id`, `balance_remaining_paise` |
| `creditNotes` | `billing_credit_notes` | `tenant_id`, `credit_note_number`, `original_bill_id` (`UNIQUE`) |
| `discountRequests` | `discount_approval_requests` | `tenant_id`, `patient_id`, `status`, `applied_to_bill_id` |
| `refundRequests` | `refund_requests` | `tenant_id`, `patient_id`, `bill_id`, `status`, `maker_id`, `checker_id` |
| `packages` | `billing_packages` | `tenant_id`, `code`, `inclusions` (`JSONB`), `exclusions` (`JSONB`) |
| `cashierClosings` | `cashier_day_closings` | `tenant_id`, `branch_id`, `closing_date`, `variance_paise`, `locked` |
| `ipdStays` | `legacy_ipd_stays` | `tenant_id`, `ipd_number`, `patient_id` (billing audit fixture table; unified with `ipd_admissions` in PG) |
| `payers` | `insurance_payers` | `tenant_id`, `code`, `payer_type`, `required_checklist_items` (`JSONB`) |
| `insurancePolicies` | `insurance_policies` | `tenant_id`, `patient_id`, `payer_id`, `policy_number`, `eligibility_status` |
| `insuranceClaims` | `insurance_claims` | `tenant_id`, `claim_number`, `policy_id`, `bill_id`, `status`, `enhancements` (`JSONB`) |
| `ipdAdmissions` | `ipd_admissions` | `tenant_id`, `ipd_number`, `patient_id`, `bed_id`, `status` |
| `bedTransfers` | `ipd_bed_transfers` | `tenant_id`, `admission_id`, `from_bed_id`, `to_bed_id`, `status` |
| `ipdRoundNotes` | `ipd_round_notes` | `tenant_id`, `admission_id`, `doctor_id`, `round_at` |
| `nursingCarePlans` | `nursing_care_plans` | `tenant_id`, `admission_id`, `frequency_minutes` |
| `ipdVitalsIo` | `ipd_vitals_io` | `tenant_id`, `admission_id`, `net_fluid_balance_ml` |
| `marSchedules` | `nursing_mar_schedules` | `tenant_id`, `admission_id`, `is_high_risk`, `scheduled_times` (`JSONB`) |
| `marAdminRecords` | `nursing_mar_doses` | `tenant_id`, `schedule_id`, `scheduled_date`, `scheduled_time`, `outcome` |
| `nursingRiskAssessments` | `nursing_risk_assessments` | `tenant_id`, `admission_id`, `morse_fall_score`, `braden_score` |
| `sbarHandovers` | `nursing_sbar_handovers` | `tenant_id`, `branch_id`, `acknowledged_by` |
| `dischargeClearances` | `ipd_discharge_clearances` | `tenant_id`, `admission_id`, `department`, `status`, `mandatory` |
| `dischargeSummaries` | `ipd_discharge_summaries` | `tenant_id`, `admission_id`, `status`, `take_home_rx` (`JSONB`) |
| `erEncounters` | `er_encounters` | `tenant_id`, `er_number`, `triage_level`, `bay_code`, `status`, `is_unknown` |
| `icuFlowsheets` | `icu_flowsheets` | `tenant_id`, `admission_id`, `news2_score`, `risk_band` |
| `news2Alerts` | `icu_news2_alerts` | `tenant_id`, `flowsheet_id`, `acknowledged_at` |
| `otRooms` | `ot_rooms` | `branch_id` (join `branches.tenant_id`), `name`, `code` |
| `otBookings` | `ot_bookings` | `tenant_id`, `ot_room_id`, `status`, `who_checklist` (`JSONB`), `implants_posted` |
| `radReportTemplates` | `rad_report_templates` | `tenant_id`, `modality`, `body_part` |
| `radOrders` | `rad_orders` | `tenant_id`, `order_number`, `patient_id`, `status`, `report_versions` (`JSONB`) |
| `bloodDonors` | `blood_donors` | `tenant_id`, `blood_group`, `last_donation_date` |
| `bloodUnits` | `blood_units` | `tenant_id`, `bag_number`, `component`, `status`, `expiry_date` |
| `bloodCrossmatches` | `blood_crossmatches` | `tenant_id`, `unit_id`, `patient_id`, `compatible` |
| `transfusionReactions` | `blood_transfusion_reactions` | `tenant_id`, `unit_id`, `severity` |
| `cssdSets` | `cssd_instrument_sets` | `tenant_id`, `set_code`, `status`, `current_batch_code` |
| `cssdCycles` | `cssd_sterilisation_cycles` | `tenant_id`, `batch_code`, `indicator_passed`, `status` |
| `dietOrders` | `dietary_orders` | `tenant_id`, `patient_id`, `diet_type`, `status` |
| `hkTasks` | `housekeeping_tasks` | `tenant_id`, `task_number`, `bed_id`, `status` |
| `linenLogs` | `housekeeping_linen_logs` | `tenant_id`, `branch_id`, `log_date` |
| `bmwLogs` | `housekeeping_bmw_logs` | `tenant_id`, `branch_id`, `log_date`, `dispatched_at` |
| `facilityTickets` | `facility_maintenance_tickets` | `tenant_id`, `branch_id`, `status` |
| `biomedAssets` | `biomed_assets` | `tenant_id`, `asset_code`, `next_calibration_date`, `status` |
| `biomedServiceLogs` | `biomed_service_logs` | `tenant_id`, `asset_id`, `kind`, `passed` |
| `biomedBreakdowns` | `biomed_breakdowns` | `tenant_id`, `asset_id`, `status` |
| `ambulanceVehicles` | `ambulance_vehicles` | `tenant_id`, `vehicle_number`, `status` |
| `ambulanceTrips` | `ambulance_trips` | `tenant_id`, `trip_number`, `vehicle_id`, `status`, `charge_id` |
| `mortuaryRecords` | `mortuary_records` | `tenant_id`, `register_number`, `status`, `billing_cleared` |
| `haiCases` | `infection_hai_cases` | `tenant_id`, `case_number`, `ward_name`, `infection_type`, `status` |
| `handHygieneAudits` | `infection_hand_hygiene_audits` | `tenant_id`, `branch_id`, `compliance_percent` |
| `qualityIndicators` | `quality_indicators` | `tenant_id`, `code`, `period`, `status` |
| `qualityIncidents` | `quality_incidents` | `tenant_id`, `incident_number`, `status`, `rca_summary`, `capa_action` |
| `qualityChecklists` | `quality_checklists` | `tenant_id`, `branch_id`, `score_percent` |
| `controlledDocuments` | `quality_controlled_docs` | `tenant_id`, `doc_code`, `version_no`, `status` |
| `grievanceTickets` | `grievance_tickets` | `tenant_id`, `ticket_number`, `status`, `sla_deadline_at` |
| `hrEmployees` | `hr_employees` | `tenant_id`, `emp_code`, `licence_expiry_date` |
| `hrRosterShifts` | `hr_roster_shifts` | `tenant_id`, `employee_id`, `shift_date` |
| `hrAttendance` | `hr_attendance_records` | `tenant_id`, `employee_id`, `attendance_date` |
| `hrLeaves` | `hr_leave_requests` | `tenant_id`, `employee_id`, `status` |
| `hrPayrollRuns` | `hr_payroll_runs` | `tenant_id`, `month_yyyy_mm`, `status`, `lines` (`JSONB`) |
| `aiFeatureConfigs` | `ai_feature_configs` | `tenant_id` (`UNIQUE`), `features` (`JSONB`) |
| `aiInteractionLogs` | `ai_interaction_logs` | `tenant_id`, `feature`, `reviewer_action`, `phi_excluded` |
| `scheduledReports` | `analytics_scheduled_reports` | `tenant_id`, `frequency`, `format`, `last_run_at` |
| `patientPortalPrefs` | `patient_portal_preferences` | `tenant_id`, `patient_id` (`UNIQUE`), `language`, `large_text`, `low_bandwidth` |
| `otpChallenges` | `portal_otp_challenges` | `mobile`, `otp_hash`, `expires_at`, `attempts` (Redis/PostgreSQL TTL) |
| `teleconsultSchedules` | `teleconsult_schedules` | `tenant_id`, `doctor_id`, `fee_paise` |
| `teleconsultPolicies` | `teleconsult_policies` | `tenant_id` (`UNIQUE`), `allow_recording`, `schedule_h1_restriction` |
| `teleconsultSessions` | `teleconsult_sessions` | `tenant_id`, `appointment_id`, `status`, `patient_identity_confirmed` |
| `teleconsultMessages` | `teleconsult_chat_messages` | `tenant_id`, `teleconsult_id`, `sender_id`, `sent_at` |
| `teleconsultSharedFiles` | `teleconsult_shared_files` | `tenant_id`, `teleconsult_id`, `file_ref` |
| `teleconsultNotifications` | `teleconsult_notifications` | `tenant_id`, `teleconsult_id`, `recipient_id` |
| `abdmCareContexts` | `abdm_care_contexts` | `tenant_id`, `patient_id`, `abha_address`, `link_status` |
| `abdmConsentArtefacts` | `abdm_consent_artefacts` | `tenant_id`, `patient_id`, `hi_types` (`JSONB`), `status` |
| `dpdpRequests` | `dpdp_principal_requests` | `tenant_id`, `patient_id`, `request_type`, `status`, `legal_hold_applied` |
| `dpdpBreachLogs` | `dpdp_breach_logs` | `tenant_id`, `incident_code`, `severity`, `dpb_notified` |
| `dpdpRetentionRules` | `dpdp_retention_rules` | `tenant_id`, `record_category`, `retention_years` |
| `offlineSyncQueue` | *Client-side IndexedDB only* | Server stores `idempotency_keys (tenant_id, client_mutation_id)` for replay |
| `breakGlassEvents` | `break_glass_events` | `tenant_id`, `actor_user_id`, `patient_id`, `status` |
| `auditEvents` | `audit_events` | `tenant_id`, `sequence_no`, `hash_chain`, append-only |

---

## 4. Complete `src/api/*` Function -> DRF Endpoint Mapping

### 4.1 Auth, Platform & Hospital Setup
| Client Module & Method | HTTP & DRF Endpoint | Notes |
|---|---|---|
| `authApi.listDemoAccounts` | `GET /api/v1/auth/demo-accounts/` | Disabled in production (`DEBUG=False`) |
| `authApi.login` | `POST /api/v1/auth/login/` | Issues short-lived JWT + HttpOnly refresh cookie |
| `authApi.switchRole` | `POST /api/v1/auth/switch-role/` | Re-signs JWT with active `role_code` claim |
| `authApi.switchBranch` | `POST /api/v1/auth/switch-branch/` | Validates `allowed_branch_ids` on membership |
| `authApi.logout` | `POST /api/v1/auth/logout/` | Revokes refresh token |
| `authApi.getStoredSession` | `GET /api/v1/auth/me/` | Fetches active user & permission claims |
| `tenantsApi.list` | `GET /api/v1/platform/tenants/` | Super Admin only |
| `tenantsApi.getPlatformMetrics` | `GET /api/v1/platform/metrics/` | Aggregated non-PHI metrics |
| `tenantsApi.createFromWizard` | `POST /api/v1/platform/tenants/onboard/` | Atomic tenant + hospital + roles + numbering creation |
| `tenantsApi.toggleModule` | `PATCH /api/v1/platform/tenants/{id}/modules/` | Toggles `modules.<key>` |
| `tenantsApi.transitionStatus` | `POST /api/v1/platform/tenants/{id}/status/` | Enforces `SUBSCRIPTION_TRANSITIONS` + reason |
| `tenantsApi.runIsolationSelfTest` | `POST /api/v1/platform/isolation-selftest/` | Runs DB RLS probe |
| `hospitalAdminApi.getHospitals` / `updateHospital` | `GET/PATCH /api/v1/admin/hospitals/{id}/` | Tenant-scoped hospital profile |
| `hospitalAdminApi.updateLetterhead` | `PATCH /api/v1/admin/hospitals/{id}/letterhead/` | Letterhead & registration line |
| `hospitalAdminApi.getBranches` / `createBranch` | `GET/POST /api/v1/admin/branches/` | Branch master |
| `hospitalAdminApi.getDepartments` / `createDepartment` | `GET/POST /api/v1/admin/departments/` | Department master |
| `hospitalAdminApi.getBeds` / `createBed` | `GET/POST /api/v1/admin/beds/` | Ward & bed configuration |
| `hospitalAdminApi.updateBedStatus` | `PATCH /api/v1/admin/beds/{id}/status/` | Rejects if occupied; triggers HK turnaround |
| `hospitalAdminApi.getUsersWithMemberships` / `createUser` | `GET/POST /api/v1/admin/users/` | Sends invite / hashes password |
| `hospitalAdminApi.updateUserRoles` | `PATCH /api/v1/admin/users/{id}/roles/` | Validates tenant-owned role IDs & branches |
| `hospitalAdminApi.getRoles` / `updateRolePermissions` | `GET/PATCH /api/v1/admin/roles/` | Custom RBAC overrides |
| `hospitalAdminApi.getNumberingConfigs` / `updateNumberingConfig` / `testAllocateNumber` | `GET/PATCH /api/v1/admin/numbering/` & `POST .../preview/` | Sequence management |
| `hospitalAdminApi.getSetupChecklist` | `GET /api/v1/admin/setup-checklist/` | Onboarding progress |
| `servicesApi.list` / `createService` | `GET/POST /api/v1/services/` | Tariff master |
| `servicesApi.updatePrice` / `getPriceHistory` | `POST/GET /api/v1/services/{id}/prices/` | Immutable effective-dated price versions |
| `servicesApi.getHistoricalInvoices` | `GET /api/v1/services/historical-invoices/` | Legacy seed reference |
| `auditApi.list` | `GET /api/v1/audit-events/` | Filterable immutable audit log |
| `auditApi.recordExport` / `recordPrint` | `POST /api/v1/audit-events/client-action/` | Logs PDF/CSV export & print |
| `auditApi.update` / `delete` | `PATCH/DELETE /api/v1/audit-events/{id}/` | Always returns `403 Forbidden` |
| `breakGlassApi.list` / `triggerAccess` / `review` | `GET/POST /api/v1/break-glass/` & `POST .../review/` | Emergency override + audit review |

### 4.2 Patient Master, OPD, EMR, Orders & Prescriptions
| Client Module & Method | HTTP & DRF Endpoint | Notes |
|---|---|---|
| `patientsApi.search` / `getById` / `create` | `GET/POST /api/v1/patients/`, `GET /api/v1/patients/{id}/` | `pg_trgm` / Soundex duplicate checks |
| `patientsApi.checkDuplicates` | `POST /api/v1/patients/check-duplicates/` | Phonetic/mobile match preview |
| `patientsApi.listConsents` / `hasActiveConsent` / `grantConsent` / `revokeConsent` | `GET/POST /api/v1/patients/{id}/consents/`, `POST .../revoke/` | Consent state management |
| `patientsApi.exportPatientSummary` | `GET /api/v1/patients/{id}/export/` | DPDP data export |
| `patientsApi.requestMerge` / `listMergeRequests` / `approveMerge` / `undoMerge` | `GET/POST /api/v1/patients/merges/`, `POST .../approve/`, `POST .../undo/` | Maker–checker merge + 30d window |
| `patientsApi.get360Data` | `GET /api/v1/patients/{id}/360/` | Longitudinal patient banner + tabs |
| `opdApi.getSchedules` / `saveSchedule` | `GET/POST /api/v1/opd/schedules/` | Doctor OPD schedule |
| `opdApi.listLeaves` / `addLeave` | `GET/POST /api/v1/opd/leaves/` | Leave blocking |
| `opdApi.getAvailableSlots` | `GET /api/v1/opd/slots/` | Computes free slot inventory |
| `opdApi.listAppointments` / `bookAppointment` | `GET/POST /api/v1/opd/appointments/` | Creates appointment + optional arrival charge |
| `opdApi.transitionAppointment` | `POST /api/v1/opd/appointments/{id}/transition/` | Enforces `APPOINTMENT_TRANSITIONS` |
| `opdApi.rescheduleAppointment` | `POST /api/v1/opd/appointments/{id}/reschedule/` | Slot conflict check |
| `opdApi.listWaitlist` / `addToWaitlist` / `promoteWaitlist` | `GET/POST /api/v1/opd/waitlist/`, `POST .../promote/` | Waitlist promotion |
| `opdApi.getQueueBoard` | `GET /api/v1/opd/queue-board/` | WebSocket / SSE live token stream |
| `opdApi.recordVitals` | `POST /api/v1/opd/vitals/` | Records triage vitals & BMI |
| `opdApi.getOpdReports` | `GET /api/v1/opd/reports/` | OPD metrics & doctor throughput |
| `emrApi.getDoctorDashboard` | `GET /api/v1/emr/dashboard/` | Queue, drafts, labs, co-sign inbox |
| `emrApi.getLetterhead` / `getTemplates` / `updateTemplate` | `GET/PATCH /api/v1/emr/templates/` | Specialty SOAP templates |
| `emrApi.getPatientChart` | `GET /api/v1/emr/patients/{id}/chart/` | Allergies, problems, encounters, labs |
| `emrApi.getOrCreateEncounterForAppointment` | `POST /api/v1/emr/appointments/{id}/encounter/` | Idempotent encounter get-or-create |
| `emrApi.saveEncounter` / `signEncounter` | `PATCH /api/v1/emr/encounters/{id}/`, `POST .../sign/` | Locks record & computes SHA-256 hash |
| `emrApi.requestEncounterCosign` / `cosignEncounter` | `POST /api/v1/emr/encounters/{id}/cosign/` | Resident -> Consultant sign-off |
| `emrApi.addEncounterAddendum` | `POST /api/v1/emr/encounters/{id}/addenda/` | Append-only post-sign addendum |
| `emrApi.addAllergy` / `resolveAllergy` / `addProblem` / `addVaccination` / `addHealthReading` | `POST/PATCH /api/v1/emr/patients/{id}/{allergies,problems,vaccinations,readings}/` | Longitudinal chart updates |
| `emrApi.listResults` / `acknowledgeResult` | `GET /api/v1/emr/results/`, `POST .../acknowledge/` | Doctor lab inbox |
| `ordersApi.createOrder` / `transitionOrder` / `listOrdersForEncounter` | `GET/POST /api/v1/orders/`, `POST /api/v1/orders/{id}/transition/` | Creates order + idempotent Charge + LIS/Rad hook |
| `ordersApi.createDocument` / `updateDocument` / `signDocument` / `requestDocumentCosign` / `cosignDocument` / `addDocumentAddendum` | `POST/PATCH /api/v1/emr/documents/` | Certificates & referral letters |
| `rxApi.listTemplates` / `saveTemplate` / `toggleFavouriteTemplate` | `GET/POST/PATCH /api/v1/rx/templates/` | Doctor Rx templates |
| `rxApi.previewAlerts` | `POST /api/v1/rx/preview-alerts/` | Drug allergy, class & duplicate therapy alerts |
| `rxApi.saveDraft` / `signPrescription` / `requestRxCosign` / `cosignPrescription` / `addRxAddendum` / `repeatPrescription` / `recordPrintAudit` | `POST/PATCH /api/v1/rx/` | Prescription signing & QR verification token |
| `rxApi.verifyPrescriptionPublic` | `GET /api/v1/public/verify-rx/{token}/` | Public unauthenticated verification endpoint |

### 4.3 Diagnostics (LIS / Radiology), Pharmacy & Central Store
| Client Module & Method | HTTP & DRF Endpoint | Notes |
|---|---|---|
| `lisApi.getLetterhead` / `listPendingClinicalLabOrders` / `listCatalog` / `saveCatalogTest` | `GET/POST /api/v1/lis/catalog/`, `GET .../pending-orders/` | Lab catalog & inbox |
| `lisApi.listWorkOrders` / `createWorkOrder` | `GET/POST /api/v1/lis/work-orders/` | Specimen accessioning |
| `lisApi.transitionSpecimen` / `enterResults` / `verifyByTechnician` / `validateByPathologist` / `releaseReport` | `POST /api/v1/lis/work-orders/{id}/{transition,results,verify,validate,release}/` | Distinct pathologist validator enforced |
| `lisApi.recordCriticalReadBack` | `POST /api/v1/lis/work-orders/{id}/critical-readback/` | Critical result escalation log |
| `lisApi.listReportVersions` / `requestReportCorrection` / `approveReportCorrection` | `GET /api/v1/lis/reports/`, `POST .../correct/`, `POST .../approve/` | Version chain (`superseded` -> `V2 released`) |
| `lisApi.listQcEntries` / `recordQcEntry` | `GET/POST /api/v1/lis/qc/` | Westgard IQC log |
| `lisApi.verifyLabReportPublic` | `GET /api/v1/public/verify-lab/{token}/` | Public QR check |
| `pharmacyApi.listFormulary` / `saveFormularyDrug` | `GET/POST /api/v1/pharmacy/formulary/` | Schedule `OTC`/`H`/`H1`/`X_Narcotic` |
| `pharmacyApi.listBatches` / `getStockAlerts` | `GET /api/v1/pharmacy/batches/`, `.../alerts/` | Expiry & reorder alerts |
| `pharmacyApi.listSignedPrescriptions` / `getDispensedQtyForPrescription` / `listDispenses` / `listReturns` | `GET /api/v1/pharmacy/dispense-queue/`, `.../dispenses/`, `.../returns/` | Dispense history |
| `pharmacyApi.dispenseFromPrescription` / `counterSale` | `POST /api/v1/pharmacy/dispenses/` | `SELECT FOR UPDATE` FEFO batch allocation + `rx_dispense` charge |
| `pharmacyApi.processReturn` | `POST /api/v1/pharmacy/returns/` | Restores batch + credit charge + over-return guard |
| `pharmacyApi.listNarcoticRegister` / `verifyNarcoticEntry` / `getNarcoticReconciliation` | `GET/POST /api/v1/pharmacy/narcotics/` | Maker–checker H1/X ledger |
| `storeApi.listVendors` / `createVendor` / `listItems` / `listCentralBatches` | `GET/POST /api/v1/store/{vendors,items,batches}/` | Central store master |
| `storeApi.listIndents` / `createIndent` / `approveIndent` / `issueIndent` | `GET/POST /api/v1/store/indents/` | Indent transfer to pharmacy/wards |
| `storeApi.listPurchaseOrders` / `createPurchaseOrder` / `approvePurchaseOrder` | `GET/POST /api/v1/store/purchase-orders/` | PO workflow |
| `storeApi.listGrns` / `receiveGrn` | `GET/POST /api/v1/store/grns/` | 3-way match GRN + batch creation |
| `storeApi.listAdjustments` / `requestStockAdjustment` / `approveStockAdjustment` / `listStockTakes` / `createStockTake` / `approveStockTake` | `GET/POST /api/v1/store/{adjustments,stock-takes}/` | Maker–checker stock governance |

### 4.4 Billing, Revenue Cycle & Insurance/TPA
| Client Module & Method | HTTP & DRF Endpoint | Notes |
|---|---|---|
| `billingApi.getLetterhead` / `listCharges` / `postCharge` | `GET/POST /api/v1/billing/charges/` | Single source of truth, `source_ref` unique |
| `billingApi.listBills` / `createBill` / `deleteOrEditBillBlocked` | `GET/POST /api/v1/billing/bills/` | Gap-free FY numbering; `PUT/DELETE` return `403` |
| `billingApi.listCreditNotes` / `cancelBillByCreditNote` | `GET/POST /api/v1/billing/credit-notes/` | Only legal cancellation mechanism |
| `billingApi.listPayments` / `listDeposits` / `recordDeposit` / `recordPayment` | `GET/POST /api/v1/billing/{payments,deposits}/` | Split-mode cash/UPI/card/cheque/deposit |
| `billingApi.listDiscountRequests` / `requestDiscount` / `approveDiscount` | `GET/POST /api/v1/billing/discounts/` | Threshold maker–checker + single-use lock |
| `billingApi.listRefunds` / `requestRefund` / `approveRefund` | `GET/POST /api/v1/billing/refunds/` | Maker–checker refund release |
| `revenueReportsApi.listPackages` / `createPackage` | `GET/POST /api/v1/revenue/packages/` | Package inclusions/exclusions |
| `revenueReportsApi.listIpdStays` / `runPreDischargeAudit` / `capturePreDischargeLeaks` | `GET/POST /api/v1/revenue/pre-discharge-audit/` | 4-category leak detector & idempotent capture |
| `revenueReportsApi.listCashierClosings` / `submitCashierClosing` / `approveCashierClosing` | `GET/POST /api/v1/revenue/cashier-closings/` | Shift closing + variance lock |
| `revenueReportsApi.getPatientLedger` / `getReceivablesAgeing` / `getDoctorRevenueReport` / `exportAccountingCsv` | `GET /api/v1/revenue/{ledger,ageing,doctor-revenue,export-csv}/` | Financial reports & audit CSV export |
| `insuranceApi.listPayers` / `createPayer` / `listPolicies` / `capturePolicy` / `verifyEligibility` | `GET/POST /api/v1/insurance/{payers,policies}/` | Payer/TPA master & eligibility |
| `insuranceApi.listClaims` / `getClaimPackageSummary` / `createPreAuth` / `toggleChecklistItem` / `requestEnhancement` / `decideEnhancement` / `transitionClaim` / `getRejectionAnalytics` | `GET/POST /api/v1/insurance/claims/` | Pre-auth, enhancements, settlement UTR reconciliation |

### 4.5 IPD, Nursing, ER, ICU, OT & Radiology
| Client Module & Method | HTTP & DRF Endpoint | Notes |
|---|---|---|
| `ipdApi.listStaffRoster` / `getHospitalLetterhead` / `listAdmissions` / `getAdmissionDetail` | `GET /api/v1/ipd/admissions/` | IPD census & detail |
| `ipdApi.getBedBoard` / `updateBedStatus` / `admitPatient` | `GET/POST /api/v1/ipd/beds/`, `POST /api/v1/ipd/admissions/` | Partial unique index prevents double-assign |
| `ipdApi.accrueDailyCharges` | `POST /api/v1/ipd/admissions/{id}/accrue-daily/` | Idempotent tariff accrual (also Celery nightly beat) |
| `ipdApi.requestBedTransfer` / `decideBedTransfer` | `POST /api/v1/ipd/transfers/` | Transfer approval swaps bed cleanly |
| `ipdApi.addRoundNote` / `placeInpatientOrder` | `POST /api/v1/ipd/admissions/{id}/{rounds,orders}/` | Inpatient progress & orders |
| `ipdApi.updateClearance` / `overrideClearance` / `saveDischargeSummary` / `signDischargeSummary` / `transitionAdmissionStatus` | `POST /api/v1/ipd/admissions/{id}/{clearances,discharge-summary,transition}/` | 7-dept discharge gate + housekeeping hook |
| `nursingApi.getWardDashboard` / `addCarePlan` / `recordVitalIo` / `createMarSchedule` / `recordMarDose` / `recordRiskAssessment` / `createSbarHandover` / `acknowledgeSbarHandover` | `GET/POST /api/v1/nursing/...` | High-risk MAR double-check enforced |
| `erApi.getBoard` / `rapidRegister` / `mergeUnknownPatient` / `updateTriageAndBay` / `placeQuickOrder` / `recordDisposition` | `GET/POST /api/v1/er/...` | Rapid unknown registration & UHID merge |
| `icuApi.getIcuBoard` / `recordFlowsheet` / `acknowledgeNews2Alert` | `GET/POST /api/v1/icu/...` | RCP NEWS2 score + escalation alert ack |
| `otApi.getBoard` / `bookSurgery` / `updateChecklists` / `transitionStatus` / `saveIntraOpRecord` / `postImplantAndConsumables` | `GET/POST /api/v1/ot/...` | 5-resource conflict check, WHO Time-Out gate, single-post implant stock/billing |
| `radiologyApi.getLetterhead` / `getBoard` / `createOrder` / `scheduleOrder` / `updateStatus` / `saveReportVersion` / `acknowledgeCriticalFinding` | `GET/POST /api/v1/radiology/...` | Modality scheduling, TAT, versioned reports |

### 4.6 Support Departments, HR/Payroll, Portal, Analytics, AI, Telemedicine & Compliance
| Client Module & Method | HTTP & DRF Endpoint | Notes |
|---|---|---|
| `bloodBankApi` (`getWorkspace`, `registerDonor`, `collectUnit`, `recordScreening`, `releaseToAvailable`, `performCrossmatch`, `issueUnit`, `transitionUnitStatus`, `reportReaction`) | `/api/v1/support/blood-bank/...` | Enforces TTI non-reactive & crossmatch gate |
| `cssdApi` (`getWorkspace`, `createSet`, `runSterilisationCycle`, `issueSet`, `returnSet`, `recallBatch`) | `/api/v1/support/cssd/...` | Enforces passed cycle & batch recall |
| `dietaryApi` (`getWorkspace`, `createDietOrder`, `generateKitchenTicket`, `advanceStatus`) | `/api/v1/support/dietary/...` | Blocks NPO & allergy conflicts |
| `housekeepingApi` (`getWorkspace`, `createTask`, `transitionTask`, `logLinen`, `logBmw`, `dispatchBmw`, `createFacilityTicket`, `updateFacilityTicket`) | `/api/v1/support/housekeeping/...` | Bed `cleaning -> available` gate |
| `biomedicalApi` (`getWorkspace`, `registerAsset`, `recordServiceLog`, `reportBreakdown`, `resolveBreakdown`) | `/api/v1/support/biomedical/...` | Calibration overdue alert |
| `ambulanceApi` (`getWorkspace`, `registerVehicle`, `bookTrip`, `transitionTrip`) | `/api/v1/support/ambulance/...` | Odometer fare + patient charge |
| `mortuaryApi` (`getWorkspace`, `admitBody`, `tagAndPrepareDocs`, `clearBilling`, `releaseBody`) | `/api/v1/support/mortuary/...` | MCCD / MLC / Billing release gate |
| `infectionControlApi` (`getWorkspace`, `reportHaiCase`, `updateHaiStatus`, `recordHandHygieneAudit`) | `/api/v1/support/infection-control/...` | Outbreak threshold alert |
| `qualityApi` (`getWorkspace`, `addIndicator`, `reportIncident`, `updateIncidentRcaCapa`, `addChecklist`, `addDocument`) | `/api/v1/support/quality/...` | Non-accreditation QA tooling |
| `grievanceApi` (`getWorkspace`, `createTicket`, `runSlaEscalationCheck`, `escalateTicket`, `resolveTicket`, `acknowledgeResolution`) | `/api/v1/support/grievance/...` | SLA escalation & satisfaction score |
| `hrPayrollApi` (`getWorkspace`, `addEmployee`, `renewLicence`, `scheduleShift`, `importAttendanceCsv`, `applyLeave`, `decideLeave`, `runPayroll`, `approveOrPayPayroll`) | `/api/v1/hr/...` | Licence expiry block & PF/ESIC/PT/TDS payroll |
| `patientPortalApi` (`requestDemoOtp`, `verifyDemoOtpLogin`, `getPortalDashboard`, `bookAppointment`, `cancelAppointment`, `payBillWithUpiPlaceholder`, `revokeConsent`, `grantConsent`, `submitFeedback`, `updatePreferences`) | `/api/v1/portal/...` | SMS OTP gateway + strict released/signed filter |
| `analyticsApi` (`getOwnerDashboard`, `exportOwnerReportCsv`, `listScheduledReports`, `createScheduledReport`, `triggerScheduledReport`) | `/api/v1/analytics/...` | Materialized KPI views + Celery scheduled export |
| `dataQualityApi.getReport` | `GET /api/v1/data-quality/` | Orphan charges, missing demographics, stuck states |
| `aiAssistant` (`getProviderInfo`, `getConfig`, `setFeatureToggle`, `listLogs`, `reviewLog`, `generateVisitNoteDraft`, `generateChartSummary`, `analyzeBillingAnomalies`, `scoreNoShowRisk`, `answerOwnerKpiQuestion`) | `/api/v1/ai/...` | Server-side `@google/genai` using `GEMINI_API_KEY`; zero-PHI gate on Owner Q&A |
| `telemedicineApi` (`getWorkspaceData`, `getAvailableSlots`, `upsertSchedule`, `updatePolicySettings`, `bookTeleconsultation`, `collectPreVisitPayment`, `capturePreConsultConsent`, `joinWaitingRoom`, `sendDoctorReadyAlert`, `confirmPatientIdentityAndStart`, `setPatientRecordingConsent`, `toggleRecording`, `leaveRoom`, `completeOrCloseSession`, `getRoomContext`, `sendChatMessage`, `shareFileMetadata`, `ensureTeleconsultEncounter`, `linkSignedPrescription`, `evaluateTeleconsultRxPolicy`, `getTelemedicineReports`) | `/api/v1/telemedicine/...` | Signaling WebSocket + STUN/TURN token broker; no A/V media in DB |
| `complianceApi` (`getAbdmWorkspace`, `linkAbdmCareContext`, `recordConsentArtefact`, `revokeAbdmConsentArtefact`, `exportPatientFhirR4Bundle`, `getDpdpWorkspace`, `previewRetentionHolds`, `submitDpdpRequest`, `processDpdpRequest`, `withdrawDpdpConsent`, `logBreachEvent`, `updateBreachStatus`, `exportBreachReport`, `updateRetentionRule`, `listOfflineQueue`, `exportFullTenantData`) | `/api/v1/compliance/...` | ABDM gateway proxy (sandbox/prod) + DPDP workflows + tenant export |
| **Offline Replay** (`src/utils/offlineSync.ts`) | `POST /api/v1/offline/replay/` | Accepts encrypted/signed client mutation queue; replays idempotently via `client_mutation_id` |
