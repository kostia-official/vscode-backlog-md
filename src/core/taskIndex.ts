import * as fs from 'fs';
import type { Task, TaskFolder } from './types';

/**
 * Parsed task files (by path, checked by file mtime) and, per folder, the id -> path map of
 * its last scan with the directory mtime seen before it. A new, renamed or removed file
 * changes the directory mtime, so a changed folder is never answered from its map.
 */
export class TaskIndex {
  readonly parsed = new Map<string, { mtimeMs: number; task: Task }>();
  private folders = new Map<string, { mtimeMs: number; ids: Map<string, string> }>();

  /** Directory mtime, or -1 when the directory is missing. */
  mtime(dir: string): number {
    try {
      return fs.statSync(dir).mtimeMs;
    } catch {
      return -1;
    }
  }

  /** One task file, parsed again only when its mtime changed, with its milestone and folder set. */
  async load(
    filePath: string,
    folderName: string,
    parser: { parseTaskFile(filePath: string): Promise<Task | undefined> },
    milestone: (value: Task['milestone']) => Task['milestone']
  ): Promise<Task | undefined> {
    const { mtimeMs } = fs.statSync(filePath);
    const cached = this.parsed.get(filePath);
    let task = cached?.mtimeMs === mtimeMs ? cached.task : undefined;
    if (!task) {
      task = await parser.parseTaskFile(filePath);
      if (task) this.parsed.set(filePath, { mtimeMs, task });
    }
    if (task) {
      task.milestone = milestone(task.milestone);
      task.folder = (folderName === 'archive/tasks' ? 'archive' : folderName) as TaskFolder;
    }
    return task;
  }

  record(folderPath: string, mtimeMs: number, tasks: Task[]): void {
    this.folders.set(folderPath, { mtimeMs, ids: new Map(tasks.map((t) => [t.id, t.filePath])) });
  }

  /** The file of `id` in the first folder holding it; undefined when a folder changed or was never scanned. */
  lookup(folderPaths: string[], id: string): { at: number; filePath: string } | undefined {
    const seen = folderPaths.map((p) => this.folders.get(p));
    if (seen.some((f, i) => !f || f.mtimeMs !== this.mtime(folderPaths[i]))) return undefined;
    const at = seen.findIndex((f) => f!.ids.has(id));
    return at < 0 ? undefined : { at, filePath: seen[at]!.ids.get(id)! };
  }

  clear(): void {
    this.parsed.clear();
    this.folders.clear();
  }
}
