"""Unit checks for migration analyzer (runs cleanly without PostgreSQL)."""
from __future__ import annotations

import unittest

from apps.migration.management.commands.import_taqvion_export import (
    COLLECTION_TABLE_MAP,
    analyze_export_payload,
)


class MigrationAnalyzerTests(unittest.TestCase):
    def test_valid_payload_counts_and_no_orphans(self):
        payload = {
            "schemaVersion": 11,
            "tenants": [{"id": "ten-1"}],
            "users": [{"id": "usr-1", "email": " Dr.A@Hospital.in ", "deletedAt": None}],
            "memberships": [{"id": "mem-1", "userId": "usr-1", "tenantId": "ten-1"}],
        }
        report = analyze_export_payload(payload)
        self.assertEqual(report["totalRecords"], 3)
        self.assertEqual(report["duplicateEmails"], [])
        self.assertEqual(report["orphanMemberships"], [])
        self.assertGreaterEqual(len(COLLECTION_TABLE_MAP), 120)

    def test_detects_normalized_duplicate_emails(self):
        payload = {
            "schemaVersion": 11,
            "tenants": [{"id": "ten-1"}],
            "users": [
                {"id": "usr-1", "email": "dup@example.com", "deletedAt": None},
                {"id": "usr-2", "email": "  DUP@EXAMPLE.COM ", "deletedAt": None},
            ],
            "memberships": [],
        }
        report = analyze_export_payload(payload)
        self.assertEqual(report["duplicateEmails"], ["dup@example.com"])


if __name__ == "__main__":
    unittest.main()
