import { useState } from "react";
import { Mail } from "lucide-react";
import { EmailLogPanel } from "@/components/hr-automation/EmailLogPanel";
import { EmailQueuePanel } from "@/components/hr-automation/EmailQueuePanel";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "../parts";

/**
 * The candidate's emails: what went out (manual and automatic, with Resend), or what is scheduled (reminders that stop on
 * their own when a stage is done). One at a time, chosen from a dropdown, never a second row of tabs.
 */
export default function EmailsTab({ candidateId, onCompose }: { candidateId: number; onCompose?: () => void }) {
  const [show, setShow] = useState<"log" | "queue">("log");
  return (
    <div className="space-y-4" data-testid="emails-tab">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <label htmlFor="cand-email-show" className="text-xs font-semibold text-slate-600">
            Show
          </label>
          <NativeSelect
            id="cand-email-show"
            value={show}
            onChange={(v) => setShow(v as "log" | "queue")}
            label="Show"
            className="w-56"
            testId="cand-email-show"
          >
            <option value="log">Emails sent</option>
            <option value="queue">Scheduled emails</option>
          </NativeSelect>
        </div>
        {onCompose && (
          <Button size="sm" variant="outline" className="gap-1.5" onClick={onCompose} data-testid="emails-compose">
            <Mail size={13} /> Compose email
          </Button>
        )}
      </div>
      {show === "log" ? (
        <EmailLogPanel
          module="onboarding"
          refType="onboarding_candidate"
          refId={candidateId}
          title="Emails to and about this candidate"
        />
      ) : (
        <EmailQueuePanel module="onboarding" refType="onboarding_candidate" refId={candidateId} />
      )}
    </div>
  );
}
