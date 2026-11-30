import { MailPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { HrAutomationModuleFilter } from "@/lib/api-client/custom-hooks";
import { EmailLogPanel } from "./EmailLogPanel";

/**
 * The emails of one record in a dialog, for a page whose rows have no details panel of their own (New Joinees, Resume
 * Screening candidates): the record's EmailLogPanel, with "Write an email" when the page offers it.
 */
export function EmailHistoryDialog({
  module,
  refType,
  refId,
  name,
  onClose,
  onCompose,
}: {
  module: HrAutomationModuleFilter;
  refType: string;
  refId: number;
  /** Whose emails these are ("Meena Iyer"). */
  name: string;
  onClose: () => void;
  /** Shown as "Write an email" when given (a role that may send). */
  onCompose?: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90vh] w-[calc(100vw-1.5rem)] max-w-3xl overflow-y-auto p-4 sm:p-6"
        data-testid="email-history-dialog"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>Emails to {name}</DialogTitle>
          <DialogDescription>Every email written here or sent automatically for this record.</DialogDescription>
        </DialogHeader>
        {onCompose && (
          <div className="flex justify-end">
            <Button size="sm" className="gap-1.5" onClick={onCompose} data-testid="email-history-compose">
              <MailPlus size={13} /> Write an email
            </Button>
          </div>
        )}
        <EmailLogPanel module={module} refType={refType} refId={refId} title="Email history" />
      </DialogContent>
    </Dialog>
  );
}

export default EmailHistoryDialog;
