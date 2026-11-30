import * as vscode from 'vscode';
import type { BacklogParser } from '../core/BacklogParser';
import type { BacklogWriter } from '../core/BacklogWriter';
import { isReadOnlyTask, type Task } from '../core/types';
import { readOnlyText } from './boardWrites';
import { log } from '../core/log';

export type LifecycleType =
  | 'archiveTask'
  | 'completeTask'
  | 'promoteDraft'
  | 'restoreTask'
  | 'deleteTask';

export interface LifecycleHost {
  parser: BacklogParser;
  writer: BacklogWriter;
  refresh(): Promise<void>;
}

interface LifecycleStep {
  /** Names the action in the read-only error. */
  verb: string;
  /** A modal question and its button; the write runs only on that button. */
  confirm?: { text: (task: Task | undefined) => string; button: string };
  write(writer: BacklogWriter, taskId: string, parser: BacklogParser): Promise<unknown>;
  failed: string;
}

const STEPS: Record<LifecycleType, LifecycleStep> = {
  archiveTask: {
    verb: 'archive task',
    confirm: { text: (t) => `Archive task "${t?.title}"?`, button: 'Archive' },
    write: (w, id, p) => w.archiveTask(id, p),
    failed: 'Failed to archive',
  },
  completeTask: {
    verb: 'complete task',
    confirm: { text: (t) => `Move task "${t?.title}" to completed?`, button: 'Complete' },
    write: (w, id, p) => w.completeTask(id, p),
    failed: 'Failed to complete',
  },
  promoteDraft: {
    verb: 'promote draft',
    write: (w, id, p) => w.promoteDraft(id, p),
    failed: 'Failed to promote draft',
  },
  restoreTask: {
    verb: 'restore task',
    write: (w, id, p) => w.restoreArchivedTask(id, p),
    failed: 'Failed to restore task',
  },
  deleteTask: {
    verb: 'delete task',
    confirm: {
      text: (t) => `Permanently delete task "${t?.title}"? This cannot be undone.`,
      button: 'Delete',
    },
    write: (w, id, p) => w.deleteTask(id, p),
    failed: 'Failed to delete task',
  },
};

/** Archive, complete, promote, restore or delete a task from the board, then reload the board. */
export async function runLifecycle(host: LifecycleHost, type: LifecycleType, taskId: string) {
  const step = STEPS[type];
  const task = await host.parser.getTask(taskId);
  if (task && isReadOnlyTask(task)) {
    vscode.window.showErrorMessage(readOnlyText(step.verb, task));
    return;
  }
  if (step.confirm) {
    const answer = await vscode.window.showWarningMessage(
      step.confirm.text(task),
      { modal: true },
      step.confirm.button
    );
    if (answer !== step.confirm.button) return;
  }
  log.info('write', { id: taskId, path: task?.filePath ?? null, action: type });
  try {
    await step.write(host.writer, taskId, host.parser);
    await host.refresh();
  } catch (error) {
    log.error('error write', error, { id: taskId, action: type });
    vscode.window.showErrorMessage(`${step.failed}: ${error}`);
  }
}
