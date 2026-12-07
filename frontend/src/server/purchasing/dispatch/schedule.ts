import { dispatchTimeline } from './timeline';

export const dispatchStep = 16;
export const clockTime = (time: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);

type SchedulePoint = { date: string; time?: string | null };
export type DispatchComparison = {
    planned_date: string;
    planned_time: string;
    actual_date: string;
    actual_time: string;
    status: 'unplanned' | 'pending' | 'overdue' | 'on_time' | 'late';
};

export function compareDispatch(
    plan: SchedulePoint | undefined,
    clearanceDay: string,
    actual: SchedulePoint | undefined,
    today: SchedulePoint,
): DispatchComparison {
    const plannedDate = plan?.date || (clearanceDay ? dispatchTimeline(clearanceDay, today.date).due_date : '');
    const plannedTime = plan?.date ? plan.time ?? '' : '';
    const observed = actual ?? today;
    const late = observed.date > plannedDate ||
        observed.date === plannedDate && !!plannedTime && !!observed.time && observed.time > plannedTime;
    return {
        planned_date: plannedDate,
        planned_time: plannedTime,
        actual_date: actual?.date ?? '',
        actual_time: actual?.time ?? '',
        status: !plannedDate ? 'unplanned' : actual ? (late ? 'late' : 'on_time') : (late ? 'overdue' : 'pending'),
    };
}

export const dispatchDelayed = (comparison: DispatchComparison) =>
    comparison.status === 'late' || comparison.status === 'overdue';
