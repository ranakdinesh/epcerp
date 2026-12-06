import { randomUUID } from 'node:crypto';
import type { DB } from '../../db';
import { quotationNotice } from '../../inbox/purchasing-notices';
import type { Attempt } from './types';
import type { Event } from './repository';
import { assignmentIdentity } from '../../auth/access';
import { workspace } from '../workspace/repository';

export async function purchaseReviewRecipients(db: DB, project: string, submitter: string) {
    const purchase = await workspace(db, project);
    const ids = new Set([submitter]);
    if (purchase.is_active && purchase.purchase_manager_id)
        ids.add(purchase.purchase_manager_id);
    const recipients: string[] = [];
    for (const id of ids) {
        const user = await assignmentIdentity(db, id);
        if (user?.active && user.allows('communication.inbox.read'))
            recipients.push(id);
    }
    return recipients;
}

export async function notify(db: DB, e: Event, a: Attempt, recipients: string[], label: string) {
    const submitted = e.action === 'submit';
    const scope = `project=${e.project_id}&bo=${e.bo_id}&group=${a.group_id}`;
    const reviewLink = `/dashboard?screen=quotation-approvals&${scope}&attempt=${a.id}`;
    const executiveLink = `/dashboard?screen=purchase-fms&step=PUR-04&${scope}`;
    const returned = a.state === 'rejected' && a.return_action
        ? `/dashboard?screen=purchase-fms&${scope}&${a.return_action === 'change_vendor' ? 'step=PUR-02&indentTab=vendors' : 'step=PUR-03&quote=' + encodeURIComponent(a.quote_key)}`
        : undefined;
    const link = submitted ? reviewLink : returned ?? executiveLink;
    const action = submitted ? 'Quotation shortlist submitted' : a.state === 'approved' ? 'Finance approved quotation' : 'Finance returned quotation';
    const title = [...`${action}: ${label} · ${a.group_name}`].slice(0, 300).join('');
    for (const recipient of recipients)
        await quotationNotice(db, e.id, recipient, title, link);
    if (submitted)
        await db.query("UPDATE purchase_quotation_work_tasks SET state='completed',updated_at=clock_timestamp(),updated_by_id=$3 WHERE bo_id=$1 AND group_id=$2 AND state<>'completed'", [e.bo_id, a.group_id, e.created_by_id]);
    else
        await db.query("UPDATE purchase_quotation_work_tasks SET state='completed',updated_at=clock_timestamp(),updated_by_id=$2 WHERE attempt_id=$1 AND state<>'completed'", [a.id, e.created_by_id]);
    const create = async (recipient: string, kind: string, state: string, title: string, link: string) => { await db.query('INSERT INTO purchase_quotation_work_tasks(id,project_id,bo_id,group_id,attempt_id,recipient_id,kind,state,title,link,created_by_id,updated_by_id)VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)', [randomUUID(), e.project_id, e.bo_id, a.group_id, a.id, recipient, kind, state, title, link, e.created_by_id]); };
    if (submitted) {
        for (const recipient of recipients)
            await create(recipient, 'finance', 'pending', 'Review quotation shortlist · ' + a.group_name, reviewLink);
        await create(a.submitted_by_id, 'executive', 'waiting', 'Waiting for Finance · ' + a.group_name, executiveLink);
    }
    else if (returned) {
        await db.query("UPDATE purchase_quotation_work_tasks SET state=$2,title=$3,link=$4,updated_at=clock_timestamp(),updated_by_id=$5 WHERE attempt_id=$1 AND kind='executive'", [a.id, a.return_action, 'Returned quotation · ' + a.group_name, returned, e.created_by_id]);
    }
}
