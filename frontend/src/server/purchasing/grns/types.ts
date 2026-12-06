import type { PackageRecord } from '../core/package-store';
import type { DeliveredSource as Source } from '../site-receipts/types';
export type { DeliveredSource as Source } from '../site-receipts/types';
export type GRN = {
    status: string;
    grn_number: string;
    grn_date: string;
    received_qty: string;
    accepted_qty: string;
    rejected_qty: string;
    store_keeper_name: string;
    remarks: string;
    warranty_ref: string;
    warranty_valid_until: string;
    file_name: string;
    uom: string;
};
export type Record = PackageRecord & {
    revision: number;
    source_snapshot: Source;
    grn: GRN;
};
export type Command = {
    version: number;
    action: string;
    reason: string;
    grn: Omit<GRN, 'uom'> | null;
};
