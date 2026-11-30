"""Recruitment -> Settings -> Recruitment (one RecruitmentSettings row, company-wide): read as JSON, update with checks."""

from __future__ import annotations

import os
from decimal import Decimal

from ..audit_utils import log_action
from ..hr_automation.errors import HrAutomationError
from . import common
from . import constants as C

LIMITS = {
    "aiWeight": {"min": 0, "max": 1},
    "dailyAiLimit": {"min": 0, "max": 5000},
    "defaultInterviewMinutes": {"min": 10, "max": 480},
    "interviewReminderHours": {"min": 0, "max": 168},
    "duplicateWindowDays": {"min": 1, "max": 730},
    "applicantRetentionDays": {"min": 7, "max": 3650},
}
FLAGS = {
    "requireMdRequisition": "require_md_requisition",
    "careersEnabled": "careers_enabled",
    "ackEmailEnabled": "ack_email_enabled",
    "autoScreenOnApply": "auto_screen_on_apply",
    "aiEnabled": "ai_enabled",
    "autoReplacementDraft": "auto_replacement_draft",
}
INTS = {
    "dailyAiLimit": "daily_ai_limit",
    "defaultInterviewMinutes": "default_interview_minutes",
    "interviewReminderHours": "interview_reminder_hours",
    "duplicateWindowDays": "duplicate_window_days",
    "applicantRetentionDays": "applicant_retention_days",
}
TEXTS = {"careersIntro": ("careers_intro", 4000), "companyBlurb": ("company_blurb", 4000)}


def get():
    from ..models import RecruitmentSettings

    return RecruitmentSettings.get()


def peek():
    """The row without creating it (for read-only callers such as the MD portal): defaults when it is not there yet."""
    from ..models import RecruitmentSettings

    return RecruitmentSettings.objects.filter(pk=1).first() or RecruitmentSettings()


def md_assistant_models() -> list[str]:
    """The MD assistant's model and its fallbacks (Resume Screening uses the same Gemini key and, by default, models)."""
    from ..models import MdAssistantSettings

    row = MdAssistantSettings.objects.filter(pk=1).first() or MdAssistantSettings()
    chain = [str(row.model or "").strip()] + [m.strip() for m in str(row.fallback_models or "").split(",")]
    return [m for i, m in enumerate(chain) if m and m not in chain[:i]]


def ai_configured() -> bool:
    return bool(os.environ.get("GEMINI_API_KEY", "").strip())


def as_json(s, request=None) -> dict:
    from . import screening_ai

    models = md_assistant_models()
    options = [
        {"value": "", "label": f"Same as the MD assistant ({models[0]})" if models else "Same as the MD assistant"}
    ]
    options += [{"value": m, "label": m} for m in models]
    if s.ai_model and s.ai_model not in models:
        options.append({"value": s.ai_model, "label": s.ai_model})
    origin = ""
    if request is not None:
        from ..settlement_automation.service import public_origin

        try:
            origin = public_origin(request)
        except Exception:
            origin = ""
    return {
        "requireMdRequisition": s.require_md_requisition,
        "careersEnabled": s.careers_enabled,
        "careersIntro": s.careers_intro,
        "companyBlurb": s.company_blurb,
        "ackEmailEnabled": s.ack_email_enabled,
        "autoScreenOnApply": s.auto_screen_on_apply,
        "aiEnabled": s.ai_enabled,
        "aiModel": s.ai_model,
        "aiModelInUse": (s.ai_model or (models[0] if models else "")),
        "aiWeight": float(s.ai_weight),
        "dailyAiLimit": s.daily_ai_limit,
        "redactPii": True,
        "summaryLanguage": s.summary_language,
        "autoReplacementDraft": s.auto_replacement_draft,
        "defaultInterviewMinutes": s.default_interview_minutes,
        "interviewReminderHours": s.interview_reminder_hours,
        "duplicateWindowDays": s.duplicate_window_days,
        "applicantRetentionDays": s.applicant_retention_days,
        "updatedBy": s.updated_by or None,
        "updatedAt": common.iso(s.updated_at),
        "aiConfigured": ai_configured(),
        "aiUsedToday": screening_ai.used_today(),
        "aiModels": options,
        "summaryLanguages": [{"value": k, "label": v} for k, v in C.SUMMARY_LANGUAGES],
        "careersUrl": f"{origin}/careers" if origin else "/careers",
        "limits": LIMITS,
    }


def update(data, request):
    """PUT: any subset of the settings. 400 {field} for a value out of range; `redactPii` can't be switched off."""
    s = get()
    changed = {}
    for key, attr in FLAGS.items():
        if key in data:
            value = common.flag(data.get(key), key)
            if getattr(s, attr) != value:
                changed[key] = value
            setattr(s, attr, value)
    for key, attr in INTS.items():
        if key in data:
            lim = LIMITS[key]
            value = common.integer(data, key, lim["min"], lim["max"], required=True)
            if getattr(s, attr) != value:
                changed[key] = value
            setattr(s, attr, value)
    for key, (attr, limit) in TEXTS.items():
        if key in data:
            value = common.text(data, key, limit=limit)
            if getattr(s, attr) != value:
                changed[key] = "(changed)"
            setattr(s, attr, value)
    if "aiWeight" in data:
        weight = common.decimal(data, "aiWeight", 0, 1, label="The AI weight")
        if weight is None:
            raise HrAutomationError("The AI weight is required.", "aiWeight", field="aiWeight")
        if s.ai_weight != weight:
            changed["aiWeight"] = float(weight)
        s.ai_weight = Decimal(weight)
    if "aiModel" in data:
        model = common.text(data, "aiModel", limit=80)
        if model and not all(ch.isalnum() or ch in "-._" for ch in model):
            raise HrAutomationError("The model name may hold letters, digits, '-', '.' and '_' only.", "aiModel",
                                    field="aiModel")  # fmt: skip
        if s.ai_model != model:
            changed["aiModel"] = model
        s.ai_model = model
    if "summaryLanguage" in data:
        language = common.choice(data, "summaryLanguage", [k for k, _ in C.SUMMARY_LANGUAGES], label="Language")
        if s.summary_language != language:
            changed["summaryLanguage"] = language
        s.summary_language = language
    if "redactPii" in data and not common.flag(data.get("redactPii"), "redactPii"):
        raise HrAutomationError(
            "Removing contact details before a resume goes to Google is always on.", "redactPii", field="redactPii"
        )
    s.updated_by = common.hr_name(request)
    s.save()
    if changed:
        log_action(request, "update", "recruitment", record_id=s.pk, description="Recruitment settings changed",
                   new_values=changed)  # fmt: skip
    return s
