import fsp from 'fs/promises';
import path from 'path';
import readline from 'readline/promises';
import { stdin as input, stdout as output } from 'process';
import { PrismaClient, Role } from '@prisma/client';
import { config } from '../config/env.js';
import {
  collectProjectBrollIds,
  deleteUnreferencedBrollRows,
  removeOrphanBrollFiles,
} from '../services/brollStorageService.js';
import { transcriptionCacheUserDir } from '../services/transcriptionService.js';

const prisma = new PrismaClient();
const STORAGE_ROOT = path.resolve(config.storageRoot);

interface CliOptions {
  emails: string[];
  all: boolean;
  keepUsernames: string[];
  dryRun: boolean;
  help: boolean;
}

interface UserRow {
  user_id: number;
  username: string;
  email: string | null;
  role: Role;
  plan: string;
  is_active: boolean;
  deleted_at: Date | null;
  avatar_path: string | null;
}

interface MovedPath {
  original: string;
  quarantined: string;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    emails: [],
    all: false,
    keepUsernames: [],
    dryRun: false,
    help: false,
  };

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
      case '--email': {
        const value = readValue();
        if (!value) throw new Error('--email membutuhkan nilai.');
        options.emails.push(value);
        break;
      }
      case '--all':
        options.all = true;
        break;
      case '--keep-username': {
        const value = readValue();
        if (!value) throw new Error('--keep-username membutuhkan nilai.');
        options.keepUsernames.push(value);
        break;
      }
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        if (arg.startsWith('--')) {
          throw new Error(`Argumen tidak dikenal: ${arg}`);
        }
        options.emails.push(arg);
        break;
    }
  }

  return options;
}

function printHelp(): void {
  console.log(`Menghapus akun demo beserta data terkait.

Pemakaian:
  npm run user:delete-demo -- --email <email> [--dry-run]
  npm run user:delete-demo -- --all --keep-username Fansya --keep-username <admin> [--dry-run]

Opsi:
  --email <email>          Email akun yang dihapus. Bisa diulang atau diberikan sebagai argumen posisi.
  --all                    Pilih semua user, kecuali username pada --keep-username.
  --keep-username <nama>   Username yang tidak boleh dihapus. Bisa diulang.
  --dry-run                Tampilkan ringkasan dan file yang akan dihapus tanpa mengubah apa pun.
  --help                   Tampilkan bantuan.

Contoh:
  npm run user:delete-demo -- --email creator@visumatch.local --dry-run
  npm run user:delete-demo -- --all --keep-username Fansya --keep-username adminbaru --dry-run

Script menolak menghapus admin aktif terakhir dan menolak menghapus aset internal
yang masih dipakai timeline user lain.`);
}

function maskEmail(email: string | null): string {
  if (!email) return '-';
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  return `${local.slice(0, 2)}***@${domain}`;
}

function resolveStoragePath(relativePath: string): string | null {
  const absolute = path.resolve(STORAGE_ROOT, relativePath);
  if (absolute !== STORAGE_ROOT && !absolute.startsWith(`${STORAGE_ROOT}${path.sep}`)) {
    return null;
  }
  return absolute;
}

function relativeToStorage(absolutePath: string): string {
  return path.relative(STORAGE_ROOT, absolutePath).split(path.sep).join('/');
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function movePath(source: string, destination: string): Promise<void> {
  try {
    await fsp.rename(source, destination);
  } catch (error: any) {
    if (error?.code !== 'EXDEV') throw error;
    await fsp.cp(source, destination, { recursive: true });
    await fsp.rm(source, { recursive: true, force: true });
  }
}

async function restoreMovedPaths(moved: MovedPath[]): Promise<void> {
  for (const item of [...moved].reverse()) {
    await fsp.mkdir(path.dirname(item.original), { recursive: true }).catch(() => undefined);
    await movePath(item.quarantined, item.original).catch(() => undefined);
  }
}

async function quarantinePaths(paths: string[], trashRoot: string): Promise<MovedPath[]> {
  const moved: MovedPath[] = [];
  await fsp.mkdir(trashRoot, { recursive: true });

  try {
    let index = 0;
    for (const original of paths) {
      if (!(await pathExists(original))) continue;
      const destination = path.join(
        trashRoot,
        `${String(index).padStart(4, '0')}_${path.basename(original)}`,
      );
      index += 1;
      await movePath(original, destination);
      moved.push({ original, quarantined: destination });
    }
  } catch (error) {
    await restoreMovedPaths(moved);
    throw error;
  }

  return moved;
}

async function confirmDeletion(targets: UserRow[]): Promise<boolean> {
  if (!input.isTTY) {
    throw new Error(
      'Konfirmasi interaktif dibutuhkan. Jalankan di terminal, atau gunakan --dry-run.',
    );
  }

  const expected =
    targets.length === 1 ? targets[0].email || targets[0].username : 'DELETE ALL';

  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(`Ketik "${expected}" untuk melanjutkan: `);
    return answer.trim() === expected;
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  if (options.all && options.emails.length > 0) {
    throw new Error('Gunakan --all atau --email, bukan keduanya.');
  }
  if (!options.all && options.emails.length === 0) {
    throw new Error('Tentukan --email <email> atau --all --keep-username <username>.');
  }

  const allUsers = (await prisma.users.findMany({
    select: {
      user_id: true,
      username: true,
      email: true,
      role: true,
      plan: true,
      is_active: true,
      deleted_at: true,
      avatar_path: true,
    },
    orderBy: { user_id: 'asc' },
  })) as UserRow[];

  const keepNames = new Set(options.keepUsernames.map((name) => name.trim().toLowerCase()));
  const missingKeepNames = [...keepNames].filter(
    (name) => !allUsers.some((user) => user.username.toLowerCase() === name),
  );
  if (missingKeepNames.length > 0) {
    throw new Error(
      `Username yang dipertahankan tidak ditemukan: ${missingKeepNames.join(', ')}.`,
    );
  }

  const keptUsers = allUsers.filter((user) => keepNames.has(user.username.toLowerCase()));
  let targets: UserRow[];

  if (options.all) {
    targets = allUsers.filter((user) => !keepNames.has(user.username.toLowerCase()));
  } else {
    const requestedEmails = new Set(options.emails.map((email) => email.trim().toLowerCase()));
    targets = allUsers.filter(
      (user) => user.email !== null && requestedEmails.has(user.email.toLowerCase()),
    );

    const foundEmails = new Set(
      targets.map((user) => (user.email || '').toLowerCase()).filter(Boolean),
    );
    const missingEmails = [...requestedEmails].filter((email) => !foundEmails.has(email));
    if (missingEmails.length > 0) {
      throw new Error(`Email tidak ditemukan: ${missingEmails.join(', ')}.`);
    }

    const keptTarget = targets.find((user) => keepNames.has(user.username.toLowerCase()));
    if (keptTarget) {
      throw new Error(
        `Akun ${keptTarget.username} ada di daftar keep-username dan tidak boleh dihapus.`,
      );
    }
  }

  if (targets.length === 0) {
    console.log('Tidak ada akun yang akan dihapus.');
    return;
  }

  const targetIds = targets.map((user) => user.user_id);
  const activeAdmins = allUsers.filter(
    (user) => user.role === Role.Admin && user.is_active && !user.deleted_at,
  );
  const targetedActiveAdminIds = new Set(
    targets
      .filter((user) => user.role === Role.Admin && user.is_active && !user.deleted_at)
      .map((user) => user.user_id),
  );
  const remainingAdmins = activeAdmins.filter(
    (user) => !targetedActiveAdminIds.has(user.user_id),
  );

  if (targetedActiveAdminIds.size > 0 && remainingAdmins.length === 0) {
    throw new Error(
      'Penghapusan dibatalkan: akun ini satu-satunya Admin aktif. Buat/promosikan Admin lain terlebih dahulu.',
    );
  }

  const projects = await prisma.projects.findMany({
    where: { user_id: { in: targetIds } },
    select: { project_id: true, user_id: true, project_name: true },
  });
  const projectIds = projects.map((project) => project.project_id);
  const projectOwner = new Map(projects.map((project) => [project.project_id, project.user_id]));
  // Collect B-Roll references before the timeline rows are removed so shared
  // downloaded clips can be garbage-collected afterwards.
  const brollIds = await collectProjectBrollIds(projectIds).catch(() => []);

  const exportJobs = projectIds.length
    ? await prisma.exportJob.findMany({
        where: { project_id: { in: projectIds }, file_path: { not: null } },
        select: { job_id: true, project_id: true, file_path: true },
      })
    : [];

  const assets = await prisma.internal_Assets.findMany({
    where: { uploaded_by: { in: targetIds } },
    select: { asset_id: true, uploaded_by: true, title: true, file_path: true },
  });
  const assetIds = assets.map((asset) => asset.asset_id);

  const blockingRefs = assetIds.length
    ? await prisma.timeline_EDL.findMany({
        where: {
          asset_id: { in: assetIds },
          project: { user_id: { notIn: targetIds } },
        },
        select: {
          edl_id: true,
          project_id: true,
          asset: { select: { title: true } },
        },
      })
    : [];

  if (blockingRefs.length > 0) {
    const details = blockingRefs
      .map(
        (ref) =>
          `asset "${ref.asset?.title || 'tanpa judul'}" (EDL #${ref.edl_id}, project #${ref.project_id})`,
      )
      .join('; ');
    throw new Error(
      `Penghapusan dibatalkan: aset internal akun target masih dipakai timeline user lain: ${details}.`,
    );
  }

  const [transactionCounts, verificationCounts] = await Promise.all([
    prisma.paymentTransaction.groupBy({
      by: ['user_id'],
      where: { user_id: { in: targetIds } },
      _count: { _all: true },
    }),
    prisma.email_Verifications.groupBy({
      by: ['user_id'],
      where: { user_id: { in: targetIds } },
      _count: { _all: true },
    }),
  ]);

  const transactionCountByUser = new Map(
    transactionCounts.map((row) => [row.user_id, row._count._all]),
  );
  const verificationCountByUser = new Map(
    verificationCounts.map((row) => [row.user_id, row._count._all]),
  );
  const projectCountByUser = new Map<number, number>();
  for (const project of projects) {
    projectCountByUser.set(project.user_id, (projectCountByUser.get(project.user_id) || 0) + 1);
  }
  const assetCountByUser = new Map<number, number>();
  for (const asset of assets) {
    assetCountByUser.set(asset.uploaded_by, (assetCountByUser.get(asset.uploaded_by) || 0) + 1);
  }
  const exportCountByUser = new Map<number, number>();
  for (const job of exportJobs) {
    const ownerId = projectOwner.get(job.project_id);
    if (ownerId === undefined) continue;
    exportCountByUser.set(ownerId, (exportCountByUser.get(ownerId) || 0) + 1);
  }

  const fileCandidates = new Set<string>();
  for (const project of projects) {
    fileCandidates.add(path.join(STORAGE_ROOT, 'aroll', String(project.project_id)));
    fileCandidates.add(path.join(STORAGE_ROOT, 'audio-context', String(project.project_id)));
    fileCandidates.add(
      path.join(STORAGE_ROOT, 'project-editor', `${project.project_id}.json`),
    );
  }
  for (const job of exportJobs) {
    const absolute = job.file_path ? resolveStoragePath(job.file_path) : null;
    if (absolute) fileCandidates.add(absolute);
  }
  for (const asset of assets) {
    const absolute = resolveStoragePath(asset.file_path);
    if (absolute) fileCandidates.add(absolute);
  }
  for (const user of targets) {
    if (!user.avatar_path) continue;
    const absolute = resolveStoragePath(user.avatar_path);
    if (absolute) fileCandidates.add(absolute);
  }
  // Cached transcripts (lyrics) are per user; remove the whole user directory.
  for (const user of targets) {
    fileCandidates.add(transcriptionCacheUserDir(user.user_id));
  }

  const existingFiles: string[] = [];
  for (const candidate of fileCandidates) {
    if (await pathExists(candidate)) existingFiles.push(candidate);
  }
  existingFiles.sort();

  console.log('=== Ringkasan penghapusan ===');
  console.log(`Target: ${targets.length} akun`);
  for (const user of targets) {
    console.log(
      `- ${user.username} (${user.role}, ${user.plan}, ${maskEmail(user.email)}) | ` +
        `project: ${projectCountByUser.get(user.user_id) || 0} | ` +
        `transaksi: ${transactionCountByUser.get(user.user_id) || 0} | ` +
        `aset: ${assetCountByUser.get(user.user_id) || 0} | ` +
        `ekspor: ${exportCountByUser.get(user.user_id) || 0} | ` +
        `verifikasi email: ${verificationCountByUser.get(user.user_id) || 0} | ` +
        `avatar: ${user.avatar_path ? 'ada' : 'tidak'}`,
    );
  }

  if (keptUsers.length > 0) {
    console.log('Dipertahankan:');
    for (const user of keptUsers) {
      console.log(`- ${user.username} (${user.role}, ${user.plan}, ${maskEmail(user.email)})`);
    }
  }

  console.log(
    `Total: ${projects.length} project, ${exportJobs.length} ekspor, ` +
      `${assets.length} aset internal, ` +
      `${[...transactionCountByUser.values()].reduce((sum, value) => sum + value, 0)} transaksi, ` +
      `${[...verificationCountByUser.values()].reduce((sum, value) => sum + value, 0)} verifikasi email.`,
  );

  if (existingFiles.length > 0) {
    console.log(`File/direktori yang akan dihapus (${existingFiles.length}):`);
    for (const file of existingFiles) {
      console.log(`- ${relativeToStorage(file)}`);
    }
  } else {
    console.log('Tidak ada file/direktori terkait di storage.');
  }

  console.log(
    'Catatan: External_BRoll adalah katalog global tanpa relasi user; baris yang tidak lagi dipakai timeline dibiarkan.',
  );

  if (options.dryRun) {
    console.log('Mode --dry-run: tidak ada perubahan.');
    return;
  }

  const confirmed = await confirmDeletion(targets);
  if (!confirmed) {
    console.log('Dibatalkan. Tidak ada perubahan.');
    return;
  }

  const trashRoot = path.join(
    STORAGE_ROOT,
    '.deletion-trash',
    `${Date.now()}-${process.pid}`,
  );

  let moved: MovedPath[] = [];
  if (existingFiles.length > 0) {
    moved = await quarantinePaths(existingFiles, trashRoot);
  }

  let result: {
    projects: number;
    assets: number;
    verifications: number;
    transactions: number;
    users: number;
  };
  try {
    result = await prisma.$transaction(
      async (tx) => {
        const deletedProjects = projectIds.length
          ? await tx.projects.deleteMany({ where: { project_id: { in: projectIds } } })
          : { count: 0 };
        const deletedAssets = assetIds.length
          ? await tx.internal_Assets.deleteMany({ where: { asset_id: { in: assetIds } } })
          : { count: 0 };
        const deletedVerifications = await tx.email_Verifications.deleteMany({
          where: { user_id: { in: targetIds } },
        });
        const deletedTransactions = await tx.paymentTransaction.deleteMany({
          where: { user_id: { in: targetIds } },
        });
        const deletedUsers = await tx.users.deleteMany({
          where: { user_id: { in: targetIds } },
        });

        return {
          projects: deletedProjects.count,
          assets: deletedAssets.count,
          verifications: deletedVerifications.count,
          transactions: deletedTransactions.count,
          users: deletedUsers.count,
        };
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (moved.length > 0) {
      await restoreMovedPaths(moved);
    }
    throw error;
  }

  if (moved.length > 0) {
    try {
      await fsp.rm(trashRoot, { recursive: true, force: true });
    } catch {
      console.warn(
        `DB sudah dihapus, tetapi file karantina gagal dibersihkan: ${relativeToStorage(trashRoot)}`,
      );
    }
  }

  // B-Roll downloads are shared between users, so only remove rows/files that
  // are no longer referenced by any remaining timeline.
  try {
    const removedRows = await deleteUnreferencedBrollRows(brollIds);
    const removedFiles = await removeOrphanBrollFiles();
    if (removedRows > 0 || removedFiles > 0) {
      console.log(
        `B-Roll cleanup: ${removedRows} baris katalog, ${removedFiles} file tidak terpakai dihapus.`,
      );
    }
  } catch (error) {
    console.warn(
      `DB sudah dihapus, tetapi cleanup file B-Roll gagal: ${
        error instanceof Error ? error.message : 'unknown error'
      }`,
    );
  }

  console.log(
    `Selesai: ${result.users} user, ${result.projects} project, ${result.assets} aset, ` +
      `${result.transactions} transaksi, ${result.verifications} verifikasi email dihapus.`,
  );
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : 'Gagal menghapus akun.');
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
