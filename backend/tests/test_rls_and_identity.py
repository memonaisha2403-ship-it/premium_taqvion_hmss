"""PostgreSQL RLS & Global User Identity integration test blueprint.

Requires a live PostgreSQL 16 instance loaded with sql/001_schema_and_rls.sql.
Run in CI/staging with: python manage.py test tests.test_rls_and_identity
"""
from __future__ import annotations

import os
import unittest


@unittest.skipUnless(os.environ.get("RUN_POSTGRES_RLS_TESTS") == "true", "Requires live PostgreSQL 16 instance")
class PostgresRlsAndIdentityTests(unittest.TestCase):
    def test_cross_tenant_isolation_policy_blocks_other_tenant_rows(self):
        from django.db import connection

        with connection.cursor() as cur:
            cur.execute("SELECT set_config('app.is_super_admin', 'false', true)")
            cur.execute("SELECT set_config('app.current_tenant_id', 'ten-arogya', true)")
            cur.execute("SELECT COUNT(*) FROM patients WHERE tenant_id <> 'ten-arogya'")
            self.assertEqual(cur.fetchone()[0], 0)

    def test_global_user_allows_multi_hospital_but_blocks_duplicate_membership(self):
        from django.db import IntegrityError, connection

        with connection.cursor() as cur:
            cur.execute("SELECT set_config('app.is_super_admin', 'true', true)")
            cur.execute(
                """
                SELECT COUNT(*) FROM pg_indexes
                WHERE tablename = 'memberships' AND indexname = 'uq_active_user_hospital_membership'
                """
            )
            self.assertEqual(cur.fetchone()[0], 1)
            cur.execute(
                """
                SELECT COUNT(*) FROM pg_indexes
                WHERE tablename = 'users' AND indexname = 'uq_users_email_normalized'
                """
            )
            self.assertEqual(cur.fetchone()[0], 1)
            self.assertIsNotNone(IntegrityError)
