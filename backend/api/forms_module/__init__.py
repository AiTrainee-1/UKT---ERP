"""Forms - employee data collection & verification (owner brief 2026-12-01).

HR builds forms (/hr/Forms-creation) whose questions may be linked to employee profile fields (api/employee_fields.py);
employees answer on a public link (/f/<token>) after proving who they are with their employee code and date of birth;
HR approves or rejects each answer and "Apply to profile" writes only the approved ones, audited, the old value kept.

    common.py       the refusal type, body / paging readers, employee references
    definitions.py  forms: create / change / delete, structure, status, link, audience, figures, the default form
    public.py       the employee's link: info, identify (lockout, session), the questions per mode, submit
    review.py       submissions: list, detail, decide, request a correction, apply to the profile
    files.py        uploaded files: checks, storage, the signed short link
    views.py, urls.py
"""
