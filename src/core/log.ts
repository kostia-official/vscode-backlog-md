/**
 * The extension's log: one `LogOutputChannel` named "Backlog", which VS Code also writes to
 * `Backlog.log` in the extension's log folder. A line starts with a word to grep by
 * (`activate`, `load`, `watch`, `drop`, `write`, `error`), then its fields as one JSON object.
 * Nothing is written before `initLog`, so tests and tools need no channel.
 */

/** The part of `vscode.LogOutputChannel` the log writes to. */
export interface LogSink {
  trace(message: string): void;
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  show(preserveFocus?: boolean): void;
}

export type LogFields = Record<string, unknown>;

let sink: LogSink | undefined;

export function initLog(channel: LogSink | undefined): void {
  sink = channel;
}

/** The channel, for `show()`; undefined before `initLog`. */
export function logChannel(): LogSink | undefined {
  return sink;
}

function line(message: string, fields?: LogFields): string {
  return fields && Object.keys(fields).length > 0
    ? `${message} ${JSON.stringify(fields)}`
    : message;
}

/** The message and stack of a caught value, as log fields. */
export function errorFields(error: unknown): LogFields {
  if (error === undefined) return {};
  if (error instanceof Error) return { message: error.message, stack: error.stack };
  return { message: String(error) };
}

export const log = {
  trace: (message: string, fields?: LogFields) => sink?.trace(line(message, fields)),
  debug: (message: string, fields?: LogFields) => sink?.debug(line(message, fields)),
  info: (message: string, fields?: LogFields) => sink?.info(line(message, fields)),
  warn: (message: string, fields?: LogFields) => sink?.warn(line(message, fields)),
  error: (message: string, error?: unknown, fields?: LogFields) =>
    sink?.error(line(message, { ...fields, ...errorFields(error) })),
};

/** The `activate` line: the board root, its config file and statuses, or that there is none. */
export function activationLine(
  board: { root: string; configPath?: string } | undefined,
  statuses: string[]
): string {
  if (!board) return 'activate no board found in the workspace';
  return line('activate', {
    root: board.root,
    configPath: board.configPath ?? null,
    statuses,
  });
}
