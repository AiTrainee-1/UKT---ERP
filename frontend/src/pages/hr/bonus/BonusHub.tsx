import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowRight, Calendar, ChevronDown, Factory, IndianRupee, Percent, Scale, Users } from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FIRST, HEAD, LAST, Pill } from "../settlement/table-kit";
import { useBonusSummary, type BonusCategoryCard } from "./api";
import { money, STATUS_LABEL, STATUS_TONE } from "./logic";
import { BonusHeading, RulesStrip, SettingsLink } from "./parts";
import { bonusPath, legacyBonusTarget, PAGE_TITLE } from "./routes";

/**
 * /hr/bonus - Bonus management (owner 2026-12-04): one card per category the login may open, with the current and the two
 * previous financial years (generated or not, how far approved and paid, the total), the current year's live preview while
 * it has no register yet, the rules the category follows, and the way to its page and its settings. Staff and production
 * are worked out, approved and paid on their own pages (/hr/bonus/staff, /hr/bonus/production).
 */
export default function BonusHub() {
  const search = useSearch();
  const [, navigate] = useLocation();
  // the single Bonus page's links that named a category (?category=staff) open that category's page
  const target = legacyBonusTarget(search);
  useEffect(() => {
    if (target) navigate(target, { replace: true });
  }, [target, navigate]);

  const { data, isLoading, isError, refetch } = useBonusSummary();
  const cards = data?.categories ?? [];

  return (
    <HrLayout>
      <div className="space-y-5" data-ui-area="payroll" data-testid="bonus-hub">
        <BonusHeading page="overview">
          Statutory bonus under the Payment of Bonus Act, 1965. Staff and production are worked out, approved and paid
          on pages of their own, each following its own settings.
        </BonusHeading>

        {isLoading ? (
          <div className="grid gap-4 lg:grid-cols-2" data-testid="bonus-hub-loading">
            <Skeleton className="h-72 rounded-2xl" />
            <Skeleton className="h-72 rounded-2xl" />
          </div>
        ) : isError ? (
          <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 p-4 text-sm text-red-800">
            The bonus figures could not be loaded.
            <Button size="sm" variant="outline" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : cards.length === 0 ? (
          <p className="rounded-2xl bg-white p-6 text-center text-sm text-muted-foreground shadow-sm">
            Neither bonus page is open to your role.
          </p>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {cards.map((card) => (
              <CategoryCard key={card.category} card={card} />
            ))}
          </div>
        )}

        <AboutTheAct />
      </div>
    </HrLayout>
  );
}

function CategoryCard({ card }: { card: BonusCategoryCard }) {
  const Icon = card.category === "staff" ? Users : Factory;
  const current = card.years.find((y) => y.financialYear === card.currentYear);
  return (
    <section
      className="flex min-w-0 flex-col gap-4 rounded-2xl border bg-card p-4 shadow-sm sm:p-5"
      data-testid={`bonus-card-${card.category}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="rounded-xl bg-slate-100 p-2.5 text-slate-600">
            <Icon size={18} aria-hidden />
          </span>
          <div className="min-w-0">
            <h3 className="text-lg font-bold leading-tight text-slate-900">{PAGE_TITLE[card.category]}</h3>
            <p className="text-xs text-muted-foreground">
              Current financial year {card.currentYear}
              {current ? ` (${current.fyMonths})` : ""}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {card.canOpenSettings && <SettingsLink category={card.category} />}
          <Button asChild size="sm" className="h-9" data-view-safe>
            <Link href={bonusPath(card.category)} data-testid={`bonus-open-${card.category}`}>
              Open {PAGE_TITLE[card.category].toLowerCase()} <ArrowRight size={14} className="ml-1" aria-hidden />
            </Link>
          </Button>
        </div>
      </header>

      {card.preview && (
        <div
          className="rounded-xl bg-amber-50 px-3.5 py-2.5 text-[13px] leading-snug text-amber-900 ring-1 ring-amber-200"
          data-testid={`bonus-preview-${card.category}`}
        >
          FY {card.preview.financialYear} has no register yet. Live preview:{" "}
          <strong className="tabular-nums">{card.preview.totalEligible}</strong> of{" "}
          <span className="tabular-nums">{card.preview.totalEmployees}</span> eligible,{" "}
          <strong className="tabular-nums">{money(card.preview.totalBonusAmount)}</strong>
          {card.preview.leavers > 0 ? `, ${card.preview.leavers} who left during the year included` : ""}.
        </div>
      )}

      <div className="overflow-hidden rounded-xl border">
        <Table data-testid={`bonus-years-${card.category}`}>
          <TableHeader>
            <TableRow>
              <TableHead className={`${FIRST} ${HEAD}`}>Financial year</TableHead>
              <TableHead className={HEAD}>Status</TableHead>
              <TableHead className={`${HEAD} hidden text-right sm:table-cell`}>Employees</TableHead>
              <TableHead className={`${LAST} ${HEAD} text-right`}>Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {card.years.map((y) => (
              <TableRow key={y.financialYear} data-testid={`bonus-year-${card.category}-${y.financialYear}`}>
                <TableCell className={FIRST}>
                  <p className="text-sm font-semibold text-slate-900">FY {y.financialYear}</p>
                  <p className="text-[11px] text-muted-foreground">{y.fyMonths}</p>
                </TableCell>
                <TableCell>
                  {y.generated && y.status ? (
                    <div className="space-y-1">
                      <Pill tone={STATUS_TONE[y.status]}>
                        {y.status === "calculated" ? "In progress" : `All ${STATUS_LABEL[y.status].toLowerCase()}`}
                      </Pill>
                      {y.byStatus && (
                        <p className="text-[11px] text-muted-foreground">
                          {y.byStatus.paid.count} paid · {y.byStatus.approved.count} approved ·{" "}
                          {y.byStatus.calculated.count} calculated
                        </p>
                      )}
                    </div>
                  ) : (
                    <Pill tone="neutral">Not generated</Pill>
                  )}
                </TableCell>
                <TableCell className="hidden text-right text-sm tabular-nums sm:table-cell">
                  {y.generated ? y.employees : "—"}
                </TableCell>
                <TableCell className={`${LAST} text-right text-sm font-semibold tabular-nums text-slate-900`}>
                  {y.generated ? money(y.total) : "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <RulesStrip category={card.category} rules={card.rules} canOpenSettings={card.canOpenSettings} />
    </section>
  );
}

const ACT_FACTS = [
  {
    icon: Scale,
    color: "text-blue-600 bg-blue-50",
    title: "Eligibility",
    body: "Applies to factories with 20 or more employees. Employees earning up to the eligibility limit (₹21,000 a month by default) who worked at least 30 days in the accounting year are entitled to the statutory bonus. Each category sets its own limit and minimum days.",
  },
  {
    icon: Percent,
    color: "text-green-600 bg-green-50",
    title: "Bonus percentage",
    body: "At least 8.33% of the year's earned wages (Basic + DA), at most 20%. Staff and production each have their own rate in Settings, Bonus.",
  },
  {
    icon: IndianRupee,
    color: "text-purple-600 bg-purple-50",
    title: "Calculation ceiling",
    body: "Above the wage ceiling (₹7,000 by default), the bonus is worked out on the ceiling, not on the full wage. The ceiling applies to each payslip.",
  },
  {
    icon: Calendar,
    color: "text-amber-600 bg-amber-50",
    title: "When it is paid",
    body: "In the garments industry the bonus is customarily paid before Diwali or Pongal. By law it must be paid within 8 months of the close of the accounting year.",
  },
];

/** The Act in four lines, collapsed by default (it was on the single Bonus page). */
function AboutTheAct() {
  const [open, setOpen] = useState(false);
  return (
    <section className="rounded-2xl border bg-card shadow-sm" data-testid="bonus-about-act">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-5 py-3 text-left"
        data-view-safe
      >
        <span className="flex items-center gap-2 text-sm font-bold text-gray-700">
          <Scale size={14} className="text-blue-500" aria-hidden /> About the Payment of Bonus Act, 1965
        </span>
        <ChevronDown
          size={16}
          className={`text-gray-400 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>
      {open && (
        <div className="grid gap-4 px-5 pb-5 sm:grid-cols-2">
          {ACT_FACTS.map(({ icon: Icon, color, title, body }) => (
            <div key={title} className="flex gap-3">
              <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${color}`}>
                <Icon size={17} aria-hidden />
              </div>
              <div>
                <p className="mb-0.5 text-sm font-bold text-gray-900">{title}</p>
                <p className="text-xs leading-relaxed text-gray-500">{body}</p>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
