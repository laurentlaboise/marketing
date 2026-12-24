// Transactional email via the Brevo API.
//
// Configuration (Railway → Variables):
//   BREVO_API_KEY     required — sending is disabled without it
//   BREVO_FROM_EMAIL  the verified sender address in Brevo. Until the
//                     wordsthatsells.com domain is DNS-verified this
//                     must be the address the Brevo account was created
//                     with; afterwards switch to no-reply@wordsthatsells.com
//   BREVO_FROM_NAME   display name (default: Words That Sells)

const { translate } = require('../lib/i18n');
const escapeHtml = require('escape-html');

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

function isConfigured() {
  return !!(process.env.BREVO_API_KEY && process.env.BREVO_FROM_EMAIL);
}

async function sendEmail({ to, subject, html, text, replyTo }) {
  if (!isConfigured()) {
    console.warn('Mailer not configured (BREVO_API_KEY / BREVO_FROM_EMAIL missing) — email not sent:', subject);
    return { sent: false, reason: 'not_configured' };
  }
  const payload = {
    sender: {
      email: process.env.BREVO_FROM_EMAIL,
      name: process.env.BREVO_FROM_NAME || 'Words That Sells'
    },
    to: [{ email: to }],
    subject,
    htmlContent: html,
    textContent: text || undefined
  };
  if (replyTo) payload.replyTo = { email: replyTo };
  const res = await fetch(BREVO_ENDPOINT, {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(`Brevo send failed (${res.status}):`, body.slice(0, 300));
    return { sent: false, reason: `http_${res.status}` };
  }
  return { sent: true };
}

// Absolute https URL so mail clients (which never resolve relative paths
// and mostly block SVG) can load the logo; white PNG reads on the dark
// header band. Overridable per deployment.
const LOGO_URL = () => process.env.EMAIL_LOGO_URL ||
  'https://wordsthatsells.com/images/SEO_AI_Digital_Marketing_Agency_Laos_Thailand_Asia_logo_with_words_white_colour_PNG_900x900.png';

// Branded shell so every portal email reads as one system.
function emailShell(title, bodyHtml, locale = 'en') {
  // The brand name is defined once and interpolated into every string that
  // mentions it — it stays identical in every language.
  const brand = translate(locale, 'emails.shell.brand');
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:520px;margin:24px auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
    <div style="background:#122a3f;padding:14px 24px;">
      <img src="${LOGO_URL()}" alt="${brand}" height="42" style="height:42px;max-width:100%;border:0;vertical-align:middle;">
    </div>
    <div style="padding:24px;">
      <h2 style="margin:0 0 12px;color:#1a1a2e;font-size:1.15rem;">${title}</h2>
      ${bodyHtml}
    </div>
    <div style="padding:14px 24px;border-top:1px solid #e2e8f0;color:#94a3b8;font-size:0.78rem;">
      ${translate(locale, 'emails.shell.footer', { brand })}
    </div>
  </div>
</body></html>`;
}

async function sendMagicLink(to, link, locale = 'en') {
  const brand = translate(locale, 'emails.shell.brand');
  return sendEmail({
    to,
    subject: translate(locale, 'emails.magicLink.subject', { brand }),
    html: emailShell(translate(locale, 'emails.magicLink.title'), `
      <p style="color:#334155;font-size:0.95rem;line-height:1.6;">${translate(locale, 'emails.magicLink.intro')}</p>
      <p style="text-align:center;margin:24px 0;">
        <a href="${link}" style="background:#d62b83;color:#ffffff;text-decoration:none;padding:12px 28px;border-radius:8px;font-weight:bold;display:inline-block;">${translate(locale, 'emails.magicLink.button')}</a>
      </p>
      <p style="color:#94a3b8;font-size:0.8rem;line-height:1.5;">${translate(locale, 'emails.magicLink.linkFallback')}<br>${link}</p>
      <p style="color:#94a3b8;font-size:0.8rem;">${translate(locale, 'emails.magicLink.ignore')}</p>
    `, locale),
    text: translate(locale, 'emails.magicLink.text', { brand, link })
  });
}

function formNotifyRecipients() {
  const raw = process.env.FORM_NOTIFY_EMAIL || process.env.ADMIN_EMAILS || '';
  return [...new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))];
}

function formatMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') return '';
  return Object.entries(metadata)
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join('\n');
}

async function notifyFormSubmission(submission) {
  const recipients = formNotifyRecipients();
  if (!recipients.length) {
    console.warn('Form notification email skipped: FORM_NOTIFY_EMAIL / ADMIN_EMAILS missing');
    return { sent: false, reason: 'no_recipient' };
  }

  const typeLabel = submission.form_type || 'form';
  const adminUrl = String(process.env.APP_ADMIN_URL || 'https://admin.wordsthatsells.com').replace(/\/$/, '');
  const inboxUrl = `${adminUrl}/webdev/submissions`;
  const extra = formatMetadata(submission.metadata);
  const subject = `New website form: ${typeLabel} from ${submission.name || submission.email}`;
  const lines = [
    `A new ${typeLabel} submission arrived from the website.`,
    '',
    `Name: ${submission.name || ''}`,
    `Email: ${submission.email || ''}`,
    submission.company ? `Company: ${submission.company}` : '',
    submission.phone ? `Phone: ${submission.phone}` : '',
    '',
    'Message:',
    submission.message || '(none)',
    extra ? `\nOther fields:\n${extra}` : '',
    '',
    `Open the inbox: ${inboxUrl}`
  ].filter((line, index, arr) => line !== '' || (arr[index - 1] !== '' && arr[index - 1] !== undefined));

  const html = emailShell('New website form submission', `
    <p style="color:#334155;font-size:0.95rem;line-height:1.6;">A new <strong>${escapeHtml(typeLabel)}</strong> submission arrived from the website.</p>
    <p style="color:#334155;font-size:0.95rem;line-height:1.6;">
      <strong>Name:</strong> ${escapeHtml(submission.name || '')}<br>
      <strong>Email:</strong> ${escapeHtml(submission.email || '')}<br>
      ${submission.company ? `<strong>Company:</strong> ${escapeHtml(submission.company)}<br>` : ''}
      ${submission.phone ? `<strong>Phone:</strong> ${escapeHtml(submission.phone)}<br>` : ''}
    </p>
    <p style="color:#334155;font-size:0.95rem;line-height:1.6;white-space:pre-wrap;"><strong>Message:</strong><br>${escapeHtml(submission.message || '(none)')}</p>
    ${extra ? `<p style="color:#334155;font-size:0.9rem;line-height:1.6;white-space:pre-wrap;"><strong>Other fields:</strong><br>${escapeHtml(extra)}</p>` : ''}
    <p style="text-align:center;margin:24px 0;">
      <a href="${inboxUrl}" style="background:#d62b83;color:#ffffff;text-decoration:none;padding:12px 28px;border-radius:8px;font-weight:bold;display:inline-block;">Open submissions</a>
    </p>
  `);

  const results = [];
  for (const to of recipients) {
    results.push(await sendEmail({
      to,
      subject,
      html,
      text: lines.join('\n'),
      replyTo: submission.email
    }));
  }
  const sent = results.some((result) => result.sent);
  if (!sent) {
    console.error('Form notification email was not sent:', results.map((result) => result.reason).join(', '));
  }
  return { sent, results };
}

module.exports = { sendEmail, sendMagicLink, emailShell, isConfigured, notifyFormSubmission, formNotifyRecipients };
