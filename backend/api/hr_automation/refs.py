"""Running reference numbers ("ONB-2026" -> 1, 2, 3 ...; "UKT/HR/OFR/2026" -> the offer letters of 2026).

The counter row is locked (SELECT ... FOR UPDATE) for the increment, so two letters issued at the same moment can never get
the same number; a number once given is never given again, even when the letter is later revoked.
"""

from django.db import IntegrityError, transaction


def next_ref(key: str) -> int:
    """The next number for `key` (1 the first time)."""
    from ..models import RefCounter

    key = str(key or "").strip()
    if not key:
        raise ValueError("A reference counter needs a key")
    with transaction.atomic():
        row = RefCounter.objects.select_for_update().filter(key=key).first()
        if row is None:
            try:
                with transaction.atomic():
                    RefCounter.objects.create(key=key, value=0)
            except IntegrityError:
                pass  # created by a concurrent call a moment ago: lock that one
            row = RefCounter.objects.select_for_update().get(key=key)
        row.value += 1
        row.save(update_fields=["value"])
        return row.value


def peek(key: str) -> int:
    """The last number given for `key` (0 when none yet)."""
    from ..models import RefCounter

    row = RefCounter.objects.filter(key=key).first()
    return row.value if row else 0
