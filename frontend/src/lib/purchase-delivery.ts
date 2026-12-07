export type DeliverySchedule = {
    quantity: number;
    unit: 'calendar days' | 'calendar months';
    basis: 'PO date' | 'PO release';
    expected_date: string | null;
};

function calendarDate(date: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const native = new Date(date + 'T00:00:00Z');
    return Number.isFinite(native.valueOf()) && native.toISOString().slice(0, 10) === date ? native : null;
}

export function purchaseDelivery(
    date: string, days: number, months?: string, fromPODate = false, releaseDate?: string,
): DeliverySchedule | null {
    const inMonths = months !== undefined && months !== '';
    const quantity = inMonths ? Number(months) : days;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > (inMonths ? 120 : 3650)) return null;
    const basis = inMonths || fromPODate ? 'PO date' : 'PO release';
    const anchor = calendarDate(basis === 'PO date' ? date : releaseDate ?? '');
    let expected: string | null = null;
    if (anchor) {
        if (inMonths) {
            const day = anchor.getUTCDate();
            anchor.setUTCDate(1);
            anchor.setUTCMonth(anchor.getUTCMonth() + quantity + 1, 0);
            anchor.setUTCDate(Math.min(day, anchor.getUTCDate()));
        } else {
            anchor.setUTCDate(anchor.getUTCDate() + quantity);
        }
        expected = anchor.toISOString().split('T')[0];
    }
    return { quantity, unit: inMonths ? 'calendar months' : 'calendar days', basis, expected_date: expected };
}

export function deliveryTerm(delivery: DeliverySchedule) {
    const unit = delivery.quantity === 1 ? delivery.unit.slice(0, -1) : delivery.unit;
    return `${delivery.quantity} ${unit} from ${delivery.basis}`;
}
