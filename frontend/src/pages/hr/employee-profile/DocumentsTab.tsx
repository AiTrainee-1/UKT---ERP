import { Fragment, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  Award,
  ChevronDown,
  Download,
  ExternalLink,
  Eye,
  FileSignature,
  FileText,
  FileUp,
  FolderOpen,
  History,
  MoreHorizontal,
  Search,
  Share2,
  Upload,
} from "lucide-react";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { downloadDocumentPdf } from "@/lib/api-client/custom-hooks";
import { FormRow, NativeSelect } from "@/pages/hr/recruitment/onboarding/parts";
import { FIRST, LAST, Pill, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { errorText, useDocuments } from "./api";
import {
  DocumentHistoryDialog,
  DocumentViewer,
  ShareDialog,
  UploadDialog,
  downloadFile,
  downloadName,
} from "./documents";
import {
  DOCUMENT_CATEGORIES,
  DOCUMENT_CATEGORY_HINT,
  DOCUMENT_CATEGORY_LABEL,
  formatBytes,
  formatWhen,
  todayIso,
  type DocumentCategory,
} from "./logic";
import type { DocumentItem } from "./normalize";

type Viewing = { title: string; filename: string; url: string; fileType: string | null };
type Letter = "offer" | "experience";

/** Documents by category, in the page's order (an empty category stays, so nothing looks missing). */
export function groupDocuments(
  items: DocumentItem[],
  opts: { q: string; category: DocumentCategory | "all" },
): { category: DocumentCategory; items: DocumentItem[] }[] {
  const q = opts.q.trim().toLowerCase();
  const match = (d: DocumentItem) =>
    !q || [d.title, d.typeLabel, d.filename, d.by].some((v) => (v ?? "").toLowerCase().includes(q));
  const shown = items.filter(match);
  const order: DocumentCategory[] = [...DOCUMENT_CATEGORIES, "other"];
  return order
    .filter((c) => opts.category === "all" || c === opts.category)
    .map((category) => ({
      category,
      items: shown.filter((d) => d.category === category).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")),
    }))
    .filter((g) => (g.category === "other" ? g.items.length > 0 : !q || g.items.length > 0));
}

/**
 * Documents (owner brief 2026-12-01): every document of the employee in four categories (Onboarding, Employment, Employee
 * documents, Resignation & Exit), one table, each row with Preview (in the page), Download, Share (a link for 1-30 days),
 * New version (where the module allows it) and History. Upload files a new document under Employee documents; the
 * offer / experience letters are generated from the employee's current details, as before.
 */
export default function DocumentsTab({
  employeeId,
  employeeName,
  canUploadFallback,
  lettersVisible,
  readOnly,
}: {
  employeeId: number;
  employeeName: string;
  /** The profile's documents edit right, for when the documents answer does not say canUpload. */
  canUploadFallback: boolean;
  /** employees.letters is not hidden for the login. */
  lettersVisible: boolean;
  /** The page is View only for the login: nothing is uploaded, replaced or shared from here. */
  readOnly: boolean;
}) {
  const { toast } = useToast();
  const query = useDocuments(employeeId);
  const [q, setQ] = useState("");
  const [category, setCategory] = useState<DocumentCategory | "all">("all");
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [sharing, setSharing] = useState<DocumentItem | null>(null);
  const [historyOf, setHistoryOf] = useState<DocumentItem | null>(null);
  const [uploading, setUploading] = useState<{ replacing: DocumentItem | null } | null>(null);
  const [letter, setLetter] = useState<Letter | null>(null);

  const data = query.data;
  const groups = useMemo(() => groupDocuments(data?.items ?? [], { q, category }), [data, q, category]);
  const legacy = data?.source === "legacy";
  const canUpload = !readOnly && !legacy && (data?.canUpload || canUploadFallback);
  const total = data?.items.length ?? 0;
  // the server lists the offer / experience letters made from the current details: then no separate Letters menu
  const hasGenerated = (data?.items ?? []).some((d) => d.generated);

  /** A generated letter opens its own dialog (the experience letter asks for the last working day). */
  const letterOf = (d: DocumentItem): Letter | null =>
    d.generated ? (/experience/i.test(`${d.key} ${d.docType ?? ""}`) ? "experience" : "offer") : null;

  const preview = (d: DocumentItem) => {
    const asLetter = letterOf(d);
    if (asLetter) return setLetter(asLetter);
    const url = d.previewUrl ?? d.downloadUrl;
    if (url) setViewing({ title: d.title, filename: downloadName(d), url, fileType: d.fileType });
  };
  const download = (d: DocumentItem) => {
    const asLetter = letterOf(d);
    if (asLetter) return setLetter(asLetter);
    const url = d.downloadUrl ?? d.previewUrl;
    if (!url) return;
    downloadFile(url, downloadName(d)).catch((err) =>
      toast({ title: "Couldn't download", description: errorText(err, "Please try again."), variant: "destructive" }),
    );
  };

  return (
    <div className="space-y-4" data-testid="documents-tab">
      <div className="clay-card flex flex-wrap items-center gap-2.5 rounded-2xl border border-slate-100 bg-white px-4 py-3">
        <p className="mr-auto text-sm text-slate-700" data-testid="documents-summary">
          <b className="tabular-nums text-slate-900">{total}</b> {total === 1 ? "document" : "documents"} in four
          categories
          {(data?.hiddenCount ?? 0) > 0 && (
            <span className="text-muted-foreground" data-testid="documents-hidden">
              {" "}
              · {data!.hiddenCount} not shown for your role
            </span>
          )}
        </p>
        <div className="relative w-full sm:w-56">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search documents"
            aria-label="Search documents"
            className="h-9 rounded-xl pl-8"
            data-testid="documents-search"
          />
        </div>
        <NativeSelect
          value={category}
          onChange={(v) => setCategory(v as DocumentCategory | "all")}
          label="Category"
          testId="documents-category"
          className="w-full sm:w-48"
        >
          <option value="all">All categories</option>
          {DOCUMENT_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {DOCUMENT_CATEGORY_LABEL[c]}
            </option>
          ))}
        </NativeSelect>
        {lettersVisible && !hasGenerated && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="h-9 gap-1.5 rounded-xl" data-testid="documents-letters">
                <FileSignature size={14} aria-hidden /> Letters <ChevronDown size={13} aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onSelect={() => setLetter("offer")} data-testid="letter-offer">
                <FileSignature size={14} className="mr-2" aria-hidden /> Offer letter
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setLetter("experience")} data-testid="letter-experience">
                <Award size={14} className="mr-2" aria-hidden /> Experience letter
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {canUpload && (
          <Button
            className="h-9 gap-1.5 rounded-xl"
            onClick={() => setUploading({ replacing: null })}
            data-testid="documents-upload"
          >
            <Upload size={14} aria-hidden /> Upload
          </Button>
        )}
      </div>

      {legacy && (
        <p
          className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600"
          data-testid="documents-legacy"
        >
          Only the uploaded documents are listed here for now.{" "}
          <Link
            href="/hr/recruitment/documents"
            className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:underline"
          >
            Manage them on the Documents page <ExternalLink size={11} aria-hidden />
          </Link>
        </p>
      )}

      <Card>
        <CardContent className="p-0">
          {query.isLoading ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading documents…</p>
          ) : query.isError ? (
            <p role="alert" className="px-4 py-6 text-sm text-red-700" data-testid="documents-error">
              {errorText(query.error, "The documents could not be loaded.")}
            </p>
          ) : groups.length === 0 ? (
            <div className="p-4">
              <EmptyNote icon={FolderOpen} title="No document matches" hint="Try another word or category." />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={FIRST}>Document</TableHead>
                  <TableHead className="hidden md:table-cell">File</TableHead>
                  <TableHead className="hidden lg:table-cell">Date</TableHead>
                  <TableHead className={`${LAST} text-right`}>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.map((g) => (
                  <Fragment key={g.category}>
                    <TableRow className="border-b-0 hover:bg-transparent" data-testid={`group-${g.category}`}>
                      <TableCell colSpan={4} className="bg-slate-50/80 px-4 py-2">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="text-[12px] font-semibold text-slate-700">
                            {DOCUMENT_CATEGORY_LABEL[g.category]}
                          </span>
                          <span className="rounded-full bg-white px-1.5 py-px text-[10.5px] font-bold tabular-nums text-slate-500 ring-1 ring-slate-200">
                            {g.items.length}
                          </span>
                          <span className="hidden text-[11px] text-muted-foreground sm:inline">
                            {DOCUMENT_CATEGORY_HINT[g.category]}
                          </span>
                        </div>
                      </TableCell>
                    </TableRow>
                    {g.items.length === 0 ? (
                      <TableRow className="hover:bg-transparent">
                        <TableCell
                          colSpan={4}
                          className="px-4 py-3 text-sm text-slate-400"
                          data-testid={`group-${g.category}-empty`}
                        >
                          Nothing in this category yet.
                        </TableCell>
                      </TableRow>
                    ) : (
                      g.items.map((d) => (
                        <DocumentRow
                          key={d.key}
                          doc={d}
                          readOnly={readOnly || legacy}
                          sharingAllowed={!!data?.canShare}
                          onPreview={() => preview(d)}
                          onDownload={() => download(d)}
                          onShare={() => setSharing(d)}
                          onReplace={() => setUploading({ replacing: d })}
                          onHistory={() => setHistoryOf(d)}
                        />
                      ))
                    )}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {viewing && (
        <DocumentViewer
          title={viewing.title}
          filename={viewing.filename}
          url={viewing.url}
          fileType={viewing.fileType}
          onClose={() => setViewing(null)}
        />
      )}
      {sharing && (
        <ShareDialog
          employeeId={employeeId}
          doc={sharing}
          shareDays={data?.shareDays}
          onClose={() => setSharing(null)}
        />
      )}
      {historyOf && (
        <DocumentHistoryDialog
          employeeId={employeeId}
          doc={historyOf}
          onPreview={(v) => setViewing(v)}
          onClose={() => setHistoryOf(null)}
        />
      )}
      {uploading && (
        <UploadDialog
          employeeId={employeeId}
          replacing={uploading.replacing}
          uploadTypes={data?.uploadTypes ?? []}
          limits={data?.limits}
          onClose={() => setUploading(null)}
        />
      )}
      {letter && (
        <LetterDialog
          employeeId={employeeId}
          employeeName={employeeName}
          kind={letter}
          onPreview={(v) => setViewing(v)}
          onClose={() => setLetter(null)}
        />
      )}
    </div>
  );
}

/** A document's state when it is not simply the current file. */
const STATUS_PILL: Record<string, { tone: "danger" | "neutral" | "warning"; label: string }> = {
  revoked: { tone: "danger", label: "Revoked" },
  superseded: { tone: "neutral", label: "Superseded" },
  expired: { tone: "warning", label: "Expired" },
};

/** One document: what it is (title, kind, version), its file and date, and the icon actions with their hover labels. */
function DocumentRow({
  doc,
  readOnly,
  sharingAllowed,
  onPreview,
  onDownload,
  onShare,
  onReplace,
  onHistory,
}: {
  doc: DocumentItem;
  readOnly: boolean;
  /** The documents answer's canShare. */
  sharingAllowed: boolean;
  onPreview: () => void;
  onDownload: () => void;
  onShare: () => void;
  onReplace: () => void;
  onHistory: () => void;
}) {
  const hasFile = doc.generated || !!(doc.previewUrl ?? doc.downloadUrl);
  const canShare = hasFile && sharingAllowed && doc.canShare && !doc.generated && !readOnly;
  const canReplace = doc.canReplace && !readOnly;
  const sub = [
    doc.typeLabel && doc.typeLabel !== doc.title ? doc.typeLabel : null,
    doc.version ? `v${doc.version}` : null,
    doc.generated ? "made from the current details" : null,
    doc.activeShares > 0 ? `${doc.activeShares} live ${doc.activeShares === 1 ? "link" : "links"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const id = `doc-${doc.key}`;
  return (
    <TableRow data-testid={id}>
      <TableCell className={`${FIRST} max-w-0 w-full md:w-auto md:max-w-[18rem]`}>
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-50 text-slate-500 ring-1 ring-slate-100 sm:inline-flex">
            <FileText size={15} aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-slate-900" title={doc.title}>
              <span className="truncate">{doc.title}</span>
              {doc.status && STATUS_PILL[doc.status] && (
                <Pill tone={STATUS_PILL[doc.status].tone} className="shrink-0">
                  {STATUS_PILL[doc.status].label}
                </Pill>
              )}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {sub}
              <span className="lg:hidden">
                {sub && doc.date ? " · " : ""}
                {doc.date ? formatWhen(doc.date).split(",")[0] : ""}
              </span>
            </p>
          </div>
        </div>
      </TableCell>
      <TableCell className="hidden max-w-[14rem] md:table-cell">
        <p className="truncate text-sm text-slate-700" title={doc.filename ?? undefined}>
          {doc.filename ?? "—"}
        </p>
        <p className="text-xs text-muted-foreground">{formatBytes(doc.size) ?? ""}</p>
      </TableCell>
      <TableCell className="hidden whitespace-nowrap lg:table-cell">
        <p className="text-sm text-slate-700">{formatWhen(doc.date)}</p>
        <p className="max-w-[12rem] truncate text-xs text-muted-foreground">{doc.by ?? ""}</p>
      </TableCell>
      <TableCell className={`${LAST} whitespace-nowrap text-right`}>
        <RowActions>
          <RowAction
            label="Preview"
            icon={<Eye size={15} />}
            color="blue"
            disabled={!hasFile}
            onClick={onPreview}
            testId={`${id}-preview`}
            aria={`Preview ${doc.title}`}
          />
          <RowAction
            label="Download"
            icon={<Download size={15} />}
            color="emerald"
            disabled={!hasFile}
            onClick={onDownload}
            testId={`${id}-download`}
            aria={`Download ${doc.title}`}
          />
          <span className="hidden sm:contents">
            <RowAction
              label="Share a link"
              icon={<Share2 size={15} />}
              color="violet"
              disabled={!canShare}
              onClick={onShare}
              testId={`${id}-share`}
              aria={`Share ${doc.title}`}
            />
            {canReplace && (
              <RowAction
                label="Upload a new version"
                icon={<FileUp size={15} />}
                color="amber"
                onClick={onReplace}
                testId={`${id}-replace`}
                aria={`Upload a new version of ${doc.title}`}
              />
            )}
            <RowAction
              label={doc.historyCount ? `History (${doc.historyCount})` : "History"}
              icon={<History size={15} />}
              color="blue"
              onClick={onHistory}
              testId={`${id}-history`}
              aria={`History of ${doc.title}`}
            />
          </span>
          <span className="sm:hidden">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 rounded-lg text-slate-600"
                  aria-label={`More for ${doc.title}`}
                  data-testid={`${id}-more`}
                >
                  <MoreHorizontal size={15} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem disabled={!canShare} onSelect={onShare}>
                  <Share2 size={14} className="mr-2" aria-hidden /> Share a link
                </DropdownMenuItem>
                {canReplace && (
                  <DropdownMenuItem onSelect={onReplace}>
                    <FileUp size={14} className="mr-2" aria-hidden /> Upload a new version
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={onHistory}>
                  <History size={14} className="mr-2" aria-hidden /> History
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </RowActions>
      </TableCell>
    </TableRow>
  );
}

/**
 * The offer / experience letter generated from the employee's current details (the old profile page's Documents card):
 * Preview in the page's viewer, Download as a PDF. The experience letter asks for the last working day.
 */
function LetterDialog({
  employeeId,
  employeeName,
  kind,
  onPreview,
  onClose,
}: {
  employeeId: number;
  employeeName: string;
  kind: Letter;
  onPreview: (v: Viewing) => void;
  onClose: () => void;
}) {
  const { token } = useAuth();
  const { toast } = useToast();
  const [lastDay, setLastDay] = useState(todayIso());
  const [busy, setBusy] = useState(false);
  const title = kind === "offer" ? "Offer letter" : "Experience letter";
  const url =
    kind === "offer"
      ? `/api/employees/${employeeId}/offer-letter/pdf`
      : `/api/employees/${employeeId}/experience-letter/pdf?lastWorkingDate=${lastDay}`;
  const withPreview = `${url}${url.includes("?") ? "&" : "?"}preview=1`;
  const filename = `${title} - ${employeeName}.pdf`;

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid={`letter-dialog-${kind}`}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {kind === "offer" ? (
              <FileSignature size={16} className="text-emerald-700" aria-hidden />
            ) : (
              <Award size={16} className="text-emerald-700" aria-hidden />
            )}
            {title}
          </DialogTitle>
          <DialogDescription>
            Generated now from {employeeName}&apos;s current designation, department and salary.
          </DialogDescription>
        </DialogHeader>
        {kind === "experience" && (
          <FormRow label="Last working day" htmlFor="letter-last-day">
            <Input
              id="letter-last-day"
              type="date"
              value={lastDay}
              onChange={(e) => setLastDay(e.target.value)}
              className="h-9 w-48 rounded-xl"
              data-testid="letter-last-day"
            />
          </FormRow>
        )}
        <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
          <Button
            variant="outline"
            className="gap-1.5"
            disabled={busy || (kind === "experience" && !lastDay)}
            onClick={() => {
              onPreview({ title, filename, url: withPreview, fileType: "application/pdf" });
              onClose();
            }}
            data-testid="letter-preview"
          >
            <Eye size={14} aria-hidden /> Preview
          </Button>
          <Button
            className="gap-1.5"
            disabled={busy || (kind === "experience" && !lastDay)}
            onClick={async () => {
              setBusy(true);
              try {
                await downloadDocumentPdf(url, () => token);
                onClose();
              } catch {
                toast({ title: `Failed to generate the ${title.toLowerCase()}`, variant: "destructive" });
              } finally {
                setBusy(false);
              }
            }}
            data-testid="letter-download"
          >
            <Download size={14} aria-hidden /> {busy ? "Generating…" : "Download"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
