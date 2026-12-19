"""Unmanaged ORM bindings matching sql/001_schema_and_rls.sql (RLS-enforced)."""
from django.db import models


class Tenant(models.Model):
    id = models.TextField(primary_key=True)
    tenant_id = models.TextField()
    name = models.TextField()
    legal_name = models.TextField()
    edition = models.TextField()
    subscription_status = models.TextField()
    primary_contact_name = models.TextField()
    primary_contact_email = models.TextField()
    primary_contact_mobile = models.TextField()
    modules = models.JSONField(default=dict)
    payload = models.JSONField(default=dict)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()
    version = models.IntegerField(default=1)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "tenants"


class UserAccount(models.Model):
    """Global human user identity (one row per normalized email across all hospitals)."""

    id = models.TextField(primary_key=True)
    home_tenant_id = models.TextField(null=True, blank=True)
    full_name = models.TextField()
    email = models.TextField()
    mobile = models.TextField()
    password_hash = models.TextField()
    designation = models.TextField(default="")
    department_name = models.TextField(null=True, blank=True)
    is_super_admin = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    is_demo_account = models.BooleanField(default=False)
    password_reset_required = models.BooleanField(default=False)
    last_password_reset_at = models.DateTimeField(null=True, blank=True)
    payload = models.JSONField(default=dict)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()
    version = models.IntegerField(default=1)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "users"

    @property
    def is_authenticated(self) -> bool:
        return True


class HospitalMembership(models.Model):
    """Hospital-specific access link between a global UserAccount and a Hospital/Tenant."""

    id = models.TextField(primary_key=True)
    tenant_id = models.TextField()
    user = models.ForeignKey(UserAccount, on_delete=models.DO_NOTHING, db_column="user_id")
    hospital_id = models.TextField()
    branch_id = models.TextField()
    allowed_branch_ids = models.JSONField(default=list)
    role_ids = models.JSONField(default=list)
    department_name = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    status = models.TextField(default="active")
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_reason = models.TextField(null=True, blank=True)
    payload = models.JSONField(default=dict)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()
    version = models.IntegerField(default=1)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "memberships"


class RevokedToken(models.Model):
    jti = models.TextField(primary_key=True)
    user_id = models.TextField()
    reason = models.TextField(default="logout")
    revoked_at = models.DateTimeField()
    expires_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "revoked_tokens"


class DoctorSchedule(models.Model):
    id = models.TextField(primary_key=True)
    tenant_id = models.TextField()
    hospital_id = models.TextField(null=True, blank=True)
    branch_id = models.TextField(null=True, blank=True)
    doctor_id = models.TextField()
    department_name = models.TextField(default="")
    room_number = models.TextField(default="")
    is_active = models.BooleanField(default=True)
    payload = models.JSONField(default=dict)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()
    version = models.IntegerField(default=1)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "doctor_schedules"
