import { transaction } from '../../db';
import { PurchaseError, invalid } from '../core/validation';
import { projectAccess } from '../core/project-access';
import { actor, actions } from './access';
import { id, command } from './validation';
import { source } from './source';
import { missing, difference, evaluate } from './policy';
import { forbidden } from './service';
import * as repo from './repository';
export async function preview(token: string, p: string, b: string, key: string) {
    return transaction(async (db) => {
        const a = await actor(db, token);
        id(p);
        id(b);
        command({ quote_key: key, reason: 'Preview' }, 'submit');
        const { caps } = await actions(db, a, p);
        if (!caps.read || !caps.review_read)
            throw forbidden();
        const s = await source(db, p, b), q = s.quotes.find(q => q.key === key);
        if (!q)
            throw missing();
        if (!q.eligible)
            invalid('quote_key', 'Quotation is not eligible');
        const alloc = new Map(s.budget?.currency === s.currency ? s.budget.allocations.filter(v => v.bo_id === b).map(v => [v.line_id, v.amount]) : []);
        const lines = q.lines.map(l => {
            const budget = alloc.get(l.line_id) ?? null;
            const quoted = l.quoted || null;
            const diff = budget !== null && quoted !== null ? difference(quoted, budget) : null;
            return { line_id: l.line_id, item: l.item, quantity: l.quantity, budget, quoted, difference: diff !== null && !diff.startsWith('-') ? '+' + diff : diff };
        });
        const message = q.lines.every(l => l.quoted === '')
            ? 'The vendor quoted one total for the group. Item-level price differences are unavailable.'
            : alloc.size
                ? 'Difference = quotation minus approved item budget; + over budget, − below budget.'
                : 'No approved item budget in the project currency; ask Finance to approve allocations.';
        return { quote_key: key, currency: s.currency, total: q.total, budget_revision: alloc.size ? s.budget!.revision : null, lines, message };
    });
}
export async function queue(token: string, offset = 0) {
    return transaction(async (db) => {
        const a = await actor(db, token);
        if (!a.allows('accounts.quotation_approvals.view') || !a.allows('accounts.quotation_approvals.read'))
            throw forbidden();
        if (!Number.isInteger(offset) || offset < 0 || offset > 1000000)
            invalid('offset', 'Offset must be between 0 and 1000000');
        const candidates = (await db.query('SELECT project_id,bo_id FROM quotation_approval_sets WHERE is_active AND EXISTS (SELECT 1 FROM projects p WHERE p.id=quotation_approval_sets.project_id AND p.is_active) ORDER BY bo_id LIMIT 50 OFFSET $1', [offset])).rows, rows = [];
        for (const v of candidates) {
            let access;
            try {
                access = await actions(db, a, v.project_id);
            }
            catch (e) {
                if (e instanceof PurchaseError && [403, 404].includes(e.status))
                    continue;
                throw e;
            }
            if (!access.caps.review_read)
                continue;
            const r = await repo.get(db, v.project_id, v.bo_id);
            if (!r?.is_active)
                continue;
            const latest = new Map(r.attempts.map(a => [a.group_id, a.id]));
            for (const attempt of r.attempts)
                if (latest.get(attempt.group_id) === attempt.id)
                    rows.push({ project_id: r.project_id, project_name: access.project.name, project_number: access.project.project_number, bo_id: r.bo_id, version: r.version, updated_at: r.updated_at, attempt_id: attempt.id, group_id: attempt.group_id, group_name: attempt.group_name, state: attempt.state, amount: attempt.total, currency: attempt.currency, submitted_at: attempt.submitted_at });
        }
        return { rows, next_offset: candidates.length === 50 && offset <= 999950 ? offset + 50 : null };
    });
}
export async function projectStatus(token: string, p: string) { return transaction(async (db) => { const a = await actor(db, token); id(p); const { caps, project } = await actions(db, a, p); if (!caps.read) {
    if (!a.allows('projects.master.read'))
        throw forbidden();
    await projectAccess(db, a, project, 'projects.master.read', false);
} const rows = []; for (const v of (await db.query('SELECT bo_id FROM quotation_approval_sets WHERE project_id=$1 AND is_active ORDER BY bo_id', [p])).rows) {
    const r = (await repo.get(db, p, v.bo_id))!, s = await source(db, p, v.bo_id), { latest } = evaluate(r.attempts, s);
    for (const g of s.groups) {
        const row = latest.get(g.id);
        if (row)
            rows.push({ bo_id: v.bo_id, group_id: g.id, name: g.name, state: row.effective_state, message: row.message ?? '', return_action: row.return_action ?? '' });
    }
} return rows; }); }
