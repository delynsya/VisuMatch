/**
 * Lightweight debug logger for the audio-context B-Roll pipeline.
 *
 * Disabled by default. Enable with BROLL_DEBUG=true (e.g. in .env) when
 * diagnosing title/mood propagation or stock-provider query selection.
 */
export function isBrollDebugEnabled(): boolean {
  return process.env.BROLL_DEBUG === 'true';
}

export function debugLog(scope: string, message: string, data?: unknown): void {
  if (!isBrollDebugEnabled()) return;

  if (data === undefined) {
    console.log(`[broll-debug][${scope}] ${message}`);
    return;
  }

  try {
    console.log(`[broll-debug][${scope}] ${message}`, JSON.stringify(data));
  } catch {
    console.log(`[broll-debug][${scope}] ${message}`, data);
  }
}
