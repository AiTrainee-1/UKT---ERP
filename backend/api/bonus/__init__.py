"""Bonus Management, split into Staff Bonus and Production Bonus (owner brief 2026-12-04).

The statutory bonus (Payment of Bonus Act, 1965) of staff and of production workers is worked out, managed and paid on
two pages of its own (/hr/bonus/staff, /hr/bonus/production, with the hub /hr/bonus), each following its own settings
(Settings -> Bonus -> Staff bonus settings / Production bonus settings). Changing one category never moves the other's
figures.

    rules.py    the settings of each category: the company row, a branch's own values on top, validation, the audited save
    engine.py   the calculation: which employees, which payslips, the bonus wage, eligibility, rounding
    views.py    the HTTP endpoints (urls_bonus.py): settings, preview, generate, register, status changes, export, summary

models/bonus.py holds the tables (BonusSettings, BonusBranchOverride, BonusStatusChange); models/payroll.py's Bonus is the
register row (now with its category). Migration 0216 copied the old Settings values into both categories, so every figure
is the same after the split until HR changes a setting.
"""
