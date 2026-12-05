import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@/lib/api-client/custom-fetch";
import type { IncrementRecord } from "./logic";

export type IncrementHistoryResult = {
  results: IncrementRecord[];
  /** How many increments there are in all: more than `results.length` when the server cut the list. */
  total: number;
};

/**
 * Every salary change that took effect in the HR user's branch, newest first, with each employee's department,
 * designation, branch and type (and, since Promotion & Increment, the pay basis and who approved it). Read-only: the
 * request pages (./requests) invalidate this key after each write.
 */
export const INCREMENT_HISTORY_KEY = ["/api/increments/history"] as const;

export const useIncrementHistory = () =>
  useQuery<IncrementHistoryResult>({
    queryKey: INCREMENT_HISTORY_KEY,
    queryFn: () => customFetch<IncrementHistoryResult>("/api/increments/history"),
  });
