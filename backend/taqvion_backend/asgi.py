"""ASGI entrypoint for TAQVION HMS."""
import os
from django.core.asgi import get_asgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "taqvion_backend.settings")
application = get_asgi_application()
