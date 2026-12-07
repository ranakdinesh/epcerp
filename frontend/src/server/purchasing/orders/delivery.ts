import type { DB } from '../../db';
import { indiaDate } from '../../personal-tasks/validation';
import { purchaseDelivery } from '../../../lib/purchase-delivery';
import { getByID } from './repository';
import type { Order } from './types';

export function orderDelivery(order: Order) {
    return purchaseDelivery(
        order.details.date, order.source_snapshot.delivery_days, order.details.delivery_months,
        order.details.delivery_from_po_date,
        order.released_at ? indiaDate(new Date(order.released_at)) : undefined,
    );
}

export async function releasedOrderDelivery(db: DB, project: string, orderID: string, version: number) {
    if (!orderID) return null;
    const order = await getByID(db, orderID);
    return order?.project_id === project && order.version === version && order.is_active && order.state === 'released'
        ? orderDelivery(order) : null;
}
