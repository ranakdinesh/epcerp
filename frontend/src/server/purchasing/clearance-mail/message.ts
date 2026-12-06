import { createHash } from 'node:crypto';
import { escapeHTML } from '../../email/brevo';
import { invalid } from '../core/validation';
import { text } from '../orders/policy';

export function address(value: string) {
    const address = text('recipient', value, 254);
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(address))
        invalid('recipient', 'Enter one client email address');
    return address;
}

export function draft(subject: string, body: string) {
    subject = text('subject', subject, 250);
    if (/[\r\n]/.test(subject)) invalid('subject', 'Enter a single-line subject');
    return { subject, body: text('body', body, 8000) };
}

export function fingerprint(payload: unknown) {
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function formatEmail(subject: string, body: string) {
    return {
        subject,
        textContent: `Vishal Technopower\n\n${body}`,
        htmlContent: `<!doctype html><html lang="en"><meta charset="UTF-8"><title>${escapeHTML(subject)}</title>
<body style="margin:0;background:#f1f5f9;font-family:Arial,sans-serif;color:#17243a">
<table role="presentation" width="100%" cellspacing="0" cellpadding="16"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:600px;background:#fff;border:1px solid #dbe3ef" cellspacing="0" cellpadding="20">
<tr><td style="background:#102842;color:#fff;font-weight:bold">Vishal Technopower</td></tr>
<tr><td><h1 style="font-size:22px;margin:0 0 18px">${escapeHTML(subject)}</h1>
<div style="line-height:1.6;overflow-wrap:anywhere">${escapeHTML(body).replace(/\r?\n/g, '<br>')}</div></td></tr>
</table></td></tr></table></body></html>`,
    };
}
