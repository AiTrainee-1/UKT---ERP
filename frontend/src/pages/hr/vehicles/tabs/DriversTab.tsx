import { useMemo, useState } from "react";
import { IdCard, Pencil, Plus, Power, Search, UserCheck } from "lucide-react";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDebounced } from "@/hooks/use-debounced";
import { useToast } from "@/hooks/use-toast";
import {
  useUpdateDriver,
  useVehicleDrivers,
  vehicleErrorText,
  type VehicleDriver,
} from "@/lib/api-client/custom-hooks";
import { FIRST, FROM, LAST, Pill, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { DriverDialog } from "../dialogs/DriverDialog";
import { licenceChip, personCode } from "../logic";
import { NativeSelect, PRIMARY, VehiclePhoto } from "../parts";

const URL_DEFAULTS = { q: "", show: "active" };

/**
 * Company Vehicle -> Drivers: the driver registry (HRMS employees who drive and outside drivers), with the licence and its
 * expiry as a chip (red once expired, orange within a week, amber within the alert days), active or not.
 */
export default function DriversTab({ canEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const [query, setQuery] = useState(url.q);
  const q = useDebounced(query, 200);
  const drivers = useVehicleDrivers();
  const update = useUpdateDriver();
  const [editing, setEditing] = useState<VehicleDriver | null>(null);
  const [adding, setAdding] = useState(false);
  const [toggling, setToggling] = useState<number | null>(null);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (drivers.data ?? [])
      .filter((d) => (url.show === "active" ? d.isActive : url.show === "inactive" ? !d.isActive : true))
      .filter(
        (d) =>
          !needle ||
          [d.name, d.phone, d.licenceNo, personCode(d.employee)]
            .filter(Boolean)
            .join(" ")
            .toLowerCase()
            .includes(needle),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [drivers.data, q, url.show]);
  const columns = 5;

  const toggle = (d: VehicleDriver) => {
    setToggling(d.id);
    update.mutate(
      { id: d.id, input: { isActive: !d.isActive } },
      {
        onSuccess: () =>
          toast({ title: d.isActive ? "Driver made inactive" : "Driver active again", description: d.name }),
        onError: (e) =>
          toast({ title: "Could not change the driver", description: vehicleErrorText(e, ""), variant: "destructive" }),
        onSettled: () => setToggling(null),
      },
    );
  };

  return (
    <div className="space-y-4" data-testid="drivers-tab">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 p-3.5 sm:p-4">
          <div className="relative w-full flex-1 sm:min-w-[14rem]">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              className="pl-9"
              placeholder="Search by name, phone, licence or code…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setUrl({ q: e.target.value });
              }}
              aria-label="Search the drivers"
              data-testid="drivers-search"
            />
          </div>
          <NativeSelect
            value={url.show}
            onChange={(v) => setUrl({ show: v })}
            label="Show"
            className="flex-1 basis-36 sm:w-40 sm:flex-none"
            testId="drivers-show"
          >
            <option value="active">Active drivers</option>
            <option value="inactive">Inactive drivers</option>
            <option value="all">All drivers</option>
          </NativeSelect>
          {canEdit && (
            <Button className={`${PRIMARY} max-sm:w-full`} onClick={() => setAdding(true)} data-testid="driver-add">
              <Plus size={15} /> Add driver
            </Button>
          )}
        </CardContent>
      </Card>

      <Card data-testid="drivers-table">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Driver</TableHead>
                <TableHead className="hidden md:table-cell">Who</TableHead>
                <TableHead className={FROM.lg}>Licence</TableHead>
                <TableHead>Licence expiry</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {drivers.isLoading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={columns} className="px-4">
                      <Skeleton className="h-9 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : drivers.isError ? (
                <TableRow>
                  <TableCell colSpan={columns} className="px-4 py-8">
                    <p role="alert" className="text-center text-sm text-red-700">
                      {vehicleErrorText(drivers.error, "The drivers could not be loaded.")}
                    </p>
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={columns} className="p-4">
                    <EmptyNote
                      icon={IdCard}
                      title={drivers.data?.length ? "No driver matches" : "No drivers yet"}
                      hint={
                        drivers.data?.length ? undefined : "Add the company's drivers: employees or outside drivers."
                      }
                      testId="drivers-empty"
                    />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((d) => {
                  const chip = licenceChip(d);
                  return (
                    <TableRow
                      key={d.id}
                      data-testid={`driver-row-${d.id}`}
                      className={d.isActive ? undefined : "opacity-70"}
                    >
                      <TableCell className={`${FIRST} max-w-[16rem]`}>
                        <div className="flex min-w-0 items-center gap-2.5">
                          <VehiclePhoto
                            url={d.photoUrl}
                            alt={d.name}
                            icon="bike"
                            className="h-9 w-9 shrink-0 rounded-xl"
                            iconSize={15}
                          />
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-900">{d.name}</p>
                            <p className="truncate text-xs text-muted-foreground">{d.phone || "No phone"}</p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        {d.employee ? (
                          <span className="inline-flex items-center gap-1.5 text-sm text-slate-700">
                            <UserCheck size={13} className="text-emerald-600" aria-hidden />
                            Employee <span className="font-mono text-xs">{personCode(d.employee)}</span>
                          </span>
                        ) : (
                          <span className="text-sm text-slate-600">Outside driver</span>
                        )}
                        {!d.isActive && <p className="text-[11px] text-muted-foreground">Inactive</p>}
                      </TableCell>
                      <TableCell className={FROM.lg}>
                        <p className="font-mono text-sm text-slate-800">{d.licenceNo || "—"}</p>
                        {d.licenceClass && <p className="text-[11px] text-muted-foreground">{d.licenceClass}</p>}
                      </TableCell>
                      <TableCell>
                        {chip ? (
                          <Pill tone={chip.tone} testId={`driver-expiry-${d.id}`}>
                            {chip.text}
                          </Pill>
                        ) : (
                          <span className="text-xs text-muted-foreground">Not entered</span>
                        )}
                      </TableCell>
                      <TableCell className={`${LAST} text-right`}>
                        <RowActions>
                          {canEdit && (
                            <>
                              <RowAction
                                label="Edit driver"
                                icon={<Pencil size={15} />}
                                color="blue"
                                onClick={() => setEditing(d)}
                                testId={`driver-edit-${d.id}`}
                                aria={`Edit ${d.name}`}
                              />
                              <RowAction
                                label={d.isActive ? "Make inactive" : "Make active"}
                                icon={<Power size={15} />}
                                color={d.isActive ? "amber" : "emerald"}
                                onClick={() => toggle(d)}
                                busy={toggling === d.id}
                                testId={`driver-toggle-${d.id}`}
                                aria={d.isActive ? `Make ${d.name} inactive` : `Make ${d.name} active`}
                              />
                            </>
                          )}
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <DriverDialog open={adding || !!editing} onClose={() => (setAdding(false), setEditing(null))} driver={editing} />
    </div>
  );
}
