import bcrypt from 'bcrypt';
import { z } from 'zod';
import { Prisma, PrismaClient, Role, Plan } from '@prisma/client';
import { config } from '../config/env.js';

const prisma = new PrismaClient();

interface CliOptions {
  email?: string;
  username?: string;
  name?: string;
  password?: string;
  plan?: string;
  help: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { help: false };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const [flag, inlineValue] = arg.includes('=') ? arg.split('=', 2) : [arg, undefined];
    const readValue = (): string | undefined => {
      if (inlineValue !== undefined) return inlineValue;
      const next = argv[index + 1];
      if (!next || next.startsWith('--')) return undefined;
      index += 1;
      return next;
    };

    switch (flag) {
      case '--email':
        options.email = readValue();
        break;
      case '--username':
        options.username = readValue();
        break;
      case '--name':
        options.name = readValue();
        break;
      case '--password':
        options.password = readValue();
        break;
      case '--plan':
        options.plan = readValue();
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(`Argumen tidak dikenal: ${arg}`);
    }
  }

  return options;
}

function sanitizeUsername(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);
}

function printHelp(): void {
  console.log(`Membuat akun Admin baru.

Pemakaian:
  npm run admin:create -- [opsi]

Environment:
  ADMIN_EMAIL       Email admin (wajib)
  ADMIN_USERNAME    Username admin (disarankan)
  ADMIN_NAME        Nama alternatif untuk membentuk username
  ADMIN_PASSWORD    Password admin minimal 12 karakter (wajib)
  ADMIN_PLAN        free atau premium (default: free)

Opsi CLI:
  --email <email>
  --username <username>
  --name <nama>
  --password <password>   Tidak disarankan karena terlihat di riwayat shell
  --plan <free|premium>
  --help

Script tidak menimpa akun yang sudah ada.`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const email = (options.email || config.adminEmail || '').trim();
  const password = options.password || config.adminPassword || '';
  const planRaw = (options.plan || process.env.ADMIN_PLAN || 'free').trim().toLowerCase();
  const usernameSource =
    options.username ||
    config.adminUsername ||
    options.name ||
    process.env.ADMIN_NAME ||
    email.split('@')[0] ||
    '';
  const username = sanitizeUsername(usernameSource);

  const emailResult = z.string().email('Email tidak valid').max(255).safeParse(email);
  if (!emailResult.success) {
    throw new Error('ADMIN_EMAIL/--email wajib diisi dan harus berupa email yang valid.');
  }

  const passwordResult = z
    .string()
    .min(12, 'Password minimal 12 karakter.')
    .max(128, 'Password maksimal 128 karakter.')
    .safeParse(password);
  if (!passwordResult.success) {
    throw new Error(
      'ADMIN_PASSWORD/--password wajib diisi dan minimal 12 karakter.',
    );
  }

  const usernameResult = z
    .string()
    .min(3, 'Username minimal 3 karakter.')
    .max(50, 'Username maksimal 50 karakter.')
    .regex(/^[a-zA-Z0-9_]+$/, 'Username hanya boleh huruf, angka, dan underscore.')
    .safeParse(username);
  if (!usernameResult.success) {
    throw new Error(
      'Username tidak valid. Set ADMIN_USERNAME atau ADMIN_NAME yang menghasilkan 3-50 karakter alfanumerik/underscore.',
    );
  }

  const planResult = z.enum(['free', 'premium']).safeParse(planRaw);
  if (!planResult.success) {
    throw new Error('ADMIN_PLAN/--plan harus bernilai free atau premium.');
  }

  const existingByEmail = await prisma.users.findUnique({
    where: { email: emailResult.data },
    select: { user_id: true, username: true, role: true },
  });

  if (existingByEmail) {
    if (existingByEmail.role === Role.Admin) {
      console.log(
        `Akun admin dengan email tersebut sudah ada (username: ${existingByEmail.username}). Tidak ada perubahan.`,
      );
      return;
    }

    throw new Error(
      `Email tersebut sudah dipakai akun non-admin (username: ${existingByEmail.username}). Tidak menimpa akun yang ada. Gunakan email lain.`,
    );
  }

  const existingByUsername = await prisma.users.findUnique({
    where: { username: usernameResult.data },
    select: { user_id: true, email: true },
  });

  if (existingByUsername) {
    throw new Error(
      `Username "${usernameResult.data}" sudah dipakai. Set ADMIN_USERNAME/--username lain.`,
    );
  }

  const passwordHash = await bcrypt.hash(passwordResult.data, 10);

  const created = await prisma.users.create({
    data: {
      username: usernameResult.data,
      email: emailResult.data,
      password_hash: passwordHash,
      role: Role.Admin,
      plan: planResult.data as Plan,
      email_verified_at: new Date(),
      is_active: true,
    },
    select: {
      user_id: true,
      username: true,
      role: true,
      plan: true,
    },
  });

  console.log(
    `Admin berhasil dibuat: username=${created.username}, role=${created.role}, plan=${created.plan}.`,
  );
  console.log('Login memakai email atau username tersebut dan password dari environment.');
}

main()
  .catch((error) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      console.error('Gagal membuat admin: email atau username sudah dipakai (unique constraint).');
    } else {
      console.error(error instanceof Error ? error.message : 'Gagal membuat admin.');
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
