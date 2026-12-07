import 'server-only';
import { randomUUID } from 'node:crypto';
import { transaction, type DB } from '../../db';
import type { Actor } from '../core/access';
import { now } from '../core/time';
import { indiaDate } from '../../personal-tasks/validation';
import { saveStageEvidence, readStageEvidence, type StageUpload } from '../core/stage-evidence';
import { invalid, object, PurchaseError, string, version } from '../core/validation';
import { id } from '../sourcing/values';
import { accessGuard, missing, stale, can, validate, apply, confirmed, sameReceiptSource } from './policy';
import type { Command, Confirmation, Record as ConfirmationRecord } from './types';
import * as context from './context';
import { store } from './repository';
export function input(raw: Record<string, unknown>): Command { const r = object(raw, ['version', 'action', 'reason', 'confirmation']), c: Command = { version: version(r.version ?? 0), action: string(r.action, 'action', ''), reason: string(r.reason, 'reason', ''), confirmation: null }; if (r.confirmation != null) {
    const fields = ['status', 'confirmation_date', 'engineer_name', 'designation', 'mbook_ref', 'work_package_ref', 'remarks'], q = object(r.confirmation, fields), out: Record<string, string> = {};
    for (const k of fields)
        out[k] = string(q[k], k, '');
    c.confirmation = out as Confirmation;
} return validate(c); }
const maxSupportingDocuments = 50;
const staleAssignment = () => new PurchaseError(403, 'Only the assigned Project Engineer can mark Done');

async function open(db: DB, a: Actor, project: string, pkg: string, write = false) {
    const caps = await context.access(db, a, project, pkg);
    accessGuard(a, caps, write);
    const source = await context.source(db, project, pkg);
    const record = await store.get(db, project, pkg);
    if (record && !record.is_active) throw missing();
    return { caps, source, record };
}

async function view(db: DB, a: Actor, w: Awaited<ReturnType<typeof open>>) {
    const { caps, source, record } = w;
    const actions = ['record', 'revise'].filter(action => {
        try { can(record, a, caps, action, source); return true; } catch { return false; }
    });
    return {
        record, source, actions, assigned: caps.assigned,
        can_complete: caps.assigned && actions.includes('record') && !!record?.report,
        completed: source.available && !source.blockers.length && record?.confirmation.status === 'confirmed' && sameReceiptSource(record.source_snapshot, source),
        history: record && caps.scoped ? (await store.history(db, record.id)).map(({ subject_id, ...event }) => ({ ...event, confirmation_id: subject_id })) : [],
        task_only: !caps.scoped,
    };
}

export async function workspaceBound(db: DB, a: Actor, project: string, pkg: string) {
    return view(db, a, await open(db, a, project, pkg));
}

export async function workspace(token: string, project: string, pkg: string) {
    id(project);
    id(pkg);
    return transaction(async db => workspaceBound(db, await context.actor(db, token), project, pkg));
}

async function persist(db: DB, actor: Actor, w: Awaited<ReturnType<typeof open>>, record: ConfirmationRecord, action: string, reason: string) {
    const saved = await store.save(db, record);
    await store.event(db, w.record, saved, action, reason, actor.id);
    return view(db, actor, { ...w, record: saved });
}

function verifyVersion(w: Awaited<ReturnType<typeof open>>, raw: Record<string, unknown>) {
    if (version(raw.version) !== (w.record?.version ?? 0) ||
        version(raw.receipt_version, 'receipt_version', 1) !== w.source.receipt_version) throw stale();
}

function requireCompletion(w: Awaited<ReturnType<typeof open>>) {
    if (!w.caps.assigned) throw staleAssignment();
    if (!w.record?.report) invalid('report', 'Upload the site confirmation report before marking Done');
}

export async function execute(token: string, project: string, pkg: string, raw: Record<string, unknown>) {
    id(project);
    id(pkg);
    const command = input(raw);
    return transaction(async db => {
        const actor = await context.actor(db, token);
        const w = await open(db, actor, project, pkg, true);
        const next = apply(w.record, actor, w.caps, command, w.source, now(), randomUUID());
        if (next.confirmation.status === 'confirmed') requireCompletion(w);
        return persist(db, actor, w, next, command.action, command.reason);
    });
}

export async function upload(token: string, project: string, pkg: string, raw: unknown, file: StageUpload) {
    const command = object(raw, ['version', 'receipt_version', 'kind']);
    const kind = string(command.kind, 'kind');
    if (kind !== 'report' && kind !== 'supporting') invalid('kind', 'Choose site confirmation report or supporting document');
    id(project);
    id(pkg);
    return transaction(async db => {
        const actor = await context.actor(db, token);
        const w = await open(db, actor, project, pkg, true);
        verifyVersion(w, command);
        const reason = kind === 'report' ? 'Uploaded site confirmation report' : 'Uploaded PE supporting document';
        const draft = w.record?.confirmation ?? { status: 'pending', confirmation_date: '', engineer_name: '',
            designation: '', mbook_ref: '', work_package_ref: '', remarks: '' };
        const next = apply(w.record, actor, w.caps, { version: w.record?.version ?? 0,
            action: 'record', reason, confirmation: draft }, w.source, now(), randomUUID());
        const files = next.supporting_documents ?? [];
        if (kind === 'supporting' && files.length >= maxSupportingDocuments)
            invalid('file', 'This confirmation has reached its supporting-document limit');
        const evidence = await saveStageEvidence(project, pkg, 'pe-confirmation', file);
        if (kind === 'report') next.report = evidence;
        else next.supporting_documents = [...files, evidence];
        return persist(db, actor, w, next, 'record', reason);
    });
}

export async function complete(token: string, project: string, pkg: string, raw: Record<string, unknown>) {
    id(project);
    id(pkg);
    return transaction(async db => {
        const actor = await context.actor(db, token);
        const w = await open(db, actor, project, pkg, true);
        verifyVersion(w, raw);
        requireCompletion(w);
        const user = (await db.query('SELECT username FROM auth.users WHERE id=$1', [actor.id])).rows[0];
        const at = now(), reason = 'Marked PE Site Confirmation Done';
        const next = apply(w.record, actor, w.caps, { version: w.record!.version, action: 'record', reason,
            confirmation: { ...w.record!.confirmation, status: 'confirmed', engineer_name: user.username,
                confirmation_date: indiaDate(new Date(at)) },
        }, w.source, at, randomUUID());
        return persist(db, actor, w, next, 'record', reason);
    });
}

export async function download(token: string, project: string, pkg: string, fileID: string) {
    id(project);
    id(pkg);
    id(fileID);
    return transaction(async db => {
        const { record } = await open(db, await context.actor(db, token), project, pkg);
        if (!record) throw missing();
        const file = [record.report, ...(record.supporting_documents ?? [])].find(file => file?.id === fileID) ??
            (await db.query(`SELECT f AS file FROM purchase_engineer_confirmations_events e
                CROSS JOIN LATERAL jsonb_array_elements(coalesce(e.after_snapshot->'supporting_documents','[]'::jsonb)
                    || jsonb_build_array(e.after_snapshot->'report')) f
                WHERE e.subject_id=$1 AND f->>'id'=$2 LIMIT 1`, [record.id, fileID])).rows[0]?.file;
        if (!file) throw missing();
        return readStageEvidence(project, pkg, 'pe-confirmation', file);
    });
}

export async function confirmedFact(db: DB, p: string, id: string) { return confirmed(await store.get(db, p, id), await context.source(db, p, id)); }
