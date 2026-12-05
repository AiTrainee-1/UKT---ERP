"""What the production shift engine did with each day's punches, for the payroll details page.

Owner 2026-12-05 (payroll 31307): a day card showed only the first and the last punch (08:30-22:33) while the shifts are
counted from the punches taken two by two, and nothing on the page said which pairs were paid or that a punch had no
partner. This module gives the page the engine's own sentence for each day (production_shift_rules.explain_day) and the
punch it left without a partner, so the day panel can show how the shifts were counted and an odd day is flagged as a
missing punch for HR to check.

Read-only: two queries (the punches, the manual days), nothing written, never at import time.
"""

from __future__ import annotations

from datetime import date, timedelta


def day_workings(emp, start: date, end: date) -> dict[str, dict]:
    """{iso date: {"note", "unpaired", "punches", "pairs"}} for a production worker's days from `start` to `end` that the
    shift table judges. Manual override days, days before the rules' effective date and days with no punch of their own
    are left out. `unpaired` is the punch (HH:MM) an odd day could not pair (None on an even day), `punches` the number of
    punches the day was judged on, `pairs` the counted "in-out" spans."""
    from . import production_shift_rules as psr
    from .models import AttendanceDayRecord, AttendanceLog, ProductionShiftConfig

    if getattr(emp, "employment_type", None) != "production" or start > end:
        return {}
    config = ProductionShiftConfig.objects.filter(pk=1).first()  # never created here: a GET writes nothing
    if config is None:
        return {}
    lo = start - timedelta(days=psr.NIGHT_LOOKBACK_DAYS)
    hi = end + timedelta(days=1)
    by_date: dict[date, list] = {}
    rows = (
        AttendanceLog.objects.filter(employee=emp, date__range=(lo, hi))
        .order_by("date", "punch_time")
        .values_list("date", "punch_time")
    )
    for d, t in rows:
        by_date.setdefault(d, []).append(t)
    manual = set(
        AttendanceDayRecord.objects.filter(employee=emp, date__range=(lo, hi), source="manual").values_list(
            "date", flat=True
        )
    )
    out: dict[str, dict] = {}
    d = start
    while d <= end:
        ruleset = psr.rules_for_day(config, d) if by_date.get(d) and d not in manual else None
        if ruleset is not None:
            resolved = psr.resolve_day_times(by_date, d, **psr.session_kwargs(ruleset, manual, emp.id))
            explained = psr.explain_day(ruleset, d, resolved, emp.id) if resolved else None
            if explained is not None:
                out[d.isoformat()] = {
                    "note": explained["note"],
                    "unpaired": explained["unpaired"],
                    "punches": len(psr.collapse_taps(sorted(resolved), ruleset.tap_gap_s)),
                    "pairs": [f"{p['countedIn']}-{p['countedOut']}" for p in explained["pairs"]],
                }
        d += timedelta(days=1)
    return out


def unpaired_punch_issues(em, workings: dict[str, dict], listed: set[str]) -> None:
    """A "missing punch" issue (payroll_insights._Emitter `em`) for each listed day judged on an odd number of punches
    (three or more: a lone punch already has its own issue). The day was paid from its first to its last punch with the
    unpaired one left out; HR checks the punch list and adds the missing punch if the day was different."""
    for day, w in sorted(workings.items()):
        if day not in listed or not w.get("unpaired") or (w.get("punches") or 0) < 3:
            continue
        counted = " and ".join(w.get("pairs") or [])
        em.add(
            "missing_punch",
            (
                f"{w['punches']} punches (an odd number): {w['unpaired']} has no partner, so it is not counted. "
                f"The first and the last punch always count: {counted} was paid. Check the punch list and add the "
                "missing punch if the day was different"
            ),
            day=day,
            facts={"unpaired": w["unpaired"], "punches": w["punches"], "counted": w.get("pairs") or []},
        )
