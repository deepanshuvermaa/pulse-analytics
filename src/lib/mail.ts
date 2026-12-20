/**
 * Outbound email. Resend is used when RESEND_API_KEY is set; otherwise the
 * message is logged in development and dropped in production so a missing
 * mailbox can never mark an alert as delivered.
 */

import { env } from '../config.js';

export function mailConfigured(): boolean {
  return !!env.RESEND_API_KEY;
}

export async function sendMail(to: string, subject: string, text: string): Promise<boolean> {
  if (!to || !to.includes('@')) return false;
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
      body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text }),
    });
    return res.ok;
  } catch (e) {
    console.error('[mail] send failed:', e instanceof Error ? e.message : e);
    return false;
  }
}
