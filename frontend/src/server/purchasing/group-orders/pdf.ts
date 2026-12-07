import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPDF, type Report } from '../documents/pdf';
import { words } from '../documents/number-words';
import { deliveryTerm } from '../../../lib/purchase-delivery';
import { orderDelivery } from '../orders/delivery';
import type { Details } from '../orders/types';
import type { Order } from '../orders/types';

export type GroupOrderContent = {
    issuer?: Pick<Details, 'issuer_name' | 'bill_to' | 'issuer_tax_reference' | 'issuer_registration'> & Partial<Pick<Details, 'issuer_email'>>;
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

function heading(report: Report, title: string, centered = false) {
    const size = centered ? 13 : 10;
    const lines = report.wrap(title, report.width, size, true);
    report.space(lines.length * (size + 5) + 4);
    report.font(true, size);
    for (const line of lines) {
        report.doc.text(line, report.left, report.y, {
            width: report.width, align: centered ? 'center' : 'left', underline: true, lineBreak: false,
        });
        report.y += size + 5;
    }
    report.y += 4;
}

function labeled(label: string, value: string | undefined) {
    return value ? label + ': ' + value : '';
}

export async function renderGroupOrder(order: GroupOrderContent, saved?: Order) {
    const logo = await readFile(join(process.cwd(), 'public', 'vishal_technopower.png'));
    const project = [order.projectNumber, order.project].filter(Boolean).join(' · ');
    const issued = saved?.state === 'released';
    const title = issued ? 'PURCHASE ORDER' : 'DRAFT PURCHASE ORDER';
    const issuer = saved?.details ?? order.issuer;
    const company = issuer?.issuer_name || 'Vishal Technopower Private Limited';
    const [whole, fraction = '00'] = order.total.split('.');
    const total = (order.currency === 'INR' ? 'Rs.' : order.currency) + ' ' +
        BigInt(whole).toLocaleString('en-IN') + '.' + fraction.padEnd(2, '0');
    const note = saved?.client_approval.decision;
    const scope = saved?.source_snapshot.group_scope;
    const date = saved?.details.date.split('-').reverse().join('.');
    return createPDF({
        title,
        subtitle: company,
        pageChrome(report) {
            const { doc, left, width } = report;
            doc.image(logo, left + width - 310, 24, { fit: [310, 85], align: 'right' });
            report.y = 116;
            report.bottom = doc.page.height - 96;
            const footer = doc.page.height - 79;
            report.font(false, 9);
            doc.text('Signature of the Vendor', left, footer, { lineBreak: false });
            doc.text('For ' + company, left + width / 2, footer, {
                width: width / 2, align: 'right', lineBreak: false,
            });
            report.font(true, 8);
            doc.text([saved?.number, order.projectNumber, 'Page ' + report.pages].filter(Boolean).join(' · '),
                left, footer + 19, { width, align: 'center', lineBreak: false });
        },
    }, report => {
        heading(report, title, true);
        if (!issued)
            report.paragraph(saved ? 'For client sign-off · Draft revision ' + saved.draft_revision : 'For internal review only', true, 9);

        const cell = (...lines: (string | undefined)[]) => lines.filter(Boolean).join('\n');
        report.table([{ title: '', width: 1 }, { title: '', width: 1 }], [
            [
                cell('Vendor’s Address', order.vendor, order.vendorAddress, labeled('Contact person', order.vendorContact),
                    labeled('Mobile no.', order.vendorPhone), labeled('Email', order.vendorEmail),
                    labeled('GST no.', order.vendorTaxReference), labeled('Vendor registration', order.vendorRegistration)),
                cell('Purchase Order Details', labeled('Date', date), labeled('Purchase order no.', saved?.number),
                    labeled('LOI reference', saved?.source_snapshot.loi_reference), labeled('Quotation', order.quotation),
                    labeled('Finance approval date', order.financeApprovedDate), 'TOTAL VALUE (PRICE)  ' + total),
            ],
            [
                cell('Billing Address', company, issuer?.bill_to, labeled('GST no.', issuer?.issuer_tax_reference),
                    labeled('CIN / registration', issuer?.issuer_registration), labeled('Email', issuer?.issuer_email)),
                cell('Shipping Address', saved?.details.delivery_address || 'To be confirmed in the PO draft'),
            ],
        ], { headerless: true, monochrome: true });
        report.y += 2;
        report.paragraph('Name of project: ' + project, true, 9.5);
        if (order.client) report.paragraph('Client: ' + order.client, false, 9);
        if (order.group) heading(report, order.group, true);

        report.table([
            { title: 'S. No.', width: 40 },
            { title: 'Description', width: 260 },
            { title: 'Qty.', width: 50 },
            { title: 'Unit', width: 45 },
            { title: 'Warranty / guarantee', width: 120 },
        ], order.items.map((item, index) => [
            String(index + 1), cell(item.sku, item.description, item.manufacturer), item.quantity, item.uom, item.warranty,
        ]), { monochrome: true });
        report.y -= 12;
        report.table([{ title: '', width: 395 }, { title: '', width: 120 }], [
            ['Grand total (all-inclusive lump sum)', total],
        ], { headerless: true, monochrome: true });
        report.y += 8;
        if (order.currency === 'INR') {
            const paise = BigInt(fraction.padEnd(2, '0'));
            report.paragraph('In Rupees: ' + words(BigInt(whole)) + (paise ? ' and ' + words(paise) + ' Paise' : '') + ' Only.', true, 9.5);
        }

        if (scope?.items.length || note) {
            heading(report, 'Important Note');
            const approvals = (scope?.items ?? []).map(item =>
                item.sku + ' · Technical approval ' + item.technical.reference + ' · ' + item.technical.approval_date);
            report.paragraph(cell(note && 'Client PO sign-off: ' + note.reference + ' · ' + note.date, ...approvals), false, 9);
        }
        const schedule = saved ? orderDelivery(saved) : null;
        const delivery = saved?.details.delivery_from_po_date && schedule
            ? deliveryTerm(schedule) + (schedule.expected_date ? ' · Expected delivery ' + schedule.expected_date.split('-').reverse().join('.') : '')
            : order.deliveryDays > 0 ? order.deliveryDays + ' days from PO release' : 'To be confirmed in the PO draft';
        const terms = ['Delivery schedule: ' + delivery, labeled('Delivery terms', order.deliveryTerms),
            labeled('Payment terms', order.paymentTerms)].filter(Boolean);
        const numberedTerms = terms.map((term, index) => (index + 1) + '. ' + term).join('\n');
        const termsHeight = 24 + report.wrap(numberedTerms, report.width, 9.5).length * 15;
        if (termsHeight <= report.bottom - report.top)
            report.space(termsHeight);
        heading(report, 'Terms & Conditions');
        report.paragraph(numberedTerms, false, 9.5);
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
