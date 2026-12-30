import type { StageRecord } from "@/server/purchasing/progress/types";

export type ListedStage = 15 | 19 | 20;

const labels = {
  15: { completed: "Cleared by client", pending: "Awaiting client clearance", blocked: "Clearance needs revision" },
  19: { completed: "Confirmed by engineer", pending: "Awaiting engineer confirmation", blocked: "Confirmation needs revision" },
  20: { completed: "Accepted by Accounts", pending: "Awaiting Accounts acceptance", blocked: "Acceptance needs revision" },
} as const;

/** Status of this step itself, never the LOI or another step. */
export function stageStatus(stage: ListedStage, record?: StageRecord) {
  if (record?.state === "completed") return labels[stage].completed;
  if (record?.state === "blocked") return labels[stage].blocked;
  return labels[stage].pending;
}
