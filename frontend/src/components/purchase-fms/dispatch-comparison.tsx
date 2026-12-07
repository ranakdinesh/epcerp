import type { DispatchComparison } from "@/server/purchasing/dispatch/schedule";

export function DelayBadge({children = "Delay"}: {children?: string}) {
  return <strong className="inline-flex w-fit rounded-full bg-red-100 px-2.5 py-1 text-xs font-semibold text-red-900 dark:bg-red-950 dark:text-red-200">{children}</strong>;
}

export function dispatchDateTime(date?: string, time?: string) {
  if (!date) return "Not recorded";
  const formatted = new Intl.DateTimeFormat("en-IN", {dateStyle: "medium", timeZone: "UTC"})
    .format(new Date(date + "T00:00:00Z"));
  return time ? `${formatted} · ${time} IST` : formatted;
}

export function DispatchStatus({comparison}: {comparison?: DispatchComparison}) {
  if (comparison?.status === "late" || comparison?.status === "overdue") {
    return <span className="flex flex-wrap items-center gap-2 text-red-800 dark:text-red-200">
      <DelayBadge/>{comparison.status === "late" ? "Dispatched late" : "Overdue"}
    </span>;
  }
  if (comparison?.status === "on_time") {
    return <>{comparison.planned_time && !comparison.actual_time ? "On time by date" : "On time"}</>;
  }
  if (comparison?.status === "pending") return <>Pending</>;
  return <>Plan not set</>;
}
