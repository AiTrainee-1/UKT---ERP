"""Promotion & Increment (owner 2026-12-04): centralized, approved salary changes for staff and production.

service.py           the request lifecycle (create / submit / resend / cancel / decide / apply)
history.py           the salary in force for a pay period (staff engines; production_rate_on for the production engine)
periods.py           which pay periods a change may reach (finalized / paid never change) and the labels
links.py             the approver's secure single-use expiring link, sent by email and WhatsApp
production_split.py  the production salary structure (Per-Day Shift Salary + Others = the Overall Shift Salary)
lock.py              the salary lock every employee update path applies
views.py / urls.py   the API; scheduler.py the daily job applying changes on their effective date
"""
