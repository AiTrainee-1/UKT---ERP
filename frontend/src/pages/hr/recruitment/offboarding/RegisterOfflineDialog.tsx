import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { CalendarClock, FileUp, Loader2, Search, UserMinus, X } from "lucide-react";
import { Avatar } from "@/components/payroll/kit/parts";
import { formatBytes } from "@/components/hr-automation/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useDebounced } from "@/hooks/use-debounced";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type { Employee } from "@/lib/api-client";
import {
  offboardingErrorText,
  useListEmployeesPaginated,
  useOffboardingSettings,
  useRegisterOfflineResignation,
} from "@/lib/api-client/custom-hooks";
import {
  EMPTY_OFFLINE,
  REASONS,
  formatDate,
  noticePreview,
  offlineProblems,
  todayIso,
  type OfflineForm,
} from "./logic";
import { FormRow, NativeSelect, ServerProblem } from "./parts";
import { requestPath } from "./routes";

const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";

type Picked = {
  id: number;
  name: string;
  code: string;
  department: string;
  designation: string;
  designationId: number | null;
};

const pickedOf = (e: Employee): Picked => ({
  id: e.id,
  name: [e.firstName, e.lastName].filter(Boolean).join(" ").trim() || e.employeeCode || "—",
  code: e.employeeCode ?? "",
  department: e.departmentName ?? "",
  designation: e.designationTitle ?? "",
  designationId: e.designationId ?? null,
});

/**
 * "Register offline resignation" (the owner: HR registers a resignation handed in on paper, with the proof): the
 * employee (an active staff employee, found by name or code; the details come from HRMS), the reason and remarks, the
 * day it was handed in, the last working date asked for (the policy's notice and date are shown), and the written
 * resignation as a file. Saving starts the same automation as a resignation from the apps (acknowledgement, review).
 */
export default function RegisterOfflineDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const register = useRegisterOfflineResignation();
  const today = todayIso();
  const [form, setForm] = useState<OfflineForm>({ ...EMPTY_OFFLINE, submittedOn: today });
  const [reasonChoice, setReasonChoice] = useState("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [query, setQuery] = useState("");
  const search = useDebounced(query, 300);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setForm({ ...EMPTY_OFFLINE, submittedOn: todayIso() });
    setReasonChoice("");
    setPicked(null);
    setQuery("");
    setShow(false);
    setProblem(null);
  }, [open]);

  const employees = useListEmployeesPaginated(
    { page: 1, pageSize: 8, employmentType: "staff", status: "active", search: search.trim() || undefined },
    { enabled: open && !picked && search.trim().length >= 2 },
  );
  // the notice the policy gives (Settings: the designation's days, else the default), shown before saving; the server
  // works it out again (and counts working days itself) when the resignation is saved
  const settings = useOffboardingSettings(open);
  const preview = picked ? noticePreview(settings.data, picked.designationId, form.submittedOn) : null;
  const set = <K extends keyof OfflineForm>(key: K, value: OfflineForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const reason = reasonChoice === "Other" ? form.reason : reasonChoice;
  const problems = useMemo(() => offlineProblems({ ...form, reason }, today), [form, reason, today]);
  const err = (key: keyof OfflineForm) => (show ? (problems[key] ?? null) : null);

  const save = () => {
    setShow(true);
    setProblem(null);
    if (Object.keys(problems).length > 0 || !picked) return;
    register.mutate(
      {
        employeeId: picked.id,
        reason: reason.trim(),
        remarks: form.remarks.trim(),
        submittedOn: form.submittedOn,
        requestedLwd: form.requestedLwd || null,
        evidence: form.evidence,
      },
      {
        onSuccess: (detail) => {
          toast({
            title: `Resignation registered${detail?.request?.refNo ? `: ${detail.request.refNo}` : ""}`,
            description: "The acknowledgement and the review request are on their way.",
          });
          onClose();
          if (detail?.request?.id) navigate(requestPath(detail.request.id));
        },
        onError: (e) => setProblem(offboardingErrorText(e, "The resignation could not be registered.")),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !register.isPending && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto p-4 sm:p-6"
        data-testid="offline-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-black">
            <UserMinus size={18} className="text-[#006496]" aria-hidden /> Register offline resignation
          </DialogTitle>
          <DialogDescription>
            For a resignation handed in on paper. The employee stays active through the notice period.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <FormRow label="Employee" htmlFor="off-employee" required error={err("employeeId")} className="sm:col-span-2">
            {picked ? (
              <div
                className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2"
                data-testid="off-picked"
              >
                <Avatar name={picked.name} size={32} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">{picked.name}</p>
                  <p className="truncate text-xs text-slate-500">
                    <span className="font-mono">{picked.code}</span>
                    {picked.department ? ` · ${picked.department}` : ""}
                    {picked.designation ? ` · ${picked.designation}` : ""}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1 text-xs"
                  onClick={() => {
                    setPicked(null);
                    set("employeeId", "");
                  }}
                  data-testid="off-change-employee"
                >
                  <X size={13} /> Change
                </Button>
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="relative">
                  <Search
                    size={15}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                    aria-hidden
                  />
                  <Input
                    id="off-employee"
                    className="h-9 rounded-xl pl-9"
                    placeholder="Type a name or employee code (staff, active)"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    data-testid="off-employee-search"
                  />
                </div>
                {search.trim().length >= 2 && (
                  <div className="rounded-xl border border-slate-200 bg-white" data-testid="off-employee-results">
                    {employees.isLoading ? (
                      <Skeleton className="m-2 h-16" />
                    ) : employees.isError ? (
                      <p className="px-3 py-2 text-xs text-red-700">
                        {offboardingErrorText(employees.error, "The employees could not be searched.")}
                      </p>
                    ) : (employees.data?.results ?? []).length === 0 ? (
                      <p className="px-3 py-2 text-xs text-slate-500">No active staff employee matches.</p>
                    ) : (
                      <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto">
                        {(employees.data?.results ?? []).map((e) => {
                          const p = pickedOf(e);
                          return (
                            <li key={e.id}>
                              <button
                                type="button"
                                onClick={() => {
                                  setPicked(p);
                                  set("employeeId", String(p.id));
                                }}
                                className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-slate-50"
                                data-testid={`off-employee-${e.id}`}
                              >
                                <Avatar name={p.name} size={28} />
                                <span className="min-w-0">
                                  <span className="block truncate text-sm font-medium text-slate-900">{p.name}</span>
                                  <span className="block truncate text-xs text-slate-500">
                                    <span className="font-mono">{p.code}</span>
                                    {p.department ? ` · ${p.department}` : ""}
                                  </span>
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
          </FormRow>

          <FormRow label="Reason for resignation" htmlFor="off-reason" required error={err("reason")}>
            <NativeSelect
              id="off-reason"
              value={reasonChoice}
              onChange={setReasonChoice}
              label="Reason for resignation"
              className="w-full"
              testId="off-reason"
            >
              <option value="">Choose…</option>
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </NativeSelect>
            {reasonChoice === "Other" && (
              <Input
                className="mt-1.5 h-9 rounded-xl"
                placeholder="The reason in a few words"
                value={form.reason}
                onChange={(e) => set("reason", e.target.value)}
                aria-label="Other reason"
                data-testid="off-reason-other"
              />
            )}
          </FormRow>

          <FormRow label="Resignation submission date" htmlFor="off-submitted" required error={err("submittedOn")}>
            <Input
              id="off-submitted"
              type="date"
              max={today}
              value={form.submittedOn}
              onChange={(e) => set("submittedOn", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="off-submitted"
            />
          </FormRow>

          <div
            className="rounded-xl bg-sky-50 px-3 py-2.5 text-xs text-sky-900 sm:col-span-2"
            data-testid="off-notice-preview"
          >
            <p className="flex items-center gap-1.5 font-semibold">
              <CalendarClock size={13} aria-hidden /> Applicable notice period
            </p>
            {!picked ? (
              <p className="mt-0.5">
                Choose the employee to see the notice period from their designation and Settings.
              </p>
            ) : preview ? (
              <p className="mt-0.5">
                {preview.days} {preview.basis === "working" ? "working" : "calendar"} days ({preview.source})
                {preview.computed
                  ? `: last working date ${formatDate(preview.computed)}.`
                  : ": the server works out the last working date (working days skip Sundays and holidays)."}
              </p>
            ) : (
              <p className="mt-0.5">
                The notice period and the last working date are worked out when the resignation is saved.
              </p>
            )}
          </div>

          <FormRow
            label="Requested last working date"
            htmlFor="off-lwd"
            hint="Leave empty to use the notice period's date."
            error={err("requestedLwd")}
          >
            <Input
              id="off-lwd"
              type="date"
              value={form.requestedLwd}
              onChange={(e) => set("requestedLwd", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="off-lwd"
            />
          </FormRow>

          <FormRow label="Written resignation (proof)" htmlFor="off-evidence" required error={err("evidence")}>
            <input
              ref={fileRef}
              id="off-evidence"
              type="file"
              accept=".pdf,.jpg,.jpeg,.png"
              className="sr-only"
              onChange={(e) => set("evidence", e.target.files?.[0] ?? null)}
              data-testid="off-evidence"
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className={cn(
                "flex h-9 w-full items-center gap-2 rounded-xl border border-dashed px-3 text-left text-sm",
                form.evidence ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-slate-300 text-slate-600",
              )}
              data-testid="off-evidence-pick"
            >
              <FileUp size={14} aria-hidden />
              <span className="min-w-0 truncate">
                {form.evidence
                  ? `${form.evidence.name} (${formatBytes(form.evidence.size)})`
                  : "Choose a PDF, JPG or PNG (up to 10 MB)"}
              </span>
            </button>
          </FormRow>

          <FormRow label="Resignation remarks" htmlFor="off-remarks" className="sm:col-span-2">
            <Textarea
              id="off-remarks"
              rows={3}
              value={form.remarks}
              onChange={(e) => set("remarks", e.target.value)}
              className="rounded-xl text-sm"
              placeholder="What the letter says, any discussion with the employee"
              data-testid="off-remarks"
            />
          </FormRow>
        </div>

        <ServerProblem text={problem} testId="off-error" />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={register.isPending}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={save} disabled={register.isPending} data-testid="off-save">
            {register.isPending ? <Loader2 size={14} className="animate-spin" /> : <UserMinus size={14} />}
            Register resignation
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
