const day = 86_400_000;

export function dispatchTimeline(startDate: string, today: string, dispatchedDate?: string) {
    const dateValue = (date: string) => Date.parse(date + 'T00:00:00Z');
    const start = dateValue(startDate);
    const due = start + 7 * day;
    const end = dateValue(dispatchedDate || today);
    return {
        start_date: startDate,
        due_date: new Date(due).toISOString().slice(0, 10),
        days_elapsed: Math.max(0, (end - start) / day),
        days_remaining: Math.max(0, (due - end) / day),
        days_late: Math.max(0, (end - due) / day),
        status: dispatchedDate ? 'done' as const : end > due ? 'overdue' as const : 'pending' as const,
    };
}
