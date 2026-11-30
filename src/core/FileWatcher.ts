import * as vscode from 'vscode';
import { log } from './log';

/**
 * Watches the backlog folder for file changes and notifies listeners
 */
export class FileWatcher implements vscode.Disposable {
  private watchers: vscode.FileSystemWatcher[] = [];
  private readonly added: Array<{ base: string; glob: string }> = [];
  private _onDidChange = new vscode.EventEmitter<vscode.Uri>();

  /**
   * Event that fires when a task file changes
   */
  readonly onDidChange = this._onDidChange.event;

  constructor(backlogPath: string) {
    // Watch for all markdown files in the backlog folder
    this.addPattern(backlogPath, '**/*.md');
  }

  /**
   * Also watch `glob` under `base` — e.g. the task directories that the
   * symlinks under the backlog folder point into. Writes a `watch` line.
   */
  addPattern(base: string, glob: string): void {
    this.added.push({ base, glob });
    log.info('watch pattern', { base, glob });
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(base, glob)
    );

    // Forward all change events
    watcher.onDidChange((uri) => {
      this._onDidChange.fire(uri);
    });

    watcher.onDidCreate((uri) => {
      this._onDidChange.fire(uri);
    });

    watcher.onDidDelete((uri) => {
      this._onDidChange.fire(uri);
    });

    this.watchers.push(watcher);
  }

  /** Every pattern watched, in the order added. */
  patterns(): Array<{ base: string; glob: string }> {
    return [...this.added];
  }

  dispose() {
    this.watchers.forEach((watcher) => watcher.dispose());
    this._onDidChange.dispose();
  }
}
