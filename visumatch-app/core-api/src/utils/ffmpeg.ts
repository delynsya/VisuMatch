import { spawn } from 'child_process';
import { config } from '../config/env.js';

const MAX_CAPTURED_OUTPUT = 64 * 1024;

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

  constructor(command: string, code: number | null, stderr: string) {
    super(`FFmpeg gagal (exit code ${code ?? 'unknown'})`);
    this.name = 'FfmpegRunError';
    this.code = code;
    this.stderr = stderr;
    this.command = command;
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
  onStderr?: (chunk: string) => void;
  onProgress?: (seconds: number) => void;
}

export interface FfmpegRunResult {
  code: number;
  stderr: string;
}

export function runFfmpeg(args: string[], options: FfmpegRunOptions = {}): Promise<FfmpegRunResult> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let stdoutBuffer = '';
    let settled = false;
    let timer: NodeJS.Timeout | null = null;

    const command = `${config.ffmpegPath} ${args.join(' ')}`;
    const child = spawn(config.ffmpegPath, args, {
      cwd: options.cwd,
      windowsHide: true,
    });

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    };

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish(() => reject(new Error(`Render timeout setelah ${options.timeoutMs} ms`)));
      }, options.timeoutMs);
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
        finish(() => reject(new FfmpegNotFoundError(config.ffmpegPath)));
        return;
      }
      finish(() => reject(err));
    });

    child.on('close', (code) => {
      finish(() => {
        if (code !== 0) {
          reject(new FfmpegRunError(command, code, stderr));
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
