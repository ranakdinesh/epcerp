import { escapeHTML } from '../../email/brevo';

type AdvanceEmail = {
    request: string;
    project: string;
    po: string;
    amount: string;
    currency: string;
    link: string;
    payment?: { date: string; voucher: string };
};

export function advanceEmail(input: AdvanceEmail) {
    const title = input.payment ? 'Advance payment recorded' : 'Advance payment request';
    const subject = title + ' · PO ' + input.po.replace(/\s+/g, ' ');
    const action = input.payment ? 'View payment record' : 'Review advance request';
    const [whole, fraction = '00'] = input.amount.split('.');
    const amount = input.currency + ' ' + BigInt(whole).toLocaleString('en-IN') + '.' + fraction.padEnd(2, '0');
    const fields = [
        ['Project', input.project],
        ['Purchase order', input.po],
        ['Advance request', input.request],
        [input.payment ? 'Paid amount' : 'Requested amount', amount],
        ...(input.payment ? [['Payment date', input.payment.date.split('-').reverse().join('–')],
            ['Voucher reference', input.payment.voucher]] : []),
    ];
    const rows = fields.map(([label, value]) =>
        `<tr><th scope="row" style="padding:10px 12px;text-align:left;color:#475569;font-size:13px;border-bottom:1px solid #e2e8f0">${escapeHTML(label)}</th><td style="padding:10px 12px;color:#17243a;font-size:14px;font-weight:bold;border-bottom:1px solid #e2e8f0;overflow-wrap:anywhere">${escapeHTML(value)}</td></tr>`).join('');
    const description = input.payment
        ? 'Accounts has recorded the advance payment for the request you submitted. The payment details are available in epcERP.'
        : 'Purchasing has submitted an advance payment request for the purchase order below. Please review it in epcERP.';
    return {
        subject,
        textContent: ['Vishal Technopower · epcERP', subject, '', description, '',
            ...fields.map(([label, value]) => label + ': ' + value), '', action + ': ' + input.link].join('\n'),
        htmlContent: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHTML(subject)}</title></head>
<body style="margin:0;background:#f1f5f9;font-family:Arial,sans-serif;color:#17243a">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;border:1px solid #dbe3ef;background:#ffffff">
<tr><td style="padding:20px 24px;background:#102842;color:#ffffff;font-size:15px;font-weight:bold">Vishal Technopower <span style="color:#bfdbfe">· epcERP</span></td></tr>
<tr><td style="padding:24px"><h1 style="margin:0 0 12px;font-size:24px;line-height:1.25">${title}</h1>
<p style="margin:0 0 20px;font-size:15px;line-height:1.5">${description}</p>
<table width="100%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border-collapse:collapse">${rows}</table>
<table role="presentation" cellspacing="0" cellpadding="0" style="margin-top:22px"><tr><td style="border-radius:5px;background:#1d4ed8"><a href="${escapeHTML(input.link)}" style="display:inline-block;padding:12px 18px;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none">${action}</a></td></tr></table>
</td></tr><tr><td style="padding:14px 24px;border-top:1px solid #e2e8f0;color:#475569;font-size:12px">Purchase FMS · Accounts</td></tr>
</table></td></tr></table></body></html>`,
    };
}
