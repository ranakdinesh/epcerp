import 'server-only';
import { randomUUID } from 'node:crypto';
import { transaction, type DB } from '../../db';
import type { Actor } from '../core/access';
import { now } from '../core/time';
import { indiaDate } from '../../personal-tasks/validation';
import { sameSource } from '../orders/policy';
import { invalid, object, string, version } from '../core/validation';
import { id } from '../sourcing/values';
import { accessGuard, missing, stale, can, guard, validate, apply, accepted, financialEvent } from './policy';
import type { Command, Acceptance, Record as AcceptanceRecord } from './types';
import * as context from './context';
import { store } from './repository';
import { directorDecisionNotice } from '../../inbox/purchasing-notices';
export function input(raw: Record<string, unknown>): Command { const r = object(raw, ['version', 'action', 'reason', 'acceptance']), c: Command = { version: version(r.version ?? 0), action: string(r.action, 'action', ''), reason: string(r.reason, 'reason', ''), acceptance: null }; if (r.acceptance != null) {
    const fields = ['status', 'acceptance_date', 'officer_name', 'voucher_ref', 'booked_amount', 'notes'], q = object(r.acceptance, fields), out: Record<string, string> = {};
    for (const k of fields)
        out[k] = string(q[k], k, '');
    c.acceptance = out as Acceptance;
} return validate(c); }
export async function workspaceBound(db: DB, a: Actor, p: string, id: string) { const caps = await context.access(db, a, p, id); accessGuard(a, caps, false); const source = await context.source(db, p, id), record = await store.get(db, p, id); if (record && !record.is_active)
    throw missing(); const actions = []; for (const action of ['record', 'revise'])
    try {
        can(record, a, caps, action, source);
        actions.push(action);
    }
    catch { }
    const completed = !!record && record.acceptance.status === 'accepted' &&
        source.available && !source.blockers.length && sameSource(record.source_snapshot, source);
    return { record, source, actions, completed, history: record && caps.scoped ? (await store.history(db, record.id)).map(({ subject_id, ...rest }) => ({ ...rest, acceptance_id: subject_id })) : [], task_only: !caps.scoped }; }
export async function workspace(token: string, p: string, record: string) { return transaction(async (db) => { const a = await context.actor(db, token); id(p); id(record); return workspaceBound(db, a, p, record); }); }
async function persist(db: DB, actor: Actor, before: AcceptanceRecord | null, next: AcceptanceRecord, action: string, reason: string) {
    const saved = await store.save(db, next);
    const event = await store.event(db, before, saved, action, reason, actor.id);
    if (financialEvent(before, saved, action)) await directorDecisionNotice(db, event);
    return workspaceBound(db, actor, next.project_id, next.package_id);
}

export async function execute(token: string, project: string, pkg: string, raw: Record<string, unknown>) {
    id(project);
    id(pkg);
    return transaction(async db => {
        const actor = await context.actor(db, token);
        const caps = await context.access(db, actor, project, pkg);
        accessGuard(actor, caps, true);
        const command = input(raw);
        const before = await store.get(db, project, pkg);
        if (command.version !== (before?.version ?? 0)) throw stale();
        if (command.acceptance?.status === 'accepted')
            invalid('acceptance', 'Use Done to complete Accounts Acceptance');
        const source = await context.source(db, project, pkg);
        const next = apply(before, actor, caps, command, source, now(), randomUUID());
        return persist(db, actor, before, next, command.action, command.reason);
    });
}

export async function complete(token: string, project: string, pkg: string, raw: Record<string, unknown>) {
    id(project);
    id(pkg);
    return transaction(async db => {
        const actor = await context.actor(db, token);
        const caps = await context.access(db, actor, project, pkg);
        accessGuard(actor, caps, true);
        const before = await store.get(db, project, pkg);
        const source = await context.source(db, project, pkg);
        guard(source);
        const expected = version(raw.version);
        if (expected !== (before?.version ?? 0) || version(raw.engineer_version, 'engineer_version', 1) !== source.engineer_version)
            throw stale();
        const name = (await db.query(`SELECT coalesce(nullif(btrim(profile.display_name),''),u.username) AS name
            FROM auth.users u LEFT JOIN auth.user_profile profile ON profile.user_id=u.id AND profile.is_active
            WHERE u.id=$1`, [actor.id])).rows[0].name;
        const at = now(), reason = 'Marked Accounts Acceptance Done';
        const next = apply(before, actor, caps, {
            version: expected, action: 'record', reason,
            acceptance: {
                status: 'accepted', acceptance_date: indiaDate(new Date(at)), officer_name: name,
                voucher_ref: string(raw.voucher_ref, 'voucher_ref', ''),
                booked_amount: before?.acceptance.booked_amount ?? '0', notes: before?.acceptance.notes ?? '',
            },
        }, source, at, randomUUID());
        return persist(db, actor, before, next, 'record', reason);
    });
}

export async function acceptedFact(db: DB, p: string, id: string) { return accepted(await store.get(db, p, id), await context.source(db, p, id)); }
