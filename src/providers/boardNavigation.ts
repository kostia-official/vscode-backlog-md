import * as vscode from 'vscode';
import type { TaskSource } from '../core/types';
import { TaskDetailProvider } from './TaskDetailProvider';
import type { TaskSelectionRef, TasksHost } from './TasksController';

interface CardRef {
  taskId: string;
  filePath?: string;
  source?: TaskSource;
  branch?: string;
}

const refOf = (m: CardRef): TaskSelectionRef => ({
  taskId: m.taskId,
  filePath: m.filePath,
  source: m.source,
  branch: m.branch,
});

/**
 * A card opened (double click). From the editor-tab board, open the detail as a tab in the
 * board's own editor group (and focus it); the sidebar opens it in the default column.
 */
export function openTaskFromBoard(kind: TasksHost['kind'], card: CardRef): void {
  const options = kind === 'editor' ? { viewColumn: vscode.ViewColumn.Active } : undefined;
  vscode.commands.executeCommand('backlog.openTaskDetail', refOf(card), options);
}

/**
 * A card selected (single click). From the editor-tab board, open/update the detail as a tab in
 * the board's own editor group (reusing one detail tab), keeping focus on the board. The sidebar
 * drives the Details preview pane, and the full edit view when a detail panel is already active.
 */
export async function selectTaskFromBoard(
  kind: TasksHost['kind'],
  card: CardRef,
  onSelectTask?: (taskRef: TaskSelectionRef) => void | Promise<void>
): Promise<void> {
  const taskRef = refOf(card);
  if (kind === 'editor') {
    vscode.commands.executeCommand('backlog.openTaskDetail', taskRef, {
      preserveFocus: true,
      viewColumn: vscode.ViewColumn.Active,
    });
    return;
  }
  await onSelectTask?.(taskRef);
  if (TaskDetailProvider.hasActivePanel()) {
    vscode.commands.executeCommand('backlog.openTaskDetail', taskRef, { preserveFocus: true });
  }
}
