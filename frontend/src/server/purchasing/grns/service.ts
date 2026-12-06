import 'server-only';
import { transaction, type DB } from '../../db';
import type { Actor } from '../core/access';
import { project } from '../core/access';
import { PurchaseError } from '../core/validation';
import { id } from '../sourcing/values';
import { scoped } from '../sourcing/context';
import { accessGuard, missing } from './policy';
import * as context from './context';
import { store } from './repository';

export async function workspaceBound(db: DB, a: Actor, p: string, pkg: string) {
    const caps = await context.access(db, a, p, pkg);
    accessGuard(a, caps, false);
    const record = await store.get(db, p, pkg);
    if (!record?.is_active) throw missing();
    const history = (await store.history(db, record.id)).map(({ subject_id, ...event }) => ({ ...event, grn_id: subject_id }));
    return { record, source: record.source_snapshot, actions: [], history, task_only: !caps.scoped };
}

export async function workspace(token: string, p: string, pkg: string) {
    return transaction(async db => {
        id(p);
        id(pkg);
        return workspaceBound(db, await context.actor(db, token), p, pkg);
    });
}

export async function archive(token: string, p: string) {
    return transaction(async db => {
        id(p);
        const actor = await context.actor(db, token);
        await project(db, p, true);
        const scope = await scoped(db, actor, p, 'projects.purchase_grns.read', false);
        return (await db.query(`SELECT g.package_id, w.code, w.description, g.status,
            g.data->'grn'->>'grn_number' AS grn_number, g.data->'grn'->>'grn_date' AS grn_date
            FROM purchase_grns g JOIN purchase_work_packages w ON w.id=g.package_id
                AND w.project_id=g.project_id AND w.is_active
            WHERE g.project_id=$1 AND g.is_active AND
                ($2::boolean OR ($3::boolean AND w.steps->17->>'doer_id'=$4)
                 OR ($5::boolean AND w.steps->17->>'state'='blocked' AND w.steps->17->>'blocked_resolver_id'=$4))
            ORDER BY g.updated_at DESC,g.id`, [p, scope, actor.allows('projects.purchase_workflow.execute'),
            actor.id, actor.allows('projects.purchase_workflow.resolve')])).rows;
    });
}

export async function execute(token: string, _project: string, _package: string, _raw: Record<string, unknown>): Promise<never> {
    await transaction(db => context.actor(db, token));
    throw new PurchaseError(410, 'GRN records are archived and read-only');
}
