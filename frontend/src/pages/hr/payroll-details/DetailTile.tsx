import type { ComponentType, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The staff dashboard tiles of the payroll details page (owner 2026-12-02, from the owner's own mock-up): a white card with
 * a soft wash of its colour, a wave in the top-right corner and a thick bottom edge in that colour; the icon in a tinted
 * square, the name, the figure big in the colour, a thin line, then label / value lines.
 */
export const TILE_THEMES = {
  violet: {
    card: "border-violet-100 border-b-violet-400 to-violet-50/80",
    icon: "bg-violet-100 text-violet-700",
    value: "text-indigo-900",
    wave: "text-violet-200/60",
    accent: "text-violet-800",
  },
  blue: {
    card: "border-blue-100 border-b-blue-400 to-blue-50/80",
    icon: "bg-blue-100 text-blue-700",
    value: "text-blue-900",
    wave: "text-blue-200/60",
    accent: "text-blue-800",
  },
  fuchsia: {
    card: "border-fuchsia-100 border-b-fuchsia-400 to-fuchsia-50/80",
    icon: "bg-fuchsia-100 text-purple-700",
    value: "text-purple-900",
    wave: "text-fuchsia-200/60",
    accent: "text-purple-800",
  },
  red: {
    card: "border-red-100 border-b-red-400 to-red-50/80",
    icon: "bg-red-100 text-red-700",
    value: "text-red-800",
    wave: "text-red-200/60",
    accent: "text-red-800",
  },
  teal: {
    card: "border-cyan-100 border-b-teal-400 to-cyan-50/80",
    icon: "bg-cyan-100 text-cyan-800",
    value: "text-cyan-900",
    wave: "text-cyan-200/60",
    accent: "text-teal-700",
  },
  amber: {
    card: "border-amber-100 border-b-amber-400 to-amber-50/80",
    icon: "bg-amber-100 text-amber-800",
    value: "text-amber-900",
    wave: "text-amber-200/60",
    accent: "text-amber-900",
  },
  indigo: {
    card: "border-indigo-100 border-b-indigo-400 to-indigo-50/80",
    icon: "bg-indigo-100 text-indigo-700",
    value: "text-indigo-900",
    wave: "text-indigo-200/60",
    accent: "text-indigo-800",
  },
} as const;

export type TileTheme = keyof typeof TILE_THEMES;

export function DetailTile({
  label,
  value,
  rows,
  icon: Icon,
  theme,
  testId,
  className,
}: {
  label: string;
  value: ReactNode;
  /** The label / value lines under the figure (DetailRow), below a thin line. */
  rows?: ReactNode;
  icon: ComponentType<{ size?: number; className?: string }>;
  theme: TileTheme;
  testId: string;
  className?: string;
}) {
  const t = TILE_THEMES[theme];
  return (
    <section
      className={cn(
        "relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-b-4 bg-gradient-to-b from-white p-4",
        "shadow-[0_12px_28px_-20px_rgba(15,23,42,0.45)] 2xl:p-5",
        t.card,
        className,
      )}
      aria-label={label}
      data-testid={testId}
    >
      {/* the soft wave in the top-right corner: decoration only */}
      <svg
        aria-hidden="true"
        viewBox="0 0 160 80"
        preserveAspectRatio="none"
        className={cn("pointer-events-none absolute -right-1 -top-1 h-16 w-36", t.wave)}
      >
        <path fill="currentColor" d="M20 0H160V70C140 76 122 56 100 50C78 44 66 30 54 18C44 8 32 3 20 0Z" />
      </svg>
      <div className="relative flex min-w-0 flex-1 flex-col">
        <span className={cn("inline-flex h-10 w-10 items-center justify-center rounded-xl", t.icon)}>
          <Icon size={20} />
        </span>
        <p className="mt-3 text-sm font-bold text-slate-800">{label}</p>
        <p
          className={cn("mt-0.5 text-2xl font-black leading-tight tabular-nums 2xl:text-[1.7rem]", t.value)}
          data-testid={`${testId}-value`}
        >
          {value}
        </p>
        {rows && (
          <div className="mt-3 space-y-1.5 border-t border-slate-200/80 pt-3 text-xs sm:text-[13px]">{rows}</div>
        )}
      </div>
    </section>
  );
}

/** One "label ..... value" line of a tile: the label in plain slate, the value bold (or in the tile's colour). */
export function DetailRow({
  label,
  value,
  testId,
  valueClassName,
}: {
  label: string;
  value: ReactNode;
  testId?: string;
  valueClassName?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3" data-testid={testId}>
      <span className="min-w-0 text-slate-600">{label}</span>
      <span className={cn("shrink-0 font-bold tabular-nums text-slate-900", valueClassName)}>{value}</span>
    </div>
  );
}
