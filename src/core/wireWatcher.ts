import type * as vscode from 'vscode';
import { createDebouncedHandler } from './debounce';

export interface WatcherTargets {
  /** Every board host loads once per batch; the feed posts only what changed. */
  refreshBoards(): void;
  refreshPreview(): void;
  fileChanged(uri: vscode.Uri): void;
}

/** File events within 300 ms of each other become one batch. */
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
    (uri) => uri.fsPath
  );
  return watcher.onDidChange(onBatch);
}
