import { useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Eye, FileText, Loader2, Trash2, Upload, X } from "lucide-react";
import { ApiError } from "@/lib/api-client/custom-fetch";
import {
  deletePortalDocument,
  fetchPortalDocumentFile,
  onboardingErrorText,
  uploadPortalDocument,
  type OnboardingCorrectionItem,
  type OnboardingPortalState,
  type PortalDocumentState,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import type { Translate } from "./i18n";
import { MAX_UPLOAD_BYTES, fileProblem, prepareUpload } from "./logic";

const STATUS_TONE: Record<string, string> = {
  missing: "bg-slate-100 text-slate-600",
  uploaded: "bg-blue-50 text-blue-700",
  verified: "bg-emerald-50 text-emerald-700",
  correction: "bg-amber-50 text-amber-800",
  waived: "bg-slate-100 text-slate-500",
};

const kb = (n: number) =>
  n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`;

/** A file the candidate opened from the portal: an image in place, a PDF in a frame (a phone may download it instead). */
function Viewer({ url, type, title, onClose }: { url: string; type: string; title: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-3"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
      data-testid="doc-viewer"
    >
      <div
        className="relative max-h-full w-full max-w-3xl rounded-2xl bg-white p-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="truncate text-sm font-semibold text-slate-900">{title}</p>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-2 text-slate-500 hover:bg-slate-100"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>
        {type.startsWith("image/") ? (
          <img src={url} alt={title} className="mx-auto max-h-[75vh] w-auto rounded-xl object-contain" />
        ) : (
          <iframe src={url} title={title} className="h-[75vh] w-full rounded-xl border border-slate-200" />
        )}
      </div>
    </div>
  );
}

function DocumentCard({
  doc,
  token,
  session,
  t,
  correction,
  onChanged,
  onExpired,
}: {
  doc: PortalDocumentState;
  token: string;
  session: string;
  t: Translate;
  correction?: OnboardingCorrectionItem;
  /** The state the server answered (it replaces the page's copy). */
  onChanged: (state: OnboardingPortalState) => void;
  onExpired: () => void;
}) {
  const photo = doc.isPhoto || doc.key === "photo";
  const camera = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | "view" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ url: string; type: string } | null>(null);
  const [viewing, setViewing] = useState<{ url: string; type: string; own: boolean } | null>(null);

  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );

  const refused = (err: unknown, fallback: string) => {
    if (err instanceof ApiError && err.status === 401) return onExpired();
    setProblem(onboardingErrorText(err, fallback));
  };

  const send = async (raw: File | undefined) => {
    if (!raw) return;
    setProblem(null);
    const wrong = fileProblem(raw, photo);
    if (wrong) return setProblem(t(wrong));
    setBusy("upload");
    try {
      const file = await prepareUpload(raw, photo ? 1000 : 1800);
      if (file.size > MAX_UPLOAD_BYTES) {
        setProblem(t("tooBig"));
        return;
      }
      const state = await uploadPortalDocument(token, session, doc.key, file);
      if (file.type.startsWith("image/") && typeof URL.createObjectURL === "function") {
        setPreview({ url: URL.createObjectURL(file), type: file.type });
      }
      onChanged(state);
    } catch (err) {
      refused(err, t("uploadFailed"));
    } finally {
      setBusy(null);
      if (camera.current) camera.current.value = "";
      if (picker.current) picker.current.value = "";
    }
  };

  const remove = async () => {
    setProblem(null);
    setBusy("remove");
    try {
      const state = await deletePortalDocument(token, session, doc.key);
      setPreview(null);
      onChanged(state);
    } catch (err) {
      refused(err, t("removeFailed"));
    } finally {
      setBusy(null);
    }
  };

  const view = async () => {
    if (preview) return setViewing({ ...preview, own: false });
    setBusy("view");
    try {
      const blob = await fetchPortalDocumentFile(token, session, doc.key);
      setViewing({ url: URL.createObjectURL(blob), type: blob.type || doc.file?.contentType || "", own: true });
    } catch (err) {
      refused(err, t("uploadFailed"));
    } finally {
      setBusy(null);
    }
  };

  const closeViewer = () => {
    if (viewing?.own) URL.revokeObjectURL(viewing.url);
    setViewing(null);
  };

  const editable = doc.editable && doc.status !== "verified" && doc.status !== "waived";
  const hasFile = !!doc.file;
  const statusKey = `doc_${doc.status}` as Parameters<Translate>[0];

  return (
    <li
      className={cn(
        "rounded-2xl border bg-white p-3.5 sm:p-4",
        doc.status === "correction" || correction ? "border-amber-300 ring-1 ring-amber-200" : "border-slate-200",
      )}
      data-testid={`pdoc-${doc.key}`}
      data-status={doc.status}
    >
      <div className="flex items-start gap-3">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-slate-100 text-slate-400">
          {preview ? (
            <img
              src={preview.url}
              alt=""
              className="h-full w-full object-cover"
              data-testid={`pdoc-${doc.key}-thumb`}
            />
          ) : doc.status === "verified" ? (
            <CheckCircle2 size={22} className="text-emerald-500" aria-hidden />
          ) : (
            <FileText size={22} aria-hidden />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="text-[15px] font-semibold text-slate-900">{doc.label}</p>
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                doc.requirement === "mandatory" ? "bg-red-50 text-red-700" : "bg-slate-100 text-slate-600",
              )}
            >
              {doc.requirement === "mandatory" ? t("mandatory") : t("optionalDoc")}
            </span>
          </div>
          {doc.helpText && <p className="mt-0.5 text-xs text-slate-500">{doc.helpText}</p>}
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            <span
              className={cn("rounded-full px-2 py-0.5 font-semibold", STATUS_TONE[doc.status] ?? STATUS_TONE.missing)}
              data-testid={`pdoc-${doc.key}-status`}
            >
              {t(statusKey)}
            </span>
            {doc.file && (
              <span className="min-w-0 truncate text-slate-500">
                {doc.file.name} · {kb(doc.file.size)}
              </span>
            )}
          </p>
          {(correction?.reason || (doc.status === "correction" && doc.remark)) && (
            <p
              className="mt-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900"
              data-testid={`pdoc-${doc.key}-reason`}
            >
              <b>{t("correctionHere")}:</b> {correction?.reason || doc.remark}
            </p>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {editable && (
          <>
            <button
              type="button"
              onClick={() => camera.current?.click()}
              disabled={busy !== null}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#006496] px-3 text-sm font-semibold text-white hover:bg-[#004f78] disabled:opacity-60 sm:flex-none"
              data-testid={`pdoc-${doc.key}-camera`}
            >
              {busy === "upload" ? <Loader2 size={15} className="animate-spin" /> : <Camera size={15} aria-hidden />}
              {busy === "upload" ? t("uploading") : t("takePhoto")}
            </button>
            <button
              type="button"
              onClick={() => picker.current?.click()}
              disabled={busy !== null}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 sm:flex-none"
              data-testid={`pdoc-${doc.key}-upload`}
            >
              <Upload size={15} aria-hidden /> {hasFile ? t("replace") : t("upload")}
            </button>
            <input
              ref={camera}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => void send(e.target.files?.[0])}
              data-testid={`pdoc-${doc.key}-camera-input`}
            />
            <input
              ref={picker}
              type="file"
              accept={photo ? "image/*" : "image/*,application/pdf,.pdf,.heic,.heif"}
              className="hidden"
              onChange={(e) => void send(e.target.files?.[0])}
              data-testid={`pdoc-${doc.key}-file-input`}
            />
          </>
        )}
        {hasFile && (
          <button
            type="button"
            onClick={() => void view()}
            disabled={busy !== null}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            data-testid={`pdoc-${doc.key}-view`}
          >
            {busy === "view" ? <Loader2 size={15} className="animate-spin" /> : <Eye size={15} aria-hidden />}{" "}
            {t("view")}
          </button>
        )}
        {hasFile && editable && doc.status === "uploaded" && (
          <button
            type="button"
            onClick={() => void remove()}
            disabled={busy !== null}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-60"
            data-testid={`pdoc-${doc.key}-remove`}
          >
            {busy === "remove" ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} aria-hidden />}{" "}
            {t("remove")}
          </button>
        )}
      </div>
      {problem && (
        <p role="alert" className="mt-2 text-xs font-medium text-red-600" data-testid={`pdoc-${doc.key}-problem`}>
          {problem}
        </p>
      )}
      {viewing && <Viewer url={viewing.url} type={viewing.type} title={doc.label} onClose={closeViewer} />}
    </li>
  );
}

/**
 * Documents & photo: every document HR asks for, mandatory ones first, each with Take photo (the phone's camera), Upload
 * file (a photo or a PDF), View and Remove (an upload HR has not checked yet). Photos are shrunk before they go up; a
 * document HR verified is locked; one sent back shows HR's reason.
 */
export default function DocumentsStep({
  documents,
  corrections,
  token,
  session,
  t,
  onChanged,
  onExpired,
  showMissing,
}: {
  documents: PortalDocumentState[];
  corrections: OnboardingCorrectionItem[];
  token: string;
  session: string;
  t: Translate;
  onChanged: (state: OnboardingPortalState) => void;
  onExpired: () => void;
  showMissing: boolean;
}) {
  const shown = documents
    .filter((d) => d.requirement !== "not_applicable")
    .sort((a, b) => Number(b.requirement === "mandatory") - Number(a.requirement === "mandatory"));
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">{t("docsIntro")}</p>
      <ul className="space-y-3">
        {shown.map((d) => (
          <DocumentCard
            key={d.key}
            doc={d}
            token={token}
            session={session}
            t={t}
            correction={corrections.find((c) => c.kind === "document" && c.key === d.key)}
            onChanged={onChanged}
            onExpired={onExpired}
          />
        ))}
      </ul>
      {showMissing &&
        shown.some(
          (d) => d.editable && d.requirement === "mandatory" && (d.status === "missing" || d.status === "correction"),
        ) && (
          <p role="alert" className="text-sm font-medium text-red-600" data-testid="docs-missing">
            {t("vDocument")}
          </p>
        )}
    </div>
  );
}
