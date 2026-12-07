import type { StageEvidence } from '../core/stage-evidence';
import type { PackageRecord } from '../core/package-store';
import type { Source as DispatchSource } from '../dispatch/types';
export type Source = DispatchSource & {
    dispatch_id: string;
    dispatch_version: number;
    dispatch_revision: number;
    dispatch_date: string;
    lr_number: string;
    transporter_name: string;
};
export type DeliveredSource = Source & {
    receipt_id: string;
    receipt_version: number;
    receipt_revision: number;
    arrival_date: string;
    receiving_officer: string;
    packages_received: number;
    packages_condition: string;
    transit_damage_notes: string;
    gate_entry_ref: string;
};
export type Receipt = {
    status: string;
    arrival_date: string;
    receiving_officer: string;
    packages_received: number;
    packages_condition: string;
    transit_damage_notes: string;
    gate_entry_ref: string;
};
export type PhotoLocation = { latitude: number; longitude: number; accuracy: number; located_at: string };
export type Delivery = {
    quantity: string;
    arrival_date: string;
    packages_received: number;
    packages_condition: string;
    notes: string;
    gate_entry_ref: string;
    actor_id: string;
    recorded_at: string;
    photos: (StageEvidence & PhotoLocation)[];
};
export type Record = PackageRecord & {
    revision: number;
    source_snapshot: Source;
    receipt: Receipt;
    deliveries?: Delivery[];
};
export type Command = {
    version: number;
    action: string;
    reason: string;
    receipt: Receipt | null;
};
