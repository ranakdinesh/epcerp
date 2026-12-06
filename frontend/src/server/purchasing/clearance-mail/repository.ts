import type { DB } from '../../db';

export type MailRecord = {
    id: string;
    method: 'manual' | 'erp' | 'legacy';
    state: 'sending' | 'sent' | 'rejected' | 'unconfirmed' | 'reconciled';
    recipient: string;
    subject: string;
    body: string;
    sent_date: string | null;
    reference: string;
    in_flight: boolean;
};

export async function currentMail(db: DB, qualityID: string, version: number) {
    return (await db.query<MailRecord>(`SELECT id, method, state, recipient, subject, body,
        sent_date::text, reference, started_at > clock_timestamp() - interval '2 minutes' AS in_flight
        FROM purchase_dispatch_clearance_mail WHERE quality_id=$1 AND quality_version=$2
        AND state <> 'reconciled' ORDER BY started_at DESC, id DESC LIMIT 1`, [qualityID, version])).rows[0] ?? null;
}
