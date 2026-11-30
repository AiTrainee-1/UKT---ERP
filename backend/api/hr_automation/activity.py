"""The timeline of one record (an onboarding candidate, a resignation, an applicant): what happened, who did it, when.

Writing a line never breaks the step that wrote it: it runs in its own savepoint and a failure is only logged.
"""

import logging

from django.db import transaction

logger = logging.getLogger(__name__)

ACTOR_TYPES = ("hr", "system", "candidate", "employee", "department", "hod", "md")


def log(
    module: str,
    ref_type: str,
    ref_id,
    event: str,
    title: str,
    *,
    actor_type: str = "system",
    actor_name: str = "",
    detail: str = "",
    data: dict | None = None,
):
    """One timeline line. Returns the ActivityEntry, or None when it could not be written."""
    from ..models import ActivityEntry

    try:
        with transaction.atomic():
            return ActivityEntry.objects.create(
                module=module or "other",
                ref_type=ref_type or "",
                ref_id=ref_id,
                event=event,
                title=str(title or "")[:500],
                detail=detail or "",
                actor_type=actor_type if actor_type in ACTOR_TYPES else "system",
                actor_name=actor_name or "",
                data=data or {},
            )
    except Exception:
        logger.exception("Could not write the activity line %s for %s %s", event, ref_type, ref_id)
        return None


def entries(module: str = "", ref_type: str = "", ref_id=None, limit: int = 200):
    from ..models import ActivityEntry

    qs = ActivityEntry.objects.all()
    if module and module != "all":
        qs = qs.filter(module=module)
    if ref_type:
        qs = qs.filter(ref_type=ref_type)
    if ref_id is not None:
        qs = qs.filter(ref_id=ref_id)
    return qs.order_by("-created_at", "-id")[:limit]


def entry_json(e) -> dict:
    return {
        "id": e.id,
        "module": e.module,
        "refType": e.ref_type,
        "refId": e.ref_id,
        "event": e.event,
        "title": e.title,
        "detail": e.detail,
        "actorType": e.actor_type,
        "actorName": e.actor_name,
        "data": e.data or {},
        "createdAt": e.created_at.isoformat() if e.created_at else None,
    }
