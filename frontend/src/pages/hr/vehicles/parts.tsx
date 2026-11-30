import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Bike, Bus, CarFront, CarTaxiFront, Caravan, Tractor, Truck } from "lucide-react";
import { Pill } from "@/pages/hr/settlement/table-kit";
import { getApiOrigin } from "@/lib/api-client/custom-fetch";
import { fetchVehicleFile, useVehicleFetch } from "@/lib/api-client/custom-hooks";
import type {
  ServiceStatus,
  TripStatus,
  VehicleAlert,
  VehicleCardStatus,
  VehicleGroup,
  VehicleOpStatus,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import {
  CARD_STATUS_META,
  OP_STATUS_LABEL,
  OP_STATUS_TONE,
  SERVICE_STATUS_LABEL,
  SERVICE_STATUS_TONE,
  TRIP_STATUS_LABEL,
  TRIP_STATUS_TONE,
  alertGroupLabel,
  alertTone,
  cardStatusLabel,
  lateText,
  plateText,
} from "./logic";

// The small parts the Company Vehicle pages share, in the HRMS house style (the Loan & Advance table kit, the Staff
// Onboarding parts): status pills from lib/statusTones (always a label next to the colour), the number plate, the
// category's icon, the vehicle photo behind the HR login, and the quiet form parts.

type IconType = ComponentType<{ size?: number; className?: string; strokeWidth?: number }>;

/** A vehicle's dashboard status, in the owner's colours, with its words. */
export function VehicleStatusPill({
  status,
  label,
  testId,
  className,
}: {
  status: VehicleCardStatus;
  label?: string | null;
  testId?: string;
  className?: string;
}) {
  const meta = CARD_STATUS_META[status] ?? CARD_STATUS_META.inactive;
  return (
    <span data-status={status} className="inline-flex">
      <Pill tone={meta.tone} testId={testId} className={className}>
        {cardStatusLabel(status, label)}
      </Pill>
    </span>
  );
}

export function OpStatusPill({ status, testId }: { status: VehicleOpStatus; testId?: string }) {
  return (
    <Pill tone={OP_STATUS_TONE[status] ?? "neutral"} testId={testId}>
      {OP_STATUS_LABEL[status] ?? status}
    </Pill>
  );
}

export function TripStatusPill({ status, testId }: { status: TripStatus; testId?: string }) {
  return (
    <Pill tone={TRIP_STATUS_TONE[status] ?? "neutral"} testId={testId}>
      {TRIP_STATUS_LABEL[status] ?? status}
    </Pill>
  );
}

export function ServiceStatusPill({ status, testId }: { status: ServiceStatus; testId?: string }) {
  return (
    <Pill tone={SERVICE_STATUS_TONE[status] ?? "neutral"} testId={testId}>
      {SERVICE_STATUS_LABEL[status] ?? status}
    </Pill>
  );
}

/** The red "1 h 20 min late" badge of an overdue return. */
export function OverdueBadge({ minutes, testId }: { minutes: number; testId?: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white shadow-sm"
      data-testid={testId}
    >
      <AlertTriangle size={11} aria-hidden />
      Overdue · {lateText(minutes)}
    </span>
  );
}

/** The registration number as a number plate: white plate, black letters, the blue IND strip. */
export function PlateChip({
  regNo,
  size = "md",
  testId,
}: {
  regNo: string | null | undefined;
  size?: "sm" | "md";
  testId?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-stretch overflow-hidden rounded-md border-2 border-slate-800 bg-white font-mono font-black uppercase tracking-wider text-slate-900 shadow-sm",
        size === "sm" ? "text-[11px]" : "text-[13px]",
      )}
      data-testid={testId}
      title={regNo ?? undefined}
    >
      <span
        className={cn(
          "flex shrink-0 items-center bg-blue-700 font-sans font-bold tracking-normal text-white",
          size === "sm" ? "px-0.5 text-[7px]" : "px-1 text-[8px]",
        )}
        aria-hidden
      >
        IND
      </span>
      <span className={cn("truncate", size === "sm" ? "px-1.5 py-px" : "px-2 py-0.5")}>{plateText(regNo)}</span>
    </span>
  );
}

/** Category icons by their lucide name (what the server seeds: Bike, CarTaxiFront, Car, Truck, Bus) and a few plain
 *  words, compared without case. */
const ICONS: Record<string, IconType> = {
  bike: Bike,
  "two-wheeler": Bike,
  two_wheeler: Bike,
  scooter: Bike,
  car: CarFront,
  carfront: CarFront,
  auto: CarTaxiFront,
  cartaxifront: CarTaxiFront,
  taxi: CarTaxiFront,
  truck: Truck,
  lorry: Truck,
  bus: Bus,
  van: Caravan,
  caravan: Caravan,
  tractor: Tractor,
};

export const CATEGORY_ICON_CHOICES = [
  { value: "Bike", label: "Two-wheeler" },
  { value: "Car", label: "Car" },
  { value: "CarTaxiFront", label: "Auto" },
  { value: "Truck", label: "Lorry / truck" },
  { value: "Bus", label: "Bus" },
  { value: "Caravan", label: "Van" },
  { value: "Tractor", label: "Tractor" },
] as const;

/** The icon of a category: its own when set, else by its group (a bike for two-wheelers, a car for the rest). */
export function categoryIcon(icon?: string | null, group?: VehicleGroup | null, name?: string | null): IconType {
  const own = icon ? ICONS[icon.toLowerCase()] : undefined;
  if (own) return own;
  const byName = name ? ICONS[name.toLowerCase()] : undefined;
  if (byName) return byName;
  return group === "two_wheeler" ? Bike : CarFront;
}

export function CategoryIcon({
  icon,
  group,
  name,
  size = 14,
  className,
}: {
  icon?: string | null;
  group?: VehicleGroup | null;
  name?: string | null;
  size?: number;
  className?: string;
}) {
  const Icon = categoryIcon(icon, group, name);
  return <Icon size={size} className={className} aria-hidden />;
}

/** A photo URL the browser may open as it is: a data: / blob: URL, a full address, or the module's signed link
 *  (`?v=…&s=…`, what the server sends); any other path of ours is fetched with the HR login. */
const direct = (url: string) => /^(data:|blob:|https?:\/\/)/i.test(url) || /[?&]s=/.test(url);
const absolute = (url: string) => (url.startsWith("/") ? `${getApiOrigin()}${url}` : url);

/**
 * A vehicle's (or driver's) photo. The module serves photos behind the HR login, so a path of ours is fetched with the
 * login and shown from memory; without a photo (or when it cannot be read) the category's icon stands in.
 */
export function VehiclePhoto({
  url,
  alt,
  icon,
  group,
  categoryName,
  className,
  iconSize = 34,
  testId,
}: {
  url: string | null | undefined;
  alt: string;
  icon?: string | null;
  group?: VehicleGroup | null;
  categoryName?: string | null;
  className?: string;
  iconSize?: number;
  testId?: string;
}) {
  const needsLogin = !!url && !direct(url);
  const api = useVehicleFetch();
  const file = useQuery({
    queryKey: ["vehicle-photo", url],
    queryFn: () => fetchVehicleFile(url!, api),
    enabled: needsLogin,
    staleTime: Infinity,
    retry: false,
  });
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file.data || !(file.data instanceof Blob) || typeof URL.createObjectURL !== "function") return;
    const made = URL.createObjectURL(file.data);
    setObjectUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file.data]);
  const [broken, setBroken] = useState(false);
  const src = url && !broken ? (needsLogin ? objectUrl : absolute(url)) : null;

  return (
    <div
      className={cn(
        "relative flex items-center justify-center overflow-hidden bg-gradient-to-br from-slate-100 to-slate-200 text-slate-400",
        className,
      )}
      data-testid={testId}
    >
      {src ? (
        <img src={src} alt={alt} className="h-full w-full object-cover" onError={() => setBroken(true)} />
      ) : (
        <CategoryIcon icon={icon} group={group} name={categoryName} size={iconSize} className="opacity-70" />
      )}
    </div>
  );
}

/** A document / licence / service alert as a small chip with the server's own words ("Insurance expires in 12 days"). */
export function AlertChip({ alert, showGroup, testId }: { alert: VehicleAlert; showGroup?: boolean; testId?: string }) {
  return (
    <Pill tone={alertTone(alert.daysLeft, alert.severity)} testId={testId} className="max-w-full">
      <span className="truncate" title={alert.label}>
        {showGroup ? `${alertGroupLabel(alert)}: ` : ""}
        {alert.label}
      </span>
    </Pill>
  );
}

/** A native select dressed like the HRMS filters (h-9, rounded-xl). */
export function NativeSelect({
  value,
  onChange,
  label,
  children,
  testId,
  className,
  disabled,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  children: ReactNode;
  testId?: string;
  className?: string;
  disabled?: boolean;
  id?: string;
}) {
  return (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
      disabled={disabled}
      className={cn(
        "h-9 min-w-0 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 outline-none focus:border-[#006496] focus:ring-2 focus:ring-[#006496]/15 disabled:opacity-60",
        className,
      )}
      data-testid={testId}
    >
      {children}
    </select>
  );
}

/** A label over its control, with the problem (or a hint) under it. */
export function FormRow({
  label,
  htmlFor,
  required,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  required?: boolean;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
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

/** The red box with the server's own sentence. */
export function ServerProblem({
  text,
  children,
  testId,
}: {
  text: string | null;
  children?: ReactNode;
  testId?: string;
}) {
  if (!text) return null;
  return (
    <div role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700" data-testid={testId}>
      <p>{text}</p>
      {children}
    </div>
  );
}

/** A label / value pair of a details card. */
export function Detail({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-800 [overflow-wrap:anywhere]">{children || "—"}</dd>
    </div>
  );
}

/** The quiet error line of a list that could not be loaded. */
export function LoadProblem({ text, testId }: { text: string; testId?: string }) {
  return (
    <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700" data-testid={testId}>
      {text}
    </p>
  );
}

/** A file chooser that looks like the HRMS buttons (the input stays for screen readers and the tests). */
export function FilePick({
  id,
  accept,
  onPick,
  label,
  testId,
  disabled,
}: {
  id: string;
  accept: string;
  onPick: (file: File | null) => void;
  label: string;
  testId?: string;
  disabled?: boolean;
}) {
  return (
    <label
      htmlFor={id}
      className={cn(
        "inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 shadow-sm transition-colors hover:bg-slate-50",
        disabled && "pointer-events-none opacity-60",
      )}
    >
      {label}
      <input
        id={id}
        type="file"
        accept={accept}
        className="sr-only"
        disabled={disabled}
        onChange={(e) => onPick(e.target.files?.[0] ?? null)}
        data-testid={testId}
      />
    </label>
  );
}

export const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";
