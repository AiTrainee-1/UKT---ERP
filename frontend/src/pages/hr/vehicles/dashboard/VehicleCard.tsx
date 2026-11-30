import { memo, type ReactNode } from "react";
import { CalendarPlus, Eye, Undo2, UserRound, Wrench } from "lucide-react";
import { Avatar } from "@/components/payroll/kit/parts";
import { RowAction } from "@/pages/hr/settlement/table-kit";
import type { VehicleCard as Card, VehicleSettings } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import {
  CARD_STATUS_META,
  SERVICE_TYPE_LABEL,
  cardActions,
  formatDate,
  formatWhenNear,
  overdueMinutesOf,
  personName,
} from "../logic";
import { AlertChip, CategoryIcon, OverdueBadge, PlateChip, VehiclePhoto, VehicleStatusPill } from "../parts";

/** One line of the card's "who / when" box. */
function Line({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("truncate text-[11.5px] leading-snug", className)}>{children}</p>;
}

/** Who has the vehicle, since when and until when; or why it is free / out. */
function Situation({ card }: { card: Card }) {
  const meta = CARD_STATUS_META[card.status] ?? CARD_STATUS_META.inactive;
  const trip = card.currentTrip;
  let body: ReactNode;
  if ((card.status === "in_use" || card.status === "overdue") && trip) {
    const late = card.status === "overdue";
    body = (
      <div className="flex min-w-0 items-center gap-2">
        <Avatar name={trip.employee?.name} size={28} />
        <div className="min-w-0">
          <Line className="font-semibold text-slate-900">{personName(trip.employee)}</Line>
          <Line className="text-slate-600">Since {formatWhenNear(trip.startAt)}</Line>
          <Line className={late ? "font-semibold text-red-700" : "text-slate-600"}>
            {late ? "Was due" : "Returns by"} {formatWhenNear(trip.expectedReturnAt)}
          </Line>
        </div>
      </div>
    );
  } else if (card.status === "permanent" && card.permanent) {
    const p = card.permanent;
    body = (
      <div className="flex min-w-0 items-center gap-2">
        <Avatar name={p.employee?.name ?? p.driver?.name} size={28} />
        <div className="min-w-0">
          <Line className="font-semibold text-slate-900">{personName(p.employee ?? p.driver)}</Line>
          <Line className="text-slate-600">Permanently assigned since {formatDate(p.since)}</Line>
        </div>
      </div>
    );
  } else if (card.status === "service") {
    const s = card.openService;
    body = (
      <div className="min-w-0">
        <Line className="font-semibold text-slate-900">
          {s
            ? (s.typeLabel ?? SERVICE_TYPE_LABEL[s.type as keyof typeof SERVICE_TYPE_LABEL] ?? s.type)
            : "In the workshop"}
        </Line>
        <Line className="text-slate-600">
          {s?.expectedCompletion ? `Expected back ${formatDate(s.expectedCompletion)}` : "No date given for its return"}
        </Line>
      </div>
    );
  } else if (card.status === "available") {
    body = (
      <div className="min-w-0">
        <Line className="font-semibold text-slate-900">Free now</Line>
        <Line className="text-slate-600">
          {card.nextTrip
            ? `Next: ${personName(card.nextTrip.employee)}, ${formatWhenNear(card.nextTrip.startAt)}`
            : "No booking ahead"}
        </Line>
      </div>
    );
  } else {
    body = (
      <div className="min-w-0">
        <Line className="font-semibold text-slate-700">
          {card.status === "retired" ? "Out of the fleet" : "Not in use for now"}
        </Line>
        <Line className="text-slate-500">History kept, read-only</Line>
      </div>
    );
  }
  return <div className={cn("rounded-xl px-2.5 py-2", meta.tile)}>{body}</div>;
}

/**
 * A vehicle on the dashboard: its photo, the number plate, the category, its status in the owner's colour (with the
 * words), who has it and until when (an overdue return in red with how late), the driver, its alerts, and the quick
 * actions: book it, mark it returned, send it to service, open its profile.
 */
export const VehicleCard = memo(function VehicleCard({
  card,
  settings,
  canEdit,
  onAssign,
  onReturn,
  onService,
  onOpen,
}: {
  card: Card;
  settings: Pick<VehicleSettings, "allowTempOnPermanent"> | null | undefined;
  canEdit: boolean;
  onAssign: (card: Card) => void;
  onReturn: (card: Card) => void;
  onService: (card: Card) => void;
  onOpen: (card: Card) => void;
}) {
  const meta = CARD_STATUS_META[card.status] ?? CARD_STATUS_META.inactive;
  const actions = cardActions(card, settings);
  const late = card.status === "overdue" ? overdueMinutesOf(card.currentTrip) : 0;
  const driver = card.currentTrip?.driver ?? card.permanent?.driver ?? null;
  const subtitle = [card.make, card.model].filter(Boolean).join(" ");

  return (
    <article
      className={cn(
        "clay-card group flex min-w-0 flex-col overflow-hidden rounded-2xl border border-l-4 border-slate-100 bg-white transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-lg motion-reduce:transform-none",
        meta.edge,
        card.status === "overdue" && "ring-1 ring-red-200",
      )}
      data-testid={`vehicle-card-${card.id}`}
      data-status={card.status}
      aria-label={`${card.registrationNo}, ${meta.label}`}
    >
      <div className="relative">
        <button
          type="button"
          onClick={() => onOpen(card)}
          className="block w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
          aria-label={`Open ${card.registrationNo}`}
        >
          <VehiclePhoto
            url={card.photoUrl}
            alt={card.name}
            icon={card.category?.icon}
            group={card.category?.group}
            categoryName={card.category?.name}
            className="h-28 w-full sm:h-32"
            testId={`card-photo-${card.id}`}
          />
        </button>
        <div className="pointer-events-none absolute left-2 top-2 flex max-w-[calc(100%-1rem)] flex-wrap gap-1">
          <VehicleStatusPill
            status={card.status}
            label={card.statusLabel}
            testId={`card-status-${card.id}`}
            className="shadow-sm"
          />
        </div>
        {card.status === "overdue" && (
          <div className="pointer-events-none absolute bottom-2 left-2">
            <OverdueBadge minutes={late} testId={`card-overdue-${card.id}`} />
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-2.5 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <PlateChip regNo={card.registrationNo} testId={`card-plate-${card.id}`} />
            <p className="mt-1.5 truncate text-sm font-bold text-slate-900" title={card.name}>
              {card.name}
            </p>
            {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
          </div>
          {card.category && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600"
              title={card.category.name}
            >
              <CategoryIcon icon={card.category.icon} group={card.category.group} name={card.category.name} size={12} />
              <span className="max-w-[6.5rem] truncate">{card.category.name}</span>
            </span>
          )}
        </div>

        <Situation card={card} />

        {card.alerts.length > 0 && (
          <div className="flex min-w-0 flex-wrap gap-1" data-testid={`card-alerts-${card.id}`}>
            {card.alerts.slice(0, 2).map((a) => (
              <AlertChip key={`${a.kind}-${a.dueDate}`} alert={a} />
            ))}
            {card.alerts.length > 2 && (
              <span className="text-[11px] font-semibold text-slate-500">+{card.alerts.length - 2} more</span>
            )}
          </div>
        )}

        <div className="mt-auto flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
          <p
            className="flex min-w-0 items-center gap-1 text-[11.5px] text-slate-500"
            data-testid={`card-driver-${card.id}`}
          >
            <UserRound size={12} className="shrink-0" aria-hidden />
            <span className="truncate">
              {driver ? `Driver: ${driver.name}${driver.phone ? ` · ${driver.phone}` : ""}` : "No driver"}
            </span>
          </p>
          <div className="flex shrink-0 items-center">
            {canEdit && (
              <>
                <RowAction
                  label={actions.assignWhy ?? "Book this vehicle"}
                  icon={<CalendarPlus size={15} />}
                  color="blue"
                  onClick={() => onAssign(card)}
                  testId={`card-assign-${card.id}`}
                  aria={`Book ${card.registrationNo}`}
                  disabled={!actions.canAssign}
                />
                {actions.canReturn && (
                  <RowAction
                    label="Mark returned"
                    icon={<Undo2 size={15} />}
                    color="emerald"
                    onClick={() => onReturn(card)}
                    testId={`card-return-${card.id}`}
                    aria={`Mark ${card.registrationNo} returned`}
                  />
                )}
                <RowAction
                  label={actions.canService ? "Send to service" : "Already under service or out of use"}
                  icon={<Wrench size={15} />}
                  color="amber"
                  onClick={() => onService(card)}
                  testId={`card-service-${card.id}`}
                  aria={`Send ${card.registrationNo} to service`}
                  disabled={!actions.canService}
                />
              </>
            )}
            <RowAction
              label="View profile"
              icon={<Eye size={15} />}
              color="blue"
              onClick={() => onOpen(card)}
              testId={`card-open-${card.id}`}
              aria={`View ${card.registrationNo}`}
            />
          </div>
        </div>
      </div>
    </article>
  );
});
