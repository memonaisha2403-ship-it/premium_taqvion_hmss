"""PostgreSQL Row-Level Security transaction context middleware."""
from __future__ import annotations

from django.db import connection


class TenantRlsMiddleware:
    """Binds tenant/super-admin context variables for the current DB transaction.

    Note: SET LOCAL scopes the variable strictly to the active transaction so
    connection pooling never leaks tenant state between requests.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        claims = getattr(request, "taqvion_claims", None)
        with connection.cursor() as cursor:
            if claims:
                cursor.execute("SELECT set_config('app.current_tenant_id', %s, true)", [claims.tenant_id])
                cursor.execute("SELECT set_config('app.current_branch_id', %s, true)", [claims.branch_id])
                cursor.execute(
                    "SELECT set_config('app.is_super_admin', %s, true)",
                    ["true" if claims.is_super_admin else "false"],
                )
            else:
                cursor.execute("SELECT set_config('app.current_tenant_id', '', true)")
                cursor.execute("SELECT set_config('app.current_branch_id', '', true)")
                cursor.execute("SELECT set_config('app.is_super_admin', 'false', true)")
        return self.get_response(request)
