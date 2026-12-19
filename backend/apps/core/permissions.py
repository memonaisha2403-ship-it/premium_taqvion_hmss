"""RBAC permission helper verifying resource.action codes from JWT claims."""
from rest_framework import permissions


def require_permission(permission_code: str):
    class HasTaqvionPermission(permissions.BasePermission):
        def has_permission(self, request, view) -> bool:
            claims = getattr(request, "taqvion_claims", None)
            if not claims:
                return False
            if claims.is_super_admin:
                return True
            return permission_code in claims.permissions

    return HasTaqvionPermission
