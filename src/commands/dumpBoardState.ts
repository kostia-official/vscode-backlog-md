import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BacklogParser } from '../core/BacklogParser';
import { byStatus, formatBoardDump, type HostDump, type HostSides } from '../core/boardDump';
import { log, logChannel } from '../core/log';
import { BOARD_MODES, loadBoardTasks, type BoardMode } from '../providers/BoardFeed';

export interface DumpBoardDeps {
  root(): { backlogPath: string; configPath?: string; projectRoot?: string } | undefined;
  parser(): BacklogParser | undefined;
  hosts: Array<{ dump(): Promise<HostDump | undefined> }>;
  patterns(): Array<{ base: string; glob: string }>;
  lastWatch(): number | undefined;
}

const FOLDER: Record<BoardMode, string> = {
  kanban: 'tasks',
  list: 'tasks',
  drafts: 'drafts',
  archived: 'archive/tasks',
};

/**
 * Writes the `dump` lines to the Backlog log and opens it. Per host, "parser" is what the live
 * parser caches for its mode, with no read; "disk" is read by a fresh parser, so the live cache
 * is not touched. A host whose dump fails is logged and left out.
 */
export async function dumpBoardState(deps: DumpBoardDeps): Promise<void> {
  try {
    const root = deps.root();
    const parser = deps.parser();
    if (!root || !parser) return void log.info('dump no board found in the workspace');
    const fresh = new BacklogParser(root.backlogPath, root.configPath, root.projectRoot);
    const settled = await Promise.allSettled(deps.hosts.map((h) => h.dump()));
    const hosts: HostSides[] = [];
    for (const result of settled) {
      if (result.status === 'rejected') log.error('error dump host', result.reason);
      else if (result.value) hosts.push(await sides(result.value, parser, fresh));
    }
    const disk = await fresh.getTasks();
    const lines = formatBoardDump({
      root: root.backlogPath,
      configPath: root.configPath,
      statuses: await parser.getStatuses(),
      patterns: deps.patterns(),
      lastWatch: deps.lastWatch(),
      hosts,
      unparsedFiles: unparsedFiles(path.join(root.backlogPath, 'tasks'), disk),
    });
    for (const line of lines) log.info(line);
  } catch (error) {
    log.error('error dump', error);
  } finally {
    logChannel()?.show(true);
  }
}

/** The parser and disk sides of a host, read for its board mode (kanban for a non-board view). */
async function sides(host: HostDump, parser: BacklogParser, fresh: BacklogParser) {
  const mode = (BOARD_MODES.includes(host.mode as BoardMode) ? host.mode : 'kanban') as BoardMode;
  const cached = parser.cachedTasks(FOLDER[mode]);
  const shown = mode === 'drafts' ? cached.map((t) => ({ ...t, status: 'Draft' })) : cached;
  const disk = await loadBoardTasks(fresh, mode, false);
  return { ...host, parser: byStatus(shown), disk: byStatus(disk) };
}

/** The `.md` files in the tasks folder that gave no task. */
function unparsedFiles(folder: string, tasks: Array<{ filePath: string }>): string[] {
  if (!fs.existsSync(folder)) return [];
  const parsed = new Set(tasks.map((t) => path.basename(t.filePath)));
  return fs.readdirSync(folder).filter((f) => f.endsWith('.md') && !parsed.has(f));
}

export function registerDumpBoardStateCommand(
  context: vscode.ExtensionContext,
  deps: DumpBoardDeps
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.dumpBoardState', () => dumpBoardState(deps))
  );
}
