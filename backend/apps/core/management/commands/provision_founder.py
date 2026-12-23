"""Management command to securely provision the single private TAQVION founder account.

Uses Django's password hasher (make_password) and reads FOUNDER_EMAIL and
FOUNDER_INITIAL_PASSWORD exclusively from server environment variables.
Never hardcodes or prints credentials.
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone

from django.contrib.auth.hashers import make_password
from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction


class Command(BaseCommand):
    help = "Provision the private TAQVION founder super_admin account and revoke legacy demo super admin access."

    @transaction.atomic
    def handle(self, *args, **options):
        founder_email = os.environ.get("FOUNDER_EMAIL", "taqvion91@gmail.com").strip().lower()
        initial_password = os.environ.get("FOUNDER_INITIAL_PASSWORD", "")

        if len(initial_password) < 8:
            raise CommandError(
                "FOUNDER_INITIAL_PASSWORD environment variable must be set (minimum 8 characters)."
            )

        now = datetime.now(timezone.utc)
        password_hash = make_password(initial_password)
        founder_id = "usr-founder-super"
        founder_mem_id = "mem-founder-super"

        with connection.cursor() as cur:
            cur.execute("SELECT set_config('app.is_super_admin', 'true', true)")

            # Revoke legacy demo super admin and any unintended super_admin accounts
            cur.execute(
                """
                UPDATE users
                SET is_super_admin = FALSE,
                    is_active = FALSE,
                    is_demo_account = FALSE,
                    updated_at = %s
                WHERE (id = 'usr-super' OR LOWER(email) = 'superadmin@taqvion.ai'
                       OR (is_super_admin = TRUE AND LOWER(email) <> %s))
                  AND deleted_at IS NULL
                """,
                [now, founder_email],
            )
            cur.execute(
                """
                UPDATE memberships
                SET is_active = FALSE,
                    status = 'revoked',
                    revoked_at = %s,
                    revoked_reason = 'Legacy demo super admin access revoked',
                    updated_at = %s
                WHERE user_id IN (
                    SELECT id FROM users
                    WHERE id = 'usr-super' OR LOWER(email) = 'superadmin@taqvion.ai'
                )
                """,
                [now, now],
            )

            # Upsert the single private founder account with Django-hashed password
            cur.execute(
                """
                INSERT INTO users
                  (id, home_tenant_id, full_name, email, mobile, password_hash,
                   designation, is_super_admin, is_active, is_demo_account,
                   password_reset_required, payload, created_at, updated_at, version)
                VALUES
                  (%s, 'platform', 'TAQVION Founder', %s, '9900000000', %s,
                   'Founder & Platform Super Admin', TRUE, TRUE, FALSE,
                   TRUE, %s::jsonb, %s, %s, 1)
                ON CONFLICT (id) DO UPDATE SET
                  email = EXCLUDED.email,
                  password_hash = EXCLUDED.password_hash,
                  is_super_admin = TRUE,
                  is_active = TRUE,
                  is_demo_account = FALSE,
                  password_reset_required = TRUE,
                  updated_at = EXCLUDED.updated_at,
                  version = users.version + 1
                """,
                [
                    founder_id,
                    founder_email,
                    password_hash,
                    json.dumps({"username": "taqvion.founder"}),
                    now,
                    now,
                ],
            )

            cur.execute(
                """
                INSERT INTO memberships
                  (id, tenant_id, user_id, hospital_id, branch_id, allowed_branch_ids,
                   role_ids, is_active, status, created_at, created_by, updated_at, updated_by, version)
                VALUES
                  (%s, 'platform', %s, 'platform', 'platform', '["platform"]'::jsonb,
                   '["role-platform-super"]'::jsonb, TRUE, 'active', %s, 'system', %s, 'system', 1)
                ON CONFLICT (id) DO UPDATE SET
                  is_active = TRUE,
                  status = 'active',
                  role_ids = '["role-platform-super"]'::jsonb,
                  updated_at = EXCLUDED.updated_at
                """,
                [founder_mem_id, founder_id, now, now],
            )

        self.stdout.write(
            self.style.SUCCESS(
                f"Private founder super_admin account provisioned for {founder_email} (password change required on first login)."
            )
        )
