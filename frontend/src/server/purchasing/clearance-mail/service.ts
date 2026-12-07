import 'server-only';
import { randomUUID } from 'node:crypto';
import { transaction, type DB } from '../../db';
import { mailReady, mailSender, sendTransactionalEmail } from '../../email/brevo';
import { indiaDate } from '../../personal-tasks/validation';
import * as access from '../client-clearance/context';
import { accessGuard } from '../client-clearance/policy';
import { readStageEvidence } from '../core/stage-evidence';
import { invalid, isoDate, PurchaseError, string, version } from '../core/validation';
import { text, sameSource } from '../orders/policy';
import * as quality from '../quality/context';
import { readiness } from '../quality/policy';
import { store } from '../quality/repository';
import { id } from '../sourcing/values';
import { address, draft, fingerprint, formatEmail } from './message';
import { currentMail } from './repository';

const maximumAttachmentBytes = 8 * 1024 * 1024;

async function open(db: DB, token: string, project: string, pkg: string, write = false) {
    id(project);
    id(pkg);
    const actor = await access.actor(db, token);
    const caps = await access.access(db, actor, project, pkg);
    accessGuard(actor, caps, write);

    const record = await store.get(db, project, pkg);
    const source = await quality.source(db, project, pkg);
    const today = indiaDate(new Date());
    const ready = !!record?.is_active && sameSource(record.source_snapshot, source) &&
        source.available && !source.blockers.length && readiness(record, source, today).ready;
    const mail = ready ? await currentMail(db, record.id, record.version) : null;
    const files = ready ? record.supporting_documents?.files ?? [] : [];
    const inFlight = mail?.state === 'sending' && mail.in_flight;
    const needsCheck = mail?.state === 'unconfirmed' || mail?.state === 'sending' && !mail.in_flight;
    const canRecord = ready && caps.write && caps.work && mail?.state !== 'sent' && !inFlight;
    const sendProblem = !mailReady() ? 'ERP email delivery is currently disabled.'
        : !files.length ? 'ERP sending requires supporting files. Record a manually sent email for this package.'
        : files.reduce((size, file) => size + file.bytes, 0) > maximumAttachmentBytes ? 'The supporting documents exceed the 8 MB ERP limit. Send them manually.'
        : needsCheck ? 'Check whether the earlier email reached the client before recording a manual send.'
        : '';
    return { actor, record, source, today, ready, mail, files, canRecord, sendProblem, needsCheck, inFlight };
}

type Open = Awaited<ReturnType<typeof open>>;

async function workspaceView(db: DB, project: string, w: Open) {
    const { name, project_number } = (await db.query('SELECT name, project_number FROM projects WHERE id=$1', [project])).rows[0];
    const { source, record, files, mail } = w;
    return {
        version: record?.version ?? 0,
        ready: w.ready, can_record: w.canRecord, can_send: w.canRecord && !w.sendProblem,
        send_problem: w.sendProblem, needs_check: !!w.needsCheck, in_flight: w.inFlight, today: w.today,
        po: source.number, item: source.description, issued_date: source.issue_date,
        files: files.map(({ id, name }) => ({ id, name })), mail,
        defaults: {
            subject: `Dispatch clearance request · PO ${source.number} · IRN ${source.irn_number}`,
            body: `Dear Client Team,\n\nPlease review the supporting documents for the materials below and issue dispatch clearance.\n\nProject: ${project_number} · ${name}\nPurchase order: ${source.number}\nSupplier: ${source.supplier_name}\nItem: ${source.description}\nCleared quantity: ${source.cleared_quantity} ${source.uom}\nIR: ${source.ir_number}\nIRN: ${source.irn_number}\n\nRegards,\nPurchasing Team\nVishal Technopower`,
        },
    };
}

export async function workspace(token: string, project: string, pkg: string) {
    return transaction(async db => workspaceView(db, project, await open(db, token, project, pkg)));
}

function readyToRecord(w: Open, raw: Record<string, unknown>) {
    if (!w.ready || !w.record) invalid('source', 'Mark the current supporting documents Done first');
    if (version(raw.version, 'version', 1) !== w.record.version)
        throw new PurchaseError(409, 'Supporting documents changed. Reload and review the current email.');
    if (!w.canRecord) throw new PurchaseError(409, 'This email is already recorded or is being sent');
    return w.record;
}

const messageFields = (raw: Record<string, unknown>) => ({
    recipient: address(string(raw.recipient, 'recipient')),
    ...draft(string(raw.subject, 'subject'), string(raw.body, 'body')),
});

function previewMessage(w: Open, raw: Record<string, unknown>) {
    const record = readyToRecord(w, raw);
    const { recipient, subject, body } = messageFields(raw);
    const message = formatEmail(subject, body);
    const sender = mailSender();
    const previewID = fingerprint([record.id, record.version, sender, recipient, message, w.files]);
    return { record, sender, recipient, subject, body, message, previewID };
}

export async function preview(token: string, project: string, pkg: string, raw: Record<string, unknown>) {
    return transaction(async db => {
        const w = await open(db, token, project, pkg, true);
        const { sender, recipient, message, previewID } = previewMessage(w, raw);
        return { id: previewID, sender, recipient, subject: message.subject, html: message.htmlContent,
            files: w.files.map(({ id, name }) => ({ id, name })) };
    });
}

export async function send(token: string, project: string, pkg: string, raw: Record<string, unknown>) {
    const job = await transaction(async db => {
        const w = await open(db, token, project, pkg, true);
        const { record, recipient, subject, body, message, previewID } = previewMessage(w, raw);
        if (w.sendProblem) invalid('email', w.sendProblem);
        if (raw.preview !== previewID) throw new PurchaseError(409, 'Review the current email preview before sending');
        const attachment = await Promise.all(w.files.map(async file => ({
            name: file.name,
            content: (await readStageEvidence(project, pkg, 'dispatch-support', file)).data.toString('base64'),
        })));
        const attempt = randomUUID();
        await db.query(`INSERT INTO purchase_dispatch_clearance_mail
            (id, quality_id, quality_version, method, state, recipient, subject, body, attachments, recorded_by)
            VALUES ($1,$2,$3,'erp','sending',$4,$5,$6,$7,$8)`,
        [attempt, record.id, record.version, recipient, subject, body, JSON.stringify(w.files), w.actor.id]);
        return { attempt, recipient, message: { ...message, attachment } };
    });

    let state: 'sent' | 'rejected' | 'unconfirmed' = 'unconfirmed';
    let reference = '';
    try {
        const response = await sendTransactionalEmail(job.recipient, job.message, job.attempt);
        if (response.accepted) {
            state = 'sent';
            reference = response.messageID;
        } else if (response.status >= 400 && response.status < 500 && response.status !== 408) {
            state = 'rejected';
        }
    } catch {
        // Transport timeouts can occur after acceptance. Require reconciliation before another send.
    }
    await transaction(db => db.query(`UPDATE purchase_dispatch_clearance_mail SET state=$2, reference=$3,
        completed_at=CASE WHEN $2='sent' THEN clock_timestamp() ELSE NULL END,
        sent_date=CASE WHEN $2='sent' THEN (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date ELSE NULL END
        WHERE id=$1 AND state='sending'`, [job.attempt, state, reference]));
    return workspace(token, project, pkg);
}

export async function recordManual(token: string, project: string, pkg: string, raw: Record<string, unknown>) {
    return transaction(async db => {
        const w = await open(db, token, project, pkg, true);
        const record = readyToRecord(w, raw);
        const recipient = address(string(raw.recipient, 'recipient'));
        const { subject } = draft(string(raw.subject, 'subject'), 'Sent outside ERP');
        const date = string(raw.sent_date, 'sent_date');
        if (!isoDate(date) || date < w.source.issue_date || date > w.today)
            invalid('sent_date', 'Enter the actual send date from the IRN issue date through today');
        const reference = text('reference', string(raw.reference, 'reference', ''), 1000, false);
        if (w.needsCheck) {
            if (raw.confirmed !== true || !reference)
                invalid('reference', 'Confirm that the email was sent and provide a sent-message reference');
            await db.query("UPDATE purchase_dispatch_clearance_mail SET state='reconciled' WHERE id=$1", [w.mail!.id]);
        }
        await db.query(`INSERT INTO purchase_dispatch_clearance_mail
            (id, quality_id, quality_version, method, state, recipient, subject, sent_date, reference, recorded_by)
            VALUES ($1,$2,$3,'manual','sent',$4,$5,$6,$7,$8)`,
        [randomUUID(), record.id, record.version, recipient, subject, date, reference, w.actor.id]);
        return workspaceView(db, project, { ...w, mail: await currentMail(db, record.id, record.version), canRecord: false,
            needsCheck: false, inFlight: false });
    });
}

export async function download(token: string, project: string, pkg: string, fileID: string) {
    id(fileID);
    return transaction(async db => {
        const w = await open(db, token, project, pkg);
        const file = w.files.find(file => file.id === fileID);
        if (!file) throw new PurchaseError(404, 'Current supporting document not found');
        return readStageEvidence(project, pkg, 'dispatch-support', file);
    });
}
