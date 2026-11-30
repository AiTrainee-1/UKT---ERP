import { useState } from "react";
import { Eye, Loader2, Plus, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { formatWhen } from "@/components/hr-automation/shared";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { isEmail } from "@/components/hr-automation/shared";
import {
  fetchClearanceFile,
  offboardingErrorText,
  useClearanceAction,
  useResendClearanceTask,
  type OffboardingClearanceTask,
  type ResignationDetail,
} from "@/lib/api-client/custom-hooks";
import { FIRST, LAST, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { FilePreviewDialog } from "../../onboarding/candidate/review";
import { ClearanceAnswerDialog } from "../dialogs";
import { allowed, clearanceCount, employeeName } from "../logic";
import { ClearancePill, FormRow, NoticeBar, ServerProblem } from "../parts";

function AddDepartmentDialog({ detail, onClose }: { detail: ResignationDetail; onClose: () => void }) {
  const { toast } = useToast();
  const setup = useClearanceAction();
  const [label, setLabel] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const labelProblem = label.trim().length < 2 ? "Name the department." : null;
  const emailProblem = email.trim() && !isEmail(email) ? "Not a valid email address." : null;
  return (
    <Dialog open onOpenChange={(o) => !o && !setup.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="add-department-dialog">
        <DialogHeader>
          <DialogTitle>Add a department to the clearance</DialogTitle>
          <DialogDescription>
            Only for this employee. The department gets its own secure link by email (or HR records its answer).
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <FormRow label="Department" htmlFor="add-label" required error={tried ? labelProblem : null}>
            <Input
              id="add-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="add-label"
            />
          </FormRow>
          <FormRow label="Person to ask" htmlFor="add-name">
            <Input id="add-name" value={name} onChange={(e) => setName(e.target.value)} className="h-9 rounded-xl" />
          </FormRow>
          <FormRow label="Their email" htmlFor="add-email" error={tried ? emailProblem : null}>
            <Input
              id="add-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="add-email"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="add-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={setup.isPending}>
            Cancel
          </Button>
          <Button
            className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
            disabled={setup.isPending}
            onClick={() => {
              setTried(true);
              if (labelProblem || emailProblem) return;
              setup.mutate(
                {
                  id: detail.request.id,
                  action: "add",
                  label: label.trim(),
                  assigneeName: name.trim(),
                  email: email.trim(),
                },
                {
                  onSuccess: () => {
                    toast({ title: `${label.trim()} added to the clearance` });
                    onClose();
                  },
                  onError: (err: unknown) =>
                    setProblem(offboardingErrorText(err, "The department could not be added.")),
                },
              );
            }}
            data-testid="add-confirm"
          >
            {setup.isPending ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            Add
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The departments' clearance (the owner's "Employee Exit Clearance"): the progress, then each department with who is
 * asked, its answer (Cleared / Pending / Issue found / Not applicable), the remarks and proof, when and by whom, and how
 * many reminders went; per department Record the answer (on its behalf) and Resend the link. The tasks are made from
 * Settings when the resignation is accepted; Make them again, or add a department for this employee.
 */
export default function ClearanceTab({ detail, canEdit }: { detail: ResignationDetail; canEdit: boolean }) {
  const { toast } = useToast();
  const tasks = detail.clearance ?? [];
  const count = clearanceCount(tasks);
  const setup = useClearanceAction();
  const resend = useResendClearanceTask();
  const [answering, setAnswering] = useState<OffboardingClearanceTask | null>(null);
  const [viewing, setViewing] = useState<OffboardingClearanceTask | null>(null);
  const [adding, setAdding] = useState(false);
  const maySetup = canEdit && allowed(detail, "clearance");
  const mayDecide = canEdit && allowed(detail, "clearance");
  const mayResend = canEdit && allowed(detail, "resendClearance");
  const percent = count.total > 0 ? Math.round((count.done / count.total) * 100) : 0;

  const runSetup = (action: "generate" | "regenerate" | "send") =>
    setup.mutate(
      { id: detail.request.id, action },
      {
        onSuccess: () =>
          toast({
            title:
              action === "generate"
                ? "Clearance tasks made"
                : action === "send"
                  ? "The clearance requests went to the departments"
                  : "Clearance tasks made again from Settings",
          }),
        onError: (err: unknown) =>
          toast({
            title: "Couldn't make the tasks",
            description: offboardingErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );

  return (
    <div className="space-y-4" data-testid="clearance-tab">
      <div className="clay-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-white px-4 py-3">
        <div className="min-w-[14rem] flex-1">
          <p className="text-sm text-slate-700" data-testid="clearance-summary">
            <b className="tabular-nums text-slate-900">
              {count.done}/{count.total}
            </b>{" "}
            departments cleared
          </p>
          <NoticeBar percent={percent} served={count.done} days={count.total} className="mt-1 max-w-sm" />
        </div>
        {maySetup && (
          <div className="flex flex-wrap gap-2">
            {tasks.length === 0 ? (
              <Button
                size="sm"
                className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
                disabled={setup.isPending}
                onClick={() => runSetup("generate")}
                data-testid="clearance-create"
              >
                {setup.isPending ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
                Make the clearance tasks
              </Button>
            ) : (
              <>
                {tasks.some((t) => t.status === "pending" && !t.requestedAt) && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    disabled={setup.isPending}
                    onClick={() => runSetup("send")}
                    data-testid="clearance-send"
                  >
                    <Send size={13} /> Send the requests now
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  disabled={setup.isPending}
                  onClick={() => runSetup("regenerate")}
                  data-testid="clearance-regenerate"
                >
                  <RefreshCw size={13} /> Make again from Settings
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() => setAdding(true)}
              data-testid="clearance-add"
            >
              <Plus size={13} /> Add a department
            </Button>
          </div>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Department</TableHead>
                <TableHead className="hidden md:table-cell">Asked</TableHead>
                <TableHead>Answer</TableHead>
                <TableHead className="hidden lg:table-cell">Remarks</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="p-4">
                    <EmptyNote
                      icon={ShieldCheck}
                      title="No clearance task yet"
                      hint="They are made from Settings when the resignation is accepted."
                    />
                  </TableCell>
                </TableRow>
              ) : (
                tasks.map((t) => (
                  <TableRow key={t.id} data-testid={`task-row-${t.deptKey}`}>
                    <TableCell className={`${FIRST} max-w-[16rem]`}>
                      <p className="truncate text-sm font-semibold text-slate-900">{t.label}</p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {t.required === false ? "Optional" : "Required"}
                        {t.requestedAt ? ` · asked ${formatWhen(t.requestedAt)}` : " · not asked yet"}
                        {t.reminderCount > 0 ? ` · ${t.reminderCount} reminder${t.reminderCount === 1 ? "" : "s"}` : ""}
                      </p>
                    </TableCell>
                    <TableCell className="hidden max-w-[14rem] md:table-cell">
                      <p className="truncate text-sm text-slate-700">{t.assigneeName || "—"}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {t.assigneeEmail || "No email: HR records it"}
                      </p>
                    </TableCell>
                    <TableCell>
                      <ClearancePill status={t.status} testId={`task-status-${t.deptKey}`} />
                      {t.decidedAt && (
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {formatWhen(t.decidedAt)}
                          {t.decidedBy ? ` · ${t.decidedBy}` : ""}
                        </p>
                      )}
                    </TableCell>
                    <TableCell className="hidden max-w-[18rem] lg:table-cell">
                      <p className="line-clamp-2 text-xs text-slate-600">{t.remarks || t.instructions || "—"}</p>
                    </TableCell>
                    <TableCell className={`${LAST} text-right`}>
                      <RowActions>
                        {t.file && (
                          <RowAction
                            label="View the proof"
                            icon={<Eye size={15} />}
                            color="blue"
                            onClick={() => setViewing(t)}
                            testId={`task-file-${t.deptKey}`}
                            aria={`View ${t.label}'s proof`}
                          />
                        )}
                        {mayDecide && (
                          <RowAction
                            label="Record the answer"
                            icon={<ShieldCheck size={15} />}
                            color="emerald"
                            onClick={() => setAnswering(t)}
                            testId={`task-answer-${t.deptKey}`}
                            aria={`Record ${t.label}'s clearance`}
                          />
                        )}
                        {mayResend && t.status === "pending" && t.assigneeEmail && (
                          <RowAction
                            label="Resend the link"
                            icon={<Send size={15} />}
                            color="violet"
                            busy={resend.isPending && resend.variables?.taskId === t.id}
                            onClick={() =>
                              resend.mutate(
                                { id: detail.request.id, taskId: t.id },
                                {
                                  onSuccess: () => toast({ title: `${t.label}: a new link went out` }),
                                  onError: (err: unknown) =>
                                    toast({
                                      title: "Couldn't send the link",
                                      description: offboardingErrorText(err, "Please try again."),
                                      variant: "destructive",
                                    }),
                                },
                              )
                            }
                            testId={`task-resend-${t.deptKey}`}
                            aria={`Send ${t.label} a new clearance link`}
                          />
                        )}
                      </RowActions>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <p className="hidden text-xs text-muted-foreground lg:block">
        A department&apos;s reminders stop once it answers. Pending items never hold back the wages due by law; the
        separation can go ahead with a recorded reason.
      </p>

      {answering && (
        <ClearanceAnswerDialog
          open
          onClose={() => setAnswering(null)}
          requestId={detail.request.id}
          employee={employeeName(detail.request)}
          task={answering}
        />
      )}
      {adding && <AddDepartmentDialog detail={detail} onClose={() => setAdding(false)} />}
      {viewing?.file && (
        <FilePreviewDialog
          title={`${viewing.label}: proof`}
          filename={viewing.file.name}
          load={() => fetchClearanceFile(detail.request.id, viewing.id)}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}
