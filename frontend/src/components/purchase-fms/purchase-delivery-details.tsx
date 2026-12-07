import { deliveryTerm, type DeliverySchedule } from "@/lib/purchase-delivery";

export function PurchaseDeliveryDetails({ delivery }: { delivery?: DeliverySchedule | null }) {
    if (!delivery) return null;
    return <>
        <p><strong>Delivery term</strong> {deliveryTerm(delivery)}</p>
        {delivery.expected_date && <p><strong>Expected delivery</strong> <time dateTime={delivery.expected_date}>{delivery.expected_date}</time></p>}
    </>;
}
