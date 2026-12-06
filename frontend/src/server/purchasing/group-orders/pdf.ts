import 'server-only';
import { createPDF } from '../documents/pdf';
import type { Order } from '../orders/types';

export type GroupOrderContent = {
    project: string;
    projectNumber: string;
    group: string;
    client: string;
    vendor: string;
    vendorAddress: string;
    vendorContact: string;
    vendorPhone: string;
    vendorEmail: string;
    vendorTaxReference: string;
    vendorRegistration?: string;
    quotation: string;
    financeApprovedDate: string;
    currency: string;
    total: string;
    deliveryDays: number;
    deliveryTerms: string;
    paymentTerms: string;
    items: {
        description: string;
        sku: string;
        manufacturer?: string;
        quantity: string;
        uom: string;
        warranty: string;
    }[];
};

export async function renderGroupOrder(order: GroupOrderContent, saved?: Order) {
    const project = order.projectNumber + ' · ' + order.project;
    const issued = saved?.state === 'released';
    const title = issued ? 'Purchase order' : 'Draft purchase order';
    return createPDF({
        title,
        subtitle: saved?.details.issuer_name ?? 'Vishal Technopower Private Limited',
        stamp: issued ? saved.number : saved ? 'Draft revision ' + saved.draft_revision : 'For internal review only',
        footer: order.projectNumber + ' | ' + (issued ? saved.number : title),
    }, report => {
        if (saved) {
            const d = saved.details;
            report.paragraph([d.issuer_address, d.issuer_tax_reference && 'GSTIN ' + d.issuer_tax_reference,
                d.issuer_registration && 'Registration ' + d.issuer_registration, d.issuer_email].filter(Boolean).join('\n'));
        }
        report.heading('Supplier');
        report.paragraph(order.vendor, true);
        if (order.vendorAddress) report.paragraph(order.vendorAddress);
        const contacts = [order.vendorContact, order.vendorEmail, order.vendorPhone].filter(Boolean);
        if (contacts.length) report.paragraph(contacts.join(' · '));
        if (order.vendorTaxReference) report.paragraph('GSTIN ' + order.vendorTaxReference);
        if (order.vendorRegistration) report.paragraph('Vendor registration ' + order.vendorRegistration);

        report.heading('Order details');
        report.paragraph(project, true);
        if (order.group) report.paragraph(order.group);
        if (saved) {
            report.paragraph('PO date ' + saved.details.date);
            report.paragraph('LOI ' + saved.source_snapshot.loi_reference);
            const approval = saved.client_approval.decision;
            if (issued && approval)
                report.paragraph('Client PO sign-off ' + approval.reference + ' · ' + approval.date);
            report.heading('Billing and delivery addresses');
            report.paragraph('Bill to\n' + saved.details.bill_to);
            report.paragraph('Deliver to\n' + saved.details.delivery_address);
        }
        if (order.client) report.paragraph('Client ' + order.client);
        if (order.quotation) report.paragraph('Vendor quotation ' + order.quotation);
        if (order.financeApprovedDate) report.paragraph('Finance approval date ' + order.financeApprovedDate);

        report.heading('Scope of supply');
        report.table([
            { title: 'Item / SKU', width: 280 },
            { title: 'Quantity', width: 55 },
            { title: 'UOM', width: 55 },
            { title: 'Warranty / guarantee', width: 125 },
        ], order.items.map(item => [
            [item.description, item.sku, item.manufacturer].filter(Boolean).join('\n'),
            item.quantity,
            item.uom,
            item.warranty,
        ]));
        report.paragraph('All-inclusive order total  ' + order.currency + ' ' + order.total, true, 12);
        const technical = saved?.source_snapshot.group_scope?.items;
        if (technical?.length) {
            report.heading('Approved technical references');
            for (const item of technical)
                report.paragraph([item.sku, item.technical.reference, item.technical.approval_date].filter(Boolean).join(' · '));
        }

        report.heading('Delivery and payment');
        if (order.deliveryDays > 0) report.paragraph('Quoted delivery lead time ' + order.deliveryDays + ' days');
        if (order.deliveryTerms) report.paragraph(order.deliveryTerms);
        if (order.paymentTerms) report.paragraph(order.paymentTerms);
    });
}

export function renderSaved(order: Order) {
    const source = order.source_snapshot;
    const supplier = source.supplier;
    return renderGroupOrder({
        project: source.project_name,
        projectNumber: source.group_scope?.project_number ?? '',
        group: source.group_scope?.group_name ?? '',
        client: '',
        vendor: supplier.name,
        vendorAddress: supplier.address,
        vendorContact: supplier.contact,
        vendorPhone: supplier.phone,
        vendorEmail: supplier.email,
        vendorTaxReference: supplier.tax_reference,
        vendorRegistration: supplier.registration,
        quotation: source.group_scope?.quotation ?? '',
        financeApprovedDate: source.group_scope?.finance_approved_date ?? '',
        currency: source.currency,
        total: source.total,
        deliveryDays: source.delivery_days,
        deliveryTerms: source.group_scope?.delivery_terms ?? source.loi_terms,
        paymentTerms: source.payment_terms,
        items: source.group_scope?.items ?? [],
    }, order);
}
