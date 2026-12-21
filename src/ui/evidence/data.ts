import type { ApprovalCard } from "../../shared/views";
import type { EvidencePeriod, UiCheck } from "../../shared/evidence";

export type CardEvidence = NonNullable<ApprovalCard["evidence"]>;
export type Media = Pick<CardEvidence, "items" | "total" | "recording">;

export interface CheckSummary {
  check: number;
  historicalCount: number | null;
  retired: boolean;
  verdict: Exclude<UiCheck["state"], "waiting"> | null;
  by: "user" | "exit-code" | null;
}

export interface Deletion {
  deletedOn: string | null;
  deletedPeriod: Exclude<EvidencePeriod, "keep"> | null;
}

export type ThumbResult = { ok: true; dataUrl: string } | { ok: false; reason: "missing" | "too-large" | "read-failed" };
