import { useEffect, useState, type ComponentType } from "react";
import QRCode from "qrcode";
import { CheckCircle2, ClipboardList, Copy, Download, Hourglass, Inbox, UserX, XCircle, Split } from "lucide-react";
import { KpiTile } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import type {
  ChangeKind,
  FieldDecision,
  FormDefinition,
  FormStats,
  SubmissionStatus,
} from "@/lib/api-client/custom-hooks/forms";
import { copyText } from "@/pages/hr/settings/endpoint-sharing/clipboard";
import { Pill } from "@/pages/hr/settlement/table-kit";
import { CHANGE_META, DECISION_META, STAT_TILES, SUBMISSION_STATUS_META, formStatusMeta } from "./logic";

// The Forms page's small parts, in the HRMS house style: status pills (lib/statusTones through the Loan & Advance
// table kit), the payroll kit's KPI tiles, the shared Select for the form picker, the QR dialog of the Gate pages.

export function FormStatusPill({
  form,
  testId,
}: {
  form: Pick<FormDefinition, "status" | "enabled"> & { isOpenNow?: boolean | null };
  testId?: string;
}) {
  const meta = formStatusMeta(form);
  return (
    <Pill tone={meta.tone} testId={testId}>
      {meta.label}
    </Pill>
  );
}

export function SubmissionStatusPill({ status, testId }: { status: SubmissionStatus; testId?: string }) {
  const meta = SUBMISSION_STATUS_META[status];
  return (
    <Pill tone={meta.tone} testId={testId}>
      {meta.label}
    </Pill>
  );
}

export function ChangePill({ kind, testId }: { kind: ChangeKind; testId?: string }) {
  const meta = CHANGE_META[kind];
  return (
    <Pill tone={meta.tone} testId={testId}>
      {meta.label}
    </Pill>
  );
}

export function DecisionPill({ decision, testId }: { decision: FieldDecision; testId?: string }) {
  const meta = DECISION_META[decision];
  return (
    <Pill tone={meta.tone} testId={testId}>
      {meta.label}
    </Pill>
  );
}

type IconType = ComponentType<{ size?: number; className?: string }>;

const TILE_LOOK: Record<string, { icon: IconType; tone: string }> = {
  submitted: { icon: Inbox, tone: "bg-slate-100 text-slate-800" },
  pending: { icon: Hourglass, tone: "bg-amber-50 text-amber-800" },
  approved: { icon: CheckCircle2, tone: "bg-green-50 text-green-800" },
  rejected: { icon: XCircle, tone: "bg-red-50 text-red-800" },
  partiallyApproved: { icon: Split, tone: "bg-orange-50 text-orange-800" },
  notResponded: { icon: UserX, tone: "bg-blue-50 text-blue-800" },
};

/**
 * The six figures (owner brief): total submissions, pending, approved, rejected, partially approved, not responded. A
 * tile with a list filter behind it opens it (`onPick`); the one in use is ringed.
 */
export function StatTiles({
  stats,
  loading,
  active,
  onPick,
  sub,
}: {
  stats: FormStats | null;
  loading?: boolean;
  /** The list filter in use ("" = every status, "not-responded" = that tab). */
  active?: string | null;
  onPick?: (status: string | null) => void;
  /** A line under the "Total submissions" figure (the audience). */
  sub?: string;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" data-testid="forms-tiles">
      {STAT_TILES.map((t) => {
        const look = TILE_LOOK[t.key];
        const value = stats?.[t.key];
        const filter = t.status === null ? "not-responded" : t.status;
        return (
          <KpiTile
            key={t.key}
            label={t.label}
            value={value === null || value === undefined ? "—" : value}
            sub={t.key === "submitted" ? sub : undefined}
            icon={look.icon}
            tone={look.tone}
            loading={loading}
            onClick={onPick ? () => onPick(t.status) : undefined}
            active={!!onPick && active !== undefined && active !== null && active === filter}
            testId={`tile-${t.key}`}
          />
        );
      })}
    </div>
  );
}

/** The form picker of the Submissions and Not responded tabs (a dropdown, never a second row of tabs). */
export function FormPicker({
  forms,
  value,
  onChange,
  testId = "form-picker",
}: {
  forms: FormDefinition[];
  value: number | null;
  onChange: (id: number) => void;
  testId?: string;
}) {
  return (
    <Select value={value ? String(value) : ""} onValueChange={(v) => onChange(Number(v))}>
      <SelectTrigger className="h-9 w-full rounded-xl sm:w-72" aria-label="Form" data-testid={testId}>
        <span className="flex min-w-0 items-center gap-2">
          <ClipboardList size={14} className="shrink-0 text-muted-foreground" aria-hidden />
          <SelectValue placeholder="Choose a form" />
        </span>
      </SelectTrigger>
      <SelectContent>
        {forms.map((f) => (
          <SelectItem key={f.id} value={String(f.id)}>
            {f.title || `Form #${f.id}`}
            {f.status !== "open" ? ` (${formStatusMeta(f).label.toLowerCase()})` : ""}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Copies the link and says so (or asks for Ctrl+C when the browser refused). */
export function useCopyLink() {
  const { toast } = useToast();
  return async (url: string) => {
    if (!url) {
      toast({ title: "This form has no link yet", description: "Save it first.", variant: "destructive" });
      return;
    }
    const ok = await copyText(url);
    toast(
      ok
        ? { title: "Link copied", description: url }
        : { title: "Copy the link by hand", description: url, variant: "destructive" },
    );
  };
}

/** The link as a QR code (print it on the notice board), with the link itself and a download. */
export function LinkQrDialog({
  open,
  onClose,
  title,
  url,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  url: string;
}) {
  const [image, setImage] = useState<string | null>(null);
  const copy = useCopyLink();
  useEffect(() => {
    if (!open || !url) return;
    let cancelled = false;
    QRCode.toDataURL(url, { width: 240, margin: 1, color: { dark: "#0f172a", light: "#ffffff" } })
      .then((img) => {
        if (!cancelled) setImage(img);
      })
      .catch(() => {
        if (!cancelled) setImage(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, url]);
  const download = () => {
    if (!image) return;
    const a = document.createElement("a");
    a.href = image;
    a.download = `${(title || "form").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-qr.png`;
    a.click();
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-sm" data-testid="form-qr-dialog">
        <DialogHeader>
          <DialogTitle>QR code</DialogTitle>
          <DialogDescription>{title}: employees scan it to open the form on their phone.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col items-center gap-3 py-1">
          {image ? (
            <img src={image} alt={`QR code of ${title}`} className="rounded-lg border" width={240} height={240} />
          ) : (
            <div className="h-[240px] w-[240px] animate-pulse rounded-lg border bg-gray-50" />
          )}
          <p className="max-w-full break-all text-center font-mono text-[11px] text-muted-foreground">{url}</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => copy(url)}>
              <Copy size={14} /> Copy link
            </Button>
            <Button variant="outline" size="sm" className="gap-1.5" disabled={!image} onClick={download}>
              <Download size={14} /> Download QR
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
