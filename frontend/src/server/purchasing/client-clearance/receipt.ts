import 'server-only';
import { randomUUID } from 'node:crypto';
import { transaction, type DB } from '../../db';
import { indiaDate } from '../../personal-tasks/validation';
import type { Actor } from '../core/access';
import { now } from '../core/time';
import { invalid, isoDate, string, version } from '../core/validation';
import { sameSource } from '../orders/policy';
import { id } from '../sourcing/values';
import * as context from './context';
import { accessGuard, apply, guard, missing, stale } from './policy';
import { store } from './repository';
import type { Record as ClearanceRecord, Source } from './types';

async function open(db: DB, token: string, project: string, pkg: string, write = false) {
    id(project);
    id(pkg);
    const actor = await context.actor(db, token);
    const caps = await context.access(db, actor, project, pkg);
    accessGuard(actor, caps, write);
    const record = await store.get(db, project, pkg);
    if (record && !record.is_active) throw missing();
    const { source, sentDate } = await context.sourceWithMail(db, project, pkg);
    return {
        actor, caps, record, source,
        earliestDate: sentDate && sentDate > source.issue_date ? sentDate : source.issue_date,
    };
}

function current(record: ClearanceRecord | null, source: Source) {
    return !!record && sameSource(record.source_snapshot, source);
}

function view(w: Awaited<ReturnType<typeof open>>) {
    const { record, source } = w;
    const ready = source.available && !source.blockers.length;
    const done = ready && !!record && current(record, source) && record.clearance.status === 'cleared';
    return {
        version: record?.version ?? 0,
        quality_version: source.quality_version,
        po: source.number, item: source.description,
        earliest_date: w.earliestDate, today: indiaDate(new Date()), blockers: source.blockers,
        can_complete: ready && !done && w.caps.write && w.caps.work,
        completed: done ? {
            date: record.clearance.clearance_date,
            by: record.updated_by_id,
            at: record.updated_at,
            by_email: record.completion_method === 'client_email',
            certificate: record.clearance_evidence?.name,
        } : null,
    };
}

export async function workspace(token: string, project: string, pkg: string) {
    return transaction(async db => view(await open(db, token, project, pkg)));
}

async function save(db: DB, before: ClearanceRecord | null, after: ClearanceRecord, action: 'record' | 'revise', reason: string, actor: Actor) {
    const saved = await store.save(db, after);
    await store.event(db, before, saved, action, reason, actor.id);
    return saved;
}

export async function complete(token: string, project: string, pkg: string, input: Record<string, unknown>) {
    return transaction(async db => {
        const w = await open(db, token, project, pkg, true);
        const { actor, caps, record, source } = w;
        guard(source);
        if (version(input.version) !== (record?.version ?? 0) || version(input.quality_version, 'quality_version', 1) !== source.quality_version)
            throw stale();
        const at = now();
        const date = string(input.received_date, 'received_date', '');
        if (!isoDate(date) || date < w.earliestDate || date > indiaDate(new Date(at)))
            invalid('received_date', 'Enter the actual email receipt date, from the clearance request date through today');

        const newID = randomUUID();
        let base = record;
        if (base && !current(base, source)) {
            const reason = 'Client clearance email received for the current supporting documents';
            const revised = apply(base, actor, caps, { version: base.version, action: 'revise', reason, clearance: null }, source, at, newID);
            delete revised.clearance_evidence;
            base = await save(db, base, revised, 'revise', reason, actor);
        }

        const reason = 'Recorded receipt of the client dispatch clearance email';
        // The dispatch snapshot uses a clearance reference for both certificate and email receipts.
        const next = apply(base, actor, caps, {
            version: base?.version ?? 0,
            action: 'record', reason,
            clearance: {
                status: 'cleared', clearance_date: date,
                mdcc_ref: 'EMAIL-' + randomUUID(),
                cleared_by_authority: '', remarks: '', file_name: '',
            },
        }, source, at, newID);
        next.completion_method = 'client_email';
        delete next.clearance_evidence;
        return view({ ...w, record: await save(db, base, next, 'record', reason, actor) });
    });
}
