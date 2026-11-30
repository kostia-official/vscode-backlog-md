import type { BacklogConfig } from './types';
import { readTaskHome, taskHomeGlob } from './taskHome';
import { log } from './log';

export interface TaskHomeWatch {
  /** Reads the config and adds the `task_home` watch if it is still missing. */
  check(): Promise<void>;
}

/**
 * With `task_home`, task files are symlinks into directories outside the backlog folder;
 * watch those real files too. A config with no `task_home` writes a warning once, and each
 * later `check()` reads it again until the watch is added. Nothing is added once `live()`
 * is false (the watcher was replaced). A change of `task_home` needs a window reload.
 */
export function watchTaskHome(
  watcher: { addPattern(base: string, glob: string): void },
  parser: { getConfig(): Promise<BacklogConfig>; getProjectRoot(): string },
  live: () => boolean
): TaskHomeWatch {
  let added = false;
  let warned = false;
  let running: Promise<void> | undefined;
  const read = async () => {
    const taskHome = readTaskHome(await parser.getConfig());
    if (added || !live()) return;
    if (taskHome) {
      added = true;
      watcher.addPattern(parser.getProjectRoot(), taskHomeGlob(taskHome));
      if (warned) log.info('watch task_home added after a config re-read', { taskHome });
    } else if (!warned) {
      warned = true;
      log.warn('watch task_home not added: the config gives no task_home', {
        root: parser.getProjectRoot(),
      });
    }
  };
  const check = () => {
    if (added) return Promise.resolve();
    running ??= read()
      .catch((error) => log.error('error watch task_home', error))
      .finally(() => (running = undefined));
    return running;
  };
  void check();
  return { check };
}
