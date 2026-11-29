import { describe, it, expect } from 'vitest';
import { buildBoardTasks, diffBoard } from '../../core/boardPayload';
import type { Task } from '../../core/types';

const BODY = [
  'acceptanceCriteria',
  'definitionOfDone',
  'implementationPlan',
  'implementationNotes',
  'finalSummary',
];

function task(id: string, status: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    status,
    labels: [],
    assignee: [],
    dependencies: [],
    acceptanceCriteria: [{ id: 1, text: 'ac', checked: false }],
    definitionOfDone: [{ id: 1, text: 'dod', checked: true }],
    implementationPlan: 'plan',
    implementationNotes: 'notes',
    finalSummary: 'summary',
    description: `about ${id}`,
    filePath: `/b/${id}.md`,
    ...extra,
  };
}

const opts = (over: Partial<Parameters<typeof buildBoardTasks>[1]> = {}) => ({
  doneStatus: 'Done',
  completedIds: new Set<string>(),
  archivedIds: new Set<string>(),
  withDescription: false,
  ...over,
});

describe('buildBoardTasks', () => {
  it('computes blocks, blocking dependencies and subtask progress', () => {
    const tasks = [
      task('A', 'Backlog', { dependencies: ['B', 'C', 'GONE', 'OLD', 'ARCH'] }),
      task('B', 'Done'),
      task('C', 'In Progress'),
      task('P', 'Backlog'),
      task('P.1', 'Done', { parentTaskId: 'P' }),
      task('P.2', 'Backlog', { parentTaskId: 'P' }),
    ];
    const cards = buildBoardTasks(
      tasks,
      opts({ completedIds: new Set(['OLD']), archivedIds: new Set(['ARCH']) })
    );
    const byId = new Map(cards.map((c) => [c.id, c]));
    expect(byId.get('A')!.blockingDependencyIds).toEqual(['C', 'GONE']);
    expect(byId.get('B')!.blocksTaskIds).toEqual(['A']);
    expect(byId.get('B')!.blockingDependencyIds).toBeUndefined();
    expect(byId.get('P')!.subtasks).toEqual(['P.1', 'P.2']);
    expect(byId.get('P')!.subtaskProgress).toEqual({ total: 2, done: 1 });
    expect(byId.get('C')!.subtaskProgress).toBeUndefined();
  });

  it('drops every body field, and the description unless asked for', () => {
    for (const card of buildBoardTasks([task('A', 'Backlog')], opts())) {
      for (const field of [...BODY, 'description']) expect(card).not.toHaveProperty(field);
    }
    const [withDesc] = buildBoardTasks([task('A', 'Backlog')], opts({ withDescription: true }));
    expect(withDesc.description).toBe('about A');
    for (const field of BODY) expect(withDesc).not.toHaveProperty(field);
  });

  it('keeps every task, all 700 Done ones included', () => {
    const tasks = [
      ...Array.from({ length: 700 }, (_, i) => task(`D-${i}`, 'Done')),
      ...Array.from({ length: 136 }, (_, i) => task(`T-${i}`, 'Backlog')),
    ];
    const cards = buildBoardTasks(tasks, opts());
    expect(cards).toHaveLength(836);
    expect(cards.filter((c) => c.status === 'Done')).toHaveLength(700);
  });
});

describe('diffBoard', () => {
  it('returns only changed or new cards and the removed keys', () => {
    const first = buildBoardTasks(
      [task('A', 'Backlog'), task('B', 'Backlog'), task('C', 'Done')],
      opts()
    );
    const { nextMap } = diffBoard(new Map(), first);
    const second = buildBoardTasks(
      [task('A', 'Backlog'), task('B', 'Backlog', { title: 'renamed' }), task('D', 'Backlog')],
      opts()
    );
    const diff = diffBoard(nextMap, second);
    expect(diff.upserts.map((c) => c.id)).toEqual(['B', 'D']);
    expect(diff.removedKeys).toEqual(['/b/C.md']);
    expect([...diff.nextMap.keys()]).toEqual(['/b/A.md', '/b/B.md', '/b/D.md']);
  });

  it('keeps two cards with one id from different branches apart', () => {
    const local = task('A', 'Backlog');
    const branch = task('A', 'Done', { filePath: '/branch/A.md', source: 'local-branch' });
    const { upserts, nextMap } = diffBoard(new Map(), buildBoardTasks([local, branch], opts()));
    expect(upserts).toHaveLength(2);
    expect(nextMap.size).toBe(2);
  });

  it('reports nothing for an unchanged board', () => {
    const cards = buildBoardTasks([task('A', 'Backlog')], opts());
    const { nextMap } = diffBoard(new Map(), cards);
    expect(diffBoard(nextMap, buildBoardTasks([task('A', 'Backlog')], opts()))).toMatchObject({
      upserts: [],
      removedKeys: [],
    });
  });
});
