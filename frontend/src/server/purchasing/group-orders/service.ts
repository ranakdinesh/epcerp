import 'server-only';
import { transaction } from '../../db';
import { purchaseVendors } from '../../master/vendors/purchase-reader';
import { indiaDate } from '../../personal-tasks/validation';
import { id } from '../approvals/validation';
import { authorize, candidates } from '../awards/context';
import { project } from '../core/access';
import { invalid } from '../core/validation';
import { renderGroupOrder, type GroupOrderContent } from './pdf';

export async function draft(token: string, projectID: string, attemptID: string) {
    id(projectID);
    id(attemptID);
    const { content, filename } = await transaction(async db => {
        await authorize(db, token, projectID, false);
        const candidate = (await candidates(db, projectID)).find(row => row.attempt.id === attemptID);
        if (!candidate?.lump_sum || !candidate.quote || !candidate.attempt.reviewed_at || !candidate.attempt.reviewed_by_id)
            invalid('approval', 'Refresh the current Finance-approved lump-sum quotation.');

        const { attempt, quote } = candidate;
        const approvedAt = candidate.attempt.reviewed_at;
        const vendor = (await purchaseVendors(db)).find(row => row.id === attempt.vendor_id);
        if (!vendor)
            invalid('vendor', 'The approved vendor is unavailable. Check their vendor record.');
        const parent = await project(db, projectID);
        const client = (await db.query('SELECT display_name FROM clients WHERE id=$1', [parent.client_id])).rows[0];
        const issuer = (await db.query(`
            SELECT legal_name AS issuer_name, cin AS issuer_registration, gstin AS issuer_tax_reference,
                concat_ws(', ', NULLIF(registered_address, ''), NULLIF(registered_city, ''),
                    NULLIF(registered_state, ''), NULLIF(registered_pincode, '')) AS bill_to
            FROM public.company_profile WHERE singleton
        `)).rows[0];
        const detail = (key: string) => {
            const value = vendor.data[key];
            return typeof value === 'string' ? value : '';
        };
        const content: GroupOrderContent = {
            issuer,
            project: parent.name,
            projectNumber: parent.project_number,
            group: attempt.group_name,
            client: client?.display_name ?? '',
            vendor: vendor.name,
            vendorAddress: detail('contact_address') || detail('location'),
            vendorContact: detail('contact_person_name') || detail('contact'),
            vendorPhone: detail('phone'),
            vendorEmail: detail('email'),
            vendorTaxReference: detail('gst_number'),
            vendorRegistration: detail('registration_reference'),
            quotation: attempt.reference,
            financeApprovedDate: indiaDate(new Date(approvedAt)),
            currency: attempt.currency,
            total: attempt.total,
            deliveryDays: quote.delivery_days,
            deliveryTerms: quote.delivery_terms,
            paymentTerms: quote.payment_terms,
            items: candidate.lines.map(({ approval, warranty }) => ({ ...approval.item, quantity: approval.quantity, warranty })),
        };
        return { content, filename: parent.project_number + '-draft-po-' + attemptID.slice(0, 8) + '.pdf' };
    });
    return { data: await renderGroupOrder(content), filename };
}
