"""DRF views matching the TAQVION HMS /api/v1/* contract with PostgreSQL RLS."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone

from django.contrib.auth.hashers import check_password, make_password
from django.db import IntegrityError, connection, transaction
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from .authentication import issue_access_token
from .models import HospitalMembership, RevokedToken, Tenant, UserAccount
from .permissions import is_verified_founder, require_permission


def _apply_rls(tenant_id: str, branch_id: str, is_super_admin: bool) -> None:
    with connection.cursor() as cur:
        cur.execute("SELECT set_config('app.current_tenant_id', %s, true)", [tenant_id])
        cur.execute("SELECT set_config('app.current_branch_id', %s, true)", [branch_id])
        cur.execute(
            "SELECT set_config('app.is_super_admin', %s, true)",
            ["true" if is_super_admin else "false"],
        )


def _load_role_permissions(tenant_id: str, role_id: str) -> tuple[str, str, list[str]]:
    with connection.cursor() as cur:
        cur.execute(
            """
            SELECT code, name, permissions
            FROM roles
            WHERE tenant_id = %s AND id = %s AND deleted_at IS NULL
            LIMIT 1
            """,
            [tenant_id, role_id],
        )
        row = cur.fetchone()
    if not row:
        return ("", "", [])
    code, name, perms = row
    if isinstance(perms, str):
        perms = json.loads(perms)
    return (code, name, list(perms or []))


class HealthView(APIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        db_ok = True
        try:
            with connection.cursor() as cur:
                cur.execute("SELECT 1")
                cur.fetchone()
        except Exception:
            db_ok = False
        return Response(
            {
                "status": "ok" if db_ok else "degraded",
                "backend": "django-postgresql-rls",
                "database": "connected" if db_ok else "unavailable",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            },
            status=status.HTTP_200_OK if db_ok else status.HTTP_503_SERVICE_UNAVAILABLE,
        )


class LoginView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        identifier = str(request.data.get("email") or request.data.get("identifier") or request.data.get("username") or "").strip().lower()
        password = str(request.data.get("password", ""))
        preferred_tenant_id = str(request.data.get("tenantId", "")).strip() or None

        if not identifier or not password:
            return Response(
                {"code": "VALIDATION_ERROR", "message": "Email/username and password are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if identifier == "superadmin@taqvion.ai":
            return Response(
                {"code": "INVALID_CREDENTIALS", "message": "Invalid email or password."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        user = UserAccount.objects.filter(email__iexact=identifier, deleted_at__isnull=True).first()
        if not user:
            # Support login via optional payload->>'username' for hospital owners & staff
            with connection.cursor() as cur:
                cur.execute(
                    """
                    SELECT id FROM users
                    WHERE LOWER(COALESCE(payload->>'username', '')) = %s
                      AND deleted_at IS NULL
                    LIMIT 1
                    """,
                    [identifier],
                )
                row = cur.fetchone()
            if row:
                user = UserAccount.objects.filter(id=row[0], deleted_at__isnull=True).first()

        if not user or not check_password(password, user.password_hash):
            return Response(
                {"code": "INVALID_CREDENTIALS", "message": "Invalid email/username or password."},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        if not user.is_active:
            return Response(
                {"code": "ACCOUNT_INACTIVE", "message": "This user account is deactivated."},
                status=status.HTTP_403_FORBIDDEN,
            )

        verified_super = is_verified_founder(user)

        with connection.cursor() as cur:
            # Query memberships using super-admin read strictly scoped to authenticated user_id
            cur.execute("SELECT set_config('app.is_super_admin', 'true', true)")
            cur.execute(
                """
                SELECT m.id, m.tenant_id, m.hospital_id, m.branch_id, m.allowed_branch_ids,
                       m.role_ids, m.is_active, m.status, t.name, t.subscription_status, h.name
                FROM memberships m
                JOIN tenants t ON t.id = m.tenant_id AND t.deleted_at IS NULL
                JOIN hospitals h ON h.id = m.hospital_id AND h.deleted_at IS NULL
                WHERE m.user_id = %s AND m.deleted_at IS NULL
                ORDER BY m.created_at ASC
                """,
                [user.id],
            )
            rows = cur.fetchall()

        usable = []
        for r in rows:
            (mem_id, t_id, h_id, b_id, allowed_b, r_ids, is_act, mem_status, t_name, sub_status, h_name) = r
            if not is_act or mem_status in ("inactive", "revoked"):
                continue
            if not verified_super and (t_id == "platform" or sub_status == "suspended"):
                continue
            role_list = json.loads(r_ids) if isinstance(r_ids, str) else list(r_ids or [])
            if not role_list:
                continue
            usable.append(
                {
                    "id": mem_id,
                    "tenant_id": t_id,
                    "tenant_name": t_name,
                    "hospital_id": h_id,
                    "hospital_name": h_name,
                    "branch_id": b_id,
                    "allowed_branch_ids": json.loads(allowed_b) if isinstance(allowed_b, str) else list(allowed_b or []),
                    "role_ids": role_list,
                }
            )

        if not usable:
            return Response(
                {"code": "NO_ACTIVE_MEMBERSHIP", "message": "No active hospital membership assigned."},
                status=status.HTTP_403_FORBIDDEN,
            )

        selected = next((u for u in usable if preferred_tenant_id and u["tenant_id"] == preferred_tenant_id), usable[0])
        _apply_rls(selected["tenant_id"], selected["branch_id"], verified_super)

        role_id = selected["role_ids"][0]
        role_code, role_name, perms = _load_role_permissions(selected["tenant_id"], role_id)
        if role_code == "super_admin" and not verified_super:
            return Response(
                {"code": "FORBIDDEN", "message": "Platform Super Admin access is restricted."},
                status=status.HTTP_403_FORBIDDEN,
            )
        membership_obj = HospitalMembership.objects.get(id=selected["id"])
        token, _jti, exp = issue_access_token(user, membership_obj, role_id, perms)

        return Response(
            {
                "accessToken": token,
                "expiresAt": exp.isoformat(),
                "session": {
                    "userId": user.id,
                    "userName": user.full_name,
                    "userEmail": user.email,
                    "tenantId": selected["tenant_id"],
                    "hospitalId": selected["hospital_id"],
                    "branchId": selected["branch_id"],
                    "allowedBranchIds": selected["allowed_branch_ids"],
                    "activeRoleId": role_id,
                    "activeRoleCode": role_code,
                    "activeRoleName": role_name,
                    "availableRoleIds": selected["role_ids"],
                    "permissions": perms,
                    "isSuperAdmin": verified_super,
                    "passwordResetRequired": user.password_reset_required,
                    "availableHospitals": [
                        {
                            "membershipId": m["id"],
                            "tenantId": m["tenant_id"],
                            "tenantName": m["tenant_name"],
                            "hospitalId": m["hospital_id"],
                            "hospitalName": m["hospital_name"],
                            "branchId": m["branch_id"],
                            "roleIds": m["role_ids"],
                        }
                        for m in usable
                    ],
                },
            }
        )


class LogoutView(APIView):
    def post(self, request):
        claims = request.taqvion_claims
        if claims.jti:
            RevokedToken.objects.create(
                jti=claims.jti,
                user_id=claims.user_id,
                reason="logout",
                revoked_at=datetime.now(timezone.utc),
                expires_at=datetime.now(timezone.utc) + timedelta(days=1),
            )
        return Response({"ok": True})


class LinkExistingUserView(APIView):
    permission_classes = [require_permission("users.create")]

    @transaction.atomic
    def post(self, request):
        claims = request.taqvion_claims
        _apply_rls(claims.tenant_id, claims.branch_id, claims.is_super_admin)

        email = str(request.data.get("email", "")).strip().lower()
        hospital_id = str(request.data.get("hospitalId", "")).strip() or claims.hospital_id
        branch_id = str(request.data.get("branchId", "")).strip() or claims.branch_id
        role_ids = list(request.data.get("roleIds", []))
        allowed_branch_ids = list(request.data.get("allowedBranchIds", [branch_id]))
        department_name = str(request.data.get("departmentName", "")).strip() or None

        if not email or not role_ids:
            return Response(
                {"code": "VALIDATION_ERROR", "message": "Email and at least one role are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user = UserAccount.objects.filter(email__iexact=email, deleted_at__isnull=True).first()
        if not user:
            return Response(
                {"code": "NOT_FOUND", "message": "No global user found with that email."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if not user.is_active:
            return Response(
                {"code": "USER_INACTIVE", "message": "User account is globally deactivated."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        mem_id = f"mem-{uuid.uuid4().hex[:12]}"
        now = datetime.now(timezone.utc)
        try:
            with connection.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO memberships
                      (id, tenant_id, user_id, hospital_id, branch_id, allowed_branch_ids,
                       role_ids, department_name, is_active, status, created_at, created_by,
                       updated_at, updated_by, version)
                    VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, true, 'active', %s, %s, %s, %s, 1)
                    """,
                    [
                        mem_id,
                        claims.tenant_id,
                        user.id,
                        hospital_id,
                        branch_id,
                        json.dumps(allowed_branch_ids),
                        json.dumps(role_ids),
                        department_name,
                        now,
                        claims.user_id,
                        now,
                        claims.user_id,
                    ],
                )
        except IntegrityError:
            return Response(
                {
                    "code": "DUPLICATE_MEMBERSHIP",
                    "message": "This user already has a membership in this hospital.",
                },
                status=status.HTTP_409_CONFLICT,
            )

        return Response(
            {
                "membershipId": mem_id,
                "userId": user.id,
                "email": user.email,
                "hospitalId": hospital_id,
                "status": "active",
            },
            status=status.HTTP_201_CREATED,
        )


class ResetPasswordView(APIView):
    permission_classes = [require_permission("users.update")]

    @transaction.atomic
    def post(self, request, user_id: str):
        claims = request.taqvion_claims
        _apply_rls(claims.tenant_id, claims.branch_id, claims.is_super_admin)

        new_password = str(request.data.get("newPassword", ""))
        require_change = bool(request.data.get("requireChangeOnNextLogin", True))
        if len(new_password) < 8:
            return Response(
                {"code": "VALIDATION_ERROR", "message": "Password must be at least 8 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Verify target user belongs to caller's tenant via active membership
        with connection.cursor() as cur:
            cur.execute(
                """
                SELECT 1 FROM memberships
                WHERE tenant_id = %s AND user_id = %s AND deleted_at IS NULL
                LIMIT 1
                """,
                [claims.tenant_id, user_id],
            )
            if not cur.fetchone() and not claims.is_super_admin:
                return Response(
                    {"code": "NOT_FOUND", "message": "User not found in this hospital."},
                    status=status.HTTP_404_NOT_FOUND,
                )

        target = UserAccount.objects.filter(id=user_id, deleted_at__isnull=True).first()
        if not target:
            return Response(
                {"code": "NOT_FOUND", "message": "User not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if not claims.is_super_admin and is_verified_founder(target):
            return Response(
                {"code": "FORBIDDEN", "message": "Cannot reset Platform Super Admin password."},
                status=status.HTTP_403_FORBIDDEN,
            )

        now = datetime.now(timezone.utc)
        UserAccount.objects.filter(id=user_id, deleted_at__isnull=True).update(
            password_hash=make_password(new_password),
            password_reset_required=require_change,
            last_password_reset_at=now,
            updated_at=now,
        )
        return Response({"userId": user_id, "resetAt": now.isoformat()})


class ChangePasswordView(APIView):
    """Authenticated self-service password change using Django's password hashing."""

    @transaction.atomic
    def post(self, request):
        claims = request.taqvion_claims
        current_password = str(request.data.get("currentPassword", ""))
        new_password = str(request.data.get("newPassword", ""))

        if len(new_password) < 8:
            return Response(
                {"code": "WEAK_PASSWORD", "message": "New password must be at least 8 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user = UserAccount.objects.filter(id=claims.user_id, deleted_at__isnull=True).first()
        if not user:
            return Response(
                {"code": "NOT_FOUND", "message": "Account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        if not user.password_reset_required and (
            not current_password or not check_password(current_password, user.password_hash)
        ):
            return Response(
                {"code": "INVALID_PASSWORD", "message": "Current password is incorrect."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        now = datetime.now(timezone.utc)
        UserAccount.objects.filter(id=user.id).update(
            password_hash=make_password(new_password),
            password_reset_required=False,
            last_password_reset_at=now,
            updated_at=now,
        )
        return Response({"ok": True, "changedAt": now.isoformat()})


class SyncRevisionView(APIView):
    def get(self, request):
        with connection.cursor() as cur:
            cur.execute("SELECT revision, updated_at FROM sync_state WHERE id = 1")
            row = cur.fetchone()
        rev, updated_at = row if row else (1, datetime.now(timezone.utc))
        return Response({"revision": int(rev), "updatedAt": updated_at.isoformat()})
