import * as fs from 'fs';
import { log } from './log';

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
    log.warn('perf log not written', { file, message: String(e) });
  }
}
