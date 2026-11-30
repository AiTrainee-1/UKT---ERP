import { useMemo, useState } from "react";
import {
  CarFront,
  Copy,
  Eye,
  History,
  KeyRound,
  Loader2,
  LogOut,
  Pencil,
  Power,
  Search,
  Trash2,
  UserPlus,
} from "lucide-react";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import {
  useDeleteVehiclePortalLogin,
  useSignOutVehiclePortalLogin,
  useUpdateVehiclePortalLogin,
  useVehiclePortalLogins,
  type VehiclePortalLogin,
} from "@/lib/api-client/custom-hooks";
import { FIRST, FROM, LAST, PersonCell, Pill, RowAction, RowActions, muted } from "@/pages/hr/settlement/table-kit";
import { formatWhen } from "@/pages/hr/vehicles/logic";
import {
  ResetVehiclePasswordDialog,
  RevealVehiclePasswordDialog,
  VehicleLoginHistoryDialog,
  VehiclePortalLoginDialog,
  errorText,
} from "./VehiclePortalDialogs";
import { PORTAL_TABS, fullPermissions, permissionSummary, portalAddress } from "./vehicle-portal-logic";

type Confirm = { kind: "signout" | "delete"; login: VehiclePortalLogin } | null;

/** "Edit: Dashboard, Vehicles … · View: Settings" for a hover. */
function permissionDetail(login: VehiclePortalLogin): string {
  const full = fullPermissions(login.permissions);
  const by = (level: string) => PORTAL_TABS.filter((t) => full[t.key] === level).map((t) => t.label);
  return [
    by("edit").length ? `Edit: ${by("edit").join(", ")}` : "",
    by("view").length ? `View: ${by("view").join(", ")}` : "",
    by("hidden").length ? `Hidden: ${by("hidden").join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Account Management -> Vehicle portal logins: the logins of the Company Vehicle portal (/vehicle-login), each with its
 * tabs (hidden / view / edit) and unit, in the All Employees table style with icon actions: edit, reset password, view
 * password, sign out everywhere, switch on / off, sign-in history, delete (only one that never signed in).
 */
export default function VehiclePortalTab({
  creating,
  onCreatingChange,
}: {
  /** The page's "Create vehicle login" button opens the dialog here. */
  creating: boolean;
  onCreatingChange: (open: boolean) => void;
}) {
  const { toast } = useToast();
  const logins = useVehiclePortalLogins();
  const update = useUpdateVehiclePortalLogin();
  const signOut = useSignOutVehiclePortalLogin();
  const remove = useDeleteVehiclePortalLogin();
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<"" | "active" | "inactive">("");
  const [editing, setEditing] = useState<VehiclePortalLogin | null>(null);
  const [resetting, setResetting] = useState<VehiclePortalLogin | null>(null);
  const [revealing, setRevealing] = useState<VehiclePortalLogin | null>(null);
  const [historyOf, setHistoryOf] = useState<VehiclePortalLogin | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState<number | null>(null);
  // the portal is a page of this site (not of the API's origin)
  const address = portalAddress(typeof window !== "undefined" ? window.location.origin : "");

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (logins.data ?? [])
      .filter((l) => (show === "active" ? l.isActive : show === "inactive" ? !l.isActive : true))
      .filter(
        (l) =>
          !q ||
          [l.name, l.username, l.employee?.name, l.branch?.name, l.phone, l.email]
            .filter(Boolean)
            .join(" ")
            .toLowerCase()
            .includes(q),
      )
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name));
  }, [logins.data, query, show]);

  const toggle = (l: VehiclePortalLogin) => {
    setBusy(l.id);
    update.mutate(
      { id: l.id, input: { isActive: !l.isActive } },
      {
        onSuccess: () =>
          toast({
            title: l.isActive ? "Login switched off" : "Login switched on",
            description: l.isActive ? `${l.username} is signed out everywhere and cannot sign in.` : l.username,
          }),
        onError: (e) => toast({ title: "Could not change it", description: errorText(e, ""), variant: "destructive" }),
        onSettled: () => setBusy(null),
      },
    );
  };

  const runConfirm = () => {
    const c = confirm;
    if (!c) return;
    if (c.kind === "signout")
      signOut.mutate(c.login.id, {
        onSuccess: (r) => {
          toast({
            title: "Signed out everywhere",
            description:
              typeof r?.signedOut === "number"
                ? `${r.signedOut} browser${r.signedOut === 1 ? "" : "s"} signed out.`
                : undefined,
          });
          setConfirm(null);
        },
        onError: (e) => toast({ title: "Could not sign out", description: errorText(e, ""), variant: "destructive" }),
      });
    else
      remove.mutate(c.login.id, {
        onSuccess: (r) => {
          toast(
            r?.deleted === false
              ? {
                  title: "Login switched off",
                  description: `${c.login.username} had signed in before: it is kept, switched off.`,
                }
              : { title: "Login deleted", description: c.login.username },
          );
          setConfirm(null);
        },
        onError: (e) =>
          toast({
            title: "Could not delete it",
            description: errorText(e, "A login that has signed in can only be switched off."),
            variant: "destructive",
          }),
      });
  };

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(address);
      toast({ title: "Address copied", description: address });
    } catch {
      toast({ title: "Copy the address by hand", description: address });
    }
  };
  const columns = 6;
  const confirmBusy = signOut.isPending || remove.isPending;

  return (
    <div className="mt-3 space-y-4" data-testid="vehicle-portal-tab">
      <div className="flex flex-wrap items-start gap-3 rounded-2xl border border-sky-100 bg-sky-50 px-4 py-3 text-sm text-sky-900">
        <CarFront size={18} className="mt-0.5 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Company Vehicle portal</p>
          <p className="text-xs text-sky-800">
            These logins sign in at <span className="font-mono">{address}</span> and see only Company Vehicle (the tabs
            set here), never another HRMS module.
          </p>
        </div>
        <Button variant="outline" size="sm" className="gap-1.5 bg-white text-xs" onClick={() => void copyAddress()}>
          <Copy size={13} /> Copy address
        </Button>
      </div>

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
              placeholder="Search by name, username, employee or branch…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search the vehicle logins"
              data-testid="vp-search"
            />
          </div>
          <select
            value={show}
            onChange={(e) => setShow(e.target.value as typeof show)}
            aria-label="Show"
            className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700"
            data-testid="vp-show"
          >
            <option value="">All logins</option>
            <option value="active">Switched on</option>
            <option value="inactive">Switched off</option>
          </select>
        </CardContent>
      </Card>

      <Card data-testid="vp-table">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Login</TableHead>
                <TableHead className="hidden md:table-cell">Branch</TableHead>
                <TableHead className={FROM.lg}>Employee</TableHead>
                <TableHead className={FROM.xl}>Tabs</TableHead>
                <TableHead className="hidden sm:table-cell">Status</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logins.isLoading ? (
                Array.from({ length: 3 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={columns} className="px-4">
                      <Skeleton className="h-9 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : logins.isError ? (
                <TableRow>
                  <TableCell colSpan={columns} className="px-4 py-8">
                    <p role="alert" className="text-center text-sm text-red-700" data-testid="vp-error">
                      {errorText(logins.error, "The vehicle logins could not be loaded.")}
                    </p>
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={columns} className="p-4">
                    <EmptyNote
                      icon={CarFront}
                      title={logins.data?.length ? "No login matches" : "No vehicle portal logins yet"}
                      hint={
                        logins.data?.length ? undefined : "Create one for the person who manages the company vehicles."
                      }
                      action={
                        logins.data?.length ? undefined : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1.5"
                            onClick={() => onCreatingChange(true)}
                          >
                            <UserPlus size={14} /> Create vehicle login
                          </Button>
                        )
                      }
                      testId="vp-empty"
                    />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((l) => (
                  <TableRow key={l.id} data-testid={`vp-row-${l.id}`} className={l.isActive ? undefined : "opacity-70"}>
                    <TableCell className={`${FIRST} max-w-[16rem]`}>
                      <PersonCell name={l.name} code={l.username} department={l.phone || l.email || null} />
                    </TableCell>
                    <TableCell className="hidden text-sm text-slate-700 md:table-cell">
                      {l.branch?.name ?? <span className="text-muted-foreground">Every branch</span>}
                    </TableCell>
                    <TableCell className={`${FROM.lg} max-w-[12rem]`}>
                      {l.employee ? (
                        <p className="truncate text-sm text-slate-700">
                          {l.employee.name}
                          {l.employee.employeeCode && (
                            <span className="ml-1 font-mono text-xs text-muted-foreground">
                              {l.employee.employeeCode}
                            </span>
                          )}
                        </p>
                      ) : (
                        muted
                      )}
                    </TableCell>
                    <TableCell className={FROM.xl}>
                      <span
                        title={permissionDetail(l)}
                        className="text-sm text-slate-700"
                        data-testid={`vp-tabs-${l.id}`}
                      >
                        {l.permissionsSummary || permissionSummary(l.permissions)}
                      </span>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <div className="flex flex-col items-start gap-0.5">
                        <Pill tone={l.isActive ? "success" : "neutral"} testId={`vp-status-${l.id}`}>
                          {l.isActive ? "Switched on" : "Switched off"}
                        </Pill>
                        <span className="text-[11px] text-muted-foreground">
                          {l.openSessions > 0
                            ? `Signed in on ${l.openSessions} browser${l.openSessions === 1 ? "" : "s"}`
                            : l.lastLoginAt
                              ? `Last sign-in ${formatWhen(l.lastLoginAt)}`
                              : "Never signed in"}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className={`${LAST} text-right`}>
                      <RowActions>
                        <RowAction
                          label="Edit login"
                          icon={<Pencil size={15} />}
                          color="blue"
                          onClick={() => setEditing(l)}
                          testId={`vp-edit-${l.id}`}
                          aria={`Edit ${l.username}`}
                        />
                        <RowAction
                          label="Reset password"
                          icon={<KeyRound size={15} />}
                          color="amber"
                          onClick={() => setResetting(l)}
                          testId={`vp-reset-${l.id}`}
                          aria={`Reset the password of ${l.username}`}
                        />
                        {l.passwordViewable !== false && (
                          <RowAction
                            label="View password"
                            icon={<Eye size={15} />}
                            color="violet"
                            onClick={() => setRevealing(l)}
                            testId={`vp-reveal-${l.id}`}
                            aria={`View the password of ${l.username}`}
                          />
                        )}
                        {l.openSessions > 0 && (
                          <RowAction
                            label="Sign out everywhere"
                            icon={<LogOut size={15} />}
                            color="amber"
                            onClick={() => setConfirm({ kind: "signout", login: l })}
                            testId={`vp-signout-${l.id}`}
                            aria={`Sign ${l.username} out everywhere`}
                          />
                        )}
                        <RowAction
                          label={l.isActive ? "Switch off" : "Switch on"}
                          icon={<Power size={15} />}
                          color={l.isActive ? "red" : "emerald"}
                          onClick={() => toggle(l)}
                          busy={busy === l.id}
                          testId={`vp-toggle-${l.id}`}
                          aria={l.isActive ? `Switch off ${l.username}` : `Switch on ${l.username}`}
                        />
                        <RowAction
                          label="Sign-in history"
                          icon={<History size={15} />}
                          color="blue"
                          onClick={() => setHistoryOf(l)}
                          testId={`vp-history-${l.id}`}
                          aria={`Sign-in history of ${l.username}`}
                        />
                        {(l.canDelete ?? (!l.lastLoginAt && l.openSessions === 0)) && (
                          <RowAction
                            label="Delete (never signed in)"
                            icon={<Trash2 size={15} />}
                            color="red"
                            onClick={() => setConfirm({ kind: "delete", login: l })}
                            testId={`vp-delete-${l.id}`}
                            aria={`Delete ${l.username}`}
                          />
                        )}
                      </RowActions>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <VehiclePortalLoginDialog
        open={creating || !!editing}
        onClose={() => {
          onCreatingChange(false);
          setEditing(null);
        }}
        login={editing}
      />
      <ResetVehiclePasswordDialog login={resetting} onClose={() => setResetting(null)} />
      <RevealVehiclePasswordDialog login={revealing} onClose={() => setRevealing(null)} />
      <VehicleLoginHistoryDialog login={historyOf} onClose={() => setHistoryOf(null)} />

      <Dialog open={!!confirm} onOpenChange={(o) => !o && !confirmBusy && setConfirm(null)}>
        <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="vp-confirm">
          <DialogHeader>
            <DialogTitle>
              {confirm?.kind === "delete"
                ? `Delete the login "${confirm.login.username}"?`
                : `Sign "${confirm?.login.username}" out everywhere?`}
            </DialogTitle>
            <DialogDescription>
              {confirm?.kind === "delete"
                ? "It never signed in. It is removed for good; this cannot be undone."
                : "Every browser it is signed in on has to sign in again. The login and its password stay."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirm(null)} disabled={confirmBusy}>
              Cancel
            </Button>
            <Button
              variant={confirm?.kind === "delete" ? "destructive" : "default"}
              onClick={runConfirm}
              disabled={confirmBusy}
              data-testid="vp-confirm-yes"
            >
              {confirmBusy && <Loader2 size={14} className="mr-1.5 animate-spin" />}
              {confirm?.kind === "delete" ? "Delete login" : "Sign out everywhere"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
