import 'server-only';

import { randomUUID } from 'node:crypto';
import { transaction, type DB } from '../../db';
import { indiaDate } from '../../personal-tasks/validation';
import { format, fixed } from '../core/decimal';
import { inspectTechnical } from '../core/evidence-inspector';
import { readStageEvidence, saveStageEvidence, type StageEvidence, type StageUpload } from '../core/stage-evidence';
import { instant, now } from '../core/time';
import { invalid, isoDate, object, string, version, PurchaseError } from '../core/validation';
import { sameSource } from '../orders/policy';
import { id } from '../sourcing/values';
import { access as engineerAccess } from '../engineer-confirmations/context';
import * as context from './context';
import { accessGuard, apply, can, guard, missing, stale } from './policy';
import { store } from './repository';
import type { Delivery, PhotoLocation } from './types';

const quantity = (value: string) => fixed(value, 6, 12, 'received_quantity', true);
const displayQuantity = (value: bigint) => format(value, 6).replace(/\.?0+$/, '');
const received = (deliveries: Delivery[]) => deliveries.reduce((total, delivery) => total + quantity(delivery.quantity), BigInt(0));

export async function assigned(token: string) {
    return transaction(async db => {
        const actor = await context.actor(db, token);
        return (await db.query(`SELECT p.id AS project_id,p.name AS project_name,p.project_number,
            w.id AS package_id,w.code,w.description
            FROM purchase_work_packages w JOIN projects p ON p.id=w.project_id
            WHERE w.is_active AND p.is_active AND p.purchase_enabled AND p.lifecycle_status NOT IN ('on_hold','closed')
            AND w.steps @> $1::jsonb ORDER BY p.project_number,p.id,w.code,w.id`,
        [JSON.stringify([{ number: 17, doer_id: actor.id }])])).rows;
    });
}

async function open(db: DB, token: string, project: string, pkg: string, write = false) {
    id(project);
    id(pkg);
    const actor = await context.actor(db, token);
    const caps = await context.access(db, actor, project, pkg);
    accessGuard(actor, caps, write);
    const record = await store.get(db, project, pkg);
    if (record && !record.is_active) throw missing();
    const source = await context.source(db, project, pkg);
    return { actor, caps, record, source };
}

async function view(db: DB, w: Awaited<ReturnType<typeof open>>) {
    const { actor, caps, record, source } = w;
    const ready = source.available && !source.blockers.length;
    const current = !!record && ready && sameSource(record.source_snapshot, source);
    const deliveries = current ? record.deliveries ?? [] : [];
    const completed = current && record.receipt.status === 'delivered_at_site';
    const expected = ready ? quantity(source.cleared_quantity) : BigInt(0);
    const total = completed ? expected : received(deliveries);
    const warranties = (await db.query(`SELECT file, uploaded_at, uploaded_by_id
        FROM purchase_site_warranty_files WHERE package_id=$1 ORDER BY uploaded_at, id`, [source.package_id])).rows;
    return {
        po: source.number, item: source.description, lr: source.lr_number, uom: source.uom,
        dispatch_date: source.dispatch_date, today: indiaDate(new Date()), blockers: source.blockers,
        version: record?.version ?? 0, dispatch_version: source.dispatch_version,
        expected: displayQuantity(expected), received: displayQuantity(total), remaining: displayQuantity(expected - total),
        deliveries, completed, legacy: completed && !deliveries.length,
        can_receive: ready && caps.write && caps.work && !completed && (!record || current),
        can_revise: ready && caps.write && caps.work && !!record && !current,
        can_upload_warranty: ready && caps.write && caps.work,
        can_open_engineer: completed && (await engineerAccess(db, actor, source.project_id, source.package_id)).read,
        warranties,
    };
}

export async function workspace(token: string, project: string, pkg: string) {
    return transaction(async db => view(db, await open(db, token, project, pkg)));
}

function taggedLocations(value: unknown, count: number, at: string) {
    if (!Array.isArray(value) || value.length !== count || count < 1 || count > 5)
        invalid('photos', 'Attach one to five photos with a location for each one');
    return value.map(raw => {
        const input = object(raw, ['latitude', 'longitude', 'accuracy', 'located_at']);
        const { latitude, longitude, accuracy } = input;
        if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
            typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
            typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy <= 0)
            invalid('photos', 'Each proof photo needs a valid device location');
        const located_at = instant(input.located_at, 'photos', true);
        if (Date.parse(located_at) > Date.parse(at) + 60_000)
            invalid('photos', 'The device location time is in the future. Check the device clock and retake the photo.');
        return { latitude, longitude, accuracy, located_at } satisfies PhotoLocation;
    });
}

export async function recordDelivery(token: string, project: string, pkg: string, raw: unknown, files: StageUpload[]) {
    const command = object(raw, ['version', 'dispatch_version', 'received_quantity', 'arrival_date',
        'packages_received', 'packages_condition', 'notes', 'gate_entry_ref', 'locations']);
    return transaction(async db => {
        const w = await open(db, token, project, pkg, true);
        const { actor, caps, record, source } = w;
        guard(source);
        if (version(command.version) !== (record?.version ?? 0) ||
            version(command.dispatch_version, 'dispatch_version', 1) !== source.dispatch_version) throw stale();
        can(record, actor, caps, 'record', source);

        const at = now();
        const prior = record?.deliveries ?? [];
        const amount = quantity(string(command.received_quantity, 'received_quantity', ''));
        const total = received(prior) + amount;
        const expected = quantity(source.cleared_quantity);
        if (total > expected) invalid('received_quantity', 'The quantity exceeds what remains to be received');
        const packages = command.packages_received ?? 0;
        if (typeof packages !== 'number' || !Number.isInteger(packages) || packages < 0 ||
            prior.reduce((count, entry) => count + entry.packages_received, packages) > 2_147_483_647)
            invalid('packages_received', 'Use a valid nonnegative number of packages');
        const arrival = string(command.arrival_date, 'arrival_date', '');
        if (!isoDate(arrival) || arrival < source.dispatch_date || arrival > indiaDate(new Date(at)))
            invalid('arrival_date', 'Use the actual arrival date on or after dispatch and no later than today');
        const condition = string(command.packages_condition, 'packages_condition', 'not_checked');
        const notes = string(command.notes, 'notes', '');
        const gate = string(command.gate_entry_ref, 'gate_entry_ref', '');
        const locations = taggedLocations(command.locations, files.length, at);
        const user = (await db.query('SELECT username FROM auth.users WHERE id=$1', [actor.id])).rows[0];
        const reason = total === expected ? 'Recorded full site delivery with geotagged proof' : 'Recorded partial site delivery with geotagged proof';
        const next = apply(record, actor, caps, {
            version: record?.version ?? 0, action: 'record', reason,
            receipt: {
                status: total === expected ? 'delivered_at_site' : 'in_transit',
                arrival_date: arrival, receiving_officer: user.username,
                packages_received: prior.reduce((count, entry) => count + entry.packages_received, packages),
                packages_condition: condition, transit_damage_notes: notes, gate_entry_ref: gate,
            },
        }, source, at, randomUUID());
        next.receipt.arrival_date = prior.reduce((latest, entry) => latest > entry.arrival_date ? latest : entry.arrival_date, arrival);
        if (files.some(file => !['image/jpeg', 'image/png'].includes(file.mime)))
            invalid('photos', 'Use JPEG or PNG photos for proof of delivery');
        for (const file of files) await inspectTechnical(file.name, file.mime, file.data);

        const photos = [];
        for (const [index, file] of files.entries())
            photos.push({ ...await saveStageEvidence(project, pkg, 'site-delivery-photo', file), ...locations[index] });
        next.deliveries = [...prior, {
            quantity: displayQuantity(amount), arrival_date: arrival, packages_received: packages,
            packages_condition: next.receipt.packages_condition, notes: next.receipt.transit_damage_notes,
            gate_entry_ref: next.receipt.gate_entry_ref, actor_id: actor.id, recorded_at: at, photos,
        }];
        const saved = await store.save(db, next);
        await store.event(db, record, saved, 'record', reason, actor.id);
        return view(db, { ...w, record: saved });
    });
}

export async function uploadWarranty(token: string, project: string, pkg: string, file: StageUpload) {
    return transaction(async db => {
        const w = await open(db, token, project, pkg, true);
        guard(w.source);
        const document = await saveStageEvidence(project, pkg, 'site-warranty', file);
        await db.query(`INSERT INTO purchase_site_warranty_files(id, package_id, file, uploaded_by_id)
            VALUES ($1,$2,$3,$4)`, [document.id, pkg, JSON.stringify(document), w.actor.id]);
        return view(db, w);
    });
}

export async function download(token: string, project: string, pkg: string, fileID: string, kind: 'photos' | 'warranty') {
    id(fileID);
    return transaction(async db => {
        const w = await open(db, token, project, pkg);
        let file: StageEvidence | undefined;
        if (kind === 'warranty') {
            file = (await db.query('SELECT file FROM purchase_site_warranty_files WHERE id=$1 AND package_id=$2', [fileID, pkg])).rows[0]?.file;
        } else if (w.record) {
            file = w.record.deliveries?.flatMap(delivery => delivery.photos).find(photo => photo.id === fileID) ??
                (await db.query(`SELECT photo AS file FROM purchase_site_receipts_events e
                    CROSS JOIN LATERAL jsonb_array_elements(e.after_snapshot->'deliveries') delivery
                    CROSS JOIN LATERAL jsonb_array_elements(delivery->'photos') photo
                    WHERE e.subject_id=$1 AND photo->>'id'=$2 LIMIT 1`, [w.record.id, fileID])).rows[0]?.file;
        }
        if (!file) throw new PurchaseError(404, 'Receipt evidence not found');
        return readStageEvidence(project, pkg, kind === 'warranty' ? 'site-warranty' : 'site-delivery-photo', file);
    });
}
