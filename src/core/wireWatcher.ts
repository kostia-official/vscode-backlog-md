import type * as vscode from 'vscode';
import { createDebouncedHandler } from './debounce';
import { realpathOr } from './taskHome';
import { log } from './log';
import type { LoadReason } from '../providers/BoardFeed';

export interface WatcherTargets {
  /** Every board host loads once per batch; the feed posts only what changed. */
  refreshBoards(reason: LoadReason): void;
  refreshPreview(): void;
  fileChanged(uri: vscode.Uri): void;
}

export interface WatcherWiring extends vscode.Disposable {
  /** When the last batch was handled (ms since the epoch); undefined before the first. */
  lastBatchAt(): number | undefined;
}

/**
 * File events within 300 ms of each other become one batch, with one `watch` line; a file
 * reported by its link path and its real path counts once. Disposing drops a batch not yet handled.
 */
export function wireWatcher(
  watcher: { onDidChange: vscode.Event<vscode.Uri> },
  targets: WatcherTargets
): WatcherWiring {
  let lastBatchAt: number | undefined;
  const onBatch = createDebouncedHandler(
    (uris: vscode.Uri[]) => {
      lastBatchAt = Date.now();
      log.info('watch batch', { count: uris.length, paths: uris.slice(0, 5).map((u) => u.fsPath) });
      targets.refreshBoards('watcher');
      targets.refreshPreview();
      uris.forEach((uri) => targets.fileChanged(uri));
    },
    300,
    (uri) => realpathOr(uri.fsPath)
  );
  const listener = watcher.onDidChange(onBatch);
  return {
    lastBatchAt: () => lastBatchAt,
    dispose: () => {
      listener.dispose();
      onBatch.cancel();
    },
  };
}
