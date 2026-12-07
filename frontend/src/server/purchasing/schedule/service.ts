import 'server-only';
import { transaction, type DB } from '../../db';
import { timeSQL, timestamp } from '../../inbox/repository';
import { source as progressSource } from '../progress/source';
import { vendorSelectionCompletedAt } from '../type-indents/service';
import { tenderAwardPending } from '../core/tender-award';
import { buildPurchaseTat } from './tat';
import { purchaseActuals } from './actuals';
import { lower } from '../../tenders/intake/receipts';
import { correct } from '../../projects/access';
import { get, recordMetadataChange, type Project } from '../../projects/repository';
import { calculate, date, validate } from '../../projects/schedule';
import { invalid, text, version, ProjectError } from '../../projects/validation';
import { actor, forbidden, open, readable, type Actor } from '../core/access';
import { uuid } from '../core/validation';
import { workspace } from '../workspace/repository';
import { buildPurchaseSchedule, calendarDay, maxCommittedDays } from './plan';

function canEdit(user: Actor, project: Project) {
    return user.allows('projects.master.read') && correct(user, project) && open(project) && project.purchase_enabled;
}

async function result(db: DB, user: Actor, project: Project) {
    const schedule = buildPurchaseSchedule(project.loa_date, project.planned_completion_date);
    const { completedAt } = await progressSource(db, project.id, true);
    const dates = (await db.query<{ enabled_at: string | null; awarded_at: string | null }>(`
        SELECT (
            SELECT after_snapshot->>'UpdatedAt'
            FROM project_metadata_changes
            WHERE project_id=$1 AND before_snapshot->>'PurchaseEnabled'='false'
              AND after_snapshot->>'PurchaseEnabled'='true'
            ORDER BY project_version LIMIT 1
        ) AS enabled_at, (
            SELECT ${timeSQL('max(c.updated_at)')}
            FROM tender.bid_costings c JOIN tender.bidding_authorizations a
                ON a.draft_id=c.draft_id AND a.project_id=c.project_id
            WHERE c.project_id=$1 AND c.status='awarded'
        ) AS awarded_at
    `, [project.id])).rows[0];
    const enabled = project.purchase_enabled ? dates.enabled_at ?? project.created_at : null;
    const award = { pending: await tenderAwardPending(db, project.id), recorded_at: timestamp(dates.awarded_at) };
    if (award.pending) award.recorded_at = null;
    if (completedAt.has(1)) {
        const selection = await vendorSelectionCompletedAt(db, project.id);
        if (selection) completedAt.set(0, selection);
    }
    const asOf = new Date();
    return {
        loa_date: project.loa_date,
        planned_completion_date: project.planned_completion_date,
        version: project.version,
        can_edit: canEdit(user, project),
        schedule,
        actuals: purchaseActuals(completedAt, enabled, award, schedule, asOf),
        tat: buildPurchaseTat({
            schedule, completedAt, asOf,
            plannedProjectFinish: project.planned_completion_date || null,
            actualProjectFinish: project.actual_end_date || null,
            projectClosed: project.lifecycle_status === 'closed',
        }),
    };
}

async function read(db: DB, user: Actor, target: string, lock = false) {
    const project = await get(db, uuid(target), lock);
    if (!project.is_active || !readable(user, project, await workspace(db, project.id))) throw forbidden();
    return project;
}

export async function view(token: string, target: string) {
    return transaction(async db => {
        const user = await actor(db, token);
        return result(db, user, await read(db, user, target, true));
    });
}

export async function save(token: string, target: string, input: Record<string, unknown>) {
    const loaDate = text(input.loa_date, 'loa_date', 10, true);
    const projectFinish = text(input.planned_completion_date, 'planned_completion_date', 10, true);
    const reason = text(input.reason, 'reason', 2_000, true);
    const expected = version(input.expected_version);
    const days = (date(projectFinish, 'planned_completion_date') - date(loaDate, 'loa_date')) / calendarDay + 1;
    if (days < 1 || days > maxCommittedDays)
        invalid('planned_completion_date', 'Choose a completion date on or after the LOA date and within 100 years');
    return transaction(async db => {
        const user = await actor(db, token);
        await db.query('SELECT pg_advisory_xact_lock_shared(70623124)');
        const before = await read(db, user, target, true);
        if (!canEdit(user, before)) throw forbidden();
        if (before.version !== expected) throw new ProjectError(409, 'Project dates changed. Reload the schedule before saving.');
        if (loaDate === before.loa_date && projectFinish === before.planned_completion_date) return result(db, user, before);
        if (before.planned_start_date && projectFinish < before.planned_start_date)
            invalid('planned_completion_date', 'Planned project finish must be on or after the existing planned start');
        if (before.site_handover_date && projectFinish > before.site_handover_date)
            invalid('planned_completion_date', 'Planned project finish must be on or before the recorded site handover');
        const candidate = validate({ ...before, loa_date: loaDate, planned_completion_date: projectFinish }, 'draft');
        const schedule = projectFinish !== before.planned_completion_date || before.schedule_start_basis === 'loa_date'
            ? await calculate(db, candidate) : before;
        await db.query(`UPDATE projects
            SET loa_date=$2, planned_completion_date=$3, planned_duration_days=$4, safety_buffer_days=$5,
                schedule_calculation=$6, version=version+1, updated_at=clock_timestamp(), updated_by_id=$7
            WHERE id=$1`, [
            before.id, loaDate, projectFinish, schedule.planned_duration_days || null, schedule.safety_buffer_days || null,
            schedule.schedule_calculation, user.id,
        ]);
        const saved = await get(db, before.id);
        await recordMetadataChange(db, before, saved, lower, reason, user.id);
        return result(db, user, saved);
    });
}
