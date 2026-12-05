import { useEffect, useState } from "react";
import { AlertTriangle, Factory, Loader2, Save } from "lucide-react";
import EmployeeSearchSelect from "@/components/EmployeeSearchSelect";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/lib/api-client/custom-fetch";
import { useListEmployeesLite } from "@/lib/api-client";
import { errorMessage } from "../compensation/logic";
import { formatDateTime } from "../settlement/shared";
import {
  LINK_DAYS_MAX,
  LINK_DAYS_MIN,
  contactWarning,
  useSalaryApprovalSettings,
  useSaveSalaryApprovalSettings,
} from "./factory-manager-api";

const DAY_CHOICES = Array.from({ length: LINK_DAYS_MAX - LINK_DAYS_MIN + 1 }, (_, i) => LINK_DAYS_MIN + i);

/**
 * Approval Workflow Control -> Factory Manager (owner 2026-12-04): the employee who approves every production salary
 * change through the secure link (Promotion & Increment -> Production), and how many days such a link works. Without a
 * Factory Manager no production request can be sent. A branch login sees it and cannot change it.
 */
export default function FactoryManagerSection() {
  const { toast } = useToast();
  const { user } = useAuth();
  // one company-wide answer: a branch login sees it and cannot change it
  const branchLogin = user?.branchId != null;
  const settings = useSalaryApprovalSettings();
  const save = useSaveSalaryApprovalSettings();
  const employees = useListEmployeesLite({ status: "active" });
  const [managerId, setManagerId] = useState("");
  const [days, setDays] = useState("7");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!settings.data) return;
    setManagerId(settings.data.factoryManager ? String(settings.data.factoryManager.id) : "");
    setDays(String(settings.data.linkDays || 7));
  }, [settings.data]);

  const stored = settings.data;
  const changed =
    !!stored &&
    (managerId !== (stored.factoryManager ? String(stored.factoryManager.id) : "") || Number(days) !== stored.linkDays);
  const picked = employees.data?.find((e) => String(e.id) === managerId);
  const shownManager =
    stored?.factoryManager && String(stored.factoryManager.id) === managerId ? stored.factoryManager : null;
  const warning = contactWarning(shownManager);
  const refused = settings.error instanceof ApiError && settings.error.status === 403;

  const submit = async () => {
    setError(null);
    try {
      await save.mutateAsync({ factoryManagerId: managerId ? Number(managerId) : null, linkDays: Number(days) });
      toast({
        title: managerId ? "Factory Manager saved" : "Factory Manager removed",
        description: managerId
          ? "New production salary change requests go to them for approval."
          : "No production salary change request can be sent until one is set.",
      });
    } catch (e) {
      setError(errorMessage(e, "The Factory Manager could not be saved. Try again."));
    }
  };

  return (
    <Card className="rounded-2xl" data-testid="factory-manager-section">
      <CardContent className="space-y-4 p-4">
        <div className="flex items-start gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
            <Factory size={18} aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="font-semibold text-slate-900">Factory Manager</p>
            <p className="text-xs text-muted-foreground">
              Approves every production salary change (Promotion &amp; Increment → Production) through a secure link
              sent by email and WhatsApp. Staff salary changes go to the employee&apos;s own Department Head.
            </p>
          </div>
        </div>

        {settings.isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : refused ? (
          <p className="text-sm text-muted-foreground" data-testid="factory-manager-hidden">
            Your login cannot see this setting.
          </p>
        ) : settings.isError ? (
          <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            {errorMessage(settings.error, "The Factory Manager could not be loaded.")}
          </p>
        ) : (
          <>
            {!stored?.factoryManager && (
              <p
                className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
                data-testid="factory-manager-unset"
              >
                <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
                No Factory Manager is set, so no production salary change can be sent for approval.
              </p>
            )}
            <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_12rem]">
              <div className="space-y-1.5">
                <Label className="text-xs">Employee</Label>
                <EmployeeSearchSelect
                  employees={employees.data}
                  value={managerId}
                  onChange={(v) => {
                    setManagerId(v);
                    setError(null);
                  }}
                  placeholder={employees.isLoading ? "Loading employees…" : "Search by employee code or name…"}
                  dataTestId="factory-manager-picker"
                />
                {picked && (
                  <p className="text-xs text-muted-foreground">
                    {[picked.designationTitle, picked.departmentName].filter(Boolean).join(" · ") || "—"}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="fm-days" className="text-xs">
                  Link works for
                </Label>
                <Select value={days} onValueChange={setDays}>
                  <SelectTrigger id="fm-days" className="h-10" data-testid="factory-manager-days">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DAY_CHOICES.map((d) => (
                      <SelectItem key={d} value={String(d)}>
                        {d} day{d === 1 ? "" : "s"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {warning && (
              <p className="text-xs text-amber-700" data-testid="factory-manager-contact">
                {warning}
              </p>
            )}
            {branchLogin && (
              <p className="text-xs text-muted-foreground" data-testid="factory-manager-branch">
                One Factory Manager for the whole company: only a whole-company login can change it.
              </p>
            )}
            {error && (
              <p
                className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700"
                role="alert"
                data-testid="factory-manager-error"
              >
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-muted-foreground">
                {stored?.updatedAt
                  ? `Last changed ${formatDateTime(stored.updatedAt)}${stored.updatedBy ? ` by ${stored.updatedBy}` : ""}.`
                  : "The link lifetime also applies to staff approval links."}
              </p>
              <div className="flex gap-2">
                {managerId && !branchLogin && (
                  <Button variant="outline" size="sm" onClick={() => setManagerId("")} disabled={save.isPending}>
                    Clear
                  </Button>
                )}
                <Button
                  size="sm"
                  className="gap-1.5"
                  onClick={() => void submit()}
                  disabled={!changed || save.isPending || branchLogin}
                  data-testid="factory-manager-save"
                >
                  {save.isPending ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden />
                  ) : (
                    <Save size={14} aria-hidden />
                  )}
                  Save Factory Manager
                </Button>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
