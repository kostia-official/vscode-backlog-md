import { vi } from 'vitest';
import { initLog, type LogSink } from '../../../core/log';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error';

/** A log channel that records each `(level, line)`; installed with `initLog` until `restore()`. */
export function fakeLog() {
  const lines: Array<{ level: LogLevel; line: string }> = [];
  const record = (level: LogLevel) => (text: string) => void lines.push({ level, line: text });
  const channel: LogSink = {
    trace: record('trace'),
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
    show: vi.fn(),
  };
  initLog(channel);
  return {
    channel,
    lines,
    /** The lines whose text starts with `word`, at `level` when given. */
    find: (word: string, level?: LogLevel) =>
      lines.filter((l) => l.line.startsWith(word) && (!level || l.level === level)),
    /** The JSON fields of a line. */
    fields: (text: string) => JSON.parse(text.slice(text.indexOf('{'))),
    restore: () => initLog(undefined),
  };
}
