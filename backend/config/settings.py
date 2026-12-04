import os
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "dev-only-change-me")
BIOMETRIC_API_KEY = os.environ.get("BIOMETRIC_API_KEY", "")
# Shared secret the Co HRMS Portal's backend sends in X-Portal-Key when
# pulling employees/attendance from the read-only /api/co-portal/* endpoints.
CO_PORTAL_API_KEY = os.environ.get("CO_PORTAL_API_KEY", "")
# The frontend's own public origin -needed because the backend can no longer
# assume it shares a hostname with the frontend (see growth_views.py's
# _public_base_url, which used to build public QR-verification links from
# the backend's own request host; that only worked because on-premise Nginx
# served both under one domain. On Railway+Vercel they're different origins,
# so the backend has no way to derive this on its own -it must be told.
# Left empty for on-premise/local dev, where request-host-based building is
# still correct and this var isn't needed.
FRONTEND_URL = os.environ.get("FRONTEND_URL", "").rstrip("/")
# Off unless explicitly enabled: an unset variable on a server must never leave
# debug behaviour (and the dev-only JWT fallback below) switched on. Local dev
# opts in via DEBUG=true in .env (see .env.example).
DEBUG = os.environ.get("DEBUG", "false").lower() in ("1", "true", "yes")
ALLOWED_HOSTS = [
    h.strip()
    for h in os.environ.get("ALLOWED_HOSTS", "localhost,127.0.0.1").split(",")
    if h.strip()
]

if DEBUG:
    # Local development only: also accept this machine's own LAN addresses,
    # so a phone or tablet on the same Wi-Fi can reach the dev server by IP
    # (http://192.168.x.x:8000) to test the employee mobile app against it.
    # Auto-detected rather than listed in .env because the address is issued
    # by DHCP -pinning it there means a silent DisallowedHost every time the
    # router hands out a different one. Adds no new deployment target: this
    # branch never runs in production, where DEBUG is false.
    import socket

    _lan_hosts = {"0.0.0.0", "[::1]"}
    try:
        _hostname = socket.gethostname()
        _lan_hosts.add(_hostname)
        _lan_hosts.update(info[4][0] for info in socket.getaddrinfo(_hostname, None))
    except OSError:
        pass  # no network / DNS -localhost entries above still work
    ALLOWED_HOSTS = sorted({*ALLOWED_HOSTS, *_lan_hosts})

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "api",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "api.maintenance_middleware.MaintenanceModeMiddleware",
    "api.middleware.DatabaseHealthMiddleware",
    "api.permission_middleware.HrPermissionMiddleware",
    "django.middleware.common.CommonMiddleware",
    # Keeps the request being served reachable for absolute API links (employee photo links, api/employee_photo.py).
    "api.request_context.RequestContextMiddleware",
    # A write carrying an Idempotency-Key header is done once however often it is sent (the mobile app's offline queue).
    "api.idempotency.IdempotencyMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

# ── Database ──────────────────────────────────────────────────────────────
# Cloud platforms (Railway, Render, Heroku, Fly) inject the connection as a
# single DATABASE_URL rather than discrete fields, so that takes precedence
# when present. Local/on-premise development is untouched: with no
# DATABASE_URL set it falls back to the individual DB_* vars from .env
# exactly as before.
#
# Parsed with urllib instead of pulling in dj-database-url -the only shape
# this app needs is a postgres:// URL, and keeping the dependency list short
# matters for cloud build times.


def _database_from_url(url: str) -> dict | None:
    """Turn postgres://user:pass@host:port/dbname into Django's DATABASES dict.

    Returns None for anything that isn't a Postgres URL so the caller can
    fall back to the discrete vars rather than starting with a broken config.
    """
    parsed = urlparse(url)
    if parsed.scheme not in ("postgres", "postgresql"):
        return None
    try:
        port = parsed.port
    except ValueError:  # non-numeric port in the URL
        return None
    # urlparse leaves credentials percent-encoded, and generated passwords
    # routinely contain characters that get escaped (@ : / ?), so unquoting
    # is required -not cosmetic.
    return {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": unquote(parsed.path.lstrip("/")),
        "USER": unquote(parsed.username or ""),
        "PASSWORD": unquote(parsed.password or ""),
        "HOST": parsed.hostname or "",
        "PORT": str(port or ""),
    }


_DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()
_db_from_url = _database_from_url(_DATABASE_URL) if _DATABASE_URL else None

DATABASES = {
    "default": _db_from_url
    or {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ.get("DB_NAME", "UKTex_DB"),
        "USER": os.environ.get("DB_USER", "postgres"),
        "PASSWORD": os.environ.get("DB_PASSWORD", ""),
        "HOST": os.environ.get("DB_HOST", "localhost"),
        "PORT": os.environ.get("DB_PORT", "5432"),
    }
}

# Managed Postgres generally requires TLS, while a local install usually has
# none configured -so this is only applied when explicitly asked for, via
# DB_SSLMODE or an ?sslmode= parameter on DATABASE_URL. Set
# DB_SSLMODE=require on Railway. (backup_service.py passes the same value to
# pg_dump/psql through PGSSLMODE, so backups and the ORM agree.)
_sslmode = os.environ.get("DB_SSLMODE", "").strip()
if not _sslmode and _DATABASE_URL:
    _sslmode = (parse_qs(urlparse(_DATABASE_URL).query).get("sslmode") or [""])[0].strip()
if _sslmode:
    DATABASES["default"].setdefault("OPTIONS", {})["sslmode"] = _sslmode

# Reuses one DB connection across requests within a worker for up to 60s
# instead of opening a fresh TCP+TLS handshake on every single request -the
# default (0) is fine talking to "localhost", but is pure added latency
# against a networked Postgres (Railway private network or otherwise).
# 60s, not "forever" (None), so a connection Postgres has quietly dropped
# gets recycled instead of every following request failing against a dead
# socket. CONN_HEALTH_CHECKS pings the connection before reuse and
# transparently reconnects if it's gone stale within that window.
DATABASES["default"]["CONN_MAX_AGE"] = int(os.environ.get("DB_CONN_MAX_AGE", "60"))
DATABASES["default"]["CONN_HEALTH_CHECKS"] = True

# Time limits on the database connection (app health audit, 2026-11-05). Without them a database that stops answering
# made every request wait for the operating system's TCP timeout (~2 minutes) -- longer than the server's own request
# limit, so the worker was killed and restarted ("the server went down") -- and a query left behind by a killed request
# kept running in Postgres, slowing everyone else.
#   connect_timeout   give up opening a connection after 5 s (the request fails with a clear error instead of hanging)
#   keepalives        notice a silently dropped connection in about a minute instead of hours
#   statement_timeout no single SQL statement may run longer than 2 minutes (normal ones take milliseconds)
#   idle_in_transaction_session_timeout  a transaction left open and idle for 5 minutes is closed by Postgres
# Each is set from the environment (0 turns a limit off). The two statement limits are not applied to commands that
# legitimately run long single statements (migrations, a restore, a database shell).
_db_options = DATABASES["default"].setdefault("OPTIONS", {})
_db_options.setdefault("connect_timeout", int(os.environ.get("DB_CONNECT_TIMEOUT", "5") or 0) or None)
if _db_options["connect_timeout"] is None:
    del _db_options["connect_timeout"]
_db_options.setdefault("keepalives", 1)
_db_options.setdefault("keepalives_idle", 30)
_db_options.setdefault("keepalives_interval", 10)
_db_options.setdefault("keepalives_count", 3)
_LONG_STATEMENT_COMMANDS = {"migrate", "dbshell", "restore_backup", "loaddata", "dumpdata", "sqlmigrate", "flush"}
# A connection pooler (PgBouncer, port 6432 / a "pooler" host) refuses the `options` startup parameter: never send it there.
_behind_pooler = str(DATABASES["default"].get("PORT") or "") == "6432" or "pooler" in str(
    DATABASES["default"].get("HOST") or ""
)
if not (len(sys.argv) > 1 and sys.argv[1] in _LONG_STATEMENT_COMMANDS) and not _behind_pooler:
    _limits = []
    _statement_ms = int(os.environ.get("DB_STATEMENT_TIMEOUT_MS", "120000") or 0)
    _idle_tx_ms = int(os.environ.get("DB_IDLE_IN_TRANSACTION_TIMEOUT_MS", "300000") or 0)
    if _statement_ms > 0:
        _limits.append(f"-c statement_timeout={_statement_ms}")
    if _idle_tx_ms > 0:
        _limits.append(f"-c idle_in_transaction_session_timeout={_idle_tx_ms}")
    if _limits and "options" not in _db_options:
        _db_options["options"] = " ".join(_limits)

# Several people (or agents) can run the test suite at once only if each run has its own throwaway database: the test
# runner creates and DROPS "test_<NAME>", so two runs would delete each other's data mid-test. DB_TEST_NAME gives a run
# its own, e.g. DB_TEST_NAME=test_uktex_attendance python manage.py test api.tests_md_attendance
_test_db_name = os.environ.get("DB_TEST_NAME", "").strip()
if _test_db_name:
    DATABASES["default"]["TEST"] = {"NAME": _test_db_name}

# ── Process clock ────────────────────────────────────────────────────────
# This codebase records attendance with naive `datetime.now()` / `date.today()`
# in ~52 places, which read the OPERATING SYSTEM clock. On the old on-premise
# Windows box that clock was IST, so it was correct by accident. Railway's
# containers run on UTC, so every geo punch, On-Duty punch, day-end job and
# payroll period silently shifted 5h30m earlier -a 10:24 punch stored as 04:54.
#
# Setting TZ for the process fixes all of them at once, and keeps the naive
# local-time convention the whole codebase is written against. Editing 52 call
# sites would leave the next `datetime.now()` anyone adds broken again.
#
# Django's own TIME_ZONE stays UTC below: with USE_TZ=True, aware datetimes are
# still stored and compared in UTC. Only the naive "what time is it here"
# calls change, which is exactly the set that was wrong.
# setdefault() was the bug: it only applies when TZ is UNSET, so any host
# that already exports TZ (a base image, a platform default, a Windows dev
# box) silently kept its own zone and every naive call stayed wrong. Set it
# outright -SERVER_TIMEZONE is still the intended override.
os.environ["TZ"] = os.environ.get("SERVER_TIMEZONE", "Asia/Kolkata")
if hasattr(time, "tzset"):          # Unix only; Windows has no tzset
    time.tzset()
# NOTE: on Windows there is no tzset(), so the line above cannot take effect
# and naive date.today()/datetime.now() keep returning the OS zone. That is
# why api/clock.py exists: ist_now()/ist_today()/ist_time() name the zone
# explicitly and are correct on every host regardless of TZ. Date-sensitive
# code should use those, not the process clock.

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"

# Uploaded resume files (Resume Screening). Served only through the
# authenticated candidate-resume download view, never Django's raw static
# media serving -MEDIA_URL is just the on-disk path prefix here.
MEDIA_URL = "media/"
MEDIA_ROOT = BASE_DIR / "media"

# All FileField uploads (geo-punch selfies, resumes, employee documents) go
# through HybridFileStorage: NEW files are written to Postgres (the
# FileBlob table), so they survive a Railway redeploy instead of vanishing
# with the container's local disk; files that already existed on disk before
# this shipped keep being read from MEDIA_ROOT above, unchanged. See
# api/db_file_storage.py for why a fallback, not a straight cutover.
#
# "staticfiles" is left on Django's default (local disk, collected at
# deploy time by collectstatic) -only user uploads move to the database.
STORAGES = {
    "default": {
        "BACKEND": "api.db_file_storage.HybridFileStorage",
    },
    "staticfiles": {
        "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage",
    },
}

# PayrollSettings stores a handful of images (company_logo, signature_image,
# authorized_signature) as base64 data URIs inside an ordinary JSON PUT body
# to /api/payroll-settings, not as multipart file uploads -so they count
# against Django's DATA_UPLOAD_MAX_MEMORY_SIZE (in-memory request body cap),
# not FILE_UPLOAD_MAX_MEMORY_SIZE. Django's own default there is 2.5 MB, and
# base64 already inflates a file by ~33% over its raw size, so a perfectly
# reasonable few-MB logo image was enough to trip Django's own guard before
# the request ever reached payroll_views.py -producing a bare 400
# "RequestDataTooBig" with no field-level error message HR could act on.
# Raised to 15 MB (comfortably above a ~10 MB raw image at the base64
# overhead) rather than removed outright, so an actually-oversized/malformed
# payload still gets rejected instead of silently accepted.
DATA_UPLOAD_MAX_MEMORY_SIZE = 15 * 1024 * 1024

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
USE_X_FORWARDED_HOST = True

CORS_ALLOWED_ORIGINS = [
    o.strip()
    for o in os.environ.get(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:5173,http://localhost:23805,http://127.0.0.1:5173",
    ).split(",")
    if o.strip()
]
CORS_ALLOW_CREDENTIALS = True
# Everything except the Endpoint Sharing public call (/api/shared/<slug>): that route answers its own CORS from the
# endpoint's own allow-list (never "*", never credentials), so django-cors-headers must neither add its headers to it nor
# answer its preflight. "/api/shared-endpoints..." (the management API) does not start with "/api/shared/" and keeps the
# normal CORS behaviour.
CORS_URLS_REGEX = r"^/(?!api/shared/).*$"
# Lets the browser clients see that a capped list was cut short (view_common.paginate), and read the
# server-chosen filename of a downloaded report/export (Vercel and Railway are different origins).
CORS_EXPOSE_HEADERS = ["X-Truncated", "Content-Disposition", "Idempotent-Replayed"]
# The Employee Web App sends an Idempotency-Key with every write it may retry after a dropped connection
# (api/idempotency.py); a browser only sends a custom header the preflight allows. X-Form-Session: the session of a public
# Forms link (api/forms_module/public.py).
from corsheaders.defaults import default_headers as _cors_default_headers  # noqa: E402

# custom headers the public portals send: Forms (x-form-session), onboarding / exit portals (x-portal-session)
CORS_ALLOW_HEADERS = (*_cors_default_headers, "idempotency-key", "x-form-session", "x-portal-session")

REST_FRAMEWORK = {
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "UNAUTHENTICATED_USER": None,
    "DEFAULT_THROTTLE_CLASSES": ["rest_framework.throttling.ScopedRateThrottle"],
    # How many reverse proxies sit in front of Django (Railway: one; see api/throttles.py). DRF then takes the LAST hop of
    # X-Forwarded-For as the client address: the first hop is whatever the caller wrote, so rotating it cannot dodge a
    # throttle. 0 = no proxy in front: REMOTE_ADDR.
    "NUM_PROXIES": int(os.environ.get("NUM_PROXIES", "1")),
    # A throttled call answers {"error", "retryAfterSeconds"} like the per-employee 429s (api/throttles.py).
    "EXCEPTION_HANDLER": "api.throttles.exception_handler",
    # Per-IP FLOOD GUARDS, applied with @throttle("<scope>") (api/throttles.py). A whole shop floor (~250 employees) sits
    # behind ONE NAT address at shift start, so these are generous: the real cost / abuse guards are the per-employee,
    # per-phone and global caps (otp_service.py, sms_service.py) and the per-username lockout of the HR login.
    "DEFAULT_THROTTLE_RATES": {
        # HR / gate-kiosk / reception sign-in (one shared bucket per address), on top of the per-username lockout in
        # auth_views.py: slows credential stuffing spread across usernames.
        "login": "30/min",
        # Employee sign-in / set-password: a shift's worth of employees from one address.
        "employee_login": "300/min",
        # Asking for a one-time code sends an SMS / WhatsApp message (cost): the per-employee cooldown, the per-number
        # cap and the global SMS caps are the real limits; this only stops a flood.
        "otp_request": "300/min",
        "otp_verify": "600/min",
        # Outpass/Visitor gate forms (outpass_visitor_views.py) -anonymous,
        # unauthenticated writes, one of which (visitor "new") accepts an
        # Aadhaar number, so worth rate-limiting per IP even though nothing
        # here is a login.
        "gate_submit": "120/min",
        # The public careers page (api/recruitment_plus/careers.py, 2026-11-30): reading the openings, and sending an
        # application (a resume upload, so kept low per address).
        "careers": "120/min",
        "careers_apply": "10/min",
        # The public Forms link (api/forms_module/public.py, 2026-12-01): the form, the identity check (employee code + date
        # of birth; the per-code / per-address lockout there is the real guard) and the answers.
        "forms_public": "120/min",
    },
}

# The isolated e2e stack (frontend/playwright.config.ts backendEnv) signs in hundreds of times from one address: it sets
# THROTTLE_RELAXED=true. Never set it on a real server.
if os.environ.get("THROTTLE_RELAXED", "").strip().lower() in ("1", "true", "yes"):
    REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"] = dict.fromkeys(REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "100000/min")

# No hardcoded fallback outside DEBUG: a guessable signing key means anyone
# can mint a valid HR token. In DEBUG (local dev/tests) a throwaway key keeps
# a fresh checkout runnable; anywhere else a missing value refuses to start.
JWT_SECRET = os.environ.get("JWT_SECRET", "").strip()
if not JWT_SECRET:
    if DEBUG:
        JWT_SECRET = "dev-only-insecure-jwt-secret"
    else:
        from django.core.exceptions import ImproperlyConfigured
        raise ImproperlyConfigured("JWT_SECRET is not set -refusing to start with an insecure signing key.")

# The only credential left in .env -bootstraps the one super-admin HRUser row
# on first startup (see api/apps.py::_bootstrap_admin_account). Every other
# HR-portal account (MD, Directors, HR staff, etc.) is created and managed
# from Account Management in the portal itself, stored in the HRUser table.
ADMIN_USERNAME = os.environ.get("ADMIN_USERNAME", "").strip()
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "").strip()

# Meta WhatsApp Cloud API (2026-11-20) -.env only, same rule as ADMIN_* above: never stored in the
# database, never editable from the UI, never returned by an endpoint (WhatsApp Control -> Settings shows only whether
# each one is set). See api/whatsapp_cloud.py (the Graph API client) and whatsappintegrationsetup.md (where each value
# comes from in Meta Business / the developer app).
#   PHONE_NUMBER_ID / BUSINESS_ACCOUNT_ID  the sending number's id and the WhatsApp Business Account (WABA) id
#   ACCESS_TOKEN       the permanent system-user token (secret)
#   APP_SECRET         the app's secret (App settings -> Basic): checks the webhook's X-Hub-Signature-256 (secret)
#   WEBHOOK_VERIFY_TOKEN  a random string also typed into the app's webhook settings (Meta's one-time verification)
#   API_VERSION        the Graph API version, e.g. v23.0;  TEMPLATE_LANGUAGE  the templates' language code, e.g. en
#   API_BASE           https://graph.facebook.com (host only). Tests and the e2e stack point it at a local fake
#                      (frontend/e2e/fake-meta.mjs); plain http is refused for anything but a local address.
WHATSAPP_CLOUD_API_BASE = (
    os.environ.get("WHATSAPP_CLOUD_API_BASE", "").strip() or "https://graph.facebook.com"
).rstrip("/")
WHATSAPP_CLOUD_API_VERSION = os.environ.get("WHATSAPP_CLOUD_API_VERSION", "").strip() or "v23.0"
WHATSAPP_CLOUD_PHONE_NUMBER_ID = os.environ.get("WHATSAPP_CLOUD_PHONE_NUMBER_ID", "").strip()
WHATSAPP_CLOUD_BUSINESS_ACCOUNT_ID = os.environ.get("WHATSAPP_CLOUD_BUSINESS_ACCOUNT_ID", "").strip()
WHATSAPP_CLOUD_ACCESS_TOKEN = os.environ.get("WHATSAPP_CLOUD_ACCESS_TOKEN", "").strip()
WHATSAPP_CLOUD_APP_SECRET = os.environ.get("WHATSAPP_CLOUD_APP_SECRET", "").strip()
WHATSAPP_CLOUD_WEBHOOK_VERIFY_TOKEN = os.environ.get("WHATSAPP_CLOUD_WEBHOOK_VERIFY_TOKEN", "").strip()
WHATSAPP_CLOUD_TEMPLATE_LANGUAGE = os.environ.get("WHATSAPP_CLOUD_TEMPLATE_LANGUAGE", "").strip() or "en"
# Optional: the Meta app's id. Only WhatsApp Control -> Templates uses it, to upload the sample file a document / ID card
# template needs (Resumable Upload API); blank = the app the access token belongs to (GET /app). See whatsapp_templates.py.
WHATSAPP_CLOUD_APP_ID = os.environ.get("WHATSAPP_CLOUD_APP_ID", "").strip()
# `manage.py test` must never reach Meta: a developer's .env holds live credentials, and several tests create employees
# with real-looking phone numbers and exercise the notification paths. A blank token makes every send fail as "not
# configured", and blank webhook secrets refuse every webhook call (the tests that need them set them and mock HTTP).
if len(sys.argv) > 1 and sys.argv[1] == "test":
    WHATSAPP_CLOUD_ACCESS_TOKEN = ""
    WHATSAPP_CLOUD_APP_SECRET = ""
    WHATSAPP_CLOUD_WEBHOOK_VERIFY_TOKEN = ""
    WHATSAPP_CLOUD_APP_ID = ""  # the template tests set it themselves
# Staff Payroll -> New Joiners (2026-12-03, payroll_month_workflow.py): what a STAFF employee with no
# StaffPayrollStanding row counts as. False (every real server): NOT added to the regular payroll yet, so every new staff
# employee, however created (Add Employee, Bulk Upload, Onboarding), waits on New Joiners until HR presses Add to Payroll.
# True only under `manage.py test`: the existing tests create employees and expect them in the payroll; the Staff Payroll
# pages tests switch it off themselves.
# The e2e stack (runserver on a throwaway _e2e database, frontend/playwright.config.ts) sets it true by env: its seeded
# employees have no standing rows.
_standing_default = os.environ.get("PAYROLL_STANDING_DEFAULT_ADDED", "").strip().lower()
PAYROLL_STANDING_DEFAULT_ADDED = (
    _standing_default in ("1", "true", "yes") if _standing_default else (len(sys.argv) > 1 and sys.argv[1] == "test")
)
WHATSAPP_DEFAULT_COUNTRY_CODE = os.environ.get("WHATSAPP_DEFAULT_COUNTRY_CODE", "91").strip()
# No longer read (2026-11-06): the pause between WhatsApp messages is the send queue's min_gap_seconds, set on the
# WhatsApp Control page (whatsapp_dispatcher.py). Kept so an existing .env that sets it changes nothing.
WHATSAPP_SEND_DELAY_SECONDS = float(os.environ.get("WHATSAPP_SEND_DELAY_SECONDS", "2") or 0)
# Whether this machine may send WhatsApp messages at all. Blank (the default) decides automatically:
# allowed on a real server (DEBUG off), never on a development machine (DEBUG on, or running under
# `runserver`). A developer's laptop connected to the live database and the live WhatsApp number must
# not message employees, and once did. Set WHATSAPP_ALLOW_SENDING=true or false to force it either way.
_allow_sending = os.environ.get("WHATSAPP_ALLOW_SENDING", "").strip().lower()
WHATSAPP_ALLOW_SENDING = (_allow_sending in ("1", "true", "yes")) if _allow_sending else None
# LOCAL DEVELOPMENT ONLY: the only employees (by employee code, comma separated) a development machine may send WhatsApp
# to (2026-11-17). REQUIRED on a development machine that is allowed to send (WHATSAPP_ALLOW_SENDING=true while DEBUG is
# on or under runserver): with no list, such a machine sends nothing. Every send (notifications, documents, codes, test
# messages, Attendance Notify numbers) is checked against these employees' phone numbers at the moment it would reach
# Meta. IGNORED everywhere except `manage.py runserver` (whatsapp_service.local_dev_server): production
# (gunicorn / waitress / Railway) always messages every eligible employee, even if this variable is set there.
WHATSAPP_ONLY_TO_EMPLOYEES = [
    c.strip() for c in os.environ.get("WHATSAPP_ONLY_TO_EMPLOYEES", "").split(",") if c.strip()
]
if len(sys.argv) > 1 and sys.argv[1] == "test":
    WHATSAPP_ONLY_TO_EMPLOYEES = []  # tests set it themselves (a developer's .env names their own employee)
# The same rule for email (api/email_service.py): the Gmail account in Settings -> SMTP is often the live
# one, so a development machine (DEBUG on, or `runserver`) doesn't send unless EMAIL_ALLOW_SENDING=true.
# `manage.py test` never sends either; a test that needs the send path overrides this setting and mocks smtplib.
_allow_email = os.environ.get("EMAIL_ALLOW_SENDING", "").strip().lower()
EMAIL_ALLOW_SENDING = (_allow_email in ("1", "true", "yes")) if _allow_email else None
if len(sys.argv) > 1 and sys.argv[1] == "test":
    EMAIL_ALLOW_SENDING = False

# SMS one-time codes (api/twofactor_client.py, api/sms_service.py): 2Factor.in carries the codes (login, forgot password,
# account activation) while HR has SMS codes switched on (SMS Control); SMS is used for nothing else. The API key and the
# template name are .env-only: never stored in the database, never returned by any endpoint, never in a log.
# NOTE: 2Factor's API puts the API key in the URL path, so the client redacts it everywhere (see twofactor_client.py).
TWOFACTOR_API_KEY = os.environ.get("TWOFACTOR_API_KEY", "").strip()
# The approved DLT template's NAME (2Factor panel -> SMS -> Templates). 2Factor replaces XXXX in its text with our code.
TWOFACTOR_TEMPLATE_NAME = os.environ.get("TWOFACTOR_TEMPLATE_NAME", "").strip()
# The DLT sender header (6 letters): informational, 2Factor takes the sender from the template.
TWOFACTOR_SENDER_ID = os.environ.get("TWOFACTOR_SENDER_ID", "").strip()
# https only; plain http is accepted for a localhost address only (a fake 2Factor server of a test).
TWOFACTOR_API_BASE = (os.environ.get("TWOFACTOR_API_BASE", "").strip() or "https://2factor.in/API/V1").rstrip("/")
# Numbers must belong to this country (blank = WHATSAPP_DEFAULT_COUNTRY_CODE): phone cleaning is shared with WhatsApp.
SMS_COUNTRY_CODE = os.environ.get("SMS_COUNTRY_CODE", "").strip() or WHATSAPP_DEFAULT_COUNTRY_CODE or "91"
# Whether this machine may send SMS at all: the same rule as WHATSAPP_ALLOW_SENDING (blank = automatic: yes on a real
# server, never on a development machine; true / false forces it).
_allow_sms = os.environ.get("SMS_ALLOW_SENDING", "").strip().lower()
SMS_ALLOW_SENDING = (_allow_sms in ("1", "true", "yes")) if _allow_sms else None
# LOCAL DEVELOPMENT ONLY (2026-11-20): the only employees (employee codes, comma separated) `manage.py runserver` may text,
# exactly like WHATSAPP_ONLY_TO_EMPLOYEES. REQUIRED on a development machine that is allowed to send (SMS_ALLOW_SENDING=true):
# with no list such a machine sends nothing (a local fake 2Factor of the e2e stack is exempt). Every code and test SMS is
# checked against these employees' numbers right before it would reach 2Factor. IGNORED everywhere except runserver
# (sms_service.local_dev_server): production texts every employee who asks for a code, even if this is set there.
SMS_ONLY_TO_EMPLOYEES = [c.strip() for c in os.environ.get("SMS_ONLY_TO_EMPLOYEES", "").split(",") if c.strip()]
# `manage.py test` must never send a real SMS: a developer's .env may hold the live key. Blank credentials make every
# send "not configured" (the tests that need the send path set them and mock the HTTP call explicitly).
if len(sys.argv) > 1 and sys.argv[1] == "test":
    TWOFACTOR_API_KEY = ""
    TWOFACTOR_TEMPLATE_NAME = ""
    SMS_ALLOW_SENDING = False
    SMS_ONLY_TO_EMPLOYEES = []  # tests set it themselves (a developer's .env names their own employee)
# Upper guard on how many AUTOMATIC attendance alerts the alert job may QUEUE (since 2026-11-06 the real pacing is the
# send queue's: WhatsApp Control -> limits, whatsapp_dispatcher.py). A crowd who share a punch time (a hundred people on
# the same shift) is queued over the reminder window (15 minutes by default) instead of in one burst: each minute's
# run queues at most PER_RUN, the rest are picked up by the following runs while still inside their window.
# Sized so a crowd fits: PER_RUN x the window must be at least the crowd (8 x 15 = 120 people). The hourly
# and daily limits are runaway backstops (a bug, a shift change that makes everyone due at once), set above a
# normal day (about four reminders per person), so they never cut a normal day short. An alert over a limit is
# skipped, not queued, and re-checked next minute only while it is still fresh. 0 turns a limit off.
WHATSAPP_ALERTS_MAX_PER_RUN = int(os.environ.get("WHATSAPP_ALERTS_MAX_PER_RUN", "8") or 0)
WHATSAPP_ALERTS_MAX_PER_HOUR = int(os.environ.get("WHATSAPP_ALERTS_MAX_PER_HOUR", "200") or 0)
WHATSAPP_ALERTS_MAX_PER_DAY = int(os.environ.get("WHATSAPP_ALERTS_MAX_PER_DAY", "700") or 0)

# True (the default): every WhatsApp message but a one-time code is QUEUED and sent by the paced dispatcher
# (whatsapp_dispatcher.py: gap, hourly / daily / per-employee caps, quiet hours, today-only expiry), so nobody waits on
# WhatsApp and nothing goes out in a burst. False delivers each queued message inline at once, BYPASSING all of that:
# only for `manage.py test` (forced below, so tests see the outcome straight away) and the e2e stack. Never on a real
# server.
WHATSAPP_ASYNC_SEND = os.environ.get("WHATSAPP_ASYNC_SEND", "true").strip().lower() not in ("0", "false", "no")
if len(sys.argv) > 1 and sys.argv[1] == "test":
    WHATSAPP_ASYNC_SEND = False
# No longer read (2026-11-06): replaced by the send queue's min_gap_seconds (WhatsApp Control). Kept so an existing
# .env that sets it changes nothing.
WHATSAPP_MIN_SEND_GAP_SECONDS = float(os.environ.get("WHATSAPP_MIN_SEND_GAP_SECONDS", "1") or 0)

# Optional override for this backend's public origin (the WhatsApp webhook address WhatsApp Control shows, absolute
# employee photo links) -only needed if the backend sits behind a proxy/tunnel where the request's own Host header
# isn't the real public one. Mirrors FRONTEND_URL's identical fallback pattern (see growth_views._public_base_url);
# left unset, the request's own origin is used, which is correct for this project's on-premise Nginx setup.
BACKEND_PUBLIC_URL = os.environ.get("BACKEND_PUBLIC_URL", "").strip()

# Security headers -safe defaults regardless of DEBUG/HTTPS setup.
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = "DENY"
SECURE_REFERRER_POLICY = "same-origin"
