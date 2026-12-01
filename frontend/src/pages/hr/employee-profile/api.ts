// The Employee Profile's data: one query per server answer, each read through normalize.ts, and the section / document
// actions. Here (not in lib/api-client) because only this page uses them.
//
// Endpoints (backend "Employee Profile + Documents", 2026-12-01):
//   GET    /api/employees/<id>/profile                         header, sections, completeness, permissions, editable,
//                                                              options, meta, recentActivity
//   PATCH  /api/employees/<id>/profile/<section>               one section ({...changed fields} or {items: [...]}) ->
//                                                              {ok, section, changes, profile (as GET)}
//   GET    /api/employees/<id>/profile/history?page=&pageSize=&section=   {items, total, page, pageSize}
//   GET    /api/employees/<id>/documents                       {categories: [{key, label, count, items}], permissions,
//                                                              uploadCategories, limits, shareDays, hiddenCount}
//   POST   /api/employees/<id>/documents                       upload (multipart: file, category) -> 201 DOC
//   POST   /api/employees/<id>/documents/<key>/replace         a new version (multipart: file, note) -> DOC
//   GET    /api/employees/<id>/documents/<key>/history         versions, views, shares, events
//   POST   /api/employees/<id>/documents/<key>/share           {days} -> 201 SHARE + {url, key}
//   DELETE /api/employees/<id>/documents/<key>/shares/<id>     revoke a link
// (api-database-reference.md, "Employee Profile + Documents (2026-12-01)").
// While the profile API is not on a server yet, the page reads the old ones (GET /api/employees/<id> and the uploaded
// documents list) so it still shows everything it showed before.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetEmployeeQueryKey } from "@/lib/api-client";
import { ApiError, customFetch } from "@/lib/api-client/custom-fetch";
import { clampShareDays } from "./logic";
import {
  docHistoryOf,
  documentOf,
  documentsOf,
  historyPageOf,
  profileFromEmployee,
  profileOf,
  shareResultOf,
  type DocHistory,
  type DocumentsData,
  type HistoryPage,
  type ProfileData,
} from "./normalize";

export const employeeBase = (id: number) => `/api/employees/${id}`;
export const profileKey = (id: number) => ["/api/employees", id, "profile"] as const;
export const historyKey = (id: number) => ["/api/employees", id, "profile", "history"] as const;
export const documentsKey = (id: number) => ["/api/employees", id, "documents"] as const;
export const docHistoryKey = (id: number, key: string) => ["/api/employees", id, "documents", key, "history"] as const;

/** A route the server does not have yet (404 / 405): read the old endpoint instead. */
export const isMissingRoute = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 405);

/** The server's own sentence for a refusal, else `fallback`. */
export function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown; detail?: unknown; message?: unknown } | null;
    for (const v of [data?.error, data?.detail, data?.message]) if (typeof v === "string" && v.trim()) return v.trim();
    if (err.status === 403) return "Your role may not do this.";
    if (err.status === 413) return "The file is too large.";
  }
  return fallback;
}

/** A refusal's per-field problems ({errors: {field: "..."}} / {fieldErrors} / {fields}), by field key. */
export function fieldErrorsOf(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError)) return {};
  const data = (err.data ?? null) as Record<string, unknown> | null;
  const raw = data?.errors ?? data?.fieldErrors ?? data?.fields;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const text = Array.isArray(v) ? v.filter((x) => typeof x === "string").join(" ") : typeof v === "string" ? v : "";
    if (text) out[k] = text;
  }
  return out;
}

// ── Profile ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function fetchProfile(id: number): Promise<ProfileData> {
  try {
    return profileOf(await customFetch<unknown>(`${employeeBase(id)}/profile`), id);
  } catch (err) {
    if (!isMissingRoute(err)) throw err;
    // the profile API is not on this server yet: the employee record as before
    return profileFromEmployee(await customFetch<unknown>(employeeBase(id)), id);
  }
}

export const useProfile = (id: number) =>
  useQuery<ProfileData>({ queryKey: profileKey(id), queryFn: () => fetchProfile(id), enabled: id > 0 });

export type HistoryData = HistoryPage & { available: boolean };
export type HistoryQuery = { page: number; pageSize: number; section: string };

/** One page of the profile's History (newest first), optionally of one section; the server pages it. */
export const useProfileHistory = (id: number, q: HistoryQuery, enabled = true) =>
  useQuery<HistoryData>({
    queryKey: [...historyKey(id), q],
    queryFn: async () => {
      const params = new URLSearchParams({ page: String(q.page), pageSize: String(q.pageSize) });
      if (q.section && q.section !== "all") params.set("section", q.section);
      try {
        const raw = await customFetch<unknown>(`${employeeBase(id)}/profile/history?${params}`);
        return { ...historyPageOf(raw, q), available: true };
      } catch (err) {
        if (isMissingRoute(err)) return { entries: [], total: 0, page: 1, pageSize: q.pageSize, available: false };
        throw err;
      }
    },
    enabled: enabled && id > 0,
    placeholderData: (previous) => previous,
  });

export type SaveResult = { changes: { label: string }[] };

/** The employee lists (["/api/employees", params?]), not this page's own keys under the same prefix. */
const isEmployeeList = (key: readonly unknown[]) =>
  key[0] === "/api/employees" && (key.length === 1 || (key.length === 2 && typeof key[1] === "object"));

/** Saves one section. Refreshes the profile, its history and every list that shows the employee. */
export function useSaveSection(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ section, body }: { section: string; body: Record<string, unknown> }) => {
      const raw = await customFetch<unknown>(`${employeeBase(id)}/profile/${section}`, {
        method: "PATCH",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      });
      const r = (raw ?? {}) as { changes?: unknown; profile?: unknown };
      // the answer carries the whole profile as it is now: the page shows it at once
      if (r.profile && typeof r.profile === "object")
        queryClient.setQueryData(profileKey(id), profileOf(r.profile, id));
      else void queryClient.invalidateQueries({ queryKey: profileKey(id), exact: true });
      const changes = Array.isArray(r.changes)
        ? r.changes.map((c) => ({
            label: String((c as { label?: unknown; field?: unknown }).label ?? (c as { field?: unknown }).field ?? ""),
          }))
        : [];
      return { changes } satisfies SaveResult;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: historyKey(id) });
      void queryClient.invalidateQueries({ queryKey: getGetEmployeeQueryKey(id) });
      void queryClient.invalidateQueries({ predicate: (q) => isEmployeeList(q.queryKey) });
    },
  });
}

// ── Documents ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type DocumentsResult = DocumentsData & { source: "profile" | "legacy" };

type LegacyDoc = {
  id: number;
  category?: string;
  categoryLabel?: string;
  originalFilename?: string;
  uploadedBy?: string | null;
  uploadedAt?: string | null;
  fileUrl?: string;
};

/** The documents of the old list (uploaded files only), as items of "Employee documents" (exit letters under exit). */
export function legacyDocuments(rows: LegacyDoc[]): DocumentsData {
  return {
    items: rows.map((d, i) =>
      documentOf(
        {
          key: `employee-document-${d.id}`,
          source: "employee_document",
          title: d.categoryLabel || d.originalFilename || "Document",
          typeLabel: d.categoryLabel,
          filename: d.originalFilename,
          uploadedAt: d.uploadedAt,
          uploadedBy: d.uploadedBy,
          previewUrl: d.fileUrl,
          downloadUrl: d.fileUrl,
          canShare: false,
        },
        d.category === "resignation_letter" || d.category === "experience_letter"
          ? "exit"
          : d.category === "offer_letter"
            ? "onboarding"
            : d.category === "staff_letter"
              ? "employment"
              : "employee",
        i,
      ),
    ),
    canUpload: false,
    uploadTypes: [],
    canShare: false,
    hiddenCount: 0,
    limits: { maxBytes: null, extensions: null },
    shareDays: { default: 7, min: 1, max: 30 },
  };
}

export async function fetchDocuments(id: number): Promise<DocumentsResult> {
  try {
    return { ...documentsOf(await customFetch<unknown>(`${employeeBase(id)}/documents`)), source: "profile" };
  } catch (err) {
    if (!isMissingRoute(err)) throw err;
    const rows = await customFetch<LegacyDoc[]>(`/api/recruitment/employee-documents/${id}`);
    return { ...legacyDocuments(Array.isArray(rows) ? rows : []), source: "legacy" };
  }
}

export const useDocuments = (id: number, enabled = true) =>
  useQuery<DocumentsResult>({
    queryKey: documentsKey(id),
    queryFn: () => fetchDocuments(id),
    enabled: enabled && id > 0,
  });

const docPath = (id: number, key: string) => `${employeeBase(id)}/documents/${encodeURIComponent(key)}`;

export const useDocumentHistory = (id: number, key: string | null) =>
  useQuery<DocHistory>({
    queryKey: docHistoryKey(id, key ?? ""),
    queryFn: async () => docHistoryOf(await customFetch<unknown>(`${docPath(id, key!)}/history`)),
    enabled: id > 0 && !!key,
  });

/** A document's file, fetched with the page's own login (preview, download). */
export const fetchFile = (url: string) => customFetch<Blob>(url, { responseType: "blob" });

/** Saves a fetched file under its name. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "document";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function useDocumentsRefresh(id: number) {
  const queryClient = useQueryClient();
  return (key?: string) => {
    void queryClient.invalidateQueries({ queryKey: documentsKey(id) });
    if (key) void queryClient.invalidateQueries({ queryKey: docHistoryKey(id, key) });
    // the old list (Recruitment -> Documents) shows the uploads too
    void queryClient.invalidateQueries({ queryKey: ["/api/recruitment/employee-documents"] });
  };
}

export function useUploadDocument(id: number) {
  const refresh = useDocumentsRefresh(id);
  return useMutation({
    mutationFn: ({ file, category }: { file: File; category: string }) => {
      const form = new FormData();
      form.append("file", file);
      // an EmployeeDocument category; without one the server files it by the employee's type
      if (category) form.append("category", category);
      return customFetch<unknown>(`${employeeBase(id)}/documents`, { method: "POST", body: form });
    },
    onSuccess: () => refresh(),
  });
}

export function useReplaceDocument(id: number) {
  const refresh = useDocumentsRefresh(id);
  return useMutation({
    mutationFn: ({ key, file, note }: { key: string; file: File; note: string }) => {
      const form = new FormData();
      form.append("file", file);
      if (note.trim()) form.append("note", note.trim());
      return customFetch<unknown>(`${docPath(id, key)}/replace`, { method: "POST", body: form });
    },
    onSuccess: (_data, { key }) => refresh(key),
  });
}

export function useShareDocument(id: number) {
  const refresh = useDocumentsRefresh(id);
  return useMutation({
    mutationFn: async ({ key, days }: { key: string; days: number }) =>
      shareResultOf(
        await customFetch<unknown>(`${docPath(id, key)}/share`, {
          method: "POST",
          body: JSON.stringify({ days: clampShareDays(days) }),
          headers: { "content-type": "application/json" },
        }),
      ),
    onSuccess: (_data, { key }) => refresh(key),
  });
}

export function useRevokeShare(id: number) {
  const refresh = useDocumentsRefresh(id);
  return useMutation({
    mutationFn: ({ key, shareId }: { key: string; shareId: string }) =>
      customFetch<unknown>(`${docPath(id, key)}/shares/${encodeURIComponent(shareId)}`, { method: "DELETE" }),
    onSuccess: (_data, { key }) => refresh(key),
  });
}
