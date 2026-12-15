/**
 * Lightweight tempo/energy estimation for the auto B-roll planner.
 *
 * Decodes a short mono PCM excerpt with the already-configured ffmpeg binary and
 * estimates the beat period with an onset autocorrelation in plain JavaScript.
 * No extra dependency is added and any failure (missing ffmpeg, unsupported
 * codec, timeout) simply returns null so generation continues unchanged.
 */
import { spawn } from 'child_process';
import { config } from '../config/env.js';

export interface AudioTempoInfo {
  /** Estimated beats per minute, folded into 70..180. */
  bpm: number;
  /** Normalised loudness 0..1 (higher = more energetic). */
  energy: number;
  /** 0..1 confidence of the tempo estimate. */
  confidence: number;
  source: 'ffmpeg';
}

const SAMPLE_RATE = 8000;
const MAX_SECONDS = 45;
const FRAME_SAMPLES = 256;
const DECODE_TIMEOUT_MS = 8000;
const MAX_PCM_BYTES = SAMPLE_RATE * 2 * MAX_SECONDS + 2;

function decodePcm(filePath: string): Promise<Int16Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    let timer: NodeJS.Timeout | null = null;

    const child = spawn(
      config.ffmpegPath,
      [
        '-v',
        'error',
        '-nostdin',
        '-i',
        filePath,
        '-t',
        String(MAX_SECONDS),
        '-ac',
        '1',
        '-ar',
        String(SAMPLE_RATE),
        '-f',
        's16le',
        'pipe:1',
      ],
      { windowsHide: true },
    );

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
      finish(() => reject(new Error('tempo decode timeout')));
    }, DECODE_TIMEOUT_MS);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (bytes >= MAX_PCM_BYTES) return;
      chunks.push(chunk);
      bytes += chunk.length;
    });
    // Drain stderr so the child never blocks on a full pipe.
    child.stderr?.on('data', () => undefined);
    child.on('error', (err) => finish(() => reject(err)));
    child.on('close', () => {
      finish(() => {
        const buffer = Buffer.concat(chunks);
        const usable = buffer.length - (buffer.length % 2);
        if (usable <= 0) {
          reject(new Error('tempo decode produced no samples'));
          return;
        }
        const samples = new Int16Array(usable / 2);
        for (let i = 0; i < samples.length; i += 1) {
          samples[i] = buffer.readInt16LE(i * 2);
        }
        resolve(samples);
      });
    });
  });
}

/**
 * Estimate tempo/energy from raw mono PCM. Exposed for deterministic tests.
 * Returns null when there is not enough signal to analyse.
 */
export function estimateTempoFromPcm(
  samples: Int16Array,
  sampleRate = SAMPLE_RATE,
): AudioTempoInfo | null {
  const frameCount = Math.floor(samples.length / FRAME_SAMPLES);
  if (frameCount < 40) return null;

  const rms = new Float32Array(frameCount);
  let total = 0;
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    const offset = frame * FRAME_SAMPLES;
    for (let i = 0; i < FRAME_SAMPLES; i += 1) {
      const value = samples[offset + i] / 32768;
      sum += value * value;
    }
    const value = Math.sqrt(sum / FRAME_SAMPLES);
    rms[frame] = value;
    total += value;
  }

  const meanRms = total / frameCount;
  if (meanRms <= 0.0005) return null;

  // Energy: mean loudness scaled to a 0..1 range (0.25 RMS = full energy).
  const energy = Math.min(1, meanRms / 0.25);

  // Onset envelope: positive change in loudness per frame.
  const onset = new Float32Array(frameCount);
  for (let frame = 1; frame < frameCount; frame += 1) {
    onset[frame] = Math.max(0, rms[frame] - rms[frame - 1]);
  }

  const frameRate = sampleRate / FRAME_SAMPLES;
  const minLag = Math.max(2, Math.floor((frameRate * 60) / 200));
  const maxLag = Math.min(frameCount - 2, Math.ceil((frameRate * 60) / 60));
  if (maxLag <= minLag) return null;

  let bestLag = 0;
  let bestScore = 0;
  let scoreSum = 0;
  let scoreCount = 0;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let score = 0;
    for (let i = lag; i < frameCount; i += 1) {
      score += onset[i] * onset[i - lag];
    }
    score /= frameCount - lag;
    scoreSum += score;
    scoreCount += 1;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (bestLag === 0 || bestScore <= 0) return null;

  let bpm = (60 * frameRate) / bestLag;
  while (bpm < 70) bpm *= 2;
  while (bpm > 180) bpm /= 2;

  const averageScore = scoreCount > 0 ? scoreSum / scoreCount : 0;
  const confidence =
    averageScore > 0 ? Math.min(1, Math.max(0, (bestScore / averageScore - 1) / 2)) : 0;

  return {
    bpm: Math.round(bpm * 10) / 10,
    energy: Math.round(energy * 100) / 100,
    confidence: Math.round(confidence * 100) / 100,
    source: 'ffmpeg',
  };
}

/**
 * Analyse a media file's tempo/energy. Never throws: any failure returns null so
 * the B-roll pipeline continues without audio pacing.
 */
export async function analyzeAudioTempo(filePath?: string | null): Promise<AudioTempoInfo | null> {
  const target = String(filePath || '').trim();
  if (!target) return null;

  try {
    const samples = await decodePcm(target);
    return estimateTempoFromPcm(samples);
  } catch {
    return null;
  }
}

/** Preferred clip length for a beat: shorter cuts for fast/energetic songs. */
export function preferredClipDuration(
  tempo: AudioTempoInfo | null | undefined,
  fallbackBpm: number,
  minDuration: number,
  maxDuration: number,
): number | null {
  const bpm = Number(tempo?.bpm || fallbackBpm || 0);
  if (!Number.isFinite(bpm) || bpm <= 0) return null;
  const energy = Number(tempo?.energy ?? 0.5);
  const beats = energy >= 0.6 ? 6 : 8;
  const raw = (beats * 60) / bpm;
  const low = Math.max(0.5, Number(minDuration) || 0.5);
  const high = Math.max(low, Number(maxDuration) || low);
  return Math.min(Math.max(raw, low), high);
}
