import * as fs from 'fs';

/** Board timings go to the JSON-lines file named by `BACKLOG_PERF_LOG`; unset means off. */
export function perfEnabled(): boolean {
  return !!process.env.BACKLOG_PERF_LOG;
}

export function perfLog(event: string, fields: Record<string, unknown>): void {
  const file = process.env.BACKLOG_PERF_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(file, JSON.stringify({ event, at: Date.now(), ...fields }) + '\n');
  } catch (e) {
    console.warn('[Backlog.md] perf log:', e);
  }
}
