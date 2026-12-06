export type ClearanceReceipt = {
  version: number;
  quality_version: number;
  po: string;
  item: string;
  earliest_date: string;
  today: string;
  blockers: string[];
  can_complete: boolean;
  completed: { date: string; by: string; at: string; by_email: boolean; certificate?: string } | null;
};

export function clearanceReceiptCommand(
  { version, quality_version }: Pick<ClearanceReceipt, "version" | "quality_version">,
  form: FormData,
) {
  return { version, quality_version, received_date: String(form.get("received_date") ?? "") };
}
