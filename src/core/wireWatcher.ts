import type * as vscode from 'vscode';
import { createDebouncedHandler } from './debounce';
import { realpathOr } from './taskHome';

export interface WatcherTargets {
  /** Every board host loads once per batch; the feed posts only what changed. */
  refreshBoards(): void;
  refreshPreview(): void;
  fileChanged(uri: vscode.Uri): void;
}

/**
 * File events within 300 ms of each other become one batch; a file reported by its link
 * path and its real path counts once. Disposing drops a batch not yet handled.
 */
export function wireWatcher(
  watcher: { onDidChange: vscode.Event<vscode.Uri> },
  targets: WatcherTargets
): vscode.Disposable {
  const onBatch = createDebouncedHandler(
    (uris: vscode.Uri[]) => {
      console.log(`[Backlog.md] Refresh for ${uris.length} changed file(s)`);
      targets.refreshBoards();
      targets.refreshPreview();
      uris.forEach((uri) => targets.fileChanged(uri));
    },
    300,
    (uri) => realpathOr(uri.fsPath)
  );
  const listener = watcher.onDidChange(onBatch);
  return {
    dispose: () => {
      listener.dispose();
      onBatch.cancel();
    },
  };
}
