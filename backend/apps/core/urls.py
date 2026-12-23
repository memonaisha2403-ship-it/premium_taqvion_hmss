"""API v1 URL routing for TAQVION HMS Django backend."""
from django.urls import path

from .views import (
    ChangePasswordView,
    HealthView,
    LinkExistingUserView,
    LoginView,
    LogoutView,
    ResetPasswordView,
    SyncRevisionView,
)

urlpatterns = [
    path("health", HealthView.as_view(), name="health"),
    path("auth/login", LoginView.as_view(), name="auth-login"),
    path("auth/change-password", ChangePasswordView.as_view(), name="auth-change-password"),
    path("auth/logout", LogoutView.as_view(), name="auth-logout"),
    path("users/link", LinkExistingUserView.as_view(), name="users-link"),
    path("users/<str:user_id>/reset-password", ResetPasswordView.as_view(), name="users-reset-password"),
    path("sync/revision", SyncRevisionView.as_view(), name="sync-revision"),
]
