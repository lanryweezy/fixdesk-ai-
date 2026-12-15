export interface MailResult {
  delivered: boolean;
  provider: 'resend' | 'console_outbox';
  messageId?: string;
  error?: string;
}

export interface OutboxEntry {
  to: string;
  subject: string;
  text: string;
  sentAt: string;
  provider: 'resend' | 'console_outbox';
}

const recentOutbox: OutboxEntry[] = [];

export function getRecentMailOutbox(): OutboxEntry[] {
  return [...recentOutbox];
}

export async function sendEmail(params: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<MailResult> {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const from = (process.env.EMAIL_FROM || 'FixDesk AI <noreply@fixdesk.ai>').trim();

  if (!apiKey) {
    recentOutbox.unshift({
      to: params.to,
      subject: params.subject,
      text: params.text,
      sentAt: new Date().toISOString(),
      provider: 'console_outbox',
    });
    if (recentOutbox.length > 50) recentOutbox.pop();
    return { delivered: true, provider: 'console_outbox', messageId: `dev-${Date.now()}` };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: params.subject,
        text: params.text,
        ...(params.html ? { html: params.html } : {}),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      return {
        delivered: false,
        provider: 'resend',
        error: data?.message || `Resend HTTP ${res.status}`,
      };
    }
    recentOutbox.unshift({
      to: params.to,
      subject: params.subject,
      text: params.text,
      sentAt: new Date().toISOString(),
      provider: 'resend',
    });
    if (recentOutbox.length > 50) recentOutbox.pop();
    return { delivered: true, provider: 'resend', messageId: data?.id };
  } catch (err: any) {
    return {
      delivered: false,
      provider: 'resend',
      error: err?.message || 'Network error calling Resend API',
    };
  }
}

export async function sendLicenseKeyEmail(params: {
  to: string;
  customerName: string;
  planName: string;
  licenseKey: string;
  orderRef: string;
  autoActivated?: boolean;
}): Promise<MailResult> {
  const subject = `Your FixDesk AI License Key (${params.planName})`;
  const text = [
    `Hello ${params.customerName},`,
    '',
    `Thank you for purchasing FixDesk AI (${params.planName}).`,
    `Order Reference: ${params.orderRef}`,
    '',
    'Your signed offline license key:',
    params.licenseKey,
    '',
    params.autoActivated
      ? 'This license has already been activated automatically on your FixDesk organization.'
      : 'To activate: Open FixDesk AI -> Settings -> Billing & License -> Paste your FXLIC-... key and click Activate License.',
    '',
    'Need deployment help? Reply directly to this email.',
    'FixDesk AI Team',
  ].join('\n');

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111113;line-height:1.6">
      <h2 style="margin-bottom:8px">FixDesk AI License Key</h2>
      <p>Hello ${params.customerName},</p>
      <p>Thank you for purchasing <strong>${params.planName}</strong> (Ref: <code>${params.orderRef}</code>).</p>
      <div style="background:#0E0E11;color:#F4F4F5;padding:14px;border-radius:6px;font-family:monospace;font-size:12px;word-break:break-all;margin:16px 0">
        ${params.licenseKey}
      </div>
      <p>${
        params.autoActivated
          ? 'This license has already been activated automatically on your FixDesk organization.'
          : 'Open <strong>FixDesk AI &rarr; Settings &rarr; Billing &amp; License</strong>, paste the key above, and click <strong>Activate License</strong>.'
      }</p>
    </div>
  `;

  return sendEmail({ to: params.to, subject, text, html });
}

export async function sendPasswordResetEmail(params: {
  to: string;
  userName: string;
  resetUrl: string;
  resetToken: string;
  expiresMinutes: number;
}): Promise<MailResult> {
  const subject = 'Reset your FixDesk AI password';
  const text = [
    `Hello ${params.userName},`,
    '',
    'We received a request to reset your FixDesk AI password.',
    `Reset Link: ${params.resetUrl}`,
    `Reset Code: ${params.resetToken}`,
    '',
    `This code expires in ${params.expiresMinutes} minutes and can only be used once.`,
    'If you did not request a password reset, you can safely ignore this message.',
  ].join('\n');

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:540px;margin:0 auto;color:#111113;line-height:1.6">
      <h2 style="margin-bottom:8px">Reset Your Password</h2>
      <p>Hello ${params.userName},</p>
      <p>Use the link or reset code below to set a new password (valid for ${params.expiresMinutes} minutes):</p>
      <p><a href="${params.resetUrl}" style="display:inline-block;padding:10px 18px;background:#111113;color:#FFFFFF;text-decoration:none;border-radius:6px;font-size:13px">Reset Password</a></p>
      <p style="font-size:12px;color:#52525B">Reset code: <code style="background:#F4F3EF;padding:2px 6px;border-radius:4px">${params.resetToken}</code></p>
    </div>
  `;

  return sendEmail({ to: params.to, subject, text, html });
}
