"""Idempotent, resumable importer for TAQVION HMS localStorage export JSON files.

Usage:
  python manage.py import_taqvion_export --input backup.json --dry-run
  python manage.py import_taqvion_export --input backup.json --report report.json --checkpoint .ckpt.json
"""
from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

from django.contrib.auth.hashers import make_password
from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction

EXPECTED_SCHEMA_VERSION = 11

# camelCase HmsDatabase key -> PostgreSQL table name
COLLECTION_TABLE_MAP: dict[str, str] = {
    "tenants": "tenants",
    "hospitals": "hospitals",
    "branches": "branches",
    "departments": "departments",
    "beds": "beds",
    "roles": "roles",
    "users": "users",
    "memberships": "memberships",
    "services": "services",
    "priceVersions": "price_versions",
    "invoices": "invoices",
    "invoiceLines": "invoice_lines",
    "numberingConfigs": "numbering_configs",
    "patients": "patients",
    "patientIdentifiers": "patient_identifiers",
    "consents": "consents",
    "mergeRequests": "merge_requests",
    "doctorSchedules": "doctor_schedules",
    "doctorLeaves": "doctor_leaves",
    "appointments": "appointments",
    "waitlist": "waitlist",
    "queueTokens": "queue_tokens",
    "vitals": "vitals",
    "charges": "charges",
    "specialtyTemplates": "specialty_templates",
    "encounters": "encounters",
    "allergies": "allergies",
    "problems": "problems",
    "vaccinations": "vaccinations",
    "healthReadings": "health_readings",
    "clinicalOrders": "clinical_orders",
    "prescriptions": "prescriptions",
    "prescriptionTemplates": "prescription_templates",
    "clinicalDocuments": "clinical_documents",
    "labResults": "lab_results",
    "labTestCatalog": "lab_test_catalog",
    "labWorkOrders": "lab_work_orders",
    "labReportVersions": "lab_report_versions",
    "labQcEntries": "lab_qc_entries",
    "formularyDrugs": "formulary_drugs",
    "stockBatches": "stock_batches",
    "pharmacyDispenses": "pharmacy_dispenses",
    "pharmacyReturns": "pharmacy_returns",
    "narcoticRegister": "narcotic_register",
    "vendors": "vendors",
    "storeItems": "store_items",
    "indents": "indents",
    "purchaseOrders": "purchase_orders",
    "grns": "grns",
    "stockAdjustments": "stock_adjustments",
    "stockTakes": "stock_takes",
    "billingDocuments": "billing_documents",
    "paymentRecords": "payment_records",
    "deposits": "deposits",
    "creditNotes": "credit_notes",
    "discountRequests": "discount_requests",
    "refundRequests": "refund_requests",
    "packages": "packages",
    "cashierClosings": "cashier_closings",
    "ipdStays": "ipd_stays",
    "payers": "payers",
    "insurancePolicies": "insurance_policies",
    "insuranceClaims": "insurance_claims",
    "ipdAdmissions": "ipd_admissions",
    "bedTransfers": "bed_transfers",
    "ipdRoundNotes": "ipd_round_notes",
    "nursingCarePlans": "nursing_care_plans",
    "ipdVitalsIo": "ipd_vitals_io",
    "marSchedules": "mar_schedules",
    "marAdminRecords": "mar_admin_records",
    "nursingRiskAssessments": "nursing_risk_assessments",
    "sbarHandovers": "sbar_handovers",
    "dischargeClearances": "discharge_clearances",
    "dischargeSummaries": "discharge_summaries",
    "erEncounters": "er_encounters",
    "icuFlowsheets": "icu_flowsheets",
    "news2Alerts": "news2_alerts",
    "otRooms": "ot_rooms",
    "otBookings": "ot_bookings",
    "radReportTemplates": "rad_report_templates",
    "radOrders": "rad_orders",
    "bloodDonors": "blood_donors",
    "bloodUnits": "blood_units",
    "bloodCrossmatches": "blood_crossmatches",
    "transfusionReactions": "transfusion_reactions",
    "cssdSets": "cssd_sets",
    "cssdCycles": "cssd_cycles",
    "dietOrders": "diet_orders",
    "hkTasks": "hk_tasks",
    "linenLogs": "linen_logs",
    "bmwLogs": "bmw_logs",
    "facilityTickets": "facility_tickets",
    "biomedAssets": "biomed_assets",
    "biomedServiceLogs": "biomed_service_logs",
    "biomedBreakdowns": "biomed_breakdowns",
    "ambulanceVehicles": "ambulance_vehicles",
    "ambulanceTrips": "ambulance_trips",
    "mortuaryRecords": "mortuary_records",
    "haiCases": "hai_cases",
    "handHygieneAudits": "hand_hygiene_audits",
    "qualityIndicators": "quality_indicators",
    "qualityIncidents": "quality_incidents",
    "qualityChecklists": "quality_checklists",
    "controlledDocuments": "controlled_documents",
    "grievanceTickets": "grievance_tickets",
    "hrEmployees": "hr_employees",
    "hrRosterShifts": "hr_roster_shifts",
    "hrAttendance": "hr_attendance",
    "hrLeaves": "hr_leaves",
    "hrPayrollRuns": "hr_payroll_runs",
    "aiFeatureConfigs": "ai_feature_configs",
    "aiInteractionLogs": "ai_interaction_logs",
    "scheduledReports": "scheduled_reports",
    "patientPortalPrefs": "patient_portal_prefs",
    "otpChallenges": "otp_challenges",
    "teleconsultSchedules": "teleconsult_schedules",
    "teleconsultPolicies": "teleconsult_policies",
    "teleconsultSessions": "teleconsult_sessions",
    "teleconsultMessages": "teleconsult_messages",
    "teleconsultSharedFiles": "teleconsult_shared_files",
    "teleconsultNotifications": "teleconsult_notifications",
    "abdmCareContexts": "abdm_care_contexts",
    "abdmConsentArtefacts": "abdm_consent_artefacts",
    "dpdpRequests": "dpdp_requests",
    "dpdpBreachLogs": "dpdp_breach_logs",
    "dpdpRetentionRules": "dpdp_retention_rules",
    "offlineSyncQueue": "offline_sync_queue",
    "breakGlassEvents": "break_glass_events",
    "auditEvents": "audit_events",
}

SAFE_IDENT = re.compile(r"^[a-z0-9_]+$")


def analyze_export_payload(data: dict) -> dict:
    """Validate schema version, count records, detect duplicate emails & orphan references."""
    if data.get("schemaVersion") != EXPECTED_SCHEMA_VERSION:
        raise ValueError(
            f"Unsupported schemaVersion {data.get('schemaVersion')}; expected {EXPECTED_SCHEMA_VERSION}."
        )

    counts: dict[str, int] = {}
    for key in COLLECTION_TABLE_MAP:
        arr = data.get(key, [])
        if not isinstance(arr, list):
            raise ValueError(f"Collection '{key}' must be a JSON array.")
        counts[key] = len(arr)

    email_counter = Counter(
        str(u.get("email", "")).strip().lower()
        for u in data.get("users", [])
        if u.get("deletedAt") is None and u.get("email")
    )
    duplicate_emails = [e for e, c in email_counter.items() if c > 1]

    tenant_ids = {t.get("id") for t in data.get("tenants", []) if t.get("id")}
    user_ids = {u.get("id") for u in data.get("users", []) if u.get("id")}
    orphan_memberships = [
        m.get("id")
        for m in data.get("memberships", [])
        if m.get("userId") not in user_ids
        or (m.get("tenantId") != "platform" and m.get("tenantId") not in tenant_ids)
    ]

    return {
        "schemaVersion": data["schemaVersion"],
        "totalRecords": sum(counts.values()),
        "collectionCounts": counts,
        "duplicateEmails": duplicate_emails,
        "orphanMemberships": orphan_memberships,
    }


class Command(BaseCommand):
    help = "Idempotently and resumable-import a TAQVION HMS JSON backup into PostgreSQL."

    def add_arguments(self, parser):
        parser.add_argument("--input", required=True, help="Path to taqvion_hms_db_v11 export JSON")
        parser.add_argument("--dry-run", action="store_true", help="Validate without writing to DB")
        parser.add_argument("--checkpoint", default="", help="Optional JSON checkpoint file for resume")
        parser.add_argument("--report", default="", help="Optional JSON output path for verification report")

    def handle(self, *args, **options):
        input_path = Path(options["input"]).resolve()
        if not input_path.is_file():
            raise CommandError(f"Input file not found: {input_path}")

        data = json.loads(input_path.read_text(encoding="utf-8"))
        try:
            analysis = analyze_export_payload(data)
        except ValueError as exc:
            raise CommandError(str(exc)) from exc

        if analysis["duplicateEmails"]:
            raise CommandError(
                f"Duplicate normalized emails detected before import: {analysis['duplicateEmails']}"
            )

        if options["dry_run"]:
            self.stdout.write(self.style.SUCCESS(json.dumps(analysis, indent=2)))
            return

        checkpoint_path = Path(options["checkpoint"]).resolve() if options["checkpoint"] else None
        completed: set[str] = set()
        if checkpoint_path and checkpoint_path.is_file():
            completed = set(json.loads(checkpoint_path.read_text(encoding="utf-8")).get("completed", []))

        imported_counts: dict[str, int] = {}
        with connection.cursor() as cur:
            cur.execute("SELECT set_config('app.is_super_admin', 'true', true)")

        for col_key, table_name in COLLECTION_TABLE_MAP.items():
            if not SAFE_IDENT.match(table_name):
                raise CommandError(f"Invalid table identifier: {table_name}")
            if col_key in completed:
                imported_counts[col_key] = 0
                continue
            rows = data.get(col_key, [])
            with transaction.atomic():
                inserted = 0
                for item in rows:
                    rec_id = item.get("id")
                    if not rec_id:
                        continue
                    tenant_id = item.get("tenantId") or rec_id
                    if col_key == "tenants":
                        self._upsert_tenant(item)
                    elif col_key == "users":
                        self._upsert_user(item)
                    elif col_key == "memberships":
                        self._upsert_membership(item)
                    elif col_key == "auditEvents":
                        self._insert_audit_if_absent(item)
                    else:
                        self._upsert_generic(table_name, item, tenant_id)
                    inserted += 1
                imported_counts[col_key] = inserted

            completed.add(col_key)
            if checkpoint_path:
                checkpoint_path.write_text(
                    json.dumps({"completed": sorted(completed)}, indent=2),
                    encoding="utf-8",
                )

        report = {
            "status": "completed",
            "analysis": analysis,
            "importedCounts": imported_counts,
        }
        if options["report"]:
            Path(options["report"]).resolve().write_text(json.dumps(report, indent=2), encoding="utf-8")
        self.stdout.write(self.style.SUCCESS(json.dumps(report, indent=2)))

    def _upsert_tenant(self, item: dict) -> None:
        with connection.cursor() as cur:
            cur.execute(
                """
                INSERT INTO tenants
                  (id, tenant_id, name, legal_name, edition, subscription_status,
                   primary_contact_name, primary_contact_email, primary_contact_mobile,
                   modules, payload, created_at, created_by, updated_at, updated_by, version, deleted_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s,%s,%s,%s,%s,%s)
                ON CONFLICT (id) DO UPDATE SET
                  name = EXCLUDED.name,
                  subscription_status = EXCLUDED.subscription_status,
                  modules = EXCLUDED.modules,
                  payload = EXCLUDED.payload,
                  updated_at = EXCLUDED.updated_at,
                  version = EXCLUDED.version,
                  deleted_at = EXCLUDED.deleted_at
                """,
                [
                    item["id"],
                    item.get("tenantId", item["id"]),
                    item.get("name", ""),
                    item.get("legalName", item.get("name", "")),
                    item.get("edition", "standard"),
                    item.get("subscriptionStatus", "trial"),
                    item.get("primaryContactName", ""),
                    item.get("primaryContactEmail", "").strip().lower(),
                    item.get("primaryContactMobile", ""),
                    json.dumps(item.get("modules", {})),
                    json.dumps(item),
                    item.get("createdAt"),
                    item.get("createdBy", "migration"),
                    item.get("updatedAt"),
                    item.get("updatedBy", "migration"),
                    item.get("version", 1),
                    item.get("deletedAt"),
                ],
            )

    def _upsert_user(self, item: dict) -> None:
        sanitized = {k: v for k, v in item.items() if k != "passwordDemo"}
        raw_pw = str(item.get("passwordDemo", ""))
        pw_hash = make_password(raw_pw) if raw_pw else make_password(None)
        with connection.cursor() as cur:
            cur.execute(
                """
                INSERT INTO users
                  (id, home_tenant_id, full_name, email, mobile, password_hash, designation,
                   department_name, is_super_admin, is_active, is_demo_account,
                   password_reset_required, last_password_reset_at, payload,
                   created_at, created_by, updated_at, updated_by, version, deleted_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s,%s,%s,%s)
                ON CONFLICT (id) DO UPDATE SET
                  full_name = EXCLUDED.full_name,
                  mobile = EXCLUDED.mobile,
                  designation = EXCLUDED.designation,
                  is_active = EXCLUDED.is_active,
                  payload = EXCLUDED.payload,
                  updated_at = EXCLUDED.updated_at,
                  version = EXCLUDED.version,
                  deleted_at = EXCLUDED.deleted_at
                """,
                [
                    item["id"],
                    item.get("tenantId"),
                    item.get("fullName", ""),
                    item.get("email", "").strip().lower(),
                    item.get("mobile", ""),
                    pw_hash,
                    item.get("designation", ""),
                    item.get("departmentName"),
                    bool(item.get("isSuperAdmin", False)),
                    bool(item.get("isActive", True)),
                    bool(item.get("isDemoAccount", False)),
                    bool(item.get("passwordResetRequired", False)),
                    item.get("lastPasswordResetAt"),
                    json.dumps(sanitized),
                    item.get("createdAt"),
                    item.get("createdBy", "migration"),
                    item.get("updatedAt"),
                    item.get("updatedBy", "migration"),
                    item.get("version", 1),
                    item.get("deletedAt"),
                ],
            )

    def _upsert_membership(self, item: dict) -> None:
        st = item.get("status") or ("active" if item.get("isActive", True) else "inactive")
        with connection.cursor() as cur:
            cur.execute(
                """
                INSERT INTO memberships
                  (id, tenant_id, user_id, hospital_id, branch_id, allowed_branch_ids,
                   role_ids, department_name, is_active, status, revoked_at, revoked_reason,
                   payload, created_at, created_by, updated_at, updated_by, version, deleted_at)
                VALUES (%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s,%s,%s,%s)
                ON CONFLICT (id) DO UPDATE SET
                  role_ids = EXCLUDED.role_ids,
                  allowed_branch_ids = EXCLUDED.allowed_branch_ids,
                  is_active = EXCLUDED.is_active,
                  status = EXCLUDED.status,
                  revoked_at = EXCLUDED.revoked_at,
                  revoked_reason = EXCLUDED.revoked_reason,
                  payload = EXCLUDED.payload,
                  updated_at = EXCLUDED.updated_at,
                  version = EXCLUDED.version,
                  deleted_at = EXCLUDED.deleted_at
                """,
                [
                    item["id"],
                    item["tenantId"],
                    item["userId"],
                    item["hospitalId"],
                    item["branchId"],
                    json.dumps(item.get("allowedBranchIds", [])),
                    json.dumps(item.get("roleIds", [])),
                    item.get("departmentName"),
                    bool(item.get("isActive", True)),
                    st,
                    item.get("revokedAt"),
                    item.get("revokedReason"),
                    json.dumps(item),
                    item.get("createdAt"),
                    item.get("createdBy", "migration"),
                    item.get("updatedAt"),
                    item.get("updatedBy", "migration"),
                    item.get("version", 1),
                    item.get("deletedAt"),
                ],
            )

    def _insert_audit_if_absent(self, item: dict) -> None:
        with connection.cursor() as cur:
            cur.execute(
                """
                INSERT INTO audit_events
                  (id, tenant_id, hospital_id, branch_id, actor_id, actor_name, actor_role,
                   action, resource, record_id, summary, reason, timestamp, sequence,
                   payload, created_at, created_by, updated_at, updated_by, version, deleted_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s,%s,%s,%s)
                ON CONFLICT (id) DO NOTHING
                """,
                [
                    item["id"],
                    item.get("tenantId", "platform"),
                    item.get("hospitalId"),
                    item.get("branchId"),
                    item.get("actorId", ""),
                    item.get("actorName", ""),
                    item.get("actorRole", ""),
                    item.get("action", "update"),
                    item.get("resource", ""),
                    item.get("recordId", ""),
                    item.get("summary", ""),
                    item.get("reason"),
                    item.get("timestamp", item.get("createdAt")),
                    item.get("sequence", 1),
                    json.dumps(item),
                    item.get("createdAt"),
                    item.get("createdBy", "migration"),
                    item.get("updatedAt"),
                    item.get("updatedBy", "migration"),
                    item.get("version", 1),
                    item.get("deletedAt"),
                ],
            )

    def _upsert_generic(self, table_name: str, item: dict, tenant_id: str) -> None:
        with connection.cursor() as cur:
            cur.execute(
                f"""
                INSERT INTO {table_name}
                  (id, tenant_id, hospital_id, branch_id, payload,
                   created_at, created_by, updated_at, updated_by, version, deleted_at)
                VALUES (%s,%s,%s,%s,%s::jsonb,%s,%s,%s,%s,%s,%s)
                ON CONFLICT (id) DO UPDATE SET
                  payload = EXCLUDED.payload,
                  updated_at = EXCLUDED.updated_at,
                  version = EXCLUDED.version,
                  deleted_at = EXCLUDED.deleted_at
                """,
                [
                    item["id"],
                    tenant_id,
                    item.get("hospitalId"),
                    item.get("branchId"),
                    json.dumps(item),
                    item.get("createdAt"),
                    item.get("createdBy", "migration"),
                    item.get("updatedAt"),
                    item.get("updatedBy", "migration"),
                    item.get("version", 1),
                    item.get("deletedAt"),
                ],
            )
