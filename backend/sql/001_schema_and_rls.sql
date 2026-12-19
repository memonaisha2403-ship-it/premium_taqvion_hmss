-- TAQVION HMS – PostgreSQL 16 Complete Schema, Multi-Tenant RLS & Integrity Triggers
-- Covers EVERY collection in HmsDatabase (schemaVersion 11) with zero competing backends.
-- Execute once on a clean database (also mounted into docker-entrypoint-initdb.d).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- =============================================================================
-- 1. GLOBAL IDENTITY & PLATFORM TABLES (no single-tenant RLS on users/tenants)
-- =============================================================================

CREATE TABLE IF NOT EXISTS tenants (
  id                     TEXT PRIMARY KEY,
  tenant_id              TEXT NOT NULL,
  name                   TEXT NOT NULL,
  legal_name             TEXT NOT NULL,
  edition                TEXT NOT NULL,
  subscription_status    TEXT NOT NULL CHECK (subscription_status IN ('trial', 'active', 'past_due', 'suspended', 'cancelled')),
  primary_contact_name   TEXT NOT NULL,
  primary_contact_email  TEXT NOT NULL,
  primary_contact_mobile TEXT NOT NULL,
  modules                JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload                JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by             TEXT NOT NULL,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by             TEXT NOT NULL,
  version                INTEGER NOT NULL DEFAULT 1,
  deleted_at             TIMESTAMPTZ
);

-- Global User Identity (ONE row per human email across all hospitals)
CREATE TABLE IF NOT EXISTS users (
  id                      TEXT PRIMARY KEY,
  home_tenant_id          TEXT REFERENCES tenants(id),
  full_name               TEXT NOT NULL,
  email                   TEXT NOT NULL,
  mobile                  TEXT NOT NULL,
  password_hash           TEXT NOT NULL,
  designation             TEXT NOT NULL DEFAULT '',
  department_name         TEXT,
  is_super_admin          BOOLEAN NOT NULL DEFAULT FALSE,
  is_active               BOOLEAN NOT NULL DEFAULT TRUE,
  is_demo_account         BOOLEAN NOT NULL DEFAULT FALSE,
  password_reset_required BOOLEAN NOT NULL DEFAULT FALSE,
  last_password_reset_at  TIMESTAMPTZ,
  payload                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by              TEXT NOT NULL,
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by              TEXT NOT NULL,
  version                 INTEGER NOT NULL DEFAULT 1,
  deleted_at              TIMESTAMPTZ
);

-- Enforce globally unique normalized email (excluding soft-deleted archived rows if recreated cleanly)
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_normalized
  ON users (LOWER(BTRIM(email)))
  WHERE deleted_at IS NULL;

-- JWT revocation blacklist (logout / forced password reset / membership revoke)
CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti         TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  reason      TEXT NOT NULL DEFAULT 'logout',
  revoked_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires ON revoked_tokens (expires_at);

-- Server-side idempotency registry for client offline/optimistic mutations
CREATE TABLE IF NOT EXISTS sync_mutations (
  client_mutation_id TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL,
  actor_user_id      TEXT NOT NULL,
  endpoint           TEXT NOT NULL,
  base_revision      BIGINT,
  result_revision    BIGINT NOT NULL,
  status_code        INTEGER NOT NULL DEFAULT 200,
  response_summary   JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Global monotonic DB revision counter for live multi-device sync
CREATE TABLE IF NOT EXISTS sync_state (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  revision   BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO sync_state (id, revision) VALUES (1, 1) ON CONFLICT (id) DO NOTHING;

-- =============================================================================
-- 2. CORE ORGANIZATION, MEMBERSHIPS, RBAC & NUMBERING
-- =============================================================================

CREATE TABLE IF NOT EXISTS hospitals (
  id                  TEXT PRIMARY KEY,
  tenant_id           TEXT NOT NULL REFERENCES tenants(id),
  name                TEXT NOT NULL,
  code                TEXT NOT NULL,
  registration_number TEXT NOT NULL DEFAULT '',
  gstin               TEXT NOT NULL DEFAULT '',
  phone               TEXT NOT NULL DEFAULT '',
  email               TEXT NOT NULL DEFAULT '',
  address             JSONB NOT NULL DEFAULT '{}'::jsonb,
  letterhead          JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload             JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by          TEXT NOT NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by          TEXT NOT NULL,
  version             INTEGER NOT NULL DEFAULT 1,
  deleted_at          TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS branches (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  name        TEXT NOT NULL,
  code        TEXT NOT NULL,
  is_main     BOOLEAN NOT NULL DEFAULT FALSE,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by  TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS departments (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  branch_id   TEXT NOT NULL REFERENCES branches(id),
  name        TEXT NOT NULL,
  code        TEXT NOT NULL,
  type        TEXT NOT NULL,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by  TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS roles (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  code        TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_system   BOOLEAN NOT NULL DEFAULT FALSE,
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by  TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted_at  TIMESTAMPTZ
);

-- Hospital-specific Membership (links one global User to one or many hospitals!)
CREATE TABLE IF NOT EXISTS memberships (
  id                 TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL REFERENCES tenants(id),
  user_id            TEXT NOT NULL REFERENCES users(id),
  hospital_id        TEXT NOT NULL REFERENCES hospitals(id),
  branch_id          TEXT NOT NULL REFERENCES branches(id),
  allowed_branch_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  role_ids           JSONB NOT NULL DEFAULT '[]'::jsonb,
  department_name    TEXT,
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'revoked')),
  revoked_at         TIMESTAMPTZ,
  revoked_reason     TEXT,
  payload            JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by         TEXT NOT NULL,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by         TEXT NOT NULL,
  version            INTEGER NOT NULL DEFAULT 1,
  deleted_at         TIMESTAMPTZ
);

-- Prevent duplicate active/inactive memberships for the same user inside the same hospital
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_user_hospital_membership
  ON memberships (user_id, tenant_id, hospital_id)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS numbering_configs (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id),
  hospital_id    TEXT NOT NULL,
  branch_id      TEXT NOT NULL,
  entity_type    TEXT NOT NULL,
  prefix         TEXT NOT NULL,
  financial_year TEXT NOT NULL,
  padding        INTEGER NOT NULL DEFAULT 5,
  next_sequence  INTEGER NOT NULL DEFAULT 1,
  payload        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by     TEXT NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by     TEXT NOT NULL,
  version        INTEGER NOT NULL DEFAULT 1,
  deleted_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_numbering_series
  ON numbering_configs (tenant_id, branch_id, entity_type, financial_year)
  WHERE deleted_at IS NULL;

-- Gap-free sequential allocator (UHID, Bill, Receipt, Lab Accession, IPD, ER, OT, etc.)
CREATE OR REPLACE FUNCTION allocate_number(
  p_tenant_id   TEXT,
  p_branch_id   TEXT,
  p_entity_type TEXT,
  p_actor_id    TEXT
) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
  v_cfg numbering_configs%ROWTYPE;
  v_seq INTEGER;
BEGIN
  SELECT * INTO v_cfg
  FROM numbering_configs
  WHERE tenant_id = p_tenant_id
    AND branch_id = p_branch_id
    AND entity_type = p_entity_type
    AND deleted_at IS NULL
  ORDER BY financial_year DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Numbering config missing for tenant %, branch %, entity %', p_tenant_id, p_branch_id, p_entity_type;
  END IF;

  v_seq := v_cfg.next_sequence;
  UPDATE numbering_configs
  SET next_sequence = next_sequence + 1,
      version = version + 1,
      updated_at = NOW(),
      updated_by = p_actor_id
  WHERE id = v_cfg.id;

  RETURN v_cfg.prefix || '/' || v_cfg.financial_year || '/' || LPAD(v_seq::TEXT, v_cfg.padding, '0');
END;
$$;

-- =============================================================================
-- 3. CORE CLINICAL, BED, OPD, IPD, BILLING & AUDIT TABLES WITH STRONG CONSTRAINTS
-- =============================================================================

CREATE TABLE IF NOT EXISTS beds (
  id               TEXT PRIMARY KEY,
  tenant_id        TEXT NOT NULL REFERENCES tenants(id),
  hospital_id      TEXT NOT NULL,
  branch_id        TEXT NOT NULL,
  department_id    TEXT,
  ward_name        TEXT NOT NULL,
  ward_type        TEXT NOT NULL,
  room_number      TEXT NOT NULL,
  bed_code         TEXT NOT NULL,
  status           TEXT NOT NULL,
  daily_rate_paise BIGINT NOT NULL DEFAULT 0,
  payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by       TEXT NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by       TEXT NOT NULL,
  version          INTEGER NOT NULL DEFAULT 1,
  deleted_at       TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS patients (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  hospital_id     TEXT,
  branch_id       TEXT,
  uhid            TEXT NOT NULL,
  full_name       TEXT NOT NULL,
  mobile          TEXT,
  gender          TEXT,
  payer_class     TEXT,
  payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by      TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by      TEXT NOT NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  deleted_at      TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_patients_uhid
  ON patients (tenant_id, uhid) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS ipd_admissions (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  hospital_id TEXT,
  branch_id   TEXT,
  ipd_number  TEXT NOT NULL,
  patient_id  TEXT NOT NULL,
  bed_id      TEXT NOT NULL,
  doctor_id   TEXT,
  status      TEXT NOT NULL,
  payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by  TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted_at  TIMESTAMPTZ
);
-- Prevent double-bed assignment at the database layer
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_bed_occupant
  ON ipd_admissions (tenant_id, bed_id)
  WHERE status <> 'discharged' AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS charges (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id),
  hospital_id    TEXT,
  branch_id      TEXT,
  patient_id     TEXT,
  source_type    TEXT,
  source_ref_id  TEXT,
  amount_paise   BIGINT NOT NULL DEFAULT 0,
  status         TEXT,
  payload        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by     TEXT NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by     TEXT NOT NULL,
  version        INTEGER NOT NULL DEFAULT 1,
  deleted_at     TIMESTAMPTZ
);
-- Idempotent charge posting
CREATE UNIQUE INDEX IF NOT EXISTS uq_charge_source_ref
  ON charges (tenant_id, source_type, source_ref_id)
  WHERE source_type IS NOT NULL AND source_ref_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS doctor_schedules (
  id               TEXT PRIMARY KEY,
  tenant_id        TEXT NOT NULL REFERENCES tenants(id),
  hospital_id      TEXT,
  branch_id        TEXT,
  doctor_id        TEXT NOT NULL,
  department_name  TEXT NOT NULL DEFAULT '',
  room_number      TEXT NOT NULL DEFAULT '',
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by       TEXT NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by       TEXT NOT NULL,
  version          INTEGER NOT NULL DEFAULT 1,
  deleted_at       TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_doctor_branch_schedule
  ON doctor_schedules (tenant_id, doctor_id, branch_id)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS appointments (
  id               TEXT PRIMARY KEY,
  tenant_id        TEXT NOT NULL REFERENCES tenants(id),
  hospital_id      TEXT,
  branch_id        TEXT,
  patient_id       TEXT,
  doctor_id        TEXT,
  appointment_date DATE,
  slot_time        TEXT,
  status           TEXT,
  payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by       TEXT NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by       TEXT NOT NULL,
  version          INTEGER NOT NULL DEFAULT 1,
  deleted_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_appointments_doctor_date
  ON appointments (tenant_id, doctor_id, appointment_date)
  WHERE deleted_at IS NULL;

-- Append-only tamper-evident Audit Trail with SHA-256 chain hash
CREATE TABLE IF NOT EXISTS audit_events (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL,
  hospital_id TEXT,
  branch_id   TEXT,
  actor_id    TEXT NOT NULL,
  actor_name  TEXT NOT NULL,
  actor_role  TEXT NOT NULL,
  action      TEXT NOT NULL,
  resource    TEXT NOT NULL,
  record_id   TEXT NOT NULL,
  summary     TEXT NOT NULL,
  reason      TEXT,
  timestamp   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sequence    BIGINT NOT NULL,
  prev_hash   TEXT NOT NULL DEFAULT '',
  row_hash    TEXT NOT NULL DEFAULT '',
  payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by  TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted_at  TIMESTAMPTZ
);

CREATE OR REPLACE FUNCTION audit_events_immutable_and_chain()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_prev TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'audit_events is strictly append-only; UPDATE and DELETE are forbidden.';
  END IF;
  SELECT row_hash INTO v_prev
  FROM audit_events
  WHERE tenant_id = NEW.tenant_id
  ORDER BY sequence DESC
  LIMIT 1;
  NEW.prev_hash := COALESCE(v_prev, 'GENESIS');
  NEW.row_hash := encode(digest(
    NEW.prev_hash || '|' || NEW.tenant_id || '|' || NEW.sequence::TEXT || '|' ||
    NEW.actor_id || '|' || NEW.action || '|' || NEW.resource || '|' || NEW.record_id || '|' ||
    NEW.summary || '|' || NEW.timestamp::TEXT,
    'sha256'
  ), 'hex');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_events_guard ON audit_events;
CREATE TRIGGER trg_audit_events_guard
  BEFORE INSERT OR UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_immutable_and_chain();

-- =============================================================================
-- 4. REMAINING HmsDatabase COLLECTIONS (1:1 complete parity with store.ts)
-- =============================================================================

DO $$
DECLARE
  tbl TEXT;
  all_tables TEXT[] := ARRAY[
    'services', 'price_versions', 'invoices', 'invoice_lines',
    'patient_identifiers', 'consents', 'merge_requests',
    'doctor_leaves', 'waitlist', 'queue_tokens', 'vitals',
    'specialty_templates', 'encounters', 'allergies', 'problems',
    'vaccinations', 'health_readings', 'clinical_orders', 'prescriptions',
    'prescription_templates', 'clinical_documents', 'lab_results',
    'lab_test_catalog', 'lab_work_orders', 'lab_report_versions', 'lab_qc_entries',
    'formulary_drugs', 'stock_batches', 'pharmacy_dispenses', 'pharmacy_returns',
    'narcotic_register', 'vendors', 'store_items', 'indents', 'purchase_orders',
    'grns', 'stock_adjustments', 'stock_takes',
    'billing_documents', 'payment_records', 'deposits', 'credit_notes',
    'discount_requests', 'refund_requests', 'packages', 'cashier_closings',
    'ipd_stays', 'payers', 'insurance_policies', 'insurance_claims',
    'bed_transfers', 'ipd_round_notes', 'nursing_care_plans', 'ipd_vitals_io',
    'mar_schedules', 'mar_admin_records', 'nursing_risk_assessments', 'sbar_handovers',
    'discharge_clearances', 'discharge_summaries',
    'er_encounters', 'icu_flowsheets', 'news2_alerts', 'ot_rooms', 'ot_bookings',
    'rad_report_templates', 'rad_orders',
    'blood_donors', 'blood_units', 'blood_crossmatches', 'transfusion_reactions',
    'cssd_sets', 'cssd_cycles', 'diet_orders', 'hk_tasks', 'linen_logs', 'bmw_logs',
    'facility_tickets', 'biomed_assets', 'biomed_service_logs', 'biomed_breakdowns',
    'ambulance_vehicles', 'ambulance_trips', 'mortuary_records',
    'hai_cases', 'hand_hygiene_audits', 'quality_indicators', 'quality_incidents',
    'quality_checklists', 'controlled_documents', 'grievance_tickets',
    'hr_employees', 'hr_roster_shifts', 'hr_attendance', 'hr_leaves', 'hr_payroll_runs',
    'ai_feature_configs', 'ai_interaction_logs', 'scheduled_reports',
    'patient_portal_prefs', 'otp_challenges',
    'teleconsult_schedules', 'teleconsult_policies', 'teleconsult_sessions',
    'teleconsult_messages', 'teleconsult_shared_files', 'teleconsult_notifications',
    'abdm_care_contexts', 'abdm_consent_artefacts',
    'dpdp_requests', 'dpdp_breach_logs', 'dpdp_retention_rules',
    'offline_sync_queue', 'break_glass_events'
  ];
BEGIN
  FOREACH tbl IN ARRAY all_tables LOOP
    EXECUTE format($sql$
      CREATE TABLE IF NOT EXISTS %I (
        id          TEXT PRIMARY KEY,
        tenant_id   TEXT NOT NULL REFERENCES tenants(id),
        hospital_id TEXT,
        branch_id   TEXT,
        payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_by  TEXT NOT NULL,
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by  TEXT NOT NULL,
        version     INTEGER NOT NULL DEFAULT 1,
        deleted_at  TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS %I ON %I (tenant_id) WHERE deleted_at IS NULL;
      CREATE INDEX IF NOT EXISTS %I ON %I (tenant_id, branch_id) WHERE deleted_at IS NULL;
    $sql$, tbl, 'idx_' || tbl || '_tenant', tbl, 'idx_' || tbl || '_branch', tbl);
  END LOOP;
END $$;

-- =============================================================================
-- 5. ENABLE & FORCE ROW LEVEL SECURITY ON EVERY TENANT-SCOPED TABLE
-- =============================================================================

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT table_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name = 'tenant_id'
      AND table_name NOT IN ('tenants')
    GROUP BY table_name
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', r.table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', r.table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I;', r.table_name);
    EXECUTE format($pol$
      CREATE POLICY tenant_isolation_policy ON %I
      USING (
        current_setting('app.is_super_admin', true) = 'true'
        OR tenant_id = current_setting('app.current_tenant_id', true)
      )
      WITH CHECK (
        current_setting('app.is_super_admin', true) = 'true'
        OR tenant_id = current_setting('app.current_tenant_id', true)
      );
    $pol$, r.table_name);
  END LOOP;
END $$;
