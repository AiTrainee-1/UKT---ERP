import type { ReactNode } from "react";
import { Link } from "wouter";
import { ArrowUpRight } from "lucide-react";
import { ACCENT_UI } from "@/components/payroll/kit/accent-ui";
import type { PolicyItem } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { ruleLink, type RuleBlock } from "./logic";

const ui = ACCENT_UI.indigo;

/**
 * One rule: what it is and what it means on the left, its current value and where it is changed on the right ("Change
 * in Settings" opens the exact Settings block; a rule that is not a setting links the page that manages it, if any).
 */
export function RuleLine({ item }: { item: PolicyItem }) {
  const link = ruleLink(item);
  return (
    <li
      className="grid gap-x-6 gap-y-1 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)]"
      data-testid={`rule-${item.key}`}
    >
      <div className="min-w-0">
        <p className="text-sm font-semibold text-slate-900">{item.label}</p>
        {item.detail && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{item.detail}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-1 sm:items-end sm:text-right">
        <p className="break-words text-sm font-semibold tabular-nums text-slate-800" data-testid="rule-value">
          {item.value}
        </p>
        {link && (
          <Link
            href={link.href}
            className={cn("inline-flex items-center gap-0.5 text-xs font-semibold hover:underline", ui.link)}
            data-testid="rule-link"
          >
            {link.label} <ArrowUpRight size={12} aria-hidden />
          </Link>
        )}
      </div>
    </li>
  );
}

/** A heading and its rules, one per row. */
export function RuleBlockView({ block, testId }: { block: RuleBlock; testId?: string }) {
  return (
    <section className="min-w-0" data-testid={testId ?? `rules-block-${block.key}`}>
      <h4 className="text-[13px] font-semibold text-slate-700">{block.title}</h4>
      <ul className="mt-1 divide-y divide-slate-100 border-t border-slate-100">
        {block.items.map((item, i) => (
          <RuleLine key={`${item.key}-${i}`} item={item} />
        ))}
      </ul>
    </section>
  );
}

/** The card a section is drawn on: its title and purpose, then its body. */
export function SectionShell({
  title,
  purpose,
  actions,
  children,
  testId,
}: {
  title: string;
  purpose: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  testId: string;
}) {
  return (
    <section className="clay-card min-w-0 rounded-2xl border border-slate-100 bg-white" data-testid={testId}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-5">
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="text-base font-bold text-slate-900">{title}</h3>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{purpose}</p>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="space-y-6 px-4 py-4 sm:px-5">{children}</div>
    </section>
  );
}
