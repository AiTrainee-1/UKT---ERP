import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { CalendarClock, CheckCircle2, Eye, FileDown, Loader2, Plus, Wrench, XCircle } from "lucide-react";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  downloadServiceInvoice,
  useCancelService,
  useServiceRecords,
  useVehicleFetch,
  useVehicleLookups,
  vehicleErrorText,
  type ServiceDueRow,
  type VehicleRef,
  type VehicleServiceRecord,
} from "@/lib/api-client/custom-hooks";
import { FIRST, Figure, FROM, LAST, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { ServiceCompleteDialog, ServiceCreateDialog } from "../dialogs/ServiceDialogs";
import { SERVICE_TYPE_LABEL, formatDate, rupees, sortAlerts } from "../logic";
import { AlertChip, FormRow, NativeSelect, PRIMARY, PlateChip, ServerProblem, ServiceStatusPill } from "../parts";
import { useVehiclePaths } from "../shell";

const URL_DEFAULTS = { show: "open", vehicle: "" };

/** Cancel a record entered by mistake (the vehicle is free again when nothing else keeps it in the workshop). */
function CancelServiceDialog({ record, onClose }: { record: VehicleServiceRecord | null; onClose: () => void }) {
  const { toast } = useToast();
  const cancel = useCancelService();
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setReason("");
    setShown(false);
    setProblem(null);
  }, [record?.id]);
  if (!record) return null;
  const submit = () => {
    setShown(true);
    if (!reason.trim()) return;
    cancel.mutate(
      { id: record.id, reason: reason.trim() },
      {
        onSuccess: () => {
          toast({ title: "Record cancelled", description: record.vehicle.registrationNo });
          onClose();
        },
        onError: (e) => setProblem(vehicleErrorText(e, "The record could not be cancelled.")),
      },
    );
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !cancel.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="cancel-service-dialog">
        <DialogHeader>
          <DialogTitle>Cancel this record?</DialogTitle>
          <DialogDescription>
            {SERVICE_TYPE_LABEL[record.type] ?? record.type} of {record.vehicle.registrationNo} from{" "}
            {formatDate(record.startDate)}. The vehicle can be assigned again when no other record is open.
          </DialogDescription>
        </DialogHeader>
        <FormRow
          label="Reason"
          htmlFor="svc-cancel"
          required
          error={shown && !reason.trim() ? "Enter the reason." : null}
        >
          <Textarea
            id="svc-cancel"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl"
            data-testid="cancel-service-reason"
          />
        </FormRow>
        <ServerProblem text={problem} testId="cancel-service-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={cancel.isPending}>
            Keep record
          </Button>
          <Button variant="destructive" onClick={submit} disabled={cancel.isPending} data-testid="cancel-service-save">
            {cancel.isPending && <Loader2 size={14} className="mr-1.5 animate-spin" />}
            Cancel record
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Services coming due (by date or by km: the category's interval in Settings), from the service list. */
function UpcomingDue({
  rows,
  loading,
  canEdit,
  onSend,
}: {
  rows: ServiceDueRow[];
  loading: boolean;
  canEdit: boolean;
  onSend: (vehicle: VehicleRef) => void;
}) {
  const [, navigate] = useLocation();
  const { profilePath } = useVehiclePaths();
  if (loading) return <Skeleton className="h-40 w-full rounded-2xl" />;
  if (rows.length === 0)
    return (
      <EmptyNote
        icon={CalendarClock}
        title="No service is coming due"
        hint="Set the service interval of each category in Settings -> Service intervals."
        testId="upcoming-empty"
      />
    );
  return (
    <Card data-testid="upcoming-table">
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={FIRST}>Vehicle</TableHead>
              <TableHead>Due</TableHead>
              <TableHead className={`${LAST} text-right`}>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.vehicle.id} data-testid={`upcoming-${r.vehicle.id}`}>
                <TableCell className={`${FIRST} max-w-[14rem]`}>
                  <PlateChip regNo={r.vehicle.registrationNo} size="sm" />
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{r.vehicle.name}</p>
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {sortAlerts(r.alerts).map((a) => (
                      <AlertChip key={a.kind} alert={a} />
                    ))}
                  </div>
                </TableCell>
                <TableCell className={`${LAST} text-right`}>
                  <RowActions>
                    {canEdit && (
                      <RowAction
                        label="Send to service"
                        icon={<Wrench size={15} />}
                        color="amber"
                        onClick={() => onSend(r.vehicle)}
                        testId={`upcoming-send-${r.vehicle.id}`}
                        aria="Send to service"
                      />
                    )}
                    <RowAction
                      label="Service history"
                      icon={<Eye size={15} />}
                      color="blue"
                      onClick={() => navigate(profilePath(r.vehicle.id, "service"))}
                      testId={`upcoming-view-${r.vehicle.id}`}
                      aria="Service history"
                    />
                  </RowActions>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

/**
 * Company Vehicle -> Service & maintenance: the records (open by default; completed, cancelled or all from the dropdown;
 * one vehicle's history with the vehicle filter), what is coming due, and the create / complete / cancel dialogs. An
 * open record keeps its vehicle out of assignments until it is completed.
 */
export default function ServiceTab({ canEdit }: { canEdit: boolean }) {
  const [, navigate] = useLocation();
  const { profilePath } = useVehiclePaths();
  const api = useVehicleFetch();
  const { toast } = useToast();
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const upcoming = url.show === "due";
  const list = useServiceRecords({
    status: url.show === "all" || upcoming ? undefined : url.show,
    vehicleId: !upcoming && url.vehicle ? Number(url.vehicle) : null,
  });
  const lookups = useVehicleLookups();
  const [creating, setCreating] = useState<{ vehicle: VehicleRef | null } | null>(null);
  const [completing, setCompleting] = useState<VehicleServiceRecord | null>(null);
  const [cancelling, setCancelling] = useState<VehicleServiceRecord | null>(null);
  const [fetching, setFetching] = useState<number | null>(null);
  const rows = list.data?.items ?? [];
  const spent = list.data?.totals?.costTotal ?? 0;
  const columns = 6;

  const invoice = async (r: VehicleServiceRecord) => {
    setFetching(r.id);
    try {
      await downloadServiceInvoice(r.id, `invoice-${r.vehicle.registrationNo}-${r.startDate.slice(0, 10)}`, api);
    } catch (e) {
      toast({ title: "Could not download the invoice", description: vehicleErrorText(e, ""), variant: "destructive" });
    } finally {
      setFetching(null);
    }
  };

  return (
    <div className="space-y-4" data-testid="service-tab">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 p-3.5 sm:p-4">
          <NativeSelect
            value={url.show}
            onChange={(v) => setUrl({ show: v })}
            label="Show"
            className="flex-1 basis-40 sm:w-52 sm:flex-none"
            testId="service-show"
          >
            <option value="open">Open records</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
            <option value="all">All records</option>
            <option value="due">Upcoming service due</option>
          </NativeSelect>
          {!upcoming && (
            <NativeSelect
              value={url.vehicle}
              onChange={(v) => setUrl({ vehicle: v })}
              label="Vehicle"
              className="flex-1 basis-40 sm:w-56 sm:flex-none"
              testId="service-vehicle-filter"
            >
              <option value="">All vehicles</option>
              {(lookups.data?.vehicles ?? []).map((v) => (
                <option key={v.id} value={String(v.id)}>
                  {v.registrationNo} · {v.name}
                </option>
              ))}
            </NativeSelect>
          )}
          {!upcoming && !list.isLoading && rows.length > 0 && (
            <span className="text-xs text-slate-500" data-testid="service-spent">
              {list.data?.total ?? rows.length} record{(list.data?.total ?? rows.length) === 1 ? "" : "s"} ·{" "}
              {rupees(spent)} spent
            </span>
          )}
          {canEdit && (
            <Button
              className={`${PRIMARY} ml-auto max-sm:w-full`}
              onClick={() => setCreating({ vehicle: null })}
              data-testid="service-new"
            >
              <Plus size={15} /> New record
            </Button>
          )}
        </CardContent>
      </Card>

      {upcoming ? (
        <UpcomingDue
          rows={list.data?.upcomingDue ?? []}
          loading={list.isLoading}
          canEdit={canEdit}
          onSend={(vehicle) => setCreating({ vehicle })}
        />
      ) : (
        <Card data-testid="service-table">
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={FIRST}>Vehicle</TableHead>
                  <TableHead>Work</TableHead>
                  <TableHead className="hidden md:table-cell">Dates</TableHead>
                  <TableHead className={`${FROM.lg} text-right`}>Cost</TableHead>
                  <TableHead className="hidden sm:table-cell">Status</TableHead>
                  <TableHead className={`${LAST} text-right`}>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.isLoading ? (
                  Array.from({ length: 4 }).map((_, i) => (
                    <TableRow key={i}>
                      <TableCell colSpan={columns} className="px-4">
                        <Skeleton className="h-9 w-full" />
                      </TableCell>
                    </TableRow>
                  ))
                ) : list.isError ? (
                  <TableRow>
                    <TableCell colSpan={columns} className="px-4 py-8">
                      <p role="alert" className="text-center text-sm text-red-700" data-testid="service-error-list">
                        {vehicleErrorText(list.error, "The records could not be loaded.")}
                      </p>
                    </TableCell>
                  </TableRow>
                ) : rows.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={columns} className="p-4">
                      <EmptyNote
                        icon={Wrench}
                        title={url.show === "open" ? "No vehicle is in the workshop" : "No records match"}
                        testId="service-empty"
                      />
                    </TableCell>
                  </TableRow>
                ) : (
                  rows.map((r) => (
                    <TableRow key={r.id} data-testid={`service-row-${r.id}`}>
                      <TableCell className={`${FIRST} max-w-[12rem]`}>
                        <PlateChip regNo={r.vehicle.registrationNo} size="sm" />
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">{r.vehicle.name}</p>
                      </TableCell>
                      <TableCell className="max-w-[18rem]">
                        <p className="text-sm font-semibold text-slate-900">
                          {r.typeLabel ?? SERVICE_TYPE_LABEL[r.type] ?? r.type}
                        </p>
                        <p className="truncate text-xs text-muted-foreground" title={r.reason ?? undefined}>
                          {[r.reason, r.providerName].filter(Boolean).join(" · ") || "—"}
                        </p>
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap md:table-cell">
                        <p className="text-sm text-slate-800">From {formatDate(r.startDate)}</p>
                        <p
                          className={
                            r.isOverdue ? "text-[11px] font-semibold text-red-600" : "text-[11px] text-muted-foreground"
                          }
                        >
                          {r.actualCompletion
                            ? `Completed ${formatDate(r.actualCompletion)}`
                            : r.expectedCompletion
                              ? `${r.isOverdue ? "Was expected" : "Expected"} ${formatDate(r.expectedCompletion)}`
                              : "No date expected"}
                        </p>
                      </TableCell>
                      <TableCell className={`${FROM.lg} text-right`}>
                        <Figure
                          value={rupees(r.costTotal ?? 0)}
                          sub={
                            r.costParts || r.costLabour
                              ? `Parts ${rupees(r.costParts ?? 0)} · labour ${rupees(r.costLabour ?? 0)}`
                              : undefined
                          }
                          strong
                        />
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <ServiceStatusPill status={r.status} testId={`service-status-${r.id}`} />
                      </TableCell>
                      <TableCell className={`${LAST} text-right`}>
                        <RowActions>
                          {canEdit && r.status === "open" && (
                            <RowAction
                              label="Mark completed"
                              icon={<CheckCircle2 size={15} />}
                              color="emerald"
                              onClick={() => setCompleting(r)}
                              testId={`service-complete-${r.id}`}
                              aria="Mark completed"
                            />
                          )}
                          {r.invoiceUrl && (
                            <RowAction
                              label="Download invoice"
                              icon={<FileDown size={15} />}
                              color="blue"
                              onClick={() => void invoice(r)}
                              busy={fetching === r.id}
                              testId={`service-invoice-${r.id}`}
                              aria="Download invoice"
                            />
                          )}
                          {canEdit && r.status === "open" && (
                            <RowAction
                              label="Cancel record"
                              icon={<XCircle size={15} />}
                              color="red"
                              onClick={() => setCancelling(r)}
                              testId={`service-cancel-${r.id}`}
                              aria="Cancel record"
                            />
                          )}
                          <RowAction
                            label="Vehicle's service history"
                            icon={<Eye size={15} />}
                            color="blue"
                            onClick={() => navigate(profilePath(r.vehicle.id, "service"))}
                            testId={`service-view-${r.id}`}
                            aria="Vehicle's service history"
                          />
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <ServiceCreateDialog open={!!creating} onClose={() => setCreating(null)} vehicle={creating?.vehicle ?? null} />
      <ServiceCompleteDialog open={!!completing} onClose={() => setCompleting(null)} record={completing} />
      <CancelServiceDialog record={cancelling} onClose={() => setCancelling(null)} />
    </div>
  );
}
