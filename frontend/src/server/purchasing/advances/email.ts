import 'server-only';
import { randomUUID } from 'node:crypto';
import { userCapabilities } from '../../auth/access';
import { publicURL } from '../../auth/mail';
import { transaction, type DB } from '../../db';
import { mailReady, sendTransactionalEmail } from '../../email/brevo';
import { AppError } from '../../errors';
import { access } from './context';
import { advanceEmail } from './email-template';

export async function queueAdvanceEmails(db: DB, event: string) {
    await db.query(`INSERT INTO purchase_advance_emails(notice_id)
        SELECT id FROM communication_notices WHERE source_event_id=$1 AND notice_kind='purchase_advance'
        ON CONFLICT (notice_id) DO NOTHING`, [event]);
}

export async function deliverAdvanceEmail() {
    if (!mailReady()) return false;
    const origin = publicURL(), lease = randomUUID();
    const job = await transaction(async db => {
        // Bound retries to Brevo's idempotency window, including recovery after a worker stop.
        await db.query(`UPDATE purchase_advance_emails SET state='failed', finished_at=clock_timestamp(), lease_id=NULL, lease_until=NULL
            WHERE (state='pending' OR (state='sending' AND lease_until < clock_timestamp()))
            AND (attempts >= 5 OR first_attempt_at <= clock_timestamp() - interval '12 minutes')`);
        const claimed = (await db.query(`WITH candidate AS (
            SELECT notice_id FROM purchase_advance_emails
            WHERE ((state='pending' AND next_attempt_at <= clock_timestamp()) OR
                (state='sending' AND lease_until < clock_timestamp()))
            AND attempts < 5 AND (first_attempt_at IS NULL OR first_attempt_at > clock_timestamp() - interval '12 minutes')
            ORDER BY next_attempt_at, notice_id LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE purchase_advance_emails e SET state='sending', attempts=e.attempts+1,
            first_attempt_at=coalesce(first_attempt_at, clock_timestamp()), lease_id=$1,
            lease_until=clock_timestamp()+interval '60 seconds'
        FROM candidate WHERE e.notice_id=candidate.notice_id RETURNING e.notice_id`, [lease])).rows[0];
        if (!claimed) return null;
        const id: string = claimed.notice_id;
        await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('auth.administration',0))");
        const row = (await db.query(`SELECT n.recipient_id, n.link, n.decision_action, u.email, a.package_id, a.project_id,
                a.data->'payment'->>'disbursed_date' AS paid_date, a.data->'payment'->>'voucher_ref' AS voucher, a.data->>'amount' AS amount,
                a.data->'details'->>'request_no' AS request, a.source_snapshot->>'number' AS po,
                a.source_snapshot->>'currency' AS currency, p.project_number, p.name
            FROM communication_notices n
            JOIN auth.users u ON u.id=n.recipient_id AND u.is_active AND NOT u.must_change_password
            JOIN purchase_advances a ON a.id=n.decision_id AND a.project_id=n.project_id
                AND a.is_active AND a.version=n.source_version
                AND ((n.decision_action='submit' AND a.state='requested')
                    OR (n.decision_action='disburse' AND a.state='disbursed' AND a.data->>'submitted_by_id'=n.recipient_id::text))
                AND a.data->'details'->>'kind'='payment'
            JOIN projects p ON p.id=n.project_id AND p.is_active
            WHERE n.id=$1 AND n.notice_kind='purchase_advance'`, [id])).rows[0];
        if (!row?.email || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(row.email)) return { id, message: null };
        const user = await userCapabilities(db, row.recipient_id);
        const payment = row.decision_action === 'disburse' ? { date: row.paid_date, voucher: row.voucher } : undefined;
        if (!user || (!payment && !user.allows('communication.inbox.read'))) return { id, message: null };
        try {
            const scope = await access(db, user, row.project_id, row.package_id);
            if (!(payment ? scope.read : scope.review)) return { id, message: null };
        } catch (error) {
            if (error instanceof AppError && [403, 404, 422].includes(error.status)) return { id, message: null };
            throw error;
        }
        const link = new URL(row.link, origin);
        if (link.origin !== origin || link.pathname !== '/dashboard') return { id, message: null };
        return { id, recipient: row.email as string, message: advanceEmail({
            request: row.request, project: row.project_number + ' · ' + row.name, po: row.po,
            amount: row.amount, currency: row.currency, link: link.href, payment,
        }) };
    });
    if (!job) return false;

    let state: 'accepted' | 'pending' | 'cancelled' = job.message ? 'pending' : 'cancelled';
    let messageID = '';
    if (job.message) {
        try {
            const result = await sendTransactionalEmail(job.recipient, job.message, job.id);
            if (result.accepted) {
                state = 'accepted';
                messageID = result.messageID;
            }
        } catch {
            console.error('Advance email attempt failed');
        }
    }
    await transaction(db => db.query(`UPDATE purchase_advance_emails SET
        state=CASE WHEN $3='pending' AND attempts>=5 THEN 'failed' ELSE $3 END,
        finished_at=CASE WHEN $3<>'pending' OR attempts>=5 THEN clock_timestamp() ELSE NULL END,
        next_attempt_at=clock_timestamp()+interval '30 seconds'*attempts,
        lease_id=NULL, lease_until=NULL, provider_message_id=nullif($4,'')
        WHERE notice_id=$1 AND lease_id=$2 AND state='sending'`, [job.id, lease, state, messageID]));
    return true;
}

const runtime = globalThis as typeof globalThis & { advanceEmailTimer?: ReturnType<typeof setInterval> };
export function startAdvanceEmail() {
    if (runtime.advanceEmailTimer || !mailReady()) return;
    let busy = false;
    runtime.advanceEmailTimer = setInterval(async () => {
        if (busy) return;
        busy = true;
        try { await deliverAdvanceEmail(); } catch { console.error('Advance email worker unavailable'); } finally { busy = false; }
    }, 10000);
    runtime.advanceEmailTimer.unref();
}
