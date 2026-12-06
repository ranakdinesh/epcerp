import 'server-only';
import { randomUUID } from 'node:crypto';
import { transaction, type DB } from '../../db';
import { indiaDate } from '../../personal-tasks/validation';
import { saveStageEvidence, readStageEvidence, type StageUpload } from '../core/stage-evidence';
import { now } from '../core/time';
import { invalid, object, version } from '../core/validation';
import { sameSource } from '../orders/policy';
import { id } from '../sourcing/values';
import * as context from './context';
import { accessGuard, defaults, guard, missing, readiness, stale } from './policy';
import * as repo from './repository';
import type { Capabilities, Record, Source, SupportFile, SupportingDocuments } from './types';
import type { Actor } from '../core/access';

const maxFiles = 100;
const empty = (): SupportingDocuments => ({ files: [], done_at: null, done_by_id: '' });

async function open(db: DB, token: string, project: string, pkg: string, write = false) {
    id(project);
    id(pkg);
    const actor = await context.actor(db, token);
    const caps = await context.access(db, actor, project, pkg);
    accessGuard(actor, caps, write);
    const record = await repo.store.get(db, project, pkg);
    if (record && !record.is_active) throw missing();
    return { actor, caps, record };
}

function view(record: Record | null, source: Source, caps: Capabilities) {
    const current = !!record && sameSource(record.source_snapshot, source);
    const documents = current ? record?.supporting_documents : undefined;
    const done = source.available && current && readiness(record, source, indiaDate(new Date())).ready;
    const writable = caps.write && caps.work && source.available && !source.blockers.length && !done;
    return {
        source, version: record?.version ?? 0, files: documents?.files ?? [], done,
        done_at: documents?.done_at ?? null,
        can_upload: writable && (documents?.files.length ?? 0) < maxFiles,
        can_complete: writable && !!documents?.files.length,
        existing_references: record?.certificates.filter(certificate => certificate.file_name || certificate.cert_number)
            .map(({ title, cert_number, file_name }) => ({ title, cert_number, file_name })) ?? [],
    };
}

export async function workspace(token: string, project: string, pkg: string) {
    return transaction(async db => {
        const { caps, record } = await open(db, token, project, pkg);
        return view(record, await context.source(db, project, pkg), caps);
    });
}

function workingRecord(before: Record | null, source: Source, actor: Actor, at: string): Record {
    if (!before) return {
        id: randomUUID(), project_id: source.project_id, package_id: source.package_id, version: 0, revision: 1,
        source_snapshot: source, certificates: defaults(actor.id, at), is_active: true,
        created_at: at, updated_at: at, created_by_id: actor.id, updated_by_id: actor.id,
    };
    const record = structuredClone(before);
    if (!sameSource(record.source_snapshot, source)) {
        record.revision++;
        record.source_snapshot = source;
        record.supporting_documents = empty();
        for (const certificate of record.certificates)
            Object.assign(certificate, { verified: false, verified_at: null, verified_by_id: '', updated_at: at, updated_by_id: actor.id });
    }
    return record;
}

export async function save(token: string, project: string, pkg: string, raw: unknown, file?: StageUpload) {
    const expected = version(object(raw, ['version']).version ?? 0);
    return transaction(async db => {
        const { actor, caps, record: before } = await open(db, token, project, pkg, true);
        if (expected !== (before?.version ?? 0)) throw stale();
        const source = await context.source(db, project, pkg);
        guard(source);
        const status = view(before, source, caps);
        if (status.done) invalid('action', 'Supporting documents are already complete for this report');
        if (file ? !status.can_upload : !status.can_complete)
            invalid('file', file ? 'This package has reached its supporting-document limit' : 'Upload at least one supporting document before marking Done');

        const at = now(), record = workingRecord(before, source, actor, at);
        const documents = record.supporting_documents ?? empty();
        const action = file ? 'upload' : 'done';
        if (file) documents.files.push({ ...await saveStageEvidence(project, pkg, 'dispatch-support', file), uploaded_at: at });
        else {
            documents.done_at = at;
            documents.done_by_id = actor.id;
        }
        Object.assign(record, { supporting_documents: documents, version: expected + 1, updated_at: at, updated_by_id: actor.id });
        const saved = await repo.save(db, record);
        await repo.event(db, before, saved, action, '', file ? 'Uploaded supporting document' : 'Marked supporting documents Done', actor.id);
        return view(saved, source, caps);
    });
}

export async function download(token: string, project: string, pkg: string, fileID: string) {
    id(fileID);
    return transaction(async db => {
        const { record } = await open(db, token, project, pkg);
        if (!record) throw missing();
        const file: SupportFile | undefined = record.supporting_documents?.files.find(file => file.id === fileID) ??
            (await db.query(`SELECT f AS file FROM purchase_quality_events e
                CROSS JOIN LATERAL jsonb_array_elements(e.after_snapshot->'supporting_documents'->'files') f
                WHERE e.subject_id=$1 AND f->>'id'=$2 ORDER BY e.created_at DESC LIMIT 1`, [record.id, fileID])).rows[0]?.file;
        if (!file) throw missing();
        return readStageEvidence(project, pkg, 'dispatch-support', file);
    });
}
