import * as fs from 'fs';
import type { BacklogParser } from '../core/BacklogParser';
import type { BacklogWriter } from '../core/BacklogWriter';
import { StatusCallbackRunner } from '../core/StatusCallbackRunner';
import {
  getReadOnlyTaskContext,
  isReadOnlyTask,
  type ExtensionMessage,
  type Task,
  type TaskStatus,
} from '../core/types';

export interface BoardWriteHost {
  parser: BacklogParser;
  writer: BacklogWriter;
  post(message: ExtensionMessage): void;
  /** A write finished, or failed part way: the board reloads what the files hold now. */
  noteWrite(): void;
  showError(text: string): void;
}

interface OrdinalUpdate {
  taskId: string;
  ordinal: number;
}

export const readOnlyText = (verb: string, task: Task) =>
  `Cannot ${verb}: ${task.id} is read-only from ${getReadOnlyTaskContext(task)}.`;

function postFailed(host: BoardWriteHost, ids: string[], text: string): void {
  for (const taskId of ids) host.post({ type: 'taskUpdateError', taskId, message: text });
}

/** Writes ordinals one by one; on a failure the rest are not written. Returns the ids written. */
async function writeOrdinals(host: BoardWriteHost, updates: OrdinalUpdate[], failText: string) {
  const written: OrdinalUpdate[] = [];
  for (const u of updates) {
    try {
      await host.writer.updateTask(u.taskId, { ordinal: u.ordinal }, host.parser);
      written.push(u);
    } catch (error) {
      console.error('Error reordering tasks:', error);
      postFailed(
        host,
        updates.slice(written.length).map((r) => r.taskId),
        failText
      );
      break;
    }
  }
  return written;
}

/**
 * A drop that reorders cards. Nothing is written when any card is read-only, and every card
 * of the drop gets an error. A success names the written ordinal, so it confirms only that drop.
 */
export async function reorderTasks(host: BoardWriteHost, updates: OrdinalUpdate[]) {
  const tasks = await Promise.all(updates.map((u) => host.parser.getTask(u.taskId)));
  const readOnly = tasks.filter((t): t is Task => !!t && isReadOnlyTask(t));
  if (readOnly.length > 0) {
    for (const t of readOnly)
      host.post({
        type: 'taskUpdateError',
        taskId: t.id,
        originalStatus: t.status,
        message: readOnlyText('reorder task', t),
      });
    const rest = updates.map((u) => u.taskId).filter((id) => !readOnly.some((t) => t.id === id));
    postFailed(host, rest, `Not reordered: ${readOnly[0].id} is read-only.`);
    return;
  }
  const written = await writeOrdinals(host, updates, `Failed to reorder ${updates[0]?.taskId}`);
  host.noteWrite();
  for (const u of written)
    host.post({ type: 'taskUpdateSuccess', taskId: u.taskId, ordinal: u.ordinal });
}

/** A drop into another column: the status write, its status callback, then the extra ordinals. */
export async function updateTaskStatus(
  host: BoardWriteHost,
  taskId: string,
  status: TaskStatus,
  ordinal: number | undefined,
  extra: OrdinalUpdate[] = []
) {
  const task = await host.parser.getTask(taskId);
  if (task && isReadOnlyTask(task)) {
    host.post({
      type: 'taskUpdateError',
      taskId,
      originalStatus: task.status,
      message: readOnlyText('update status', task),
    });
    postFailed(
      host,
      extra.map((u) => u.taskId),
      `Not moved: ${taskId} is read-only.`
    );
    return;
  }
  try {
    await host.writer.updateTask(
      taskId,
      ordinal === undefined ? { status } : { status, ordinal },
      host.parser
    );
  } catch (error) {
    console.error('Error updating task status:', error);
    host.noteWrite();
    postFailed(
      host,
      [taskId, ...extra.map((u) => u.taskId)],
      `Failed to move ${taskId} to ${status}`
    );
    return;
  }
  if (task) {
    try {
      await runStatusCallback(host.parser, task, status);
    } catch (error) {
      console.error('Error running status callback:', error);
      host.showError(`Moved ${taskId} to ${status}; its status callback failed.`);
    }
  }
  const written = await writeOrdinals(host, extra, `Moved ${taskId}; reorder of the column failed`);
  host.noteWrite();
  host.post({ type: 'taskUpdateSuccess', taskId, status, ordinal });
  for (const u of written)
    host.post({ type: 'taskUpdateSuccess', taskId: u.taskId, ordinal: u.ordinal });
}

/** A field edit from the board (status or priority); other fields are ignored. */
export async function updateTask(host: BoardWriteHost, taskId: string, fields: Partial<Task>) {
  const task = await host.parser.getTask(taskId);
  if (!task) {
    host.post({
      type: 'taskUpdateError',
      taskId,
      originalStatus: 'To Do',
      message: `Task not found: ${taskId}`,
    });
    return;
  }
  if (isReadOnlyTask(task)) {
    host.post({
      type: 'taskUpdateError',
      taskId,
      originalStatus: task.status,
      message: `Cannot update task: ${task.id} is read-only from ${getReadOnlyTaskContext(task)}.`,
    });
    return;
  }

  const updates: Partial<Task> = {};
  if (typeof fields.status === 'string') {
    updates.status = fields.status;
  }
  if (
    fields.priority === 'high' ||
    fields.priority === 'medium' ||
    fields.priority === 'low' ||
    fields.priority === undefined
  ) {
    updates.priority = fields.priority;
  }

  if (Object.keys(updates).length === 0) return;

  try {
    await host.writer.updateTask(taskId, updates, host.parser);
    host.post({ type: 'taskUpdateSuccess', taskId });
  } catch (error) {
    console.error('Error updating task:', error);
    host.post({
      type: 'taskUpdateError',
      taskId,
      originalStatus: task.status,
      message: 'Failed to update task',
    });
  }
}

async function runStatusCallback(parser: BacklogParser, task: Task, newStatus: string) {
  const config = await parser.getConfig();
  const content = task.filePath ? fs.readFileSync(task.filePath, 'utf-8') : '';
  const taskCallback = content
    .match(/onStatusChange:\s*(.+)/)?.[1]
    ?.trim()
    .replace(/^['"]|['"]$/g, '');
  await StatusCallbackRunner.run(parser.getBacklogPath(), taskCallback, config.on_status_change, {
    taskId: task.id,
    oldStatus: task.status || 'To Do',
    newStatus,
    taskTitle: task.title,
  });
}
