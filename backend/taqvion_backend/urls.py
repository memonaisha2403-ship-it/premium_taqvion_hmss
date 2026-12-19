"""Root URL configuration for TAQVION HMS DRF backend."""
from django.urls import include, path

urlpatterns = [
    path("api/v1/", include("apps.core.urls")),
]
