import { indiaDate } from '../../personal-tasks/validation';
import type { PurchaseSchedule } from './plan';

export type FinishMilestone = {
    planned_finish: string | null;
    actual_finish: string | null;
    delay_ms: number | null;
    status: 'in_progress' | 'overdue' | 'on_time' | 'late' | 'completed' | 'unrecorded';
};

export type PurchaseTat = {
    purchasing: FinishMilestone;
    project: FinishMilestone;
};

type Timing = {
    planned: string | null;
    actual: string | null;
    completionKnown: boolean;
    end: number;
    due: number;
};

function milestone({planned, actual, completionKnown, end, due}: Timing): FinishMilestone {
    const delay = planned && (!completionKnown || actual) ? Math.max(0, end - due) : null;
    return {
        planned_finish: planned,
        actual_finish: actual,
        delay_ms: delay,
        status: completionKnown
            ? !actual ? 'unrecorded' : delay === null ? 'completed' : delay > 0 ? 'late' : 'on_time'
            : delay && delay > 0 ? 'overdue' : 'in_progress',
    };
}

const dayStart = (date: string | null) => Date.parse(date ? date + 'T00:00:00Z' : '');

export function buildPurchaseTat({
    schedule, completedAt, plannedProjectFinish, actualProjectFinish, projectClosed, asOf,
}: {
    schedule: PurchaseSchedule | null;
    completedAt: ReadonlyMap<number, string | null>;
    plannedProjectFinish: string | null;
    actualProjectFinish: string | null;
    projectClosed: boolean;
    asOf: Date;
}): PurchaseTat {
    const purchasePlan = schedule?.planned_purchase_finish ?? null;
    const purchaseFinish = completedAt.get(20) ?? null;
    const projectDay = indiaDate(asOf);
    return {
        purchasing: milestone({
            planned: purchasePlan,
            actual: purchaseFinish,
            completionKnown: completedAt.has(20),
            end: purchaseFinish ? Date.parse(purchaseFinish) : asOf.getTime(),
            due: Date.parse(purchasePlan ?? ''),
        }),
        // Project completion has day precision. The project is on time through its entire planned finish day.
        project: milestone({
            planned: plannedProjectFinish,
            actual: actualProjectFinish,
            completionKnown: projectClosed || !!actualProjectFinish,
            end: dayStart(actualProjectFinish ?? projectDay),
            due: dayStart(plannedProjectFinish),
        }),
    };
}
