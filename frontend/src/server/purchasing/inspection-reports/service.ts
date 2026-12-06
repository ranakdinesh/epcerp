import 'server-only';
import { randomUUID } from 'node:crypto';
import { transaction, type DB } from '../../db';
import type { Actor } from '../core/access';
import { inspectionDateISO } from '../../../lib/purchase-inspection-date';
import { store as inspections } from '../inspections/repository';
import { saveStageEvidence, readStageEvidence, type StageUpload } from '../core/stage-evidence';
import { now } from '../core/time';
import { object, string, version, invalid } from '../core/validation';
import { id } from '../sourcing/values';
import { accessGuard, missing, stale, can, validate, apply, issued, blank } from './policy';
import type { Command, ReportDates, ReportFile, ReportKind } from './types';
import * as context from './context';
import { store } from './repository';
export function input(raw: Record<string, unknown>): Command { const r = object(raw, ['version', 'action', 'reason', 'report']), c: Command = { version: version(r.version ?? 0), action: string(r.action, 'action', ''), reason: string(r.reason, 'reason', ''), report: null }; if (r.report != null) {
    const fields = ['status', 'ir_number', 'irn_number', 'issue_date', 'issuing_authority', 'cleared_quantity', 'file_name', 'expected_ir_date', 'expected_irn_date'], q = object(r.report, fields), out: Record<string, string> = {};
    for (const k of fields) {
        if (k.startsWith('expected_') && q[k] == null) continue;
        const value = string(q[k], k, '');
        out[k] = k.endsWith('_date') ? inspectionDateISO(value) : value;
    }
    c.report = out as NonNullable<Command['report']>;
} return validate(c); }
export async function workspaceBound(db: DB, a: Actor, p: string, id: string) { const caps = await context.access(db, a, p, id); accessGuard(a, caps, false); const source = await context.source(db, p, id), record = await store.get(db, p, id); if (record && !record.is_active)
    throw missing(); const actions = []; for (const action of ['record', 'revise'])
    try {
        can(record, a, caps, action, source);
        actions.push(action);
    }
    catch { }
const expected = source.inspection_id ? await expectedDates(db, p, id) : {};
return { record, source, actions, ...(Object.keys(expected).length && { expected }), history: record && caps.scoped ? (await store.history(db, record.id)).map(({ subject_id, ...rest }) => ({ ...rest, report_id: subject_id })) : [], task_only: !caps.scoped }; }
export async function workspace(token: string, p: string, record: string) { return transaction(async (db) => { const a = await context.actor(db, token); id(p); id(record); return workspaceBound(db, a, p, record); }); }
export async function execute(token: string, p: string, record: string, raw: Record<string, unknown>) { return transaction(async (db) => { const a = await context.actor(db, token); id(p); id(record); const q = input(raw), caps = await context.access(db, a, p, record); accessGuard(a, caps, true); const before = await store.get(db, p, record); if (q.version !== (before?.version ?? 0))
    throw stale(); const source = await context.source(db, p, record);
    if (q.report) {
        const planned = await expectedDates(db, p, record);
        for (const field of ['expected_ir_date', 'expected_irn_date'] as const)
            if (q.report[field] === undefined)
                q.report[field] = before?.report[field] ?? planned[field];
    }
    const next = apply(before, a, caps, q, source, now(), randomUUID()), saved = await store.save(db, next); await store.event(db, before, saved, q.action, q.reason, a.id); return workspaceBound(db, a, p, record); }); }
async function expectedDates(db: DB, project: string, pkg: string): Promise<ReportDates> {
    const inspection = (await inspections.get(db, project, pkg))?.inspection;
    const expected: ReportDates = {};
    for (const field of ['expected_ir_date', 'expected_irn_date'] as const) {
        if (inspection?.[field]) expected[field] = inspection[field];
    }
    return expected;
}

function reportKind(value: string): ReportKind {
    if (value !== 'ir' && value !== 'irn') invalid('file', 'Choose the IR or IRN document');
    return value;
}

export async function upload(token: string, project: string, pkg: string, type: string, raw: unknown, file: StageUpload) {
    id(project);
    id(pkg);
    const kind = reportKind(type), expectedVersion = version(object(raw, ['version']).version ?? 0);
    return transaction(async db => {
        const a = await context.actor(db, token);
        const caps = await context.access(db, a, project, pkg);
        accessGuard(a, caps, true);
        const before = await store.get(db, project, pkg);
        if (expectedVersion !== (before?.version ?? 0)) throw stale();
        const source = await context.source(db, project, pkg);
        const details = before?.report ?? { ...blank(source.uom), ...await expectedDates(db, project, pkg) };
        const { uom: _uom, files: _files, ...report } = details;
        const reason = 'Uploaded ' + kind.toUpperCase();
        const next = apply(before, a, caps, { version: expectedVersion, action: 'record', reason, report }, source, now(), randomUUID());
        next.report.files = { ...next.report.files, [kind]: {
            ...await saveStageEvidence(project, pkg, 'inspection-' + kind, file), uploaded_at: now(),
        } };
        const saved = await store.save(db, next);
        await store.event(db, before, saved, 'record', reason, a.id);
        return workspaceBound(db, a, project, pkg);
    });
}

export async function download(token: string, project: string, pkg: string, type: string, fileID: string) {
    id(project);
    id(pkg);
    id(fileID);
    const kind = reportKind(type);
    return transaction(async db => {
        const a = await context.actor(db, token);
        accessGuard(a, await context.access(db, a, project, pkg), false);
        const record = await store.get(db, project, pkg);
        if (!record?.is_active) throw missing();
        const current = record.report.files?.[kind];
        const file: ReportFile | undefined = current?.id === fileID ? current : (await db.query(
            `SELECT after_snapshot->'report'->'files'->$2 AS file
             FROM purchase_inspection_report_events WHERE subject_id=$1
             AND after_snapshot->'report'->'files'->$2->>'id'=$3 ORDER BY created_at DESC LIMIT 1`,
            [record.id, kind, fileID])).rows[0]?.file;
        if (!file) throw missing();
        return readStageEvidence(project, pkg, 'inspection-' + kind, file);
    });
}

export async function issuedFact(db: DB, p: string, id: string) { return issued(await store.get(db, p, id), await context.source(db, p, id)); }
