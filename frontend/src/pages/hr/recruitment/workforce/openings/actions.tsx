import { useState } from "react";
import { useLocation } from "wouter";
import { Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { moduleForPath } from "@/lib/permission-modules";
import { useLevel } from "@/lib/tab-access";
import {
  careersOpeningUrl,
  useOpeningAction,
  workforceErrorText,
  type OpeningRow,
  type OpeningStatusAction,
} from "@/lib/api-client/custom-hooks";
import { openingEditPath } from "../routes";

/** May the login change openings (the tree's `recruitment.openings` once it has one, `recruitment` until then). */
export function useOpeningRights() {
  const { user } = useAuth();
  const [location] = useLocation();
  const level = useLevel();
  const key = moduleForPath(location) ?? "recruitment.openings";
  const viewOnly = isRouteViewOnly(user, location, key);
  return { canEdit: !viewOnly && level(key) === "edit" };
}

/** The public address of a published opening: the server's, else built from its slug. */
export const careersLinkOf = (row: Pick<OpeningRow, "careersUrl" | "slug">): string | null =>
  row.careersUrl || (row.slug ? careersOpeningUrl(row.slug) : null);

const DONE: Record<OpeningStatusAction, string> = {
  publish: "Opening published",
  pause: "Opening paused",
  close: "Opening closed",
  duplicate: "A draft copy was made",
};

/** Publish / pause / close / duplicate with their toasts, and "Copy careers link". */
export function useOpeningActions() {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const action = useOpeningAction();
  const run = (row: Pick<OpeningRow, "id">, what: OpeningStatusAction) =>
    action.mutate(
      { id: row.id, action: what },
      {
        onSuccess: (result) => {
          toast({ title: DONE[what] });
          if (what === "duplicate" && result?.id) navigate(openingEditPath(result.id));
        },
        onError: (err) =>
          toast({
            title: "Couldn't change the opening",
            description: workforceErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );
  const copyLink = async (row: Pick<OpeningRow, "careersUrl" | "slug">) => {
    const url = careersLinkOf(row);
    if (!url) {
      toast({ title: "No careers link yet", description: "Publish the opening first." });
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      toast({ title: "Careers link copied", description: url });
    } catch {
      toast({ title: "Careers link", description: url });
    }
  };
  return { run, copyLink, pending: action.isPending, busyId: action.isPending ? action.variables?.id : null };
}

/** "Close the opening?": it leaves the careers page; its applicants stay. */
export function CloseOpeningDialog({
  row,
  onClose,
  onConfirm,
  busy,
}: {
  row: Pick<OpeningRow, "title" | "ref">;
  onClose: () => void;
  onConfirm: () => void;
  busy: boolean;
}) {
  const [asked, setAsked] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="close-opening-dialog">
        <DialogHeader>
          <DialogTitle>Close {row.title}?</DialogTitle>
          <DialogDescription>
            {row.ref} leaves the careers page and takes no more applications. Its applicants stay where they are.
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Keep it open
          </Button>
          <Button
            variant="destructive"
            className="gap-1.5"
            disabled={busy || asked}
            onClick={() => {
              setAsked(true);
              onConfirm();
            }}
            data-testid="close-opening-confirm"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <XCircle size={14} />} Close opening
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
