import nodemailer, { Transporter } from 'nodemailer';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';

let transporter: Transporter | null = null;

export function maskEmail(email: string): string {
  if (!email || !email.includes('@')) return email || '';
  const [local, domain] = email.split('@');
  if (local.length <= 2) {
    return `${local[0]}***@${domain}`;
  }
  return `${local[0]}${'*'.repeat(local.length - 2)}${local[local.length - 1]}@${domain}`;
}

export function logSmtpConfigLengths(): void {
  const lengths = [
    `SMTP_HOST: len=${config.smtpHost.length}`,
    `SMTP_PORT: len=${String(config.smtpPort).length}`,
    `SMTP_SECURE: len=${String(config.smtpSecure).length}`,
    `SMTP_USER: len=${config.smtpUser.length}`,
    `SMTP_PASS: len=${config.smtpPass.length}`,
    `MAIL_FROM: len=${config.mailFrom.length}`,
  ];
  console.log(`[SMTP] Variabel terdeteksi (${lengths.join(', ')})`);
}

export function getEmptySmtpVariables(): string[] {
  const missing: string[] = [];
  if (!config.smtpHost) missing.push('SMTP_HOST');
  if (!config.smtpPort) missing.push('SMTP_PORT');
  if (config.smtpSecure === undefined || config.smtpSecure === null) missing.push('SMTP_SECURE');
  if (!config.smtpUser) missing.push('SMTP_USER');
  if (!config.smtpPass) missing.push('SMTP_PASS');
  if (!config.mailFrom) missing.push('MAIL_FROM');
  return missing;
}

export function isSmtpConfigured(): boolean {
  if (transporter) {
    return true;
  }
  const host = config.smtpHost.trim();
  const user = config.smtpUser.trim();
  const pass = config.smtpPass.trim();
  return Boolean(host || user || pass);
}

export function setTransporter(customTransporter: Transporter | null): void {
  transporter = customTransporter;
}

export function resetTransporter(): void {
  transporter = null;
}

export function getTransporter(): Transporter | null {
  if (transporter) {
    return transporter;
  }

  const host = config.smtpHost.trim();
  if (!host) {
    return null;
  }

  const transportConfig: any = {
    host,
    port: config.smtpPort,
    secure: config.smtpSecure,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  };

  if (config.smtpUser || config.smtpPass) {
    transportConfig.auth = {
      user: config.smtpUser,
      pass: config.smtpPass,
    };
  }

  transporter = nodemailer.createTransport(transportConfig);
  return transporter;
}

export async function verifySmtp(): Promise<boolean> {
  logSmtpConfigLengths();
  const emptyVars = getEmptySmtpVariables();
  const emptyMsg = emptyVars.length > 0 ? ` (variabel kosong: ${emptyVars.join(', ')})` : '';

  if (!isSmtpConfigured()) {
    console.warn(`[SMTP] Verifikasi gagal: SMTP belum dikonfigurasi${emptyMsg}`);
    return false;
  }

  const mailer = getTransporter();
  if (!mailer) {
    console.error(`[SMTP] Verifikasi gagal: Host SMTP belum dikonfigurasi${emptyMsg}`);
    return false;
  }

  try {
    await mailer.verify();
    console.log(`[SMTP] SMTP siap${emptyMsg}`);
    return true;
  } catch (error: any) {
    const errorCode = error?.code ? `[${error.code}] ` : '';
    const errorMessage = error?.message || String(error);
    console.error(`[SMTP] Verifikasi gagal: ${errorCode}${errorMessage}${emptyMsg}`);
    return false;
  }
}

export async function sendVerificationEmail(toEmail: string, code: string): Promise<void> {
  const isConfigured = isSmtpConfigured();

  if (!isConfigured) {
    console.warn('[SMTP] SMTP belum dikonfigurasi, kode dicetak di log');
    if (config.nodeEnv !== 'production') {
      console.log(`\n========================================`);
      console.log(`[MAILER DEV MODE] OTP Code for ${toEmail}: ${code}`);
      console.log(`========================================\n`);
    }
    return;
  }

  const masked = maskEmail(toEmail);
  console.log(`[SMTP] Pengiriman email verifikasi dimulai ke ${masked}`);

  const mailer = getTransporter();
  if (!mailer) {
    const errorCode = 'CONFIG_ERROR';
    const errorMessage = 'Host SMTP belum dikonfigurasi';
    console.error(`[SMTP] Pengiriman email verifikasi gagal ke ${masked}: [${errorCode}] ${errorMessage}`);
    throw new AppError(502, 'EMAIL_SEND_FAILED', 'Gagal mengirim email verifikasi');
  }

  const html = `
    <!DOCTYPE html>
    <html lang="id">
    <head>
      <meta charset="UTF-8">
      <title>Verifikasi Email VisuMatch</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f4f4f7; color: #333333; margin: 0; padding: 20px; }
        .container { max-width: 520px; margin: 0 auto; background-color: #ffffff; padding: 32px; border-radius: 8px; border: 1px solid #e2e8f0; }
        .header { text-align: center; margin-bottom: 24px; }
        .title { font-size: 22px; font-weight: bold; color: #1e293b; }
        .code-box { background-color: #f1f5f9; border-radius: 6px; padding: 18px; text-align: center; margin: 24px 0; font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #2563eb; }
        .footer { font-size: 13px; color: #64748b; line-height: 1.5; margin-top: 24px; text-align: center; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <div class="title">Verifikasi Akun VisuMatch</div>
        </div>
        <p>Halo,</p>
        <p>Gunakan kode verifikasi berikut untuk mengonfirmasi email dan mengaktifkan akun Anda:</p>
        <div class="code-box">${code}</div>
        <p class="footer">
          Kode ini <strong>berlaku 10 menit</strong>.<br>
          Abaikan jika bukan Anda yang meminta pendaftaran ini.
        </p>
      </div>
    </body>
    </html>
  `;

  try {
    const info = await mailer.sendMail({
      from: config.mailFrom,
      to: toEmail,
      subject: 'Kode Verifikasi Email VisuMatch',
      html,
    });
    console.log(`[SMTP] Pengiriman email verifikasi sukses ke ${masked} (messageId: ${info.messageId})`);
  } catch (error: any) {
    const errorCode = error?.code || error?.responseCode || 'SEND_ERROR';
    const errorMessage = error?.message || String(error);
    console.error(`[SMTP] Pengiriman email verifikasi gagal ke ${masked}: [${errorCode}] ${errorMessage}`);
    throw new AppError(502, 'EMAIL_SEND_FAILED', 'Gagal mengirim email verifikasi');
  }
}

export async function sendPremiumExpiryEmail(
  toEmail: string,
  username: string,
  expiresAt: Date,
  daysLeft: number,
  renewalOrderId: string | null = null,
  renewalUrl: string | null = null,
): Promise<void> {
  const isConfigured = isSmtpConfigured();
  const masked = maskEmail(toEmail);
  const expiryLabel = new Date(expiresAt).toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });

  if (!isConfigured) {
    console.warn('[SMTP] SMTP belum dikonfigurasi, email pengingat Premium dicetak di log');
    if (config.nodeEnv !== 'production') {
      console.log(
        `[MAILER DEV MODE] Premium expiry reminder for ${toEmail}: expires ${expiryLabel} (${daysLeft} hari lagi), renewal=${renewalOrderId || '-'}`,
      );
    }
    return;
  }

  const mailer = getTransporter();
  if (!mailer) {
    throw new AppError(502, 'EMAIL_SEND_FAILED', 'Gagal mengirim email pengingat');
  }

  const renewalBlock = renewalOrderId
    ? `<p>Perpanjangan otomatis Anda sedang diproses. Selesaikan pembayaran invoice <strong>${renewalOrderId}</strong>${
        renewalUrl ? ` melalui <a href="${renewalUrl}">halaman pembayaran Midtrans</a>` : ' di halaman Langganan'
      } agar Premium tetap aktif.</p>`
    : `<p>Buka halaman Langganan untuk memperpanjang Premium sebelum masa aktif berakhir.</p>`;

  const html = `
    <!DOCTYPE html>
    <html lang="id">
    <head>
      <meta charset="UTF-8">
      <title>Pengingat Premium VisuMatch</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f4f4f7; color: #333333; margin: 0; padding: 20px; }
        .container { max-width: 520px; margin: 0 auto; background-color: #ffffff; padding: 32px; border-radius: 8px; border: 1px solid #e2e8f0; }
        .title { font-size: 20px; font-weight: bold; color: #1e293b; margin-bottom: 16px; }
        .highlight { background-color: #f1f5f9; border-radius: 6px; padding: 14px; margin: 20px 0; color: #2563eb; font-weight: bold; }
        .footer { font-size: 13px; color: #64748b; line-height: 1.5; margin-top: 24px; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="title">Premium VisuMatch akan berakhir</div>
        <p>Halo ${username || 'Creator'},</p>
        <p>Paket Premium Anda akan berakhir pada:</p>
        <div class="highlight">${expiryLabel} (${daysLeft} hari lagi)</div>
        ${renewalBlock}
        <p>Setelah masa aktif berakhir, akun otomatis kembali ke paket Free (720p + watermark).</p>
        <p class="footer">Email ini dikirim otomatis oleh VisuMatch. Abaikan jika Anda sudah memperpanjang.</p>
      </div>
    </body>
    </html>
  `;

  try {
    const info = await mailer.sendMail({
      from: config.mailFrom,
      to: toEmail,
      subject: 'Premium VisuMatch akan berakhir',
      html,
    });
    console.log(`[SMTP] Email pengingat Premium terkirim ke ${masked} (messageId: ${info.messageId})`);
  } catch (error: any) {
    const errorCode = error?.code || error?.responseCode || 'SEND_ERROR';
    const errorMessage = error?.message || String(error);
    console.error(`[SMTP] Email pengingat Premium gagal ke ${masked}: [${errorCode}] ${errorMessage}`);
    throw new AppError(502, 'EMAIL_SEND_FAILED', 'Gagal mengirim email pengingat');
  }
}