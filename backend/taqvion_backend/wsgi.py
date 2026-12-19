"""WSGI entrypoint for TAQVION HMS."""
import os
from django.core.wsgi import get_wsgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "taqvion_backend.settings")
application = get_wsgi_application()
