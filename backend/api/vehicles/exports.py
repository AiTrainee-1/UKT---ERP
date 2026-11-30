"""Excel / PDF of the Company Vehicle reports, made by the Report Center's own writers (reporting/export_xlsx.build_xlsx,
reporting/export_pdf.build_pdf; letterhead from reporting/branding) so the files look exactly like every other HRMS
export: the company letterhead, the title band, the filters line, a zebra table with a totals row, "Page x of y".

Row ceilings as in the Report Center (30,000 for Excel, 5,000 for PDF): above them the answer is 413
{"error", "code": "too_many_rows", "limit"} and no file. Every file is audit-logged (log_action "export", module vehicles).
"""

from __future__ import annotations

import logging

from django.http import HttpResponse
from rest_framework.response import Response

from ..audit_utils import log_action
from ..clock import ist_now
from ..reporting.access import hr_display_name
from ..reporting.export_pdf import build_pdf
from ..reporting.export_xlsx import build_xlsx
from ..reporting.filters import ReportContext
from ..reporting.runner import PDF_ROW_LIMIT, XLSX_ROW_LIMIT, RunOutput
from ..reporting.types import ReportResult, ReportSpec
from . import constants as C
from .reports import Report

logger = logging.getLogger(__name__)

XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
PDF_MIME = "application/pdf"
ROW_LIMITS = {"xlsx": XLSX_ROW_LIMIT, "pdf": PDF_ROW_LIMIT}


def build(report: Report, fmt: str, generated_by: str = "HR", request=None) -> bytes:
    """The file's bytes."""
    spec = ReportSpec(
        id=f"vehicles-{report.kind}",
        title=report.title,
        description="",
        category="admin",
        filters=(),
        columns=tuple(report.columns),
        run=lambda ctx: ReportResult(rows=[]),
        landscape=True,
    )
    limit = ROW_LIMITS[fmt]
    out = RunOutput(
        spec=spec,
        ctx=ReportContext(request=request, spec=spec, params={}, row_limit=limit, purpose=fmt),
        columns=list(report.columns),
        rows=report.rows,
        totals=report.totals,
        summary=report.summary,
        notes=list(report.notes),
        filters=list(report.filters),
        generated_at=ist_now().strftime("%Y-%m-%d %H:%M"),
        generated_by=generated_by,
        truncated=False,
        limit=limit,
        row_count=len(report.rows),
    )
    return build_xlsx(out) if fmt == "xlsx" else build_pdf(out)


def file_response(request, report: Report, fmt) -> HttpResponse | Response:
    fmt = str(fmt or "").strip().lower()
    if fmt not in ROW_LIMITS:
        return Response({"error": "Choose Excel (xlsx) or PDF.", "code": "invalid_format"}, status=400)
    limit = ROW_LIMITS[fmt]
    if len(report.rows) > limit:
        return Response(
            {"error": "Too many rows for one file. Narrow the filters.", "code": "too_many_rows", "limit": limit},
            status=413,
        )
    try:
        content = build(report, fmt, hr_display_name(request), request)
    except Exception:
        logger.exception("vehicle report export %s (%s) failed", report.kind, fmt)
        return Response({"error": "The file could not be made. Please try again.", "code": "export_failed"}, status=500)
    described = "; ".join(f"{k}: {v}" for k, v in report.filters) or "no filters"
    log_action(
        request,
        "export",
        C.MODULE,
        description=f"Company Vehicle: {report.title} - {fmt.upper()} - {len(report.rows)} rows - {described}"[:480],
    )
    stamp = ist_now().strftime("%Y%m%d_%H%M")
    response = HttpResponse(content, content_type=XLSX_MIME if fmt == "xlsx" else PDF_MIME)
    response["Content-Disposition"] = f'attachment; filename="vehicles_{report.kind}_{stamp}.{fmt}"'
    response["Cache-Control"] = "no-store"
    return response
