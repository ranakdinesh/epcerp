import type { DB } from '../../db';
import { project } from '../../purchasing/core/access';
import type { Approved } from './types';
import { add, format, money } from './money';
export type ApprovedSource = {
    revision: number;
    currency: string;
    decision_id: string;
    purchase_total: string | null;
    allocations: {
        bo_id: string;
        line_id: string;
        amount: string;
    }[];
};
// Call within the consuming transaction. Draft revisions do not replace the
// approved baseline; the shared project lock protects the decision and its notice.
export async function effectiveApproved(db: DB, target: string): Promise<ApprovedSource | null> {
    await project(db, target, true);
    const row = (await db.query('SELECT is_active,approved_snapshot FROM project_budgets WHERE project_id=$1', [target])).rows[0], a: Approved | null = row?.is_active ? row.approved_snapshot : null;
    if (!a) return null;
    const roots = a.data.heads.filter(head => head.is_active && head.kind === 'purchase' && head.parent_id === null);
    const purchaseTotal = roots.length ? format(roots.reduce((sum, head) => add(sum, money(head.amount)), BigInt(0))) : null;
    return {
        revision: a.revision, currency: a.data.currency, decision_id: a.decision_id, purchase_total: purchaseTotal, allocations: a.data.allocations.filter(a => a.is_active).map(a => ({ bo_id: a.bo_id, line_id: a.line_id, amount: a.amount }))
    };
}
