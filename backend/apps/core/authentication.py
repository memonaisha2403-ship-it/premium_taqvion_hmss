"""JWT authentication with revocation table check and tenant/membership verification."""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import jwt
from django.conf import settings
from rest_framework import authentication, exceptions

from .models import HospitalMembership, RevokedToken, UserAccount
from .permissions import is_verified_founder


@dataclass
class TokenClaims:
    user_id: str
    email: str
    tenant_id: str
    hospital_id: str
    branch_id: str
    membership_id: str
    role_id: str
    permissions: list[str]
    is_super_admin: bool
    jti: str


def issue_access_token(
    user: UserAccount,
    membership: HospitalMembership | None,
    role_id: str,
    permissions: list[str],
) -> tuple[str, str, datetime]:
    now = datetime.now(timezone.utc)
    exp = now + settings.SIMPLE_JWT["ACCESS_TOKEN_LIFETIME"]
    jti = str(uuid.uuid4())
    verified_super = is_verified_founder(user)
    payload = {
        "sub": user.id,
        "email": user.email,
        "tenant_id": membership.tenant_id if membership else (user.home_tenant_id or ""),
        "hospital_id": membership.hospital_id if membership else "",
        "branch_id": membership.branch_id if membership else "",
        "membership_id": membership.id if membership else "",
        "role_id": role_id,
        "permissions": permissions,
        "is_super_admin": verified_super,
        "jti": jti,
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    token = jwt.encode(payload, settings.SECRET_KEY, algorithm="HS256")
    return token, jti, exp


class TaqvionJWTAuthentication(authentication.BaseAuthentication):
    keyword = "Bearer"

    def authenticate(self, request):
        header = request.headers.get("Authorization", "")
        if not header.startswith(f"{self.keyword} "):
            return None
        raw_token = header[len(self.keyword) + 1 :].strip()
        if not raw_token:
            return None
        try:
            decoded = jwt.decode(raw_token, settings.SECRET_KEY, algorithms=["HS256"])
        except jwt.PyJWTError as exc:
            raise exceptions.AuthenticationFailed(f"Invalid or expired token: {exc}") from exc

        jti = decoded.get("jti", "")
        if jti and RevokedToken.objects.filter(jti=jti).exists():
            raise exceptions.AuthenticationFailed("Token has been revoked.")

        user = UserAccount.objects.filter(id=decoded.get("sub"), deleted_at__isnull=True).first()
        if not user or not user.is_active:
            raise exceptions.AuthenticationFailed("User account is inactive or missing.")
        if user.email.strip().lower() == "superadmin@taqvion.ai":
            raise exceptions.AuthenticationFailed("Legacy demo super admin access is revoked.")

        claims = TokenClaims(
            user_id=user.id,
            email=user.email,
            tenant_id=decoded.get("tenant_id", ""),
            hospital_id=decoded.get("hospital_id", ""),
            branch_id=decoded.get("branch_id", ""),
            membership_id=decoded.get("membership_id", ""),
            role_id=decoded.get("role_id", ""),
            permissions=list(decoded.get("permissions", [])),
            is_super_admin=is_verified_founder(user),
            jti=jti,
        )
        request.taqvion_claims = claims
        return (user, claims)
