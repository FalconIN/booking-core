// Real email adapter via Nodemailer/SMTP — the only file that imports
// `nodemailer`.

import nodemailer from 'nodemailer';

export function createEmailAdapter({ host, port, user, pass, from }) {
  if (!host || !from) {
    throw new TypeError('createEmailAdapter requires host and from');
  }
  const transport = nodemailer.createTransport({
    host,
    port: port ?? 587,
    secure: port === 465,
    auth: user ? { user, pass } : undefined,
  });

  async function send({ to, subject, body }) {
    if (!subject) throw new TypeError('email send() requires a subject');
    const info = await transport.sendMail({ from, to, subject, text: body });
    return { providerMessageId: info.messageId, status: 'sent' };
  }

  return { kind: 'email', send };
}
