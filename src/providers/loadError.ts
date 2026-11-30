import type { ExtensionMessage } from '../core/types';
import { log, type LogFields } from '../core/log';

/**
 * A failed load of `what` (tasks, documents, decisions, statistics): writes the `error load`
 * line and posts `error` with the error text as `detail`. A failed post is logged too.
 */
export function postLoadError(
  post: (message: ExtensionMessage) => void,
  what: string,
  error: unknown,
  fields?: LogFields
): void {
  log.error(`error load ${what}`, error, fields);
  const detail = error instanceof Error ? error.message : String(error);
  try {
    post({ type: 'error', message: `Failed to load ${what}`, detail });
  } catch (postError) {
    log.error(`error load ${what}: the error post failed`, postError, fields);
  }
}
