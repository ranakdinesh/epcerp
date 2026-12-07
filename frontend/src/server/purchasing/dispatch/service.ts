import 'server-only';
import { randomUUID } from 'node:crypto';
import { transaction, type DB } from '../../db';
import type { Actor } from '../core/access';
import { indiaInstant, now } from '../core/time';
import { indiaDate } from '../../personal-tasks/validation';
import { readStageEvidence, saveStageEvidence, type StageUpload } from '../core/stage-evidence';
import { compareDispatch } from './schedule';
import { dispatchTimeline } from './timeline';
import { sameSource } from '../orders/policy';
import { invalid, object, string, version } from '../core/validation';
import { id } from '../sourcing/values';
import { accessGuard, missing, stale, can, validate, apply, dispatched } from './policy';
import type { Command, Dispatch } from './types';
import * as context from './context';
import { store } from './repository';
export function input(raw: Record<string, unknown>): Command { const r = object(raw, ['version', 'clearance_version', 'action', 'reason', 'dispatch']), c: Command = { version: version(r.version ?? 0), action: string(r.action, 'action', ''), reason: string(r.reason, 'reason', ''), dispatch: null }; if (r.dispatch != null) {
    const fields = ['status', 'dispatch_date', 'transporter_name', 'lr_number', 'lr_date', 'vehicle_number', 'eway_bill_number', 'eway_bill_valid_until', 'invoice_number', 'invoice_date', 'driver_contact', 'file_name'], q = object(r.dispatch, [...fields, 'dispatch_time']), out: Record<string, string> = {};
    for (const k of fields)
        out[k] = string(q[k], k, '');
    const time = string(q.dispatch_time, 'dispatch_time', '');
    if (time) out.dispatch_time = time;
    c.dispatch = out as Dispatch;
} return validate(c); }
export async function workspaceBound(db: DB, a: Actor, p: string, id: string) { const caps = await context.access(db, a, p, id); accessGuard(a, caps, false); const { source, clearedAt, plan } = await context.sourceWithClearance(db, p, id), record = await store.get(db, p, id); if (record && !record.is_active)
    throw missing(); const actions = []; for (const action of ['record', 'revise'])
    try {
        can(record, a, caps, action, source);
        actions.push(action);
    }
    catch { }
    const dispatchedDate = record?.dispatch.status === 'dispatched' && sameSource(record.source_snapshot, source)
        ? record.dispatch.dispatch_date : undefined;
    const current = new Date();
    const today = indiaDate(current);
    const clearanceDay = clearedAt ? indiaDate(new Date(clearedAt)) : '';
    const timeline = clearanceDay ? dispatchTimeline(clearanceDay, today, dispatchedDate) : null;
    const comparison = compareDispatch(
        plan?.planned_date ? { date: plan.planned_date, time: plan.planned_time } : undefined,
        clearanceDay,
        dispatchedDate ? { date: dispatchedDate, time: record?.dispatch.dispatch_time } : undefined,
        { date: today, time: indiaInstant(current.toISOString()).slice(11, 16) },
    );
    return { record, source, timeline, comparison, actions, history: record && caps.scoped ? (await store.history(db, record.id)).map(({ subject_id, ...rest }) => ({ ...rest, dispatch_id: subject_id })) : [], task_only: !caps.scoped }; }
export async function workspace(token: string, p: string, record: string) { return transaction(async (db) => { const a = await context.actor(db, token); id(p); id(record); return workspaceBound(db, a, p, record); }); }
export async function execute(token: string, p: string, pkg: string, raw: Record<string, unknown>, file?: StageUpload) {
    return transaction(async db => {
        const a = await context.actor(db, token);
        id(p);
        id(pkg);
        const q = input(raw), caps = await context.access(db, a, p, pkg);
        accessGuard(a, caps, true);
        const before = await store.get(db, p, pkg);
        if (q.version !== (before?.version ?? 0)) throw stale();
        const source = await context.source(db, p, pkg);
        if (raw.clearance_version !== undefined &&
            version(raw.clearance_version, 'clearance_version', 1) !== source.clearance_version) throw stale();
        const next = apply(before, a, caps, q, source, now(), randomUUID());
        if (file && q.action !== 'record')
            invalid('lr_docket', 'Upload the LR Docket to the current dispatch record');
        if (file) next.lr_docket = await saveStageEvidence(p, pkg, 'lr-docket', file);
        if (next.dispatch.status === 'dispatched' && !next.lr_docket)
            invalid('lr_docket', 'Upload the LR Docket before marking material as dispatched');
        const saved = await store.save(db, next);
        await store.event(db, before, saved, q.action, q.reason, a.id);
        return workspaceBound(db, a, p, pkg);
    });
}

export async function downloadDocket(token: string, p: string, pkg: string, docketID: string) {
    id(docketID);
    return transaction(async db => {
        const a = await context.actor(db, token);
        id(p);
        id(pkg);
        accessGuard(a, await context.access(db, a, p, pkg), false);
        const record = await store.get(db, p, pkg);
        if (!record?.is_active) throw missing();
        const file = record.lr_docket?.id === docketID ? record.lr_docket : (await db.query(
            `SELECT after_snapshot->'lr_docket' AS docket FROM purchase_dispatch_events
              WHERE subject_id=$1 AND after_snapshot->'lr_docket'->>'id'=$2 LIMIT 1`,
            [record.id, docketID],
        )).rows[0]?.docket;
        if (!file) throw missing();
        return readStageEvidence(p, pkg, 'lr-docket', file);
    });
}

export async function dispatchedFact(db: DB, p: string, id: string) { return dispatched(await store.get(db, p, id), await context.source(db, p, id)); }
