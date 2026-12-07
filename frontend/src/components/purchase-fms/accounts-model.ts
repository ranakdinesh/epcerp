export type AccountsStatus="pending"|"accepted";
export const accountsLabels:Record<AccountsStatus,string>={pending:"Pending acceptance",accepted:"Accepted"};
export type Accounts={status:AccountsStatus;acceptance_date:string;officer_name:string;voucher_ref:string;booked_amount:string;notes:string};
export type AccountsSource={engineer_id:string;engineer_version:number;engineer_revision:number;confirmation_date:string;engineer_name:string;designation:string;mbook_ref:string;work_package_ref:string;engineer_remarks:string;currency:string;grn_id?:string;grn_version?:number;grn_revision?:number;grn_number?:string;grn_date?:string;received_qty?:string;accepted_qty?:string;rejected_qty?:string;warranty_ref?:string;warranty_valid_until?:string;receipt_id:string;receipt_version:number;receipt_revision:number;arrival_date:string;receiving_officer:string;packages_received:number;packages_condition:string;transit_damage_notes:string;gate_entry_ref:string;dispatch_id:string;dispatch_version:number;dispatch_revision:number;dispatch_date:string;lr_number:string;transporter_name:string;project_id:string;package_id:string;clearance_id:string;clearance_version:number;clearance_revision:number;mdcc_ref:string;clearance_date:string;quality_id:string;quality_version:number;quality_revision:number;report_id:string;report_version:number;report_revision:number;ir_number:string;irn_number:string;issue_date:string;number:string;supplier_name:string;description:string;cleared_quantity:string;uom:string;available:boolean;blockers:string[]};
export type AccountsRecord={id:string;project_id:string;package_id:string;version:number;revision:number;source_snapshot:AccountsSource;acceptance:Accounts;is_active:boolean;created_at:string;updated_at:string;created_by_id:string;updated_by_id:string};
export type AccountsEvent={id:string;reason:string;action:string;before:AccountsRecord|null;after:AccountsRecord;at:string;actor_id:string};
export type AccountsData={record:AccountsRecord|null;source:AccountsSource;actions:string[];completed:boolean;history:AccountsEvent[];task_only:boolean};
export function accountsCompletionCommand(
  data: Pick<AccountsData, "record" | "source">,
  form: FormData,
) {
  return {
    version: data.record?.version ?? 0,
    engineer_version: data.source.engineer_version,
    voucher_ref: String(form.get("voucher_ref") ?? ""),
  };
}
