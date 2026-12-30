import type { DB } from '../../db';
import { AppError } from '../../errors';
import { dispatchStep } from '../dispatch/schedule';
import { sameSource } from '../orders/policy';
import type { Evidence } from './types';
type Source = {
    project_id: string;
    package_id: string;
    available: boolean;
    blockers: string[];
};
type Record<S> = {
    project_id: string;
    package_id: string;
    is_active: boolean;
    updated_at: string;
    source_snapshot: S;
};
// Reporting alone ignores live availability flags. Current owned source identities and
// validation still determine whether stored completion evidence earns credit.
async function owned<S extends Source, T extends Record<S>>(db: DB, p: string, id: string, c: {
    number: number;
    get: (db: DB, p: string, id: string) => Promise<T | null>;
    source: (db: DB, p: string, id: string) => Promise<S>;
    guard: (s: S) => void;
    matches?: (record: S, source: S) => boolean;
    pending: (r: T) => boolean;
    pendingDetails?: (r: T) => string;
    complete: (r: T, s: S) => unknown;
    details: (r: T) => string;
    completion?: (r: T) => { date: string; name: string };
    obsolete?: string;
    incomplete?: string;
}): Promise<Evidence> { const out = { number: c.number, state: 'not_started', details: '' }, r = await c.get(db, p, id); if (!r?.is_active)
    return out; const current = await c.source(db, p, id), s = { ...current, available: true, blockers: [] }; try {
    c.guard(s);
    if (r.project_id !== p || r.package_id !== id || !(c.matches ?? sameSource)(r.source_snapshot, s))
        throw new AppError(422, 'Obsolete');
}
catch (e) {
    if (!(e instanceof AppError))
        throw e;
    return { ...out, state: 'blocked', details: c.obsolete ?? 'Recorded evidence does not match current upstream records' };
} if (c.pending(r)) {
    const details = c.pendingDetails?.(r);
    return details ? { ...out, state: 'in_progress', details } : out;
} try {
    c.complete(r, s);
}
catch (e) {
    if (!(e instanceof AppError))
        throw e;
    return { ...out, state: 'blocked', details: c.incomplete ?? 'Stored completion evidence is incomplete' };
} return { ...out, state: 'completed', details: c.details(r), recorded_at: r.updated_at, ...(c.completion ? { completion: c.completion(r) } : {}) }; }
import { store as reportsStore } from '../inspection-reports/repository';
import { source as reportsSource } from '../inspection-reports/context';
import { guard as reportsGuard, issued as reportsFinal } from '../inspection-reports/policy';
import { store as clearanceStore } from '../client-clearance/repository';
import { source as clearanceSource } from '../client-clearance/context';
import { guard as clearanceGuard, cleared as clearanceFinal } from '../client-clearance/policy';
import { store as dispatchStore } from '../dispatch/repository';
import { source as dispatchSource } from '../dispatch/context';
import { guard as dispatchGuard, dispatched as dispatchFinal } from '../dispatch/policy';
import { store as receiptsStore } from '../site-receipts/repository';
import { source as receiptsSource } from '../site-receipts/context';
import { guard as receiptsGuard, delivered as receiptsFinal } from '../site-receipts/policy';
import { store as engineerStore } from '../engineer-confirmations/repository';
import { source as engineerSource } from '../engineer-confirmations/context';
import { guard as engineerGuard, confirmed as engineerFinal, sameReceiptSource } from '../engineer-confirmations/policy';
import { store as accountsStore } from '../accounts-acceptance/repository';
import { source as accountsSource } from '../accounts-acceptance/context';
import { guard as accountsGuard, accepted as accountsFinal } from '../accounts-acceptance/policy';
export const reports = (db: DB, p: string, id: string) => owned(db, p, id, { number: 13, get: reportsStore.get, source: reportsSource, guard: reportsGuard, pending: r => r.report.status === 'pending', complete: reportsFinal, details: r => r.report.irn_number, obsolete: 'Report evidence does not match the current cleared inspection', incomplete: 'Stored IR / IRN issuance evidence is incomplete' });
export const clearance = (db: DB, p: string, id: string) => owned(db, p, id, {
    number: 15, get: clearanceStore.get, source: clearanceSource, guard: clearanceGuard,
    pending: r => r.clearance.status === 'pending', complete: clearanceFinal, details: r => r.clearance.mdcc_ref,
    completion: r => ({ date: r.clearance.clearance_date, name: r.clearance.cleared_by_authority }),
});
export async function dispatch(db: DB, p: string, id: string): Promise<Evidence> {
    const record = await dispatchStore.get(db, p, id);
    const fact = await owned(db, p, id, {
        number: dispatchStep, get: async () => record, source: dispatchSource, guard: dispatchGuard,
        pending: r => r.dispatch.status === 'pending', complete: dispatchFinal, details: r => r.dispatch.lr_number,
    });
    return fact.state === 'completed' && record
        ? { ...fact, actual_dispatch: { date: record.dispatch.dispatch_date, time: record.dispatch.dispatch_time } }
        : fact;
}
export const receipts = (db: DB, p: string, id: string) => owned(db, p, id, { number: 17, get: receiptsStore.get, source: receiptsSource, guard: receiptsGuard, pending: r => r.receipt.status === 'pending' || r.receipt.status === 'in_transit', pendingDetails: r => r.deliveries?.length ? 'Partial site delivery recorded' : '', complete: receiptsFinal, details: r => r.receipt.arrival_date });
export const engineer = (db: DB, p: string, id: string) => owned(db, p, id, { number: 19, get: engineerStore.get, source: engineerSource, guard: engineerGuard, matches: sameReceiptSource, pending: r => r.confirmation.status === 'pending', complete: engineerFinal, details: r => r.confirmation.engineer_name, completion: r => ({ date: r.confirmation.confirmation_date, name: r.confirmation.engineer_name }) });
export const accounts = (db: DB, p: string, id: string) => owned(db, p, id, { number: 20, get: accountsStore.get, source: accountsSource, guard: accountsGuard, pending: r => r.acceptance.status === 'pending', complete: accountsFinal, details: r => r.acceptance.officer_name, completion: r => ({ date: r.acceptance.acceptance_date, name: r.acceptance.officer_name }) });
