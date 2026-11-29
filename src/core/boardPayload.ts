import { computeSubtasks } from './BacklogParser';
import { boardKey, type BoardTask, type Task } from './types';

export interface BoardBuildOptions {
  doneStatus: string;
  completedIds: Set<string>;
  archivedIds: Set<string>;
  /** The list view searches descriptions; the kanban never shows them. */
  withDescription: boolean;
}

/** Every task as a board card: subtasks, blocks/blocking and subtask progress, no body fields. */
export function buildBoardTasks(tasks: Task[], opts: BoardBuildOptions): BoardTask[] {
  computeSubtasks(tasks);
  const taskById = new Map<string, Task>();
  const reverseDeps = new Map<string, string[]>();
  for (const task of tasks) {
    taskById.set(task.id, task);
    for (const depId of task.dependencies) {
      const blocked = reverseDeps.get(depId);
      if (blocked) blocked.push(task.id);
      else reverseDeps.set(depId, [task.id]);
    }
  }

  return tasks.map((task) => {
    const {
      acceptanceCriteria: _ac,
      definitionOfDone: _dod,
      implementationPlan: _plan,
      implementationNotes: _notes,
      finalSummary: _summary,
      description,
      ...rest
    } = task;
    const card: BoardTask = { ...rest, blocksTaskIds: reverseDeps.get(task.id) || [] };
    if (opts.withDescription && description !== undefined) card.description = description;
    const blocking = task.dependencies.filter((depId) => {
      if (opts.completedIds.has(depId) || opts.archivedIds.has(depId)) return false;
      return taskById.get(depId)?.status !== opts.doneStatus;
    });
    if (blocking.length > 0) card.blockingDependencyIds = blocking;
    else delete card.blockingDependencyIds;
    if (task.subtasks && task.subtasks.length > 0) {
      const done = task.subtasks.filter(
        (childId) => taskById.get(childId)?.status === opts.doneStatus
      ).length;
      card.subtaskProgress = { total: task.subtasks.length, done };
    }
    return card;
  });
}

/** Cards that differ from the last post (by JSON), keys no longer present, and the map to keep. */
export function diffBoard(
  prev: Map<string, string>,
  next: BoardTask[]
): { upserts: BoardTask[]; removedKeys: string[]; nextMap: Map<string, string> } {
  const nextMap = new Map<string, string>();
  const upserts: BoardTask[] = [];
  for (const card of next) {
    const json = JSON.stringify(card);
    const key = boardKey(card);
    nextMap.set(key, json);
    if (prev.get(key) !== json) upserts.push(card);
  }
  const removedKeys = [...prev.keys()].filter((key) => !nextMap.has(key));
  return { upserts, removedKeys, nextMap };
}
