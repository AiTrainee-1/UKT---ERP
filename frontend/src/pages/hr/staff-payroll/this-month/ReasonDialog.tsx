import { useState, type ComponentType } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { UNLOCK_REASON_MAX, UNLOCK_REASON_MIN } from "@/components/payroll/kit/UnlockPanel";
import { cn } from "@/lib/utils";

const TONE = {
  violet: { icon: "text-violet-600", button: "bg-violet-600 hover:bg-violet-700" },
  slate: { icon: "text-slate-600", button: "bg-slate-800 hover:bg-slate-900" },
} as const;

/**
 * A step back in the month's workflow that needs a reason (Undo confirm, Unlock): what it does, a few words why (the
 * server asks for them too and keeps them in the audit log), Cancel / the action. `onSubmit` resolves true when it
 * worked: the dialog then closes and forgets the reason.
 */
export function ReasonDialog({
  open,
  onClose,
  title,
  icon: Icon,
  consequence,
  question,
  placeholder,
  confirmLabel,
  tone,
  busy,
  onSubmit,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  icon: ComponentType<{ size?: number; className?: string }>;
  /** What happens, in plain words. */
  consequence: string;
  /** The reason box's label: "Why are you unlocking it?". */
  question: string;
  placeholder: string;
  confirmLabel: string;
  tone: keyof typeof TONE;
  busy: boolean;
  onSubmit: (reason: string) => Promise<boolean>;
  testId: string;
}) {
  const [reason, setReason] = useState("");
  const clean = reason.trim();
  const close = () => {
    setReason("");
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-w-lg" data-testid={testId}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Icon size={16} className={TONE[tone].icon} /> {title}
          </DialogTitle>
          <DialogDescription className="text-sm text-gray-700" data-testid={`${testId}-consequence`}>
            {consequence}
          </DialogDescription>
        </DialogHeader>
        <label className="block space-y-1 text-xs">
          <span className="font-semibold text-gray-700">{question}</span>
          <Textarea
            value={reason}
            maxLength={UNLOCK_REASON_MAX}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            placeholder={placeholder}
            className="bg-white text-sm"
            data-testid={`${testId}-reason`}
          />
          <span className="block text-[11px] text-muted-foreground">
            A few words, at least {UNLOCK_REASON_MIN} letters.
          </span>
        </label>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={close} data-testid={`${testId}-cancel`}>
            Cancel
          </Button>
          <Button
            className={cn("gap-1.5 font-bold text-white", TONE[tone].button)}
            disabled={busy || clean.length < UNLOCK_REASON_MIN}
            onClick={async () => {
              if (await onSubmit(clean)) setReason("");
            }}
            data-testid={`${testId}-yes`}
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Icon size={14} />} {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
