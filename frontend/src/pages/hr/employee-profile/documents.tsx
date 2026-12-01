import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Ban, Copy, Download, Eye, FileUp, History, Link2, Loader2, Share2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { getApiOrigin } from "@/lib/api-client/custom-fetch";
import { EMPLOYEE_DOCUMENT_CATEGORIES } from "@/lib/api-client/custom-hooks";
import { FormRow, NativeSelect, ServerProblem } from "@/pages/hr/recruitment/onboarding/parts";
import { FIRST, LAST, Pill, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import {
  errorText,
  fetchFile,
  saveBlob,
  useDocumentHistory,
  useReplaceDocument,
  useRevokeShare,
  useShareDocument,
  useUploadDocument,
} from "./api";
import {
  SHARE_DAYS_DEFAULT,
  SHARE_DAYS_MAX,
  SHARE_DAYS_MIN,
  acceptOf,
  absoluteUrl,
  clampShareDays,
  fileKind,
  formatBytes,
  formatWhen,
  previewable,
  humanize,
  uploadProblem,
} from "./logic";
import type { DocEvent, DocShare, DocumentItem } from "./normalize";

// The Documents tab's dialogs: the in-app viewer (a PDF in a frame, an image), Share (a time-limited link, 1-30 days,
// default 7, copied at once, revocable), Upload / new version, and a document's History (versions, views, shares).

const CONTENT = "max-h-[92vh] w-[calc(100vw-1.5rem)] overflow-y-auto";

/** A document's file name for a download: its own, else its title with the extension its type implies. */
export function downloadName(doc: Pick<DocumentItem, "filename" | "title" | "fileType">): string {
  if (doc.filename) return doc.filename;
  const ext = { pdf: ".pdf", image: ".jpg", word: ".docx", sheet: ".xlsx", other: "" }[fileKind(doc.fileType)];
  return `${doc.title}${ext}`;
}

/** Fetches a file with the page's login and saves it. */
export async function downloadFile(url: string, filename: string) {
  saveBlob(await fetchFile(url), filename);
}

/** Copies text: the clipboard API where the page may use it (https / localhost), else the old select-and-copy. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the old way
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand?.("copy") ?? false;
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/** The page's own viewer: a PDF in a frame, an image as it is; anything else is offered as a download. */
export function DocumentViewer({
  title,
  filename,
  url,
  fileType,
  onClose,
}: {
  title: string;
  filename: string;
  url: string;
  fileType?: string | null;
  onClose: () => void;
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    fetchFile(url)
      .then((b) => {
        if (!alive) return;
        made = URL.createObjectURL(b);
        setBlob(b);
        setObjectUrl(made);
      })
      .catch((err) => alive && setProblem(errorText(err, "The file could not be opened.")));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [url]);
  const kind = fileKind(blob?.type || fileType, filename);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${CONTENT} max-w-4xl p-4 sm:p-5`} data-testid="doc-viewer">
        <DialogHeader>
          <DialogTitle className="pr-8">{title}</DialogTitle>
          <DialogDescription className="truncate">{filename}</DialogDescription>
        </DialogHeader>
        {problem ? (
          <ServerProblem text={problem} testId="doc-viewer-error" />
        ) : !objectUrl ? (
          <div className="flex h-64 items-center justify-center text-slate-400">
            <Loader2 size={22} className="animate-spin" aria-label="Loading" />
          </div>
        ) : kind === "image" ? (
          <img
            src={objectUrl}
            alt={title}
            className="mx-auto max-h-[70vh] w-auto max-w-full rounded-xl object-contain"
          />
        ) : kind === "pdf" ? (
          <iframe src={objectUrl} title={title} className="h-[70vh] w-full rounded-xl border border-slate-200" />
        ) : (
          <p
            className="rounded-xl bg-slate-50 px-4 py-6 text-center text-sm text-slate-600"
            data-testid="doc-viewer-other"
          >
            This kind of file cannot be shown here. Download it to open it.
          </p>
        )}
        {blob && (
          <div className="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => saveBlob(blob, filename)}
              data-testid="doc-viewer-download"
            >
              <Download size={13} aria-hidden /> Download
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export type ShareDays = { default: number; min: number; max: number };
const SHARE_DAYS: ShareDays = { default: SHARE_DAYS_DEFAULT, min: SHARE_DAYS_MIN, max: SHARE_DAYS_MAX };

/** The day choices of a share link (the server's range, never outside 1-30). */
export function dayChoices(range: ShareDays): number[] {
  const min = Math.max(SHARE_DAYS_MIN, Math.round(range.min));
  const max = Math.min(SHARE_DAYS_MAX, Math.round(range.max));
  return max >= min ? Array.from({ length: max - min + 1 }, (_, i) => i + min) : [SHARE_DAYS_DEFAULT];
}

/** "Expires 8 Dec 2026, 3:05 pm" / "Expired" / "Revoked". */
function shareState(s: DocShare): { tone: "success" | "neutral" | "danger"; text: string } {
  if (s.revokedAt) return { tone: "danger", text: "Revoked" };
  if (!s.active) return { tone: "neutral", text: "Expired" };
  return { tone: "success", text: "Active" };
}

/**
 * Share: a secure link that works for 1-30 days (7 unless HR picks another), copied at once; the document's live links
 * with Revoke; every link and every opening is in the document's History.
 */
export function ShareDialog({
  employeeId,
  doc,
  shareDays = SHARE_DAYS,
  onClose,
}: {
  employeeId: number;
  doc: DocumentItem;
  /** The server's range and default (shareDays). */
  shareDays?: ShareDays;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const share = useShareDocument(employeeId);
  const revoke = useRevokeShare(employeeId);
  const history = useDocumentHistory(employeeId, doc.key);
  const choices = dayChoices(shareDays);
  const [days, setDays] = useState(() => (choices.includes(shareDays.default) ? shareDays.default : choices[0]));
  const [link, setLink] = useState<{ url: string; expiresAt: string | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const active = (history.data?.shares ?? []).filter((s) => s.active);

  const create = () => {
    setProblem(null);
    share.mutate(
      { key: doc.key, days: clampShareDays(days) },
      {
        onSuccess: async (r) => {
          if (!r.url) {
            setProblem("The server did not return a link.");
            return;
          }
          const url = absoluteUrl(r.url, getApiOrigin(), window.location.origin);
          setLink({ url, expiresAt: r.expiresAt });
          const copied = await copyText(url);
          toast({
            title: copied ? "Link copied" : "Link created",
            description: copied ? `Works for ${days} ${days === 1 ? "day" : "days"}.` : "Copy it from the box.",
          });
        },
        onError: (err) => setProblem(errorText(err, "The link could not be created.")),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${CONTENT} max-w-lg`} data-testid="share-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Share2 size={16} className="text-indigo-600" aria-hidden /> Share {doc.title}
          </DialogTitle>
          <DialogDescription>
            Anyone with the link can open this document until it expires. Every link and every opening is recorded.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-end gap-2">
          <FormRow label="Link works for" htmlFor="share-days" className="w-40">
            <NativeSelect
              id="share-days"
              value={String(days)}
              onChange={(v) => setDays(clampShareDays(v))}
              label="Link works for"
              testId="share-days"
              className="w-full"
            >
              {choices.map((d) => (
                <option key={d} value={d}>
                  {d} {d === 1 ? "day" : "days"}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <Button className="h-9 gap-1.5" onClick={create} disabled={share.isPending} data-testid="share-create">
            {share.isPending ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />} Create & copy link
          </Button>
        </div>
        {link && (
          <div
            className="space-y-1.5 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3"
            data-testid="share-result"
          >
            <div className="flex items-center gap-2">
              <Input
                readOnly
                value={link.url}
                className="h-9 min-w-0 flex-1 rounded-xl bg-white font-mono text-xs"
                onFocus={(e) => e.currentTarget.select()}
                data-testid="share-url"
              />
              <Button
                variant="outline"
                size="sm"
                className="h-9 shrink-0 gap-1.5"
                onClick={async () =>
                  toast({ title: (await copyText(link.url)) ? "Link copied" : "Copy it from the box" })
                }
                data-testid="share-copy"
              >
                <Copy size={13} aria-hidden /> Copy
              </Button>
            </div>
            <p className="text-xs text-emerald-800">Expires {formatWhen(link.expiresAt)}.</p>
          </div>
        )}
        <ServerProblem text={problem} testId="share-error" />
        <div className="space-y-2">
          <p className="text-xs font-semibold text-slate-600">Live links</p>
          {history.isLoading ? (
            <p className="text-xs text-muted-foreground">Loading…</p>
          ) : active.length === 0 ? (
            <p className="text-xs text-muted-foreground" data-testid="share-none">
              No live link for this document.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-100" data-testid="share-live">
              {active.map((s) => (
                <li
                  key={s.id}
                  className="flex items-center justify-between gap-2 px-3 py-2"
                  data-testid={`share-${s.id}`}
                >
                  <div className="min-w-0 text-xs">
                    <p className="font-medium text-slate-800">
                      Expires {formatWhen(s.expiresAt)}
                      {s.opens !== null ? ` · opened ${s.opens}×` : ""}
                    </p>
                    <p className="truncate text-muted-foreground">
                      {s.by ? `By ${s.by}, ` : ""}
                      {formatWhen(s.at)}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 shrink-0 gap-1 rounded-lg text-red-600 hover:bg-red-50 hover:text-red-700"
                    disabled={revoke.isPending}
                    onClick={() =>
                      revoke.mutate(
                        { key: doc.key, shareId: s.id },
                        {
                          onSuccess: () => toast({ title: "Link revoked" }),
                          onError: (err) =>
                            toast({
                              title: "Couldn't revoke the link",
                              description: errorText(err, "Please try again."),
                              variant: "destructive",
                            }),
                        },
                      )
                    }
                    aria-label="Revoke this link"
                    data-testid={`share-revoke-${s.id}`}
                  >
                    <Ban size={13} aria-hidden /> Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Upload a new document into "Employee documents", or a new version of one (the old one is kept). */
export function UploadDialog({
  employeeId,
  replacing,
  uploadTypes,
  limits,
  onClose,
}: {
  employeeId: number;
  /** A new version of this document; without it, a new document. */
  replacing?: DocumentItem | null;
  uploadTypes: { value: string; label: string }[];
  /** The server's size and type limits. */
  limits?: { maxBytes: number | null; extensions: string[] | null } | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const upload = useUploadDocument(employeeId);
  const replace = useReplaceDocument(employeeId);
  const types = uploadTypes.length ? uploadTypes : EMPLOYEE_DOCUMENT_CATEGORIES;
  const [docType, setDocType] = useState(types[0]?.value ?? "");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const fileProblem = uploadProblem(file, limits);
  const exts = (limits?.extensions ?? ["pdf", "jpg", "png", "webp", "docx"]).map((e) => e.toUpperCase()).join(", ");
  const maxMb = Math.round((limits?.maxBytes ?? 10 * 1024 * 1024) / (1024 * 1024));
  const busy = upload.isPending || replace.isPending;

  const submit = () => {
    setShow(true);
    setProblem(null);
    if (fileProblem || !file) return;
    const done = {
      onSuccess: () => {
        toast({ title: replacing ? "New version uploaded" : "Document uploaded" });
        onClose();
      },
      onError: (err: unknown) => setProblem(errorText(err, "The file could not be uploaded.")),
    };
    if (replacing) replace.mutate({ key: replacing.key, file, note }, done);
    else upload.mutate({ file, category: docType }, done);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={`${CONTENT} max-w-lg`} data-testid="upload-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {replacing ? (
              <FileUp size={16} className="text-indigo-600" aria-hidden />
            ) : (
              <Upload size={16} className="text-indigo-600" aria-hidden />
            )}
            {replacing ? `New version of ${replacing.title}` : "Upload a document"}
          </DialogTitle>
          <DialogDescription>
            {exts}, up to {maxMb} MB.
            {replacing
              ? " The current version is kept in the document's history."
              : " It is filed under Employee documents."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3.5">
          {!replacing && (
            <>
              <FormRow label="Document type" htmlFor="up-type" required>
                <NativeSelect
                  id="up-type"
                  value={docType}
                  onChange={setDocType}
                  label="Document type"
                  testId="upload-type"
                  className="w-full"
                >
                  {types.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </NativeSelect>
              </FormRow>
            </>
          )}
          <FormRow label="File" htmlFor="up-file" required error={show ? fileProblem : null}>
            <Input
              id="up-file"
              type="file"
              accept={acceptOf(limits?.extensions)}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="h-auto rounded-xl py-1.5 text-sm"
              data-testid="upload-file"
            />
          </FormRow>
          {replacing && (
            <FormRow label="Note" htmlFor="up-note" hint="Optional: why the file is replaced.">
              <Textarea
                id="up-note"
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="rounded-xl text-sm"
                data-testid="upload-note"
              />
            </FormRow>
          )}
        </div>
        <ServerProblem text={problem} testId="upload-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button className="gap-1.5" onClick={submit} disabled={busy} data-testid="upload-save">
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
            {replacing ? "Upload new version" : "Upload"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One logged action as a line of the document's activity. */
function eventText(e: DocEvent): { icon: ReactNode; text: string; sub: string | null } {
  const by = e.by ? ` by ${e.by}` : "";
  const sub = e.detail;
  switch (e.action) {
    case "view":
      return e.public
        ? { icon: <Link2 size={13} aria-hidden />, text: "Opened through a shared link", sub }
        : { icon: <Eye size={13} aria-hidden />, text: `Viewed${by}`, sub };
    case "download":
      return { icon: <Download size={13} aria-hidden />, text: `Downloaded${by}`, sub };
    case "upload":
      return { icon: <Upload size={13} aria-hidden />, text: `Uploaded${by}`, sub };
    case "replace":
      return { icon: <FileUp size={13} aria-hidden />, text: `New version uploaded${by}`, sub };
    case "shared_open":
      return { icon: <Link2 size={13} aria-hidden />, text: "Opened through a shared link", sub };
    case "shared_refused":
      return { icon: <Ban size={13} aria-hidden />, text: "A shared link was refused (expired or revoked)", sub };
    default:
      return { icon: <History size={13} aria-hidden />, text: `${humanize(e.action || "activity")}${by}`, sub };
  }
}

type Activity = { at: string | null; icon: ReactNode; text: string; sub: string | null; key: string };

/** A document's history: its versions (each viewable / downloadable) and its activity (views, links, revokes). */
export function DocumentHistoryDialog({
  employeeId,
  doc,
  onPreview,
  onClose,
}: {
  employeeId: number;
  doc: DocumentItem;
  onPreview: (v: { title: string; filename: string; url: string; fileType: string | null }) => void;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const history = useDocumentHistory(employeeId, doc.key);
  const data = history.data;
  const activity = useMemo<Activity[]>(() => {
    if (!data) return [];
    const out: Activity[] = [];
    if (data.events.length) {
      // the log (views, downloads, uploads, openings of a shared link); links come from `shares`, with their days
      data.events
        .filter((e) => e.action !== "share" && e.action !== "share_revoked")
        .forEach((e, i) => out.push({ key: `e${i}`, at: e.at, ...eventText(e) }));
    } else
      data.views.forEach((v, i) =>
        out.push({
          key: `v${i}`,
          at: v.at,
          icon: <Eye size={13} aria-hidden />,
          text: `Viewed${v.by ? ` by ${v.by}` : ""}`,
          sub: v.via,
        }),
      );
    data.shares.forEach((s, i) => {
      out.push({
        key: `s${i}`,
        at: s.at,
        icon: <Share2 size={13} aria-hidden />,
        text: `Shared${s.by ? ` by ${s.by}` : ""}${s.days ? ` for ${s.days} ${s.days === 1 ? "day" : "days"}` : ""}`,
        sub: `${shareState(s).text}${s.expiresAt ? ` · expires ${formatWhen(s.expiresAt)}` : ""}${s.opens !== null ? ` · opened ${s.opens}×` : ""}`,
      });
      if (s.revokedAt)
        out.push({
          key: `r${i}`,
          at: s.revokedAt,
          icon: <Ban size={13} aria-hidden />,
          text: `Link revoked${s.revokedBy ? ` by ${s.revokedBy}` : ""}`,
          sub: null,
        });
    });
    return out.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  }, [data]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${CONTENT} max-w-2xl`} data-testid="doc-history">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History size={16} className="text-indigo-600" aria-hidden /> History of {doc.title}
          </DialogTitle>
          <DialogDescription>Every version, every view and every shared link.</DialogDescription>
        </DialogHeader>
        {history.isLoading ? (
          <div className="flex h-40 items-center justify-center text-slate-400">
            <Loader2 size={20} className="animate-spin" aria-label="Loading" />
          </div>
        ) : history.isError ? (
          <ServerProblem
            text={errorText(history.error, "The history could not be loaded.")}
            testId="doc-history-error"
          />
        ) : (
          <>
            <div className="overflow-hidden rounded-2xl border border-slate-100">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className={FIRST}>Version</TableHead>
                    <TableHead>Uploaded</TableHead>
                    <TableHead className="hidden sm:table-cell">Size</TableHead>
                    <TableHead className={`${LAST} text-right`}>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.versions ?? []).length === 0 ? (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={4} className="px-4 py-3 text-sm text-muted-foreground">
                        No earlier versions.
                      </TableCell>
                    </TableRow>
                  ) : (
                    data!.versions.map((v, i) => {
                      const name = v.filename ?? downloadName(doc);
                      const url = v.previewUrl ?? v.downloadUrl;
                      return (
                        <TableRow key={`${v.version}-${i}`} data-testid={`version-${v.version ?? i}`}>
                          <TableCell className={`${FIRST} whitespace-nowrap`}>
                            <span className="text-sm font-semibold text-slate-900">v{v.version ?? "—"}</span>{" "}
                            {v.current && <Pill tone="success">Current</Pill>}
                          </TableCell>
                          <TableCell className="min-w-0">
                            <p className="text-sm text-slate-700">{formatWhen(v.at)}</p>
                            <p className="truncate text-xs text-muted-foreground">{v.by ?? ""}</p>
                          </TableCell>
                          <TableCell className="hidden text-sm text-slate-600 sm:table-cell">
                            {formatBytes(v.size) ?? "—"}
                          </TableCell>
                          <TableCell className={`${LAST} text-right`}>
                            <RowActions>
                              <RowAction
                                label="Preview"
                                icon={<Eye size={15} />}
                                color="blue"
                                disabled={!url || !previewable(fileKind(v.fileType, name))}
                                onClick={() =>
                                  url &&
                                  onPreview({
                                    title: `${doc.title}, v${v.version ?? ""}`,
                                    filename: name,
                                    url,
                                    fileType: v.fileType,
                                  })
                                }
                                testId={`version-${v.version ?? i}-preview`}
                                aria={`Preview version ${v.version ?? ""}`}
                              />
                              <RowAction
                                label="Download"
                                icon={<Download size={15} />}
                                color="emerald"
                                disabled={!(v.downloadUrl ?? v.previewUrl)}
                                onClick={() =>
                                  downloadFile((v.downloadUrl ?? v.previewUrl)!, name).catch((err) =>
                                    toast({
                                      title: "Couldn't download",
                                      description: errorText(err, "Please try again."),
                                      variant: "destructive",
                                    }),
                                  )
                                }
                                testId={`version-${v.version ?? i}-download`}
                                aria={`Download version ${v.version ?? ""}`}
                              />
                            </RowActions>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </div>
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-600">Activity</p>
              {activity.length === 0 ? (
                <p className="text-xs text-muted-foreground" data-testid="doc-activity-empty">
                  Not viewed or shared yet.
                </p>
              ) : (
                <ul className="space-y-1.5" data-testid="doc-activity">
                  {activity.map((a) => (
                    <li key={a.key} className="flex items-start gap-2.5 rounded-xl bg-slate-50/70 px-3 py-2">
                      <span className="mt-0.5 text-slate-500">{a.icon}</span>
                      <div className="min-w-0 text-xs">
                        <p className="font-medium text-slate-800">{a.text}</p>
                        <p className="text-muted-foreground">
                          {formatWhen(a.at)}
                          {a.sub ? ` · ${a.sub}` : ""}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
