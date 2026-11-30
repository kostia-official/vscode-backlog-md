import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BacklogParser } from '../core/BacklogParser';
import { formatBoardDump, type HostDump } from '../core/boardDump';
import { log, logChannel } from '../core/log';

export interface DumpBoardDeps {
  root(): { backlogPath: string; configPath?: string; projectRoot?: string } | undefined;
  parser(): BacklogParser | undefined;
  hosts: Array<{ dump(): Promise<HostDump | undefined> }>;
  patterns(): Array<{ base: string; glob: string }>;
  lastWatch(): number | undefined;
}

/**
 * Writes the `dump` lines to the Backlog log and opens it. "parser" is the live parser's cache;
 * "disk" is read by a fresh parser, so the live cache is not touched.
 */
export async function dumpBoardState(deps: DumpBoardDeps): Promise<void> {
  const root = deps.root();
  const parser = deps.parser();
  if (!root || !parser) {
    log.info('dump no board found in the workspace');
    logChannel()?.show(true);
    return;
  }
  const fresh = new BacklogParser(root.backlogPath, root.configPath, root.projectRoot);
  const [statuses, parserCached, disk, hosts] = await Promise.all([
    parser.getStatuses(),
    parser.getTasks(),
    fresh.getTasks(),
    Promise.all(deps.hosts.map((h) => h.dump())),
  ]);
  const lines = formatBoardDump({
    root: root.backlogPath,
    configPath: root.configPath,
    statuses,
    patterns: deps.patterns(),
    lastWatch: deps.lastWatch(),
    hosts: hosts.filter((h): h is HostDump => h !== undefined),
    parserCached,
    disk,
    unparsedFiles: unparsedFiles(path.join(root.backlogPath, 'tasks'), disk),
  });
  for (const line of lines) log.info(line);
  logChannel()?.show(true);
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
