import { PurchaseError, invalid, isoDate } from '../core/validation';
import { id } from '../sourcing/values';
import { text, sameSource } from '../orders/policy';
import { quantity } from '../inspection-reports/policy';
import { indiaDate } from '../../personal-tasks/validation';
import type { Actor } from '../core/access';
import type { Record, Certificate, Details, Source, Command, Capabilities } from './types';
export const forbidden = () => new PurchaseError(403, 'Current quality permission and Step 14 work scope are required');
export const missing = () => new PurchaseError(404, 'Quality case or current issued report not found');
export const stale = () => new PurchaseError(409, 'Quality or its report source changed; retain your draft, reload and review');
export const definitions = [['TC', 'Type Test Certificate'], ['TR', 'Routine Test Report'], ['MTC', 'Material Test Certificate'], ['RTC', 'Routine / Galvanizing Certificate'], ['Warranty', 'Warranty / Guarantee Undertaking']];
export function defaults(actor: string, at: string): Certificate[] { return definitions.map(([code, title]) => ({ code, title, cert_number: '', issued_by: '', valid_until: '', file_name: '', verified: false, verified_at: null, verified_by_id: '', is_active: true, created_at: at, updated_at: at, created_by_id: actor, updated_by_id: actor })); }
export function guard(s: Source) { if (!s.available || s.blockers.length)
    invalid('source', 'Resolve project, package and current issued-IRN blockers first'); for (const v of [s.project_id, s.package_id, s.report_id, s.order_id, s.inspection_id])
    id(v); let valid = true; try {
    quantity('source', s.cleared_quantity, true);
}
catch {
    valid = false;
} if (s.report_version < 1 || s.report_revision < 1 || s.order_version < 2 || s.inspection_version < 1 || !isoDate(s.issue_date) || !s.ir_number || !s.irn_number || !s.uom || !s.number || !s.supplier_name || !s.description || !valid)
    invalid('source', 'Use the actual issued report and cleared material quantity'); }
export function accessGuard(a: Actor, c: Capabilities, write: boolean) { if (!a.active || !a.id)
    throw new PurchaseError(401, 'Authentication required'); if (!c.read || write && (!c.work || !c.write))
    throw forbidden(); }
export function actionAccess(a: Actor, c: Capabilities, action: string) { accessGuard(a, c, false); if (!c.work)
    throw forbidden(); if (['record', 'revise'].includes(action)) {
    if (!c.write)
        throw forbidden();
}
else if (['verify', 'revoke'].includes(action)) {
    if (!c.verify)
        throw forbidden();
}
else
    invalid('action', 'Choose record, verify, revoke or revise'); }
export function validate(raw: Command) { const q = { ...raw, reason: text('reason', raw.reason, 2000) }; if (q.version < 0)
    invalid('version', 'Use the current nonnegative quality version'); if (['record', 'verify', 'revoke'].includes(q.action)) {
    if (!definitions.some(([c]) => c === q.certificate_code))
        invalid('certificate_code', 'Choose a required certificate type');
    if (q.action === 'record' && !q.details)
        invalid('details', 'Supply certificate details');
    if (q.action !== 'record' && q.details)
        invalid('details', 'Save details before recording a verification decision');
}
else if (q.action === 'revise') {
    if (q.certificate_code || q.details)
        invalid('revision', 'Revision carries only version and reason');
}
else
    invalid('action', 'Choose record, verify, revoke or revise'); return q; }
export function details(raw: Details) { const d = { ...raw }; for (const [field, n] of [['cert_number', 255], ['issued_by', 255], ['file_name', 500]] as const)
    d[field] = text(field, d[field], n, false); if (d.valid_until && !isoDate(d.valid_until))
    invalid('valid_until', 'Use a real certificate validity date'); return d; }
export function verification(c: Certificate, today: string) { if (!c.is_active || !c.cert_number || !c.issued_by)
    invalid('certificate', 'Save the actual certificate number and issuer before verification'); if (c.valid_until && (!isoDate(c.valid_until) || c.valid_until < today))
    invalid('valid_until', 'Expired certificates cannot satisfy current quality readiness'); }
export function can(r: Record | null, a: Actor, c: Capabilities, q: Command, s: Source, today: string) { actionAccess(a, c, q.action); guard(s); if (!r) {
    if (q.action !== 'record')
        invalid('certificate', 'Record certificate details first');
    return;
} if (!r.is_active || r.project_id !== s.project_id || r.package_id !== s.package_id)
    throw missing();
    if (r.supporting_documents)
        invalid('action', 'Use the supporting documents on the current inspection report');
    if (q.action === 'revise') {
    if (sameSource(r.source_snapshot, s))
        invalid('revision', 'Current source is unchanged; edit or revoke a certificate instead');
    return;
} if (!sameSource(r.source_snapshot, s))
    throw stale(); if (q.action === 'record')
    return; const cert = r.certificates.find(cert => cert.code === q.certificate_code); if (!cert)
    throw missing(); if (q.action === 'verify') {
    if (cert.verified)
        invalid('certificate', 'This certificate is already verified');
    verification(cert, today);
}
else if (!cert.verified)
    invalid('certificate', 'This certificate is not verified'); }
export function apply(base: Record | null, a: Actor, c: Capabilities, raw: Command, s: Source, at: string, newID: string): Record { const q = validate(raw); can(base, a, c, q, s, indiaDate(new Date(at))); if (q.version !== (base?.version ?? 0))
    throw stale(); const out: Record = base ? structuredClone(base) : { id: newID, project_id: s.project_id, package_id: s.package_id, version: 0, revision: 1, source_snapshot: structuredClone(s), certificates: defaults(a.id, at), is_active: true, created_at: at, updated_at: at, created_by_id: a.id, updated_by_id: a.id }; id(out.id); id(a.id); if (q.action === 'revise') {
    out.revision++;
    out.source_snapshot = structuredClone(s);
    for (const cert of out.certificates)
        Object.assign(cert, { verified: false, verified_at: null, verified_by_id: '', updated_at: at, updated_by_id: a.id });
}
else {
    const cert = out.certificates.find(cert => cert.code === q.certificate_code);
    if (!cert)
        throw missing();
    if (q.action === 'record')
        Object.assign(cert, details(q.details!), { verified: false, verified_at: null, verified_by_id: '' });
    else if (q.action === 'verify')
        Object.assign(cert, { verified: true, verified_at: at, verified_by_id: a.id });
    else
        Object.assign(cert, { verified: false, verified_at: null, verified_by_id: '' });
    cert.updated_at = at;
    cert.updated_by_id = a.id;
} out.version = q.version + 1; out.updated_at = at; out.updated_by_id = a.id; return out; }
export function readiness(r: Record | null, s: Source, today: string) { const out = { ready: false, verified_count: 0, required_count: definitions.length, blockers: [] as string[] }; if (!isoDate(today))
    out.blockers.push('Use a valid current quality-check date'); try {
    guard(s);
}
catch (e) {
    out.blockers.push((e as Error).message);
} if (!r?.is_active) {
    out.blockers.push('Record the five required quality certificates');
    return out;
} let persisted = true; try {
    id(r.id);
}
catch {
    persisted = false;
} if (r.version < 1 || r.revision < 1 || !persisted)
    out.blockers.push('Use a persisted quality revision'); if (r.project_id !== s.project_id || r.package_id !== s.package_id || !sameSource(r.source_snapshot, s))
    out.blockers.push(r.supporting_documents ? 'Supporting documents belong to a previous IR / IRN revision' : 'Quality verification belongs to an obsolete report; start a revision');
    if (r.supporting_documents) {
        if (!r.supporting_documents.files.length) out.blockers.push('Upload at least one supporting document');
        if (!r.supporting_documents.done_at || !r.supporting_documents.done_by_id)
            out.blockers.push('Mark supporting documents Done');
        out.ready = !out.blockers.length;
        return out;
    }
    for (const [code, title] of definitions) {
    let found = false;
    for (const cert of r.certificates) {
        if (cert.code !== code)
            continue;
        if (found)
            out.blockers.push('Duplicate required certificate type');
        found = true;
        if (cert.title !== title)
            out.blockers.push(code + ': required certificate identity changed');
        if (!cert.verified || !cert.verified_at || !cert.verified_by_id) {
            out.blockers.push(code + ': verification is pending');
            continue;
        }
        let attribution = true;
        try {
            id(cert.verified_by_id);
        }
        catch {
            attribution = false;
        }
        if (!attribution || indiaDate(new Date(cert.verified_at)) > today || Date.parse(cert.verified_at) < Date.parse(cert.created_at)) {
            out.blockers.push(code + ': verification attribution/date is invalid');
            continue;
        }
        try {
            verification(cert, today);
        }
        catch (e) {
            out.blockers.push(code + ': ' + (e as Error).message);
            continue;
        }
        out.verified_count++;
    }
    if (!found)
        out.blockers.push(code + ': certificate is missing');
} if (r.certificates.length !== definitions.length)
    out.blockers.push('Retain the five required certificate records'); out.ready = !out.blockers.length && out.verified_count === out.required_count; return out; }
export function verified(r: Record | null, s: Source, today: string) { if (!readiness(r, s, today).ready)
    invalid('quality', 'Complete the supporting documents for dispatch clearance'); return structuredClone(r!); }
