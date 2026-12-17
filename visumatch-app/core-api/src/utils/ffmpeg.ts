import { spawn, spawnSync } from 'child_process';
import { config } from '../config/env.js';

const MAX_CAPTURED_OUTPUT = 64 * 1024;
const commandAvailability = new Map<string, boolean>();

export class FfmpegNotFoundError extends Error {
  public readonly binary: string;

  constructor(binary: string) {
    super(`Binary "${binary}" tidak ditemukan. Pastikan FFmpeg terpasang dan ada di PATH, atau set FFMPEG_PATH/FFPROBE_PATH.`);
    this.name = 'FfmpegNotFoundError';
    this.binary = binary;
  }
}

export class FfmpegRunError extends Error {
  public readonly code: number | null;
  public readonly stderr: string;
  public readonly command: string;
  /** True when the OS likely killed FFmpeg for exceeding its memory cap. */
  public readonly isOutOfMemory: boolean;

  constructor(command: string, code: number | null, stderr: string, isOutOfMemory = false) {
    super(`FFmpeg gagal (exit code ${code ?? 'unknown'})`);
    this.name = 'FfmpegRunError';
    this.code = code;
    this.stderr = stderr;
    this.command = command;
    this.isOutOfMemory = isOutOfMemory;
  }
}

export class FfmpegTimeoutError extends Error {
  public readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Render timeout setelah ${timeoutMs} ms`);
    this.name = 'FfmpegTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export class FfmpegAbortedError extends Error {
  constructor() {
    super('Render dibatalkan');
    this.name = 'FfmpegAbortedError';
  }
}

function looksLikeOutOfMemory(code: number | null, signal: NodeJS.Signals | null, stderr: string): boolean {
  if (code === 137) return true;
  if (signal === 'SIGKILL') return true;
  return /out of memory|oom-kill|cannot allocate memory|killed process|memorymax|failed with result 'oom/i.test(
    stderr,
  );
}

export interface LowPriorityAvailability {
  nice: boolean;
  ionice: boolean;
  systemdRun: boolean;
}

export interface LowPriorityOptions {
  platform: NodeJS.Platform;
  enabled: boolean;
  niceLevel: number;
  ioniceClass: number;
  ioniceLevel: number;
  systemdScope: boolean;
  memoryMax: string;
  cpuQuota: string;
  availability: LowPriorityAvailability;
}

export interface ResolvedCommand {
  command: string;
  args: string[];
  wrapper: 'systemd-run' | 'nice/ionice' | null;
}

function safeNonNegativeInt(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

function safeMemoryMax(value: unknown): string {
  const text = String(value ?? '').trim();
  return /^\d+[KMGTP]?$/i.test(text) ? text : '1500M';
}

function safeCpuQuota(value: unknown): string {
  const text = String(value ?? '').trim();
  return /^\d+(?:\.\d+)?%$/.test(text) ? text : '100%';
}

/**
 * Build the command used to launch FFmpeg. On Linux (when available) it is run
 * at low priority through nice/ionice and a transient systemd scope with a
 * memory and CPU cap. Everywhere else (including Windows) it falls back to the
 * plain FFmpeg command, so a missing wrapper can never break export.
 */
export function composeLowPriorityCommand(
  ffmpegPath: string,
  args: string[],
  options: LowPriorityOptions,
): ResolvedCommand {
  const ffmpeg = [ffmpegPath, ...args];

  if (options.platform !== 'linux' || !options.enabled) {
    return { command: ffmpegPath, args: [...args], wrapper: null };
  }

  let inner = ffmpeg;
  let wrapper: ResolvedCommand['wrapper'] = null;

  if (options.availability.nice) {
    inner = [
      'nice',
      '-n',
      String(safeNonNegativeInt(options.niceLevel, 10)),
      ...inner,
    ];
    wrapper = 'nice/ionice';
  }
  if (options.availability.ionice) {
    inner = [
      'ionice',
      '-c',
      String(safeNonNegativeInt(options.ioniceClass, 2)),
      '-n',
      String(safeNonNegativeInt(options.ioniceLevel, 7)),
      ...inner,
    ];
    wrapper = 'nice/ionice';
  }
  if (options.systemdScope && options.availability.systemdRun) {
    inner = [
      'systemd-run',
      '--scope',
      '--quiet',
      '--collect',
      '-p',
      `MemoryMax=${safeMemoryMax(options.memoryMax)}`,
      '-p',
      `CPUQuota=${safeCpuQuota(options.cpuQuota)}`,
      '--',
      ...inner,
    ];
    wrapper = 'systemd-run';
  }

  if (wrapper === null) {
    return { command: ffmpegPath, args: [...args], wrapper: null };
  }
  return { command: inner[0], args: inner.slice(1), wrapper };
}

function isCommandAvailable(command: string): boolean {
  if (process.platform !== 'linux') return false;
  const cached = commandAvailability.get(command);
  if (cached !== undefined) return cached;
  let available = false;
  try {
    const result = spawnSync(command, ['--version'], {
      stdio: 'ignore',
      timeout: 2000,
      windowsHide: true,
    });
    available = result.error === undefined && result.status === 0;
  } catch {
    available = false;
  }
  commandAvailability.set(command, available);
  return available;
}

function resolveLowPriorityCommand(args: string[]): ResolvedCommand {
  return composeLowPriorityCommand(config.ffmpegPath, args, {
    platform: process.platform,
    enabled: config.exportLowPriority !== false,
    niceLevel: Number(config.exportNiceLevel ?? 10),
    ioniceClass: Number(config.exportIoniceClass ?? 2),
    ioniceLevel: Number(config.exportIoniceLevel ?? 7),
    systemdScope: config.exportSystemdScope !== false,
    memoryMax: String(config.exportMemoryMax || '1500M'),
    cpuQuota: String(config.exportCpuQuota || '150%'),
    availability: {
      nice: isCommandAvailable('nice'),
      ionice: isCommandAvailable('ionice'),
      systemdRun: isCommandAvailable('systemd-run'),
    },
  });
}

function killProcessTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } catch {
      // ignore
    }
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

interface BinaryResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runBinary(binary: string, args: string[], timeoutMs = 10000): Promise<BinaryResult> {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer: NodeJS.Timeout | null = null;

    const child = spawn(binary, args, { windowsHide: true });

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    };

    timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish(() => reject(new Error(`Timeout menjalankan ${binary}`)));
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_CAPTURED_OUTPUT) stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURED_OUTPUT) stderr += chunk.toString();
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') {
        finish(() => reject(new FfmpegNotFoundError(binary)));
        return;
      }
      finish(() => reject(err));
    });
    child.on('close', (code) => {
      finish(() => resolve({ code, stdout, stderr }));
    });
  });
}

export interface BinaryAvailability {
  available: boolean;
  binary: string;
  version: string | null;
  error: string | null;
}

export async function checkFfmpeg(): Promise<BinaryAvailability> {
  return checkBinary(config.ffmpegPath, ['-version']);
}

export async function checkFfprobe(): Promise<BinaryAvailability> {
  return checkBinary(config.ffprobePath, ['-version']);
}

async function checkBinary(binary: string, args: string[]): Promise<BinaryAvailability> {
  try {
    const result = await runBinary(binary, args, 5000);
    const firstLine = result.stdout.split(/\r?\n/).find(Boolean) || null;
    return {
      available: result.code === 0,
      binary,
      version: result.code === 0 ? firstLine : null,
      error: result.code === 0 ? null : result.stderr.trim() || `Exit code ${result.code}`,
    };
  } catch (err) {
    return {
      available: false,
      binary,
      version: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface FfmpegRunOptions {
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onStderr?: (chunk: string) => void;
  onProgress?: (seconds: number) => void;
}

export interface FfmpegRunResult {
  code: number;
  stderr: string;
}

export function runFfmpeg(args: string[], options: FfmpegRunOptions = {}): Promise<FfmpegRunResult> {
  const resolved = resolveLowPriorityCommand(args);
  const command = `${resolved.command} ${resolved.args.join(' ')}`;

  return new Promise((resolve, reject) => {
    let stderr = '';
    let stdoutBuffer = '';
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    let abortHandler: (() => void) | null = null;

    const child = spawn(resolved.command, resolved.args, {
      cwd: options.cwd,
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (abortHandler && options.signal) {
        options.signal.removeEventListener('abort', abortHandler);
      }
      fn();
    };

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        killProcessTree(child);
        finish(() => reject(new FfmpegTimeoutError(options.timeoutMs!)));
      }, options.timeoutMs);
    }

    if (options.signal) {
      abortHandler = () => {
        killProcessTree(child);
        finish(() => reject(new FfmpegAbortedError()));
      };
      if (options.signal.aborted) {
        child.on('error', () => undefined);
        abortHandler();
        return;
      }
      options.signal.addEventListener('abort', abortHandler, { once: true });
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const value = Number(line.slice('out_time_us='.length));
          if (Number.isFinite(value) && value >= 0 && options.onProgress) {
            options.onProgress(value / 1_000_000);
          }
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      if (stderr.length < MAX_CAPTURED_OUTPUT * 4) stderr += text;
      if (options.onStderr) options.onStderr(text);
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') {
        finish(() => reject(new FfmpegNotFoundError(resolved.command)));
        return;
      }
      finish(() => reject(err));
    });

    child.on('close', (code, signal) => {
      finish(() => {
        if (code !== 0) {
          reject(
            new FfmpegRunError(
              command,
              code,
              stderr,
              looksLikeOutOfMemory(code, signal, stderr),
            ),
          );
          return;
        }
        resolve({ code: code ?? 0, stderr });
      });
    });
  });
}

export interface ProbeResult {
  duration: number;
  hasVideo: boolean;
  hasAudio: boolean;
  width: number | null;
  height: number | null;
  formatName: string | null;
  formatLongName: string | null;
}

export async function probeMedia(filePath: string): Promise<ProbeResult | null> {
  try {
    const result = await runBinary(
      config.ffprobePath,
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      15000,
    );

    if (result.code !== 0) return null;

    const parsed = JSON.parse(result.stdout || '{}') as {
      format?: { duration?: string; format_name?: string; format_long_name?: string };
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        duration?: string;
      }>;
    };

    const streams = parsed.streams || [];
    const videoStream = streams.find((stream) => stream.codec_type === 'video');
    const audioStream = streams.find((stream) => stream.codec_type === 'audio');
    const duration =
      Number(parsed.format?.duration) ||
      Number(videoStream?.duration) ||
      Number(audioStream?.duration) ||
      0;

    return {
      duration: Number.isFinite(duration) ? duration : 0,
      hasVideo: Boolean(videoStream),
      hasAudio: Boolean(audioStream),
      width: videoStream?.width ?? null,
      height: videoStream?.height ?? null,
      formatName: parsed.format?.format_name ?? null,
      formatLongName: parsed.format?.format_long_name ?? null,
    };
  } catch {
    return null;
  }
}
