"""Employees -> Contractor Employees (owner brief 2026-12-01; page /hr/Contracters-emp, API /api/contract-workforce/*).

Contractors, their workers and each worker's daily PRESENT / ABSENT, nothing else (no hours, late, shifts, OT or pay). A
contract worker is NOT an Employee: they live in their own tables (models/contract_workforce.py) and never reach payroll,
the attendance engine, leave, compensation, reports, the apps or notifications.

    ingest.py     what every biometric path calls BEFORE treating a device user id as an employee's or as unknown: a
                  contract worker's id becomes a ContractPunch + a present ContractPresenceDay, never an AttendanceLog or
                  an UnmatchedPunch
    service.py    device id / code allocation, who counts on a day, the headcount summary, the nightly absent rows, the
                  Employee-code guard
    views.py      the HR API (permission key employees.contract, branch scoped by unit)
    scheduler.py  the nightly absent job (00:20 IST, idempotent, catches up the last days)
"""
