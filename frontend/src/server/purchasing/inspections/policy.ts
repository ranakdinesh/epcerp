import { PurchaseError, invalid, isoDate, lower } from '../core/validation';
import { id } from '../sourcing/values';
import { text, sameSource } from '../orders/policy';
import { indiaDate } from '../../personal-tasks/validation';
import type { Actor } from '../core/access';
import type { Source, Record, Command, InspectionInput, Inspection, Capabilities } from './types';
export const forbidden = () => new PurchaseError(403, 'Current inspection permission and stage12 scope are required');
export const missing = () => new PurchaseError(404, 'Inspection or its approved source not found');
export const stale = () => new PurchaseError(409, 'Inspection or its approved source changed; retain your draft, reload and review');
// Each source owns its exact facts; available/blockers are current projections.
const same = (a: Source, b: Source) => sameSource(a, b);
export const final = (status: string) => ['cleared', 'rejected'].includes(status);
export function guard(s: Source) { if (!s.available || s.blockers.length)
    invalid('source', 'Resolve project, released PO, acceptance and approved QAP blockers first'); for (const value of [s.project_id, s.package_id, s.order_id, s.supplier_id, s.acceptance_id, s.technical_id, s.qap_file_id, s.signed_approval_file_id])
    id(value); if (s.order_version < 2 || s.acceptance_version < 1 || s.technical_version < 1 || s.technical_revision < 1 || !s.number || !isoDate(s.date) || !isoDate(s.qap_date) || !s.qap_reference || !s.supplier_name || !s.description || !s.quantity || !s.uom)
    invalid('source', 'Use the actual released PO, unconditional acceptance and approved QAP'); }
export function accessGuard(a: Actor, c: Capabilities, write: boolean) { if (!a.active || !a.id)
    throw new PurchaseError(401, 'Authentication required'); if (!c.read || write && (!c.write || !c.work))
    throw forbidden(); }
export function validate(raw: Command) { const q = { ...raw, reason: text('reason', raw.reason, 2000) }; if (q.version < 0)
    invalid('version', 'Use the current nonnegative inspection version'); if (q.action === 'record') {
    if (!q.inspection)
        invalid('inspection', 'Supply the inspection details');
}
else if (q.action === 'revise') {
    if (q.inspection)
        invalid('inspection', 'Revision carries only its version and reason');
}
else
    invalid('action', 'Choose record or revise'); return q; }
export function inspection(q: InspectionInput, s: Source, today: string): Inspection { const out: Inspection = { ...q, witness_points: [] }; if (!['not_scheduled', 'call_received', 'scheduled'].includes(out.status) && !final(out.status))
    invalid('status', 'Choose a declared inspection state'); for (const [field, max, required] of [['call_notice_ref', 200, out.status === 'call_received'], ['factory_location', 1000, out.status === 'scheduled' || final(out.status)], ['inspector_name', 200, final(out.status)], ['findings', 8000, final(out.status)], ['no_witness_points_reason', 2000, out.status === 'cleared' && !q.witness_points.length]] as const)
    out[field] = text(field, out[field], max, required); if (out.inspection_agency && !['client_consultant', 'tpi', 'internal_qc'].includes(out.inspection_agency) || final(out.status) && !out.inspection_agency)
    invalid('inspection_agency', 'Choose Client / Consultant, Third Party Inspection or Internal Quality Assurance'); for (const [field, future, required] of [['call_date', false, out.status === 'call_received'], ['scheduled_date', true, false], ['actual_date', false, final(out.status)]] as const) {
    const v = out[field];
    if (v && (!isoDate(v) || v < s.date || !future && v > today) || required && !v)
        invalid(field, 'Use a truthful inspection date on or after PO issue; actual/call dates cannot be future');
} if (out.status === 'scheduled' && !out.scheduled_date && !out.actual_date)
    invalid('scheduled_date', 'Provide a scheduled or actual inspection date'); for (const field of ['scheduled_date', 'actual_date'] as const)
    if (out[field] && out.call_date && out[field] < out.call_date)
        invalid(field, 'Inspection cannot precede the recorded vendor call'); if (out.actual_date && out.actual_date < s.qap_date)
    invalid('actual_date', 'Inspect against the QAP approved before the actual visit');
    for (const field of ['expected_ir_date', 'expected_irn_date'] as const) {
        const date = out[field], inspectionDate = out.actual_date || out.scheduled_date || s.date;
        if (date && (!isoDate(date) || date < inspectionDate))
            invalid(field, 'Enter an expected receipt date on or after the inspection date');
    }
    if (q.witness_points.length > 100)
    invalid('witness_points', 'Keep an inspection checklist within 100 points'); const codes = new Set<string>(); for (const [i, p] of q.witness_points.entries()) {
    const path = 'witness_points.' + i, code = text(path + '.code', p.code, 60), title = text(path + '.title', p.title, 1000), remarks = text(path + '.remarks', p.remarks, 2000, false), key = lower(code);
    if (codes.has(key))
        invalid(path + '.code', 'Use distinct witness point codes');
    codes.add(key);
    if (p.is_witness === null || p.is_cleared === null)
        invalid(path, 'Declare mandatory and cleared flags explicitly');
    if (out.status === 'cleared' && p.is_witness && !p.is_cleared)
        invalid(path + '.is_cleared', 'Clear every mandatory QAP witness point before inspection clearance');
    out.witness_points.push({ code, title, remarks, is_witness: p.is_witness, is_cleared: p.is_cleared });
} if (out.witness_points.length && out.no_witness_points_reason)
    invalid('no_witness_points_reason', 'A no-points reason belongs only to an empty QAP checklist'); return out; }
export function can(r: Record | null, a: Actor, c: Capabilities, action: string, s: Source) { accessGuard(a, c, true); guard(s); if (!['record', 'revise'].includes(action))
    invalid('action', 'Choose record or revise'); if (!r) {
    if (action !== 'record')
        invalid('inspection', 'Record the inspection before starting a revision');
    return;
} if (!r.is_active || r.project_id !== s.project_id || r.package_id !== s.package_id)
    throw missing(); if (action === 'record' && (!same(r.source_snapshot, s) || final(r.inspection.status)))
    throw stale(); if (action === 'revise' && !final(r.inspection.status) && same(r.source_snapshot, s))
    invalid('revision', 'Edit the current non-final inspection instead'); }
export const blank = (): Inspection => ({ status: 'not_scheduled', call_notice_ref: '', call_date: '', scheduled_date: '', actual_date: '', inspection_agency: '', inspector_name: '', factory_location: '', witness_points: [], no_witness_points_reason: '', findings: '' });
export function apply(base: Record | null, a: Actor, c: Capabilities, raw: Command, s: Source, at: string, newID: string): Record { const q = validate(raw); can(base, a, c, q.action, s); if (q.version !== (base?.version ?? 0))
    throw stale(); const out: Record = base ? structuredClone(base) : { id: newID, project_id: s.project_id, package_id: s.package_id, version: 0, revision: 1, source_snapshot: structuredClone(s), inspection: blank(), is_active: true, created_at: at, updated_at: at, created_by_id: a.id, updated_by_id: a.id }; id(out.id); id(a.id); if (q.action === 'revise') {
    out.revision++;
    out.source_snapshot = structuredClone(s);
    out.inspection = blank();
}
else {
    const details = q.inspection!, today = indiaDate(new Date(at));
    const requestDate = details.request_date ?? '', confirmationDate = details.client_confirmed_date ?? '';
    if (!isoDate(requestDate) || requestDate < s.date || requestDate > today)
        invalid('request_date', 'Record when the inspection request was sent to the vendor');
    details.request_reference = text('request_reference', details.request_reference ?? '', 200);
    if (details.status !== 'not_scheduled') {
        if (!isoDate(details.call_date) || details.call_date < requestDate)
            invalid('call_date', 'Record the vendor inspection call on or after the inspection request');
        details.call_notice_ref = text('call_notice_ref', details.call_notice_ref, 200);
    }
    if (details.status === 'scheduled' || final(details.status)) {
        if (!isoDate(details.scheduled_date))
            invalid('scheduled_date', 'Record the inspection date provided by the vendor');
        if (!isoDate(confirmationDate) || confirmationDate < details.call_date || confirmationDate > today || confirmationDate > details.scheduled_date ||
            Boolean(details.actual_date && confirmationDate > details.actual_date))
            invalid('client_confirmed_date', 'Record when the client was informed before the inspection');
        details.client_confirmation_reference = text('client_confirmation_reference', details.client_confirmation_reference ?? '', 200);
    }
    if (final(details.status) && (base?.inspection.status !== 'scheduled' ||
        base.inspection.scheduled_date !== details.scheduled_date || base.inspection.client_confirmed_date !== confirmationDate ||
        base.inspection.client_confirmation_reference !== details.client_confirmation_reference))
        invalid('status', 'Save the confirmed inspection schedule before recording its outcome');
    out.inspection = inspection(details, s, today);
} out.version = q.version + 1; out.updated_at = at; out.updated_by_id = a.id; return out; }
export function cleared(r: Record | null, s: Source) { guard(s); if (!r?.is_active)
    throw missing(); if (!same(r.source_snapshot, s) || r.project_id !== s.project_id || r.package_id !== s.package_id)
    throw stale(); if (r.version < 1 || r.revision < 1 || r.inspection.status !== 'cleared')
    invalid('inspection', 'Current material inspection clearance is required'); inspection(r.inspection, s, indiaDate(new Date(r.updated_at))); return structuredClone(r); }
