import type { DispatchComparison } from "@/server/purchasing/dispatch/schedule";

export type DispatchStatus="pending"|"dispatched";
export const dispatchLabels:Record<DispatchStatus,string>={pending:"Pending dispatch",dispatched:"Dispatched"};
export type Dispatch={status:DispatchStatus;dispatch_date:string;dispatch_time?:string;transporter_name:string;lr_number:string;lr_date:string;vehicle_number:string;eway_bill_number:string;eway_bill_valid_until:string;invoice_number:string;invoice_date:string;driver_contact:string;file_name:string};
export type DispatchSource={project_id:string;package_id:string;clearance_id:string;clearance_version:number;clearance_revision:number;mdcc_ref:string;clearance_date:string;quality_id:string;quality_version:number;quality_revision:number;report_id:string;report_version:number;report_revision:number;ir_number:string;irn_number:string;issue_date:string;number:string;supplier_name:string;description:string;cleared_quantity:string;uom:string;available:boolean;blockers:string[]};
export type DispatchRecord={id:string;project_id:string;package_id:string;version:number;revision:number;source_snapshot:DispatchSource;dispatch:Dispatch;lr_docket?:{id:string;name:string};is_active:boolean;created_at:string;updated_at:string;created_by_id:string;updated_by_id:string};
export type DispatchEvent={id:string;reason:string;action:string;before:DispatchRecord|null;after:DispatchRecord;at:string;actor_id:string};
export type DispatchTimeline={
  start_date:string;due_date:string;days_elapsed:number;days_remaining:number;days_late:number;status:"pending"|"overdue"|"done";
};
export type DispatchData={record:DispatchRecord|null;source:DispatchSource;timeline:DispatchTimeline|null;comparison:DispatchComparison;actions:string[];history:DispatchEvent[];task_only:boolean};
export function dispatchCommand(version:number, action:"record"|"revise", fields:FormData) {
  const text = (name:string) => String(fields.get(name) ?? "");
  const base = {version, action, reason:text("reason")};
  if (action === "revise") return base;
  const time = text("dispatch_time");
  return {
    ...base,
    dispatch: {
      status:text("status"), dispatch_date:text("dispatch_date"), ...(time ? {dispatch_time:time} : {}),
      transporter_name:text("transporter_name"), lr_number:text("lr_number"), lr_date:text("lr_date"),
      vehicle_number:text("vehicle_number"), eway_bill_number:text("eway_bill_number"),
      eway_bill_valid_until:text("eway_bill_valid_until"), invoice_number:text("invoice_number"),
      invoice_date:text("invoice_date"), driver_contact:text("driver_contact"), file_name:text("file_name"),
    },
  };
}
