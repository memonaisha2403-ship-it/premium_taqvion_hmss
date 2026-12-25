-- =============================================================================
-- Migration 002: Doctor-Wise Individual Google Meet Configurations (No-API Mode)
-- =============================================================================
-- Adds persistent, tenant- and branch-isolated storage for manual per-doctor
-- Google Meet URLs encrypted at rest (AES-256-GCM). Uses a keyed HMAC url_hash
-- for active duplicate prevention across doctors in the same hospital.

CREATE TABLE IF NOT EXISTS doctor_video_meeting_configs (
    id                      TEXT PRIMARY KEY,
    tenant_id               TEXT NOT NULL REFERENCES tenants(id),
    hospital_id             TEXT NOT NULL,
    branch_id               TEXT NOT NULL,
    doctor_id               TEXT NOT NULL,
    provider                TEXT NOT NULL DEFAULT 'google_meet_manual'
                            CHECK (provider IN ('google_meet_manual')),
    meeting_url_encrypted   TEXT NOT NULL,
    url_hash                TEXT NOT NULL,
    masked_url              TEXT NOT NULL,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by              TEXT NOT NULL,
    created_by_name         TEXT,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by              TEXT NOT NULL,
    updated_by_name         TEXT,
    deleted_at              TIMESTAMPTZ
);

-- One non-deleted meeting configuration per (tenant, hospital, branch, doctor)
CREATE UNIQUE INDEX IF NOT EXISTS uq_doctor_video_meeting_cfg_scope
    ON doctor_video_meeting_configs (tenant_id, hospital_id, branch_id, doctor_id)
    WHERE deleted_at IS NULL;

-- Prevent accidental reuse of the same active Google Meet URL across different doctors in the same hospital
CREATE UNIQUE INDEX IF NOT EXISTS uq_doctor_video_meeting_cfg_active_url
    ON doctor_video_meeting_configs (tenant_id, hospital_id, url_hash)
    WHERE deleted_at IS NULL AND is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_doctor_video_meeting_cfg_lookup
    ON doctor_video_meeting_configs (tenant_id, hospital_id, branch_id)
    WHERE deleted_at IS NULL AND is_active = TRUE;

ALTER TABLE doctor_video_meeting_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE doctor_video_meeting_configs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS doctor_video_meeting_configs_tenant_isolation ON doctor_video_meeting_configs;
CREATE POLICY doctor_video_meeting_configs_tenant_isolation
    ON doctor_video_meeting_configs
    USING (tenant_id = current_setting('app.current_tenant_id', true))
    WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true));
