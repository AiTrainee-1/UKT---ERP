import { useState } from "react";
import HrLayout from "@/components/HrLayout";
import { RefreshButton } from "@/components/PageRefreshBar";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { Gate, useLevel } from "@/lib/tab-access";
import {
  useListNewJoinees,
  useSendOfferLetterEmail,
  useWhatsAppOfferLetter,
  previewDocumentPdf,
  downloadDocumentPdf,
  type NewJoineeItem,
} from "@/lib/api-client/custom-hooks";
import EmployeeAvatar from "@/components/EmployeeAvatar";
import { UserPlus, Eye, Download, Mail, MailPlus, MessageCircle, History } from "lucide-react";
import { CircleLoader } from "@/components/ui/CircleLoader";
import { ComposeEmailDialog } from "@/components/hr-automation/ComposeEmailDialog";
import { EmailHistoryDialog } from "@/components/hr-automation/EmailHistoryDialog";
import { COMMUNICATION_KEY } from "@/components/hr-automation/EmailLogPanel";
import { RowAction, RowActions } from "@/pages/hr/settlement/table-kit";

/** What "Write an email" starts with for a new joinee (HR changes any of it). */
const joineeEmailDefaults = (j: Pick<NewJoineeItem, "name" | "email">) => ({
  defaultTo: j.email ? [j.email] : [],
  defaultSubject: "Welcome to {{company_name}}",
  defaultBody: `Dear ${j.name},\n\n\n\nRegards,\nHR team, {{company_name}}`,
});

export default function NewJoinees() {
  const { toast } = useToast();
  const { token } = useAuth();
  // The offer letter (view, download, email, WhatsApp) is "employees.letters" (Roles & Permissions -> Employees, shared
  // with the profile and Documents): hidden = no actions; View = view and download only (Email / WhatsApp are not words
  // the view-only lock knows, so they are disabled here).
  const level = useLevel();
  const lettersLevel = level("employees.letters");
  const canSendLetters = lettersLevel === "edit";
  // Writing an email and the email history are "Emails & letters" (recruitment.communication): View reads, Edit sends.
  const commLevel = level(COMMUNICATION_KEY);
  const showActions = lettersLevel !== "hidden" || commLevel !== "hidden";
  const [composeFor, setComposeFor] = useState<NewJoineeItem | null>(null);
  const [historyFor, setHistoryFor] = useState<NewJoineeItem | null>(null);
  const { data: joinees, isLoading } = useListNewJoinees(30);
  const sendEmail = useSendOfferLetterEmail();
  const sendWhatsApp = useWhatsAppOfferLetter();

  const [busy, setBusy] = useState<{ id: number; action: "preview" | "download" | "email" | "whatsapp" } | null>(null);

  const handlePreview = async (j: NewJoineeItem) => {
    setBusy({ id: j.id, action: "preview" });
    try {
      await previewDocumentPdf(`/api/employees/${j.id}/offer-letter/pdf`, () => token);
    } catch {
      toast({ title: "Failed to generate offer letter", variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const handleDownload = async (j: NewJoineeItem) => {
    setBusy({ id: j.id, action: "download" });
    try {
      await downloadDocumentPdf(`/api/employees/${j.id}/offer-letter/pdf`, () => token);
    } catch {
      toast({ title: "Failed to generate offer letter", variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const handleEmail = async (j: NewJoineeItem) => {
    if (!j.email) {
      toast({
        title: "No email on file",
        description: `${j.name} has no email address in their profile.`,
        variant: "destructive",
      });
      return;
    }
    setBusy({ id: j.id, action: "email" });
    try {
      const result = await sendEmail.mutateAsync({ employeeId: j.id });
      toast({
        title: `Offer letter emailed to ${j.name}`,
        description: `Sent to ${result.sentTo} with the PDF attached.`,
      });
    } catch (err: any) {
      const msg = err?.response?.data?.error || err?.message || "Unknown error";
      toast({ title: "Failed to send offer letter", description: msg, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const handleWhatsApp = async (j: NewJoineeItem) => {
    setBusy({ id: j.id, action: "whatsapp" });
    try {
      const result = await sendWhatsApp.mutateAsync(j.id);
      toast({ title: `Offer letter sent to ${j.name}`, description: `Delivered to ${result.sentTo} via WhatsApp.` });
    } catch (err: any) {
      const msg = err?.response?.data?.error || err?.message || "Unknown error";
      toast({ title: "Failed to send via WhatsApp", description: msg, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <HrLayout>
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-2xl font-black text-gray-900 flex items-center gap-2">
              <UserPlus size={22} className="text-emerald-600" />
              New Joinees
            </h2>
            <p className="text-muted-foreground text-sm mt-0.5">
              Employees who joined in the last 30 days -view, download, or email their Offer Letter, or write them an
              email.
            </p>
          </div>
          <RefreshButton />
        </div>

        <Card className="border-0 shadow-sm">
          <CardContent className="p-0">
            {isLoading ? (
              <div className="p-5 space-y-3">
                <CircleLoader texts={["UK Textiles", "New Joinees", "Loading"]} />
              </div>
            ) : !joinees || joinees.length === 0 ? (
              <div className="text-center py-16">
                <UserPlus size={36} className="mx-auto text-gray-200 mb-3" />
                <p className="text-muted-foreground text-sm">No new joinees in the last 30 days.</p>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Department</TableHead>
                    <TableHead>Designation</TableHead>
                    <TableHead>Branch</TableHead>
                    <TableHead>Join Date</TableHead>
                    {showActions && <TableHead className="pr-4 text-right">Actions</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {joinees.map((j) => (
                    <TableRow key={j.id}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <EmployeeAvatar photoUrl={j.photoUrl} name={j.name} size={32} />
                          <div>
                            <p className="font-semibold text-sm text-gray-900">{j.name}</p>
                            <p className="text-xs text-gray-400">{j.employeeCode}</p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">{j.department ?? "—"}</TableCell>
                      <TableCell className="text-sm">{j.designation ?? "—"}</TableCell>
                      <TableCell>
                        {j.branchName ? (
                          <Badge variant="outline" className="text-teal-700 border-teal-200 bg-teal-50">
                            {j.branchName}
                          </Badge>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {j.joinDate ? new Date(j.joinDate).toLocaleDateString("en-IN") : "—"}
                      </TableCell>
                      {showActions && (
                      <TableCell className="pr-4">
                        <RowActions>
                          {lettersLevel !== "hidden" && (
                          <Gate k="employees.letters">
                          <RowAction
                            label="View the offer letter"
                            icon={<Eye size={15} />}
                            color="blue"
                            onClick={() => handlePreview(j)}
                            busy={busy?.id === j.id && busy.action === "preview"}
                            disabled={busy !== null}
                            testId={`joinee-view-${j.id}`}
                            aria="View the offer letter"
                          />
                          <RowAction
                            label="Download the offer letter"
                            icon={<Download size={15} />}
                            color="blue"
                            onClick={() => handleDownload(j)}
                            busy={busy?.id === j.id && busy.action === "download"}
                            disabled={busy !== null}
                            testId={`joinee-download-${j.id}`}
                            aria="Download the offer letter"
                          />
                          <RowAction
                            label="Email the offer letter"
                            icon={<Mail size={15} />}
                            color="violet"
                            onClick={() => handleEmail(j)}
                            busy={busy?.id === j.id && busy.action === "email"}
                            disabled={busy !== null || !canSendLetters}
                            testId={`joinee-email-${j.id}`}
                            aria="Email the offer letter"
                          />
                          <RowAction
                            label="Send the offer letter on WhatsApp"
                            icon={<MessageCircle size={15} />}
                            color="emerald"
                            onClick={() => handleWhatsApp(j)}
                            busy={busy?.id === j.id && busy.action === "whatsapp"}
                            disabled={busy !== null || !canSendLetters}
                            testId={`joinee-whatsapp-${j.id}`}
                            aria="Send the offer letter on WhatsApp"
                          />
                          </Gate>
                          )}
                          {commLevel !== "hidden" && (
                            <>
                              <RowAction
                                label="Write an email"
                                icon={<MailPlus size={15} />}
                                color="blue"
                                onClick={() => setComposeFor(j)}
                                testId={`joinee-compose-${j.id}`}
                                aria={`Write an email to ${j.name}`}
                              />
                              <RowAction
                                label="Email history"
                                icon={<History size={15} />}
                                color="violet"
                                onClick={() => setHistoryFor(j)}
                                testId={`joinee-history-${j.id}`}
                                aria={`Emails to ${j.name}`}
                              />
                            </>
                          )}
                        </RowActions>
                      </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {joinees && joinees.length > 0 && (
          <p className="text-xs text-gray-400">
            {joinees.length} new joinee{joinees.length !== 1 ? "s" : ""} in the last 30 days. Emailing automatically
            attaches the Offer Letter PDF.
          </p>
        )}
      </div>

      {composeFor && (
        <ComposeEmailDialog
          onClose={() => setComposeFor(null)}
          module="recruitment"
          refType="employee"
          refId={composeFor.id}
          employeeId={composeFor.id}
          context={`${composeFor.name} (${composeFor.employeeCode})`}
          readOnly={commLevel !== "edit"}
          {...joineeEmailDefaults(composeFor)}
        />
      )}
      {historyFor && (
        <EmailHistoryDialog
          module="all"
          refType="employee"
          refId={historyFor.id}
          name={historyFor.name}
          onClose={() => setHistoryFor(null)}
          onCompose={
            commLevel === "edit"
              ? () => {
                  setComposeFor(historyFor);
                  setHistoryFor(null);
                }
              : undefined
          }
        />
      )}
    </HrLayout>
  );
}
