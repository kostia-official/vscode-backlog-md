import type { BacklogConfig } from './types';
import { readTaskHome, taskHomeGlob } from './taskHome';
import { log } from './log';

/**
 * With `task_home`, task files are symlinks into directories outside the backlog folder;
 * watch those real files too. A config with no `task_home` writes a warning once; each later
 * config read from disk adds the watch once it gives the value. Nothing is added once `live()`
 * is false (the watcher was replaced). A change of `task_home` needs a window reload.
 */
export function watchTaskHome(
  watcher: { addPattern(base: string, glob: string): void },
  parser: {
    getConfig(): Promise<BacklogConfig>;
    getProjectRoot(): string;
    onConfigRead(listener: (config: BacklogConfig) => void): void;
  },
  live: () => boolean
): Promise<void> {
  let added = false;
  let warned = false;
  const seen = (config: BacklogConfig, warn: boolean) => {
    const taskHome = readTaskHome(config);
    if (added || !live()) return;
    if (taskHome) {
      added = true;
      watcher.addPattern(parser.getProjectRoot(), taskHomeGlob(taskHome));
      if (warned) log.info('watch task_home added after a config re-read', { taskHome });
    } else if (warn && !warned) {
      warned = true;
      log.warn('watch task_home not added: the config gives no task_home', {
        root: parser.getProjectRoot(),
      });
    }
  };
  parser.onConfigRead((config) => seen(config, false));
  return parser
    .getConfig()
    .then((config) => seen(config, true))
    .catch((error) => log.error('error watch task_home', error));
}
