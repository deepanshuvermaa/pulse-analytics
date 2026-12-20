/**
 * Outbound email. SMTP is used when SMTP_URL is set (any mailbox works: Gmail
 * with an app password, Zoho, a self-hosted server), Resend when
 * RESEND_API_KEY is set. Otherwise the message is logged in development and
 * dropped in production so a missing mailbox can never mark an alert as delivered.
 */

import { createTransport, type Transporter } from 'nodemailer';
import { env } from '../config.js';

let smtp: Transporter | null = null;

function smtpTransport(): Transporter | null {
  if (!env.SMTP_URL) return null;
  smtp ??= createTransport(env.SMTP_URL);
  return smtp;
}

export function mailConfigured(): boolean {
  return !!(env.SMTP_URL || env.RESEND_API_KEY);
}

export async function sendMail(to: string, subject: string, text: string, html?: string): Promise<boolean> {
  if (!to || !to.includes('@')) return false;

  const transport = smtpTransport();
  if (transport) {
    try {
      await transport.sendMail({ from: env.MAIL_FROM, to, subject, text, ...(html ? { html } : {}) });
      return true;
    } catch (e) {
      console.error('[mail] SMTP send failed:', e instanceof Error ? e.message : e);
      return false;
    }
  }

  if (!env.RESEND_API_KEY) {
    if (!env.IS_PROD) console.log(`[mail] ${to}: ${subject}\n${text}`);
    return false;
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, ...(html ? { html } : {}) }),
    });
    return res.ok;
  } catch (e) {
    console.error('[mail] send failed:', e instanceof Error ? e.message : e);
    return false;
  }
}
