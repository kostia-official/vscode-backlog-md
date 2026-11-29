import { describe, it, expect, vi } from 'vitest';
import { reorderTasks, updateTaskStatus, type BoardWriteHost } from '../../providers/boardWrites';
import type { BacklogParser } from '../../core/BacklogParser';
import type { BacklogWriter } from '../../core/BacklogWriter';
import type { ExtensionMessage, Task } from '../../core/types';

const card = (id: string, extra: Partial<Task> = {}) =>
  ({
    id,
    title: id,
    status: 'To Do',
    labels: [],
    assignee: [],
    dependencies: [],
    ...extra,
  }) as Task;
const remote = (id: string) => card(id, { source: 'local-branch', branch: 'feature/x' });

function setup(tasks: Task[], fail: (id: string) => boolean = () => false) {
  const posted: ExtensionMessage[] = [];
  const parser = {
    getTask: vi.fn(async (id: string) => tasks.find((t) => t.id === id)),
    getConfig: vi.fn(async () => {
      throw new Error('config');
    }),
    getBacklogPath: () => '/b',
  } as unknown as BacklogParser;
  const writer = {
    updateTask: vi.fn(async (id: string) => {
      if (fail(id)) throw new Error('disk');
    }),
  } as unknown as BacklogWriter;
  const host: BoardWriteHost = {
    parser,
    writer,
    post: (m) => posted.push(m),
    noteWrite: vi.fn(),
    showError: vi.fn(),
  };
  const of = <T extends ExtensionMessage['type']>(type: T) =>
    posted.filter((m) => m.type === type) as Extract<ExtensionMessage, { type: T }>[];
  return { host, writer, of };
}

describe('board writes', () => {
  it('a reorder with a read-only card writes nothing and fails every card of the drop', async () => {
    const t = setup([card('A'), remote('B')]);
    await reorderTasks(t.host, [
      { taskId: 'A', ordinal: 1 },
      { taskId: 'B', ordinal: 2 },
    ]);
    expect(t.writer.updateTask).not.toHaveBeenCalled();
    expect(t.of('taskUpdateSuccess')).toHaveLength(0);
    expect(t.of('taskUpdateError').map((m) => m.taskId)).toEqual(['B', 'A']);
  });

  it('a move of a read-only card also fails the extra ordinals of the drop', async () => {
    const t = setup([remote('A'), card('B')]);
    await updateTaskStatus(t.host, 'A', 'Done', 1, [{ taskId: 'B', ordinal: 2 }]);
    expect(t.writer.updateTask).not.toHaveBeenCalled();
    expect(t.of('taskUpdateError').map((m) => m.taskId)).toEqual(['A', 'B']);
  });

  it('a success names what it wrote', async () => {
    const t = setup([card('A'), card('B')]);
    await updateTaskStatus(t.host, 'A', 'Done', 5, [{ taskId: 'B', ordinal: 2 }]);
    expect(t.of('taskUpdateSuccess')).toEqual([
      { type: 'taskUpdateSuccess', taskId: 'A', status: 'Done', ordinal: 5 },
      { type: 'taskUpdateSuccess', taskId: 'B', ordinal: 2 },
    ]);
  });

  it('a failed status callback after the move is not reported as a failed move', async () => {
    const t = setup([card('A')]);
    await updateTaskStatus(t.host, 'A', 'Done', undefined);
    expect(t.of('taskUpdateError')).toHaveLength(0);
    expect(t.of('taskUpdateSuccess').map((m) => m.taskId)).toEqual(['A']);
    expect(t.host.showError).toHaveBeenCalledWith(expect.stringContaining('Moved A'));
  });

  it('a failed extra ordinal fails only the cards not written', async () => {
    const t = setup([card('A'), card('B'), card('C')], (id) => id === 'C');
    await updateTaskStatus(t.host, 'A', 'Done', 1, [
      { taskId: 'B', ordinal: 2 },
      { taskId: 'C', ordinal: 3 },
    ]);
    expect(t.of('taskUpdateSuccess').map((m) => m.taskId)).toEqual(['A', 'B']);
    expect(t.of('taskUpdateError').map((m) => [m.taskId, m.message])).toEqual([
      ['C', 'Moved A; reorder of the column failed'],
    ]);
    expect(t.host.noteWrite).toHaveBeenCalledTimes(1);
  });
});
