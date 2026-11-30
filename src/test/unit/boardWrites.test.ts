import { describe, it, expect, vi, afterEach } from 'vitest';
import { reorderTasks, updateTaskStatus, type BoardWriteHost } from '../../providers/boardWrites';
import type { BacklogParser } from '../../core/BacklogParser';
import type { BacklogWriter } from '../../core/BacklogWriter';
import type { ExtensionMessage, Task } from '../../core/types';
import { initLog } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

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

describe('board writes log', () => {
  afterEach(() => initLog(undefined));

  it('A drag to another column', async () => {
    const log = fakeLog();
    const t = setup([
      card('A', { filePath: '/b/tasks/a.md' }),
      card('B', { filePath: '/b/tasks/b.md' }),
    ]);
    await updateTaskStatus(t.host, 'A', 'In Progress', 3, [{ taskId: 'B', ordinal: 4 }]);
    const drop = log.find('drop move', 'info');
    expect(drop.map((l) => log.fields(l.line))).toEqual([
      { ids: ['A', 'B'], status: 'In Progress', ordinals: { A: 3, B: 4 } },
    ]);
    expect(log.find('write ', 'info').map((l) => log.fields(l.line))).toEqual([
      { id: 'A', path: '/b/tasks/a.md', fields: { status: 'In Progress', ordinal: 3 } },
      { id: 'B', path: '/b/tasks/b.md', fields: { ordinal: 4 } },
    ]);
    expect(log.fields(log.find('drop done', 'info')[0].line)).toEqual({ ids: ['A', 'B'] });
  });

  it('A failed write', async () => {
    const log = fakeLog();
    const t = setup([card('A')], () => true);
    await updateTaskStatus(t.host, 'A', 'Done', undefined);
    const errors = log.find('error write', 'error').map((l) => log.fields(l.line));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ id: 'A', status: 'Done', message: 'disk' });
    expect(errors[0].stack).toContain('Error: disk');
    expect(log.find('drop done')).toHaveLength(0);
  });
});
