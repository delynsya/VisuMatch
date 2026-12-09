import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { encrypt, decrypt, maskApiKey } from '../utils/crypto.js';

const prisma = new PrismaClient();

const LLM_PROVIDERS = ['gemini', 'openai', 'llm'] as const;
const MIN_KEY_LENGTH = 10;
const MAX_KEY_LENGTH = 255; // sama dengan kolom api_key VarChar(255)

interface CliOptions {
  dryRun: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { dryRun: false, help: false };

  for (const arg of argv) {
    switch (arg) {
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(
          `Argumen tidak dikenal: ${arg}. Key hanya dibaca dari environment NEW_LLM_API_KEY.`,
        );
    }
  }

  return options;
}

function printHelp(): void {
  console.log(`Mengganti key LLM (Gemini) yang disimpan terenkripsi di tabel API_Configurations.

Pemakaian:
  NEW_LLM_API_KEY=... npm run llm-key:set
  npm run llm-key:set -- --dry-run

Environment:
  NEW_LLM_API_KEY   Key baru. Wajib. Tidak boleh lewat argumen CLI.

Opsi:
  --dry-run         Tampilkan baris aktif yang akan dinonaktifkan tanpa mengubah data.
  --help            Tampilkan bantuan.

Key tidak pernah ditampilkan; hanya versi termask dan panjangnya.`);
}

function maskStoredKey(stored: string): string {
  try {
    return maskApiKey(decrypt(stored));
  } catch {
    return maskApiKey(stored);
  }
}

const keySchema = z
  .string({
    required_error: 'NEW_LLM_API_KEY wajib diisi.',
    invalid_type_error: 'NEW_LLM_API_KEY harus berupa teks.',
  })
  .superRefine((value, ctx) => {
    if (value.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'NEW_LLM_API_KEY tidak boleh kosong.',
      });
      return;
    }
    if (value !== value.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'NEW_LLM_API_KEY tidak boleh memiliki spasi/newline di awal atau akhir.',
      });
    }
    if (/\s/.test(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'NEW_LLM_API_KEY tidak boleh mengandung spasi, tab, atau newline.',
      });
    }
    if (value.length < MIN_KEY_LENGTH || value.length > MAX_KEY_LENGTH) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Panjang NEW_LLM_API_KEY harus antara ${MIN_KEY_LENGTH} dan ${MAX_KEY_LENGTH} karakter.`,
      });
    }
  });

function readNewKey(): string {
  const result = keySchema.safeParse(process.env.NEW_LLM_API_KEY);
  if (!result.success) {
    const detail = result.error.issues.map((issue) => issue.message).join(' ');
    throw new Error(detail || 'NEW_LLM_API_KEY tidak valid.');
  }
  return result.data;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const newKey = readNewKey();
  console.log(`Key baru: ${maskApiKey(newKey)} (panjang ${newKey.length} karakter)`);

  const activeRows = await prisma.aPI_Configurations.findMany({
    where: {
      provider_name: { in: [...LLM_PROVIDERS] },
      is_active: true,
    },
    orderBy: { config_id: 'asc' },
    select: { config_id: true, provider_name: true, api_key: true },
  });

  if (options.dryRun) {
    console.log('Mode --dry-run: tidak ada perubahan.');
    console.log(`Baris aktif yang akan dinonaktifkan (${activeRows.length}):`);
    for (const row of activeRows) {
      console.log(
        `- #${row.config_id} ${row.provider_name} ${maskStoredKey(row.api_key)}`,
      );
    }
    if (activeRows.length === 0) {
      console.log('- (tidak ada)');
    }
    return;
  }

  const result = await prisma.$transaction(async (tx) => {
    const deactivated = await tx.aPI_Configurations.updateMany({
      where: {
        provider_name: { in: [...LLM_PROVIDERS] },
        is_active: true,
      },
      data: { is_active: false },
    });

    const created = await tx.aPI_Configurations.create({
      data: {
        provider_name: 'gemini',
        api_key: encrypt(newKey),
        is_active: true,
      },
      select: { config_id: true, provider_name: true, api_key: true },
    });

    return { deactivatedIds: activeRows.map((row) => row.config_id), deactivated: deactivated.count, created };
  });

  const activeNow = await prisma.aPI_Configurations.findFirst({
    where: {
      provider_name: { in: [...LLM_PROVIDERS] },
      is_active: true,
    },
    orderBy: { config_id: 'desc' },
    select: { config_id: true, provider_name: true, api_key: true },
  });

  console.log('Selesai.');
  console.log(
    `Baris dinonaktifkan: ${result.deactivated}` +
      (result.deactivatedIds.length > 0
        ? ` (#${result.deactivatedIds.join(', #')})`
        : ''),
  );
  console.log(
    `Baris baru: #${result.created.config_id} ${result.created.provider_name} ${maskStoredKey(result.created.api_key)}`,
  );
  if (activeNow) {
    console.log(
      `Baris aktif sekarang: #${activeNow.config_id} ${activeNow.provider_name} ${maskStoredKey(activeNow.api_key)}`,
    );
  } else {
    console.log('Baris aktif sekarang: (tidak ada)');
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : 'Gagal mengganti key LLM.');
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
