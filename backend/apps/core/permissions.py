"""RBAC permission helpers verifying resource.action codes and private founder super_admin."""
import os
from rest_framework import permissions


def get_founder_email() -> str:
    return os.environ.get("FOUNDER_EMAIL", "taqvion91@gmail.com").strip().lower()


def is_verified_founder(user) -> bool:
    if not user or not getattr(user, "is_active", False):
        return False
    email = str(getattr(user, "email", "")).strip().lower()
    return bool(getattr(user, "is_super_admin", False)) and email == get_founder_email()


class IsPlatformSuperAdmin(permissions.BasePermission):
    """Restrict platform-level administration strictly to the authorized TAQVION founder."""

    def has_permission(self, request, view) -> bool:
        claims = getattr(request, "taqvion_claims", None)
        if not claims:
            return False
        return bool(claims.is_super_admin) and claims.email.strip().lower() == get_founder_email()


def require_permission(permission_code: str):
    class HasTaqvionPermission(permissions.BasePermission):
        def has_permission(self, request, view) -> bool:
            claims = getattr(request, "taqvion_claims", None)
            if not claims:
                return False
            if claims.is_super_admin and claims.email.strip().lower() == get_founder_email():
                return True
            return permission_code in claims.permissions

    return HasTaqvionPermission
