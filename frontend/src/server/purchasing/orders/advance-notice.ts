import 'server-only';
import { assignmentIdentities } from '../../auth/access';
import type { DB } from '../../db';
import { AppError } from '../../errors';
import { purchaseOrderAdvanceNotice } from '../../inbox/purchasing-notices';
import { project } from '../core/access';
import { projectAccess } from '../core/project-access';
import type { Order } from './types';

export async function notifyAccountsAtRelease(db: DB, order: Order, event: string, releasedBy: string) {
    if (!order.details.notify_accounts_on_release) return;
    const parent = await project(db, order.project_id);
    const link = `/dashboard?screen=purchase-advances&project=${order.project_id}&package=${order.package_id}`;
    const title = `PO released with agreed advance · ${order.number}`;
    const permissions = ['communication.inbox.read', 'accounts.purchase_advances.view', 'accounts.purchase_advances.read', 'accounts.purchase_advances.write'];
    for (const reviewer of await assignmentIdentities(db, [])) {
        if (reviewer.id === releasedBy || !permissions.every(permission => reviewer.allows(permission))) continue;
        try {
            await projectAccess(db, reviewer, parent, 'accounts.purchase_advances.read', false);
            if (!(await projectAccess(db, reviewer, parent, 'accounts.purchase_advances.write', true)).can_write) continue;
        } catch (error) {
            if (error instanceof AppError && error.status === 403) continue;
            throw error;
        }
        await purchaseOrderAdvanceNotice(db, event, reviewer.id, title, link);
    }
}
