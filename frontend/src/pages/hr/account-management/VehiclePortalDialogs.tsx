import { useEffect, useState } from "react";
import { Check, Copy, Eye, EyeOff, KeyRound, Loader2, RefreshCw, Save, ShieldAlert, UserPlus } from "lucide-react";
import EmployeeSearchSelect from "@/components/EmployeeSearchSelect";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/lib/api-client/custom-fetch";
import {
  getListBranchesQueryKey,
  revealVehiclePortalPassword,
  useCreateVehiclePortalLogin,
  useListBranches,
  useListEmployeesLite,
  useResetVehiclePortalPassword,
  useUpdateVehiclePortalLogin,
  useVehiclePortalLoginHistory,
  useVehiclePortalSessions,
  type PermissionLevel,
  type VehiclePortalLogin,
  type VehiclePortalPermissionMap,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { formatWhen } from "@/pages/hr/vehicles/logic";
import {
  DEFAULT_PERMISSIONS,
  PORTAL_TABS,
  PRESETS,
  fullPermissions,
  generatePassword,
  passwordProblem,
  passwordStrength,
  usernameProblem,
} from "./vehicle-portal-logic";

const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";

/** The server's own sentence for a refusal, else `fallback`. */
export function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown; detail?: unknown } | null;
    for (const v of [data?.error, data?.detail]) if (typeof v === "string" && v.trim()) return v.trim();
    if (err.status === 403) return "Only the Super Admin may do this.";
  }
  return fallback;
}
const errorCode = (err: unknown) =>
  err instanceof ApiError && typeof (err.data as { code?: unknown } | null)?.code === "string"
    ? ((err.data as { code: string }).code as string)
    : null;

function Row({
  label,
  htmlFor,
  required,
  error,
  hint,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  required?: boolean;
  error?: string | null;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <label htmlFor={htmlFor} className="block text-xs font-semibold text-slate-600">
        {label}
        {required && <span className="text-red-500"> *</span>}
      </label>
      {children}
      {error ? (
        <p role="alert" className="text-xs font-medium text-red-600">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-slate-500">{hint}</p>
      ) : null}
    </div>
  );
}

const STRENGTH_TONE = ["bg-slate-200", "bg-red-500", "bg-amber-500", "bg-sky-500", "bg-emerald-500"];

/** A password field with Show, Generate and a strength bar. */
function PasswordField({
  id,
  value,
  onChange,
  error,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | null;
}) {
  const [show, setShow] = useState(false);
  const strength = passwordStrength(value);
  return (
    <Row label="Password" htmlFor={id} required error={error} hint="At least 8 characters with letters and digits.">
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Input
            id={id}
            type={show ? "text" : "password"}
            value={value}
            autoComplete="new-password"
            onChange={(e) => onChange(e.target.value)}
            className="h-9 rounded-xl pr-10 font-mono"
            data-testid={`${id}-input`}
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
            aria-label={show ? "Hide password" : "Show password"}
          >
            {show ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9 gap-1.5 text-xs"
          onClick={() => {
            onChange(generatePassword());
            setShow(true);
          }}
          data-testid={`${id}-generate`}
        >
          <RefreshCw size={13} /> Suggest
        </Button>
      </div>
      {value && (
        <div className="flex items-center gap-2" data-testid={`${id}-strength`}>
          <div className="flex flex-1 gap-1" aria-hidden>
            {[1, 2, 3, 4].map((i) => (
              <span
                key={i}
                className={cn(
                  "h-1.5 flex-1 rounded-full",
                  i <= strength.score ? STRENGTH_TONE[strength.score] : "bg-slate-200",
                )}
              />
            ))}
          </div>
          <span className="w-12 text-right text-[11px] font-semibold text-slate-600">{strength.label}</span>
        </div>
      )}
    </Row>
  );
}

const LEVELS: { value: PermissionLevel; label: string }[] = [
  { value: "hidden", label: "Hidden" },
  { value: "view", label: "View" },
  { value: "edit", label: "Edit" },
];

/** One row per tab of the portal, Hidden / View / Edit, with the two presets. */
function PermissionGrid({
  value,
  onChange,
}: {
  value: VehiclePortalPermissionMap;
  onChange: (next: VehiclePortalPermissionMap) => void;
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-slate-50 p-3" aria-labelledby="vp-perm-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id="vp-perm-title" className="text-sm font-bold text-slate-900">
          What this login may use
        </h4>
        <div className="flex gap-1.5">
          {PRESETS.map((p) => (
            <Button
              key={p.key}
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => onChange({ ...p.permissions })}
              data-testid={`vp-preset-${p.key}`}
            >
              {p.label}
            </Button>
          ))}
        </div>
      </div>
      <ul className="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        {PORTAL_TABS.map((t) => (
          <li key={t.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="text-sm font-medium text-slate-800">{t.label}</span>
            <div
              className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold"
              role="radiogroup"
              aria-label={`${t.label}: access`}
            >
              {LEVELS.map((l) => {
                const on = value[t.key] === l.value;
                return (
                  <button
                    key={l.value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => onChange({ ...value, [t.key]: l.value })}
                    className={cn(
                      "rounded-md px-2.5 py-1 transition-colors",
                      on
                        ? l.value === "edit"
                          ? "bg-emerald-600 text-white"
                          : l.value === "view"
                            ? "bg-sky-600 text-white"
                            : "bg-slate-600 text-white"
                        : "text-slate-500 hover:text-slate-800",
                    )}
                    data-testid={`vp-perm-${t.key}-${l.value}`}
                  >
                    {l.label}
                  </button>
                );
              })}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Add a vehicle portal login, or edit one (the password is changed with Reset password, not here). */
export function VehiclePortalLoginDialog({
  open,
  onClose,
  login,
}: {
  open: boolean;
  onClose: () => void;
  login: VehiclePortalLogin | null;
}) {
  const { toast } = useToast();
  const create = useCreateVehiclePortalLogin();
  const update = useUpdateVehiclePortalLogin();
  const employees = useListEmployeesLite({ status: "active" }, { enabled: open });
  const branches = useListBranches({ enabled: open, queryKey: getListBranchesQueryKey() });
  const editing = !!login;
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [permissions, setPermissions] = useState<VehiclePortalPermissionMap>(DEFAULT_PERMISSIONS);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [usernameTaken, setUsernameTaken] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(login?.name ?? "");
    setUsername(login?.username ?? "");
    setPassword("");
    setPhone(login?.phone ?? "");
    setEmail(login?.email ?? "");
    setEmployeeId(login?.employee?.id ? String(login.employee.id) : "");
    setBranchId(login?.branch ? String(login.branch.id) : "");
    setPermissions(login ? fullPermissions(login.permissions) : { ...DEFAULT_PERMISSIONS });
    setShown(false);
    setProblem(null);
    setUsernameTaken(null);
  }, [open, login]);

  const problems = {
    name: !name.trim() ? "Enter the name." : null,
    username: usernameTaken ?? usernameProblem(username),
    password: editing ? null : passwordProblem(password),
    email: email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) ? "Not an email address." : null,
    tabs: Object.values(permissions).every((l) => l === "hidden") ? "Open at least one tab." : null,
  };
  const saving = create.isPending || update.isPending;

  const submit = () => {
    setShown(true);
    setProblem(null);
    if (Object.values(problems).some(Boolean)) return;
    const input = {
      name: name.trim(),
      username: username.trim(),
      phone: phone.trim(),
      email: email.trim(),
      employeeId: employeeId ? Number(employeeId) : null,
      branchId: branchId ? Number(branchId) : null,
      permissions,
    };
    const onError = (e: unknown) => {
      const code = errorCode(e);
      if (code === "username_taken" || code === "username_hr")
        setUsernameTaken(errorText(e, "This username is taken."));
      if (code === "no_access") setShown(true);
      setProblem(errorText(e, "The login could not be saved."));
    };
    if (editing && login)
      update.mutate(
        { id: login.id, input },
        {
          onSuccess: () => {
            toast({ title: "Login saved", description: input.username });
            onClose();
          },
          onError,
        },
      );
    else
      create.mutate(
        { ...input, password },
        {
          onSuccess: () => {
            toast({ title: "Login created", description: `${input.username} can sign in at /vehicle-login.` });
            onClose();
          },
          onError,
        },
      );
  };
  const err = (k: keyof typeof problems) => (shown ? problems[k] : null);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto p-4 sm:p-6"
        data-testid="vp-login-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus size={18} className="text-[#006496]" aria-hidden />
            {editing ? "Edit vehicle portal login" : "New vehicle portal login"}
          </DialogTitle>
          <DialogDescription>
            Signs in at /vehicle-login and sees only Company Vehicle, never another HRMS module.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Row label="Name" htmlFor="vp-name" required error={err("name")}>
            <Input
              id="vp-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Transport in-charge"
              className="h-9 rounded-xl"
              data-testid="vp-name"
            />
          </Row>
          <Row label="Username" htmlFor="vp-username" required error={err("username")}>
            <Input
              id="vp-username"
              value={username}
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => {
                setUsername(e.target.value.toLowerCase());
                setUsernameTaken(null);
              }}
              placeholder="transport.ho"
              className="h-9 rounded-xl font-mono"
              data-testid="vp-username"
            />
          </Row>
          {!editing && (
            <div className="sm:col-span-2">
              <PasswordField id="vp-password" value={password} onChange={setPassword} error={err("password")} />
            </div>
          )}
          <Row label="Phone" htmlFor="vp-phone">
            <Input
              id="vp-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="vp-phone"
            />
          </Row>
          <Row label="Email" htmlFor="vp-email" error={err("email")}>
            <Input
              id="vp-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="vp-email"
            />
          </Row>
          <Row label="Employee who holds it" hint="Optional: the HRMS employee this login belongs to.">
            <EmployeeSearchSelect
              employees={employees.data}
              value={employeeId || "all"}
              onChange={(v) => setEmployeeId(v === "all" ? "" : v)}
              allowAll
              allPlaceholder="No employee"
              dataTestId="vp-employee"
            />
          </Row>
          <Row label="Branch (unit)" htmlFor="vp-branch" hint="One unit: the portal shows only its vehicles.">
            <select
              id="vp-branch"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              className="h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700"
              data-testid="vp-branch"
            >
              <option value="">Every branch</option>
              {(branches.data ?? []).map((b) => (
                <option key={b.id} value={String(b.id)}>
                  {b.name}
                </option>
              ))}
            </select>
          </Row>
        </div>
        <PermissionGrid value={permissions} onChange={setPermissions} />
        {err("tabs") && (
          <p role="alert" className="text-xs font-medium text-red-600">
            {err("tabs")}
          </p>
        )}
        {problem && (
          <p
            role="alert"
            className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
            data-testid="vp-login-error"
          >
            {problem}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={submit} disabled={saving} data-testid="vp-login-save">
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            {editing ? "Save login" : "Create login"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A new password for a login: every browser it is signed in on is signed out. */
export function ResetVehiclePasswordDialog({
  login,
  onClose,
}: {
  login: VehiclePortalLogin | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const reset = useResetVehiclePortalPassword();
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setPassword("");
    setShown(false);
    setProblem(null);
  }, [login?.id]);
  if (!login) return null;
  const bad = passwordProblem(password);
  const submit = () => {
    setShown(true);
    if (bad) return;
    reset.mutate(
      { id: login.id, password },
      {
        onSuccess: () => {
          toast({ title: "Password changed", description: `${login.username} is signed out everywhere.` });
          onClose();
        },
        onError: (e) => setProblem(errorText(e, "The password could not be changed.")),
      },
    );
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !reset.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="vp-reset-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound size={18} className="text-amber-600" aria-hidden /> Reset password
          </DialogTitle>
          <DialogDescription>
            {login.name} ({login.username}). Every browser it is signed in on will have to sign in again.
          </DialogDescription>
        </DialogHeader>
        <PasswordField id="vp-reset" value={password} onChange={setPassword} error={shown ? bad : null} />
        {problem && (
          <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700">
            {problem}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={reset.isPending}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={submit} disabled={reset.isPending} data-testid="vp-reset-save">
            {reset.isPending ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
            Set password
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The stored password, shown on request (the server logs every look; it refuses when no copy is kept). */
export function RevealVehiclePasswordDialog({
  login,
  onClose,
}: {
  login: VehiclePortalLogin | null;
  onClose: () => void;
}) {
  const [state, setState] = useState<{ loading: boolean; password: string | null; error: string | null }>({
    loading: false,
    password: null,
    error: null,
  });
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!login) return;
    let live = true;
    setState({ loading: true, password: null, error: null });
    setCopied(false);
    revealVehiclePortalPassword(login.id)
      .then((r) => live && setState({ loading: false, password: r.password, error: null }))
      .catch(
        (e) =>
          live &&
          setState({
            loading: false,
            password: null,
            // fail-closed: no readable copy is kept (or the server's key changed)
            error:
              errorCode(e) === "not_stored"
                ? "Not stored: reset the password to set a viewable one."
                : errorText(e, "The password cannot be shown. Set a new one with Reset password."),
          }),
      );
    return () => {
      live = false;
    };
  }, [login]);
  if (!login) return null;
  const copy = async () => {
    if (!state.password) return;
    try {
      await navigator.clipboard.writeText(state.password);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="vp-reveal-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldAlert size={18} className="text-amber-600" aria-hidden /> Password of {login.username}
          </DialogTitle>
          <DialogDescription>Looking at a password is recorded in the activity log.</DialogDescription>
        </DialogHeader>
        {state.loading ? (
          <Skeleton className="h-11 w-full rounded-xl" />
        ) : state.error ? (
          <p
            role="alert"
            className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
            data-testid="vp-reveal-error"
          >
            {state.error}
          </p>
        ) : (
          <div className="flex items-center gap-2">
            <code
              className="min-w-0 flex-1 truncate rounded-xl bg-slate-100 px-3 py-2.5 font-mono text-base text-slate-900"
              data-testid="vp-reveal-password"
            >
              {state.password}
            </code>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => void copy()}>
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        )}
        <div className="flex justify-end">
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Where and when a login signed in: its open sessions and the last attempts. */
export function VehicleLoginHistoryDialog({
  login,
  onClose,
}: {
  login: VehiclePortalLogin | null;
  onClose: () => void;
}) {
  const sessions = useVehiclePortalSessions(login?.id ?? null);
  const history = useVehiclePortalLoginHistory(login?.id ?? null);
  if (!login) return null;
  const open = (sessions.data ?? []).filter((s) => s.isOpen ?? !s.revokedAt);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto p-4 sm:p-6"
        data-testid="vp-history-dialog"
      >
        <DialogHeader>
          <DialogTitle>Sign-ins of {login.username}</DialogTitle>
          <DialogDescription>{login.name}</DialogDescription>
        </DialogHeader>
        <section>
          <h4 className="text-sm font-bold text-slate-900">Signed in now ({open.length})</h4>
          {sessions.isLoading ? (
            <Skeleton className="mt-2 h-14 w-full" />
          ) : open.length === 0 ? (
            <p className="mt-1 text-sm text-slate-500">Not signed in anywhere.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">
              {open.map((s) => (
                <li key={s.id} className="px-3 py-2 text-sm" data-testid={`vp-session-${s.id}`}>
                  <p className="truncate text-slate-800">{s.deviceLabel || s.userAgent || "Browser"}</p>
                  <p className="text-xs text-slate-500">
                    Since {formatWhen(s.createdAt)} · last seen {formatWhen(s.lastSeenAt)}
                    {s.ipAddress ? ` · ${s.ipAddress}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <h4 className="text-sm font-bold text-slate-900">Last sign-in attempts</h4>
          {history.isLoading ? (
            <Skeleton className="mt-2 h-20 w-full" />
          ) : (history.data ?? []).length === 0 ? (
            <p className="mt-1 text-sm text-slate-500">No sign-in yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">
              {(history.data ?? []).slice(0, 50).map((a, i) => (
                <li key={a.id ?? i} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="text-slate-700">
                    {formatWhen(a.at)}
                    {a.ipAddress ? <span className="text-xs text-slate-500"> · {a.ipAddress}</span> : null}
                  </span>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                      a.success ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800",
                    )}
                  >
                    {a.success ? "Signed in" : "Wrong password"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <div className="flex justify-end">
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
