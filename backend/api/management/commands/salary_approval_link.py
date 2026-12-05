"""Print a fresh approval link of a Promotion & Increment request, for testing on a dev machine (where the e-mail never
leaves and WhatsApp reaches only the allowed test employee).

    python manage.py salary_approval_link 12
    python manage.py salary_approval_link 12 --origin http://localhost:5173

Only for a request waiting for approval; every older link of it stops working (exactly like Resend), nothing is sent.
Whoever can run this on the server could approve the request, so it is a developer tool, never an HR one.
"""

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from api.models import SalaryRevision
from api.salary_revision import links


class Command(BaseCommand):
    help = "Print a fresh approval link of a Promotion & Increment request waiting for approval (sends nothing)."

    def add_arguments(self, parser):
        parser.add_argument("revision_id", type=int)
        parser.add_argument(
            "--origin", default="", help="the frontend's address (default FRONTEND_URL or localhost:5173)"
        )

    def handle(self, *args, **options):
        rev = SalaryRevision.objects.select_related("approver").filter(pk=options["revision_id"]).first()
        if rev is None:
            raise CommandError(f"No salary change request #{options['revision_id']}.")
        if rev.status != SalaryRevision.STATUS_PENDING:
            raise CommandError(f"Request #{rev.pk} is {rev.get_status_display().lower()}, not waiting for approval.")
        origin = (options["origin"] or getattr(settings, "FRONTEND_URL", "") or "http://localhost:5173").rstrip("/")
        link, token = links.issue(rev, rev.approver, "manage.py salary_approval_link")
        self.stdout.write(f"{origin}{links.FRONTEND_PATH}{token}")
        self.stdout.write(f"(for {rev.approver_name or 'the approver'}; expires {link.expires_at:%d %b %Y %H:%M} UTC)")
