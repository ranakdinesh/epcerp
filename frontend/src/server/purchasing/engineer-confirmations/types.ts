import type { StageEvidence } from '../core/stage-evidence';
import type { PackageRecord } from '../core/package-store';
import type { DeliveredSource } from '../site-receipts/types';
export type Source = DeliveredSource & {
    grn_id?: string;
    grn_version?: number;
    grn_revision?: number;
    grn_number?: string;
    grn_date?: string;
    received_qty?: string;
    accepted_qty?: string;
    rejected_qty?: string;
    warranty_ref?: string;
    warranty_valid_until?: string;
};
export type Confirmation = {
    status: string;
    confirmation_date: string;
    engineer_name: string;
    designation: string;
    mbook_ref: string;
    work_package_ref: string;
    remarks: string;
};
export type Record = PackageRecord & {
    revision: number;
    source_snapshot: Source;
    confirmation: Confirmation;
    report?: StageEvidence;
    supporting_documents?: StageEvidence[];
};
export type Command = {
    version: number;
    action: string;
    reason: string;
    confirmation: Confirmation | null;
};
