import 'server-only';

export function mailSender() {
    return {
        email: process.env.EPCERP_EMAIL_SENDER_EMAIL || process.env.EPCERP_RECOVERY_SENDER_EMAIL || '',
        name: process.env.EPCERP_EMAIL_SENDER_NAME || process.env.EPCERP_RECOVERY_SENDER_NAME || 'Vishal Technopower | epcERP',
    };
}

export function mailReady() {
    return process.env.EPCERP_EMAIL_DELIVERY_ENABLED === 'true' && !!process.env.EPCERP_BREVO_API_KEY && !!mailSender().email;
}

export const escapeHTML = (value: string) => value.replace(/[&<>"']/g,
    character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);

type Message = {
    subject: string;
    textContent: string;
    htmlContent: string;
    attachment?: { name: string; content: string }[];
};

export async function sendTransactionalEmail(recipient: string, message: Message, idempotencyKey?: string) {
    if (!mailReady()) throw new Error('Email delivery is disabled');
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'api-key': process.env.EPCERP_BREVO_API_KEY!, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            sender: mailSender(),
            to: [{ email: recipient }],
            ...message,
            ...(idempotencyKey && { headers: { idempotencyKey } }),
        }),
    });

    if (!idempotencyKey) {
        await response.body?.cancel();
        return { accepted: response.ok, status: response.status, messageID: '' };
    }
    const result = await response.json().catch(() => null);
    return {
        accepted: response.ok || (response.status === 400 && result?.code === 'duplicate_parameter' &&
            typeof result?.message === 'string' && /idempotency/i.test(result.message)),
        status: response.status,
        messageID: typeof result?.messageId === 'string' ? result.messageId.slice(0, 500) : '',
    };
}
